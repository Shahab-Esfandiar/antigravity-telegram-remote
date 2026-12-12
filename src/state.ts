import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface TopicMapping {
  conversationId: string;
  topicId: number;
  title: string;
  titleSynced: boolean;
  archived: boolean;
}

interface PersistedState {
  mappings: Record<string, TopicMapping>;
  generalMessageIds?: number[];
}

const MAX_GENERAL_MESSAGE_IDS = 500;

/** Atomic JSON store mapping Antigravity conversation IDs to Telegram Forum Topic IDs. */
export class StateStore {
  private readonly filePath: string;
  private mappings: Record<string, TopicMapping> = {};
  private generalMessageIds: number[] = [];
  private generalMessageIdSet = new Set<number>();
  private dirCreated = false;
  private saveSeq = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private writePending = false;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      this.mappings = parsed.mappings && typeof parsed.mappings === 'object' ? parsed.mappings : {};
      const ids = Array.isArray(parsed.generalMessageIds)
        ? parsed.generalMessageIds.filter((id): id is number => Number.isSafeInteger(id) && id > 0)
        : [];
      this.generalMessageIds = [...new Set(ids)].slice(-MAX_GENERAL_MESSAGE_IDS);
      this.generalMessageIdSet = new Set(this.generalMessageIds);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') throw err;
      this.mappings = {};
      this.generalMessageIds = [];
      this.generalMessageIdSet = new Set();
    }
  }

  getByConversation(conversationId: string): TopicMapping | undefined {
    return this.mappings[conversationId];
  }

  getByTopic(topicId: number): TopicMapping | undefined {
    return Object.values(this.mappings).find((m) => !m.archived && m.topicId === topicId);
  }

  listActive(): TopicMapping[] {
    return Object.values(this.mappings).filter((m) => !m.archived);
  }

  async upsertMapping(mapping: TopicMapping): Promise<void> {
    this.mappings[mapping.conversationId] = { ...mapping };
    await this.save();
  }

  async markTitleSynced(conversationId: string, title: string): Promise<void> {
    const existing = this.mappings[conversationId];
    if (!existing) return;
    existing.title = title;
    existing.titleSynced = true;
    await this.save();
  }

  async rekeyConversation(oldId: string, newId: string): Promise<void> {
    if (oldId === newId) return;
    const existing = this.mappings[oldId];
    if (!existing) return;
    this.mappings[newId] = { ...existing, conversationId: newId };
    delete this.mappings[oldId];
    await this.save();
  }

  async archiveByTopic(topicId: number): Promise<boolean> {
    const match = Object.values(this.mappings).find((m) => m.topicId === topicId && !m.archived);
    if (!match) return false;
    match.archived = true;
    await this.save();
    return true;
  }

  getGeneralMessageIds(): number[] {
    return [...this.generalMessageIds];
  }

  async addGeneralMessageId(messageId: number): Promise<void> {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return;
    if (this.generalMessageIdSet.has(messageId)) return;
    this.generalMessageIds.push(messageId);
    this.generalMessageIdSet.add(messageId);
    if (this.generalMessageIds.length > MAX_GENERAL_MESSAGE_IDS) {
      const overflow = this.generalMessageIds.length - MAX_GENERAL_MESSAGE_IDS;
      for (const removed of this.generalMessageIds.splice(0, overflow)) {
        this.generalMessageIdSet.delete(removed);
      }
    }
    await this.save();
  }

  async clearGeneralMessageIds(): Promise<void> {
    if (this.generalMessageIds.length === 0) return;
    this.generalMessageIds = [];
    this.generalMessageIdSet.clear();
    await this.save();
  }

  private save(): Promise<void> {
    if (this.writePending) {
      return this.writeChain;
    }
    this.writePending = true;
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        this.writePending = false;
        if (!this.dirCreated) {
          await mkdir(dirname(this.filePath), { recursive: true });
          this.dirCreated = true;
        }
        const tmpPath = `${this.filePath}.${process.pid}.${++this.saveSeq}.tmp`;
        const payload: PersistedState = {
          mappings: this.mappings,
          generalMessageIds: this.generalMessageIds,
        };
        await writeFile(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
        await rename(tmpPath, this.filePath);
      });
    return this.writeChain;
  }
}

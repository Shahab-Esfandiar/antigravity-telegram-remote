import type { Api, RawApi } from 'grammy';
import type { StateStore, TopicMapping } from '../state.js';

/**
 * Pick mappings whose Antigravity chat vanished from the live set on `threshold` consecutive checks.
 * An empty/unreadable live set never deletes anything.
 */
export function findDeletedMappings(
  active: TopicMapping[],
  live: Set<string> | null,
  missCounts: Map<string, number>,
  threshold = 2,
): TopicMapping[] {
  if (!live || live.size === 0) return [];
  const deleted: TopicMapping[] = [];
  for (const m of active) {
    if (m.conversationId.startsWith('draft') || live.has(m.conversationId)) {
      missCounts.delete(m.conversationId);
      continue;
    }
    const misses = (missCounts.get(m.conversationId) ?? 0) + 1;
    if (misses < threshold) {
      missCounts.set(m.conversationId, misses);
      continue;
    }
    missCounts.delete(m.conversationId);
    deleted.push(m);
  }
  return deleted;
}

/** Manages On-Demand Telegram Forum Topics mapped 1:1 to Antigravity conversations. */
export class TopicManager {
  private readonly api: Api<RawApi>;
  private readonly forumChatId: number;
  private readonly store: StateStore;

  constructor(api: Api<RawApi>, forumChatId: number, store: StateStore) {
    this.api = api;
    this.forumChatId = forumChatId;
    this.store = store;
  }

  private sanitizeTitle(title: string | undefined): string {
    const clean = (title ?? '').replace(/\s+/g, ' ').trim();
    return (clean || 'New Chat').slice(0, 120);
  }

  async ensureTopicForConversation(conversationId: string, title?: string): Promise<number> {
    const existing = this.store.getByConversation(conversationId);
    if (existing && !existing.archived) {
      return existing.topicId;
    }

    const safeTitle = this.sanitizeTitle(title);
    const created = await this.api.createForumTopic(this.forumChatId, safeTitle);
    const isRealTitle = safeTitle !== 'New Chat';
    await this.store.upsertMapping({
      conversationId,
      topicId: created.message_thread_id,
      title: safeTitle,
      titleSynced: isRealTitle,
      archived: false,
    });
    return created.message_thread_id;
  }

  async maybeSyncTopicTitle(conversationId: string, liveTitle: string | undefined): Promise<void> {
    const mapping = this.store.getByConversation(conversationId);
    if (!mapping || mapping.archived || mapping.titleSynced) return;
    const clean = this.sanitizeTitle(liveTitle);
    if (!clean || clean === 'New Chat' || clean === mapping.title) return;

    await this.api.editForumTopic(this.forumChatId, mapping.topicId, { name: clean }).catch(() => undefined);
    await this.store.markTitleSynced(conversationId, clean);
  }

  async sendToTopicWithRecreate<T>(
    conversationId: string,
    title: string | undefined,
    fn: (topicId: number) => Promise<T>,
  ): Promise<T> {
    let topicId = await this.ensureTopicForConversation(conversationId, title);
    try {
      return await fn(topicId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/thread not found|TOPIC_ID_INVALID|message thread not found/i.test(msg)) {
        throw err;
      }
      await this.store.archiveByTopic(topicId);
      topicId = await this.ensureTopicForConversation(conversationId, title);
      return await fn(topicId);
    }
  }
}

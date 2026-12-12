import { createHash } from 'node:crypto';

export interface TurnSnapshot {
  assistantTurnCount: number;
  lastAssistantHash: string;
  capturedAt: number;
}

export interface InteractiveModalInfo {
  header: string;
  options: string[];
  hasWriteIn: boolean;
}

export interface TurnPollState {
  isGenerating: boolean;
  assistantTurnCount: number;
  lastAssistantText: string;
  lastAssistantHash: string;
  modal: InteractiveModalInfo | null;
  permission?: { header: string; actions: { label: string; role: 'allow' | 'deny' }[] } | null;
}

export type TurnCompletionResult =
  | { status: 'completed'; text: string; snapshot: TurnSnapshot }
  | { status: 'modal'; modal: InteractiveModalInfo }
  | { status: 'permission'; permission: { header: string; actions: { label: string; role: 'allow' | 'deny' }[] } }
  | { status: 'timeout' };

export interface WaitTurnOptions {
  before: TurnSnapshot;
  poll: () => Promise<TurnPollState>;
  timeoutMs?: number;
  pollIntervalMs?: number;
  statusIntervalMs?: number;
  onStatus?: (elapsedSec: number) => void | Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function hashTurnText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until Antigravity finishes generating AND either assistantTurnCount
 * or lastAssistantHash advances past the pre-send snapshot.
 */
export async function waitForTurnCompletion(opts: WaitTurnOptions): Promise<TurnCompletionResult> {
  const timeoutMs = opts.timeoutMs ?? 450_000;
  const pollIntervalMs = opts.pollIntervalMs ?? 500;
  const statusIntervalMs = opts.statusIntervalMs ?? 5_000;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;

  const start = now();
  let lastStatusAt = start;

  while (now() - start <= timeoutMs) {
    const state = await opts.poll();

    if (state.permission && state.permission.actions.length > 0) {
      return { status: 'permission', permission: state.permission };
    }

    if (state.modal) {
      return { status: 'modal', modal: state.modal };
    }

    const fingerprintChanged =
      state.assistantTurnCount > opts.before.assistantTurnCount ||
      (state.lastAssistantText.trim().length > 0 && state.lastAssistantHash !== opts.before.lastAssistantHash);

    if (!state.isGenerating && fingerprintChanged) {
      return {
        status: 'completed',
        text: state.lastAssistantText,
        snapshot: {
          assistantTurnCount: state.assistantTurnCount,
          lastAssistantHash: state.lastAssistantHash,
          capturedAt: now(),
        },
      };
    }

    const elapsedMs = now() - start;
    if (opts.onStatus && elapsedMs - (lastStatusAt - start) >= statusIntervalMs) {
      lastStatusAt = now();
      await opts.onStatus(Math.floor(elapsedMs / 1000));
    }

    await sleep(pollIntervalMs);
  }

  return { status: 'timeout' };
}

export interface PromptAction {
  label: string;
  role: 'allow' | 'deny';
}

export interface DetectedDesktopPrompt {
  kind: 'permission' | 'modal';
  header: string;
  actions: PromptAction[];
  options?: string[];
  conversationId?: string;
  conversationTitle?: string;
}

export interface TrackedDesktopPrompt extends DetectedDesktopPrompt {
  requestId: string;
  signature: string;
  firstSeenAt: number;
  notified: boolean;
  resolvedByTelegram: boolean;
}

export interface DesktopPromptWatcherOptions {
  delayMs?: number;
  pollIntervalMs?: number;
  detectPrompt: () => Promise<DetectedDesktopPrompt | null>;
  isBusy: () => boolean;
  onPromptDue: (prompt: TrackedDesktopPrompt) => Promise<void>;
  onResolvedOnDesktop: (prompt: TrackedDesktopPrompt) => Promise<void>;
  now?: () => number;
}

/** Watches desktop Antigravity UI and forwards unanswered prompts after delayMs. */
export class DesktopPromptWatcher {
  private readonly delayMs: number;
  private readonly pollIntervalMs: number;
  private readonly detectPrompt: () => Promise<DetectedDesktopPrompt | null>;
  private readonly isBusy: () => boolean;
  private readonly onPromptDue: (prompt: TrackedDesktopPrompt) => Promise<void>;
  private readonly onResolvedOnDesktop: (prompt: TrackedDesktopPrompt) => Promise<void>;
  private readonly now: () => number;

  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private seq = 0;
  private active: TrackedDesktopPrompt | null = null;
  private suppressedSig: string | null = null;

  constructor(opts: DesktopPromptWatcherOptions) {
    this.delayMs = opts.delayMs ?? 10_000;
    this.pollIntervalMs = opts.pollIntervalMs ?? 2_000;
    this.detectPrompt = opts.detectPrompt;
    this.isBusy = opts.isBusy;
    this.onPromptDue = opts.onPromptDue;
    this.onResolvedOnDesktop = opts.onResolvedOnDesktop;
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getActiveRequestId(): string | null {
    return this.active?.requestId ?? null;
  }

  getPromptByRequestId(requestId: string): TrackedDesktopPrompt | null {
    return this.active && this.active.requestId === requestId ? this.active : null;
  }

  markResolvedByTelegram(requestId: string): void {
    if (this.active && this.active.requestId === requestId) {
      this.active.resolvedByTelegram = true;
    }
  }

  /** Suppress a prompt signature already surfaced inline during a Telegram turn. */
  suppressPrompt(prompt: { kind: 'permission' | 'modal'; header: string; actions?: { label: string }[]; options?: string[] }): void {
    const acts = (prompt.actions ?? []).map((a) => a.label).join(',');
    const opts = (prompt.options ?? []).join(',');
    this.suppressedSig = `${prompt.kind}|${prompt.header}|${acts}|${opts}`;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (this.isBusy()) {
        this.active = null;
        return;
      }

      const detected = await this.detectPrompt().catch(() => null);
      if (!detected) {
        this.suppressedSig = null;
        const prev = this.active;
        this.active = null;
        if (prev && prev.notified && !prev.resolvedByTelegram) {
          await this.onResolvedOnDesktop(prev).catch((err) => {
            console.error('[DesktopPromptWatcher] onResolvedOnDesktop failed:', err);
          });
        }
        return;
      }

      const sig = `${detected.kind}|${detected.header}|${detected.actions.map((a) => a.label).join(',')}|${(detected.options ?? []).join(',')}`;
      if (this.suppressedSig === sig) {
        return;
      }
      this.suppressedSig = null;
      const t = this.now();

      if (!this.active || this.active.signature !== sig) {
        this.active = {
          ...detected,
          requestId: `dp-${++this.seq}`,
          signature: sig,
          firstSeenAt: t,
          notified: false,
          resolvedByTelegram: false,
        };
        return;
      }

      if (!this.active.notified && t - this.active.firstSeenAt >= this.delayMs) {
        const currentReqId = this.active.requestId;
        this.active.notified = true;
        await this.onPromptDue(this.active).catch((err) => {
          console.error('[DesktopPromptWatcher] onPromptDue failed:', err);
          if (this.active && this.active.requestId === currentReqId) {
            this.active.notified = false;
          }
        });
      }
    } finally {
      this.ticking = false;
    }
  }
}

export interface HostExitWatcherOptions {
  isAlive: () => Promise<boolean>;
  onHostExited: () => void | Promise<void>;
  pollIntervalMs?: number;
  missThreshold?: number;
}

/** Probe whether the local Antigravity CDP HTTP endpoint is reachable. */
export async function isCdpHostAlive(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Watches the Antigravity host and invokes onHostExited once the host has been
 * observed alive and subsequently fails `missThreshold` consecutive probes.
 */
export class HostExitWatcher {
  private readonly pollIntervalMs: number;
  private readonly missThreshold: number;
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private seenAlive = false;
  private consecutiveMisses = 0;
  private triggered = false;

  constructor(private readonly opts: HostExitWatcherOptions) {
    this.pollIntervalMs = opts.pollIntervalMs ?? 3000;
    this.missThreshold = opts.missThreshold ?? 2;
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.polling || this.triggered) return;
    this.polling = true;
    try {
      const alive = await this.opts.isAlive().catch(() => false);
      if (alive) {
        this.seenAlive = true;
        this.consecutiveMisses = 0;
        return;
      }
      if (!this.seenAlive) return;
      this.consecutiveMisses++;
      if (this.consecutiveMisses >= this.missThreshold) {
        this.triggered = true;
        this.stop();
        await this.opts.onHostExited();
      }
    } finally {
      this.polling = false;
    }
  }
}

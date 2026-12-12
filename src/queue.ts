/** Single-lane FIFO task queue to serialize all Antigravity CDP chat operations. */
export class TaskQueue {
  private tail: Promise<void> = Promise.resolve();
  private active = 0;
  private queued = 0;

  get isBusy(): boolean {
    return this.active > 0 || this.queued > 0;
  }

  get pendingCount(): number {
    return this.queued;
  }

  enqueue<T>(_label: string, fn: () => Promise<T>): Promise<T> {
    this.queued++;
    const run = this.tail.then(async () => {
      this.queued--;
      this.active++;
      try {
        return await fn();
      } finally {
        this.active--;
      }
    });
    // Keep the chain alive even if a task throws
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

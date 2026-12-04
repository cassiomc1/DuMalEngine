/**
 * Budgeted asynchronous asset streaming, modelled on The-Forge `ResourceLoader`: callers queue work,
 * the loader dispatches as much as a per-frame cost budget and a concurrency limit allow, and
 * `SyncToken`-style sequence numbers tell a caller when a request is really done.
 */
export interface StreamRequest<T> {
  /** Stable identity; queueing the same key twice shares one load. */
  key: string;
  /** Starts the work. Only called once the budget allows it. */
  load: () => Promise<T> | T;
  /** Cost charged against `budgetBytes` (bytes, or any unit you like). Defaults to 1. */
  bytes?: number;
  /** Higher runs first; equal priorities keep insertion order. */
  priority?: number;
}

export interface StreamingLoaderOptions {
  /** Cost `update()` may dispatch per call. */
  budgetBytes?: number;
  /** Loads allowed in flight at once. */
  maxConcurrent?: number;
}

export interface StreamingStats {
  queued: number;
  active: number;
  completed: number;
  failed: number;
  cancelled: number;
  queuedBytes: number;
  activeBytes: number;
  completedBytes: number;
}

/** Rejection reason of a cancelled request. */
export class StreamingCancelledError extends Error {
  constructor(readonly key: string) {
    super(`Streaming request "${key}" was cancelled`);
    this.name = 'StreamingCancelledError';
  }
}

interface Entry<T = unknown> {
  key: string;
  seq: number;
  bytes: number;
  priority: number;
  order: number;
  load: () => Promise<T> | T;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
  promise: Promise<T>;
  state: 'queued' | 'active';
  cancelled: boolean;
}

/**
 * Priority queue with a cost budget. Nothing loads until `update()` runs, which keeps the cost of a
 * frame predictable; `pump()` drains the queue for tools, tests and level-loading screens.
 */
export class StreamingLoader {
  readonly budgetBytes: number;
  readonly maxConcurrent: number;

  private readonly queued: Entry[] = [];
  private readonly activeEntries = new Map<string, Entry>();
  private readonly known = new Map<string, Entry>();
  private readonly doneSeqs = new Set<number>();
  private readonly idleWaiters: Array<() => void> = [];
  private readonly settledWaiters: Array<() => void> = [];
  private readonly listeners: Array<(stats: StreamingStats) => void> = [];

  private queueOrder = 0;
  private sequence = 0;
  private completedToken = 0;
  private activeBytes = 0;
  private queuedBytes = 0;
  private completedBytes = 0;
  private completedCount = 0;
  private failedCount = 0;
  private cancelledCount = 0;
  private disposed = false;

  constructor(options: StreamingLoaderOptions = {}) {
    this.budgetBytes = Math.max(1, options.budgetBytes ?? 8 * 1024 * 1024);
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 4);
  }

  /** Queues a load. Repeating a key returns the promise of the request already known. */
  enqueue<T>(request: StreamRequest<T>): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('StreamingLoader is disposed'));
    const known = this.known.get(request.key);
    if (known) return known.promise as Promise<T>;

    const bytes = Math.max(0, request.bytes ?? 1);
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    const entry: Entry<T> = {
      key: request.key,
      seq: ++this.sequence,
      bytes,
      priority: request.priority ?? 0,
      order: ++this.queueOrder,
      load: request.load,
      resolve,
      reject,
      promise,
      state: 'queued',
      cancelled: false,
    };

    this.known.set(entry.key, entry as Entry);
    this.queued.push(entry as Entry);
    this.queuedBytes += bytes;
    this.emit();
    return promise;
  }

  /** Dispatches queued work while the budget and concurrency limit allow. Returns how many started. */
  update(): number {
    if (this.disposed) return 0;
    let dispatched = 0;
    while (this.activeEntries.size < this.maxConcurrent) {
      const next = this.pickNext();
      if (!next) break;
      // A job larger than the whole budget still runs on an idle loader, so it can never starve.
      const fits = this.activeBytes + next.bytes <= this.budgetBytes;
      if (!fits && this.activeEntries.size > 0) break;
      this.start(next);
      dispatched++;
    }
    return dispatched;
  }

  /** True when nothing is queued and nothing is in flight. */
  get idle(): boolean {
    return this.queued.length === 0 && this.activeEntries.size === 0;
  }

  /** Forge's `allResourceLoadsCompleted()`: every queued and in-flight request has settled. */
  completed(): boolean {
    return this.idle;
  }

  /** Sequence number of the newest request for which everything at or below it has settled. */
  get lastCompletedToken(): number {
    return this.completedToken;
  }

  /** Forge's `isTokenCompleted()`. */
  isTokenCompleted(token: number): boolean {
    return token <= this.completedToken;
  }

  /** Highest sequence number handed out so far; store it, then wait on it with `isTokenCompleted`. */
  get lastEnqueuedToken(): number {
    return this.sequence;
  }

  /** Resolves when the queue has drained and every load settled. */
  whenIdle(): Promise<void> {
    if (this.idle) return Promise.resolve();
    return new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }

  /** Resolves once nothing is in flight, even while more work is still queued. */
  whenSettled(): Promise<void> {
    if (this.activeEntries.size === 0) return Promise.resolve();
    return new Promise<void>((resolve) => this.settledWaiters.push(resolve));
  }

  /** `update()` in a loop until idle. Useful for load screens, tools and tests. */
  async pump(): Promise<void> {
    let guard = 0;
    while (!this.idle) {
      if (this.update() === 0 && this.activeEntries.size === 0) break;
      await this.whenSettled();
      if (++guard > 10_000) break;
    }
  }

  /** Drops a request. A queued one never starts its load; an active one is ignored when it settles. */
  cancel(key: string): boolean {
    const entry = this.known.get(key);
    if (!entry || entry.cancelled) return false;
    entry.cancelled = true;
    entry.reject(new StreamingCancelledError(key));
    this.cancelledCount++;
    // Forget the key at once so the caller can queue it again; the old load finishes untracked.
    if (this.known.get(key) === entry) this.known.delete(key);

    if (entry.state === 'queued') {
      const index = this.queued.indexOf(entry);
      if (index >= 0) this.queued.splice(index, 1);
      this.queuedBytes -= entry.bytes;
      this.markDone(entry.seq);
      this.emit();
      this.settle();
    }
    return true;
  }

  /** Rejects everything outstanding and stops accepting work. */
  dispose(): void {
    this.disposed = true;
    for (const entry of [...this.queued, ...this.activeEntries.values()]) {
      entry.cancelled = true;
      entry.reject(new StreamingCancelledError(entry.key));
    }
    this.queued.length = 0;
    this.activeEntries.clear();
    this.known.clear();
    this.queuedBytes = 0;
    this.activeBytes = 0;
    this.settle();
  }

  get stats(): StreamingStats {
    return {
      queued: this.queued.length,
      active: this.activeEntries.size,
      completed: this.completedCount,
      failed: this.failedCount,
      cancelled: this.cancelledCount,
      queuedBytes: this.queuedBytes,
      activeBytes: this.activeBytes,
      completedBytes: this.completedBytes,
    };
  }

  onProgress(listener: (stats: StreamingStats) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) this.listeners.splice(index, 1);
    };
  }

  private pickNext(): Entry | null {
    let best: Entry | null = null;
    for (const entry of this.queued) {
      // A cancelled key can be queued again while its old load is still in flight; it waits.
      if (this.activeEntries.has(entry.key)) continue;
      if (!best || entry.priority > best.priority || (entry.priority === best.priority && entry.order < best.order)) {
        best = entry;
      }
    }
    return best;
  }

  private start(entry: Entry): void {
    const index = this.queued.indexOf(entry);
    if (index >= 0) this.queued.splice(index, 1);
    this.queuedBytes -= entry.bytes;
    entry.state = 'active';
    this.activeEntries.set(entry.key, entry);
    this.activeBytes += entry.bytes;
    this.emit();

    let pending: Promise<unknown>;
    try {
      // Called synchronously so a queued load starts in the same `update()` that dispatched it.
      pending = Promise.resolve(entry.load());
    } catch (error) {
      pending = Promise.reject(error);
    }

    pending
      .then(
        (value) => {
          this.completedCount++;
          this.completedBytes += entry.bytes;
          if (!entry.cancelled) entry.resolve(value);
        },
        (error) => {
          this.failedCount++;
          if (!entry.cancelled) entry.reject(error);
        },
      )
      .then(() => {
        // Identity checks: a cancelled key may already have been queued again under the same name.
        if (this.activeEntries.get(entry.key) === entry) {
          this.activeEntries.delete(entry.key);
          this.activeBytes -= entry.bytes;
        }
        if (this.known.get(entry.key) === entry) this.known.delete(entry.key);
        this.markDone(entry.seq);
        this.emit();
        this.settle();
      });
  }

  private markDone(seq: number): void {
    this.doneSeqs.add(seq);
    while (this.doneSeqs.delete(this.completedToken + 1)) {
      this.completedToken++;
    }
  }

  private settle(): void {
    if (this.activeEntries.size === 0) {
      const settled = this.settledWaiters.splice(0, this.settledWaiters.length);
      for (const resolve of settled) resolve();
    }
    if (!this.idle) return;
    const waiters = this.idleWaiters.splice(0, this.idleWaiters.length);
    for (const resolve of waiters) resolve();
  }

  private emit(): void {
    if (this.listeners.length === 0) return;
    const stats = this.stats;
    for (const listener of this.listeners) listener(stats);
  }
}

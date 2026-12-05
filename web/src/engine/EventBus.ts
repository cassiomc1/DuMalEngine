export interface EventRecord<K extends string = string, P = unknown> {
  type: K;
  payload: P;
  timestamp: number;
}

export type EventHandler<P = unknown> = (payload: P) => void;

/**
 * Lightweight, strongly-typed pub/sub EventBus with a bounded event log
 * so gameplay systems, UI, and AI agents can observe and react to game events.
 */
export class EventBus<Events extends Record<string, unknown> = Record<string, unknown>> {
  private readonly listeners = new Map<string, Set<EventHandler<unknown>>>();
  private readonly history: EventRecord[] = [];
  private readonly maxHistory: number;

  constructor(maxHistory = 100) {
    this.maxHistory = Math.max(0, maxHistory);
  }

  on<K extends keyof Events & string>(type: K, handler: EventHandler<Events[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(handler as EventHandler<unknown>);
    return () => this.off(type, handler);
  }

  once<K extends keyof Events & string>(type: K, handler: EventHandler<Events[K]>): () => void {
    const wrapped: EventHandler<Events[K]> = (payload) => {
      this.off(type, wrapped);
      handler(payload);
    };
    return this.on(type, wrapped);
  }

  off<K extends keyof Events & string>(type: K, handler: EventHandler<Events[K]>): void {
    const set = this.listeners.get(type);
    if (!set) return;
    set.delete(handler as EventHandler<unknown>);
    if (set.size === 0) this.listeners.delete(type);
  }

  emit<K extends keyof Events & string>(type: K, payload: Events[K]): void {
    if (this.maxHistory > 0) {
      this.history.push({ type, payload, timestamp: Date.now() });
      if (this.history.length > this.maxHistory) {
        this.history.shift();
      }
    }
    const set = this.listeners.get(type);
    if (!set) return;
    for (const handler of Array.from(set)) {
      handler(payload);
    }
  }

  getHistory(type?: keyof Events & string): EventRecord[] {
    if (!type) return [...this.history];
    return this.history.filter((e) => e.type === type);
  }

  clearHistory(): void {
    this.history.length = 0;
  }

  clear(): void {
    this.listeners.clear();
    this.history.length = 0;
  }

  listenerCount(type?: keyof Events & string): number {
    if (type) return this.listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }
}

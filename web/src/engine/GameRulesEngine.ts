import type { EntityWorld } from './EntityWorld';
import type { EventBus } from './EventBus';
import type { Vec3Tuple } from './SceneBlueprint';

export type ComparisonOp = '==' | '!=' | '>' | '>=' | '<' | '<=';

export type GameRuleTrigger =
  | {
      type: 'on_proximity';
      /** Name of the moving actor entity (e.g. "Player") */
      actorName: string;
      /** Target point OR target entity name */
      targetPosition?: Vec3Tuple;
      targetEntityName?: string;
      radius: number;
    }
  | {
      type: 'on_var_threshold';
      varName: string;
      op: ComparisonOp;
      value: number | string | boolean;
    }
  | {
      type: 'on_timer';
      seconds: number;
      repeat?: boolean;
    }
  | {
      type: 'on_event';
      eventName: string;
    };

export type GameRuleAction =
  | { type: 'set_var'; varName: string; value: number | string | boolean }
  | { type: 'add_var'; varName: string; delta: number }
  | { type: 'set_visible'; entityName: string; visible: boolean }
  | { type: 'remove_entity'; entityName: string }
  | { type: 'emit_event'; eventName: string; payload?: unknown }
  | { type: 'play_sfx'; sound: string }
  | { type: 'win_game'; reason?: string }
  | { type: 'lose_game'; reason?: string }
  | { type: 'log'; message: string };

export interface GameRule {
  id: string;
  description?: string;
  trigger: GameRuleTrigger;
  actions: GameRuleAction[];
  once?: boolean;
  cooldown?: number;
}

export interface GameRulesConfig {
  vars?: Record<string, number | string | boolean>;
  rules?: GameRule[];
}

export type GameStatus = 'playing' | 'won' | 'lost';

export interface GameRulesSnapshot {
  status: GameStatus;
  outcomeReason: string | null;
  elapsed: number;
  vars: Record<string, number | string | boolean>;
  firedRules: Record<string, number>;
  logs: string[];
}

export interface GameRulesCallbacks {
  onPlaySfx?: (sound: string) => void;
  onStatusChange?: (status: GameStatus, reason: string | null) => void;
}

function compare(actual: number | string | boolean | undefined, op: ComparisonOp, target: number | string | boolean): boolean {
  if (actual === undefined) return false;
  switch (op) {
    case '==':
      return actual === target;
    case '!=':
      return actual !== target;
    case '>':
      return typeof actual === 'number' && typeof target === 'number' && actual > target;
    case '>=':
      return typeof actual === 'number' && typeof target === 'number' && actual >= target;
    case '<':
      return typeof actual === 'number' && typeof target === 'number' && actual < target;
    case '<=':
      return typeof actual === 'number' && typeof target === 'number' && actual <= target;
  }
}

/**
 * Declarative, deterministic gameplay rules & trigger engine.
 * Allows AI agents and designers to wire collectibles, doors, hazards, timers,
 * objectives, and win/lose conditions as pure JSON data — zero eval(), 100% testable.
 */
export class GameRulesEngine {
  private readonly world: EntityWorld;
  private readonly bus?: EventBus<Record<string, unknown>>;
  private readonly callbacks: GameRulesCallbacks;
  private readonly rules: GameRule[] = [];
  private readonly vars = new Map<string, number | string | boolean>();
  private readonly firedCount = new Map<string, number>();
  private readonly lastFiredAt = new Map<string, number>();
  private readonly timerNextAt = new Map<string, number>();
  private readonly pendingEvents: string[] = [];
  private readonly busUnsubscribers: Array<() => void> = [];
  private readonly logs: string[] = [];

  private status: GameStatus = 'playing';
  private outcomeReason: string | null = null;
  private elapsed = 0;

  constructor(
    world: EntityWorld,
    config: GameRulesConfig = {},
    options: { bus?: EventBus<Record<string, unknown>>; callbacks?: GameRulesCallbacks } = {}
  ) {
    this.world = world;
    this.bus = options.bus;
    this.callbacks = options.callbacks ?? {};
    this.load(config);
  }

  load(config: GameRulesConfig): void {
    this.reset();
    if (config.vars) {
      for (const [k, v] of Object.entries(config.vars)) {
        this.vars.set(k, v);
      }
    }
    if (config.rules) {
      for (const rule of config.rules) {
        this.addRule(rule);
      }
    }
  }

  addRule(rule: GameRule): void {
    this.rules.push(rule);
    if (rule.trigger.type === 'on_timer') {
      this.timerNextAt.set(rule.id, this.elapsed + Math.max(0, rule.trigger.seconds));
    } else if (rule.trigger.type === 'on_event' && this.bus) {
      const eventName = rule.trigger.eventName;
      const unsub = this.bus.on(eventName, () => {
        this.pendingEvents.push(eventName);
      });
      this.busUnsubscribers.push(unsub);
    }
  }

  setVar(name: string, value: number | string | boolean): void {
    this.vars.set(name, value);
  }

  getVar(name: string): number | string | boolean | undefined {
    return this.vars.get(name);
  }

  triggerEvent(eventName: string): void {
    this.pendingEvents.push(eventName);
  }

  update(dt: number): void {
    if (this.status !== 'playing') return;
    this.elapsed += Math.max(0, dt);

    const eventsThisTick = this.pendingEvents.splice(0, this.pendingEvents.length);

    for (const rule of this.rules) {
      if (this.status !== 'playing') break;

      const count = this.firedCount.get(rule.id) ?? 0;
      if (rule.once && count > 0) continue;

      if (rule.cooldown && count > 0) {
        const last = this.lastFiredAt.get(rule.id) ?? -Infinity;
        if (this.elapsed - last < rule.cooldown) continue;
      }

      if (this.evaluateTrigger(rule, eventsThisTick)) {
        this.firedCount.set(rule.id, count + 1);
        this.lastFiredAt.set(rule.id, this.elapsed);
        this.executeActions(rule.actions);
      }
    }
  }

  private evaluateTrigger(rule: GameRule, eventsThisTick: string[]): boolean {
    const t = rule.trigger;
    switch (t.type) {
      case 'on_proximity': {
        const actor = this.world.getEntityByName(t.actorName);
        if (!actor || !actor.active || !actor.components.transform) return false;
        const ap = actor.components.transform.position;

        let tx: number;
        let ty: number;
        let tz: number;
        if (t.targetEntityName) {
          const target = this.world.getEntityByName(t.targetEntityName);
          if (!target || !target.active || !target.components.transform) return false;
          const tp = target.components.transform.position;
          tx = tp.x;
          ty = tp.y;
          tz = tp.z;
        } else if (t.targetPosition) {
          [tx, ty, tz] = t.targetPosition;
        } else {
          return false;
        }

        const dx = ap.x - tx;
        const dy = ap.y - ty;
        const dz = ap.z - tz;
        return dx * dx + dy * dy + dz * dz <= t.radius * t.radius;
      }
      case 'on_var_threshold':
        return compare(this.vars.get(t.varName), t.op, t.value);
      case 'on_timer': {
        const due = this.timerNextAt.get(rule.id) ?? Infinity;
        if (this.elapsed >= due) {
          if (t.repeat) {
            this.timerNextAt.set(rule.id, this.elapsed + Math.max(0.001, t.seconds));
          } else {
            this.timerNextAt.set(rule.id, Infinity);
          }
          return true;
        }
        return false;
      }
      case 'on_event':
        return eventsThisTick.includes(t.eventName);
    }
  }

  private executeActions(actions: GameRuleAction[]): void {
    for (const action of actions) {
      switch (action.type) {
        case 'set_var':
          this.vars.set(action.varName, action.value);
          break;
        case 'add_var': {
          const prev = this.vars.get(action.varName);
          const num = typeof prev === 'number' ? prev : 0;
          this.vars.set(action.varName, num + action.delta);
          break;
        }
        case 'set_visible': {
          const target = this.world.getEntityByName(action.entityName);
          if (target) this.world.setEntityVisible(target.id, action.visible);
          break;
        }
        case 'remove_entity': {
          const target = this.world.getEntityByName(action.entityName);
          if (target) this.world.removeEntity(target.id);
          break;
        }
        case 'emit_event':
          this.bus?.emit(action.eventName, action.payload);
          this.pendingEvents.push(action.eventName);
          break;
        case 'play_sfx':
          this.callbacks.onPlaySfx?.(action.sound);
          break;
        case 'win_game':
          this.status = 'won';
          this.outcomeReason = action.reason ?? 'Objective completed';
          this.callbacks.onStatusChange?.('won', this.outcomeReason);
          break;
        case 'lose_game':
          this.status = 'lost';
          this.outcomeReason = action.reason ?? 'Defeat condition reached';
          this.callbacks.onStatusChange?.('lost', this.outcomeReason);
          break;
        case 'log':
          this.logs.push(action.message);
          break;
      }
    }
  }

  getState(): GameRulesSnapshot {
    return {
      status: this.status,
      outcomeReason: this.outcomeReason,
      elapsed: Math.round(this.elapsed * 1000) / 1000,
      vars: Object.fromEntries(this.vars.entries()),
      firedRules: Object.fromEntries(this.firedCount.entries()),
      logs: [...this.logs],
    };
  }

  reset(): void {
    for (const unsub of this.busUnsubscribers) unsub();
    this.busUnsubscribers.length = 0;
    this.rules.length = 0;
    this.vars.clear();
    this.firedCount.clear();
    this.lastFiredAt.clear();
    this.timerNextAt.clear();
    this.pendingEvents.length = 0;
    this.logs.length = 0;
    this.status = 'playing';
    this.outcomeReason = null;
    this.elapsed = 0;
  }

  dispose(): void {
    this.reset();
  }
}

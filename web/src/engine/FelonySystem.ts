/**
 * DuMalEngine — REDRIVER2 Felony Rating & Pursuit Dispatch
 *
 * Driver 2 never spawns a cop for a crime directly. Every crime is a *report* (`NoteFelony`): a
 * report only counts if the player has done it long enough (`occurrenceDelay`, the sustained checks
 * of `CheckPlayerMiscFelonies`), if a cop can see it (`CopsCanSeePlayer`, except stealing a cop car),
 * and if the same crime has not been reported within its silence window (`reoccurrenceDelay`).
 *
 * The report itself is worth points that depend on how hot the player already is: while placid the
 * crime is worth its `placid` value, while angry it is worth `angry` scaled by `pursuitFelonyScale`
 * (`initialFelonyValue`). The rating (`GetPlayerFelony`) then decides everything by itself, as the
 * thresholds in `felony.h` do: past `PURSUIT` the cops chase, past `ROADBLOCK` the next crossing
 * asks for a roadblock after a delay and a jitter (`roadblockDelayDiff`, `Random2`). `AdjustFelony`
 * cools the rating by a point every 31 frames while it is below the pursuit threshold and raises it
 * by a point every 31 frames while the cops see the player, up to `FELONY_MAX_VALUE`.
 *
 * This is that bookkeeping, with no road, car or speech dependency: the game feeds it crimes (the
 * sustained reports are `sustain()`, which the wrong-way, no-lights and reckless checks use) and
 * listens for the roadblock request, while `pursued` and `roadblockWanted` are read straight from
 * the rating. Frames are fixed 1/60 s steps, so a replay is deterministic when `random` is seeded
 * (use `createPrng()` from the 2D engine).
 */

/**
 * Crime ids, as the original's `FELONY_VALUE`/`FELONY_DELAY` tables index them (`NoteFelony`'s debug
 * switch names them): id 0 is reserved and every id up to `COP_CAR_THEFT` has its own rate limit,
 * silence window and points.
 */
export const FELONY = {
  NONE: 0,
  PEDESTRIAN_SCARE: 1,
  SPEEDING: 2,
  RED_LIGHT: 3,
  VEHICLE_COLLISION: 4,
  COP_COLLISION: 5,
  BUILDING_COLLISION: 6,
  PROPERTY_DAMAGE: 7,
  WRONG_WAY: 8,
  NO_LIGHTS: 9,
  RECKLESS_DRIVING: 10,
  COP_CAR_THEFT: 11,
} as const;

export type FelonyKind = (typeof FELONY)[keyof typeof FELONY];

/** Every crime id, `NONE` first, so a HUD can walk the whole table. */
export const FELONY_KINDS: readonly FelonyKind[] = [
  FELONY.NONE,
  FELONY.PEDESTRIAN_SCARE,
  FELONY.SPEEDING,
  FELONY.RED_LIGHT,
  FELONY.VEHICLE_COLLISION,
  FELONY.COP_COLLISION,
  FELONY.BUILDING_COLLISION,
  FELONY.PROPERTY_DAMAGE,
  FELONY.WRONG_WAY,
  FELONY.NO_LIGHTS,
  FELONY.RECKLESS_DRIVING,
  FELONY.COP_CAR_THEFT,
];

/** `FELONY_PURSUIT_MIN_VALUE`, `FELONY_ROADBLOCK_MIN_VALUE` and `FELONY_MAX_VALUE`. */
export const FELONY_LIMITS = {
  /** Above this rating the cops pursue; at or below it the rating cools down. */
  PURSUIT: 658,
  /** Above this rating the next report asks for a roadblock. */
  ROADBLOCK: 1318,
  /** The rating never goes higher. */
  MAX: 4096,
} as const;

/** `4096` in the original: the scale of a report made at full strength. */
export const FELONY_SCALE = {
  FULL: 4096,
} as const;

export interface FelonyRule {
  /** Sustained frames a crime needs before it is reported (`occurrenceDelay`). */
  occurrenceDelay: number;
  /** Frames of silence after a report before the same crime counts again (`reoccurrenceDelay`). */
  reoccurrenceDelay: number;
  /** Points while the player is still placid (`initialFelonyValue.placid`). */
  placid: number;
  /** Points while the player is already pursued, scaled by `pursuitScale` (`initialFelonyValue.angry`). */
  angry: number;
}

/** The original's tuned tables (`initialOccurrenceDelay`, `initialReccurrenceDelay`, `initialFelonyValue`). */
export const FELONY_RULES: Readonly<Record<FelonyKind, FelonyRule>> = {
  [FELONY.NONE]: { occurrenceDelay: 24, reoccurrenceDelay: 128, placid: 659, angry: 0 },
  [FELONY.PEDESTRIAN_SCARE]: { occurrenceDelay: 0, reoccurrenceDelay: 0, placid: 659, angry: 75 },
  [FELONY.SPEEDING]: { occurrenceDelay: 0, reoccurrenceDelay: 128, placid: 659, angry: 0 },
  [FELONY.RED_LIGHT]: { occurrenceDelay: 0, reoccurrenceDelay: 64, placid: 659, angry: 0 },
  [FELONY.VEHICLE_COLLISION]: { occurrenceDelay: 0, reoccurrenceDelay: 64, placid: 659, angry: 659 },
  [FELONY.COP_COLLISION]: { occurrenceDelay: 0, reoccurrenceDelay: 32, placid: 1318, angry: 659 },
  [FELONY.BUILDING_COLLISION]: { occurrenceDelay: 0, reoccurrenceDelay: 32, placid: 659, angry: 659 },
  [FELONY.PROPERTY_DAMAGE]: { occurrenceDelay: 0, reoccurrenceDelay: 0, placid: 659, angry: 25 },
  [FELONY.WRONG_WAY]: { occurrenceDelay: 24, reoccurrenceDelay: 128, placid: 659, angry: 0 },
  [FELONY.NO_LIGHTS]: { occurrenceDelay: 0, reoccurrenceDelay: 256, placid: 659, angry: 0 },
  [FELONY.RECKLESS_DRIVING]: { occurrenceDelay: 24, reoccurrenceDelay: 0, placid: 659, angry: 0 },
  [FELONY.COP_CAR_THEFT]: { occurrenceDelay: 0, reoccurrenceDelay: 0, placid: 4096, angry: 0 },
};

export interface FelonySystemOptions {
  /** Per-crime overrides of `FELONY_RULES` (a game with its own wanted levels). */
  rules?: Partial<Record<FelonyKind, Partial<FelonyRule>>>;
  /** `pursuitFelonyScale`, 0–4096: how much an angry crime is still worth (default 4096). */
  pursuitScale?: number;
  /** Frames between two points of increase while the cops see the player (default 31). */
  increaseFrames?: number;
  /** Frames between two points of cooling down (default 31). */
  decreaseFrames?: number;
  /** Base frames before a requested roadblock is sent (default 128). */
  roadblockDelay?: number;
  /** Random source for the roadblock jitter, `0`–`1` (defaults to `Math.random`; seed it to replay). */
  random?: () => number;
  /** A crime was counted for the first time: play the cop line here. */
  onFirstOffence?: (kind: FelonyKind) => void;
  /** The rating crossed `FELONY_LIMITS.ROADBLOCK`: send a roadblock after `delay` frames. */
  onRoadblock?: (delay: number) => void;
}

export interface FelonySnapshot {
  rating: number;
  witnesses: boolean;
  onFoot: boolean;
  offences: number;
  /** Frames left before each crime counts again, by crime id. */
  cooldowns: number[];
  /** Sustained frames gathered towards each crime, by crime id. */
  occurrences: number[];
}

/** Wanted/pursuit rating over 1/60 s fixed frames, as `felonyData` and `AdjustFelony` keep it. */
export class FelonySystem {
  private readonly rules: Record<FelonyKind, FelonyRule>;
  private pursuitScale: number;
  private increaseFrames: number;
  private decreaseFrames: number;
  private roadblockDelay: number;
  private readonly random: () => number;
  private readonly onFirstOffence?: (kind: FelonyKind) => void;
  private readonly onRoadblock?: (delay: number) => void;

  private readonly cooldowns = new Int32Array(FELONY_KINDS.length);
  private readonly occurrences = new Int32Array(FELONY_KINDS.length);
  private increaseTimer = 0;
  private decreaseTimer = 0;
  private currentRating = 0;
  private offenceCount = 0;
  private copsSeePlayer = false;

  /** A player on foot cannot commit a driving felony: a report is counted and dropped (default false). */
  playerOnFoot = false;

  constructor(options: FelonySystemOptions = {}) {
    this.rules = {} as Record<FelonyKind, FelonyRule>;
    for (const kind of FELONY_KINDS) {
      this.rules[kind] = { ...FELONY_RULES[kind], ...options.rules?.[kind] };
    }
    this.pursuitScale = Math.max(0, Math.min(4096, Math.floor(options.pursuitScale ?? 4096)));
    this.increaseFrames = Math.max(1, Math.floor(options.increaseFrames ?? 31));
    this.decreaseFrames = Math.max(1, Math.floor(options.decreaseFrames ?? 31));
    this.roadblockDelay = Math.max(0, Math.floor(options.roadblockDelay ?? 128));
    this.random = options.random ?? Math.random;
    this.onFirstOffence = options.onFirstOffence;
    this.onRoadblock = options.onRoadblock;
  }

  /** `GetPlayerFelony` — the points the player has collected; every threshold is read from it. */
  get rating(): number {
    return this.currentRating;
  }

  /** `CopsCanSeePlayer`: without a witness only stealing a cop car is reported. */
  get witnesses(): boolean {
    return this.copsSeePlayer;
  }

  set witnesses(seen: boolean) {
    this.copsSeePlayer = seen;
  }

  /** True past `FELONY_PURSUIT_MIN_VALUE`: the cops chase. */
  get pursued(): boolean {
    return this.currentRating > FELONY_LIMITS.PURSUIT;
  }

  /** True past `FELONY_ROADBLOCK_MIN_VALUE`: the next report asks for a roadblock. */
  get roadblockWanted(): boolean {
    return this.currentRating > FELONY_LIMITS.ROADBLOCK;
  }

  /** Reports counted since the last `reset()`. */
  get offences(): number {
    return this.offenceCount;
  }

  /** `pursuitFelonyScale`: how much an angry crime is still worth, 0–4096. */
  get scale(): number {
    return this.pursuitScale;
  }

  set scale(pursuitScale: number) {
    this.pursuitScale = Math.max(0, Math.min(4096, Math.floor(pursuitScale)));
  }

  /** Frames left before `kind` can be reported again (`reoccurrenceDelay.current`). */
  cooldownOf(kind: FelonyKind): number {
    return this.cooldowns[kind];
  }

  /** Sustained frames gathered towards `kind` so far (`occurrenceDelay.current`). */
  occurrenceOf(kind: FelonyKind): number {
    return this.occurrences[kind];
  }

  /**
   * `NoteFelony` — reports a crime. Returns whether it counted: a crime has to pass its rate limit,
   * have a witness (unless it is stealing a cop car) and wait out its silence window. A counted
   * report adds its points, asks for a roadblock when it crosses the threshold and calls
   * `onFirstOffence` the first time.
   */
  note(kind: FelonyKind, scale = FELONY_SCALE.FULL): boolean {
    const rule = this.rules[kind];
    if (!rule) return false;
    // Sustained crimes gather frames first: 24 frames of wrong-way driving, then a report.
    if (this.occurrences[kind] < rule.occurrenceDelay) return false;
    if (!this.copsSeePlayer && kind !== FELONY.COP_CAR_THEFT) return false;
    if (this.cooldowns[kind] !== 0) return false;
    this.cooldowns[kind] = rule.reoccurrenceDelay;

    // While placid a crime is worth its full value; while angry it is scaled down, so a chase is
    // driven by the crime that started it and the rating creeps up slowly afterwards.
    const points =
      this.currentRating <= FELONY_LIMITS.PURSUIT ? rule.placid : ((rule.angry * this.pursuitScale) >> 12) | 0;
    const before = this.currentRating;
    const gain = (points * Math.max(0, scale)) >> 12;
    this.currentRating = Math.min(FELONY_LIMITS.MAX, this.currentRating + gain);
    // A player on foot cannot be pursued for a driving felony, as the original drops it.
    if (this.playerOnFoot) this.currentRating = 0;

    if (this.offenceCount === 0 && this.onFirstOffence) this.onFirstOffence(kind);
    this.offenceCount++;

    if (before <= FELONY_LIMITS.ROADBLOCK && this.currentRating > FELONY_LIMITS.ROADBLOCK) {
      const jitter = Math.floor(Math.max(0, Math.min(1, this.random())) * 256);
      this.onRoadblock?.(this.roadblockDelay + jitter);
    }

    return true;
  }

  /**
   * The game's `CheckPlayerMiscFelonies` pattern for a behaviour that lasts: call it on every fixed
   * frame with `active` true while the behaviour goes on (the wrong way, no lights at night, the rear
   * wheels sliding) and false once it stops. It gathers the rate-limit frames and reports the crime
   * itself once they are gathered, so a single frame of it never counts.
   */
  sustain(kind: FelonyKind, active: boolean, scale = FELONY_SCALE.FULL): boolean {
    const rule = this.rules[kind];
    if (!rule) return false;
    if (!active) {
      this.occurrences[kind] = 0;
      return false;
    }
    const frames = Math.min(rule.occurrenceDelay, this.occurrences[kind] + 1);
    this.occurrences[kind] = frames;
    if (frames < rule.occurrenceDelay) return false;
    return this.note(kind, scale);
  }

  /**
   * `AdjustFelony` — advances fixed frames: the rating, below the pursuit threshold, cools down by a
   * point every `decreaseFrames`; above it, while the cops still see the player, it gains a point
   * every `increaseFrames`; every crime's silence window ticks one frame shorter.
   */
  update(frames = 1): void {
    const steps = Math.max(0, Math.floor(frames));
    for (let step = 0; step < steps; step++) {
      if (this.currentRating !== 0 && this.currentRating <= FELONY_LIMITS.PURSUIT) {
        if (this.decreaseTimer++ >= this.decreaseFrames) {
          this.currentRating--;
          this.decreaseTimer = 0;
        }
      } else if (this.copsSeePlayer && this.currentRating > FELONY_LIMITS.PURSUIT) {
        if (this.increaseTimer++ >= this.increaseFrames) {
          this.currentRating = Math.min(FELONY_LIMITS.MAX, this.currentRating + 1);
          this.increaseTimer = 0;
        }
      }
      for (let kind = 0; kind < this.cooldowns.length; kind++) {
        if (this.cooldowns[kind] > 0) this.cooldowns[kind]--;
      }
    }
  }

  /** Forgets the rating, every silence window and every sustained check (a new run). */
  reset(): void {
    this.currentRating = 0;
    this.offenceCount = 0;
    this.increaseTimer = 0;
    this.decreaseTimer = 0;
    this.cooldowns.fill(0);
    this.occurrences.fill(0);
  }

  /** The rating, the windows and the counters, JSON-safe for a save file or an assertion. */
  snapshot(): FelonySnapshot {
    return {
      rating: this.currentRating,
      witnesses: this.copsSeePlayer,
      onFoot: this.playerOnFoot,
      offences: this.offenceCount,
      cooldowns: Array.from(this.cooldowns),
      occurrences: Array.from(this.occurrences),
    };
  }

  restore(snapshot: FelonySnapshot): void {
    this.reset();
    this.currentRating = Math.max(0, Math.min(FELONY_LIMITS.MAX, snapshot.rating | 0));
    this.copsSeePlayer = snapshot.witnesses;
    this.playerOnFoot = snapshot.onFoot;
    this.offenceCount = Math.max(0, snapshot.offences | 0);
    for (let i = 0; i < this.cooldowns.length; i++) {
      this.cooldowns[i] = Math.max(0, snapshot.cooldowns[i] ?? 0);
      this.occurrences[i] = Math.max(0, snapshot.occurrences[i] ?? 0);
    }
  }
}

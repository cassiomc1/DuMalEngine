import type { Input2D } from './2d/Input2D';

/**
 * Deterministic playtest recording, in the spirit of OhMyGame's agent playtesting: an agent (or a CI
 * job) drives a game for a number of fixed steps, every step's input and a state digest are stored,
 * and the run can be replayed later to prove the game still behaves identically.
 *
 * Digests are a 53-bit string hash over a key-sorted serialization with numbers rounded to six
 * decimals, so a state that survives a JSON round trip digests the same and a mismatch is a real
 * divergence rather than a collision.
 */
export const PLAYTEST_FORMAT_VERSION = 1;

export interface PlaytestFrame {
  /** Whatever `captureInput()` returned for this step; must be JSON-serializable. */
  input: unknown;
  /** `digestState()` of the game state *after* the step. */
  digest: number;
}

export interface PlaytestRecording {
  version: number;
  /** Fixed simulation step of the recording, in milliseconds. */
  stepMs: number;
  frames: PlaytestFrame[];
  meta?: Record<string, unknown>;
}

/** What a recorder needs from a game. All four calls must be deterministic. */
export interface PlaytestHarness {
  /** Reads the input the next step will see. */
  captureInput(): unknown;
  /** Restores a previously captured input before replaying a step. */
  applyInput(input: unknown): void;
  /** Reads the part of the game state used for the digest. */
  captureState(): unknown;
  /** Advances exactly one fixed simulation step. */
  step(): void;
}

export interface PlaytestReplayOptions {
  /** Stop at the first frame whose digest differs (default true). */
  stopOnDivergence?: boolean;
}

export interface PlaytestReplayResult {
  /** Frames replayed before stopping. */
  frames: number;
  ok: boolean;
  /** Index of the first frame that diverged, or `null`. */
  divergedAt: number | null;
  expectedDigest: number | null;
  actualDigest: number | null;
}

/** JSON-like serialization with sorted object keys and rounded numbers. */
export function stableStringify(value: unknown): string {
  const path = new WeakSet<object>();
  const walk = (input: unknown): string => {
    if (input === null || input === undefined) return 'null';
    switch (typeof input) {
      case 'number':
        return Number.isFinite(input) ? String(Math.round(input * 1e6) / 1e6) : 'null';
      case 'string':
        return JSON.stringify(input);
      case 'boolean':
        return input ? 'true' : 'false';
      case 'bigint':
        return `${input}n`;
      case 'function':
      case 'symbol':
        return 'null';
      default:
        break;
    }
    const object = input as object;
    if (path.has(object)) return '"[circular]"';
    path.add(object);
    let result: string;
    if (Array.isArray(object)) {
      result = `[${object.map(walk).join(',')}]`;
    } else {
      const record = object as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      result = `{${keys.map((key) => `${JSON.stringify(key)}:${walk(record[key])}`).join(',')}}`;
    }
    path.delete(object);
    return result;
  };
  return walk(value);
}

/**
 * 53-bit string hash (two interleaved 32-bit passes, as in cyrb53). A single 32-bit FNV digest
 * collides every ~4 billion frames; this one keeps divergences of a day-long session apart and stays
 * an exact JavaScript number.
 */
function hash53(text: string): number {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** 53-bit digest of a state snapshot. */
export function digestState(value: unknown): number {
  return hash53(stableStringify(value));
}

export interface PlaytestRecorderOptions {
  /** Fixed step of the game, in milliseconds (default 1000/60). */
  stepMs?: number;
  meta?: Record<string, unknown>;
}

/** Records a run: one frame per fixed simulation step. */
export class PlaytestRecorder {
  readonly frames: PlaytestFrame[] = [];
  private readonly harness: PlaytestHarness;
  private readonly options: PlaytestRecorderOptions;

  constructor(harness: PlaytestHarness, options: PlaytestRecorderOptions = {}) {
    this.harness = harness;
    this.options = options;
  }

  /** Captures the input, advances one step and stores both the input and the resulting digest. */
  step(): void {
    // Stored as a copy: a harness that reuses one input object across frames cannot corrupt it.
    const input = cloneSnapshot(this.harness.captureInput());
    this.harness.step();
    this.frames.push({ input, digest: digestState(this.harness.captureState()) });
  }

  run(steps: number): void {
    for (let i = 0; i < steps; i++) this.step();
  }

  clear(): void {
    this.frames.length = 0;
  }

  /** A plain, JSON-serializable recording that a test, a save file or an agent can store. */
  toRecording(): PlaytestRecording {
    return {
      version: PLAYTEST_FORMAT_VERSION,
      stepMs: this.options.stepMs ?? 1000 / 60,
      frames: this.frames.map((frame) => ({ input: frame.input, digest: frame.digest })),
      meta: this.options.meta,
    };
  }
}

/** Deep copy of a JSON-like snapshot, so a recording never aliases live state. */
function cloneSnapshot<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Functions, DOM nodes and other non-cloneable values fall through to the JSON copy.
    }
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

/** Replays a recording against a harness, comparing each frame's digest. */
export function replayPlaytest(
  harness: PlaytestHarness,
  recording: PlaytestRecording,
  options: PlaytestReplayOptions = {},
): PlaytestReplayResult {
  if (recording.version !== PLAYTEST_FORMAT_VERSION) {
    throw new Error(`Unsupported playtest recording version ${recording.version}; expected ${PLAYTEST_FORMAT_VERSION}`);
  }
  const stopOnDivergence = options.stopOnDivergence ?? true;
  let frames = 0;
  let divergedAt: number | null = null;
  let expectedDigest: number | null = null;
  let actualDigest: number | null = null;

  for (let i = 0; i < recording.frames.length; i++) {
    const frame = recording.frames[i];
    harness.applyInput(frame.input);
    harness.step();
    frames++;
    const digest = digestState(harness.captureState());
    if (digest !== frame.digest) {
      divergedAt = i;
      expectedDigest = frame.digest;
      actualDigest = digest;
      if (stopOnDivergence) break;
    }
  }

  return { frames, ok: divergedAt === null, divergedAt, expectedDigest, actualDigest };
}

export interface Input2DSnapshot {
  /** Actions that were held down when the frame was captured. */
  actions: string[];
  joystickX: number;
  joystickY: number;
  padX: number;
  padY: number;
}

/** Captures the full input state of `Input2D` in a JSON-serializable shape. */
export function captureInput2D(input: Input2D): Input2DSnapshot {
  return {
    actions: input.boundActions().filter((action) => input.isDown(action)),
    joystickX: input.joystickX,
    joystickY: input.joystickY,
    padX: input.padX,
    padY: input.padY,
  };
}

/**
 * Restores an `Input2D` snapshot. Actions are pressed/released only when the held state differs, so
 * `justPressed`/`justReleased` keep their one-step semantics during a replay.
 */
export function restoreInput2D(input: Input2D, snapshot: unknown): void {
  const state = (snapshot ?? {}) as Partial<Input2DSnapshot>;
  const wanted = new Set(Array.isArray(state.actions) ? state.actions : []);
  for (const action of input.boundActions()) {
    const down = input.isDown(action);
    if (wanted.has(action) && !down) input.pressAction(action);
    else if (!wanted.has(action) && down) input.releaseAction(action);
  }
  input.joystickX = typeof state.joystickX === 'number' ? state.joystickX : 0;
  input.joystickY = typeof state.joystickY === 'number' ? state.joystickY : 0;
  input.padX = typeof state.padX === 'number' ? state.padX : 0;
  input.padY = typeof state.padY === 'number' ? state.padY : 0;
}

/** The slice of `Game2D` (or a sample game) a harness needs. */
export interface SteppableGame {
  step(frames?: number): void;
  getGameState(): Record<string, unknown>;
}

export interface Input2DHarnessOptions {
  /**
   * The state digested for divergence detection. Defaults to `getGameState()` without its `stats`
   * field, since frame timings differ between runs.
   */
  state?: (game: SteppableGame) => unknown;
}

function stableState(game: SteppableGame): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(game.getGameState())) {
    if (key !== 'stats') state[key] = value;
  }
  return state;
}

/** Wraps a `Game2D`-style game and its `Input2D` into a playtest harness. */
export function createInput2DHarness(game: SteppableGame, input: Input2D, options: Input2DHarnessOptions = {}): PlaytestHarness {
  const state = options.state ?? stableState;
  return {
    captureInput: () => captureInput2D(input),
    applyInput: (snapshot) => restoreInput2D(input, snapshot),
    captureState: () => state(game),
    step: () => game.step(1),
  };
}

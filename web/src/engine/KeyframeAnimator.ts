import * as THREE from 'three';

/**
 * Keyframe tracks with authored easing, following Blockbench's animation timeline (per-key
 * interpolation plus bezier easing) and the sampling model of the animation system The-Forge uses
 * (sorted keys, clamped ends, cubic between neighbours).
 */
export type Interpolation = 'step' | 'linear' | 'catmullrom';

/** Maps normalized progress 0..1 to eased progress 0..1. */
export type EasingFn = (t: number) => number;

/**
 * CSS-style cubic-bezier easing: the control points `(x1, y1)` and `(x2, y2)` of a unit curve.
 * Solves x with Newton-Raphson and falls back to bisection when the slope is flat.
 */
export function cubicBezierEasing(x1: number, y1: number, x2: number, y2: number): EasingFn {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number): number => (3 * ax * t + 2 * bx) * t + cx;

  const solve = (x: number): number => {
    let t = x;
    for (let i = 0; i < 8; i++) {
      const error = sampleX(t) - x;
      if (Math.abs(error) < 1e-6) return t;
      const slope = slopeX(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    let low = 0;
    let high = 1;
    t = x;
    for (let i = 0; i < 24; i++) {
      const value = sampleX(t);
      if (Math.abs(value - x) < 1e-6) break;
      if (value < x) low = t;
      else high = t;
      t = (low + high) / 2;
    }
    return t;
  };

  return (t: number): number => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return sampleY(solve(t));
  };
}

export const EASINGS = {
  linear: (t: number): number => t,
  smoothstep: (t: number): number => t * t * (3 - 2 * t),
  easeIn: cubicBezierEasing(0.42, 0, 1, 1),
  easeOut: cubicBezierEasing(0, 0, 0.58, 1),
  easeInOut: cubicBezierEasing(0.42, 0, 0.58, 1),
  backOut: cubicBezierEasing(0.34, 1.56, 0.64, 1),
} as const;

export type EasingName = keyof typeof EASINGS;

export interface Keyframe<V> {
  /** Seconds from the start of the track. */
  time: number;
  value: V;
  /** Interpolation used from this key towards the next one (default `linear`). */
  interpolation?: Interpolation;
  /** Easing applied inside that segment, by name or as a function. */
  easing?: EasingName | EasingFn;
}

export type NumberKeyframe = Keyframe<number>;
export type VectorKeyframe = Keyframe<THREE.Vector3 | readonly [number, number, number]>;
export type QuaternionKeyframe = Keyframe<THREE.Quaternion | readonly [number, number, number, number]>;

function resolveEasing(easing: EasingName | EasingFn | undefined): EasingFn | null {
  if (!easing) return null;
  if (typeof easing === 'function') return easing;
  return EASINGS[easing];
}

interface Segment {
  index: number;
  alpha: number;
}

/** Sorted-key lookup: clamps outside the range and returns the segment containing `time`. */
function findSegment(keys: ReadonlyArray<Keyframe<unknown>>, time: number): Segment {
  const last = keys.length - 1;
  if (time <= keys[0].time) return { index: 0, alpha: 0 };
  if (time >= keys[last].time) return { index: last, alpha: 0 };

  let low = 0;
  let high = last;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (keys[mid].time <= time) low = mid;
    else high = mid;
  }
  const span = keys[high].time - keys[low].time;
  const alpha = span > 0 ? (time - keys[low].time) / span : 0;
  return { index: low, alpha };
}

function easedAlpha(key: Keyframe<unknown>, alpha: number, interpolation: Interpolation): number {
  const easing = resolveEasing(key.easing);
  const value = easing ? easing(alpha) : alpha;
  return interpolation === 'step' ? 0 : value;
}

/** Catmull-Rom through `p1` and `p2`, with `p0`/`p3` shaping the tangents. */
function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function assertKeys(keys: ReadonlyArray<Keyframe<unknown>>): void {
  if (keys.length === 0) throw new TypeError('A keyframe track needs at least one key');
  for (let i = 1; i < keys.length; i++) {
    if (keys[i].time < keys[i - 1].time) throw new TypeError('Keyframes must be sorted by time');
  }
}

/** Scalar track: step, linear or Catmull-Rom through the neighbouring keys. */
export class NumberTrack {
  readonly keys: ReadonlyArray<NumberKeyframe>;

  constructor(keys: NumberKeyframe[]) {
    assertKeys(keys as ReadonlyArray<Keyframe<unknown>>);
    this.keys = keys.map((key) => ({ ...key }));
  }

  get duration(): number {
    return this.keys[this.keys.length - 1].time;
  }

  sample(time: number): number {
    const { index, alpha } = findSegment(this.keys as ReadonlyArray<Keyframe<unknown>>, time);
    const key = this.keys[index];
    const next = this.keys[Math.min(index + 1, this.keys.length - 1)];
    const interpolation = key.interpolation ?? 'linear';
    const t = easedAlpha(key as Keyframe<unknown>, alpha, interpolation);
    if (interpolation === 'step' || index + 1 >= this.keys.length) return key.value;
    if (interpolation === 'catmullrom') {
      const before = this.keys[Math.max(0, index - 1)].value;
      const after = this.keys[Math.min(this.keys.length - 1, index + 2)].value;
      return catmullRom(before, key.value, next.value, after, t);
    }
    return key.value + (next.value - key.value) * t;
  }
}

/** Vector track over `THREE.Vector3`, sampling into a caller-owned target for hot paths. */
export class VectorTrack {
  readonly keys: ReadonlyArray<Keyframe<THREE.Vector3>>;

  constructor(keys: VectorKeyframe[]) {
    assertKeys(keys as ReadonlyArray<Keyframe<unknown>>);
    this.keys = keys.map((key) => ({ ...key, value: toVector3(key.value) }));
  }

  get duration(): number {
    return this.keys[this.keys.length - 1].time;
  }

  sample(time: number, target = new THREE.Vector3()): THREE.Vector3 {
    const { index, alpha } = findSegment(this.keys as ReadonlyArray<Keyframe<unknown>>, time);
    const key = this.keys[index];
    target.copy(key.value);
    if (index + 1 >= this.keys.length) return target;

    const next = this.keys[index + 1];
    const interpolation = key.interpolation ?? 'linear';
    const t = easedAlpha(key as Keyframe<unknown>, alpha, interpolation);
    if (interpolation === 'step') return target;
    if (interpolation === 'catmullrom') {
      const before = this.keys[Math.max(0, index - 1)].value;
      const after = this.keys[Math.min(this.keys.length - 1, index + 2)].value;
      target.set(
        catmullRom(before.x, key.value.x, next.value.x, after.x, t),
        catmullRom(before.y, key.value.y, next.value.y, after.y, t),
        catmullRom(before.z, key.value.z, next.value.z, after.z, t),
      );
      return target;
    }
    return target.lerp(next.value, t);
  }
}

/** Quaternion track: spherical interpolation, with no Catmull-Rom (slerp is smooth enough per segment). */
export class QuaternionTrack {
  readonly keys: ReadonlyArray<Keyframe<THREE.Quaternion>>;

  constructor(keys: QuaternionKeyframe[]) {
    assertKeys(keys as ReadonlyArray<Keyframe<unknown>>);
    this.keys = keys.map((key) => ({ ...key, value: toQuaternion(key.value) }));
  }

  get duration(): number {
    return this.keys[this.keys.length - 1].time;
  }

  sample(time: number, target = new THREE.Quaternion()): THREE.Quaternion {
    const { index, alpha } = findSegment(this.keys as ReadonlyArray<Keyframe<unknown>>, time);
    const key = this.keys[index];
    target.copy(key.value);
    if (index + 1 >= this.keys.length) return target;

    const next = this.keys[index + 1];
    const interpolation = key.interpolation ?? 'linear';
    const t = easedAlpha(key as Keyframe<unknown>, alpha, interpolation);
    if (interpolation === 'step') return target;
    return target.slerp(next.value, t);
  }
}

function toVector3(value: THREE.Vector3 | readonly [number, number, number]): THREE.Vector3 {
  return value instanceof THREE.Vector3 ? value.clone() : new THREE.Vector3(value[0], value[1], value[2]);
}

function toQuaternion(
  value: THREE.Quaternion | readonly [number, number, number, number],
): THREE.Quaternion {
  return value instanceof THREE.Quaternion ? value.clone() : new THREE.Quaternion(value[0], value[1], value[2], value[3]);
}

export function numberTrack(keys: NumberKeyframe[]): NumberTrack {
  return new NumberTrack(keys);
}

export function vectorTrack(keys: VectorKeyframe[]): VectorTrack {
  return new VectorTrack(keys);
}

export function quaternionTrack(keys: QuaternionKeyframe[]): QuaternionTrack {
  return new QuaternionTrack(keys);
}

export type LoopMode = 'clamp' | 'loop' | 'pingpong';

export interface KeyframeTimelineOptions {
  loop?: LoopMode;
  timeScale?: number;
  /** Starts playing immediately (default true). */
  playing?: boolean;
}

/**
 * A named set of tracks with a playhead. `applyTo` drives an `Object3D` from tracks named
 * `position`, `scale` and `quaternion`, so an authored clip can move a scene node directly.
 */
export class KeyframeTimeline {
  readonly numberTracks = new Map<string, NumberTrack>();
  readonly vectorTracks = new Map<string, VectorTrack>();
  readonly quaternionTracks = new Map<string, QuaternionTrack>();
  time = 0;
  timeScale: number;
  loop: LoopMode;
  playing: boolean;

  constructor(options: KeyframeTimelineOptions = {}) {
    this.loop = options.loop ?? 'clamp';
    this.timeScale = options.timeScale ?? 1;
    this.playing = options.playing ?? true;
  }

  addNumberTrack(name: string, track: NumberTrack | NumberKeyframe[]): this {
    this.numberTracks.set(name, track instanceof NumberTrack ? track : new NumberTrack(track));
    return this;
  }

  addVectorTrack(name: string, track: VectorTrack | VectorKeyframe[]): this {
    this.vectorTracks.set(name, track instanceof VectorTrack ? track : new VectorTrack(track));
    return this;
  }

  addQuaternionTrack(name: string, track: QuaternionTrack | QuaternionKeyframe[]): this {
    this.quaternionTracks.set(name, track instanceof QuaternionTrack ? track : new QuaternionTrack(track));
    return this;
  }

  /** Longest track in the timeline, in seconds. */
  get duration(): number {
    let longest = 0;
    for (const track of this.numberTracks.values()) longest = Math.max(longest, track.duration);
    for (const track of this.vectorTracks.values()) longest = Math.max(longest, track.duration);
    for (const track of this.quaternionTracks.values()) longest = Math.max(longest, track.duration);
    return longest;
  }

  /** Moves the playhead without advancing time. */
  seek(time: number): void {
    this.time = Math.max(0, time);
  }

  /** Advances the playhead. Returns true when the playhead wrapped (or the clamp hit an end). */
  update(deltaSeconds: number): boolean {
    if (!this.playing) return false;
    const duration = this.duration;
    this.time += deltaSeconds * this.timeScale;
    if (duration <= 0) {
      this.time = 0;
      return false;
    }
    if (this.loop === 'loop') {
      if (this.time > duration || this.time < 0) {
        this.time = ((this.time % duration) + duration) % duration;
        return true;
      }
      return false;
    }
    if (this.loop === 'pingpong') {
      // Reflecting at both ends also handles reverse playback (negative `timeScale`).
      const wrapped = this.time < 0 || this.time > duration;
      const span = duration * 2;
      const cycle = ((this.time % span) + span) % span;
      this.time = cycle <= duration ? cycle : span - cycle;
      return wrapped;
    }
    if (this.time >= duration) {
      this.time = duration;
      return true;
    }
    if (this.time < 0) {
      this.time = 0;
      return true;
    }
    return false;
  }

  /** Writes the sampled `position`, `scale` and `quaternion` tracks onto an object. */
  applyTo(target: THREE.Object3D): void {
    const position = this.vectorTracks.get('position');
    if (position) position.sample(this.time, target.position);
    const scale = this.vectorTracks.get('scale');
    if (scale) scale.sample(this.time, target.scale);
    const quaternion = this.quaternionTracks.get('quaternion');
    if (quaternion) quaternion.sample(this.time, target.quaternion);
  }
}

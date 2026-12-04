import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  EASINGS,
  IsoProjection,
  KeyframeTimeline,
  NumberTrack,
  PlaytestRecorder,
  QualityDirector,
  QuaternionTrack,
  StreamingCancelledError,
  StreamingLoader,
  VectorTrack,
  ZoneTracker,
  captureInput2D,
  classifyDevice,
  createInput2DHarness,
  cubicBezierEasing,
  digestState,
  findPath,
  lineOfSight,
  replayPlaytest,
  resolveQuality,
  restoreInput2D,
  shiftTier,
  sortIsoDepth,
  stableStringify,
  tierRank,
  zoneContains,
} from '../index';
import { Input2D } from '../engine/2d/Input2D';
import type { IsoWalkGrid, PlaytestHarness, SteppableGame } from '../index';

function openGrid(cols: number, rows: number, blocked: string[] = []): IsoWalkGrid {
  const walls = new Set(blocked);
  return {
    cols,
    rows,
    walkable: (col, row) => col >= 0 && row >= 0 && col < cols && row < rows && !walls.has(`${col},${row}`),
  };
}

describe('DeviceTier — The-Forge GPUCfg device budgets', () => {
  it('classifies devices into tiers from GPU, cores, texture size and memory', () => {
    const software = classifyDevice({ gpu: 'Google SwiftShader', hardwareConcurrency: 4, maxTextureSize: 4096 });
    expect(software.tier).toBe('low');
    expect(software.reasons.length).toBeGreaterThan(0);

    const laptop = classifyDevice({ gpu: 'Intel(R) HD Graphics 620', hardwareConcurrency: 8, maxTextureSize: 16384 });
    expect(laptop.tier).toBe('low');

    const phone = classifyDevice({ gpu: 'Mali-G68 MC4', hardwareConcurrency: 8, maxTextureSize: 16384, mobile: true });
    expect(phone.tier).toBe('mid');

    const workstation = classifyDevice({
      gpu: 'Apple M3 Pro',
      hardwareConcurrency: 12,
      maxTextureSize: 16384,
      deviceMemoryGb: 8,
    });
    expect(workstation.tier).toBe('ultra');
    expect(workstation.score).toBeGreaterThan(4);
  });

  it('resolves a quality budget per tier and shifts the tier ladder safely', () => {
    const low = resolveQuality('low');
    const mid = resolveQuality('mid', { shadows: false });
    expect(low.shadows).toBe(false);
    expect(mid.shadows).toBe(false);
    expect(mid.shadowMapSize).toBe(1024);
    expect(QUALITY_OF('ultra').pixelRatio).toBeGreaterThan(QUALITY_OF('low').pixelRatio);

    expect(tierRank('low')).toBe(0);
    expect(tierRank('ultra')).toBe(3);
    expect(shiftTier('low', -1)).toBe('low');
    expect(shiftTier('mid', 1)).toBe('high');
    expect(shiftTier('ultra', 3)).toBe('ultra');
  });

  it('drops render scale before dropping the tier and recovers when frames are fast', () => {
    const director = new QualityDirector(resolveQuality('ultra'), { sampleWindow: 2, cooldownMs: 0 });
    const changes = [];
    for (let i = 0; i < 40 && changes.length < 6; i++) {
      const change = director.recordFrame(50);
      if (change) changes.push(change);
    }
    expect(changes).toHaveLength(6);
    expect(changes[0].previousRenderScale).toBe(1);
    expect(changes[0].renderScale).toBeCloseTo(0.9);
    expect(changes[0].tier).toBe('ultra');
    expect(changes[5].tier).toBe('high');
    expect(changes[5].renderScale).toBe(1);
    expect(director.settings.shadowMapSize).toBe(2048);

    const recovering = new QualityDirector(resolveQuality('high', { renderScale: 0.8 }), { sampleWindow: 2, cooldownMs: 0 });
    recovering.recordFrame(4);
    const upgrade = recovering.recordFrame(4);
    expect(upgrade?.renderScale).toBeCloseTo(0.9);
    expect(upgrade?.tier).toBe('high');

    recovering.reset();
    expect(recovering.settings.renderScale).toBeCloseTo(0.8);

    const tuned = new QualityDirector(resolveQuality('high', { renderScale: 0.7 }), { sampleWindow: 2, cooldownMs: 0 });
    tuned.recordFrame(4);
    tuned.recordFrame(4);
    expect(tuned.settings.renderScale).toBeCloseTo(0.8);
    tuned.reset();
    expect(tuned.settings.renderScale).toBeCloseTo(0.7);
  });
});

function QUALITY_OF(tier: 'low' | 'mid' | 'high' | 'ultra') {
  return resolveQuality(tier);
}

describe('StreamingLoader — The-Forge budgeted resource loading', () => {
  it('deduplicates keys and drains the queue in priority order', async () => {
    const started: string[] = [];
    const loader = new StreamingLoader({ budgetBytes: 10, maxConcurrent: 1 });
    const low = loader.enqueue({ key: 'low', bytes: 1, load: () => { started.push('low'); return 'low'; } });
    const high = loader.enqueue({ key: 'high', bytes: 1, priority: 10, load: () => { started.push('high'); return 'high'; } });
    const duplicate = loader.enqueue({ key: 'high', bytes: 1, load: () => 'never' });

    expect(duplicate).toBe(high);
    expect(loader.update()).toBe(1);
    expect(started).toEqual(['high']);
    expect(loader.stats.queued).toBe(1);

    await loader.pump();
    expect(await low).toBe('low');
    expect(await high).toBe('high');
    expect(started).toEqual(['high', 'low']);
    expect(loader.completed()).toBe(true);
  });

  it('respects the per-frame byte budget without starving an oversized request', async () => {
    const started: string[] = [];
    const loader = new StreamingLoader({ budgetBytes: 4, maxConcurrent: 4 });
    const first = loader.enqueue({ key: 'a', bytes: 3, load: () => { started.push('a'); return 1; } });
    const second = loader.enqueue({ key: 'b', bytes: 3, load: () => { started.push('b'); return 2; } });
    expect(loader.update()).toBe(1);
    expect(started).toEqual(['a']);

    await loader.whenSettled();
    expect(loader.update()).toBe(1);
    await loader.pump();
    expect(await Promise.all([first, second])).toEqual([1, 2]);

    const big = new StreamingLoader({ budgetBytes: 2, maxConcurrent: 2 });
    const heavy = big.enqueue({ key: 'heavy', bytes: 99, load: () => 'heavy' });
    expect(big.update()).toBe(1);
    await big.pump();
    expect(await heavy).toBe('heavy');
  });

  it('reports sync tokens, failures and cancellations', async () => {
    const loader = new StreamingLoader({ budgetBytes: 16 });
    const ok = loader.enqueue({ key: 'ok', load: () => 'ok' });
    const token = loader.lastEnqueuedToken;
    expect(loader.isTokenCompleted(token)).toBe(false);
    await loader.pump();
    expect(await ok).toBe('ok');
    expect(loader.isTokenCompleted(token)).toBe(true);
    expect(loader.isTokenCompleted(token + 1)).toBe(false);

    const boom = loader.enqueue({ key: 'boom', load: () => Promise.reject(new Error('boom')) });
    const boomCheck = expect(boom).rejects.toThrow('boom');
    await loader.pump();
    await boomCheck;
    expect(loader.stats.failed).toBe(1);

    let ran = false;
    const cancelled = loader.enqueue({ key: 'cancelled', load: () => { ran = true; return 0; } });
    expect(loader.cancel('cancelled')).toBe(true);
    await expect(cancelled).rejects.toBeInstanceOf(StreamingCancelledError);
    expect(ran).toBe(false);
    expect(loader.cancel('missing')).toBe(false);
  });

  it('lets a cancelled key be loaded again once the old request settles', async () => {
    const started: string[] = [];
    let release!: (value: string) => void;
    const loader = new StreamingLoader({ budgetBytes: 8, maxConcurrent: 4 });

    const first = loader.enqueue({
      key: 'tex',
      load: () => {
        started.push('first');
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      },
    });
    expect(loader.update()).toBe(1);
    expect(loader.cancel('tex')).toBe(true);
    await expect(first).rejects.toBeInstanceOf(StreamingCancelledError);

    const second = loader.enqueue({ key: 'tex', load: () => { started.push('second'); return 'reloaded'; } });
    expect(loader.update()).toBe(0); // the stale load still holds the key
    release('stale');
    await loader.pump();

    expect(await second).toBe('reloaded');
    expect(started).toEqual(['first', 'second']);
    expect(loader.stats.activeBytes).toBe(0);
    // Both loads charge their bytes against the budget once they settle.
    expect(loader.stats.completedBytes).toBe(2);
    expect(loader.stats.failed).toBe(0);
  });
});

describe('KeyframeAnimator — Blockbench timeline and easing', () => {
  it('solves cubic-bezier easing symmetrically and monotonically', () => {
    const ease = cubicBezierEasing(0.42, 0, 0.58, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeCloseTo(0.5, 3);
    let previous = -1;
    for (let i = 0; i <= 10; i++) {
      const value = ease(i / 10);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
    expect(EASINGS.linear(0.3)).toBe(0.3);
    expect(EASINGS.smoothstep(0.5)).toBeCloseTo(0.5);
  });

  it('samples number tracks with step, linear and Catmull-Rom interpolation', () => {
    const linear = new NumberTrack([
      { time: 0, value: 0 },
      { time: 1, value: 10 },
    ]);
    expect(linear.duration).toBe(1);
    expect(linear.sample(-5)).toBe(0);
    expect(linear.sample(0.5)).toBeCloseTo(5);
    expect(linear.sample(9)).toBe(10);

    const stepped = new NumberTrack([
      { time: 0, value: 0, interpolation: 'step' },
      { time: 1, value: 10 },
    ]);
    expect(stepped.sample(0.9)).toBe(0);

    const eased = new NumberTrack([
      { time: 0, value: 0, easing: 'smoothstep' },
      { time: 1, value: 10 },
    ]);
    expect(eased.sample(0.25)).toBeLessThan(2.5);

    const spline = new NumberTrack([
      { time: 0, value: 0, interpolation: 'catmullrom' },
      { time: 1, value: 10, interpolation: 'catmullrom' },
      { time: 2, value: 0 },
    ]);
    expect(spline.sample(0)).toBeCloseTo(0);
    expect(spline.sample(1)).toBeCloseTo(10);
    expect(spline.sample(0.5)).toBeGreaterThan(5);

    expect(() => new NumberTrack([])).toThrow(TypeError);
  });

  it('samples vector and quaternion tracks and drives an Object3D', () => {
    const vectors = new VectorTrack([
      { time: 0, value: [0, 0, 0] },
      { time: 2, value: [10, 20, -10] },
    ]);
    const target = new THREE.Vector3();
    expect(vectors.sample(1, target)).toBe(target);
    expect(target.toArray()).toEqual([5, 10, -5]);

    const quarterTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    const quaternions = new QuaternionTrack([
      { time: 0, value: new THREE.Quaternion() },
      { time: 1, value: quarterTurn },
    ]);
    const rotation = quaternions.sample(0.5);
    expect(rotation.angleTo(new THREE.Quaternion())).toBeCloseTo(Math.PI / 4, 4);

    const timeline = new KeyframeTimeline({ loop: 'loop' });
    timeline.addVectorTrack('position', [
      { time: 0, value: [0, 0, 0] },
      { time: 1, value: [4, 0, 0] },
    ]);
    expect(timeline.duration).toBe(1);
    const node = new THREE.Object3D();
    timeline.seek(0.5);
    timeline.applyTo(node);
    expect(node.position.x).toBeCloseTo(2);
    expect(timeline.update(0.75)).toBe(true);
    expect(timeline.time).toBeCloseTo(0.25);

    const pingpong = new KeyframeTimeline({ loop: 'pingpong' });
    pingpong.addNumberTrack('fov', [
      { time: 0, value: 60 },
      { time: 1, value: 90 },
    ]);
    pingpong.seek(0.9);
    expect(pingpong.update(0.2)).toBe(true);
    expect(pingpong.time).toBeCloseTo(0.9);
    expect(pingpong.update(0.3)).toBe(true);
    expect(pingpong.time).toBeCloseTo(0.8);
    expect(pingpong.update(0.1)).toBe(false);

    const reverse = new KeyframeTimeline({ loop: 'loop', timeScale: -1 });
    reverse.addNumberTrack('fov', [{ time: 0, value: 60 }, { time: 1, value: 90 }]);
    expect(reverse.update(0.25)).toBe(true);
    expect(reverse.time).toBeCloseTo(0.75);
    reverse.playing = false;
    expect(reverse.update(0.1)).toBe(false);
    expect(reverse.time).toBeCloseTo(0.75);
  });
});

describe('IsoGrid — Little Big Adventure 2 isometric world', () => {
  it('projects tiles both ways and stacks elevation', () => {
    const projection = new IsoProjection({ tileWidth: 64, tileHeight: 32, originX: 100, originY: 50, elevationStep: 16 });
    expect(projection.toScreen(0, 0)).toEqual({ x: 100, y: 50 });
    expect(projection.toScreen(3, 1)).toEqual({ x: 164, y: 114 });
    expect(projection.toScreen(0, 0, 3).y).toBe(2);
    expect(projection.toTile(164, 114)).toEqual({ col: 3, row: 1 });
    expect(projection.toTile(100, 50)).toEqual({ col: 0, row: 0 });

    expect(projection.depthKey(0, 1)).toBeLessThan(projection.depthKey(1, 1));
    expect(projection.depthKey(1, 1)).toBeLessThan(projection.depthKey(1, 1, 1));

    const items = [
      { id: 'front', key: projection.depthKey(2, 2) },
      { id: 'back', key: projection.depthKey(0, 0) },
      { id: 'middle', key: projection.depthKey(1, 1) },
    ];
    expect(sortIsoDepth(items, (item) => item.key).map((item) => item.id)).toEqual(['back', 'middle', 'front']);
  });

  it('finds A* paths around walls, without corner cutting', () => {
    const open = openGrid(5, 5);
    const direct = findPath(open, { col: 0, row: 0 }, { col: 4, row: 4 });
    expect(direct).not.toBeNull();
    expect(direct?.path[0]).toEqual({ col: 0, row: 0 });
    expect(direct?.path.at(-1)).toEqual({ col: 4, row: 4 });
    expect(direct?.path).toHaveLength(5);
    expect(direct?.cost).toBeCloseTo(4 * Math.SQRT2);

    const ortho = findPath(open, { col: 0, row: 0 }, { col: 4, row: 4 }, { diagonal: false });
    expect(ortho?.cost).toBe(8);
    expect(ortho?.path).toHaveLength(9);

    const walled = openGrid(5, 3, ['2,0', '2,2']);
    const detour = findPath(walled, { col: 0, row: 1 }, { col: 4, row: 1 });
    expect(detour?.path.some((tile) => tile.col === 2 && tile.row === 1)).toBe(true);
    for (const tile of detour?.path ?? []) expect(walled.walkable(tile.col, tile.row)).toBe(true);

    const corner = openGrid(2, 2, ['1,0', '0,1']);
    expect(findPath(corner, { col: 0, row: 0 }, { col: 1, row: 1 })).toBeNull();
    expect(findPath(corner, { col: 0, row: 0 }, { col: 1, row: 1 }, { cornerCutting: true })?.path).toEqual([
      { col: 0, row: 0 },
      { col: 1, row: 1 },
    ]);

    expect(findPath(open, { col: 0, row: 0 }, { col: 4, row: 4 }, { maxNodes: 1 })).toBeNull();
    expect(findPath(open, { col: -1, row: 0 }, { col: 4, row: 4 })).toBeNull();
    expect(findPath(open, { col: 0, row: 0 }, { col: 0, row: 0 })?.cost).toBe(0);
  });

  it('checks line of sight over the tile grid', () => {
    expect(lineOfSight(openGrid(5, 5), { col: 0, row: 0 }, { col: 4, row: 0 })).toBe(true);
    expect(lineOfSight(openGrid(5, 5, ['2,0']), { col: 0, row: 0 }, { col: 4, row: 0 })).toBe(false);
  });

  it('tracks enter, stay and exit events for boxes, diamonds and one-shot zones', () => {
    const tracker = new ZoneTracker();
    tracker.add({ id: 'door', col: 1, row: 1, cols: 2, rows: 2 });
    expect(zoneContains({ id: 'door', col: 1, row: 1, cols: 2, rows: 2 }, 2, 2)).toBe(true);
    expect(zoneContains({ id: 'door', col: 1, row: 1, cols: 2, rows: 2 }, 3, 3)).toBe(false);
    expect(zoneContains({ id: 'd', shape: 'diamond', col: 0, row: 0 }, 0, 0)).toBe(true);
    expect(zoneContains({ id: 'd', shape: 'diamond', col: 0, row: 0 }, 4, 4)).toBe(false);

    expect(tracker.update([{ id: 'hero', col: 0, row: 0 }])).toEqual([]);
    expect(tracker.update([{ id: 'hero', col: 1, row: 1 }])).toEqual([
      { type: 'enter', zoneId: 'door', entityId: 'hero' },
    ]);
    expect(tracker.isInside('door', 'hero')).toBe(true);
    expect(tracker.update([{ id: 'hero', col: 2, row: 2 }])).toEqual([{ type: 'stay', zoneId: 'door', entityId: 'hero' }]);
    expect(tracker.update([{ id: 'hero', col: 4, row: 4 }])).toEqual([{ type: 'exit', zoneId: 'door', entityId: 'hero' }]);

    const once = new ZoneTracker();
    once.add({ id: 'script', col: 0, row: 0, once: true });
    expect(once.update([{ id: 'hero', col: 0, row: 0 }])).toHaveLength(1);
    expect(once.update([{ id: 'hero', col: 0, row: 0 }])).toEqual([]);
    once.update([{ id: 'hero', col: 1, row: 1 }]);
    expect(once.update([{ id: 'hero', col: 0, row: 0 }])).toEqual([]);

    const disabled = new ZoneTracker();
    disabled.add({ id: 'off', col: 0, row: 0, enabled: false });
    expect(disabled.update([{ id: 'hero', col: 0, row: 0 }])).toEqual([]);
    expect(disabled.isInside('off', 'hero')).toBe(true);

    const moved = new ZoneTracker();
    moved.add({ id: 'room', col: 0, row: 0, cols: 2 });
    expect(moved.update([{ id: 'hero', col: 1, row: 0 }])).toEqual([
      { type: 'enter', zoneId: 'room', entityId: 'hero' },
    ]);
    moved.add({ id: 'room', col: 5, row: 0, cols: 2 });
    expect(moved.update([{ id: 'hero', col: 1, row: 0 }])).toEqual([]);
    expect(moved.isInside('room', 'hero')).toBe(false);
  });
});

interface ToyState {
  x: number;
  held: number;
}

function toyHarness(): { state: ToyState; harness: PlaytestHarness } {
  const state: ToyState = { x: 0, held: 0 };
  return {
    state,
    harness: {
      captureInput: () => state.held,
      applyInput: (input) => {
        state.held = typeof input === 'number' ? input : 0;
      },
      captureState: () => ({ x: state.x }),
      step: () => {
        state.x += state.held;
      },
    },
  };
}

describe('PlaytestRecorder — deterministic record and replay', () => {
  it('serializes state with sorted keys and stable digests', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 4, c: 3 }] })).toBe('{"a":[2,{"c":3,"d":4}],"b":1}');
    expect(digestState({ x: 1, y: 2 })).toBe(digestState({ y: 2, x: 1 }));
    expect(digestState({ x: 1 })).not.toBe(digestState({ x: 2 }));

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(stableStringify(circular)).toContain('[circular]');
  });

  it('records frames and replays them to the same digests', () => {
    const { state, harness } = toyHarness();
    const recorder = new PlaytestRecorder(harness, { stepMs: 1000 / 60, meta: { scene: 'test' } });
    for (const held of [1, 2, 0, 3]) {
      state.held = held;
      recorder.step();
    }
    const recording = recorder.toRecording();
    expect(recording.version).toBe(1);
    expect(recording.frames).toHaveLength(4);
    expect(recording.meta).toEqual({ scene: 'test' });
    expect(recording.frames.map((frame) => frame.input)).toEqual([1, 2, 0, 3]);
    expect(state.x).toBe(6);

    const replay = toyHarness();
    const result = replayPlaytest(replay.harness, recording);
    expect(result.ok).toBe(true);
    expect(result.divergedAt).toBeNull();
    expect(result.frames).toBe(4);
    expect(replay.state.x).toBe(6);

    const broken = toyHarness();
    const brokenHarness: PlaytestHarness = { ...broken.harness, step: () => { broken.state.x += broken.state.held + 1; } };
    const divergent = replayPlaytest(brokenHarness, recording);
    expect(divergent.ok).toBe(false);
    expect(divergent.divergedAt).toBe(0);

    recorder.clear();
    expect(recorder.frames).toHaveLength(0);
  });

  it('drives an Input2D-backed game through capture and restore', () => {
    const input = new Input2D();
    input.bind('right', 'KeyD').bind('left', 'KeyA');
    const game: SteppableGame & { x: number; steps: number } = {
      x: 0,
      steps: 0,
      step(_frames = 1): void {
        this.steps += 1;
        this.x += input.axisX('left', 'right');
      },
      getGameState(): Record<string, unknown> {
        return { x: this.x, steps: this.steps, stats: { fps: 60 } };
      },
    };

    expect(captureInput2D(input)).toEqual({ actions: [], joystickX: 0, joystickY: 0, padX: 0, padY: 0 });
    input.pressAction('right');
    expect(captureInput2D(input).actions).toEqual(['right']);
    input.releaseAction('right');
    restoreInput2D(input, { actions: ['right'], joystickX: 0, joystickY: 0, padX: 0, padY: 0 });
    expect(input.isDown('right')).toBe(true);
    restoreInput2D(input, null);
    expect(input.isDown('right')).toBe(false);

    const recorder = new PlaytestRecorder(createInput2DHarness(game, input), { stepMs: 1000 / 60 });
    input.pressAction('right');
    recorder.step();
    recorder.step();
    input.releaseAction('right');
    input.pressAction('left');
    recorder.step();
    const recording = recorder.toRecording();
    expect(game.x).toBe(1);

    const replayInput = new Input2D();
    replayInput.bind('right', 'KeyD').bind('left', 'KeyA');
    const replayGame: SteppableGame & { x: number; steps: number } = {
      x: 0,
      steps: 0,
      step(_frames = 1): void {
        this.steps += 1;
        this.x += replayInput.axisX('left', 'right');
      },
      getGameState(): Record<string, unknown> {
        return { x: this.x, steps: this.steps, stats: { fps: 60 } };
      },
    };
    const result = replayPlaytest(createInput2DHarness(replayGame, replayInput), recording);
    expect(result.ok).toBe(true);
    expect(replayGame.x).toBe(game.x);
  });

  it('stores a copy of each frame input', () => {
    const live = { held: 1 };
    let steps = 0;
    const harness: PlaytestHarness = {
      captureInput: () => live,
      applyInput: () => {},
      captureState: () => ({ steps }),
      step: () => {
        steps += 1;
        live.held += 1;
      },
    };
    const recorder = new PlaytestRecorder(harness);
    recorder.step();
    recorder.step();
    expect(recorder.toRecording().frames.map((frame) => (frame.input as { held: number }).held)).toEqual([1, 2]);
  });

  it('refuses a recording from another format version', () => {
    const { harness } = toyHarness();
    expect(() => replayPlaytest(harness, { version: 99, stepMs: 16, frames: [] })).toThrow(
      /Unsupported playtest recording version/,
    );
  });
});

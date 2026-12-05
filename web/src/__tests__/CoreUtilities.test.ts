import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resultOk,
  resultErr,
  mapResult,
  flatMapResult,
  unwrapResult,
  unwrapResultOr,
  tryCatch,
  tryCatchAsync,
  createLogger,
  setGlobalLogLevel,
  getGlobalLogLevel,
  PerformanceMonitor,
} from '../index';

describe('Core utilities — Result', () => {
  it('maps, chains and unwraps results', () => {
    const doubled = mapResult(resultOk(21), (n) => n * 2);
    expect(doubled).toEqual({ ok: true, value: 42 });

    const failed = mapResult(resultErr('boom') as ReturnType<typeof resultErr<string>>, (n: number) => n * 2);
    expect(failed).toEqual({ ok: false, error: 'boom' });

    const chained = flatMapResult(resultOk(4), (n) => (n > 3 ? resultErr('too big') : resultOk(n)));
    expect(chained).toEqual({ ok: false, error: 'too big' });

    expect(unwrapResult(resultOk('value'))).toBe('value');
    expect(() => unwrapResult(resultErr(new Error('nope')))).toThrow('nope');
    expect(unwrapResultOr(resultErr('x'), 7)).toBe(7);
  });

  it('wraps thrown errors, including non-Error values', async () => {
    const thrown = tryCatch(() => {
      throw 'plain string';
    });
    expect(thrown.ok).toBe(false);
    if (!thrown.ok) expect(thrown.error.message).toBe('plain string');

    expect(tryCatch(() => 5)).toEqual({ ok: true, value: 5 });

    const asyncFail = await tryCatchAsync(async () => {
      throw new Error('async boom');
    });
    expect(asyncFail.ok).toBe(false);
    expect(await tryCatchAsync(async () => 'done')).toEqual({ ok: true, value: 'done' });
  });
});

describe('Core utilities — Logger', () => {
  afterEach(() => {
    setGlobalLogLevel('info');
    vi.restoreAllMocks();
  });

  it('respects global and per-instance levels', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = createLogger('Test');

    log.debug('hidden at info');
    expect(debug).not.toHaveBeenCalled();

    setGlobalLogLevel('debug');
    expect(getGlobalLogLevel()).toBe('debug');
    log.debug('visible');
    expect(debug).toHaveBeenCalledTimes(1);
    expect(debug.mock.calls[0][0]).toContain('[Test]');

    log.setLevel('silent');
    log.warn('muted by instance level');
    expect(warn).not.toHaveBeenCalled();
    expect(log.getLevel()).toBe('silent');
  });
});

describe('Core utilities — PerformanceMonitor', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reports FPS from the frame interval and CPU time from begin/end', () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const perf = new PerformanceMonitor(10, 33.33);

    // Frame 1: 5 ms of work. No previous frame, so the interval falls back to the CPU time.
    perf.beginFrame();
    now += 5;
    perf.endFrame({ info: { render: { calls: 12, triangles: 3400 } } });
    expect(perf.getStats().cpuTimeMs).toBeCloseTo(5);
    expect(perf.getStats().drawCalls).toBe(12);

    // Frame 2 ends 40 ms after frame 1 but only does 5 ms of work: FPS must be 25, not 200.
    now += 35;
    perf.beginFrame();
    now += 5;
    perf.endFrame();
    const stats = perf.getStats();
    expect(stats.frameTimeMs).toBeCloseTo(40);
    expect(stats.fps).toBeCloseTo(25);
    expect(stats.cpuTimeMs).toBeCloseTo(5);
    expect(stats.isSpike).toBe(true);
    expect(perf.getSpikeCount()).toBe(1);

    perf.reset();
    expect(perf.getSpikeCount()).toBe(0);
  });
});

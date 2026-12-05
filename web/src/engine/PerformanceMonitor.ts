/**
 * PerformanceMonitor — Frame timing, memory tracking, and FPS metrics
 *
 * Provides lightweight telemetry for rendering performance without requiring
 * external profiling tools. Reports:
 * - Current FPS and frame time (rolling average)
 * - Memory usage (JS heap via performance.memory when available)
 * - Draw call and triangle counts (from Three.js renderer.info)
 * - Spike detection (frames exceeding threshold)
 *
 * @example
 * ```ts
 * const perf = new PerformanceMonitor();
 *
 * function animate() {
 *   perf.beginFrame();
 *   renderer.render(scene, camera);
 *   perf.endFrame(renderer);
 *
 *   const stats = perf.getStats();
 *   if (stats.fps < 30) console.warn('Low FPS:', stats.fps);
 * }
 * ```
 */
export interface PerformanceStats {
  /** Current frames per second */
  fps: number;
  /** Time between the last two endFrame() calls in milliseconds (the real frame interval) */
  frameTimeMs: number;
  /** Time spent between beginFrame() and endFrame() in milliseconds (CPU work for the frame) */
  cpuTimeMs: number;
  /** Smoothed FPS over last N frames */
  smoothedFps: number;
  /** Smoothed frame time over last N frames */
  smoothedFrameTimeMs: number;
  /** Number of draw calls last frame */
  drawCalls: number;
  /** Number of triangles rendered last frame */
  triangles: number;
  /** GPU memory in MB (if available) */
  gpuMemoryMB: number | null;
  /** JS heap used in MB */
  jsHeapUsedMB: number;
  /** Whether the last frame was a spike (exceeded threshold) */
  isSpike: boolean;
}

const DEFAULT_SMOOTHING_WINDOW = 60;
const DEFAULT_SPIKE_THRESHOLD_MS = 33.33; // ~30fps

/**
 * Performance monitor for tracking frame timing and GPU metrics.
 *
 * Uses requestAnimationFrame-aligned timing with circular buffers for
 * zero-allocation smoothing.
 */
export class PerformanceMonitor {
  private readonly window: number;
  private readonly spikeThresholdMs: number;
  private readonly frameTimes: Float32Array;
  private frameCursor = 0;
  private frameStart = performance.now();
  private lastFrameEnd = performance.now();
  private hasPreviousFrame = false;
  private frameCount = 0;
  private smoothedFrameTime = 16.667;
  private smoothedFps = 60;
  private spikeCount = 0;

  constructor(windowSize: number = DEFAULT_SMOOTHING_WINDOW, spikeThresholdMs: number = DEFAULT_SPIKE_THRESHOLD_MS) {
    this.window = Math.max(10, Math.min(600, windowSize));
    this.spikeThresholdMs = spikeThresholdMs;
    this.frameTimes = new Float32Array(this.window).fill(16.667);
  }

  /**
   * Call at the start of each frame to begin timing.
   */
  beginFrame(): void {
    this.frameStart = performance.now();
  }

  /**
   * Call at the end of each frame to complete timing and record metrics.
   * Optionally pass a Three.js renderer to capture draw call / triangle counts.
   */
  endFrame(renderer?: { info: { render: { calls: number; triangles: number } } }): void {
    const now = performance.now();
    const cpuTime = now - this.frameStart;
    // FPS comes from the interval between consecutive frames, not from the CPU time of one frame.
    // The very first frame has no previous one, so fall back to its CPU time.
    const frameTime = this.hasPreviousFrame ? now - this.lastFrameEnd : cpuTime;
    this.lastFrameEnd = now;
    this.hasPreviousFrame = true;

    // Circular buffer for smoothing
    this.frameTimes[this.frameCursor] = frameTime;
    this.frameCursor = (this.frameCursor + 1) % this.window;

    // Compute average frame time from buffer
    let sum = 0;
    for (let i = 0; i < this.window; i++) {
      sum += this.frameTimes[i];
    }
    const avgFrameTime = sum / this.window;

    // Exponential smoothing for responsive metrics
    this.smoothedFrameTime = this.smoothedFrameTime * 0.9 + avgFrameTime * 0.1;
    this.smoothedFps = 1000 / Math.max(this.smoothedFrameTime, 0.001);

    // Spike detection
    const isSpike = frameTime > this.spikeThresholdMs;
    if (isSpike) this.spikeCount++;

    this.frameCount++;
    this._lastStats = {
      fps: 1000 / Math.max(frameTime, 0.001),
      frameTimeMs: frameTime,
      cpuTimeMs: cpuTime,
      smoothedFps: this.smoothedFps,
      smoothedFrameTimeMs: this.smoothedFrameTime,
      drawCalls: renderer?.info.render.calls ?? 0,
      triangles: renderer?.info.render.triangles ?? 0,
      gpuMemoryMB: null,
      jsHeapUsedMB: this.getJsHeapUsedMB(),
      isSpike,
    };
  }

  private _lastStats: PerformanceStats = {
    fps: 60,
    frameTimeMs: 16.667,
    cpuTimeMs: 0,
    smoothedFps: 60,
    smoothedFrameTimeMs: 16.667,
    drawCalls: 0,
    triangles: 0,
    gpuMemoryMB: null,
    jsHeapUsedMB: 0,
    isSpike: false,
  };

  /**
   * Get the latest performance snapshot.
   */
  getStats(): PerformanceStats {
    return { ...this._lastStats };
  }

  /**
   * Get total spike count since monitor was created.
   */
  getSpikeCount(): number {
    return this.spikeCount;
  }

  /**
   * Reset the monitor state.
   */
  reset(): void {
    this.frameTimes.fill(16.667);
    this.frameCursor = 0;
    this.frameStart = performance.now();
    this.lastFrameEnd = this.frameStart;
    this.hasPreviousFrame = false;
    this.smoothedFrameTime = 16.667;
    this.smoothedFps = 60;
    this.spikeCount = 0;
    this.frameCount = 0;
  }

  private getJsHeapUsedMB(): number {
    const mem = (performance as any).memory;
    if (mem?.usedJSHeapSize !== undefined) {
      return mem.usedJSHeapSize / (1024 * 1024);
    }
    return 0;
  }
}

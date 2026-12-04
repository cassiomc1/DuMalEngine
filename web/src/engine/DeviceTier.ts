import * as THREE from 'three';

/**
 * Device capability tiering and adaptive quality, modelled on The-Forge's `GPUCfg` /
 * `GraphicsConfig` system: classify the device once into a tier, derive a quality budget from
 * it, and let a director lower the budget when frames are too slow.
 */
export type DeviceTier = 'low' | 'mid' | 'high' | 'ultra';

const TIER_ORDER: readonly DeviceTier[] = ['low', 'mid', 'high', 'ultra'];

/** Hardware readings the classifier scores. Every field is optional so tests can supply a synthetic device. */
export interface DeviceSignals {
  /** Unmasked GPU name, e.g. `"Apple M3 Pro"` or `"Mali-G78"`. */
  gpu?: string;
  maxTextureSize?: number;
  maxAnisotropy?: number;
  hardwareConcurrency?: number;
  deviceMemoryGb?: number;
  /** Forced mobile flag for browsers whose user agent lies (tablets in desktop mode). */
  mobile?: boolean;
}

export interface DeviceProfile {
  tier: DeviceTier;
  /** Classifier score; higher means more headroom. */
  score: number;
  gpu: string;
  mobile: boolean;
  hardwareConcurrency: number;
  /** Which readings moved the score, for the Studio HUD and bug reports. */
  reasons: string[];
}

/**
 * Everything a renderer needs to run inside a device budget. `applyQuality`/`applyShadowQuality` act
 * on the renderer fields; `maxLights`, `particleScale`, `postProcessing` and `msaaSamples` are gates
 * the game reads when it builds its scene and materials.
 */
export interface QualitySettings {
  tier: DeviceTier;
  /** Cap on `devicePixelRatio`. */
  pixelRatio: number;
  /** Dynamic-resolution multiplier applied on top of `pixelRatio`; the director lowers it under load. */
  renderScale: number;
  shadows: boolean;
  shadowMapSize: number;
  /** MSAA on the default framebuffer (set when the renderer is created). */
  antialias: boolean;
  /** How many dynamic lights the lighting budget affords. */
  maxLights: number;
  /** Multiplier for spawned particle counts. */
  particleScale: number;
  /** Whether the post-processing chain (cinematic pass) should be created. */
  postProcessing: boolean;
  msaaSamples: number;
}

export const QUALITY_BY_TIER: Record<DeviceTier, QualitySettings> = {
  low: {
    tier: 'low',
    pixelRatio: 1,
    renderScale: 1,
    shadows: false,
    shadowMapSize: 512,
    antialias: false,
    maxLights: 2,
    particleScale: 0.35,
    postProcessing: false,
    msaaSamples: 0,
  },
  mid: {
    tier: 'mid',
    pixelRatio: 1.25,
    renderScale: 1,
    shadows: true,
    shadowMapSize: 1024,
    antialias: false,
    maxLights: 4,
    particleScale: 0.6,
    postProcessing: false,
    msaaSamples: 0,
  },
  high: {
    tier: 'high',
    pixelRatio: 1.5,
    renderScale: 1,
    shadows: true,
    shadowMapSize: 2048,
    antialias: true,
    maxLights: 8,
    particleScale: 0.85,
    postProcessing: true,
    msaaSamples: 4,
  },
  ultra: {
    tier: 'ultra',
    pixelRatio: 2,
    renderScale: 1,
    shadows: true,
    shadowMapSize: 4096,
    antialias: true,
    maxLights: 16,
    particleScale: 1,
    postProcessing: true,
    msaaSamples: 4,
  },
};

interface GpuRule {
  pattern: RegExp;
  score: number;
  reason: string;
}

/** Ordered rules: the first match wins, so the strongest signals come first. */
const GPU_RULES: readonly GpuRule[] = [
  { pattern: /swiftshader|llvmpipe|software|basic render/i, score: -6, reason: 'software rasterizer' },
  { pattern: /mali-[4t]\d{2}|adreno [345]\d{2}|powervr sgx/i, score: -3, reason: 'entry-level mobile GPU' },
  { pattern: /(intel).*(hd|uhd) graphics (?:[2-6]\d{2}|[2-6]th)/i, score: -4, reason: 'low-end integrated GPU' },
  { pattern: /apple m\d (pro|max|ultra)/i, score: 4, reason: 'Apple silicon (high bin)' },
  { pattern: /apple m\d\b/i, score: 3, reason: 'Apple silicon' },
  { pattern: /rtx (?:40|50)(?:7|8|9)0/i, score: 5, reason: 'high-end discrete GPU' },
  { pattern: /rtx (?:20|30|40|50)\d0|rx (?:6|7|9)\d{3}|arc a[57]\d{2}/i, score: 4, reason: 'discrete GPU' },
  { pattern: /(intel).*(iris|uhd|hd) graphics/i, score: -1, reason: 'integrated GPU' },
  { pattern: /(radeon).*(vega|graphics)/i, score: -1, reason: 'integrated AMD GPU' },
  { pattern: /mali-g[5-7]\d|adreno (6\d{2}|7[0-4]\d)/i, score: 0, reason: 'mainstream mobile GPU' },
  { pattern: /apple a1\d|apple a2\d|adreno 7[5-9]\d|mali-g[7-9]\d/i, score: 2, reason: 'premium mobile GPU' },
];

/** Index of a tier, `0` for `low` and `3` for `ultra`. */
export function tierRank(tier: DeviceTier): number {
  const index = TIER_ORDER.indexOf(tier);
  return index < 0 ? 1 : index;
}

/** Moves a tier by `delta` steps, clamped to the ends of the ladder. */
export function shiftTier(tier: DeviceTier, delta: number): DeviceTier {
  const next = Math.max(0, Math.min(TIER_ORDER.length - 1, tierRank(tier) + delta));
  return TIER_ORDER[next];
}

/** True when the browser reports a touch-first form factor. */
export function detectMobile(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  if (nav.userAgentData && typeof nav.userAgentData.mobile === 'boolean') return nav.userAgentData.mobile;
  return /android|iphone|ipad|ipod|mobile/i.test(nav.userAgent ?? '');
}

/**
 * Reads what the browser exposes about the device. A renderer is optional: without one (headless
 * tests, a device chosen before the canvas exists) only the navigator readings are returned.
 */
export function readDeviceSignals(renderer?: THREE.WebGLRenderer): DeviceSignals {
  const signals: DeviceSignals = {};
  if (renderer) {
    try {
      const gl = renderer.getContext();
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      if (info) signals.gpu = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) ?? '');
      signals.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      signals.maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
    } catch {
      // Context lost or blocked debug info: fall back to the navigator readings.
    }
  }
  if (typeof navigator !== 'undefined') {
    const nav = navigator as Navigator & { deviceMemory?: number };
    signals.hardwareConcurrency = nav.hardwareConcurrency;
    signals.deviceMemoryGb = nav.deviceMemory;
    signals.mobile = detectMobile();
  }
  return signals;
}

/** Scores the signals into a tier. Deterministic: the same signals always give the same profile. */
export function classifyDevice(signals: DeviceSignals = readDeviceSignals()): DeviceProfile {
  const gpu = (signals.gpu ?? '').trim();
  const reasons: string[] = [];
  let score = 0;

  for (const rule of GPU_RULES) {
    if (rule.pattern.test(gpu)) {
      score += rule.score;
      reasons.push(rule.reason);
      break;
    }
  }

  const cores = signals.hardwareConcurrency ?? 0;
  if (cores >= 16) {
    score += 2;
    reasons.push(`${cores} CPU threads`);
  } else if (cores >= 8) {
    score += 1;
    reasons.push(`${cores} CPU threads`);
  } else if (cores > 0 && cores <= 2) {
    score -= 1;
    reasons.push(`${cores} CPU threads`);
  }

  const maxTexture = signals.maxTextureSize ?? 0;
  if (maxTexture >= 16384) {
    score += 1;
    reasons.push(`max texture ${maxTexture}px`);
  } else if (maxTexture > 0 && maxTexture <= 4096) {
    score -= 1;
    reasons.push(`max texture ${maxTexture}px`);
  }

  const memory = signals.deviceMemoryGb ?? 0;
  if (memory >= 8) {
    score += 1;
    reasons.push(`${memory} GB RAM`);
  } else if (memory > 0 && memory <= 2) {
    score -= 1;
    reasons.push(`${memory} GB RAM`);
  }

  const mobile = signals.mobile ?? false;
  if (mobile) {
    score -= 1;
    reasons.push('mobile form factor');
  }

  const tier: DeviceTier = score >= 5 ? 'ultra' : score >= 2 ? 'high' : score >= 0 ? 'mid' : 'low';
  return { tier, score, gpu, mobile, hardwareConcurrency: cores, reasons };
}

/** The quality budget of a tier, with per-project overrides applied on top. */
export function resolveQuality(tier: DeviceTier, overrides: Partial<QualitySettings> = {}): QualitySettings {
  return { ...QUALITY_BY_TIER[tier], ...overrides, tier };
}

/** Applies a quality budget to a renderer: pixel-ratio cap times the current render scale. */
export function applyQuality(renderer: THREE.WebGLRenderer, settings: QualitySettings): void {
  const devicePixelRatio = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const ratio = Math.max(0.5, Math.min(devicePixelRatio, settings.pixelRatio) * settings.renderScale);
  renderer.setPixelRatio(ratio);
  renderer.shadowMap.enabled = settings.shadows;
  if (settings.shadows) renderer.shadowMap.type = THREE.PCFSoftShadowMap;
}

type ShadowCaster = THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight;

/** Resizes a shadow map to the budget; the old render target is released so three reallocates it. */
export function applyShadowQuality(light: ShadowCaster, settings: QualitySettings): void {
  light.castShadow = settings.shadows;
  light.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize);
  light.shadow.map?.dispose();
  light.shadow.map = null;
}

export interface QualityDirectorOptions {
  /** Frame budget in milliseconds (16.7 for 60 Hz, 33.3 for 30 Hz). */
  targetFrameMs?: number;
  /** Frames averaged before a decision is taken. */
  sampleWindow?: number;
  /** Slow frames average above `targetFrameMs * downgradeThreshold` and quality drops. */
  downgradeThreshold?: number;
  /** Fast frames average below `targetFrameMs * upgradeThreshold` and quality recovers. */
  upgradeThreshold?: number;
  minRenderScale?: number;
  maxRenderScale?: number;
  renderScaleStep?: number;
  /** Minimum simulated time between two downgrades. */
  cooldownMs?: number;
}

export interface QualityChange {
  tier: DeviceTier;
  previousTier: DeviceTier;
  renderScale: number;
  previousRenderScale: number;
  /** Average frame time that triggered the change. */
  frameMs: number;
}

/**
 * Adaptive quality governor. Feed it every frame time; every `sampleWindow` frames it compares the
 * average against the budget and moves the render scale (dynamic resolution) first, then the tier.
 * Downgrades are quick and upgrades need twice the cooldown, so a scene never oscillates visibly.
 */
export class QualityDirector {
  readonly options: Required<QualityDirectorOptions>;
  private readonly ceiling: DeviceTier;
  private readonly overrides: Partial<QualitySettings>;
  private currentSettings: QualitySettings;
  private currentTier: DeviceTier;
  private currentScale: number;
  private readonly initialScale: number;
  private readonly samples: number[] = [];
  private sinceChangeMs = 0;
  private readonly listeners: Array<(change: QualityChange) => void> = [];

  constructor(settings: QualitySettings, options: QualityDirectorOptions = {}) {
    this.options = {
      targetFrameMs: options.targetFrameMs ?? 1000 / 60,
      sampleWindow: Math.max(1, options.sampleWindow ?? 30),
      downgradeThreshold: options.downgradeThreshold ?? 1.12,
      upgradeThreshold: options.upgradeThreshold ?? 0.82,
      minRenderScale: options.minRenderScale ?? 0.5,
      maxRenderScale: options.maxRenderScale ?? 1,
      renderScaleStep: options.renderScaleStep ?? 0.1,
      cooldownMs: options.cooldownMs ?? 500,
    };
    // Only real customizations survive a tier change; everything else follows the tier table.
    const base = QUALITY_BY_TIER[settings.tier];
    const overrides: Partial<QualitySettings> = {};
    if (settings.pixelRatio !== base.pixelRatio) overrides.pixelRatio = settings.pixelRatio;
    if (settings.shadows !== base.shadows) overrides.shadows = settings.shadows;
    if (settings.shadowMapSize !== base.shadowMapSize) overrides.shadowMapSize = settings.shadowMapSize;
    if (settings.antialias !== base.antialias) overrides.antialias = settings.antialias;
    if (settings.maxLights !== base.maxLights) overrides.maxLights = settings.maxLights;
    if (settings.particleScale !== base.particleScale) overrides.particleScale = settings.particleScale;
    if (settings.postProcessing !== base.postProcessing) overrides.postProcessing = settings.postProcessing;
    if (settings.msaaSamples !== base.msaaSamples) overrides.msaaSamples = settings.msaaSamples;
    this.overrides = overrides;
    this.ceiling = settings.tier;
    this.currentTier = settings.tier;
    this.currentScale = Math.max(this.options.minRenderScale, Math.min(this.options.maxRenderScale, settings.renderScale));
    this.initialScale = this.currentScale;
    this.currentSettings = resolveQuality(this.currentTier, { ...this.overrides, renderScale: this.currentScale });
  }

  get settings(): QualitySettings {
    return this.currentSettings;
  }

  onQualityChange(listener: (change: QualityChange) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) this.listeners.splice(index, 1);
    };
  }

  /** Records one frame; returns the change when this frame closed a window that moved quality. */
  recordFrame(frameMs: number): QualityChange | null {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return null;
    this.samples.push(frameMs);
    this.sinceChangeMs += frameMs;
    if (this.samples.length < this.options.sampleWindow) return null;

    let total = 0;
    for (const sample of this.samples) total += sample;
    const average = total / this.samples.length;
    this.samples.length = 0;

    const { targetFrameMs, downgradeThreshold, upgradeThreshold, cooldownMs } = this.options;
    if (average > targetFrameMs * downgradeThreshold && this.sinceChangeMs >= cooldownMs) {
      return this.step(-1, average);
    }
    if (average < targetFrameMs * upgradeThreshold && this.sinceChangeMs >= cooldownMs * 2) {
      return this.step(1, average);
    }
    return null;
  }

  /** Forgets the samples and returns to the settings the director was created with. */
  reset(): void {
    this.samples.length = 0;
    this.sinceChangeMs = 0;
    this.currentTier = this.ceiling;
    this.currentScale = this.initialScale;
    this.currentSettings = resolveQuality(this.currentTier, { ...this.overrides, renderScale: this.currentScale });
  }

  private step(direction: -1 | 1, frameMs: number): QualityChange | null {
    const previousTier = this.currentTier;
    const previousScale = this.currentScale;
    const { minRenderScale, maxRenderScale, renderScaleStep } = this.options;

    if (direction > 0) {
      if (this.currentScale < maxRenderScale - 1e-6) {
        this.currentScale = Math.min(maxRenderScale, this.currentScale + renderScaleStep);
      } else if (tierRank(this.currentTier) < tierRank(this.ceiling)) {
        this.currentTier = shiftTier(this.currentTier, 1);
      } else {
        return null;
      }
    } else if (this.currentScale > minRenderScale + 1e-6) {
      this.currentScale = Math.max(minRenderScale, this.currentScale - renderScaleStep);
    } else if (tierRank(this.currentTier) > 0) {
      this.currentTier = shiftTier(this.currentTier, -1);
      this.currentScale = maxRenderScale;
    } else {
      return null;
    }

    this.sinceChangeMs = 0;
    this.currentSettings = resolveQuality(this.currentTier, { ...this.overrides, renderScale: this.currentScale });
    const change: QualityChange = {
      tier: this.currentTier,
      previousTier,
      renderScale: this.currentScale,
      previousRenderScale: previousScale,
      frameMs,
    };
    for (const listener of this.listeners) listener(change);
    return change;
  }
}

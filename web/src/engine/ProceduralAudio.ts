export type SfxPresetName =
  | 'footstep'
  | 'gunshot'
  | 'impact'
  | 'pickup'
  | 'door'
  | 'alarm'
  | 'thunder'
  | 'heartbeat'
  | 'ui_click'
  | 'explosion'
  | 'jump'
  | 'win';

export interface SynthPatch {
  wave?: OscillatorType;
  freqStart: number;
  freqEnd: number;
  duration: number;
  gain?: number;
  noiseMix?: number;
  filterCutoff?: number;
}

export const SFX_PRESETS: Record<SfxPresetName, SynthPatch> = {
  footstep: { wave: 'triangle', freqStart: 130, freqEnd: 55, duration: 0.08, gain: 0.22, noiseMix: 0.35, filterCutoff: 600 },
  gunshot: { wave: 'sawtooth', freqStart: 220, freqEnd: 40, duration: 0.18, gain: 0.55, noiseMix: 0.85, filterCutoff: 2400 },
  impact: { wave: 'sine', freqStart: 160, freqEnd: 42, duration: 0.14, gain: 0.4, noiseMix: 0.5, filterCutoff: 900 },
  pickup: { wave: 'triangle', freqStart: 520, freqEnd: 1040, duration: 0.16, gain: 0.3, noiseMix: 0, filterCutoff: 4000 },
  door: { wave: 'sawtooth', freqStart: 110, freqEnd: 85, duration: 0.35, gain: 0.28, noiseMix: 0.25, filterCutoff: 420 },
  alarm: { wave: 'square', freqStart: 880, freqEnd: 660, duration: 0.28, gain: 0.25, noiseMix: 0, filterCutoff: 2800 },
  thunder: { wave: 'sawtooth', freqStart: 95, freqEnd: 28, duration: 0.9, gain: 0.5, noiseMix: 0.9, filterCutoff: 320 },
  heartbeat: { wave: 'sine', freqStart: 75, freqEnd: 38, duration: 0.22, gain: 0.45, noiseMix: 0, filterCutoff: 220 },
  ui_click: { wave: 'sine', freqStart: 900, freqEnd: 600, duration: 0.04, gain: 0.18, noiseMix: 0, filterCutoff: 5000 },
  explosion: { wave: 'sawtooth', freqStart: 140, freqEnd: 24, duration: 0.65, gain: 0.6, noiseMix: 0.92, filterCutoff: 500 },
  jump: { wave: 'sine', freqStart: 240, freqEnd: 540, duration: 0.14, gain: 0.25, noiseMix: 0, filterCutoff: 3200 },
  win: { wave: 'triangle', freqStart: 440, freqEnd: 880, duration: 0.42, gain: 0.32, noiseMix: 0, filterCutoff: 4800 },
};

export interface PlayedSfxEvent {
  name: string;
  timestamp: number;
  volume: number;
  synthesized: boolean;
}

/**
 * Zero-dependency, headless-safe Procedural Web Audio Synthesizer.
 * Enables AI agents to trigger game SFX and custom synth patches without external audio files.
 */
export class ProceduralAudio {
  private ctx: AudioContext | null = null;
  private masterVolume = 0.7;
  private muted = false;
  private history: PlayedSfxEvent[] = [];

  setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  playPreset(preset: SfxPresetName, volumeScale = 1): PlayedSfxEvent {
    const patch = SFX_PRESETS[preset];
    return this.playPatch(patch, preset, volumeScale);
  }

  playPatch(patch: SynthPatch, label = 'custom', volumeScale = 1): PlayedSfxEvent {
    const effectiveGain = Math.max(0, Math.min(1, (patch.gain ?? 0.3) * volumeScale * this.masterVolume));
    let synthesized = false;

    if (!this.muted && effectiveGain > 0) {
      const ctx = this.ensureContext();
      if (ctx) {
        try {
          if (ctx.state === 'suspended') {
            void ctx.resume();
          }
          this.renderPatch(ctx, patch, effectiveGain);
          synthesized = true;
        } catch {
          synthesized = false;
        }
      }
    }

    const event: PlayedSfxEvent = {
      name: label,
      timestamp: Date.now(),
      volume: effectiveGain,
      synthesized,
    };
    this.history.push(event);
    if (this.history.length > 50) this.history.shift();
    return event;
  }

  getHistory(): PlayedSfxEvent[] {
    return [...this.history];
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AudioCtx =
      typeof globalThis !== 'undefined'
        ? ((globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
            .AudioContext ??
          (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (!AudioCtx) return null;
    this.ctx = new AudioCtx();
    return this.ctx;
  }

  private renderPatch(ctx: AudioContext, patch: SynthPatch, peakGain: number): void {
    const now = ctx.currentTime;
    const dur = Math.max(0.02, patch.duration);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(patch.filterCutoff ?? 3000, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.exponentialRampToValueAtTime(Math.max(0.001, peakGain), now + Math.min(0.015, dur * 0.2));
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    filter.connect(env);
    env.connect(ctx.destination);

    // Tone oscillator
    const osc = ctx.createOscillator();
    osc.type = patch.wave ?? 'sine';
    osc.frequency.setValueAtTime(Math.max(20, patch.freqStart), now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, patch.freqEnd), now + dur);
    osc.connect(filter);
    osc.start(now);
    osc.stop(now + dur + 0.01);

    // Optional filtered white noise layer
    const noiseMix = Math.max(0, Math.min(1, patch.noiseMix ?? 0));
    if (noiseMix > 0) {
      const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;
      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(noiseMix, now);
      noise.connect(noiseGain);
      noiseGain.connect(filter);
      noise.start(now);
      noise.stop(now + dur + 0.01);
    }
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.history.length = 0;
  }
}

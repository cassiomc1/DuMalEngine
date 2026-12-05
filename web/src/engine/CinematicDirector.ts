import * as THREE from 'three';
import type { EntityWorld } from './EntityWorld';
import type { Vec3Tuple } from './SceneBlueprint';

export type CameraShotKind = 'static_cut' | 'dolly' | 'orbit_shot' | 'handheld' | 'dolly_zoom';

export interface CameraShot {
  id: string;
  kind: CameraShotKind;
  duration: number;
  from: Vec3Tuple;
  to?: Vec3Tuple;
  target?: Vec3Tuple;
  targetEntityName?: string;
  fovStart?: number;
  fovEnd?: number;
  orbitRadius?: number;
  orbitSpeed?: number;
  orbitHeight?: number;
  shakeAmplitude?: number;
  shakeFrequency?: number;
}

export interface EvaluatedCameraPose {
  shotId: string;
  shotIndex: number;
  shotProgress: number;
  position: Vec3Tuple;
  target: Vec3Tuple;
  fov: number;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Multi-shot Cinematic Camera Director & Sequencer.
 * Lets AI agents and designers direct multi-angle cutscenes, game trailers, and
 * Vertigo dolly-zoom shots declaratively with deterministic evaluation.
 */
export class CinematicDirector {
  private shots: CameraShot[] = [];
  private elapsed = 0;
  private playing = false;
  private loop = false;
  private lastShotIndex = -1;
  private onShotChange?: (shot: CameraShot, index: number) => void;

  constructor(shots: CameraShot[] = [], options: { loop?: boolean; onShotChange?: (shot: CameraShot, index: number) => void } = {}) {
    this.shots = [...shots];
    this.loop = options.loop ?? false;
    this.onShotChange = options.onShotChange;
  }

  setSequence(shots: CameraShot[], loop = false): void {
    this.shots = [...shots];
    this.loop = loop;
    this.elapsed = 0;
    this.lastShotIndex = -1;
  }

  get totalDuration(): number {
    return this.shots.reduce((sum, s) => sum + Math.max(0.01, s.duration), 0);
  }

  play(): void {
    this.playing = true;
  }

  pause(): void {
    this.playing = false;
  }

  reset(): void {
    this.elapsed = 0;
    this.lastShotIndex = -1;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  evaluateAt(timeSec: number, world?: EntityWorld): EvaluatedCameraPose | null {
    if (this.shots.length === 0) return null;
    const total = this.totalDuration;
    const clampedTime = this.loop && total > 0 ? ((timeSec % total) + total) % total : Math.max(0, Math.min(timeSec, total));

    let acc = 0;
    let shotIndex = this.shots.length - 1;
    let localTime = 0;
    for (let i = 0; i < this.shots.length; i++) {
      const dur = Math.max(0.01, this.shots[i].duration);
      if (clampedTime <= acc + dur || i === this.shots.length - 1) {
        shotIndex = i;
        localTime = Math.min(dur, Math.max(0, clampedTime - acc));
        break;
      }
      acc += dur;
    }

    const shot = this.shots[shotIndex];
    const dur = Math.max(0.01, shot.duration);
    const rawT = Math.min(1, Math.max(0, localTime / dur));
    const easedT = easeInOutCubic(rawT);

    // Resolve look target (named entity overrides static target)
    let target: Vec3Tuple = shot.target ?? [0, 1.5, 0];
    if (shot.targetEntityName && world) {
      const ent = world.getEntityByName(shot.targetEntityName);
      if (ent?.components.transform) {
        const p = ent.components.transform.position;
        target = [p.x, p.y, p.z];
      }
    }

    const fovStart = shot.fovStart ?? 60;
    const fovEnd = shot.fovEnd ?? fovStart;
    let fov = lerp(fovStart, fovEnd, easedT);
    let pos: Vec3Tuple = [...shot.from];

    switch (shot.kind) {
      case 'static_cut':
        pos = [...shot.from];
        break;
      case 'dolly': {
        const to = shot.to ?? shot.from;
        pos = [lerp(shot.from[0], to[0], easedT), lerp(shot.from[1], to[1], easedT), lerp(shot.from[2], to[2], easedT)];
        break;
      }
      case 'orbit_shot': {
        const radius = shot.orbitRadius ?? Math.max(2, Math.hypot(shot.from[0] - target[0], shot.from[2] - target[2]));
        const startAngle = Math.atan2(shot.from[2] - target[2], shot.from[0] - target[0]);
        const speed = shot.orbitSpeed ?? Math.PI * 0.5;
        const angle = startAngle + localTime * speed;
        const height = shot.orbitHeight ?? shot.from[1];
        pos = [target[0] + Math.cos(angle) * radius, height, target[2] + Math.sin(angle) * radius];
        break;
      }
      case 'handheld': {
        const amp = shot.shakeAmplitude ?? 0.14;
        const freq = shot.shakeFrequency ?? 5.5;
        const to = shot.to ?? shot.from;
        const bx = lerp(shot.from[0], to[0], easedT);
        const by = lerp(shot.from[1], to[1], easedT);
        const bz = lerp(shot.from[2], to[2], easedT);
        pos = [
          bx + Math.sin(localTime * freq * 1.1) * amp,
          by + Math.cos(localTime * freq * 1.7) * amp * 0.7,
          bz + Math.sin(localTime * freq * 0.8 + 1.3) * amp * 0.6,
        ];
        break;
      }
      case 'dolly_zoom': {
        // Vertigo effect: dolly forward/backward while counter-adjusting FOV to keep subject scale constant
        const to = shot.to ?? [target[0] + (shot.from[0] - target[0]) * 0.55, shot.from[1], target[2] + (shot.from[2] - target[2]) * 0.55];
        pos = [lerp(shot.from[0], to[0], easedT), lerp(shot.from[1], to[1], easedT), lerp(shot.from[2], to[2], easedT)];
        const d0 = Math.max(0.5, Math.hypot(shot.from[0] - target[0], shot.from[1] - target[1], shot.from[2] - target[2]));
        const dNow = Math.max(0.5, Math.hypot(pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]));
        const halfHeight = d0 * Math.tan(((fovStart * 0.5) * Math.PI) / 180);
        fov = Math.max(20, Math.min(115, (2 * Math.atan(halfHeight / dNow) * 180) / Math.PI));
        break;
      }
    }

    return {
      shotId: shot.id,
      shotIndex,
      shotProgress: round3(rawT),
      position: [round3(pos[0]), round3(pos[1]), round3(pos[2])],
      target: [round3(target[0]), round3(target[1]), round3(target[2])],
      fov: round3(fov),
    };
  }

  applyPose(camera: THREE.PerspectiveCamera, pose: EvaluatedCameraPose): void {
    camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
    camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
    if (Math.abs(camera.fov - pose.fov) > 0.01) {
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
    }
  }

  update(dt: number, camera: THREE.PerspectiveCamera, world?: EntityWorld): EvaluatedCameraPose | null {
    if (!this.playing || this.shots.length === 0) return null;
    this.elapsed += Math.max(0, dt);
    const pose = this.evaluateAt(this.elapsed, world);
    if (!pose) return null;

    if (pose.shotIndex !== this.lastShotIndex) {
      this.lastShotIndex = pose.shotIndex;
      this.onShotChange?.(this.shots[pose.shotIndex], pose.shotIndex);
    }

    this.applyPose(camera, pose);
    if (!this.loop && this.elapsed >= this.totalDuration) {
      this.playing = false;
    }
    return pose;
  }
}

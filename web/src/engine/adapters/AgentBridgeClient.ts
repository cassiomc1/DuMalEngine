import * as THREE from 'three';
import type { DuMalEngine, RenderDebugMode } from '../DuMalEngine';
import type { Game2D } from '../2d/Game2D';
import { serializeDuMalScene } from './ColabH100Adapter';
import {
  SceneHistory,
  applySceneBlueprint,
  exportSceneBlueprint,
  type SceneBlueprint,
  type Vec3Tuple,
} from '../SceneBlueprint';
import {
  auditScene,
  hasLineOfSight,
  queryNearby,
  raycastWorld,
  snapEntityToGround,
} from '../SpatialOracle';
import { ProceduralAudio, SFX_PRESETS, type SfxPresetName, type SynthPatch } from '../ProceduralAudio';
import { WORLD_ARCHETYPES, generateProceduralWorld, type WorldArchetype } from '../ProceduralWorldGen';
import { CinematicDirector, type CameraShot } from '../CinematicDirector';
import { exportPlayableHtmlGame } from '../GameExporter';

export interface AgentCommandMessage {
  id: string;
  action: string;
  params?: Record<string, unknown>;
}

/** Studio-level operations the engine itself does not own: the 2D/3D switch and the running 2D game. */
export interface StudioModeHooks {
  getMode(): '2d' | '3d';
  setMode(mode: '2d' | '3d'): void;
  getGame2D(): Game2D | null;
}

export interface CanvasCapture {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
}

export interface CaptureOptions {
  /** Longest side is scaled down to this many pixels (default 1280) to keep payloads small. */
  maxWidth?: number;
  mimeType?: 'image/png' | 'image/jpeg';
  /** JPEG quality 0-1 (ignored for PNG). */
  quality?: number;
}

const DEFAULT_CAPTURE_MAX_WIDTH = 1280;
const MAX_AGENT_FRAMES = 600;

/**
 * Encodes a WebGL canvas to a data URL. Must be called right after `renderer.render()` in the same task:
 * without `preserveDrawingBuffer` the browser clears the drawing buffer once it is composited.
 */
export function captureCanvas(source: HTMLCanvasElement, options: CaptureOptions = {}): CanvasCapture {
  const mimeType = options.mimeType ?? 'image/jpeg';
  const maxWidth = Math.max(1, Math.round(options.maxWidth ?? DEFAULT_CAPTURE_MAX_WIDTH));
  let canvas = source;
  let width = source.width;
  let height = source.height;
  if (width > maxWidth) {
    height = Math.max(1, Math.round((height * maxWidth) / width));
    width = maxWidth;
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')!.drawImage(source, 0, 0, width, height);
  }
  return { dataUrl: canvas.toDataURL(mimeType, options.quality ?? 0.85), mimeType, width, height };
}

/**
 * Resolves the per-launch bridge token printed by the MCP server on startup.
 * Precedence: `?bridgeToken=` URL parameter (persisted to localStorage), then
 * `window.__DUMAL_BRIDGE_TOKEN__`, then the persisted `dumal.bridgeToken` entry.
 */
export function resolveStudioBridgeToken(): string {
  const fromQuery =
    typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('bridgeToken');
  if (fromQuery) {
    try {
      localStorage.setItem('dumal.bridgeToken', fromQuery);
    } catch {
      // ignore storage failures
    }
    return fromQuery;
  }
  const injected = (globalThis as unknown as { __DUMAL_BRIDGE_TOKEN__?: string }).__DUMAL_BRIDGE_TOKEN__;
  if (injected) return injected;
  try {
    return localStorage.getItem('dumal.bridgeToken') ?? '';
  } catch {
    return '';
  }
}

/** Appends the Studio bridge token (`?token=`) to a bridge URL when one is configured. */
export function withStudioBridgeToken(url: string): string {
  const token = resolveStudioBridgeToken();
  if (!token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

/**
 * Live WebSocket client that connects DuMalEngine Studio (Three.js in the browser)
 * to the DuMalEngine MCP Server (`mcp-server/`), allowing AI agents to directly
 * inspect and manipulate the 3D scene in real time.
 */
export class AgentBridgeClient {
  private readonly engine: DuMalEngine;
  private url: string;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private shouldReconnect = false;
  private connected = false;
  private studio: StudioModeHooks | null = null;
  private readonly history = new SceneHistory();
  private readonly audio = new ProceduralAudio();
  private statusListeners: Array<(connected: boolean, message: string) => void> = [];

  constructor(engine: DuMalEngine, url = 'ws://127.0.0.1:4173/ws/studio') {
    this.engine = engine;
    this.url = url;
  }

  /** Lets agent commands switch the Studio between 3D and the 2D sample and drive the running 2D game. */
  attachStudio(hooks: StudioModeHooks): void {
    this.studio = hooks;
  }

  isConnected(): boolean {
    return this.connected;
  }

  onStatus(listener: (connected: boolean, message: string) => void): () => void {
    this.statusListeners.push(listener);
    return () => {
      this.statusListeners = this.statusListeners.filter((l) => l !== listener);
    };
  }

  connect(url?: string): void {
    if (url) this.url = url.trim();
    this.shouldReconnect = true;
    this.openSocket();
  }

  disconnect(): void {
    this.shouldReconnect = false;
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.setConnected(false, 'MCP Bridge disconnected');
  }

  private openSocket(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    try {
      const ws = new WebSocket(withStudioBridgeToken(this.url));
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.setConnected(true, 'MCP Agent Bridge connected');
        this.sendStateSync();
      });

      ws.addEventListener('message', async (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as AgentCommandMessage;
          const result = await this.handleCommand(msg);
          if (
            msg.action === 'spawn_entity' ||
            msg.action === 'update_entity' ||
            msg.action === 'remove_entity' ||
            msg.action === 'apply_blueprint' ||
            msg.action === 'scene_checkpoint' ||
            msg.action === 'batch_commands' ||
            msg.action === 'generate_world'
          ) {
            this.engine.notifyWorldChanged();
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result }));
          }
        } catch (err) {
          const id = (() => {
            try {
              return JSON.parse(String(event.data)).id ?? '';
            } catch {
              return '';
            }
          })();
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(
            JSON.stringify({
              type: 'response',
              id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        }
      });

      ws.addEventListener('close', (ev) => {
        if (this.ws !== ws) return;
        this.ws = null;
        if (ev.code === 4409) {
          // A newer Studio tab took over the bridge; reconnecting would just steal it back.
          this.shouldReconnect = false;
          this.setConnected(false, 'MCP Bridge is now used by another Studio tab');
          return;
        }
        const rejected = ev.code === 4401 || ev.code === 4403;
        this.setConnected(
          false,
          rejected ? 'MCP Bridge rejected the connection (token/origin); reopen the Studio with ?bridgeToken=<token>' : 'Waiting for MCP Server...'
        );
        if (this.shouldReconnect) {
          this.reconnectTimer = globalThis.setTimeout(() => this.openSocket(), 4000);
        }
      });

      ws.addEventListener('error', () => {
        // close handler will schedule reconnect cleanly
      });
    } catch {
      this.setConnected(false, 'MCP Bridge unavailable');
    }
  }

  sendStateSync(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        type: 'state_sync',
        snapshot: serializeDuMalScene(this.engine),
        stats: this.engine.getStats(),
      })
    );
  }

  private async handleCommand(msg: AgentCommandMessage): Promise<unknown> {
    const p = msg.params ?? {};

    switch (msg.action) {
      case 'get_scene_state':
        return {
          snapshot: serializeDuMalScene(this.engine),
          stats: this.engine.getStats(),
        };

      case 'spawn_entity': {
        const name = String(p.name ?? 'AgentEntity');
        const kind = String(p.kind ?? 'box');
        const pos = (p.position as [number, number, number] | undefined) ?? [0, 1.5, 0];
        const rot = (p.rotation as [number, number, number] | undefined) ?? [0, 0, 0];
        const scl = (p.scale as [number, number, number] | undefined) ?? [1, 1, 1];
        const color = String(p.color ?? '#38bdf8');
        const emissive = String(p.emissive ?? '#000000');
        const emissiveIntensity = Number(p.emissiveIntensity ?? 0);
        const roughness = Number(p.roughness ?? 0.55);
        const metalness = Number(p.metalness ?? 0.15);

        if (kind === 'gltf_url') {
          if (typeof p.url !== 'string' || !/^https?:\/\//i.test(p.url)) {
            throw new Error('gltf_url requires an http(s) url');
          }
          const { entity } = await this.engine.importGLTFUrl(p.url, name);
          return { entityId: entity.id, name: entity.name };
        }

        if (kind === 'point_light' || kind === 'spot_light') {
          const intensity = Number(p.intensity ?? 25);
          const distance = Number(p.distance ?? 30);
          const light =
            kind === 'spot_light'
              ? new THREE.SpotLight(color, intensity, distance, Math.PI / 4, 0.5)
              : new THREE.PointLight(color, intensity, distance);
          // Keep light at local origin inside holder so transform.position is not applied twice
          light.position.set(0, 0, 0);
          light.castShadow = true;

          const holder = new THREE.Group();
          holder.add(light);
          const bulb = new THREE.Mesh(
            new THREE.SphereGeometry(0.18, 10, 10),
            new THREE.MeshBasicMaterial({ color })
          );
          holder.add(bulb);

          const entity = this.engine.world.createEntity(name, {
            object3D: holder,
            transform: {
              position: new THREE.Vector3(pos[0], pos[1], pos[2]),
              rotation: new THREE.Euler(rot[0], rot[1], rot[2]),
              scale: new THREE.Vector3(1, 1, 1),
            },
            light: { light, baseIntensity: intensity },
            tags: new Set(['agent', 'light-source']),
          });
          return { entityId: entity.id, name: entity.name };
        }

        let geo: THREE.BufferGeometry;
        switch (kind) {
          case 'sphere':
            geo = new THREE.SphereGeometry(0.5, 24, 18);
            break;
          case 'cylinder':
            geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 20);
            break;
          case 'cone':
            geo = new THREE.ConeGeometry(0.5, 1, 20);
            break;
          case 'plane':
            geo = new THREE.PlaneGeometry(1, 1);
            break;
          default:
            geo = new THREE.BoxGeometry(1, 1, 1);
            break;
        }

        const mat = new THREE.MeshStandardMaterial({
          color,
          emissive,
          emissiveIntensity,
          roughness,
          metalness,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;

        const animation = typeof p.animation === 'string' ? p.animation : undefined;
        const baseY = pos[1];
        const entity = this.engine.world.createEntity(name, {
          object3D: mesh,
          transform: {
            position: new THREE.Vector3(pos[0], pos[1], pos[2]),
            rotation: new THREE.Euler(rot[0], rot[1], rot[2]),
            scale: new THREE.Vector3(scl[0], scl[1], scl[2]),
          },
          behavior:
            animation === 'spin'
              ? {
                  onUpdate: (e, dt) => {
                    e.components.transform!.rotation.y += dt * 1.2;
                  },
                }
              : animation === 'float'
                ? {
                    onUpdate: (e, dt, elapsed) => {
                      e.components.transform!.rotation.y += dt * 0.7;
                      e.components.transform!.position.y = baseY + Math.sin(elapsed * 2.0) * 0.35;
                    },
                  }
                : undefined,
          tags: new Set(['agent', kind]),
        });
        return { entityId: entity.id, name: entity.name };
      }

      case 'update_entity': {
        const targetId = p.entityId !== undefined ? Number(p.entityId) : undefined;
        const targetName = typeof p.name === 'string' ? p.name : undefined;
        const entity =
          targetId !== undefined
            ? this.engine.world.getEntity(targetId)
            : this.engine.world.getAllEntities().find((e) => e.name === targetName);
        if (!entity) {
          throw new Error(`Entity not found (id=${targetId}, name=${targetName})`);
        }
        if (Array.isArray(p.position) && entity.components.transform) {
          entity.components.transform.position.set(Number(p.position[0]), Number(p.position[1]), Number(p.position[2]));
        }
        if (Array.isArray(p.rotation) && entity.components.transform) {
          entity.components.transform.rotation.set(Number(p.rotation[0]), Number(p.rotation[1]), Number(p.rotation[2]));
        }
        if (Array.isArray(p.scale) && entity.components.transform) {
          entity.components.transform.scale.set(Number(p.scale[0]), Number(p.scale[1]), Number(p.scale[2]));
        }
        this.engine.world.syncTransformToObject(entity);
        if (typeof p.visible === 'boolean') {
          this.engine.world.setEntityVisible(entity.id, p.visible);
        }
        if (entity.components.object3D) {
          entity.components.object3D.traverse((child) => {
            if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
              const mat = child.material as THREE.MeshStandardMaterial;
              if (typeof p.color === 'string') mat.color?.set(p.color);
              if (typeof p.emissive === 'string') mat.emissive?.set(p.emissive);
              if (typeof p.emissiveIntensity === 'number') mat.emissiveIntensity = p.emissiveIntensity;
              if (typeof p.roughness === 'number') mat.roughness = p.roughness;
              if (typeof p.metalness === 'number') mat.metalness = p.metalness;
            }
          });
        }
        if (entity.components.light) {
          if (typeof p.color === 'string') entity.components.light.light.color.set(p.color);
          if (typeof p.intensity === 'number') {
            entity.components.light.light.intensity = p.intensity;
            entity.components.light.baseIntensity = p.intensity;
          }
        }
        return { entityId: entity.id, name: entity.name, updated: true };
      }

      case 'remove_entity': {
        const targetId = p.entityId !== undefined ? Number(p.entityId) : undefined;
        const targetName = typeof p.name === 'string' ? p.name : undefined;
        const entity =
          targetId !== undefined
            ? this.engine.world.getEntity(targetId)
            : this.engine.world.getAllEntities().find((e) => e.name === targetName);
        if (!entity) return { removed: false };
        return { removed: this.engine.world.removeEntity(entity.id), entityId: entity.id };
      }

      case 'set_atmosphere': {
        if (typeof p.preset === 'string') {
          this.engine.applyAmbiancePreset(p.preset);
        }
        const partial: Record<string, unknown> = {};
        for (const key of [
          'sunElevation',
          'sunAzimuth',
          'fogDensity',
          'fogColor',
          'cloudiness',
          'starIntensity',
          'exposure',
          'sunIntensity',
          'ambientIntensity',
        ]) {
          if (p[key] !== undefined) partial[key] = p[key];
        }
        const state = Object.keys(partial).length > 0 ? this.engine.updateAmbiance(partial) : this.engine.atmosphere.getState();
        return state;
      }

      case 'set_camera': {
        if (p.mode === 'orbit' || p.mode === 'free') {
          this.engine.setCameraMode(p.mode);
        }
        if (Array.isArray(p.position)) {
          this.engine.camera.position.set(Number(p.position[0]), Number(p.position[1]), Number(p.position[2]));
        }
        if (Array.isArray(p.target)) {
          this.engine.cameraController.setTarget(Number(p.target[0]), Number(p.target[1]), Number(p.target[2]));
        }
        if (typeof p.fov === 'number') {
          this.engine.camera.fov = p.fov;
          this.engine.camera.updateProjectionMatrix();
        }
        if (typeof p.focusEntityName === 'string') {
          const found = this.engine.world.getAllEntities().find((e) => e.name === p.focusEntityName);
          if (found?.components.object3D) {
            this.engine.cameraController.focusOnObject(found.components.object3D);
          }
        }
        return { position: this.engine.camera.position.toArray(), fov: this.engine.camera.fov };
      }

      case 'set_flashlight': {
        if (typeof p.enabled === 'boolean') this.engine.flashlight.setEnabled(p.enabled);
        if (typeof p.boosted === 'boolean') this.engine.flashlight.setBoosted(p.boosted);
        return {
          enabled: this.engine.flashlight.isEnabled(),
          boosted: this.engine.flashlight.isBoosted(),
        };
      }

      case 'set_render_mode': {
        if (p.debugMode === 'lit' || p.debugMode === 'wireframe' || p.debugMode === 'normals') {
          this.engine.setDebugMode(p.debugMode as RenderDebugMode);
        }
        if (typeof p.grid === 'boolean') this.engine.setGridVisible(p.grid);
        if (typeof p.bounds === 'boolean') this.engine.setBoundsVisible(p.bounds);
        if (p.resetDemo === true) this.engine.resetDemoWorld();
        return {
          debugMode: this.engine.getDebugMode(),
          grid: this.engine.isGridVisible(),
          bounds: this.engine.isBoundsVisible(),
        };
      }

      case 'capture_viewport': {
        const game = this.studio?.getGame2D() ?? null;
        if (game) game.step(0);
        else this.engine.renderer.render(this.engine.scene, this.engine.camera);
        return captureCanvas(this.engine.renderer.domElement as HTMLCanvasElement, {
          maxWidth: typeof p.maxWidth === 'number' ? p.maxWidth : undefined,
          mimeType: p.format === 'png' ? 'image/png' : p.format === 'jpeg' ? 'image/jpeg' : undefined,
          quality: typeof p.quality === 'number' ? p.quality : undefined,
        });
      }

      case 'set_studio_mode': {
        if (!this.studio) throw new Error('Studio mode switching is not available in this embedding');
        if (p.mode !== '2d' && p.mode !== '3d') throw new Error('mode must be "2d" or "3d"');
        this.studio.setMode(p.mode);
        return this.studioModeState();
      }

      case 'get_game_state':
        return this.studioModeState();

      case 'send_input': {
        const game = this.requireGame2D();
        const action = typeof p.action === 'string' ? p.action : '';
        const down = p.down !== false;
        if (!(down ? game.input.pressAction(action) : game.input.releaseAction(action))) {
          const bound = game.input.boundActions().join(', ') || '(none)';
          throw new Error(`Unknown input action "${action}". Bound actions: ${bound}`);
        }
        const frames = this.frameCount(p.frames, 0);
        if (frames > 0) game.step(frames);
        return this.studioModeState();
      }

      case 'step_game': {
        const game = this.requireGame2D();
        game.step(this.frameCount(p.frames, 1));
        return this.studioModeState();
      }

      case 'apply_blueprint': {
        const blueprint = p.blueprint as SceneBlueprint | undefined;
        if (!blueprint || !Array.isArray(blueprint.entities)) {
          throw new Error('apply_blueprint requires a blueprint with an entities array');
        }
        this.history.pushUndo(this.engine.world, blueprint.name ?? 'before-blueprint');
        const result = applySceneBlueprint(this.engine.world, blueprint, {
          clearExisting: p.clearExisting === true,
          clearTags: Array.isArray(p.clearTags) ? (p.clearTags as string[]) : undefined,
          extraTags: ['agent'],
          offset: Array.isArray(p.offset) ? (p.offset as Vec3Tuple) : undefined,
        });
        if (blueprint.atmosphere) {
          if (blueprint.atmosphere.preset) {
            this.engine.applyAmbiancePreset(blueprint.atmosphere.preset);
          }
          const { preset: _ignored, ...rest } = blueprint.atmosphere;
          if (Object.keys(rest).length > 0) {
            this.engine.updateAmbiance(rest);
          }
        }
        if (blueprint.camera) {
          if (blueprint.camera.mode) this.engine.setCameraMode(blueprint.camera.mode);
          if (blueprint.camera.position) {
            this.engine.camera.position.set(...blueprint.camera.position);
          }
          if (blueprint.camera.target) {
            this.engine.cameraController.setTarget(...blueprint.camera.target);
          }
          if (typeof blueprint.camera.fov === 'number') {
            this.engine.camera.fov = blueprint.camera.fov;
            this.engine.camera.updateProjectionMatrix();
          }
        }
        return {
          ...result,
          totalEntities: this.engine.world.count,
          canUndo: this.history.canUndo,
        };
      }

      case 'export_blueprint': {
        return exportSceneBlueprint(this.engine.world, {
          name: typeof p.name === 'string' ? p.name : undefined,
          description: typeof p.description === 'string' ? p.description : undefined,
          excludeTags: Array.isArray(p.excludeTags) ? (p.excludeTags as string[]) : undefined,
        });
      }

      case 'spatial_query': {
        const query = String(p.query ?? 'audit_scene');
        switch (query) {
          case 'raycast': {
            const origin = p.origin as Vec3Tuple | undefined;
            const direction = p.direction as Vec3Tuple | undefined;
            if (!Array.isArray(origin) || !Array.isArray(direction)) {
              throw new Error('raycast requires origin and direction [x, y, z]');
            }
            return {
              hit: raycastWorld(this.engine.world, origin, direction, {
                maxDistance: typeof p.maxDistance === 'number' ? p.maxDistance : undefined,
                ignoreTags: Array.isArray(p.ignoreTags) ? (p.ignoreTags as string[]) : undefined,
              }),
            };
          }
          case 'nearby': {
            const center = p.center as Vec3Tuple | undefined;
            const radius = Number(p.radius ?? 10);
            if (!Array.isArray(center)) throw new Error('nearby requires center [x, y, z]');
            return {
              entities: queryNearby(this.engine.world, center, radius, {
                tag: typeof p.tag === 'string' ? p.tag : undefined,
              }),
            };
          }
          case 'line_of_sight': {
            const from = p.from as Vec3Tuple | undefined;
            const to = p.to as Vec3Tuple | undefined;
            if (!Array.isArray(from) || !Array.isArray(to)) {
              throw new Error('line_of_sight requires from and to [x, y, z]');
            }
            return hasLineOfSight(this.engine.world, from, to, {
              ignoreTags: Array.isArray(p.ignoreTags) ? (p.ignoreTags as string[]) : undefined,
            });
          }
          case 'snap_to_ground': {
            const targetId = p.entityId !== undefined ? Number(p.entityId) : undefined;
            const targetName = typeof p.name === 'string' ? p.name : undefined;
            const entity =
              targetId !== undefined
                ? this.engine.world.getEntity(targetId)
                : targetName
                  ? this.engine.world.getEntityByName(targetName)
                  : undefined;
            if (!entity) throw new Error('Entity not found for snap_to_ground');
            const groundY = typeof p.groundY === 'number' ? p.groundY : 0;
            return snapEntityToGround(this.engine.world, entity.id, groundY);
          }
          case 'audit_scene':
          default:
            return auditScene(this.engine.world, {
              groundY: typeof p.groundY === 'number' ? p.groundY : 0,
              floatingThreshold: typeof p.floatingThreshold === 'number' ? p.floatingThreshold : undefined,
              overlapTolerance: typeof p.overlapTolerance === 'number' ? p.overlapTolerance : undefined,
            });
        }
      }

      case 'scene_checkpoint': {
        const op = String(p.op ?? 'list');
        switch (op) {
          case 'save': {
            const name = String(p.name ?? `checkpoint-${Date.now()}`);
            return { saved: this.history.saveCheckpoint(name, this.engine.world) };
          }
          case 'restore': {
            const name = String(p.name ?? '');
            const restored = this.history.restoreCheckpoint(name, this.engine.world);
            if (!restored) throw new Error(`Checkpoint "${name}" not found`);
            return { restored: true, name, totalEntities: this.engine.world.count };
          }
          case 'undo':
            return { undone: this.history.undo(this.engine.world), totalEntities: this.engine.world.count };
          case 'redo':
            return { redone: this.history.redo(this.engine.world), totalEntities: this.engine.world.count };
          case 'list':
          default:
            return {
              checkpoints: this.history.listCheckpoints(),
              canUndo: this.history.canUndo,
              canRedo: this.history.canRedo,
              undoDepth: this.history.undoDepth,
              redoDepth: this.history.redoDepth,
            };
        }
      }

      case 'step_simulation': {
        const frames = this.frameCount(p.frames, 1);
        const dt = typeof p.dt === 'number' && Number.isFinite(p.dt) ? p.dt : 1 / 60;
        const stepped = this.engine.step(frames, dt);
        return { ...stepped, stats: this.engine.getStats() };
      }

      case 'play_sfx': {
        const volume = typeof p.volume === 'number' ? p.volume : 1;
        if (typeof p.preset === 'string' && p.preset in SFX_PRESETS) {
          return this.audio.playPreset(p.preset as SfxPresetName, volume);
        }
        if (p.patch && typeof p.patch === 'object') {
          return this.audio.playPatch(p.patch as SynthPatch, 'custom', volume);
        }
        throw new Error(`Unknown SFX preset. Available: ${Object.keys(SFX_PRESETS).join(', ')}`);
      }

      case 'batch_commands': {
        const commands = Array.isArray(p.commands)
          ? (p.commands as Array<{ action: string; params?: Record<string, unknown> }>)
          : [];
        if (commands.length === 0) return { results: [] };
        if (commands.length > 50) throw new Error('batch_commands supports at most 50 commands per call');
        const results: Array<{ action: string; ok: boolean; result?: unknown; error?: string }> = [];
        for (const cmd of commands) {
          if (cmd.action === 'batch_commands') {
            results.push({ action: cmd.action, ok: false, error: 'Nested batch_commands are not allowed' });
            continue;
          }
          try {
            const res = await this.handleCommand({ id: `${msg.id}:${results.length}`, action: cmd.action, params: cmd.params });
            results.push({ action: cmd.action, ok: true, result: res });
          } catch (err) {
            results.push({ action: cmd.action, ok: false, error: err instanceof Error ? err.message : String(err) });
          }
        }
        return { results };
      }

      case 'generate_world': {
        const archetype = String(p.archetype ?? 'haunted_highway') as WorldArchetype;
        if (!WORLD_ARCHETYPES.includes(archetype)) {
          throw new Error(`Unknown archetype "${archetype}". Available: ${WORLD_ARCHETYPES.join(', ')}`);
        }
        const generated = generateProceduralWorld({
          archetype,
          seed: typeof p.seed === 'string' || typeof p.seed === 'number' ? p.seed : 'dumal-001',
          density: typeof p.density === 'number' ? p.density : 1.0,
          difficulty: (p.difficulty === 1 || p.difficulty === 2 || p.difficulty === 3 ? p.difficulty : 2) as 1 | 2 | 3,
        });
        const applied = await this.handleCommand({
          id: `${msg.id}:apply`,
          action: 'apply_blueprint',
          params: { blueprint: generated.blueprint, clearExisting: p.clearExisting !== false },
        });
        return {
          archetype: generated.archetype,
          seed: generated.seed,
          spawnPoint: generated.spawnPoint,
          objectives: generated.objectives,
          rulesCount: generated.rules.rules?.length ?? 0,
          applied,
        };
      }

      case 'direct_cinematic': {
        const shots = Array.isArray(p.shots) ? (p.shots as CameraShot[]) : [];
        if (shots.length === 0) throw new Error('direct_cinematic requires a non-empty shots array');
        const director = new CinematicDirector(shots);
        const atTime = typeof p.atTime === 'number' ? p.atTime : 0;
        const pose = director.evaluateAt(atTime, this.engine.world);
        if (!pose) throw new Error('Failed to evaluate cinematic sequence');
        director.applyPose(this.engine.camera, pose);
        this.engine.cameraController.setTarget(pose.target[0], pose.target[1], pose.target[2]);
        this.engine.renderer.render(this.engine.scene, this.engine.camera);
        return {
          totalDuration: director.totalDuration,
          evaluatedAt: atTime,
          pose,
        };
      }

      case 'export_playable_game': {
        const blueprint = exportSceneBlueprint(this.engine.world, {
          name: typeof p.title === 'string' ? p.title : 'DuMalPlayableGame',
          description: typeof p.subtitle === 'string' ? p.subtitle : undefined,
        });
        blueprint.atmosphere = {
          preset: this.engine.atmosphere.getState().id,
          fogColor: this.engine.atmosphere.getState().fogColor,
          fogDensity: this.engine.atmosphere.getState().fogDensity,
          exposure: this.engine.atmosphere.getState().exposure,
        };
        const html = exportPlayableHtmlGame(blueprint, {
          title: typeof p.title === 'string' ? p.title : blueprint.name,
          subtitle: typeof p.subtitle === 'string' ? p.subtitle : blueprint.description,
          spawnPoint: Array.isArray(p.spawnPoint) ? (p.spawnPoint as Vec3Tuple) : undefined,
          playerSpeed: typeof p.playerSpeed === 'number' ? p.playerSpeed : undefined,
        });
        return {
          title: blueprint.name,
          entityCount: blueprint.entities.length,
          bytes: html.length,
          html,
        };
      }

      default:
        throw new Error(`Unknown MCP studio action "${msg.action}"`);
    }
  }

  private studioModeState(): { mode: '2d' | '3d'; game: Record<string, unknown> | null; actions: string[] } {
    const game = this.studio?.getGame2D() ?? null;
    return { mode: this.studio?.getMode() ?? '3d', game: game ? game.getGameState() : null, actions: game ? game.input.boundActions() : [] };
  }

  private requireGame2D(): Game2D {
    const game = this.studio?.getGame2D() ?? null;
    if (!game) throw new Error('No 2D game is running; call set_studio_mode with mode "2d" first');
    return game;
  }

  private frameCount(value: unknown, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(MAX_AGENT_FRAMES, Math.max(0, Math.round(value)));
  }

  private setConnected(connected: boolean, message: string): void {
    this.connected = connected;
    for (const listener of this.statusListeners) {
      listener(connected, message);
    }
  }

  dispose(): void {
    this.disconnect();
    this.audio.dispose();
    this.history.clear();
  }
}

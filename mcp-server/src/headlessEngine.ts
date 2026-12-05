import type { DuMalSceneStore, SceneObjectState, SceneSnapshot, Vec3 } from './state.js';

export type Vec3Tuple = [number, number, number];

export type HeadlessWorldArchetype =
  | 'haunted_highway'
  | 'cyberpunk_alley'
  | 'horror_dungeon'
  | 'sci_fi_arena'
  | 'forest_outpost';

export const HEADLESS_WORLD_ARCHETYPES: readonly HeadlessWorldArchetype[] = [
  'haunted_highway',
  'cyberpunk_alley',
  'horror_dungeon',
  'sci_fi_arena',
  'forest_outpost',
] as const;

export interface HeadlessBlueprintNode {
  name: string;
  kind: string;
  position?: Vec3Tuple;
  rotation?: Vec3Tuple;
  scale?: Vec3Tuple;
  material?: {
    color?: string;
    emissive?: string;
    emissiveIntensity?: number;
    roughness?: number;
    metalness?: number;
    doubleSided?: boolean;
  };
  light?: {
    color?: string;
    intensity?: number;
    distance?: number;
    angle?: number;
  };
  behavior?: Record<string, unknown>;
  tags?: string[];
  visible?: boolean;
  children?: HeadlessBlueprintNode[];
}

export interface HeadlessSceneBlueprint {
  version: number;
  name?: string;
  description?: string;
  atmosphere?: {
    preset?: string;
    sunElevation?: number;
    sunAzimuth?: number;
    fogDensity?: number;
    fogColor?: string;
    cloudiness?: number;
    starIntensity?: number;
    exposure?: number;
  };
  camera?: {
    position?: Vec3Tuple;
    target?: Vec3Tuple;
    fov?: number;
    mode?: 'orbit' | 'free';
  };
  entities: HeadlessBlueprintNode[];
}

export interface HeadlessCameraShot {
  id: string;
  kind: 'static_cut' | 'dolly' | 'orbit_shot' | 'handheld' | 'dolly_zoom';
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

/** Simple deterministic mulberry32 PRNG matching the web SDK's seeded reproducibility. */
function makeRng(seedStr: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function getBox(o: SceneObjectState): { min: Vec3; max: Vec3 } {
  const hx = Math.abs(o.scale.x) * 0.5;
  const hy = Math.abs(o.scale.y) * 0.5;
  const hz = Math.abs(o.scale.z) * 0.5;
  return {
    min: { x: o.position.x - hx, y: o.position.y - hy, z: o.position.z - hz },
    max: { x: o.position.x + hx, y: o.position.y + hy, z: o.position.z + hz },
  };
}

function intersectRayAABB(
  origin: Vec3Tuple,
  dir: Vec3Tuple,
  min: Vec3,
  max: Vec3,
  maxDist: number
): number | null {
  let tmin = 0;
  let tmax = maxDist;
  const mins = [min.x, min.y, min.z];
  const maxs = [max.x, max.y, max.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dir[i]) < 1e-8) {
      if (origin[i] < mins[i] || origin[i] > maxs[i]) return null;
    } else {
      const invD = 1 / dir[i];
      let t1 = (mins[i] - origin[i]) * invD;
      let t2 = (maxs[i] - origin[i]) * invD;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
  }
  return tmin >= 0 && tmin <= maxDist ? tmin : null;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Pure-Node, zero-browser headless DuMalEngine runtime.
 * Powers MCP tools when Studio is not connected, the HTTP REST API, and the `dumal` CLI,
 * ensuring any AI agent or headless sandbox can build, audit, simulate, and export 3D games.
 */
export class HeadlessDuMalEngine {
  private readonly store: DuMalSceneStore;
  private readonly entityMeta = new Map<string, { tags: string[]; behavior?: Record<string, unknown>; basePos: Vec3Tuple }>();
  private readonly undoStack: Array<{ snapshot: SceneSnapshot; meta: Array<[string, { tags: string[]; behavior?: Record<string, unknown>; basePos: Vec3Tuple }]> }> = [];
  private readonly redoStack: Array<{ snapshot: SceneSnapshot; meta: Array<[string, { tags: string[]; behavior?: Record<string, unknown>; basePos: Vec3Tuple }]> }> = [];
  private readonly checkpoints = new Map<
    string,
    {
      timestamp: number;
      snapshot: SceneSnapshot;
      meta: Array<[string, { tags: string[]; behavior?: Record<string, unknown>; basePos: Vec3Tuple }]>;
    }
  >();
  private elapsedTime = 0;

  constructor(store: DuMalSceneStore) {
    this.store = store;
  }

  private captureHistoryEntry() {
    return {
      snapshot: this.store.getSnapshot(),
      meta: Array.from(this.entityMeta.entries()).map(([k, v]) => [k, structuredClone(v)] as [string, typeof v]),
    };
  }

  private restoreHistoryEntry(entry: ReturnType<HeadlessDuMalEngine['captureHistoryEntry']>): void {
    this.store.replaceSnapshot(entry.snapshot);
    this.entityMeta.clear();
    for (const [k, v] of entry.meta) {
      this.entityMeta.set(k, structuredClone(v));
    }
  }

  pushUndo(): void {
    this.undoStack.push(this.captureHistoryEntry());
    if (this.undoStack.length > 30) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  applyBlueprint(
    blueprint: HeadlessSceneBlueprint,
    options: { clearExisting?: boolean; offset?: Vec3Tuple } = {}
  ): { spawned: Array<{ id: string; name: string; kind: string }>; cleared: number; totalEntities: number; canUndo: boolean } {
    this.pushUndo();
    let cleared = 0;
    if (options.clearExisting) {
      const snap = this.store.getSnapshot();
      cleared = snap.objects.length + snap.lights.length;
      snap.objects = [];
      snap.lights = [];
      this.store.replaceSnapshot(snap);
      this.entityMeta.clear();
    }

    const offset = options.offset ?? [0, 0, 0];
    const spawned: Array<{ id: string; name: string; kind: string }> = [];

    for (const node of blueprint.entities) {
      const pos: Vec3Tuple = [
        (node.position?.[0] ?? 0) + offset[0],
        (node.position?.[1] ?? 0) + offset[1],
        (node.position?.[2] ?? 0) + offset[2],
      ];
      const validKind = (['box', 'sphere', 'cylinder', 'cone', 'plane', 'point_light', 'spot_light'] as const).includes(
        node.kind as 'box'
      )
        ? (node.kind as 'box' | 'sphere' | 'cylinder' | 'cone' | 'plane' | 'point_light' | 'spot_light')
        : 'box';

      const created = this.store.spawnEntity({
        name: node.name,
        kind: validKind,
        position: pos,
        rotation: node.rotation,
        scale: node.scale,
        color: node.light?.color ?? node.material?.color,
        emissive: node.material?.emissive,
        emissiveIntensity: node.material?.emissiveIntensity,
        roughness: node.material?.roughness,
        metalness: node.material?.metalness,
        intensity: node.light?.intensity,
        distance: node.light?.distance,
      });

      if (node.visible === false) {
        this.store.updateEntity({ entityId: created.id, visible: false });
      }

      const tags = Array.from(new Set(['blueprint', node.kind, ...(node.tags ?? [])]));
      this.entityMeta.set(node.name, { tags, behavior: node.behavior ? structuredClone(node.behavior) : undefined, basePos: [...pos] });
      spawned.push({ id: created.id, name: created.name, kind: node.kind });
    }

    if (blueprint.atmosphere) this.store.setAtmosphere(blueprint.atmosphere);
    if (blueprint.camera) this.store.setCamera(blueprint.camera);

    const finalSnap = this.store.getSnapshot();
    return {
      spawned,
      cleared,
      totalEntities: finalSnap.objects.length + finalSnap.lights.length,
      canUndo: this.undoStack.length > 0,
    };
  }

  exportBlueprint(meta: { name?: string; description?: string } = {}): HeadlessSceneBlueprint {
    const snap = this.store.getSnapshot();
    const entities: HeadlessBlueprintNode[] = [];

    for (const o of snap.objects) {
      const m = this.entityMeta.get(o.name);
      entities.push({
        name: o.name,
        kind: o.kind,
        position: [round3(o.position.x), round3(o.position.y), round3(o.position.z)],
        rotation: [round3(o.rotation.x), round3(o.rotation.y), round3(o.rotation.z)],
        scale: [round3(o.scale.x), round3(o.scale.y), round3(o.scale.z)],
        material: {
          color: o.color,
          emissive: o.emissive,
          emissiveIntensity: o.emissiveIntensity,
          roughness: o.roughness,
          metalness: o.metalness,
        },
        behavior: m?.behavior,
        tags: m?.tags ?? [o.kind],
        visible: o.visible,
      });
    }

    for (const l of snap.lights) {
      const m = this.entityMeta.get(l.name);
      entities.push({
        name: l.name,
        kind: l.kind === 'spot' ? 'spot_light' : 'point_light',
        position: [round3(l.position.x), round3(l.position.y), round3(l.position.z)],
        light: { color: l.color, intensity: l.intensity, distance: l.distance, angle: l.angle },
        behavior: m?.behavior,
        tags: m?.tags ?? ['light-source'],
      });
    }

    return {
      version: 1,
      name: meta.name ?? 'DuMalHeadlessScene',
      description: meta.description,
      atmosphere: {
        preset: snap.atmosphere.presetId,
        fogColor: snap.atmosphere.fogColor,
        fogDensity: snap.atmosphere.fogDensity,
        exposure: snap.atmosphere.exposure,
      },
      camera: {
        position: [snap.camera.position.x, snap.camera.position.y, snap.camera.position.z],
        target: [snap.camera.target.x, snap.camera.target.y, snap.camera.target.z],
        fov: snap.camera.fov,
      },
      entities,
    };
  }

  generateWorld(options: {
    archetype: HeadlessWorldArchetype;
    seed?: string;
    density?: number;
    difficulty?: 1 | 2 | 3;
    clearExisting?: boolean;
  }): {
    archetype: HeadlessWorldArchetype;
    seed: string;
    spawnPoint: Vec3Tuple;
    objectives: Array<{ name: string; position: Vec3Tuple; kind: 'collectible' | 'exit' | 'hazard' }>;
    blueprint: HeadlessSceneBlueprint;
    applied: ReturnType<HeadlessDuMalEngine['applyBlueprint']>;
  } {
    const seed = options.seed ?? 'dumal-001';
    const density = Math.max(0.5, Math.min(2.0, options.density ?? 1.0));
    const difficulty = options.difficulty ?? 2;
    const rng = makeRng(`${options.archetype}:${seed}`);

    const entities: HeadlessBlueprintNode[] = [];
    const objectives: Array<{ name: string; position: Vec3Tuple; kind: 'collectible' | 'exit' | 'hazard' }> = [];

    const presets: Record<HeadlessWorldArchetype, { atmo: string; fog: string; ground: string; accent: string; spawn: Vec3Tuple }> = {
      haunted_highway: { atmo: 'cauldron_lake_night', fog: '#091524', ground: '#1b1f26', accent: '#f97316', spawn: [0, 1, 28] },
      cyberpunk_alley: { atmo: 'cauldron_lake_night', fog: '#111024', ground: '#111827', accent: '#06b6d4', spawn: [0, 1, 24] },
      horror_dungeon: { atmo: 'cauldron_lake_night', fog: '#0c0a09', ground: '#27272a', accent: '#facc15', spawn: [0, 1, 11] },
      sci_fi_arena: { atmo: 'american_nightmare_desert', fog: '#1e1b4b', ground: '#1e293b', accent: '#22c55e', spawn: [0, 1, 14] },
      forest_outpost: { atmo: 'bright_falls_dusk', fog: '#1b2b3d', ground: '#1b261d', accent: '#fde68a', spawn: [0, 1, 10] },
    };
    const theme = presets[options.archetype];

    entities.push({
      name: `${options.archetype}_ground`,
      kind: 'box',
      position: [0, -0.1, 0],
      scale: [40, 0.2, 60],
      material: { color: theme.ground, roughness: 0.65 },
      tags: ['terrain'],
    });

    const propCount = Math.round(8 * density);
    for (let i = 0; i < propCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const x = round2(side * (6 + rng() * 8));
      const z = round2(-20 + (i * 40) / Math.max(1, propCount - 1));
      const h = round2(3 + rng() * 6);
      entities.push({
        name: `Prop_${i + 1}`,
        kind: options.archetype === 'sci_fi_arena' ? 'cylinder' : 'box',
        position: [x, round2(h * 0.5), z],
        scale: [2.2, h, 2.2],
        material: { color: '#334155', roughness: 0.7 },
        tags: ['prop'],
      });
    }

    entities.push({
      name: 'KeyLight_1',
      kind: 'point_light',
      position: [0, 6, -6],
      light: { color: theme.accent, intensity: 35, distance: 32 },
      behavior: { type: 'flicker', speed: 12, amount: 8 },
      tags: ['light-source'],
    });

    const collectibleCount = 3 + difficulty;
    for (let i = 0; i < collectibleCount; i++) {
      const pos: Vec3Tuple = [round2((rng() - 0.5) * 8), 1.0, round2(-18 + i * 7)];
      const name = `Objective_${i + 1}`;
      entities.push({
        name,
        kind: 'sphere',
        position: pos,
        scale: [0.8, 0.8, 0.8],
        material: { color: theme.accent, emissive: theme.accent, emissiveIntensity: 1.4 },
        behavior: { type: 'float', amplitude: 0.25, frequency: 2.5, spinSpeed: 1.5 },
        tags: ['collectible', 'floating'],
      });
      objectives.push({ name, position: pos, kind: 'collectible' });
    }

    for (let i = 0; i < difficulty; i++) {
      const z = -10 + i * 10;
      const pos: Vec3Tuple = [-3.5, 1.0, z];
      const name = `Hazard_${i + 1}`;
      entities.push({
        name,
        kind: 'cylinder',
        position: pos,
        scale: [0.9, 1.8, 0.9],
        material: { color: '#0f172a', emissive: '#ef4444', emissiveIntensity: 1.1 },
        behavior: { type: 'patrol', waypoints: [[-4, 1, z], [4, 1, z]], speed: 2.5 + difficulty * 0.6 },
        tags: ['enemy', 'hazard'],
      });
      objectives.push({ name, position: pos, kind: 'hazard' });
    }

    const blueprint: HeadlessSceneBlueprint = {
      version: 1,
      name: `${options.archetype}_${seed}`,
      description: `Procedurally generated ${options.archetype} world (seed=${seed}, difficulty=${difficulty}).`,
      atmosphere: { preset: theme.atmo, fogColor: theme.fog, fogDensity: 0.02, exposure: 1.18 },
      camera: { position: [0, 8, theme.spawn[2] + 8], target: [0, 2, 0], fov: 62 },
      entities,
    };

    const applied = this.applyBlueprint(blueprint, { clearExisting: options.clearExisting !== false });
    return { archetype: options.archetype, seed, spawnPoint: theme.spawn, objectives, blueprint, applied };
  }

  spatialQuery(params: Record<string, unknown>): Record<string, unknown> {
    const snap = this.store.getSnapshot();
    const query = String(params.query ?? 'audit_scene');
    const ignoreTags = new Set(Array.isArray(params.ignoreTags) ? (params.ignoreTags as string[]) : []);

    const activeObjects = snap.objects.filter((o) => {
      if (!o.visible) return false;
      const tags = this.entityMeta.get(o.name)?.tags ?? [];
      return !tags.some((t) => ignoreTags.has(t));
    });

    if (query === 'raycast') {
      const origin = params.origin as Vec3Tuple;
      const rawDir = params.direction as Vec3Tuple;
      const len = Math.hypot(rawDir[0], rawDir[1], rawDir[2]) || 1;
      const dir: Vec3Tuple = [rawDir[0] / len, rawDir[1] / len, rawDir[2] / len];
      const maxDist = typeof params.maxDistance === 'number' ? params.maxDistance : 500;
      let best: { obj: SceneObjectState; dist: number } | null = null;
      for (const obj of activeObjects) {
        const box = getBox(obj);
        const t = intersectRayAABB(origin, dir, box.min, box.max, maxDist);
        if (t !== null && (!best || t < best.dist)) {
          best = { obj, dist: t };
        }
      }
      return {
        hit: best
          ? {
              entityId: best.obj.id,
              name: best.obj.name,
              distance: round3(best.dist),
              point: [
                round3(origin[0] + dir[0] * best.dist),
                round3(origin[1] + dir[1] * best.dist),
                round3(origin[2] + dir[2] * best.dist),
              ],
              normal: null,
            }
          : null,
      };
    }

    if (query === 'nearby') {
      const center = params.center as Vec3Tuple;
      const radius = Number(params.radius ?? 10);
      const tag = typeof params.tag === 'string' ? params.tag : undefined;
      const entities = activeObjects
        .filter((o) => !tag || (this.entityMeta.get(o.name)?.tags ?? []).includes(tag))
        .map((o) => ({
          entityId: o.id,
          name: o.name,
          distance: round3(Math.hypot(o.position.x - center[0], o.position.y - center[1], o.position.z - center[2])),
          position: [o.position.x, o.position.y, o.position.z] as Vec3Tuple,
          tags: this.entityMeta.get(o.name)?.tags ?? [],
        }))
        .filter((e) => e.distance <= radius)
        .sort((a, b) => a.distance - b.distance);
      return { entities };
    }

    if (query === 'line_of_sight') {
      const from = params.from as Vec3Tuple;
      const to = params.to as Vec3Tuple;
      const dx = to[0] - from[0];
      const dy = to[1] - from[1];
      const dz = to[2] - from[2];
      const dist = Math.hypot(dx, dy, dz);
      const ray = this.spatialQuery({
        query: 'raycast',
        origin: from,
        direction: [dx, dy, dz],
        maxDistance: Math.max(0, dist - 1e-3),
        ignoreTags: Array.from(ignoreTags),
      }) as { hit: unknown };
      return { clear: ray.hit === null, distance: round3(dist), blocker: ray.hit };
    }

    if (query === 'snap_to_ground') {
      const groundY = typeof params.groundY === 'number' ? params.groundY : 0;
      const target = snap.objects.find(
        (o) => (params.entityId && o.id === String(params.entityId)) || (params.name && o.name === String(params.name))
      );
      if (!target) throw new Error('Entity not found for snap_to_ground');
      const halfY = Math.abs(target.scale.y) * 0.5;
      const newY = round3(groundY + halfY);
      const deltaY = round3(newY - target.position.y);
      this.store.updateEntity({ entityId: target.id, position: [target.position.x, newY, target.position.z] });
      return { entityId: target.id, newY, deltaY };
    }

    // Default: audit_scene
    const groundY = typeof params.groundY === 'number' ? params.groundY : 0;
    const floatingThreshold = typeof params.floatingThreshold === 'number' ? params.floatingThreshold : 0.25;
    const overlapTolerance = typeof params.overlapTolerance === 'number' ? params.overlapTolerance : 0.08;
    const envTags = new Set(['terrain', 'water', 'sky', 'trigger']);
    const exemptFloat = new Set(['light-source', 'floating', 'flying', 'decor', 'neon']);

    const solid = activeObjects.filter((o) => !(this.entityMeta.get(o.name)?.tags ?? []).some((t) => envTags.has(t)));
    const floatingEntities: Array<{ entityId: string; name: string; bottomY: number; gapAboveGround: number }> = [];
    const overlappingPairs: Array<{ entityA: { id: string; name: string }; entityB: { id: string; name: string }; penetrationDepth: number }> = [];
    const nameCounts = new Map<string, number>();

    for (const o of snap.objects) {
      nameCounts.set(o.name, (nameCounts.get(o.name) ?? 0) + 1);
    }

    for (const o of solid) {
      const tags = this.entityMeta.get(o.name)?.tags ?? [];
      if (tags.some((t) => exemptFloat.has(t))) continue;
      const box = getBox(o);
      const gap = box.min.y - groundY;
      if (gap > floatingThreshold) {
        floatingEntities.push({ entityId: o.id, name: o.name, bottomY: round3(box.min.y), gapAboveGround: round3(gap) });
      }
    }

    for (let i = 0; i < solid.length; i++) {
      const boxA = getBox(solid[i]);
      for (let j = i + 1; j < solid.length; j++) {
        const boxB = getBox(solid[j]);
        const penX = Math.min(boxA.max.x, boxB.max.x) - Math.max(boxA.min.x, boxB.min.x);
        const penY = Math.min(boxA.max.y, boxB.max.y) - Math.max(boxA.min.y, boxB.min.y);
        const penZ = Math.min(boxA.max.z, boxB.max.z) - Math.max(boxA.min.z, boxB.min.z);
        if (penX > 0 && penY > 0 && penZ > 0) {
          const minPen = Math.min(penX, penY, penZ);
          if (minPen > overlapTolerance) {
            overlappingPairs.push({
              entityA: { id: solid[i].id, name: solid[i].name },
              entityB: { id: solid[j].id, name: solid[j].name },
              penetrationDepth: round3(minPen),
            });
          }
        }
      }
    }

    const duplicateNames = Array.from(nameCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([name]) => name);

    const penalty =
      floatingEntities.length * 8 +
      overlappingPairs.length * 10 +
      duplicateNames.length * 5 +
      (snap.lights.length === 0 && solid.length > 0 ? 5 : 0);

    return {
      totalEntities: snap.objects.length + snap.lights.length,
      meshEntities: solid.length,
      lightEntities: snap.lights.length,
      floatingEntities,
      overlappingPairs,
      duplicateNames,
      score: Math.max(0, Math.min(100, 100 - penalty)),
    };
  }

  checkpoint(op: string, name?: string): Record<string, unknown> {
    switch (op) {
      case 'save': {
        const cpName = name || `checkpoint-${Date.now()}`;
        const entry = this.captureHistoryEntry();
        const timestamp = Date.now();
        this.checkpoints.set(cpName, { ...entry, timestamp });
        return {
          saved: {
            name: cpName,
            timestamp,
            entityCount: entry.snapshot.objects.length + entry.snapshot.lights.length,
          },
        };
      }
      case 'restore': {
        const entry = name ? this.checkpoints.get(name) : undefined;
        if (!entry) throw new Error(`Checkpoint "${name ?? ''}" not found`);
        this.pushUndo();
        this.restoreHistoryEntry(entry);
        const snap = this.store.getSnapshot();
        return { restored: true, name, totalEntities: snap.objects.length + snap.lights.length };
      }
      case 'undo': {
        const prev = this.undoStack.pop();
        if (!prev) return { undone: false };
        this.redoStack.push(this.captureHistoryEntry());
        this.restoreHistoryEntry(prev);
        const snap = this.store.getSnapshot();
        return { undone: true, totalEntities: snap.objects.length + snap.lights.length };
      }
      case 'redo': {
        const next = this.redoStack.pop();
        if (!next) return { redone: false };
        this.undoStack.push(this.captureHistoryEntry());
        this.restoreHistoryEntry(next);
        const snap = this.store.getSnapshot();
        return { redone: true, totalEntities: snap.objects.length + snap.lights.length };
      }
      default:
        return {
          checkpoints: Array.from(this.checkpoints.entries()).map(([cpName, e]) => ({
            name: cpName,
            timestamp: e.timestamp,
            entityCount: e.snapshot.objects.length + e.snapshot.lights.length,
          })),
          canUndo: this.undoStack.length > 0,
          canRedo: this.redoStack.length > 0,
        };
    }
  }

  stepSimulation(frames = 30, dt = 1 / 60): { elapsedTime: number; framesStepped: number } {
    const count = Math.max(0, Math.min(600, Math.round(frames)));
    const safeDt = Math.min(Math.max(dt, 0.0001), 0.1);
    const snap = this.store.getSnapshot();

    for (let f = 0; f < count; f++) {
      this.elapsedTime += safeDt;
      for (const obj of snap.objects) {
        const meta = this.entityMeta.get(obj.name);
        const b = meta?.behavior;
        if (!b) continue;
        if (b.type === 'spin') {
          const axis = (b.axis as 'x' | 'y' | 'z') ?? 'y';
          obj.rotation[axis] += safeDt * Number(b.speed ?? 1.2);
        } else if (b.type === 'float') {
          obj.position.y = meta.basePos[1] + Math.sin(this.elapsedTime * Number(b.frequency ?? 2)) * Number(b.amplitude ?? 0.3);
          obj.rotation.y += safeDt * Number(b.spinSpeed ?? 0.7);
        } else if (b.type === 'orbit') {
          const center = (b.center as Vec3Tuple) ?? [0, meta.basePos[1], 0];
          const angle = this.elapsedTime * Number(b.speed ?? 0.8);
          const radius = Number(b.radius ?? 5);
          obj.position.x = center[0] + Math.cos(angle) * radius;
          obj.position.y = Number(b.height ?? center[1]);
          obj.position.z = center[2] + Math.sin(angle) * radius;
        }
      }
    }

    this.store.replaceSnapshot(snap);
    return { elapsedTime: round3(this.elapsedTime), framesStepped: count };
  }

  directCinematic(shots: HeadlessCameraShot[], atTime = 0): Record<string, unknown> {
    if (shots.length === 0) throw new Error('directCinematic requires at least one shot');
    const totalDuration = shots.reduce((s, sh) => s + Math.max(0.01, sh.duration), 0);
    const tClamped = Math.max(0, Math.min(atTime, totalDuration));
    let acc = 0;
    let idx = shots.length - 1;
    let local = 0;
    for (let i = 0; i < shots.length; i++) {
      const dur = Math.max(0.01, shots[i].duration);
      if (tClamped <= acc + dur || i === shots.length - 1) {
        idx = i;
        local = Math.min(dur, Math.max(0, tClamped - acc));
        break;
      }
      acc += dur;
    }

    const shot = shots[idx];
    const eased = easeInOutCubic(local / Math.max(0.01, shot.duration));
    const snap = this.store.getSnapshot();
    let target: Vec3Tuple = shot.target ?? [0, 1.5, 0];
    if (shot.targetEntityName) {
      const found = snap.objects.find((o) => o.name === shot.targetEntityName);
      if (found) target = [found.position.x, found.position.y, found.position.z];
    }

    const to = shot.to ?? shot.from;
    let pos: Vec3Tuple = [lerp(shot.from[0], to[0], eased), lerp(shot.from[1], to[1], eased), lerp(shot.from[2], to[2], eased)];
    let fov = lerp(shot.fovStart ?? 60, shot.fovEnd ?? shot.fovStart ?? 60, eased);

    if (shot.kind === 'dolly_zoom') {
      const d0 = Math.max(0.5, Math.hypot(shot.from[0] - target[0], shot.from[1] - target[1], shot.from[2] - target[2]));
      const dNow = Math.max(0.5, Math.hypot(pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]));
      const halfH = d0 * Math.tan((((shot.fovStart ?? 60) * 0.5) * Math.PI) / 180);
      fov = Math.max(20, Math.min(115, (2 * Math.atan(halfH / dNow) * 180) / Math.PI));
    } else if (shot.kind === 'orbit_shot') {
      const radius = shot.orbitRadius ?? Math.max(2, Math.hypot(shot.from[0] - target[0], shot.from[2] - target[2]));
      const startA = Math.atan2(shot.from[2] - target[2], shot.from[0] - target[0]);
      const angle = startA + local * (shot.orbitSpeed ?? Math.PI * 0.5);
      pos = [target[0] + Math.cos(angle) * radius, shot.orbitHeight ?? shot.from[1], target[2] + Math.sin(angle) * radius];
    }

    pos = [round3(pos[0]), round3(pos[1]), round3(pos[2])];
    fov = round3(fov);
    this.store.setCamera({ position: pos, target, fov });

    return {
      totalDuration: round3(totalDuration),
      evaluatedAt: atTime,
      pose: { shotId: shot.id, shotIndex: idx, position: pos, target, fov },
    };
  }

  exportPlayableHtml(options: { title?: string; subtitle?: string; spawnPoint?: Vec3Tuple; playerSpeed?: number } = {}): {
    title: string;
    entityCount: number;
    bytes: number;
    html: string;
  } {
    const bp = this.exportBlueprint({ name: options.title, description: options.subtitle });
    const title = escapeHtml(options.title ?? bp.name ?? 'DuMalEngine Playable Build');
    const subtitle = escapeHtml(options.subtitle ?? bp.description ?? 'Generated headlessly with DuMalEngine');
    const payload = JSON.stringify({
      blueprint: bp,
      spawnPoint: options.spawnPoint ?? [0, 1.2, 12],
      playerSpeed: options.playerSpeed ?? 7.5,
    }).replace(/</g, '\\u003c');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} — DuMalEngine</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 100%; height: 100%; overflow: hidden; background: #050810; color: #e2e8f0; font-family: system-ui, sans-serif; }
    #hud { position: fixed; top: 16px; left: 16px; background: rgba(10,15,28,0.8); border: 1px solid rgba(56,189,248,0.3); border-radius: 10px; padding: 10px 14px; pointer-events: none; }
    h1 { font-size: 15px; color: #38bdf8; }
    p { font-size: 12px; color: #94a3b8; margin-top: 2px; }
  </style>
  <script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js"}}</script>
</head>
<body>
  <div id="hud"><h1>${title}</h1><p>${subtitle} — WASD Move | Drag Look</p></div>
  <script type="module">
    import * as THREE from 'three';
    const { blueprint, spawnPoint, playerSpeed } = ${payload};
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(window.innerWidth, window.innerHeight);
    document.body.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const fogColor = blueprint.atmosphere?.fogColor ?? '#0d1524';
    scene.background = new THREE.Color(fogColor);
    scene.fog = new THREE.FogExp2(fogColor, blueprint.atmosphere?.fogDensity ?? 0.02);
    const camera = new THREE.PerspectiveCamera(blueprint.camera?.fov ?? 65, window.innerWidth / window.innerHeight, 0.1, 400);
    scene.add(new THREE.HemisphereLight('#94a3b8', '#0f172a', 0.7));
    for (const n of blueprint.entities) {
      const p = n.position ?? [0,0,0], s = n.scale ?? [1,1,1];
      if (n.kind === 'point_light' || n.kind === 'spot_light') {
        const l = new THREE.PointLight(n.light?.color ?? '#ffaa55', n.light?.intensity ?? 25, n.light?.distance ?? 30);
        l.position.set(p[0], p[1], p[2]);
        scene.add(l);
      } else {
        const g = n.kind === 'sphere' ? new THREE.SphereGeometry(0.5, 20, 16) : n.kind === 'cylinder' ? new THREE.CylinderGeometry(0.5, 0.5, 1, 18) : new THREE.BoxGeometry(1, 1, 1);
        const m = new THREE.MeshStandardMaterial({ color: n.material?.color ?? '#94a3b8', emissive: n.material?.emissive ?? '#000000', emissiveIntensity: n.material?.emissiveIntensity ?? 0 });
        const mesh = new THREE.Mesh(g, m);
        mesh.position.set(p[0], p[1], p[2]);
        mesh.scale.set(s[0], s[1], s[2]);
        scene.add(mesh);
      }
    }
    const keys = new Set();
    const pl = { x: spawnPoint[0], y: Math.max(1.5, spawnPoint[1] + 0.5), z: spawnPoint[2], yaw: 0, pitch: -0.05 };
    let drag = false, lx = 0, ly = 0;
    window.addEventListener('keydown', (e) => keys.add(e.code));
    window.addEventListener('keyup', (e) => keys.delete(e.code));
    window.addEventListener('pointerdown', (e) => { drag = true; lx = e.clientX; ly = e.clientY; });
    window.addEventListener('pointerup', () => { drag = false; });
    window.addEventListener('pointermove', (e) => { if (!drag) return; pl.yaw -= (e.clientX - lx) * 0.005; pl.pitch = Math.max(-1.1, Math.min(1.1, pl.pitch - (e.clientY - ly) * 0.004)); lx = e.clientX; ly = e.clientY; });
    let last = performance.now();
    (function loop(ts) {
      requestAnimationFrame(loop);
      const dt = Math.min(0.05, (ts - last) / 1000); last = ts;
      const fwd = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      const str = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      pl.x += (-Math.sin(pl.yaw) * fwd + Math.cos(pl.yaw) * str) * playerSpeed * dt;
      pl.z += (-Math.cos(pl.yaw) * fwd - Math.sin(pl.yaw) * str) * playerSpeed * dt;
      camera.position.set(pl.x, pl.y, pl.z);
      camera.rotation.order = 'YXZ'; camera.rotation.y = pl.yaw; camera.rotation.x = pl.pitch;
      renderer.render(scene, camera);
    })(last);
  </script>
</body>
</html>`;

    return { title: bp.name ?? 'DuMalEngine Playable Build', entityCount: bp.entities.length, bytes: html.length, html };
  }
}

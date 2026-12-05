import * as THREE from 'three';
import type { EntityRecord, EntityWorld, LightComponent } from './EntityWorld';

export const BLUEPRINT_FORMAT_VERSION = 1;

export type Vec3Tuple = [number, number, number];

export type BlueprintEntityKind =
  | 'box'
  | 'sphere'
  | 'cylinder'
  | 'cone'
  | 'plane'
  | 'torus'
  | 'capsule'
  | 'ring'
  | 'point_light'
  | 'spot_light'
  | 'group';

export type BlueprintBehavior =
  | { type: 'spin'; axis?: 'x' | 'y' | 'z'; speed?: number }
  | { type: 'float'; amplitude?: number; frequency?: number; spinSpeed?: number }
  | { type: 'orbit'; center?: Vec3Tuple; radius?: number; speed?: number; height?: number }
  | { type: 'patrol'; waypoints: Vec3Tuple[]; speed?: number; loop?: boolean; faceDirection?: boolean }
  | { type: 'pendulum'; axis?: 'x' | 'z'; angle?: number; speed?: number }
  | { type: 'flicker'; speed?: number; amount?: number; phase?: number }
  | { type: 'pulse'; min?: number; max?: number; speed?: number };

export interface BlueprintMaterial {
  color?: string;
  emissive?: string;
  emissiveIntensity?: number;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  transparent?: boolean;
  wireframe?: boolean;
  doubleSided?: boolean;
}

export interface BlueprintLight {
  color?: string;
  intensity?: number;
  distance?: number;
  angle?: number;
  penumbra?: number;
  castShadow?: boolean;
  showBulb?: boolean;
}

export interface BlueprintNode {
  name: string;
  kind: BlueprintEntityKind;
  position?: Vec3Tuple;
  rotation?: Vec3Tuple;
  scale?: Vec3Tuple;
  material?: BlueprintMaterial;
  light?: BlueprintLight;
  behavior?: BlueprintBehavior;
  tags?: string[];
  visible?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  metadata?: Record<string, unknown>;
  children?: BlueprintNode[];
}

export interface BlueprintAtmosphere {
  preset?: string;
  sunElevation?: number;
  sunAzimuth?: number;
  fogDensity?: number;
  fogColor?: string;
  cloudiness?: number;
  starIntensity?: number;
  exposure?: number;
}

export interface BlueprintCamera {
  position?: Vec3Tuple;
  target?: Vec3Tuple;
  fov?: number;
  mode?: 'orbit' | 'free';
}

export interface SceneBlueprint {
  version: number;
  name?: string;
  description?: string;
  atmosphere?: BlueprintAtmosphere;
  camera?: BlueprintCamera;
  entities: BlueprintNode[];
}

export interface ApplyBlueprintOptions {
  /** Clear all existing entities in the world before applying. */
  clearExisting?: boolean;
  /** Clear only entities matching any of these tags before applying. */
  clearTags?: string[];
  /** Extra tags added to every top-level spawned entity. */
  extraTags?: string[];
  /** Optional offset applied to all top-level entity positions (great for placing prefabs). */
  offset?: Vec3Tuple;
}

export interface ApplyBlueprintResult {
  spawned: Array<{ entityId: number; name: string; kind: BlueprintEntityKind }>;
  cleared: number;
}

const BLUEPRINT_META_KEY = '__blueprint';

function createPrimitiveGeometry(kind: BlueprintEntityKind): THREE.BufferGeometry {
  switch (kind) {
    case 'sphere':
      return new THREE.SphereGeometry(0.5, 24, 18);
    case 'cylinder':
      return new THREE.CylinderGeometry(0.5, 0.5, 1, 20);
    case 'cone':
      return new THREE.ConeGeometry(0.5, 1, 20);
    case 'plane':
      return new THREE.PlaneGeometry(1, 1);
    case 'torus':
      return new THREE.TorusGeometry(0.45, 0.16, 14, 28);
    case 'capsule':
      return new THREE.CapsuleGeometry(0.35, 0.7, 8, 16);
    case 'ring':
      return new THREE.RingGeometry(0.3, 0.5, 24);
    case 'box':
    default:
      return new THREE.BoxGeometry(1, 1, 1);
  }
}

function createMaterial(spec?: BlueprintMaterial): THREE.MeshStandardMaterial {
  const opacity = spec?.opacity ?? 1;
  return new THREE.MeshStandardMaterial({
    color: spec?.color ?? '#94a3b8',
    emissive: spec?.emissive ?? '#000000',
    emissiveIntensity: spec?.emissiveIntensity ?? 0,
    roughness: spec?.roughness ?? 0.55,
    metalness: spec?.metalness ?? 0.15,
    opacity,
    transparent: spec?.transparent ?? opacity < 1,
    wireframe: spec?.wireframe ?? false,
    side: spec?.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });
}

function buildObjectFromNode(node: BlueprintNode): { object: THREE.Object3D; lightComp?: LightComponent } {
  const pos = node.position ?? [0, 0, 0];
  const rot = node.rotation ?? [0, 0, 0];
  const scl = node.scale ?? [1, 1, 1];

  if (node.kind === 'point_light' || node.kind === 'spot_light') {
    const color = node.light?.color ?? node.material?.color ?? '#ffd580';
    const intensity = node.light?.intensity ?? 25;
    const distance = node.light?.distance ?? 30;
    const angle = node.light?.angle ?? Math.PI / 4;
    const penumbra = node.light?.penumbra ?? 0.5;

    const light =
      node.kind === 'spot_light'
        ? new THREE.SpotLight(color, intensity, distance, angle, penumbra)
        : new THREE.PointLight(color, intensity, distance);
    light.position.set(0, 0, 0);
    light.castShadow = node.light?.castShadow ?? true;

    const holder = new THREE.Group();
    holder.name = node.name;
    holder.position.set(pos[0], pos[1], pos[2]);
    holder.rotation.set(rot[0], rot[1], rot[2]);
    holder.scale.set(scl[0], scl[1], scl[2]);
    holder.add(light);

    if (node.light?.showBulb !== false) {
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 10, 10),
        new THREE.MeshBasicMaterial({ color })
      );
      bulb.name = `${node.name}_bulb`;
      holder.add(bulb);
    }

    const lightComp: LightComponent = { light, baseIntensity: intensity };
    if (node.behavior?.type === 'flicker') {
      lightComp.flicker = {
        speed: node.behavior.speed ?? 12,
        amount: node.behavior.amount ?? intensity * 0.25,
        phase: node.behavior.phase ?? 0,
      };
    }

    return { object: holder, lightComp };
  }

  if (node.kind === 'group') {
    const group = new THREE.Group();
    group.name = node.name;
    group.position.set(pos[0], pos[1], pos[2]);
    group.rotation.set(rot[0], rot[1], rot[2]);
    group.scale.set(scl[0], scl[1], scl[2]);
    for (const child of node.children ?? []) {
      const built = buildObjectFromNode(child);
      group.add(built.object);
    }
    return { object: group };
  }

  const geo = createPrimitiveGeometry(node.kind);
  const mat = createMaterial(node.material);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = node.name;
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.rotation.set(rot[0], rot[1], rot[2]);
  mesh.scale.set(scl[0], scl[1], scl[2]);
  mesh.castShadow = node.castShadow ?? true;
  mesh.receiveShadow = node.receiveShadow ?? true;

  for (const child of node.children ?? []) {
    const built = buildObjectFromNode(child);
    mesh.add(built.object);
  }

  return { object: mesh };
}

function compileBehavior(
  behavior: BlueprintBehavior | undefined,
  basePos: Vec3Tuple
): { onUpdate: (entity: EntityRecord, dt: number, elapsed: number) => void } | undefined {
  if (!behavior || behavior.type === 'flicker') return undefined;

  switch (behavior.type) {
    case 'spin': {
      const axis = behavior.axis ?? 'y';
      const speed = behavior.speed ?? 1.2;
      return {
        onUpdate: (entity, dt) => {
          const rot = entity.components.transform?.rotation;
          if (!rot) return;
          rot[axis] += dt * speed;
        },
      };
    }
    case 'float': {
      const amplitude = behavior.amplitude ?? 0.35;
      const frequency = behavior.frequency ?? 2.0;
      const spinSpeed = behavior.spinSpeed ?? 0.7;
      const baseY = basePos[1];
      return {
        onUpdate: (entity, dt, elapsed) => {
          const tr = entity.components.transform;
          if (!tr) return;
          tr.position.y = baseY + Math.sin(elapsed * frequency) * amplitude;
          if (spinSpeed !== 0) tr.rotation.y += dt * spinSpeed;
        },
      };
    }
    case 'orbit': {
      const center = behavior.center ?? [0, basePos[1], 0];
      const radius = behavior.radius ?? 5;
      const speed = behavior.speed ?? 0.8;
      const height = behavior.height ?? center[1];
      return {
        onUpdate: (entity, _dt, elapsed) => {
          const tr = entity.components.transform;
          if (!tr) return;
          const angle = elapsed * speed;
          tr.position.set(
            center[0] + Math.cos(angle) * radius,
            height,
            center[2] + Math.sin(angle) * radius
          );
        },
      };
    }
    case 'patrol': {
      const waypoints = behavior.waypoints;
      if (!Array.isArray(waypoints) || waypoints.length < 2) return undefined;
      const speed = Math.max(0.05, behavior.speed ?? 2.5);
      const loop = behavior.loop ?? true;
      const faceDirection = behavior.faceDirection ?? true;
      let segIndex = 0;
      let dir = 1;
      return {
        onUpdate: (entity, dt) => {
          const tr = entity.components.transform;
          if (!tr) return;
          const nextIdx = segIndex + dir;
          const target = waypoints[nextIdx];
          if (!target) return;
          const dx = target[0] - tr.position.x;
          const dy = target[1] - tr.position.y;
          const dz = target[2] - tr.position.z;
          const dist = Math.hypot(dx, dy, dz);
          const step = speed * dt;
          if (dist <= step || dist < 1e-5) {
            tr.position.set(target[0], target[1], target[2]);
            if (loop) {
              segIndex = (segIndex + 1) % waypoints.length;
              if (segIndex === waypoints.length - 1) {
                // wrap back to 0 cleanly
                segIndex = 0;
                dir = 1;
              }
            } else {
              segIndex = nextIdx;
              if (segIndex >= waypoints.length - 1) dir = -1;
              else if (segIndex <= 0) dir = 1;
            }
          } else {
            const inv = step / dist;
            tr.position.x += dx * inv;
            tr.position.y += dy * inv;
            tr.position.z += dz * inv;
            if (faceDirection) {
              tr.rotation.y = Math.atan2(dx, dz);
            }
          }
        },
      };
    }
    case 'pendulum': {
      const axis = behavior.axis ?? 'z';
      const maxAngle = behavior.angle ?? 0.5;
      const speed = behavior.speed ?? 2.0;
      return {
        onUpdate: (entity, _dt, elapsed) => {
          const rot = entity.components.transform?.rotation;
          if (!rot) return;
          rot[axis] = Math.sin(elapsed * speed) * maxAngle;
        },
      };
    }
    case 'pulse': {
      const min = behavior.min ?? 0.2;
      const max = behavior.max ?? 1.5;
      const speed = behavior.speed ?? 3.0;
      return {
        onUpdate: (entity, _dt, elapsed) => {
          const t = 0.5 + 0.5 * Math.sin(elapsed * speed);
          const val = min + (max - min) * t;
          if (entity.components.light) {
            entity.components.light.light.intensity = val;
          } else if (entity.components.object3D instanceof THREE.Mesh) {
            const mat = entity.components.object3D.material as THREE.MeshStandardMaterial;
            if (typeof mat.emissiveIntensity === 'number') mat.emissiveIntensity = val;
          }
        },
      };
    }
    default:
      return undefined;
  }
}

/**
 * Compiles and spawns a declarative JSON SceneBlueprint into an EntityWorld atomically.
 * Designed for AI agents and prefab libraries to build entire levels in a single call.
 */
export function applySceneBlueprint(
  world: EntityWorld,
  blueprint: SceneBlueprint,
  options: ApplyBlueprintOptions = {}
): ApplyBlueprintResult {
  let cleared = 0;
  if (options.clearExisting) {
    cleared = world.count;
    world.clear();
  } else if (options.clearTags && options.clearTags.length > 0) {
    for (const tag of options.clearTags) {
      cleared += world.clearByTag(tag);
    }
  }

  const offset = options.offset ?? [0, 0, 0];
  const spawned: ApplyBlueprintResult['spawned'] = [];

  for (const node of blueprint.entities) {
    const pos: Vec3Tuple = [
      (node.position?.[0] ?? 0) + offset[0],
      (node.position?.[1] ?? 0) + offset[1],
      (node.position?.[2] ?? 0) + offset[2],
    ];
    const rot: Vec3Tuple = node.rotation ?? [0, 0, 0];
    const scl: Vec3Tuple = node.scale ?? [1, 1, 1];

    const positionedNode: BlueprintNode = { ...node, position: pos };
    const { object, lightComp } = buildObjectFromNode(positionedNode);
    const behavior = compileBehavior(node.behavior, pos);

    const tags = new Set<string>(['blueprint', node.kind, ...(node.tags ?? []), ...(options.extraTags ?? [])]);
    const metadata: Record<string, unknown> = {
      ...(node.metadata ?? {}),
      [BLUEPRINT_META_KEY]: structuredClone(positionedNode),
    };

    const entity = world.createEntity(node.name, {
      object3D: object,
      transform: {
        position: new THREE.Vector3(pos[0], pos[1], pos[2]),
        rotation: new THREE.Euler(rot[0], rot[1], rot[2]),
        scale: new THREE.Vector3(scl[0], scl[1], scl[2]),
      },
      light: lightComp,
      behavior,
      tags,
      metadata,
    });

    if (node.visible === false) {
      world.setEntityVisible(entity.id, false);
    }

    spawned.push({ entityId: entity.id, name: entity.name, kind: node.kind });
  }

  return { spawned, cleared };
}

function inferKindFromObject(obj: THREE.Object3D): BlueprintEntityKind {
  if (obj instanceof THREE.Mesh) {
    const type = obj.geometry?.type ?? '';
    if (type.includes('Sphere')) return 'sphere';
    if (type.includes('Cylinder')) return 'cylinder';
    if (type.includes('Cone')) return 'cone';
    if (type.includes('Plane')) return 'plane';
    if (type.includes('Torus')) return 'torus';
    if (type.includes('Capsule')) return 'capsule';
    if (type.includes('Ring')) return 'ring';
    return 'box';
  }
  return 'group';
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Exports all entities in an EntityWorld to a portable, JSON-serializable SceneBlueprint.
 */
export function exportSceneBlueprint(
  world: EntityWorld,
  meta: { name?: string; description?: string; excludeTags?: string[] } = {}
): SceneBlueprint {
  const exclude = new Set(meta.excludeTags ?? []);
  const entities: BlueprintNode[] = [];

  for (const entity of world.getAllEntities()) {
    const tags = entity.components.tags ? Array.from(entity.components.tags) : [];
    if (tags.some((t) => exclude.has(t))) continue;

    const tr = entity.components.transform;
    const pos: Vec3Tuple = tr
      ? [round3(tr.position.x), round3(tr.position.y), round3(tr.position.z)]
      : [0, 0, 0];
    const rot: Vec3Tuple = tr
      ? [round3(tr.rotation.x), round3(tr.rotation.y), round3(tr.rotation.z)]
      : [0, 0, 0];
    const scl: Vec3Tuple = tr
      ? [round3(tr.scale.x), round3(tr.scale.y), round3(tr.scale.z)]
      : [1, 1, 1];

    const savedBlueprint = entity.components.metadata?.[BLUEPRINT_META_KEY] as BlueprintNode | undefined;
    if (savedBlueprint) {
      entities.push({
        ...structuredClone(savedBlueprint),
        name: entity.name,
        position: pos,
        rotation: rot,
        scale: scl,
        visible: entity.active,
        tags,
      });
      continue;
    }

    const lightComp = entity.components.light;
    if (lightComp) {
      const isSpot = lightComp.light instanceof THREE.SpotLight;
      entities.push({
        name: entity.name,
        kind: isSpot ? 'spot_light' : 'point_light',
        position: pos,
        rotation: rot,
        scale: scl,
        visible: entity.active,
        tags,
        light: {
          color: `#${lightComp.light.color.getHexString()}`,
          intensity: lightComp.baseIntensity,
          distance: 'distance' in lightComp.light ? (lightComp.light as THREE.PointLight).distance : 30,
          angle: isSpot ? (lightComp.light as THREE.SpotLight).angle : undefined,
        },
      });
      continue;
    }

    const obj = entity.components.object3D;
    if (!obj) continue;

    let material: BlueprintMaterial | undefined;
    if (obj instanceof THREE.Mesh && obj.material && !Array.isArray(obj.material)) {
      const mat = obj.material as THREE.MeshStandardMaterial;
      material = {
        color: mat.color ? `#${mat.color.getHexString()}` : undefined,
        emissive: mat.emissive ? `#${mat.emissive.getHexString()}` : undefined,
        emissiveIntensity: typeof mat.emissiveIntensity === 'number' ? mat.emissiveIntensity : undefined,
        roughness: typeof mat.roughness === 'number' ? mat.roughness : undefined,
        metalness: typeof mat.metalness === 'number' ? mat.metalness : undefined,
        opacity: mat.opacity < 1 ? mat.opacity : undefined,
        transparent: mat.transparent || undefined,
      };
    }

    entities.push({
      name: entity.name,
      kind: inferKindFromObject(obj),
      position: pos,
      rotation: rot,
      scale: scl,
      material,
      visible: entity.active,
      tags,
    });
  }

  return {
    version: BLUEPRINT_FORMAT_VERSION,
    name: meta.name ?? 'DuMalScene',
    description: meta.description,
    entities,
  };
}

export interface SceneCheckpointInfo {
  name: string;
  timestamp: number;
  entityCount: number;
}

/**
 * Transactional Undo/Redo + Named Checkpoint history for EntityWorld.
 * Lets AI agents and human designers experiment safely and revert instantly.
 */
export class SceneHistory {
  private readonly maxUndo: number;
  private undoStack: SceneBlueprint[] = [];
  private redoStack: SceneBlueprint[] = [];
  private checkpoints = new Map<string, { blueprint: SceneBlueprint; timestamp: number }>();

  constructor(maxUndo = 30) {
    this.maxUndo = Math.max(1, maxUndo);
  }

  /** Capture current world state onto the undo stack before a destructive or batch mutation. */
  pushUndo(world: EntityWorld, label?: string): void {
    const snap = exportSceneBlueprint(world, { name: label ?? `undo-${Date.now()}` });
    this.undoStack.push(snap);
    if (this.undoStack.length > this.maxUndo) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  undo(world: EntityWorld): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(exportSceneBlueprint(world, { name: `redo-${Date.now()}` }));
    applySceneBlueprint(world, prev, { clearExisting: true });
    return true;
  }

  redo(world: EntityWorld): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(exportSceneBlueprint(world, { name: `undo-${Date.now()}` }));
    applySceneBlueprint(world, next, { clearExisting: true });
    return true;
  }

  saveCheckpoint(name: string, world: EntityWorld): SceneCheckpointInfo {
    const blueprint = exportSceneBlueprint(world, { name });
    const timestamp = Date.now();
    this.checkpoints.set(name, { blueprint, timestamp });
    return { name, timestamp, entityCount: blueprint.entities.length };
  }

  restoreCheckpoint(name: string, world: EntityWorld): boolean {
    const entry = this.checkpoints.get(name);
    if (!entry) return false;
    this.pushUndo(world, `before-restore-${name}`);
    applySceneBlueprint(world, entry.blueprint, { clearExisting: true });
    return true;
  }

  listCheckpoints(): SceneCheckpointInfo[] {
    return Array.from(this.checkpoints.entries()).map(([name, entry]) => ({
      name,
      timestamp: entry.timestamp,
      entityCount: entry.blueprint.entities.length,
    }));
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoDepth(): number {
    return this.undoStack.length;
  }

  get redoDepth(): number {
    return this.redoStack.length;
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.checkpoints.clear();
  }
}

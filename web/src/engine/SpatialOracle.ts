import * as THREE from 'three';
import type { EntityId, EntityRecord, EntityWorld } from './EntityWorld';
import type { Vec3Tuple } from './SceneBlueprint';

export interface SpatialRaycastHit {
  entityId: EntityId;
  name: string;
  distance: number;
  point: Vec3Tuple;
  normal: Vec3Tuple | null;
}

export interface NearbyEntityResult {
  entityId: EntityId;
  name: string;
  distance: number;
  position: Vec3Tuple;
  tags: string[];
}

export interface LineOfSightResult {
  clear: boolean;
  distance: number;
  blocker: SpatialRaycastHit | null;
}

export interface OverlapIssue {
  entityA: { id: EntityId; name: string };
  entityB: { id: EntityId; name: string };
  penetrationDepth: number;
}

export interface FloatingIssue {
  entityId: EntityId;
  name: string;
  bottomY: number;
  gapAboveGround: number;
}

export interface SceneAuditOptions {
  groundY?: number;
  floatingThreshold?: number;
  overlapTolerance?: number;
  ignoreTags?: string[];
}

export interface SceneAuditReport {
  totalEntities: number;
  meshEntities: number;
  lightEntities: number;
  sceneBounds: { min: Vec3Tuple; max: Vec3Tuple } | null;
  floatingEntities: FloatingIssue[];
  overlappingPairs: OverlapIssue[];
  duplicateNames: string[];
  warnings: string[];
  score: number;
}

const _raycaster = new THREE.Raycaster();
const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _boxA = new THREE.Box3();
const _boxB = new THREE.Box3();
const _center = new THREE.Vector3();

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function toTuple(v: THREE.Vector3): Vec3Tuple {
  return [round3(v.x), round3(v.y), round3(v.z)];
}

function findOwningEntity(obj: THREE.Object3D, world: EntityWorld): EntityRecord | undefined {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    const id = cur.userData?.entityId;
    if (typeof id === 'number') {
      return world.getEntity(id);
    }
    cur = cur.parent;
  }
  return undefined;
}

function collectRaycastTargets(
  world: EntityWorld,
  ignoreEntityIds?: Set<EntityId>,
  ignoreTags?: Set<string>
): THREE.Object3D[] {
  const targets: THREE.Object3D[] = [];
  for (const entity of world.getAllEntities()) {
    if (!entity.active || !entity.components.object3D) continue;
    if (ignoreEntityIds?.has(entity.id)) continue;
    if (ignoreTags && entity.components.tags) {
      let skip = false;
      for (const t of ignoreTags) {
        if (entity.components.tags.has(t)) {
          skip = true;
          break;
        }
      }
      if (skip) continue;
    }
    entity.components.object3D.updateWorldMatrix(true, true);
    targets.push(entity.components.object3D);
  }
  return targets;
}

/**
 * Casts a ray into the ECS world and returns the closest hit entity, point, distance, and normal.
 */
export function raycastWorld(
  world: EntityWorld,
  origin: Vec3Tuple,
  direction: Vec3Tuple,
  options: { maxDistance?: number; ignoreEntityIds?: EntityId[]; ignoreTags?: string[] } = {}
): SpatialRaycastHit | null {
  _origin.set(origin[0], origin[1], origin[2]);
  _dir.set(direction[0], direction[1], direction[2]);
  if (_dir.lengthSq() < 1e-10) return null;
  _dir.normalize();

  _raycaster.set(_origin, _dir);
  _raycaster.near = 0;
  _raycaster.far = options.maxDistance ?? 500;

  const ignoreIds = options.ignoreEntityIds ? new Set(options.ignoreEntityIds) : undefined;
  const ignoreTags = options.ignoreTags ? new Set(options.ignoreTags) : undefined;
  const targets = collectRaycastTargets(world, ignoreIds, ignoreTags);
  const hits = _raycaster.intersectObjects(targets, true);

  for (const hit of hits) {
    const entity = findOwningEntity(hit.object, world);
    if (!entity) continue;
    const normal = hit.face ? toTuple(hit.face.normal) : null;
    return {
      entityId: entity.id,
      name: entity.name,
      distance: round3(hit.distance),
      point: toTuple(hit.point),
      normal,
    };
  }
  return null;
}

/**
 * Returns all active entities within `radius` of `center`, sorted nearest-first.
 */
export function queryNearby(
  world: EntityWorld,
  center: Vec3Tuple,
  radius: number,
  options: { tag?: string; excludeEntityIds?: EntityId[] } = {}
): NearbyEntityResult[] {
  const r2 = radius * radius;
  const exclude = options.excludeEntityIds ? new Set(options.excludeEntityIds) : undefined;
  const results: NearbyEntityResult[] = [];

  for (const entity of world.getAllEntities()) {
    if (!entity.active) continue;
    if (exclude?.has(entity.id)) continue;
    if (options.tag && !entity.components.tags?.has(options.tag)) continue;

    const pos = entity.components.transform?.position ?? entity.components.object3D?.position;
    if (!pos) continue;

    const dx = pos.x - center[0];
    const dy = pos.y - center[1];
    const dz = pos.z - center[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 <= r2) {
      results.push({
        entityId: entity.id,
        name: entity.name,
        distance: round3(Math.sqrt(d2)),
        position: toTuple(pos),
        tags: entity.components.tags ? Array.from(entity.components.tags) : [],
      });
    }
  }

  results.sort((a, b) => a.distance - b.distance);
  return results;
}

/**
 * Tests whether there is an unobstructed line of sight between two 3D points.
 */
export function hasLineOfSight(
  world: EntityWorld,
  from: Vec3Tuple,
  to: Vec3Tuple,
  options: { ignoreEntityIds?: EntityId[]; ignoreTags?: string[] } = {}
): LineOfSightResult {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const distance = Math.hypot(dx, dy, dz);
  if (distance < 1e-5) {
    return { clear: true, distance: 0, blocker: null };
  }

  const hit = raycastWorld(world, from, [dx, dy, dz], {
    maxDistance: Math.max(0, distance - 1e-3),
    ignoreEntityIds: options.ignoreEntityIds,
    ignoreTags: options.ignoreTags,
  });

  return {
    clear: hit === null,
    distance: round3(distance),
    blocker: hit,
  };
}

/**
 * Snaps an entity's world bounding-box bottom cleanly onto `groundY` (or a surface below it).
 * Returns the updated Y position, or null if the entity has no object3D/transform.
 */
export function snapEntityToGround(
  world: EntityWorld,
  entityId: EntityId,
  groundY = 0
): { entityId: EntityId; newY: number; deltaY: number } | null {
  const entity = world.getEntity(entityId);
  if (!entity?.components.object3D || !entity.components.transform) return null;

  entity.components.object3D.updateWorldMatrix(true, true);
  _boxA.setFromObject(entity.components.object3D);
  if (_boxA.isEmpty()) return null;

  // Check if there is a solid surface below the entity center first
  _boxA.getCenter(_center);
  const downHit = raycastWorld(world, [_center.x, _boxA.max.y + 0.05, _center.z], [0, -1, 0], {
    maxDistance: 200,
    ignoreEntityIds: [entityId],
    ignoreTags: ['light-source', 'trigger'],
  });
  const targetY = downHit && downHit.point[1] >= groundY ? downHit.point[1] : groundY;
  const deltaY = targetY - _boxA.min.y;
  entity.components.transform.position.y += deltaY;
  world.syncTransformToObject(entity);
  return { entityId, newY: round3(entity.components.transform.position.y), deltaY: round3(deltaY) };
}

/**
 * Runs an automated spatial QA pass on an EntityWorld to detect floating props,
 * overlapping AABBs, duplicate entity names, and lighting/structural issues.
 */
export function auditScene(world: EntityWorld, options: SceneAuditOptions = {}): SceneAuditReport {
  const groundY = options.groundY ?? 0;
  const floatingThreshold = options.floatingThreshold ?? 0.25;
  const overlapTolerance = options.overlapTolerance ?? 0.08;
  const ignoreTags = new Set(options.ignoreTags ?? ['terrain', 'water', 'sky', 'trigger']);
  const floatExemptTags = new Set(['light-source', 'point_light', 'spot_light', 'flying', 'floating', 'overhead', 'decor']);

  const all = world.getAllEntities();
  const solidEntries: Array<{ entity: EntityRecord; box: THREE.Box3 }> = [];
  const nameCounts = new Map<string, number>();
  const sceneBox = new THREE.Box3();
  let meshEntities = 0;
  let lightEntities = 0;

  for (const entity of all) {
    nameCounts.set(entity.name, (nameCounts.get(entity.name) ?? 0) + 1);
    if (entity.components.light) lightEntities++;

    const obj = entity.components.object3D;
    if (!obj || !entity.active) continue;

    const tags = entity.components.tags;
    let ignored = false;
    if (tags) {
      for (const t of ignoreTags) {
        if (tags.has(t)) {
          ignored = true;
          break;
        }
      }
    }
    if (ignored) continue;

    obj.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) continue;

    meshEntities++;
    sceneBox.union(box);
    solidEntries.push({ entity, box });
  }

  const floatingEntities: FloatingIssue[] = [];
  for (const { entity, box } of solidEntries) {
    const tags = entity.components.tags;
    const isExempt =
      Boolean(entity.components.light) ||
      (tags ? Array.from(tags).some((t) => floatExemptTags.has(t)) : false);
    if (isExempt) continue;

    const gap = box.min.y - groundY;
    if (gap > floatingThreshold) {
      // Check if resting on top of another solid entity
      const supported = solidEntries.some((other) => {
        if (other.entity.id === entity.id) return false;
        const overlapX = Math.min(box.max.x, other.box.max.x) - Math.max(box.min.x, other.box.min.x);
        const overlapZ = Math.min(box.max.z, other.box.max.z) - Math.max(box.min.z, other.box.min.z);
        return overlapX > 0 && overlapZ > 0 && Math.abs(box.min.y - other.box.max.y) <= floatingThreshold;
      });
      if (!supported) {
        floatingEntities.push({
          entityId: entity.id,
          name: entity.name,
          bottomY: round3(box.min.y),
          gapAboveGround: round3(gap),
        });
      }
    }
  }

  const overlappingPairs: OverlapIssue[] = [];
  for (let i = 0; i < solidEntries.length; i++) {
    const a = solidEntries[i];
    if (a.entity.components.light) continue;
    for (let j = i + 1; j < solidEntries.length; j++) {
      const b = solidEntries[j];
      if (b.entity.components.light) continue;
      _boxA.copy(a.box);
      _boxB.copy(b.box);
      if (!_boxA.intersectsBox(_boxB)) continue;
      const penX = Math.min(_boxA.max.x, _boxB.max.x) - Math.max(_boxA.min.x, _boxB.min.x);
      const penY = Math.min(_boxA.max.y, _boxB.max.y) - Math.max(_boxA.min.y, _boxB.min.y);
      const penZ = Math.min(_boxA.max.z, _boxB.max.z) - Math.max(_boxA.min.z, _boxB.min.z);
      const minPen = Math.min(penX, penY, penZ);
      if (minPen > overlapTolerance) {
        overlappingPairs.push({
          entityA: { id: a.entity.id, name: a.entity.name },
          entityB: { id: b.entity.id, name: b.entity.name },
          penetrationDepth: round3(minPen),
        });
      }
    }
  }

  const duplicateNames = Array.from(nameCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([name]) => name);

  const warnings: string[] = [];
  if (lightEntities === 0 && meshEntities > 0) {
    warnings.push('No point or spot lights found in EntityWorld; scene relies solely on atmosphere directional/ambient light.');
  }
  if (floatingEntities.length > 0) {
    warnings.push(`${floatingEntities.length} entity(ies) appear to float above groundY=${groundY}.`);
  }
  if (overlappingPairs.length > 0) {
    warnings.push(`${overlappingPairs.length} pair(s) of solid entities have overlapping bounding boxes.`);
  }
  if (duplicateNames.length > 0) {
    warnings.push(`Duplicate entity names detected: ${duplicateNames.join(', ')}.`);
  }

  const penalty =
    floatingEntities.length * 8 +
    overlappingPairs.length * 10 +
    duplicateNames.length * 5 +
    (lightEntities === 0 && meshEntities > 0 ? 5 : 0);
  const score = Math.max(0, Math.min(100, 100 - penalty));

  return {
    totalEntities: all.length,
    meshEntities,
    lightEntities,
    sceneBounds: sceneBox.isEmpty() ? null : { min: toTuple(sceneBox.min), max: toTuple(sceneBox.max) },
    floatingEntities,
    overlappingPairs,
    duplicateNames,
    warnings,
    score,
  };
}

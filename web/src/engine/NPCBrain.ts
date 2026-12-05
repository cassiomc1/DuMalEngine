import type { EntityId, EntityWorld } from './EntityWorld';
import type { Vec3Tuple } from './SceneBlueprint';
import { hasLineOfSight } from './SpatialOracle';

export type BTStatus = 'success' | 'failure' | 'running';

export type BTNode =
  | { type: 'selector'; children: BTNode[] }
  | { type: 'sequence'; children: BTNode[] }
  | { type: 'invert'; child: BTNode }
  | { type: 'cooldown'; id: string; seconds: number; child: BTNode }
  | { type: 'can_see_target' }
  | { type: 'in_range'; distance: number }
  | { type: 'alert_above'; threshold: number }
  | { type: 'health_below'; threshold: number }
  | { type: 'has_last_seen' }
  | { type: 'patrol'; waypoints: Vec3Tuple[]; speed?: number }
  | { type: 'chase'; speed?: number; stopDistance?: number }
  | { type: 'flee'; speed?: number; safeDistance?: number }
  | { type: 'investigate_last_seen'; speed?: number }
  | { type: 'orbit_target'; radius?: number; speed?: number }
  | { type: 'idle' }
  | { type: 'set_blackboard'; key: string; value: number | string | boolean };

export interface NPCPerceptionConfig {
  visionRange?: number;
  /** Full field of view angle in degrees (default 120). */
  visionFovDeg?: number;
  hearingRange?: number;
  /** Whether to check 3D raycast occlusion via SpatialOracle (default true). */
  checkOcclusion?: boolean;
  /** Alert decay rate per second when target is unseen (default 0.25). */
  alertDecay?: number;
  /** Alert gain rate per second when target is visible (default 1.5). */
  alertGain?: number;
}

export interface NPCBrainOptions {
  entityId: EntityId;
  targetEntityName?: string;
  tree: BTNode;
  perception?: NPCPerceptionConfig;
  health?: number;
}

export interface NPCDebugSnapshot {
  entityId: EntityId;
  activeAction: string;
  alertLevel: number;
  health: number;
  canSeeTarget: boolean;
  distanceToTarget: number | null;
  lastSeenPos: Vec3Tuple | null;
  blackboard: Record<string, number | string | boolean>;
}

/**
 * Declarative, zero-eval Behavior Tree & 3D Perception AI for autonomous NPCs.
 * Supports vision cones with line-of-sight occlusion, hearing, alert memory,
 * composable BT nodes, and full introspection for AI-agent playtesting.
 */
export class NPCBrain {
  readonly entityId: EntityId;
  private readonly targetEntityName: string;
  private readonly tree: BTNode;
  private readonly perception: Required<NPCPerceptionConfig>;
  private readonly blackboard = new Map<string, number | string | boolean>();
  private readonly cooldowns = new Map<string, number>();

  private health: number;
  private alertLevel = 0;
  private canSeeTarget = false;
  private distanceToTarget: number | null = null;
  private lastSeenPos: Vec3Tuple | null = null;
  private activeAction = 'idle';
  private patrolIndex = 0;
  private elapsed = 0;

  constructor(options: NPCBrainOptions) {
    this.entityId = options.entityId;
    this.targetEntityName = options.targetEntityName ?? 'Player';
    this.tree = options.tree;
    this.health = options.health ?? 100;
    this.perception = {
      visionRange: options.perception?.visionRange ?? 18,
      visionFovDeg: options.perception?.visionFovDeg ?? 120,
      hearingRange: options.perception?.hearingRange ?? 6,
      checkOcclusion: options.perception?.checkOcclusion ?? true,
      alertDecay: options.perception?.alertDecay ?? 0.25,
      alertGain: options.perception?.alertGain ?? 1.5,
    };
  }

  setHealth(hp: number): void {
    this.health = Math.max(0, hp);
  }

  getHealth(): number {
    return this.health;
  }

  setBlackboard(key: string, value: number | string | boolean): void {
    this.blackboard.set(key, value);
  }

  getBlackboard(key: string): number | string | boolean | undefined {
    return this.blackboard.get(key);
  }

  update(world: EntityWorld, dt: number): BTStatus {
    const safeDt = Math.max(0, Math.min(dt, 0.25));
    this.elapsed += safeDt;

    this.updatePerception(world, safeDt);
    this.activeAction = 'idle';
    const status = this.tickNode(this.tree, world, safeDt);

    const self = world.getEntity(this.entityId);
    if (self) world.syncTransformToObject(self);
    return status;
  }

  private updatePerception(world: EntityWorld, dt: number): void {
    const self = world.getEntity(this.entityId);
    const target = world.getEntityByName(this.targetEntityName);
    if (!self?.components.transform || !target?.components.transform || !target.active) {
      this.canSeeTarget = false;
      this.distanceToTarget = null;
      this.alertLevel = Math.max(0, this.alertLevel - this.perception.alertDecay * dt);
      return;
    }

    const sp = self.components.transform.position;
    const tp = target.components.transform.position;
    const dx = tp.x - sp.x;
    const dy = tp.y - sp.y;
    const dz = tp.z - sp.z;
    const dist = Math.hypot(dx, dy, dz);
    this.distanceToTarget = Math.round(dist * 1000) / 1000;

    let detected = false;
    if (dist <= this.perception.hearingRange) {
      detected = true;
    } else if (dist <= this.perception.visionRange) {
      // Check forward FOV cone on XZ plane
      const yaw = self.components.transform.rotation.y;
      const fwdX = Math.sin(yaw);
      const fwdZ = Math.cos(yaw);
      const flatLen = Math.hypot(dx, dz) || 1;
      const dot = (dx / flatLen) * fwdX + (dz / flatLen) * fwdZ;
      const halfCos = Math.cos(((this.perception.visionFovDeg * 0.5) * Math.PI) / 180);
      if (dot >= halfCos) {
        if (this.perception.checkOcclusion) {
          const los = hasLineOfSight(world, [sp.x, sp.y + 0.5, sp.z], [tp.x, tp.y + 0.5, tp.z], {
            ignoreEntityIds: [self.id, target.id],
            ignoreTags: ['light-source', 'trigger', 'collectible'],
          });
          detected = los.clear;
        } else {
          detected = true;
        }
      }
    }

    this.canSeeTarget = detected;
    if (detected) {
      this.lastSeenPos = [tp.x, tp.y, tp.z];
      this.alertLevel = Math.min(1, this.alertLevel + this.perception.alertGain * dt);
    } else {
      this.alertLevel = Math.max(0, this.alertLevel - this.perception.alertDecay * dt);
      if (this.alertLevel <= 0.01) this.lastSeenPos = null;
    }
  }

  private moveToward(world: EntityWorld, target: Vec3Tuple, speed: number, dt: number, stopDist = 0.2): boolean {
    const self = world.getEntity(this.entityId);
    if (!self?.components.transform) return false;
    const pos = self.components.transform.position;
    const dx = target[0] - pos.x;
    const dy = target[1] - pos.y;
    const dz = target[2] - pos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist <= stopDist) return true;
    const step = Math.min(speed * dt, dist - stopDist);
    const inv = step / dist;
    pos.x += dx * inv;
    pos.y += dy * inv;
    pos.z += dz * inv;
    self.components.transform.rotation.y = Math.atan2(dx, dz);
    return dist - step <= stopDist + 1e-4;
  }

  private tickNode(node: BTNode, world: EntityWorld, dt: number): BTStatus {
    switch (node.type) {
      case 'selector': {
        for (const child of node.children) {
          const res = this.tickNode(child, world, dt);
          if (res !== 'failure') return res;
        }
        return 'failure';
      }
      case 'sequence': {
        for (const child of node.children) {
          const res = this.tickNode(child, world, dt);
          if (res !== 'success') return res;
        }
        return 'success';
      }
      case 'invert': {
        const res = this.tickNode(node.child, world, dt);
        return res === 'success' ? 'failure' : res === 'failure' ? 'success' : 'running';
      }
      case 'cooldown': {
        const readyAt = this.cooldowns.get(node.id) ?? 0;
        if (this.elapsed < readyAt) return 'failure';
        const res = this.tickNode(node.child, world, dt);
        if (res === 'success') {
          this.cooldowns.set(node.id, this.elapsed + node.seconds);
        }
        return res;
      }
      case 'can_see_target':
        return this.canSeeTarget ? 'success' : 'failure';
      case 'in_range':
        return this.distanceToTarget !== null && this.distanceToTarget <= node.distance ? 'success' : 'failure';
      case 'alert_above':
        return this.alertLevel >= node.threshold ? 'success' : 'failure';
      case 'health_below':
        return this.health < node.threshold ? 'success' : 'failure';
      case 'has_last_seen':
        return this.lastSeenPos !== null ? 'success' : 'failure';
      case 'set_blackboard':
        this.blackboard.set(node.key, node.value);
        return 'success';
      case 'idle':
        this.activeAction = 'idle';
        return 'running';
      case 'chase': {
        const target = world.getEntityByName(this.targetEntityName);
        if (!target?.components.transform) return 'failure';
        this.activeAction = 'chase';
        const tp = target.components.transform.position;
        const reached = this.moveToward(world, [tp.x, tp.y, tp.z], node.speed ?? 4.2, dt, node.stopDistance ?? 1.2);
        return reached ? 'success' : 'running';
      }
      case 'flee': {
        const self = world.getEntity(this.entityId);
        const target = world.getEntityByName(this.targetEntityName);
        if (!self?.components.transform || !target?.components.transform) return 'failure';
        const sp = self.components.transform.position;
        const tp = target.components.transform.position;
        const dx = sp.x - tp.x;
        const dz = sp.z - tp.z;
        const dist = Math.hypot(dx, dz);
        if (dist >= (node.safeDistance ?? 15)) return 'success';
        this.activeAction = 'flee';
        const inv = dist > 1e-4 ? 1 / dist : 1;
        const away: Vec3Tuple = [sp.x + dx * inv * 6, sp.y, sp.z + dz * inv * 6];
        this.moveToward(world, away, node.speed ?? 5.0, dt, 0.1);
        return 'running';
      }
      case 'investigate_last_seen': {
        if (!this.lastSeenPos) return 'failure';
        this.activeAction = 'investigate_last_seen';
        const arrived = this.moveToward(world, this.lastSeenPos, node.speed ?? 3.0, dt, 0.5);
        if (arrived) {
          this.lastSeenPos = null;
          return 'success';
        }
        return 'running';
      }
      case 'patrol': {
        if (node.waypoints.length === 0) return 'failure';
        this.activeAction = 'patrol';
        const wp = node.waypoints[this.patrolIndex % node.waypoints.length];
        const arrived = this.moveToward(world, wp, node.speed ?? 2.4, dt, 0.25);
        if (arrived) {
          this.patrolIndex = (this.patrolIndex + 1) % node.waypoints.length;
        }
        return 'running';
      }
      case 'orbit_target': {
        const self = world.getEntity(this.entityId);
        const target = world.getEntityByName(this.targetEntityName);
        if (!self?.components.transform || !target?.components.transform) return 'failure';
        this.activeAction = 'orbit_target';
        const tp = target.components.transform.position;
        const radius = node.radius ?? 4;
        const angle = this.elapsed * (node.speed ?? 1.4);
        const goal: Vec3Tuple = [tp.x + Math.cos(angle) * radius, self.components.transform.position.y, tp.z + Math.sin(angle) * radius];
        this.moveToward(world, goal, 6, dt, 0.1);
        return 'running';
      }
    }
  }

  getDebugSnapshot(): NPCDebugSnapshot {
    return {
      entityId: this.entityId,
      activeAction: this.activeAction,
      alertLevel: Math.round(this.alertLevel * 1000) / 1000,
      health: this.health,
      canSeeTarget: this.canSeeTarget,
      distanceToTarget: this.distanceToTarget,
      lastSeenPos: this.lastSeenPos ? [...this.lastSeenPos] : null,
      blackboard: Object.fromEntries(this.blackboard.entries()),
    };
  }
}

/** Preset: Tactical Guard (flees when critically low HP, chases on sight, investigates last seen, patrols waypoints). */
export function createGuardBrain(entityId: EntityId, waypoints: Vec3Tuple[], targetEntityName = 'Player'): NPCBrain {
  return new NPCBrain({
    entityId,
    targetEntityName,
    tree: {
      type: 'selector',
      children: [
        {
          type: 'sequence',
          children: [
            { type: 'health_below', threshold: 25 },
            { type: 'flee', speed: 5.5, safeDistance: 16 },
          ],
        },
        {
          type: 'sequence',
          children: [
            { type: 'can_see_target' },
            { type: 'chase', speed: 4.5, stopDistance: 1.4 },
          ],
        },
        {
          type: 'sequence',
          children: [
            { type: 'has_last_seen' },
            { type: 'investigate_last_seen', speed: 3.0 },
          ],
        },
        { type: 'patrol', waypoints, speed: 2.2 },
      ],
    },
  });
}

/** Preset: Horror Stalker (circles target at mid-range, rushes when close). */
export function createStalkerBrain(entityId: EntityId, targetEntityName = 'Player'): NPCBrain {
  return new NPCBrain({
    entityId,
    targetEntityName,
    perception: { visionRange: 24, visionFovDeg: 180, hearingRange: 10 },
    tree: {
      type: 'selector',
      children: [
        {
          type: 'sequence',
          children: [
            { type: 'in_range', distance: 6 },
            { type: 'chase', speed: 5.8, stopDistance: 1.0 },
          ],
        },
        {
          type: 'sequence',
          children: [
            { type: 'can_see_target' },
            { type: 'orbit_target', radius: 6.5, speed: 1.3 },
          ],
        },
        { type: 'idle' },
      ],
    },
  });
}

/** Preset: Friendly Companion (follows player cleanly at comfortable distance). */
export function createCompanionBrain(entityId: EntityId, targetEntityName = 'Player'): NPCBrain {
  return new NPCBrain({
    entityId,
    targetEntityName,
    perception: { visionRange: 40, visionFovDeg: 360, checkOcclusion: false },
    tree: {
      type: 'selector',
      children: [
        {
          type: 'sequence',
          children: [
            { type: 'invert', child: { type: 'in_range', distance: 3.2 } },
            { type: 'chase', speed: 4.8, stopDistance: 2.6 },
          ],
        },
        { type: 'idle' },
      ],
    },
  });
}

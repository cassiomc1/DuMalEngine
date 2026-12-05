import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  EntityWorld,
  SceneHistory,
  applySceneBlueprint,
  exportSceneBlueprint,
  raycastWorld,
  queryNearby,
  hasLineOfSight,
  snapEntityToGround,
  auditScene,
  EventBus,
  GameRulesEngine,
  ProceduralAudio,
  SFX_PRESETS,
  WORLD_ARCHETYPES,
  generateProceduralWorld,
  createGuardBrain,
  createStalkerBrain,
  createCompanionBrain,
  CinematicDirector,
  exportPlayableHtmlGame,
  type SceneBlueprint,
} from '../index';

describe('SceneBlueprint & SceneHistory', () => {
  it('compiles compound prefabs, lights without double-position offset, and declarative behaviors', () => {
    const world = new EntityWorld('BlueprintTest');
    const blueprint: SceneBlueprint = {
      version: 1,
      name: 'NeonOutpost',
      entities: [
        {
          name: 'PatrolDrone',
          kind: 'capsule',
          position: [0, 1, 0],
          material: { color: '#38bdf8', emissive: '#0284c7', emissiveIntensity: 0.6 },
          behavior: { type: 'patrol', waypoints: [[0, 1, 0], [4, 1, 0]], speed: 4, loop: false },
          tags: ['enemy'],
        },
        {
          name: 'PorchBeacon',
          kind: 'point_light',
          position: [5, 3, -2],
          light: { color: '#ffaa44', intensity: 30, distance: 25 },
          behavior: { type: 'flicker', speed: 10, amount: 5 },
        },
        {
          name: 'WatchtowerGroup',
          kind: 'group',
          position: [10, 0, -5],
          children: [
            { name: 'TowerBase', kind: 'cylinder', position: [0, 2, 0], scale: [2, 4, 2] },
            { name: 'TowerRoof', kind: 'cone', position: [0, 4.8, 0], scale: [2.4, 1.6, 2.4] },
          ],
        },
      ],
    };

    const res = applySceneBlueprint(world, blueprint);
    expect(res.spawned).toHaveLength(3);
    expect(world.count).toBe(3);

    // Verify light sits at local (0,0,0) inside holder so world position is (5, 3, -2), not (10, 6, -4)
    const beacon = world.getEntityByName('PorchBeacon')!;
    beacon.components.object3D!.updateWorldMatrix(true, true);
    const lightWorldPos = new THREE.Vector3();
    beacon.components.light!.light.getWorldPosition(lightWorldPos);
    expect(lightWorldPos.x).toBeCloseTo(5, 3);
    expect(lightWorldPos.y).toBeCloseTo(3, 3);
    expect(lightWorldPos.z).toBeCloseTo(-2, 3);

    // Step world to verify patrol movement
    const drone = world.getEntityByName('PatrolDrone')!;
    world.update(0.5, 0.5);
    expect(drone.components.transform!.position.x).toBeCloseTo(2, 2);

    // Round-trip export preserves entity names and updated positions
    const exported = exportSceneBlueprint(world, { name: 'ExportedOutpost' });
    expect(exported.entities).toHaveLength(3);
    expect(exported.entities.find((e) => e.name === 'PatrolDrone')?.position?.[0]).toBeCloseTo(2, 2);
  });

  it('supports undo, redo, and named checkpoints via SceneHistory', () => {
    const world = new EntityWorld('HistoryTest');
    const history = new SceneHistory();

    applySceneBlueprint(world, {
      version: 1,
      entities: [{ name: 'CrateA', kind: 'box', position: [0, 0.5, 0] }],
    });
    const cp = history.saveCheckpoint('v1', world);
    expect(cp.entityCount).toBe(1);

    history.pushUndo(world);
    applySceneBlueprint(
      world,
      {
        version: 1,
        entities: [
          { name: 'CrateB', kind: 'box', position: [2, 0.5, 0] },
          { name: 'OrbC', kind: 'sphere', position: [-2, 0.5, 0] },
        ],
      },
      { clearExisting: true }
    );
    expect(world.count).toBe(2);
    expect(history.canUndo).toBe(true);

    expect(history.undo(world)).toBe(true);
    expect(world.count).toBe(1);
    expect(world.getEntityByName('CrateA')).toBeDefined();

    expect(history.redo(world)).toBe(true);
    expect(world.count).toBe(2);
    expect(world.getEntityByName('OrbC')).toBeDefined();

    expect(history.restoreCheckpoint('v1', world)).toBe(true);
    expect(world.count).toBe(1);
    expect(world.getEntityByName('CrateA')).toBeDefined();
  });
});

describe('SpatialOracle & Automated Scene QA', () => {
  it('performs raycasting, nearby queries, line-of-sight checks, ground snapping, and scene auditing', () => {
    const world = new EntityWorld('SpatialTest');
    applySceneBlueprint(world, {
      version: 1,
      entities: [
        { name: 'Wall', kind: 'box', position: [0, 1, 0], scale: [4, 2, 0.5] },
        { name: 'FloatingCrate', kind: 'box', position: [6, 3.5, 0], scale: [1, 1, 1] },
        { name: 'OverlapA', kind: 'box', position: [-6, 0.5, 0], scale: [2, 1, 2] },
        { name: 'OverlapB', kind: 'box', position: [-5.2, 0.5, 0], scale: [2, 1, 2] },
      ],
    });

    // Raycast hits the wall at z = 0.25 from z = 5
    const hit = raycastWorld(world, [0, 1, 5], [0, 0, -1]);
    expect(hit).not.toBeNull();
    expect(hit!.name).toBe('Wall');
    expect(hit!.distance).toBeCloseTo(4.75, 1);

    // Line of sight through the wall is blocked; above the wall is clear
    const blocked = hasLineOfSight(world, [0, 1, 5], [0, 1, -5]);
    expect(blocked.clear).toBe(false);
    expect(blocked.blocker?.name).toBe('Wall');

    const clear = hasLineOfSight(world, [0, 4, 5], [0, 4, -5]);
    expect(clear.clear).toBe(true);

    // Nearby query returns sorted entities
    const nearby = queryNearby(world, [0, 1, 0], 7);
    expect(nearby[0].name).toBe('Wall');
    expect(nearby.some((n) => n.name === 'FloatingCrate')).toBe(true);

    // Audit detects the floating crate and overlapping pair
    const report = auditScene(world, { groundY: 0 });
    expect(report.floatingEntities.some((f) => f.name === 'FloatingCrate')).toBe(true);
    expect(report.overlappingPairs).toHaveLength(1);
    expect(report.score).toBeLessThan(100);

    // Snap floating crate to ground and verify it is no longer floating
    const floating = world.getEntityByName('FloatingCrate')!;
    const snapped = snapEntityToGround(world, floating.id, 0);
    expect(snapped).not.toBeNull();
    expect(snapped!.newY).toBeCloseTo(0.5, 2);

    const reportAfter = auditScene(world, { groundY: 0 });
    expect(reportAfter.floatingEntities.some((f) => f.name === 'FloatingCrate')).toBe(false);
  });
});

describe('EventBus, GameRulesEngine & ProceduralAudio', () => {
  it('wires declarative proximity pickups, variable thresholds, procedural SFX, and win condition', () => {
    const world = new EntityWorld('RulesTest');
    applySceneBlueprint(world, {
      version: 1,
      entities: [
        { name: 'Player', kind: 'capsule', position: [0, 1, 0] },
        { name: 'Keycard', kind: 'box', position: [5, 1, 0] },
        { name: 'ExitDoor', kind: 'box', position: [10, 1, 0] },
      ],
    });

    const bus = new EventBus<Record<string, unknown>>();
    const audio = new ProceduralAudio();
    const playedSounds: string[] = [];

    const rules = new GameRulesEngine(
      world,
      {
        vars: { keys: 0, score: 0 },
        rules: [
          {
            id: 'pickup-keycard',
            once: true,
            trigger: { type: 'on_proximity', actorName: 'Player', targetEntityName: 'Keycard', radius: 1.5 },
            actions: [
              { type: 'add_var', varName: 'keys', delta: 1 },
              { type: 'add_var', varName: 'score', delta: 100 },
              { type: 'remove_entity', entityName: 'Keycard' },
              { type: 'play_sfx', sound: 'pickup' },
              { type: 'emit_event', eventName: 'key_collected', payload: { total: 1 } },
              { type: 'log', message: 'Keycard acquired!' },
            ],
          },
          {
            id: 'unlock-win',
            once: true,
            trigger: { type: 'on_var_threshold', varName: 'keys', op: '>=', value: 1 },
            actions: [
              { type: 'play_sfx', sound: 'win' },
              { type: 'win_game', reason: 'Escaped with the keycard' },
            ],
          },
        ],
      },
      {
        bus,
        callbacks: {
          onPlaySfx: (sound) => {
            playedSounds.push(sound);
            if (sound in SFX_PRESETS) {
              audio.playPreset(sound as keyof typeof SFX_PRESETS);
            }
          },
        },
      }
    );

    // Not near keycard yet
    rules.update(0.016);
    expect(rules.getState().status).toBe('playing');
    expect(rules.getVar('keys')).toBe(0);

    // Move player to keycard
    const player = world.getEntityByName('Player')!;
    player.components.transform!.position.set(4.5, 1, 0);
    rules.update(0.016);

    const state = rules.getState();
    expect(state.status).toBe('won');
    expect(state.outcomeReason).toBe('Escaped with the keycard');
    expect(state.vars.keys).toBe(1);
    expect(state.vars.score).toBe(100);
    expect(world.getEntityByName('Keycard')).toBeUndefined();
    expect(playedSounds).toEqual(['pickup', 'win']);
    expect(audio.getHistory()).toHaveLength(2);
    expect(bus.getHistory('key_collected')).toHaveLength(1);

    rules.dispose();
    audio.dispose();
  });
});

describe('ProceduralWorldGen, NPCBrain, CinematicDirector & GameExporter', () => {
  it('deterministically generates all 5 playable 3D world archetypes and compiles them cleanly', () => {
    for (const archetype of WORLD_ARCHETYPES) {
      const a = generateProceduralWorld({ archetype, seed: 'mind-blown', difficulty: 2 });
      const b = generateProceduralWorld({ archetype, seed: 'mind-blown', difficulty: 2 });
      expect(a.blueprint.entities.length).toBeGreaterThan(5);
      expect(a.blueprint).toEqual(b.blueprint);
      expect(a.rules.rules?.length).toBeGreaterThan(2);

      const world = new EntityWorld(`Gen_${archetype}`);
      const res = applySceneBlueprint(world, a.blueprint);
      expect(res.spawned.length).toBe(a.blueprint.entities.length);
    }
  });

  it('drives autonomous NPCs through patrol, vision-cone chase, occlusion, and low-HP flee', () => {
    const world = new EntityWorld('NPCTest');
    applySceneBlueprint(world, {
      version: 1,
      entities: [
        { name: 'Player', kind: 'capsule', position: [0, 1, 10] },
        { name: 'Guard', kind: 'capsule', position: [0, 1, 0] },
      ],
    });

    const guardEntity = world.getEntityByName('Guard')!;
    const guard = createGuardBrain(guardEntity.id, [
      [0, 1, 0],
      [6, 1, 0],
    ]);

    // Guard faces +Z (rotation.y = 0) and sees Player at z = 10 -> chases
    guard.update(world, 0.25);
    expect(guard.getDebugSnapshot().canSeeTarget).toBe(true);
    expect(guard.getDebugSnapshot().activeAction).toBe('chase');
    expect(guardEntity.components.transform!.position.z).toBeGreaterThan(0.5);

    // Drop guard HP below 25 -> switches to flee!
    guard.setHealth(15);
    const zBefore = guardEntity.components.transform!.position.z;
    guard.update(world, 0.25);
    expect(guard.getDebugSnapshot().activeAction).toBe('flee');
    expect(guardEntity.components.transform!.position.z).toBeLessThan(zBefore);

    // Companion & stalker presets instantiate cleanly
    expect(createStalkerBrain(guardEntity.id).getDebugSnapshot().health).toBe(100);
    expect(createCompanionBrain(guardEntity.id).getDebugSnapshot().health).toBe(100);
  });

  it('directs multi-shot camera sequences including Vertigo dolly-zoom FOV compensation', () => {
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 200);
    const director = new CinematicDirector([
      { id: 'intro-dolly', kind: 'dolly', duration: 2, from: [0, 4, 15], to: [0, 4, 9], target: [0, 2, 0] },
      { id: 'vertigo', kind: 'dolly_zoom', duration: 2, from: [0, 2, 10], to: [0, 2, 5], target: [0, 2, 0], fovStart: 45 },
      { id: 'hero-orbit', kind: 'orbit_shot', duration: 3, from: [6, 3, 0], target: [0, 2, 0], orbitRadius: 6, orbitSpeed: 1 },
    ]);

    expect(director.totalDuration).toBe(7);

    // Evaluate dolly_zoom start vs end: moving closer MUST widen FOV to preserve subject framing
    const vzStart = director.evaluateAt(2.01)!;
    const vzEnd = director.evaluateAt(3.99)!;
    expect(vzStart.shotId).toBe('vertigo');
    expect(vzEnd.fov).toBeGreaterThan(vzStart.fov + 15);

    director.play();
    const pose = director.update(1.0, camera);
    expect(pose?.shotId).toBe('intro-dolly');
    expect(camera.position.z).toBeCloseTo(12, 1);
  });

  it('exports any procedural world into a self-contained standalone playable HTML5 3D game', () => {
    const gen = generateProceduralWorld({ archetype: 'cyberpunk_alley', seed: 'neon-export' });
    const html = exportPlayableHtmlGame(gen.blueprint, {
      title: 'Neon Alley Escape',
      spawnPoint: gen.spawnPoint,
      rules: gen.rules,
    });

    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('Neon Alley Escape');
    expect(html).toContain('CyberpunkAlley_neon-export');
    expect(html).toContain('importmap');
    expect(html).toContain('AudioContext');
    expect(html.length).toBeGreaterThan(4000);
  });
});

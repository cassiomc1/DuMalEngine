import { createPrng } from './2d/Random';
import type { GameRulesConfig } from './GameRulesEngine';
import { BLUEPRINT_FORMAT_VERSION, type BlueprintNode, type SceneBlueprint, type Vec3Tuple } from './SceneBlueprint';

export type WorldArchetype =
  | 'haunted_highway'
  | 'cyberpunk_alley'
  | 'horror_dungeon'
  | 'sci_fi_arena'
  | 'forest_outpost';

export interface ProceduralWorldOptions {
  archetype: WorldArchetype;
  seed?: string | number;
  /** Prop density multiplier (0.5 - 2.0, default 1.0). */
  density?: number;
  /** Difficulty tier (1 = relaxed, 2 = standard, 3 = nightmare). */
  difficulty?: 1 | 2 | 3;
}

export interface GeneratedWorld {
  archetype: WorldArchetype;
  seed: string;
  spawnPoint: Vec3Tuple;
  objectives: Array<{ name: string; position: Vec3Tuple; kind: 'collectible' | 'exit' | 'hazard' }>;
  blueprint: SceneBlueprint;
  rules: GameRulesConfig;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function makeRulesForObjectives(
  collectibles: Array<{ name: string; position: Vec3Tuple }>,
  exitName: string,
  hazards: Array<{ name: string; position: Vec3Tuple }>
): GameRulesConfig {
  const rules: NonNullable<GameRulesConfig['rules']> = [];
  const total = collectibles.length;

  for (const item of collectibles) {
    rules.push({
      id: `collect-${item.name}`,
      once: true,
      trigger: { type: 'on_proximity', actorName: 'Player', targetEntityName: item.name, radius: 1.8 },
      actions: [
        { type: 'add_var', varName: 'collected', delta: 1 },
        { type: 'add_var', varName: 'score', delta: 100 },
        { type: 'remove_entity', entityName: item.name },
        { type: 'play_sfx', sound: 'pickup' },
        { type: 'emit_event', eventName: 'objective_collected', payload: { item: item.name } },
        { type: 'log', message: `Collected ${item.name}` },
      ],
    });
  }

  for (const hazard of hazards) {
    rules.push({
      id: `hazard-${hazard.name}`,
      cooldown: 1.2,
      trigger: { type: 'on_proximity', actorName: 'Player', targetEntityName: hazard.name, radius: 1.6 },
      actions: [
        { type: 'add_var', varName: 'health', delta: -25 },
        { type: 'play_sfx', sound: 'impact' },
        { type: 'emit_event', eventName: 'player_damaged', payload: { source: hazard.name } },
        { type: 'log', message: `Hit by ${hazard.name}!` },
      ],
    });
  }

  rules.push({
    id: 'player-defeated',
    once: true,
    trigger: { type: 'on_var_threshold', varName: 'health', op: '<=', value: 0 },
    actions: [
      { type: 'play_sfx', sound: 'explosion' },
      { type: 'lose_game', reason: 'Health depleted' },
    ],
  });

  if (total > 0) {
    rules.push({
      id: 'all-collected-win',
      once: true,
      trigger: { type: 'on_var_threshold', varName: 'collected', op: '>=', value: total },
      actions: [
        { type: 'play_sfx', sound: 'win' },
        { type: 'set_visible', entityName: exitName, visible: true },
        { type: 'win_game', reason: `All ${total} objectives secured!` },
      ],
    });
  }

  return {
    vars: { health: 100, score: 0, collected: 0, totalObjectives: total },
    rules,
  };
}

function buildHauntedHighway(seed: string, density: number, difficulty: number): GeneratedWorld {
  const rng = createPrng(`haunted_highway:${seed}`);
  const entities: BlueprintNode[] = [];
  const objectives: GeneratedWorld['objectives'] = [];

  // Wet asphalt highway strip
  entities.push({
    name: 'HighwayAsphalt',
    kind: 'box',
    position: [0, -0.1, 0],
    scale: [12, 0.2, 80],
    material: { color: '#1b1f26', roughness: 0.28, metalness: 0.15 },
    tags: ['terrain', 'road'],
  });

  // Glowing streetlamps along both shoulders
  for (let z = -30; z <= 30; z += 15) {
    const side = z % 30 === 0 ? -7.2 : 7.2;
    entities.push({
      name: `StreetLamp_${z}`,
      kind: 'group',
      position: [side, 0, z],
      tags: ['prop', 'lamp'],
      children: [
        { name: 'Pole', kind: 'cylinder', position: [0, 3.5, 0], scale: [0.22, 7, 0.22], material: { color: '#334155', metalness: 0.6 } },
        { name: 'Arm', kind: 'box', position: [side > 0 ? -1.1 : 1.1, 6.9, 0], scale: [2.2, 0.16, 0.16], material: { color: '#334155', metalness: 0.6 } },
      ],
    });
    entities.push({
      name: `LampLight_${z}`,
      kind: 'point_light',
      position: [side > 0 ? side - 2 : side + 2, 6.4, z],
      light: { color: '#ffae52', intensity: 28, distance: 26 },
      behavior: z === 0 ? { type: 'flicker', speed: 14, amount: 12 } : undefined,
      tags: ['light-source'],
    });
  }

  // Roadside neon motel sign
  entities.push({
    name: 'MotelNeonSign',
    kind: 'box',
    position: [-10.5, 4.5, -12],
    scale: [0.4, 2.2, 5.5],
    material: { color: '#ec4899', emissive: '#ec4899', emissiveIntensity: 1.6, roughness: 0.3 },
    behavior: { type: 'pulse', min: 0.5, max: 2.0, speed: 4.5 },
    tags: ['decor', 'neon'],
  });

  // Pine silhouettes along shoulders
  const treeCount = Math.round(14 * density);
  for (let i = 0; i < treeCount; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const x = round2(side * (11 + rng.next() * 12));
    const z = round2(-35 + rng.next() * 70);
    const h = round2(5 + rng.next() * 4);
    entities.push({
      name: `PineTree_${i}`,
      kind: 'group',
      position: [x, 0, z],
      tags: ['foliage'],
      children: [
        { name: 'Trunk', kind: 'cylinder', position: [0, 1.2, 0], scale: [0.45, 2.4, 0.45], material: { color: '#3b2618', roughness: 0.9 } },
        { name: 'Canopy', kind: 'cone', position: [0, 2.2 + h * 0.45, 0], scale: [2.6, h, 2.6], material: { color: '#132a1e', roughness: 0.85 } },
      ],
    });
  }

  // Collectible Fuel Cells
  const collectibles: Array<{ name: string; position: Vec3Tuple }> = [];
  const fuelCount = 3 + difficulty;
  for (let i = 0; i < fuelCount; i++) {
    const pos: Vec3Tuple = [round2((rng.next() - 0.5) * 8), 0.75, round2(-26 + (i * 52) / Math.max(1, fuelCount - 1))];
    const name = `FuelCell_${i + 1}`;
    entities.push({
      name,
      kind: 'cylinder',
      position: pos,
      scale: [0.55, 0.9, 0.55],
      material: { color: '#f97316', emissive: '#fb923c', emissiveIntensity: 0.9, roughness: 0.35 },
      behavior: { type: 'float', amplitude: 0.22, frequency: 2.8, spinSpeed: 1.4 },
      tags: ['collectible', 'floating'],
    });
    collectibles.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'collectible' });
  }

  // Patrolling Shadow Stalkers
  const hazards: Array<{ name: string; position: Vec3Tuple }> = [];
  for (let i = 0; i < difficulty + 1; i++) {
    const zBase = -18 + i * 14;
    const pos: Vec3Tuple = [-3.5, 1.0, zBase];
    const name = `ShadowStalker_${i + 1}`;
    entities.push({
      name,
      kind: 'capsule',
      position: pos,
      scale: [0.85, 1.4, 0.85],
      material: { color: '#0f172a', emissive: '#dc2626', emissiveIntensity: 0.75, roughness: 0.5 },
      behavior: {
        type: 'patrol',
        waypoints: [
          [-4.2, 1.0, zBase],
          [4.2, 1.0, zBase + 3],
        ],
        speed: 2.2 + difficulty * 0.8,
        loop: false,
      },
      tags: ['enemy', 'hazard'],
    });
    hazards.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'hazard' });
  }

  const exitPos: Vec3Tuple = [0, 1.5, -36];
  entities.push({
    name: 'SafeHavenBeacon',
    kind: 'torus',
    position: exitPos,
    scale: [2.2, 2.2, 2.2],
    material: { color: '#22d3ee', emissive: '#06b6d4', emissiveIntensity: 1.5 },
    behavior: { type: 'spin', axis: 'y', speed: 1.6 },
    tags: ['exit', 'floating'],
  });
  objectives.push({ name: 'SafeHavenBeacon', position: exitPos, kind: 'exit' });

  const spawnPoint: Vec3Tuple = [0, 1.0, 32];
  return {
    archetype: 'haunted_highway',
    seed,
    spawnPoint,
    objectives,
    blueprint: {
      version: BLUEPRINT_FORMAT_VERSION,
      name: `HauntedHighway_${seed}`,
      description: 'Nocturnal Route 66 highway with flickering streetlamps, neon motel sign, fuel cells, and shadow stalkers.',
      atmosphere: { preset: 'cauldron_lake_night', fogDensity: 0.022, exposure: 1.2 },
      camera: { position: [0, 7.5, 42], target: [0, 2, 0], fov: 62, mode: 'orbit' },
      entities,
    },
    rules: makeRulesForObjectives(collectibles, 'SafeHavenBeacon', hazards),
  };
}

function buildCyberpunkAlley(seed: string, density: number, difficulty: number): GeneratedWorld {
  const rng = createPrng(`cyberpunk_alley:${seed}`);
  const entities: BlueprintNode[] = [];
  const objectives: GeneratedWorld['objectives'] = [];

  entities.push({
    name: 'WetAlleyGround',
    kind: 'box',
    position: [0, -0.1, 0],
    scale: [20, 0.2, 60],
    material: { color: '#111827', roughness: 0.18, metalness: 0.45 },
    tags: ['terrain'],
  });

  // Flanking Megabuildings & Neon Billboards
  const neonPalette = ['#06b6d4', '#ec4899', '#a855f7', '#f59e0b', '#10b981'];
  for (let i = 0; i < 6; i++) {
    const z = -22 + i * 9;
    for (const side of [-1, 1]) {
      const h = round2(12 + rng.next() * 14);
      entities.push({
        name: `Tower_${side > 0 ? 'R' : 'L'}_${i}`,
        kind: 'box',
        position: [side * 12, h / 2, z],
        scale: [7, h, 7.5],
        material: { color: '#1e293b', roughness: 0.65, metalness: 0.35 },
        tags: ['building'],
      });
      const neonColor = neonPalette[(i + (side > 0 ? 1 : 0)) % neonPalette.length];
      entities.push({
        name: `HoloSign_${side > 0 ? 'R' : 'L'}_${i}`,
        kind: 'box',
        position: [side * 8.2, round2(4 + rng.next() * 5), z],
        scale: [0.3, 2.2, 3.8],
        material: { color: neonColor, emissive: neonColor, emissiveIntensity: 1.8, roughness: 0.2 },
        behavior: { type: 'pulse', min: 0.8, max: 2.2, speed: 2.5 + i * 0.4 },
        tags: ['decor', 'neon'],
      });
    }
    if (i % 2 === 0) {
      const c = neonPalette[i % neonPalette.length];
      entities.push({
        name: `NeonLight_${i}`,
        kind: 'point_light',
        position: [0, 6.5, z],
        light: { color: c, intensity: 34, distance: 26 },
        tags: ['light-source'],
      });
    }
  }

  // Cover crates
  const coverCount = Math.round(6 * density);
  for (let i = 0; i < coverCount; i++) {
    const x = round2((rng.next() - 0.5) * 11);
    const z = round2(-18 + rng.next() * 36);
    entities.push({
      name: `CyberCrate_${i}`,
      kind: 'box',
      position: [x, 0.75, z],
      scale: [1.6, 1.5, 1.6],
      material: { color: '#334155', roughness: 0.5, metalness: 0.6 },
      tags: ['cover'],
    });
  }

  // Data Shards (collectibles)
  const collectibles: Array<{ name: string; position: Vec3Tuple }> = [];
  for (let i = 0; i < 3 + difficulty; i++) {
    const pos: Vec3Tuple = [round2((rng.next() - 0.5) * 10), 1.1, round2(-20 + i * 9)];
    const name = `DataShard_${i + 1}`;
    entities.push({
      name,
      kind: 'cone',
      position: pos,
      scale: [0.6, 1.1, 0.6],
      material: { color: '#38bdf8', emissive: '#38bdf8', emissiveIntensity: 1.4 },
      behavior: { type: 'float', amplitude: 0.3, frequency: 3.2, spinSpeed: 2.0 },
      tags: ['collectible', 'floating'],
    });
    collectibles.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'collectible' });
  }

  // Orbiting Security Drones
  const hazards: Array<{ name: string; position: Vec3Tuple }> = [];
  for (let i = 0; i < difficulty + 1; i++) {
    const zCenter = -12 + i * 12;
    const pos: Vec3Tuple = [3.5, 2.2, zCenter];
    const name = `SecDrone_${i + 1}`;
    entities.push({
      name,
      kind: 'sphere',
      position: pos,
      scale: [0.9, 0.9, 0.9],
      material: { color: '#1e293b', emissive: '#ef4444', emissiveIntensity: 1.5, metalness: 0.8 },
      behavior: { type: 'orbit', center: [0, 2.2, zCenter], radius: 4.0, speed: 1.1 + difficulty * 0.4, height: 2.2 },
      tags: ['enemy', 'hazard', 'flying'],
    });
    hazards.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'hazard' });
  }

  const exitPos: Vec3Tuple = [0, 1.8, -26];
  entities.push({
    name: 'UplinkPortal',
    kind: 'torus',
    position: exitPos,
    scale: [2.4, 2.4, 2.4],
    material: { color: '#a855f7', emissive: '#c084fc', emissiveIntensity: 1.8 },
    behavior: { type: 'spin', axis: 'z', speed: 1.4 },
    tags: ['exit', 'floating'],
  });
  objectives.push({ name: 'UplinkPortal', position: exitPos, kind: 'exit' });

  return {
    archetype: 'cyberpunk_alley',
    seed,
    spawnPoint: [0, 1, 24],
    objectives,
    blueprint: {
      version: BLUEPRINT_FORMAT_VERSION,
      name: `CyberpunkAlley_${seed}`,
      description: 'Rain-slicked neon canyon with holographic signs, megabuildings, data shards, and orbiting security drones.',
      atmosphere: { preset: 'cauldron_lake_night', fogColor: '#111024', fogDensity: 0.02, exposure: 1.25 },
      camera: { position: [0, 6.5, 32], target: [0, 3, -6], fov: 65, mode: 'orbit' },
      entities,
    },
    rules: makeRulesForObjectives(collectibles, 'UplinkPortal', hazards),
  };
}

function buildSciFiArena(seed: string, density: number, difficulty: number): GeneratedWorld {
  const rng = createPrng(`sci_fi_arena:${seed}`);
  const entities: BlueprintNode[] = [];
  const objectives: GeneratedWorld['objectives'] = [];

  entities.push({
    name: 'ArenaDeck',
    kind: 'cylinder',
    position: [0, -0.25, 0],
    scale: [36, 0.5, 36],
    material: { color: '#1e293b', roughness: 0.35, metalness: 0.5 },
    tags: ['terrain'],
  });

  // Central Reactor Core
  entities.push({
    name: 'ReactorCore',
    kind: 'torus',
    position: [0, 3.2, 0],
    scale: [3.2, 3.2, 3.2],
    material: { color: '#0ea5e9', emissive: '#38bdf8', emissiveIntensity: 1.8, metalness: 0.7 },
    behavior: { type: 'spin', axis: 'y', speed: 1.2 },
    tags: ['decor', 'floating'],
  });
  entities.push({
    name: 'CoreLight',
    kind: 'point_light',
    position: [0, 4.0, 0],
    light: { color: '#38bdf8', intensity: 45, distance: 35 },
    behavior: { type: 'pulse', min: 25, max: 55, speed: 2.2 },
    tags: ['light-source'],
  });

  // Symmetrical Pillars
  const pillarCount = Math.max(4, Math.round(6 * density));
  for (let i = 0; i < pillarCount; i++) {
    const angle = (i / pillarCount) * Math.PI * 2;
    const radius = 11;
    entities.push({
      name: `ArenaPillar_${i}`,
      kind: 'cylinder',
      position: [round2(Math.cos(angle) * radius), 3.0, round2(Math.sin(angle) * radius)],
      scale: [1.6, 6.0, 1.6],
      material: { color: '#475569', roughness: 0.4, metalness: 0.65 },
      tags: ['pillar'],
    });
  }

  // Energy Orbs
  const collectibles: Array<{ name: string; position: Vec3Tuple }> = [];
  const orbCount = 4;
  for (let i = 0; i < orbCount; i++) {
    const angle = (i / orbCount) * Math.PI * 2 + Math.PI / 4;
    const pos: Vec3Tuple = [round2(Math.cos(angle) * 7.5), 1.2, round2(Math.sin(angle) * 7.5)];
    const name = `EnergyOrb_${i + 1}`;
    entities.push({
      name,
      kind: 'sphere',
      position: pos,
      scale: [0.8, 0.8, 0.8],
      material: { color: '#22c55e', emissive: '#4ade80', emissiveIntensity: 1.5 },
      behavior: { type: 'float', amplitude: 0.35, frequency: 2.5, spinSpeed: 1.5 },
      tags: ['collectible', 'floating'],
    });
    collectibles.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'collectible' });
  }

  // Sweeping Sentinel Drones
  const hazards: Array<{ name: string; position: Vec3Tuple }> = [];
  for (let i = 0; i < difficulty + 1; i++) {
    const r = 6 + i * 3 + rng.next() * 1.5;
    const name = `ArenaSentinel_${i + 1}`;
    const pos: Vec3Tuple = [round2(r), 1.6, 0];
    entities.push({
      name,
      kind: 'capsule',
      position: pos,
      scale: [0.9, 1.3, 0.9],
      material: { color: '#334155', emissive: '#f43f5e', emissiveIntensity: 1.3, metalness: 0.8 },
      behavior: { type: 'orbit', center: [0, 1.6, 0], radius: round2(r), speed: (i % 2 === 0 ? 1 : -1) * (0.9 + difficulty * 0.3), height: 1.6 },
      tags: ['enemy', 'hazard', 'flying'],
    });
    hazards.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'hazard' });
  }

  return {
    archetype: 'sci_fi_arena',
    seed,
    spawnPoint: [0, 1, 14],
    objectives,
    blueprint: {
      version: BLUEPRINT_FORMAT_VERSION,
      name: `SciFiArena_${seed}`,
      description: 'Symmetrical futuristic combat deck with a pulsing reactor core, perimeter pillars, energy orbs, and sentinel drones.',
      atmosphere: { preset: 'american_nightmare_desert', fogDensity: 0.01, exposure: 1.15 },
      camera: { position: [0, 14, 24], target: [0, 2, 0], fov: 58, mode: 'orbit' },
      entities,
    },
    rules: makeRulesForObjectives(collectibles, 'ReactorCore', hazards),
  };
}

function buildHorrorDungeon(seed: string, density: number, difficulty: number): GeneratedWorld {
  const rng = createPrng(`horror_dungeon:${seed}`);
  const entities: BlueprintNode[] = [];
  const objectives: GeneratedWorld['objectives'] = [];

  entities.push({
    name: 'DungeonFloor',
    kind: 'box',
    position: [0, -0.15, 0],
    scale: [30, 0.3, 30],
    material: { color: '#27272a', roughness: 0.92, metalness: 0.05 },
    tags: ['terrain'],
  });

  // Outer perimeter walls
  const walls: Array<{ name: string; pos: Vec3Tuple; scale: Vec3Tuple }> = [
    { name: 'NorthWall', pos: [0, 2.5, -15], scale: [30, 5, 1] },
    { name: 'SouthWall', pos: [0, 2.5, 15], scale: [30, 5, 1] },
    { name: 'WestWall', pos: [-15, 2.5, 0], scale: [1, 5, 29] },
    { name: 'EastWall', pos: [15, 2.5, 0], scale: [1, 5, 29] },
  ];
  for (const w of walls) {
    entities.push({
      name: w.name,
      kind: 'box',
      position: w.pos,
      scale: w.scale,
      material: { color: '#3f3f46', roughness: 0.9 },
      tags: ['wall'],
    });
  }

  // Interior stone pillars & flickering torches
  const torchCoords: Vec3Tuple[] = [
    [-8, 3, -8],
    [8, 3, -8],
    [-8, 3, 8],
    [8, 3, 8],
  ];
  torchCoords.forEach((tc, idx) => {
    entities.push({
      name: `DungeonPillar_${idx}`,
      kind: 'box',
      position: [tc[0], 2.5, tc[2]],
      scale: [2, 5, 2],
      material: { color: '#52525b', roughness: 0.88 },
      tags: ['pillar'],
    });
    entities.push({
      name: `WallTorch_${idx}`,
      kind: 'point_light',
      position: [tc[0] * 0.78, 3.2, tc[2] * 0.78],
      light: { color: '#ff7b29', intensity: 24, distance: 18 },
      behavior: { type: 'flicker', speed: 11 + idx * 2, amount: 7, phase: idx },
      tags: ['light-source'],
    });
  });

  // Relics
  const collectibles: Array<{ name: string; position: Vec3Tuple }> = [];
  const relicCount = Math.max(3, Math.round(3 * density));
  for (let i = 0; i < relicCount; i++) {
    const pos: Vec3Tuple = [round2((rng.next() - 0.5) * 18), 1.0, round2((rng.next() - 0.5) * 18)];
    const name = `AncientRelic_${i + 1}`;
    entities.push({
      name,
      kind: 'torus',
      position: pos,
      scale: [0.7, 0.7, 0.7],
      material: { color: '#facc15', emissive: '#eab308', emissiveIntensity: 1.2, metalness: 0.85 },
      behavior: { type: 'float', amplitude: 0.25, frequency: 2.2, spinSpeed: 1.8 },
      tags: ['collectible', 'floating'],
    });
    collectibles.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'collectible' });
  }

  // Dungeon Wardens
  const hazards: Array<{ name: string; position: Vec3Tuple }> = [];
  for (let i = 0; i < difficulty; i++) {
    const zLine = -4 + i * 5;
    const pos: Vec3Tuple = [-5, 1.1, zLine];
    const name = `DungeonWarden_${i + 1}`;
    entities.push({
      name,
      kind: 'capsule',
      position: pos,
      scale: [1.0, 1.6, 1.0],
      material: { color: '#18181b', emissive: '#b91c1c', emissiveIntensity: 0.9 },
      behavior: {
        type: 'patrol',
        waypoints: [
          [-5, 1.1, zLine],
          [5, 1.1, zLine],
        ],
        speed: 2.0 + difficulty * 0.7,
        loop: false,
      },
      tags: ['enemy', 'hazard'],
    });
    hazards.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'hazard' });
  }

  entities.push({
    name: 'SanctumAltar',
    kind: 'box',
    position: [0, 0.8, -11],
    scale: [3, 1.6, 1.8],
    material: { color: '#71717a', emissive: '#38bdf8', emissiveIntensity: 0.5 },
    tags: ['exit'],
  });

  return {
    archetype: 'horror_dungeon',
    seed,
    spawnPoint: [0, 1, 11],
    objectives,
    blueprint: {
      version: BLUEPRINT_FORMAT_VERSION,
      name: `HorrorDungeon_${seed}`,
      description: 'Torchlit stone chamber with flickering sconces, ancient relics, and patrolling wardens.',
      atmosphere: { preset: 'cauldron_lake_night', fogColor: '#0c0a09', fogDensity: 0.032, exposure: 1.15 },
      camera: { position: [0, 12, 19], target: [0, 1.5, -2], fov: 60, mode: 'orbit' },
      entities,
    },
    rules: makeRulesForObjectives(collectibles, 'SanctumAltar', hazards),
  };
}

function buildForestOutpost(seed: string, density: number, difficulty: number): GeneratedWorld {
  const rng = createPrng(`forest_outpost:${seed}`);
  const entities: BlueprintNode[] = [];
  const objectives: GeneratedWorld['objectives'] = [];

  entities.push({
    name: 'ForestGround',
    kind: 'box',
    position: [0, -0.15, 0],
    scale: [60, 0.3, 60],
    material: { color: '#1b261d', roughness: 0.95 },
    tags: ['terrain'],
  });

  // Safe Haven Cabin
  entities.push({
    name: 'OutpostCabin',
    kind: 'group',
    position: [-6, 0, -6],
    rotation: [0, 0.35, 0],
    tags: ['building'],
    children: [
      { name: 'CabinWalls', kind: 'box', position: [0, 1.7, 0], scale: [6, 3.4, 4.6], material: { color: '#4a3222', roughness: 0.88 } },
      { name: 'CabinRoof', kind: 'cone', position: [0, 4.4, 0], scale: [5.2, 2.2, 5.2], rotation: [0, Math.PI / 4, 0], material: { color: '#27272a', roughness: 0.8 } },
    ],
  });

  // Campfire + Flickering Warm Light
  entities.push({
    name: 'CampfireLight',
    kind: 'point_light',
    position: [0, 1.4, 0],
    light: { color: '#ff8a3d', intensity: 32, distance: 24 },
    behavior: { type: 'flicker', speed: 13, amount: 9 },
    tags: ['light-source'],
  });

  // Perimeter pines
  const treeCount = Math.round(16 * density);
  for (let i = 0; i < treeCount; i++) {
    const angle = (i / treeCount) * Math.PI * 2 + rng.next() * 0.2;
    const dist = 14 + rng.next() * 10;
    const h = round2(5.5 + rng.next() * 4.5);
    entities.push({
      name: `OutpostPine_${i}`,
      kind: 'group',
      position: [round2(Math.cos(angle) * dist), 0, round2(Math.sin(angle) * dist)],
      tags: ['foliage'],
      children: [
        { name: 'Trunk', kind: 'cylinder', position: [0, 1.3, 0], scale: [0.5, 2.6, 0.5], material: { color: '#3b2416', roughness: 0.92 } },
        { name: 'Foliage', kind: 'cone', position: [0, 2.4 + h * 0.45, 0], scale: [2.8, h, 2.8], material: { color: '#143022', roughness: 0.85 } },
      ],
    });
  }

  // Manuscript Pages (Alan Wake homage!)
  const collectibles: Array<{ name: string; position: Vec3Tuple }> = [];
  for (let i = 0; i < 4; i++) {
    const angle = (i / 4) * Math.PI * 2 + 0.5;
    const pos: Vec3Tuple = [round2(Math.cos(angle) * 9), 1.0, round2(Math.sin(angle) * 9)];
    const name = `ManuscriptPage_${i + 1}`;
    entities.push({
      name,
      kind: 'plane',
      position: pos,
      scale: [0.7, 0.95, 0.1],
      material: { color: '#fef3c7', emissive: '#fde68a', emissiveIntensity: 1.3, doubleSided: true },
      behavior: { type: 'float', amplitude: 0.3, frequency: 2.4, spinSpeed: 1.5 },
      tags: ['collectible', 'floating'],
    });
    collectibles.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'collectible' });
  }

  const hazards: Array<{ name: string; position: Vec3Tuple }> = [];
  for (let i = 0; i < difficulty; i++) {
    const name = `TakenProwler_${i + 1}`;
    const pos: Vec3Tuple = [8, 1.0, -8 + i * 8];
    entities.push({
      name,
      kind: 'capsule',
      position: pos,
      scale: [0.85, 1.5, 0.85],
      material: { color: '#09090b', emissive: '#7f1d1d', emissiveIntensity: 0.8 },
      behavior: {
        type: 'orbit',
        center: [0, 1.0, 0],
        radius: 10.5 + i * 2,
        speed: 0.55 + difficulty * 0.25,
        height: 1.0,
      },
      tags: ['enemy', 'hazard'],
    });
    hazards.push({ name, position: pos });
    objectives.push({ name, position: pos, kind: 'hazard' });
  }

  return {
    archetype: 'forest_outpost',
    seed,
    spawnPoint: [0, 1, 8],
    objectives,
    blueprint: {
      version: BLUEPRINT_FORMAT_VERSION,
      name: `ForestOutpost_${seed}`,
      description: 'Misty Bright Falls pine clearing with a safe-haven cabin, flickering campfire, glowing manuscript pages, and prowlers.',
      atmosphere: { preset: 'bright_falls_dusk', fogDensity: 0.02, exposure: 1.15 },
      camera: { position: [12, 7, 16], target: [-1, 2, -1], fov: 60, mode: 'orbit' },
      entities,
    },
    rules: makeRulesForObjectives(collectibles, 'OutpostCabin', hazards),
  };
}

export const WORLD_ARCHETYPES: readonly WorldArchetype[] = [
  'haunted_highway',
  'cyberpunk_alley',
  'horror_dungeon',
  'sci_fi_arena',
  'forest_outpost',
] as const;

/**
 * Deterministically synthesizes a complete, playable 3D world (SceneBlueprint + GameRulesConfig + objectives)
 * from a single archetype and seed — ready for immediate Studio rendering, spatial audit, or HTML export.
 */
export function generateProceduralWorld(options: ProceduralWorldOptions): GeneratedWorld {
  const seed = String(options.seed ?? 'dumal-001');
  const density = Math.max(0.5, Math.min(2.0, options.density ?? 1.0));
  const difficulty = options.difficulty ?? 2;

  switch (options.archetype) {
    case 'haunted_highway':
      return buildHauntedHighway(seed, density, difficulty);
    case 'cyberpunk_alley':
      return buildCyberpunkAlley(seed, density, difficulty);
    case 'horror_dungeon':
      return buildHorrorDungeon(seed, density, difficulty);
    case 'sci_fi_arena':
      return buildSciFiArena(seed, density, difficulty);
    case 'forest_outpost':
      return buildForestOutpost(seed, density, difficulty);
  }
}

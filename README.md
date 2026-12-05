# DuMalEngine v0.2.0 (Beta) — Unified 2D + 3D Action-Horror & Open-World Engine

[![Build & Test DuMalEngine](https://github.com/cassiomc1/DuMalEngine/actions/workflows/main.yml/badge.svg?branch=master)](https://github.com/cassiomc1/DuMalEngine/actions/workflows/main.yml)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)
[![Status: Beta](https://img.shields.io/badge/status-beta-yellow.svg)](#status-beta)

![DuMalEngine hero banner: the DuMalEngine Studio rendering a rainy Route 66 night scene with a selected entity and an "MCP bridge live" badge, a 2D SDK pixel-art sample, an MCP agent driving the scene, a Colab H100 path-tracer card, the 15 subsystems of the dumalengine package, and the four pillars: Web SDK & Studio, native C++20 core, MCP server and Colab H100 renderer](screenshots/dumalengine-hero.png)

**DuMalEngine v0.2.0** unifies **fifteen specialized game, graphics and tooling subsystems** into a single cohesive hybrid architecture — combining a **Three.js / TypeScript Web SDK & Interactive 3D Studio (`web/`)**, a **Native C++20 / Northlight Core & Asset Pipeline (`src/`, `tools/`)**, a **Google Colab NVIDIA H100 Path-Tracing Backend (`colab-renderer/`)**, and a **Model Context Protocol (MCP) Server (`mcp-server/`)** for live AI agent control.

## Status: Beta

DuMalEngine is **pre-1.0 beta**: the web SDK and MCP server ship as `0.2.0-beta.1`, every surface builds and is tested on each push, but the public contracts are still moving.

- **What beta means here** — the `dumalengine` exports, the binary asset formats (`BINMSH`, `TEX`) and the Studio ⇄ MCP bridge protocol (`ws://127.0.0.1:4173/ws/studio`) can change in any minor release, with no migration tooling. Pin a tag or an exact package version if you depend on them.
- **Covered by CI** — Web SDK & Studio (typecheck, Vitest, app and SDK builds), MCP server (typecheck + tests), Colab renderer (pytest) and the native C++20 core (`ctest` on Linux GCC, Linux Clang, Windows MSVC, macOS ARM64 Clang).
- **Least exercised** — native loaders against real shipped assets, the Colab H100 backend (needs a live GPU tunnel to run at all), and the newer 2D SDK tooling in Studio.
- **Not intended for** — shipping production titles or unattended hosts. The Studio bridge authenticates with a local token and only accepts local origins, but nothing here is hardened against hostile input beyond that.

---

## Architecture — 24 Subsystems Unified into One (`dumalengine`)

| # | Unified Subsystem | Origins & Inspiration | Key Exports (`dumalengine`) |
| --- | --- | --- | --- |
| **1** | **Northlight / OpenAWE Core & Binary Loaders** | [OpenAWE](https://github.com/OpenAWE-Project/OpenAWE) / Remedy Alan Wake | `DuMalEngine`, `EntityWorld`, `AtmosphereSystem`, `FreeCameraController`, `FlashlightSystem`, `BINMSHLoader`, `TEXLoader`, `AssetLoader` |
| **2** | **DuMal Cinematic & Wet Weather Graphics** | Nocturnal highway PBR, optical halation & vehicle VFX | `GRAPHICS_PRESETS`, `DuMalCinematicShader`, `createCinematicPass`, `createWetRoadMaterial`, `updateWetRoadMaterial`, `createVolumetricHeadlights`, `createHarriesFlashlightRig`, `createWetTireSpray`, `createExhaustSmokeSystem`, `createRealisticDustSystem`, `createLightningShadowRig` |
| **3** | **BloodFX + Day 136 Arterial Fluid Gore & Ballistics** | `knowercoder/BloodFX` + Connor GameDev Day 136 fluid shaders | `ImpactFXSystem`, `createBloodDecalTextures`, `createBloodBurstSheetTex`, `createFluidBurstMaterial`, `patchBloodStainMaterial` |
| **4** | **REDox Zero-GC Survival State & Token Engine** | `CAPCOM-TD-OSS/REDox` flat typed-array state buffers | `REDoxStateBuffer`, `RE_STATE`, `RE_TOKEN`, `getHealthCondition` |
| **5** | **Character-Clips Skeletal Rig, Analytic IK & Survival Collision** | `luccacerfz/character-clips` + `OpenResident` / `reevengi` | `indexSkeletonBones`, `solveTwoBoneIK`, `resolveOBBSlide`, `resolveWorldColliders2D`, `CLASSIC_CAMERA_ZONES` |
| **6** | **OpenRW World AI, Infected FSM, Ragdoll & 3D Pickups** | `rwengine/openrw` CharacterController FSM & world pickups | `NightmareEnemyManager`, `ENEMY_FSM`, `PickupManager`, `PICKUP_STYLES`, `OpenRWDebugOverlay` |
| **7** | **The-Forge `GPUCfg` Device Tiers & Quality Director** | [ConfettiFX/The-Forge](https://github.com/ConfettiFX/The-Forge) GPU configuration, dynamic resolution | `classifyDevice`, `QUALITY_BY_TIER`, `resolveQuality`, `QualityDirector`, `applyQuality`, `applyShadowQuality` |
| **8** | **The-Forge `ResourceLoader` Budgeted Async Streaming** | The-Forge `addResource` / `SyncToken` / staging budget | `StreamingLoader`, `StreamingCancelledError` |
| **9** | **Blockbench Keyframe Timeline, Interpolation & Bezier Easing** | [JannisX11/blockbench](https://github.com/JannisX11/blockbench) animation timeline | `KeyframeTimeline`, `NumberTrack`, `VectorTrack`, `QuaternionTrack`, `cubicBezierEasing`, `EASINGS` |
| **10** | **LBA2 Isometric World, A* Tile Navigation & Trigger Zones** | [2point21/lba2-classic](https://github.com/2point21/lba2-classic) + [LBALab community fork](https://github.com/LBALab/lba2-classic-community) | `IsoProjection`, `sortIsoDepth`, `findPath`, `lineOfSight`, `ZoneTracker` |
| **11** | **Deterministic Playtest Record & Replay** | [WhiteTowerAI/ohmygame](https://github.com/WhiteTowerAI/ohmygame) agent playtesting | `PlaytestRecorder`, `replayPlaytest`, `createInput2DHarness`, `digestState` |
| **12** | **REDRIVER2 Incremental Navigation Field (Cop Pathfinder)** | [OpenDriver2/REDRIVER2](https://github.com/OpenDriver2/REDRIVER2) `pathfind.c` | `NavigationField` |
| **13** | **REDRIVER2 Felony Rating & Pursuit Dispatch** | [OpenDriver2/REDRIVER2](https://github.com/OpenDriver2/REDRIVER2) `felony.c` | `FelonySystem`, `FELONY`, `FELONY_LIMITS`, `FELONY_RULES`, `FELONY_SCALE`, `FELONY_KINDS` |
| **14** | **MicropolisCore Block Maps & District Survey** | [SimHacker/MicropolisCore](https://github.com/SimHacker/MicropolisCore) `map_type.h` / `scan.cpp` | `BlockMap`, `DistrictSurvey`, `DISTRICT_POLLUTION` |
| **15** | **OpenStrike Weapon Table, Fire Timing & Hit Damage** | [pocket-nexus/openstrike](https://github.com/pocket-nexus/openstrike) `src/config.ts` / `src/weapons.ts` | `Arsenal`, `WEAPONS`, `WEAPON_LOADOUT`, `WEAPON_ZONES`, `damageAt`, `resolveHit` |
| **16** | **Declarative Scene Blueprints & Transactional History** | AI-first JSON level/prefab compiler & undo/checkpoint stack | `applySceneBlueprint`, `exportSceneBlueprint`, `SceneHistory`, `BLUEPRINT_FORMAT_VERSION` |
| **17** | **Spatial Oracle & Automated Scene QA Auditor** | 3D raycasting, line-of-sight, ground snapping & overlap/float detection | `raycastWorld`, `queryNearby`, `hasLineOfSight`, `snapEntityToGround`, `auditScene` |
| **18** | **Typed EventBus & Event History** | Strongly-typed pub/sub bus with bounded event log | `EventBus` |
| **19** | **Declarative Game Rules & Trigger Engine** | Zero-eval JSON proximity, timer, event & threshold rules with win/lose states | `GameRulesEngine` |
| **20** | **Procedural Web Audio Synthesizer** | Headless-safe real-time SFX presets & custom Web Audio synth patches | `ProceduralAudio`, `SFX_PRESETS` |
| **21** | **Seeded Procedural World & Archetype Generator** | One-shot playable 3D worlds (`haunted_highway`, `cyberpunk_alley`, `horror_dungeon`, `sci_fi_arena`, `forest_outpost`) | `generateProceduralWorld`, `WORLD_ARCHETYPES` |
| **22** | **Autonomous NPC Brain (Behavior Tree + 3D Perception)** | Vision cone + raycast occlusion, hearing, alert memory & composable JSON BT nodes | `NPCBrain`, `createGuardBrain`, `createStalkerBrain`, `createCompanionBrain` |
| **23** | **Cinematic Camera Director & Multi-Shot Sequencer** | Declarative `dolly`, `orbit_shot`, `handheld`, `static_cut` & Vertigo `dolly_zoom` | `CinematicDirector` |
| **24** | **Standalone Playable HTML5 3D Game Exporter** | Zero-build single-file playable Three.js game compiler (WASD, mouse-look, HUD, SFX) | `exportPlayableHtmlGame` |

Plus remote GPU & AI agent bridges:
- **Google Colab NVIDIA H100 (80GB HBM3) Path-Tracing Adapter**: `ColabH100Adapter`, `serializeDuMalScene`, `createDuMalRuntimeBridge`
- **Live MCP Agent Bridge**: `AgentBridgeClient` + `mcp-server/` (`ws://127.0.0.1:4173/ws/studio`)

---

## Key Improvements in v0.2.0

- **Zero-GC Hot Loops**: Pre-allocated scratch vectors/quaternions across `ImpactFXSystem`, `NightmareEnemyManager`, `FlashlightSystem`, and `solveTwoBoneIK`, paired with `REDoxStateBuffer` (`Float32Array` + `Int32Array`).
- **Idle-Smart GPU Particle Buffers**: `createWetTireSpray`, `createExhaustSmokeSystem`, `createRealisticDustSystem`, and `ImpactFXSystem` track active particles and skip redundant `BufferAttribute.needsUpdate` uploads when idle.
- **Headless / SSR / Vitest Safe**: Every procedural texture generator (`BloodFX`, `ImpactFXSystem`, `CinematicGraphics`) includes automatic `THREE.DataTexture` fallbacks when `document` is unavailable so full automated test suites run in Node in `< 500ms`.
- **Decoupled World AI & Pickups**: `NightmareEnemyManager` accepts injectable skeletal glTF template providers (`getTemplate`) and supports hitscan head/body criticals, close-range personal-space circle separation (zero spin), vehicle roadkill ballistic ragdolls, and **360° melee head-explosions** with 24 tumbling 3D skull/flesh gibs and pulsing arterial neck spurts.
- **District Analytics & Weapon Rules**: `BlockMap`/`DistrictSurvey` keep Micropolis' 1/2/4/8-cell layers, blur passes and hot spots (land value, crime, pollution, station coverage) in typed arrays; `Arsenal` times shots inside a frame, so the rate of fire is the table's at any frame rate, and `resolveHit()`/`damageAt()` price every hit by zone and falloff.
- **Shared AI Navigation & Pursuit**: `NavigationField` spreads one budgeted cost field per district (aged by how far its target moved, so it re-routes with no per-agent search), and `FelonySystem` keeps Driver 2's rate-limited crime reports, silence windows and pursuit/roadblock thresholds, driven by a seeded random source so a playtest replays identically.
- **Cross-Version Three.js Compatibility**: Clean ESM + UMD + `.d.ts` library bundle (`peerDependencies: three >= 0.160.0`, tested up to `three@0.180+`) with Apple Metal-safe GLSL (`smoothstep` strict edge ordering).

---

## Quick Start — Three.js Studio & Unified Web SDK (`web/`)

Requires **Node.js >= 20**.

```bash
cd web
npm install
npm run dev
```

Build the reusable ESM/UMD + TypeScript declarations SDK (`web/dist-lib/`):

```bash
cd web
npm run typecheck
npm test
npm run build:lib
```

### Example: Using the Unified SDK in a Game (e.g. *Route 66 — Infinite Nightmare*)

```ts
import * as THREE from 'three';
import {
  GRAPHICS_PRESETS,
  createCinematicPass,
  createWetRoadMaterial,
  createVolumetricHeadlights,
  createHarriesFlashlightRig,
  ImpactFXSystem,
  NightmareEnemyManager,
  PickupManager,
  REDoxStateBuffer,
  RE_STATE,
  indexSkeletonBones,
  solveTwoBoneIK,
  resolveOBBSlide,
} from 'dumalengine';

const scene = new THREE.Scene();
const state = new REDoxStateBuffer();
state.syncHealth(100);

// 1. Cinematic post-processing & wet puddle asphalt
const cinematicPass = createCinematicPass();
const roadMat = createWetRoadMaterial({}, 0x222428);

// 2. Arterial fluid gore, ballistics & OpenRW Infected FSM + 3D survival pickups
const impactFx = new ImpactFXSystem(scene);
const enemies = new NightmareEnemyManager(scene, impactFx, {
  maxEnemies: 1,
  getTemplate: () => loadedZombieTemplate,
});
const pickups = new PickupManager(scene, { roadX: (s) => Math.sin(s * 0.002) * 18 });

// 3. Handheld Harries tactical flashlight + Two-Bone Analytic Limb IK
const flashlight = createHarriesFlashlightRig();
const bones = indexSkeletonBones(playerModel);
solveTwoBoneIK(
  playerGroup,
  bones['mixamorig:RightArm'],
  bones['mixamorig:RightForeArm'],
  bones['mixamorig:RightHand'],
  gripTargetLocal,
  elbowPoleLocal,
  1.0
);
```

### 2D Engine — Sprites, Tilemaps, Physics, Input & Game Loop

The same SDK ships a complete 2D subsystem (`web/src/engine/2d/`, exported from `dumalengine`). It runs on any existing `THREE.WebGLRenderer`, so a 2D mode can share the GL context of a 3D `DuMalEngine` (the Studio's **2D Sample** button does exactly that). Press it to play *Route 66 — Night Run* (`web/src/samples/Route66NightRun.ts`), a small platformer built with every subsystem: ASCII tilemap, one-way guardrail platforms, coyote-time jumping, pickups with seeded particle bursts, deterministic star field, parallax, camera shake, gamepad (buttons + left stick) and touch joystick + jump/down buttons.

```ts
import * as THREE from 'three';
import {
  Game2D, Tilemap2D, TileCollider, createBody, stepBody, TextureAtlas,
  Sprite2D, SpriteAnimation, Animator2D, Text2D, PixelCanvas,
} from 'dumalengine';

class Platformer extends Game2D {
  private map!: Tilemap2D;
  private collider!: TileCollider;

  constructor(renderer: THREE.WebGLRenderer) {
    // Design resolution + scale mode: 'expand' shows extra world on wide/tall screens,
    // 'letterbox' keeps the exact framing with black bars, 'stretch' fills and distorts.
    super(renderer, { designWidth: 320, designHeight: 180, scaleMode: 'expand' });
  }

  protected create(): void {
    const tileset = new PixelCanvas(48, 16).toTexture();
    const atlas = TextureAtlas.fromGrid(tileset, { frameWidth: 16, frameHeight: 16 });
    const { map, markers } = Tilemap2D.fromAscii(
      ['  P      F   ',
       '#####   #####',
       'DDDDD   DDDD'],
      { '#': 1, D: 2, F: 3 },
      { tileset, frames: atlas.frames, solid: [1, 2] },
    );
    this.map = map;
    this.collider = new TileCollider(map);
    this.input.bind('jump', 'Space').bind('left', 'ArrowLeft').bind('right', 'ArrowRight');
  }

  protected update(dt: number): void {
    // Read input, move bodies with sub-stepped AABB collision against the tilemap
    const body = createBody(32, 48, 10, 22);
    body.vx = this.input.axisX('left', 'right') * 120;
    stepBody(this.collider, body, dt);            // gravity + collisions, fixed 1/60 s step
  }

  protected draw(): void {
    this.map.draw(this.sprites, this.camera, 0);  // culled, batched by texture
    // any Sprite2D.draw(this.sprites) — the loop batches, sorts and uploads once per frame
  }
}

const game = new Platformer(engine.renderer);     // or any THREE.WebGLRenderer
game.start();                                      // fixed-timestep loop, resize, touch layer
```

**Deterministic randomness.** Use `createPrng(seed)` (not `Math.random`) for anything that affects gameplay: the same seed produces the same sequence on every platform, `prng.fork('loot')` derives an independent stream per system, and `PRNG_ALGORITHM_VERSION` can be saved with replays.

```ts
import { createPrng, PRNG_ALGORITHM_VERSION } from 'dumalengine';

const rng = createPrng('route66/level-1');           // string seeds are hashed
const loot = rng.fork('loot');                       // own stream, does not advance `rng`
const count = loot.int(3, 6);                        // 3..5
```

**Loop and input defaults.** The fixed-step loop (1/60 s) runs at most 5 steps per frame and keeps at most one step of debt after a long frame, so a stall never causes a catch-up spiral; `game.getStats().slowFrames` counts capped frames. Keys are released when the page is hidden or the window loses focus, and typing in a form field does not trigger game actions. `Game2D` options: `maxPixelRatio` (default 2, caps device pixel ratio on high-DPI phones), `reducedMotion` (default follows `prefers-reduced-motion`, disables camera shake), `accessibleStatus` (default on: `setStatus()` text is announced to screen readers through a live region).

```ts
const game = new Platformer(renderer, { designWidth: 320, designHeight: 180, maxPixelRatio: 1.5 });
this.input.bindGamepad('jump', 0).bindGamepad('restart', 3);   // A / Y on a standard gamepad
this.setStatus('Fuel collected: 3 of 6.');                      // HUD + screen readers
```

| Module | What it does |
| --- | --- |
| `SpriteBatcher` | Immediate-mode sprite batching: sorted by `(layer, z, order)`, one draw call per texture run, zero per-frame allocations |
| `TextureAtlas` / `PixelCanvas` | Grid/JSON (TexturePacker, Aseprite) atlases; procedural pixel art → `DataTexture` (nearest, sRGB-free pipeline) |
| `Sprite2D` / `SpriteAnimation` / `Animator2D` | Transforms, tint, flip, anchors, frame animation clips |
| `Camera2D` | Letterbox / expand / stretch scaling, zoom, follow smoothing, clamp, shake (can be disabled for reduced motion), screen ↔ world |
| `Tilemap2D` | ASCII authoring with markers, solid / one-way tiles, culled rendering |
| `Physics2D` | Sub-stepped AABB vs tilemap (step ≤ half a tile), gravity, one-way platforms |
| `Input2D` | Keyboard actions (`KeyboardEvent.code`), gamepad buttons + left stick, pointer + world coordinates, virtual joystick, touch buttons with safe-area insets |
| `Random` | Seeded PRNG (`createPrng`, `fork`, `int`, `pick`) for reproducible generation |
| `Text2D` | Cached canvas text as batched sprites |
| `Game2D` | Fixed-timestep loop (1/60 s, capped catch-up + slow-frame counter), DPR cap, reduced motion, status live region, viewport + clear color, headless-safe |

### Imported Systems — Device Tiers, Streaming, Keyframes, Iso Grid, Playtest Replay, Navigation Field, Pursuit Rating, District Survey & Weapon Rules

Nine subsystems were re-implemented from the published techniques of the projects listed above (no upstream source copied): The-Forge's `GPUCfg` and `ResourceLoader`, Blockbench's animation timeline, LBA2's isometric world, OhMyGame's agent playtesting, Driver 2's cop pathfinder and felony rating ([REDRIVER2](https://github.com/OpenDriver2/REDRIVER2)), Micropolis' block maps and district scan ([MicropolisCore](https://github.com/SimHacker/MicropolisCore)), and OpenStrike's weapon table ([openstrike](https://github.com/pocket-nexus/openstrike)).

**Device tiers & adaptive quality** — classify the device once, then shed resolution before shedding a tier.

```ts
import { classifyDevice, readDeviceSignals, resolveQuality, QualityDirector, applyQuality } from 'dumalengine';

const profile = classifyDevice(readDeviceSignals(engine.renderer));   // 'low' | 'mid' | 'high' | 'ultra'
const director = new QualityDirector(resolveQuality(profile.tier));
applyQuality(engine.renderer, director.settings);

engine.onStats(({ frameTimeMs }) => {
  if (director.recordFrame(frameTimeMs)) applyQuality(engine.renderer, director.settings);
});
```

**Budgeted streaming** — queue work, spend a fixed cost per frame, wait on a token instead of a global "all done".

```ts
import { StreamingLoader } from 'dumalengine';

const loader = new StreamingLoader({ budgetBytes: 4 * 1024 * 1024, maxConcurrent: 3 });
const token = loader.lastEnqueuedToken;
const zombie = loader.enqueue({ key: 'zombie', bytes: 2_000_000, priority: 10, load: () => loadGLTF('zombie.glb') });

loader.update();                              // once per frame
// later: if (loader.isTokenCompleted(token)) spawnEverything();
```

**Keyframe timeline with authored easing** — step, linear or Catmull-Rom per segment, CSS-style bezier curves, slerp for rotations.

```ts
import { KeyframeTimeline, cubicBezierEasing } from 'dumalengine';

const timeline = new KeyframeTimeline({ loop: 'pingpong' }).addVectorTrack('position', [
  { time: 0, value: [0, 2, 0], easing: cubicBezierEasing(0.34, 1.56, 0.64, 1) },
  { time: 1.5, value: [4, 2, 0], interpolation: 'catmullrom' },
  { time: 3, value: [0, 4, 2] },
]);

timeline.update(dt);
timeline.applyTo(flashlightRig);               // drives position / scale / quaternion tracks
```

**Isometric grid (LBA2)** — diamond projection, painter's order, A* without corner cutting, and enter/stay/exit zones.

```ts
import { IsoProjection, findPath, sortIsoDepth, ZoneTracker } from 'dumalengine';

const iso = new IsoProjection({ tileWidth: 64, tileHeight: 32, originX: 480, originY: 40 });
const found = findPath(collisionMap, heroTile, clickedTile);      // { path, cost, visited } | null
const drawOrder = sortIsoDepth(sprites, (s) => iso.depthKey(s.col, s.row, s.elevation));

const zones = new ZoneTracker().add({ id: 'exit', col: 12, row: 4, cols: 2, rows: 1, once: true });
for (const event of zones.update(actors)) trigger(event);
```

**Playtest record & replay** — deterministic runs an agent or CI can diff after a change.

```ts
import { PlaytestRecorder, replayPlaytest, createInput2DHarness } from 'dumalengine';

const recorder = new PlaytestRecorder(createInput2DHarness(game, game.input));
recorder.run(600);
const recording = recorder.toRecording();                          // JSON-safe [{ input, digest }]

const fresh = new Platformer(engine.renderer);
const result = replayPlaytest(createInput2DHarness(fresh, fresh.input), recording);
if (!result.ok) throw new Error(`diverged at frame ${result.divergedAt}`);
```

**Shared navigation field (REDRIVER2)** — one cost field per district, spread a few nodes a frame and read by every pursuer, instead of one search per agent (use `findPath()` when one exact route is wanted).

```ts
import { NavigationField } from 'dumalengine';

const field = new NavigationField({ cols: 200, rows: 200, cellSize: 4, expansionsPerFrame: 64 });
for (const wall of district.walls) field.setBlocked(wall.q, wall.r);    // static geometry, once
field.settle();                                                        // optional prebake

// every 1/60 s frame: follow the player, spread a few nodes, then let the pursuers read it
field.setTarget(player.position.x, player.position.z);
field.update();                                                        // { expanded, settled, restarted }

for (const cop of cops) {
  const heading = field.headingTo(cop.position.x, cop.position.z);     // null before setTarget()
  const cost = field.sample(cop.position.x, cop.position.z);           // road left to the target
  if (heading === null || cost === Infinity) cop.hold();
  else cop.steer(heading);
}
```

**Felony rating & pursuit (REDRIVER2)** — crimes are rate-limited reports with silence windows; the rating alone decides the chase and the roadblock.

```ts
import { FELONY, FelonySystem, createPrng } from 'dumalengine';

const prng = createPrng('route66/pursuit');                            // seeded: replays match
const felony = new FelonySystem({
  random: prng.next,
  onFirstOffence: (kind) => playCopLine(kind),
  onRoadblock: (delay) => spawnRoadblockAfter(delay),                  // frames
});

// once per 1/60 s fixed step
felony.witnesses = copsSeen.size > 0;                                  // crimes need a witness
felony.sustain(FELONY.WRONG_WAY, player.isGoingTheWrongWay());         // 24 frames before it counts
felony.sustain(FELONY.RECKLESS_DRIVING, car.isSliding());
felony.update();

if (hitSomething) felony.note(FELONY.VEHICLE_COLLISION);               // scale defaults to full
if (felony.pursued) dispatchChaseCars(felony.rating);                   // past 658
```

**District survey (MicropolisCore)** — declare what stands where once, then read the cheap layers a director needs: land value, crime, pollution and station coverage.

```ts
import { DistrictSurvey } from 'dumalengine';

const survey = new DistrictSurvey({ width: 120, height: 100, period: 8 });
survey.setCell(14, 12, { kind: 'residential', population: 4 });        // a house
survey.setCell(30, 20, { kind: 'power' });                              // a plant: 100 pollution
survey.setCell(31, 20, { kind: 'road' });                               // light traffic: 50
survey.addStation({ kind: 'police', x: 16, y: 12, radius: 6 });

const report = survey.update();                                        // null until its period is due
if (report) {
  const crime = survey.crimeAt(player.position.x / 8, player.position.z / 8);
  const darkness = 250 - survey.landValueAt(player.position.x / 8, player.position.z / 8);
  if (crime > 120) spawnProwlers(survey.report.crimeHotspot);
  setStreetLampFlicker(darkness);
  if (survey.policeCoverageAt(16, 12) === 0) callBackup();
}
```

**Weapon rules & hit damage (OpenStrike)** — shots are timed inside the frame, so the rate is the table's at any frame rate, and one formula prices every hit.

```ts
import { Arsenal, WEAPON_LOADOUT, resolveHit } from 'dumalengine';

const arsenal = new Arsenal({ random: () => prng.next() });             // seeded: replays match
const shots = arsenal.update(dt, input, stance);                        // shots that left during the frame

for (const shot of shots) {
  for (const pellet of shot.pellets) {
    const hit = castPellet(shot.off, pellet);                           // the game casts; the table prices
    if (!hit) continue;
    const damage = resolveHit(shot, { distance: hit.distance, zone: hit.zone });   // null out of range
    if (damage !== null) applyDamage(hit.soldier, damage);
  }
  if (shot.last) announceReload(arsenal.reloading);
}
```


### Web Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Start DuMalEngine Studio dev server (Vite) |
| `npm run typecheck` | Run strict TypeScript typechecking |
| `npm test` | Run Vitest unit suite across all 6 unified engine subsystems |
| `npm run build` | Build production Studio web app into `web/dist/` |
| `npm run build:lib` | Build unified SDK package (`ES` + `UMD` + `.d.ts`) into `web/dist-lib/` |

---

## Remote GPU Rendering on Google Colab NVIDIA H100 (`colab-renderer/`)

Offload high-sample path-traced frames or live streaming from Three.js directly to a **Colab H100 (80GB HBM3)** GPU:

1. Open **[colab-renderer/DuMalEngine_Colab_H100.ipynb](colab-renderer/DuMalEngine_Colab_H100.ipynb)** in Google Colab (**Runtime → H100 GPU**) and run all cells.
2. Connect via `ColabH100Adapter` or `createDuMalRuntimeBridge`:

```ts
import { DuMalEngine, ColabH100Adapter } from 'dumalengine';

const engine = new DuMalEngine({ container: document.getElementById('viewport')! });
const h100 = new ColabH100Adapter(engine, {
  baseUrl: 'https://your-tunnel.trycloudflare.com',
  token: 'your-token',
});

const frame = await h100.renderFrame({ width: 1920, height: 1080, samples: 16 });
```

---

## MCP Server for Direct AI Agent Control (`mcp-server/`)

The project ships `dumalengine-mcp`, a [Model Context Protocol](https://modelcontextprotocol.io) server over stdio. An agent (Claude Desktop, Cursor, Qoder, or any MCP client) uses it to drive a running DuMalEngine Studio in the browser: read and edit the 3D scene, **see the result** through viewport captures, play the 2D sample game through its input actions, inspect Remedy assets on disk, and render on a Colab H100.

### Launch and register

```bash
cd mcp-server
npm install
npm run build        # dist/index.js is the entry point
npm test             # unit + bridge tests
```

Register it with your MCP client (see `mcp-server/mcp-config.example.json`):

```json
{
  "mcpServers": {
    "dumalengine": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/DuMalEngine/mcp-server/dist/index.js"],
      "env": { "DUMAL_BRIDGE_PORT": "4173" }
    }
  }
}
```

1. The agent client starts the server; it logs `Studio bridge token: <token>` on stderr and listens on `ws://127.0.0.1:4173/ws/studio`.
2. Start the Studio (`npm run dev` in `web/`) and open it once with `?bridgeToken=<token>` (the token is remembered in `localStorage`; `window.__DUMAL_BRIDGE_TOKEN__` also works). The bridge only accepts connections with that token from local origins.
3. Every tool that needs the Studio reports `studioConnected`; when it is `false` the tool error contains the exact URL parameter to use.

### Tools

| Group | Tools |
| --- | --- |
| 3D scene | `dumal_get_scene_state`, `dumal_spawn_entity`, `dumal_update_entity`, `dumal_remove_entity`, `dumal_set_atmosphere`, `dumal_set_camera`, `dumal_set_flashlight`, `dumal_set_render_mode` |
| AI Level Authoring & QA | `dumal_generate_world` (one-shot playable 3D world from 5 archetypes), `dumal_apply_blueprint`, `dumal_export_blueprint`, `dumal_spatial_query` (`raycast`, `nearby`, `line_of_sight`, `snap_to_ground`, `audit_scene`), `dumal_direct_cinematic` (multi-shot camera + Vertigo dolly-zoom), `dumal_export_playable_game` (standalone HTML5 3D game file), `dumal_scene_checkpoint` (`save`/`restore`/`list`/`undo`/`redo`), `dumal_step_simulation`, `dumal_play_sfx`, `dumal_batch_commands` |
| Vision | `dumal_capture_viewport` — returns the current 3D frame or 2D game frame as an image (JPEG/PNG, scaled to `maxWidth`, optionally saved under `DUMAL_OUTPUT_ROOT`) |
| 2D game | `dumal_set_studio_mode` (`2d` / `3d`), `dumal_get_game_state` (player position/velocity, fuel, `won`, bound input actions), `dumal_send_input` (press/release an action by name), `dumal_step_game` (run N fixed steps, works with a hidden tab) |
| Assets | `dumal_inspect_asset` (`.binmsh`, `.binfbx`, `.tex`; files must live under `DUMAL_ASSET_ROOT`) |
| Colab H100 | `dumal_colab_configure`, `dumal_colab_health`, `dumal_colab_render` (returns the rendered image to the agent) |

Tools carry MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`) so clients can decide which calls need confirmation; `dumal_remove_entity` and `dumal_set_render_mode` (because of `resetDemo`) are marked destructive. Resources: `dumal://scene/state`, `dumal://atmosphere/presets`, `dumal://colab/status`, `dumal://engine/capabilities`. Prompts: `direct_scene` (art-direction loop with capture feedback), `build_playable_level` (blueprint → spatial QA audit → visual capture → checkpoint loop), and `test_2d_game` (drive the 2D sample and verify behavior).

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `DUMAL_BRIDGE_PORT` | `4173` | WebSocket bridge port (the Studio connects here) |
| `DUMAL_STUDIO_ORIGINS` | `http://localhost:*`, `http://127.0.0.1:*` | Comma-separated allowlist of Studio origins |
| `DUMAL_ASSET_ROOT` | working directory | Only files under this root can be inspected |
| `DUMAL_OUTPUT_ROOT` | `./dumal-output` | Where captures and renders may be saved |
| `DUMAL_COLAB_URL`, `DUMAL_COLAB_TOKEN` | unset | Colab H100 endpoint (or use `dumal_colab_configure`) |

---

## Native C++20 Engine & Asset Pipeline (`src/`, `tools/`)

Includes the portable C++20/OpenGL/Bullet/OpenAL runtime (`dumalengine`) and CLI asset converters (`unrmdp`, `unbin`, `unrmdl`, `binmsh2gltf`, `havok2gltf`, `tex2dds`, `fsb2wav`).

```bash
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel
ctest --test-dir build --output-on-failure
```

---

## License

Licensed under [GPL-3.0-or-later](https://spdx.org/licenses/GPL-3.0-or-later) (except third-party libraries in `3rdparty/`).

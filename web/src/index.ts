// 1. OpenAWE / Northlight Core Engine, ECS, Atmosphere & Binary Loaders
export { DuMalEngine } from './engine/DuMalEngine';
export type { DuMalEngineOptions, EngineStats, RenderDebugMode } from './engine/DuMalEngine';

export { EntityWorld, disposeObject3D } from './engine/EntityWorld';
export type {
  BehaviorComponent,
  EntityComponents,
  EntityId,
  EntityRecord,
  LightComponent,
  TransformComponent,
} from './engine/EntityWorld';

export { AtmosphereSystem, AMBIANCE_PRESETS } from './engine/AtmosphereSystem';
export type { AmbiancePreset } from './engine/AtmosphereSystem';

export { FreeCameraController } from './engine/FreeCameraController';
export type { CameraControlMode } from './engine/FreeCameraController';

export { FlashlightSystem } from './engine/FlashlightSystem';
export { buildDemoWorld } from './engine/DemoWorld';

export { BinaryReader } from './engine/loaders/BinaryReader';
export { BINMSHLoader } from './engine/loaders/BINMSHLoader';
export type {
  BINMSHAttribute,
  BINMSHAttributeType,
  BINMSHAttributeUsage,
  BINMSHBlendMode,
  BINMSHCullMode,
  BINMSHMaterialInfo,
  BINMSHMetadata,
  BINMSHParseResult,
  BINMSHSubMesh,
  BINMSHUniform,
} from './engine/loaders/BINMSHLoader';

export { TEXLoader } from './engine/loaders/TEXLoader';
export type { TEXFormat, TEXMetadata, TEXParseResult, TEXType } from './engine/loaders/TEXLoader';

export { AssetLoader } from './engine/loaders/AssetLoader';
export type { LoadedAsset } from './engine/loaders/AssetLoader';

export { ColabH100Adapter, serializeDuMalScene } from './engine/adapters/ColabH100Adapter';
export type {
  ColabH100AdapterOptions,
  ColabHealthInfo,
  ColabRenderResult,
  ColabRenderSettings,
  RemoteSceneLightDTO,
  RemoteSceneObjectDTO,
  RemoteSceneSnapshot,
  Vec3DTO,
} from './engine/adapters/ColabH100Adapter';

export { AgentBridgeClient } from './engine/adapters/AgentBridgeClient';
export type { AgentCommandMessage } from './engine/adapters/AgentBridgeClient';

// 2. DuMal Cinematic Post-Processing, Wet Weather Surfaces, Volumetric Optics & Vehicle VFX Engine
export {
  GRAPHICS_PRESETS,
  DuMalCinematicShader,
  createCinematicPass,
  createSoftRadialDustTexture,
  createWetRoadMaterial,
  updateWetRoadMaterial,
  createVolumetricHeadlights,
  createHarriesFlashlightRig,
  createWetTireSpray,
  createExhaustSmokeSystem,
  createRealisticDustSystem,
  createLightningShadowRig,
  createDuMalRuntimeBridge,
} from './engine/CinematicGraphics';
export type {
  GraphicsPresetId,
  GraphicsPreset,
  WetRoadUpdateParams,
  VolumetricHeadlightsOptions,
  VolumetricHeadlightsHandle,
  HarriesFlashlightRig,
  WetTireSprayUpdateState,
  ExhaustSmokeUpdateState,
  RealisticDustUpdateState,
  RuntimeBridgeOptions,
} from './engine/CinematicGraphics';

// 3. BloodFX + Day 136 Procedural Arterial Fluid Gore & Ballistic Impact Engine
export {
  createBloodDecalTextures,
  createBloodBurstSheetTex,
  createFluidBurstMaterial,
  patchBloodStainMaterial,
} from './engine/BloodFX';
export type { BloodDecalTextures } from './engine/BloodFX';

export { ImpactFXSystem } from './engine/ImpactFXSystem';
export type { ImpactSurfaceKind, BloodBurstOptions } from './engine/ImpactFXSystem';

// 4. REDox Zero-GC Survival State & Token Engine
export { REDoxStateBuffer, RE_STATE, RE_TOKEN, getHealthCondition } from './engine/REDoxState';
export type { REStateSlot, HealthCondition, REDoxSnapshot } from './engine/REDoxState';

// 5. Character-Clips Skeletal Utilities, Two-Bone Analytic IK & OpenResident/reevengi Collision/Camera Engine
export {
  CLASSIC_CAMERA_ZONES,
  indexSkeletonBones,
  solveTwoBoneIK,
  resolveOBBSlide,
  resolveWorldColliders2D,
} from './engine/CharacterRig';
export type { ClassicCameraZone, OBBCollider2D, CircleCollider2D, WorldCollider2D } from './engine/CharacterRig';

// 6. OpenRW World AI, Infected FSM, Roadkill Ragdoll & Survival Pickups Engine
export {
  ENEMY_FSM,
  NightmareEnemyManager,
  PICKUP_STYLES,
  PickupManager,
  OpenRWDebugOverlay,
} from './engine/OpenRWSystems';
export type {
  EnemyFSMState,
  RiggedCharacterTemplate,
  EnemyCallbacks,
  NightmareEnemySlot,
  NightmareEnemyManagerOptions,
  PickupKind,
  PickupItem,
  PickupManagerOptions,
  RuralTrafficDebugItem,
} from './engine/OpenRWSystems';

// 7. 2D Engine — Sprites, Animation, Tilemaps, 2D Physics, Input, Camera & Game Loop
export {
  Animator2D,
  Camera2D,
  Game2D,
  Input2D,
  PixelCanvas,
  Sprite2D,
  SpriteAnimation,
  SpriteBatcher,
  Text2D,
  TextureAtlas,
  TileCollider,
  Tilemap2D,
  TouchButton,
  createBody,
  createPrng,
  frameFromRect,
  hashString,
  mixColor,
  PRNG_ALGORITHM_VERSION,
  rectsOverlap,
  rgba,
  seededRandom,
  stepBody,
} from './engine/2d';
export type {
  AsciiTilemap,
  AtlasFrame,
  AtlasGridOptions,
  Body2D,
  DrawOptions,
  Game2DOptions,
  Game2DStats,
  Input2DOptions,
  PixelTextureOptions,
  PointerState,
  Prng,
  RGBA,
  ScaleMode,
  SortMode,
  SpriteBatcherOptions,
  StepOptions,
  Text2DOptions,
  TilemapOptions,
  TilePosition,
  TouchButtonPosition,
  Vec2Out,
  ViewRect,
  ViewportRect,
} from './engine/2d';

// 8. The-Forge `GPUCfg` Device Tiers, Quality Budgets & Adaptive Quality Director
export {
  QUALITY_BY_TIER,
  QualityDirector,
  applyQuality,
  applyShadowQuality,
  classifyDevice,
  detectMobile,
  readDeviceSignals,
  resolveQuality,
  shiftTier,
  tierRank,
} from './engine/DeviceTier';
export type {
  DeviceProfile,
  DeviceSignals,
  DeviceTier,
  QualityChange,
  QualityDirectorOptions,
  QualitySettings,
} from './engine/DeviceTier';

// 9. The-Forge `ResourceLoader` Budgeted Async Streaming
export { StreamingCancelledError, StreamingLoader } from './engine/ResourceStreaming';
export type { StreamRequest, StreamingLoaderOptions, StreamingStats } from './engine/ResourceStreaming';

// 10. Blockbench Keyframe Timeline, Interpolation & Bezier Easing
export {
  EASINGS,
  KeyframeTimeline,
  NumberTrack,
  QuaternionTrack,
  VectorTrack,
  cubicBezierEasing,
  numberTrack,
  quaternionTrack,
  vectorTrack,
} from './engine/KeyframeAnimator';
export type {
  EasingFn,
  EasingName,
  Interpolation,
  Keyframe,
  KeyframeTimelineOptions,
  LoopMode,
  NumberKeyframe,
  QuaternionKeyframe,
  VectorKeyframe,
} from './engine/KeyframeAnimator';

// 11. LBA2 Isometric Projection, A* Tile Navigation & Trigger Zones
export {
  IsoProjection,
  ZoneTracker,
  findPath,
  lineOfSight,
  sortIsoDepth,
  walkGridFromTilemap,
  zoneContains,
} from './engine/IsoGrid';
export type {
  IsoCoord,
  IsoProjectionOptions,
  IsoScreenPoint,
  IsoWalkGrid,
  PathOptions,
  PathResult,
  TilemapWalkOptions,
  TriggerZone,
  ZoneActor,
  ZoneEvent,
  ZoneEventType,
  ZoneShape,
} from './engine/IsoGrid';

// 12. OhMyGame Deterministic Playtest Record & Replay
export {
  PLAYTEST_FORMAT_VERSION,
  PlaytestRecorder,
  captureInput2D,
  createInput2DHarness,
  digestState,
  replayPlaytest,
  restoreInput2D,
  stableStringify,
} from './engine/PlaytestRecorder';
export type {
  Input2DHarnessOptions,
  Input2DSnapshot,
  PlaytestFrame,
  PlaytestHarness,
  PlaytestRecorderOptions,
  PlaytestRecording,
  PlaytestReplayOptions,
  PlaytestReplayResult,
  SteppableGame,
} from './engine/PlaytestRecorder';

// 13. REDRIVER2 Incremental Navigation Field (Cop Pathfinder)
export { NavigationField } from './engine/NavigationField';
export type {
  NavigationFieldOptions,
  NavigationFieldUpdate,
  NavigationGradient,
} from './engine/NavigationField';

// 14. REDRIVER2 Felony Rating & Pursuit Dispatch
export {
  FELONY,
  FELONY_KINDS,
  FELONY_LIMITS,
  FELONY_RULES,
  FELONY_SCALE,
  FelonySystem,
} from './engine/FelonySystem';
export type {
  FelonyKind,
  FelonyRule,
  FelonySnapshot,
  FelonySystemOptions,
} from './engine/FelonySystem';

// 15. MicropolisCore Block Maps & District Survey
export { BlockMap, DISTRICT_POLLUTION, DistrictSurvey } from './engine/DistrictSurvey';
export type {
  DistrictCell,
  DistrictCellKind,
  DistrictReport,
  DistrictStation,
  DistrictSurveyOptions,
} from './engine/DistrictSurvey';

// 16. OpenStrike Weapon Table, Fire Timing & Hit Damage
export {
  Arsenal,
  WEAPONS,
  WEAPON_LOADOUT,
  WEAPON_ZONES,
  damageAt,
  resolveHit,
} from './engine/WeaponSystem';
export type {
  ArsenalOptions,
  ArsenalSlot,
  FireInput,
  HitClaim,
  HitZone,
  Shot,
  Stance,
  WeaponId,
  WeaponRecoil,
  WeaponRule,
  WeaponSpread,
} from './engine/WeaponSystem';

// Core utilities — Result helpers, scoped logging & frame-time monitoring
export {
  ok as resultOk,
  err as resultErr,
  map as mapResult,
  flatMap as flatMapResult,
  unwrap as unwrapResult,
  unwrapOr as unwrapResultOr,
  tryCatch,
  tryCatchAsync,
} from './engine/Result';
export type { Result } from './engine/Result';

export { createLogger, setGlobalLogLevel, getGlobalLogLevel } from './engine/Logger';
export type { Logger, LogLevel } from './engine/Logger';

export { PerformanceMonitor } from './engine/PerformanceMonitor';
export type { PerformanceStats } from './engine/PerformanceMonitor';

// 17. Declarative Scene Blueprints, Compound Prefabs & Transactional Scene History
export {
  BLUEPRINT_FORMAT_VERSION,
  SceneHistory,
  applySceneBlueprint,
  exportSceneBlueprint,
} from './engine/SceneBlueprint';
export type {
  ApplyBlueprintOptions,
  ApplyBlueprintResult,
  BlueprintAtmosphere,
  BlueprintBehavior,
  BlueprintCamera,
  BlueprintEntityKind,
  BlueprintLight,
  BlueprintMaterial,
  BlueprintNode,
  SceneBlueprint,
  SceneCheckpointInfo,
  Vec3Tuple,
} from './engine/SceneBlueprint';

// 18. Spatial Oracle — 3D Raycasting, Line-of-Sight, Ground Snapping & Automated Scene QA
export {
  auditScene,
  hasLineOfSight,
  queryNearby,
  raycastWorld,
  snapEntityToGround,
} from './engine/SpatialOracle';
export type {
  FloatingIssue,
  LineOfSightResult,
  NearbyEntityResult,
  OverlapIssue,
  SceneAuditOptions,
  SceneAuditReport,
  SpatialRaycastHit,
} from './engine/SpatialOracle';

// 19. Typed EventBus & Declarative Game Rules / Trigger Engine
export { EventBus } from './engine/EventBus';
export type { EventHandler, EventRecord } from './engine/EventBus';

export { GameRulesEngine } from './engine/GameRulesEngine';
export type {
  ComparisonOp,
  GameRule,
  GameRuleAction,
  GameRuleTrigger,
  GameRulesCallbacks,
  GameRulesConfig,
  GameRulesSnapshot,
  GameStatus,
} from './engine/GameRulesEngine';

// 20. Zero-Dependency Procedural Web Audio Synthesizer
export { ProceduralAudio, SFX_PRESETS } from './engine/ProceduralAudio';
export type { PlayedSfxEvent, SfxPresetName, SynthPatch } from './engine/ProceduralAudio';

// 21. Seeded Procedural World & Playable Archetype Generator
export { WORLD_ARCHETYPES, generateProceduralWorld } from './engine/ProceduralWorldGen';
export type { GeneratedWorld, ProceduralWorldOptions, WorldArchetype } from './engine/ProceduralWorldGen';

// 22. Autonomous NPC Brain — Declarative Behavior Tree & 3D Perception AI
export {
  NPCBrain,
  createCompanionBrain,
  createGuardBrain,
  createStalkerBrain,
} from './engine/NPCBrain';
export type {
  BTNode,
  BTStatus,
  NPCBrainOptions,
  NPCDebugSnapshot,
  NPCPerceptionConfig,
} from './engine/NPCBrain';

// 23. Cinematic Camera Director & Multi-Shot Sequencer
export { CinematicDirector } from './engine/CinematicDirector';
export type { CameraShot, CameraShotKind, EvaluatedCameraPose } from './engine/CinematicDirector';

// 24. Standalone Playable HTML5 3D Game Exporter
export { exportPlayableHtmlGame } from './engine/GameExporter';
export type { PlayableExportOptions } from './engine/GameExporter';

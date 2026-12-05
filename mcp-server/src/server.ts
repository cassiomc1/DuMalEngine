import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ATMOSPHERE_PRESETS, DuMalSceneStore, inspectBinaryAsset, type SceneSnapshot } from './state.js';
import type { StudioBridgeServer } from './bridge.js';
import { ColabH100Client, saveBase64Image, saveOutputText } from './colabClient.js';
import {
  HeadlessDuMalEngine,
  type HeadlessCameraShot,
  type HeadlessSceneBlueprint,
  type HeadlessWorldArchetype,
} from './headlessEngine.js';

export interface CreateServerDeps {
  store: DuMalSceneStore;
  bridge: StudioBridgeServer;
  colab: ColabH100Client;
}

export const MCP_SERVER_VERSION = '0.2.0-beta.1';

interface ViewportCapture {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
}

const vec3Tuple = z.tuple([z.number(), z.number(), z.number()]);
const framesSchema = z.number().int().min(0).max(600);

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const MUTATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
const SETTING = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false };

function text(value: unknown): { type: 'text'; text: string } {
  return { type: 'text', text: JSON.stringify(value, null, 2) };
}

function imageFromDataUrl(dataUrl: string): { type: 'image'; data: string; mimeType: string } {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) throw new Error('Studio returned a capture payload that is not a base64 data URL');
  return { type: 'image', data: match[2], mimeType: match[1] };
}

/**
 * Creates and wires the DuMalEngine Model Context Protocol (MCP) server.
 * Agents can query/mutate the live Three.js scene, see it through viewport captures,
 * drive the 2D sample game, inspect Remedy binary assets, and trigger NVIDIA H100
 * renders on Google Colab (receiving rendered images directly).
 */
export function createDuMalMcpServer({ store, bridge, colab }: CreateServerDeps): McpServer {
  const headless = new HeadlessDuMalEngine(store);
  const server = new McpServer({
    name: 'dumalengine-mcp',
    version: MCP_SERVER_VERSION,
  });

  async function syncAndGetSnapshot(): Promise<{ snapshot: SceneSnapshot; studioConnected: boolean; stats?: unknown }> {
    if (bridge.isStudioConnected()) {
      const live = (await bridge.sendCommand('get_scene_state')) as {
        snapshot: SceneSnapshot;
        stats?: unknown;
      };
      store.replaceSnapshot(live.snapshot);
      return { snapshot: live.snapshot, studioConnected: true, stats: live.stats };
    }
    return { snapshot: store.getSnapshot(), studioConnected: false };
  }

  /**
   * After a live mutation the Studio owns the entity ids, so the store is re-synced from it
   * instead of being mutated in parallel (which would leave duplicates under store-side ids).
   */
  async function resyncFromStudio(): Promise<void> {
    if (!bridge.isStudioConnected()) return;
    try {
      await syncAndGetSnapshot();
    } catch (err) {
      // The Studio already applied the change; a failed refresh must not turn it into an error
      // (an agent retrying a spawn would duplicate it). The next sync catches the store up.
      console.error('[DuMalEngine MCP] Store re-sync after a live change failed:', (err as Error).message);
    }
  }

  /** Tools that act on the live Studio fail fast with the exact step the agent needs to connect it. */
  function requireStudio(): StudioBridgeServer {
    if (!bridge.isStudioConnected()) {
      throw new Error(
        `Studio is not connected to the MCP bridge. Open the Studio page in a browser with the URL parameter "?bridgeToken=${bridge.getBridgeToken()}" (it is remembered by the browser) and it will connect automatically.`
      );
    }
    return bridge;
  }

  // 1. Get live scene state
  server.registerTool(
    'dumal_get_scene_state',
    {
      title: 'Get scene state',
      description:
        'Get the current DuMalEngine 3D scene state (camera, atmosphere, flashlight, ECS entities, lights, and live Studio/Colab connection status).',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      const { snapshot, studioConnected, stats } = await syncAndGetSnapshot();
      return {
        content: [
          text({
            studioConnected,
            colabConfigured: colab.isConfigured(),
            colab: colab.getConfig(),
            stats,
            snapshot,
          }),
        ],
      };
    }
  );

  // 2. Spawn 3D entity or light
  server.registerTool(
    'dumal_spawn_entity',
    {
      title: 'Spawn entity',
      description:
        'Spawn a new 3D entity (box, sphere, cylinder, cone, plane, point_light, spot_light, or gltf_url) inside DuMalEngine.',
      inputSchema: {
        name: z.string().describe('Human-readable entity name'),
        kind: z.enum(['box', 'sphere', 'cylinder', 'cone', 'plane', 'point_light', 'spot_light', 'gltf_url']),
        position: vec3Tuple.optional().describe('[x, y, z] world coordinates'),
        rotation: vec3Tuple.optional().describe('[rx, ry, rz] Euler radians'),
        scale: vec3Tuple.optional().describe('[sx, sy, sz] scale'),
        color: z.string().optional().describe('Hex color like #ffaa44'),
        emissive: z.string().optional().describe('Emissive hex color'),
        emissiveIntensity: z.number().optional(),
        roughness: z.number().min(0).max(1).optional(),
        metalness: z.number().min(0).max(1).optional(),
        intensity: z.number().optional().describe('Light intensity for point_light / spot_light'),
        distance: z.number().optional().describe('Light falloff distance'),
        animation: z.enum(['spin', 'float']).optional().describe('Optional continuous behavior'),
        url: z.string().url().optional().describe('Required when kind is gltf_url (http or https)'),
      },
      annotations: MUTATES,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const liveResult = await bridge.sendCommand('spawn_entity', params);
        await resyncFromStudio();
        return { content: [text({ status: 'spawned', studioSynced: true, entity: liveResult })] };
      }
      const stored = store.spawnEntity(params);
      return { content: [text({ status: 'spawned', studioSynced: false, entity: stored })] };
    }
  );

  // 3. Update entity
  server.registerTool(
    'dumal_update_entity',
    {
      title: 'Update entity',
      description:
        'Update transform, PBR material properties (color, emissive, roughness, metalness), light intensity, or visibility of an existing DuMalEngine entity by entityId or name.',
      inputSchema: {
        entityId: z.string().optional(),
        name: z.string().optional(),
        position: vec3Tuple.optional(),
        rotation: vec3Tuple.optional(),
        scale: vec3Tuple.optional(),
        color: z.string().optional(),
        emissive: z.string().optional(),
        emissiveIntensity: z.number().optional(),
        roughness: z.number().min(0).max(1).optional(),
        metalness: z.number().min(0).max(1).optional(),
        intensity: z.number().optional().describe('Updated light intensity for light entities'),
        visible: z.boolean().optional(),
      },
      annotations: SETTING,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const liveResult = await bridge.sendCommand('update_entity', params);
        await resyncFromStudio();
        return { content: [text({ status: 'updated', studioSynced: true, entity: liveResult })] };
      }
      const updated = store.updateEntity(params);
      return {
        content: [text({ status: updated ? 'updated' : 'not_found', studioSynced: false, entity: updated })],
      };
    }
  );

  // 4. Remove entity
  server.registerTool(
    'dumal_remove_entity',
    {
      title: 'Remove entity',
      description: 'Remove an entity from the DuMalEngine ECS world by entityId or name.',
      inputSchema: {
        entityId: z.string().optional(),
        name: z.string().optional(),
      },
      annotations: DESTRUCTIVE,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const liveResult = (await bridge.sendCommand('remove_entity', params)) as { removed?: boolean } | null;
        await resyncFromStudio();
        return { content: [text({ removed: Boolean(liveResult?.removed), studioSynced: true })] };
      }
      const removed = store.removeEntity(params.entityId, params.name);
      return { content: [text({ removed, studioSynced: false })] };
    }
  );

  // 5. Atmosphere & Ambiance
  server.registerTool(
    'dumal_set_atmosphere',
    {
      title: 'Set atmosphere',
      description:
        'Apply an atmospheric preset (bright_falls_dusk, cauldron_lake_night, american_nightmare_desert, overcast_mist, noon_clear) or customize sun, fog, clouds, and exposure.',
      inputSchema: {
        preset: z
          .enum(['bright_falls_dusk', 'cauldron_lake_night', 'american_nightmare_desert', 'overcast_mist', 'noon_clear'])
          .optional(),
        sunElevation: z.number().min(-20).max(80).optional(),
        sunAzimuth: z.number().min(0).max(360).optional(),
        fogDensity: z.number().min(0).max(0.1).optional(),
        fogColor: z.string().optional(),
        cloudiness: z.number().min(0).max(1).optional(),
        starIntensity: z.number().min(0).max(1).optional(),
        exposure: z.number().min(0.2).max(3).optional(),
      },
      annotations: SETTING,
    },
    async (params) => {
      const updated = store.setAtmosphere(params);
      if (bridge.isStudioConnected()) {
        await bridge.sendCommand('set_atmosphere', params);
      }
      return {
        content: [text({ studioSynced: bridge.isStudioConnected(), atmosphere: updated })],
      };
    }
  );

  // 6. Camera control
  server.registerTool(
    'dumal_set_camera',
    {
      title: 'Set camera',
      description:
        'Position the DuMalEngine camera, set its look target/FOV, switch Orbit vs Free-Fly mode, or focus on a named entity.',
      inputSchema: {
        position: vec3Tuple.optional(),
        target: vec3Tuple.optional(),
        fov: z.number().min(20).max(120).optional(),
        mode: z.enum(['orbit', 'free']).optional(),
        focusEntityName: z.string().optional(),
      },
      annotations: SETTING,
    },
    async (params) => {
      const cam = store.setCamera(params);
      if (bridge.isStudioConnected()) {
        await bridge.sendCommand('set_camera', params);
      }
      return {
        content: [text({ studioSynced: bridge.isStudioConnected(), camera: cam })],
      };
    }
  );

  // 7. Flashlight
  server.registerTool(
    'dumal_set_flashlight',
    {
      title: 'Set flashlight',
      description: 'Toggle the Alan Wake-inspired handheld flashlight or its high-intensity Boost beam.',
      inputSchema: {
        enabled: z.boolean().optional(),
        boosted: z.boolean().optional(),
      },
      annotations: SETTING,
    },
    async (params) => {
      const fl = store.setFlashlight(params);
      if (bridge.isStudioConnected()) {
        await bridge.sendCommand('set_flashlight', params);
      }
      return {
        content: [text({ studioSynced: bridge.isStudioConnected(), flashlight: fl })],
      };
    }
  );

  // 8. Render & debug mode
  server.registerTool(
    'dumal_set_render_mode',
    {
      title: 'Set render mode',
      description:
        'Change Studio shading debug mode (lit, wireframe, normals), toggle grid/bounding boxes, or reset the Bright Falls demo world (resetDemo=true replaces the scene).',
      inputSchema: {
        debugMode: z.enum(['lit', 'wireframe', 'normals']).optional(),
        grid: z.boolean().optional(),
        bounds: z.boolean().optional(),
        resetDemo: z.boolean().optional().describe('Destructive: rebuilds the demo world, discarding agent-spawned entities'),
      },
      annotations: DESTRUCTIVE,
    },
    async (params) => {
      if (params.resetDemo) store.resetDemo();
      let live: unknown = null;
      if (bridge.isStudioConnected()) {
        live = await bridge.sendCommand('set_render_mode', params);
      }
      return {
        content: [text({ studioSynced: bridge.isStudioConnected(), state: live ?? params })],
      };
    }
  );

  // 9. Capture what the Studio shows
  server.registerTool(
    'dumal_capture_viewport',
    {
      title: 'Capture Studio viewport',
      description:
        'Capture what the DuMalEngine Studio is showing right now (the 3D scene or the running 2D game) and return it as an image, so you can look at the result of your changes. Works even when the Studio tab is in the background. Requires a connected Studio.',
      inputSchema: {
        format: z.enum(['jpeg', 'png']).optional().default('jpeg').describe('jpeg is smaller; png is lossless'),
        quality: z.number().min(0.3).max(1).optional().describe('JPEG quality (default 0.85)'),
        maxWidth: z.number().int().min(64).max(3840).optional().describe('Longest side in pixels (default 1280)'),
        outputPath: z.string().optional().describe('Optional path inside DUMAL_OUTPUT_ROOT to also save the image to'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
    },
    async ({ format, quality, maxWidth, outputPath }) => {
      const capture = (await requireStudio().sendCommand('capture_viewport', { format, quality, maxWidth })) as ViewportCapture;
      const image = imageFromDataUrl(capture.dataUrl);
      const savedPath = outputPath ? saveBase64Image(outputPath, image.data) : null;
      return {
        content: [
          text({ studioConnected: true, mimeType: image.mimeType, width: capture.width, height: capture.height, savedPath }),
          image,
        ],
      };
    }
  );

  // 10. Switch Studio between the 3D scene and the 2D sample game
  server.registerTool(
    'dumal_set_studio_mode',
    {
      title: 'Switch Studio mode',
      description:
        'Switch the Studio between the 3D scene ("3d") and the 2D sample game Route 66 Night Run ("2d"). Switching back to 3D stops and disposes the 2D game.',
      inputSchema: {
        mode: z.enum(['2d', '3d']),
      },
      annotations: SETTING,
    },
    async ({ mode }) => {
      const result = await requireStudio().sendCommand('set_studio_mode', { mode });
      return { content: [text({ studioConnected: true, ...(result as Record<string, unknown>) })] };
    }
  );

  // 11. Read the 2D game state
  server.registerTool(
    'dumal_get_game_state',
    {
      title: 'Get 2D game state',
      description:
        'Get the Studio mode, the list of input actions the running 2D game understands (e.g. jump, left, right, restart), and the game state: player position/velocity, grounded, fuel collected, won, plus loop stats.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      if (!bridge.isStudioConnected()) {
        return { content: [text({ studioConnected: false, mode: null, game: null, actions: [] })] };
      }
      const result = await bridge.sendCommand('get_game_state');
      return { content: [text({ studioConnected: true, ...(result as Record<string, unknown>) })] };
    }
  );

  // 12. Send input to the 2D game
  server.registerTool(
    'dumal_send_input',
    {
      title: 'Send input to the 2D game',
      description:
        'Press or release a named input action in the running 2D game (same actions as the keyboard bindings, see dumal_get_game_state), optionally advancing the game by `frames` fixed steps afterwards. Works even when the Studio tab is hidden.',
      inputSchema: {
        action: z.string().describe('Action name, e.g. "jump", "left", "right", "down", "restart"'),
        down: z.boolean().optional().default(true).describe('true presses the action, false releases it'),
        frames: framesSchema.optional().default(0).describe('Fixed steps (1/60 s) to run after the input change'),
      },
      annotations: MUTATES,
    },
    async ({ action, down, frames }) => {
      const result = await requireStudio().sendCommand('send_input', { action, down, frames });
      return { content: [text({ studioConnected: true, ...(result as Record<string, unknown>) })] };
    }
  );

  // 13. Advance the 2D game deterministically
  server.registerTool(
    'dumal_step_game',
    {
      title: 'Step the 2D game',
      description:
        'Advance the running 2D game by a fixed number of simulation steps (1/60 s each) and return its new state. Use it between inputs to let motion, jumps or collisions resolve without waiting in real time.',
      inputSchema: {
        frames: z.number().int().min(1).max(600).optional().default(60).describe('Steps to run (default 60 = 1 second)'),
      },
      annotations: MUTATES,
    },
    async ({ frames }) => {
      const result = await requireStudio().sendCommand('step_game', { frames });
      return { content: [text({ studioConnected: true, ...(result as Record<string, unknown>) })] };
    }
  );

  // 14. Inspect Remedy binary assets (.binmsh, .binfbx, .tex)
  server.registerTool(
    'dumal_inspect_asset',
    {
      title: 'Inspect binary asset',
      description: 'Inspect local Remedy engine binary assets (.binmsh, .binfbx, .tex) on disk and return header/format metadata.',
      inputSchema: {
        filePath: z.string().describe('Absolute or relative path to the asset file'),
      },
      annotations: READ_ONLY,
    },
    async ({ filePath }) => {
      const info = inspectBinaryAsset(filePath);
      return { content: [text(info)] };
    }
  );

  // 15. Configure Colab H100 endpoint
  server.registerTool(
    'dumal_colab_configure',
    {
      title: 'Configure Colab H100',
      description: 'Configure the Google Colab NVIDIA H100 remote GPU renderer URL and Bearer token for rendering.',
      inputSchema: {
        baseUrl: z.string().url().describe('Public tunnel URL printed by DuMalEngine_Colab_H100.ipynb'),
        token: z.string().optional().describe('Optional Bearer auth token'),
      },
      annotations: SETTING,
    },
    async ({ baseUrl, token }) => {
      const cfg = colab.configure(baseUrl, token ?? '');
      return { content: [text({ status: 'configured', colab: cfg })] };
    }
  );

  // 16. Check Colab H100 GPU health
  server.registerTool(
    'dumal_colab_health',
    {
      title: 'Check Colab H100 health',
      description: 'Check the connected Google Colab NVIDIA H100 GPU server status, GPU model, VRAM, and available backends.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      const health = await colab.health();
      return { content: [text(health)] };
    }
  );

  // 17. Render current scene on Google Colab H100 & return image directly to agent
  server.registerTool(
    'dumal_colab_render',
    {
      title: 'Render on Colab H100',
      description:
        'Render the current DuMalEngine 3D scene on Google Colab NVIDIA H100 GPU and return the rendered image directly to the agent.',
      inputSchema: {
        width: z.number().int().min(64).max(3840).optional().default(1024),
        height: z.number().int().min(64).max(2160).optional().default(576),
        samples: z.number().int().min(1).max(256).optional().default(8),
        backend: z.enum(['auto', 'cuda_pathtracer', 'blender_cycles']).optional().default('auto'),
        format: z.enum(['png', 'jpeg']).optional().default('png'),
        outputPath: z.string().optional().describe('Optional local file path to also save the rendered image'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      const { snapshot } = await syncAndGetSnapshot();
      const result = await colab.render(snapshot, params);
      return {
        content: [
          text({
            status: 'rendered',
            device: result.device,
            backend: result.backend,
            resolution: `${result.width}x${result.height}`,
            samples: result.samples,
            renderTimeMs: result.renderTimeMs,
            savedPath: result.savedPath ?? null,
          }),
          {
            type: 'image' as const,
            data: result.imageBase64,
            mimeType: result.mimeType,
          },
        ],
      };
    }
  );

  // 18. Apply declarative SceneBlueprint (atomic multi-entity level/prefab builder)
  server.registerTool(
    'dumal_apply_blueprint',
    {
      title: 'Apply scene blueprint',
      description:
        'Atomically build a multi-entity 3D scene or compound prefab from a declarative SceneBlueprint JSON (supports box, sphere, cylinder, cone, plane, torus, capsule, ring, point_light, spot_light, nested group children, PBR materials, declarative behaviors like spin/float/orbit/patrol/pendulum/flicker/pulse, plus optional atmosphere & camera). Automatically records an undo checkpoint.',
      inputSchema: {
        blueprint: z.object({
          version: z.number().int().optional().default(1),
          name: z.string().optional(),
          description: z.string().optional(),
          atmosphere: z
            .object({
              preset: z
                .enum(['bright_falls_dusk', 'cauldron_lake_night', 'american_nightmare_desert', 'overcast_mist', 'noon_clear'])
                .optional(),
              sunElevation: z.number().min(-20).max(80).optional(),
              sunAzimuth: z.number().min(0).max(360).optional(),
              fogDensity: z.number().min(0).max(0.1).optional(),
              fogColor: z.string().optional(),
              cloudiness: z.number().min(0).max(1).optional(),
              starIntensity: z.number().min(0).max(1).optional(),
              exposure: z.number().min(0.2).max(3).optional(),
            })
            .optional(),
          camera: z
            .object({
              position: vec3Tuple.optional(),
              target: vec3Tuple.optional(),
              fov: z.number().min(20).max(120).optional(),
              mode: z.enum(['orbit', 'free']).optional(),
            })
            .optional(),
          entities: z.array(z.record(z.unknown())).describe('Array of BlueprintNode definitions'),
        }),
        clearExisting: z.boolean().optional().default(false).describe('If true, clears the current scene before applying'),
        clearTags: z.array(z.string()).optional().describe('Optional tags to clear before applying'),
        offset: vec3Tuple.optional().describe('Optional [x, y, z] world offset applied to every top-level entity'),
      },
      annotations: MUTATES,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const result = await bridge.sendCommand('apply_blueprint', params as unknown as Record<string, unknown>, 12000);
        await resyncFromStudio();
        return { content: [text({ studioSynced: true, ...(result as Record<string, unknown>) })] };
      }
      const result = headless.applyBlueprint(params.blueprint as unknown as HeadlessSceneBlueprint, {
        clearExisting: params.clearExisting,
        offset: params.offset,
      });
      return { content: [text({ studioSynced: false, headless: true, ...result })] };
    }
  );

  // 19. Export live scene as portable SceneBlueprint JSON
  server.registerTool(
    'dumal_export_blueprint',
    {
      title: 'Export scene blueprint',
      description: 'Export the DuMalEngine 3D world (live Studio or headless store) into a portable SceneBlueprint JSON document.',
      inputSchema: {
        name: z.string().optional(),
        description: z.string().optional(),
        excludeTags: z.array(z.string()).optional(),
      },
      annotations: READ_ONLY,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const blueprint = await bridge.sendCommand('export_blueprint', params);
        return { content: [text(blueprint)] };
      }
      return { content: [text(headless.exportBlueprint(params))] };
    }
  );

  // 20. Spatial intelligence & automated scene QA
  server.registerTool(
    'dumal_spatial_query',
    {
      title: 'Spatial query & scene QA audit',
      description:
        'Give the agent 3D spatial perception: raycast, find nearby entities, check line_of_sight, snap_to_ground, or run audit_scene to detect floating objects, overlapping bounding boxes, and duplicate names with a 0-100 QA score. Works both live in Studio and headlessly in Node.',
      inputSchema: {
        query: z.enum(['raycast', 'nearby', 'line_of_sight', 'snap_to_ground', 'audit_scene']),
        origin: vec3Tuple.optional().describe('Ray origin [x, y, z] for raycast'),
        direction: vec3Tuple.optional().describe('Ray direction [dx, dy, dz] for raycast'),
        maxDistance: z.number().positive().optional(),
        center: vec3Tuple.optional().describe('Center [x, y, z] for nearby'),
        radius: z.number().positive().optional().describe('Search radius for nearby'),
        tag: z.string().optional().describe('Optional tag filter for nearby'),
        from: vec3Tuple.optional().describe('Start point [x, y, z] for line_of_sight'),
        to: vec3Tuple.optional().describe('End point [x, y, z] for line_of_sight'),
        entityId: z.string().optional().describe('Entity ID for snap_to_ground'),
        name: z.string().optional().describe('Entity name for snap_to_ground'),
        groundY: z.number().optional().describe('Ground plane Y height (default 0)'),
        floatingThreshold: z.number().positive().optional(),
        overlapTolerance: z.number().positive().optional(),
        ignoreTags: z.array(z.string()).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const result = await bridge.sendCommand('spatial_query', params);
        if (params.query === 'snap_to_ground') {
          await resyncFromStudio();
        }
        return { content: [text(result)] };
      }
      return { content: [text({ headless: true, ...headless.spatialQuery(params) })] };
    }
  );

  // 21. Transactional scene checkpoints, undo & redo
  server.registerTool(
    'dumal_scene_checkpoint',
    {
      title: 'Scene checkpoints & undo/redo',
      description:
        'Save or restore named scene checkpoints, list checkpoints, or undo/redo previous blueprint changes so agents can iterate boldly without losing work. Works live in Studio and headlessly in Node.',
      inputSchema: {
        op: z.enum(['save', 'restore', 'list', 'undo', 'redo']),
        name: z.string().optional().describe('Checkpoint name for save/restore'),
      },
      annotations: MUTATES,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const result = await bridge.sendCommand('scene_checkpoint', params);
        if (params.op === 'restore' || params.op === 'undo' || params.op === 'redo') {
          await resyncFromStudio();
        }
        return { content: [text(result)] };
      }
      return { content: [text({ headless: true, ...headless.checkpoint(params.op, params.name) })] };
    }
  );

  // 22. Deterministic 3D simulation stepping
  server.registerTool(
    'dumal_step_simulation',
    {
      title: 'Step 3D simulation',
      description:
        'Advance the 3D DuMalEngine ECS simulation deterministically by N fixed frames (1/60s default) so agents can test patrols, animations, and dynamic behaviors. Works live in Studio and headlessly in Node.',
      inputSchema: {
        frames: z.number().int().min(1).max(600).optional().default(30),
        dt: z.number().min(0.001).max(0.1).optional().default(1 / 60),
      },
      annotations: MUTATES,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const result = await bridge.sendCommand('step_simulation', params);
        return { content: [text(result)] };
      }
      return { content: [text({ headless: true, ...headless.stepSimulation(params.frames, params.dt) })] };
    }
  );

  // 23. Procedural Web Audio SFX trigger
  server.registerTool(
    'dumal_play_sfx',
    {
      title: 'Play procedural SFX',
      description:
        'Synthesize and play a procedural sound effect in Studio using a built-in preset (footstep, gunshot, impact, pickup, door, alarm, thunder, heartbeat, ui_click, explosion, jump, win) or a custom synth patch.',
      inputSchema: {
        preset: z
          .enum([
            'footstep',
            'gunshot',
            'impact',
            'pickup',
            'door',
            'alarm',
            'thunder',
            'heartbeat',
            'ui_click',
            'explosion',
            'jump',
            'win',
          ])
          .optional(),
        volume: z.number().min(0).max(1).optional().default(0.8),
        patch: z
          .object({
            wave: z.enum(['sine', 'square', 'sawtooth', 'triangle']).optional(),
            freqStart: z.number().min(20).max(12000),
            freqEnd: z.number().min(20).max(12000),
            duration: z.number().min(0.02).max(4),
            gain: z.number().min(0).max(1).optional(),
            noiseMix: z.number().min(0).max(1).optional(),
            filterCutoff: z.number().min(80).max(16000).optional(),
          })
          .optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const result = await bridge.sendCommand('play_sfx', params);
        return { content: [text(result)] };
      }
      return {
        content: [
          text({
            headless: true,
            name: params.preset ?? 'custom',
            volume: params.volume,
            synthesized: false,
            note: 'Headless mode: audio event acknowledged without browser AudioContext.',
          }),
        ],
      };
    }
  );

  // 24. Batch multiple Studio commands in one round-trip
  server.registerTool(
    'dumal_batch_commands',
    {
      title: 'Batch Studio commands',
      description:
        'Execute up to 50 Studio bridge commands sequentially in a single round-trip (e.g. spawn multiple entities, adjust atmosphere, position camera, and run spatial audit).',
      inputSchema: {
        commands: z
          .array(
            z.object({
              action: z.string(),
              params: z.record(z.unknown()).optional(),
            })
          )
          .min(1)
          .max(50),
      },
      annotations: MUTATES,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const result = await bridge.sendCommand('batch_commands', params, 15000);
        await resyncFromStudio();
        return { content: [text(result)] };
      }
      const results: Array<{ action: string; ok: boolean; result?: unknown; error?: string }> = [];
      for (const cmd of params.commands) {
        try {
          const cp = cmd.params ?? {};
          let res: unknown;
          if (cmd.action === 'set_atmosphere') res = store.setAtmosphere(cp);
          else if (cmd.action === 'set_camera') res = store.setCamera(cp as Parameters<typeof store.setCamera>[0]);
          else if (cmd.action === 'spatial_query') res = headless.spatialQuery(cp);
          else if (cmd.action === 'step_simulation') res = headless.stepSimulation(Number(cp.frames ?? 30));
          else if (cmd.action === 'generate_world') res = headless.generateWorld(cp as Parameters<typeof headless.generateWorld>[0]);
          else res = { skipped: true, reason: `Action "${cmd.action}" requires live Studio` };
          results.push({ action: cmd.action, ok: true, result: res });
        } catch (err) {
          results.push({ action: cmd.action, ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }
      return { content: [text({ headless: true, results })] };
    }
  );

  // 25. One-shot Seeded Procedural 3D World Generator
  server.registerTool(
    'dumal_generate_world',
    {
      title: 'Generate playable 3D world',
      description:
        'Synthesize a complete, deterministic, playable 3D world in one call from 5 archetypes (haunted_highway, cyberpunk_alley, horror_dungeon, sci_fi_arena, forest_outpost) — works live in Studio AND 100% headlessly in Node without a browser!',
      inputSchema: {
        archetype: z.enum(['haunted_highway', 'cyberpunk_alley', 'horror_dungeon', 'sci_fi_arena', 'forest_outpost']),
        seed: z.string().optional().default('dumal-001').describe('Deterministic PRNG seed'),
        density: z.number().min(0.5).max(2.0).optional().default(1.0).describe('Prop density multiplier'),
        difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().default(2),
        clearExisting: z.boolean().optional().default(true),
      },
      annotations: MUTATES,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const result = await bridge.sendCommand('generate_world', params, 12000);
        await resyncFromStudio();
        return { content: [text({ studioSynced: true, ...(result as Record<string, unknown>) })] };
      }
      const generated = headless.generateWorld({
        archetype: params.archetype as HeadlessWorldArchetype,
        seed: params.seed,
        density: params.density,
        difficulty: params.difficulty,
        clearExisting: params.clearExisting,
      });
      return {
        content: [
          text({
            studioSynced: false,
            headless: true,
            archetype: generated.archetype,
            seed: generated.seed,
            spawnPoint: generated.spawnPoint,
            objectives: generated.objectives,
            applied: generated.applied,
          }),
        ],
      };
    }
  );

  // 26. Cinematic Camera Director & Multi-Shot Sequencer
  server.registerTool(
    'dumal_direct_cinematic',
    {
      title: 'Direct cinematic camera shot',
      description:
        'Evaluate and apply a Hollywood-style multi-shot camera sequence (static_cut, dolly, orbit_shot, handheld, or Vertigo dolly_zoom) at timestamp `atTime`. Works live in Studio and headlessly in Node.',
      inputSchema: {
        shots: z
          .array(
            z.object({
              id: z.string(),
              kind: z.enum(['static_cut', 'dolly', 'orbit_shot', 'handheld', 'dolly_zoom']),
              duration: z.number().positive(),
              from: vec3Tuple,
              to: vec3Tuple.optional(),
              target: vec3Tuple.optional(),
              targetEntityName: z.string().optional(),
              fovStart: z.number().min(20).max(115).optional(),
              fovEnd: z.number().min(20).max(115).optional(),
              orbitRadius: z.number().positive().optional(),
              orbitSpeed: z.number().optional(),
              orbitHeight: z.number().optional(),
              shakeAmplitude: z.number().min(0).max(2).optional(),
              shakeFrequency: z.number().positive().optional(),
            })
          )
          .min(1),
        atTime: z.number().min(0).optional().default(0).describe('Timestamp in seconds to evaluate and render'),
      },
      annotations: SETTING,
    },
    async (params) => {
      if (bridge.isStudioConnected()) {
        const result = await bridge.sendCommand('direct_cinematic', params);
        return { content: [text(result)] };
      }
      return {
        content: [text({ headless: true, ...headless.directCinematic(params.shots as HeadlessCameraShot[], params.atTime) })],
      };
    }
  );

  // 27. Export live 3D scene as a standalone, zero-build playable HTML5 game
  server.registerTool(
    'dumal_export_playable_game',
    {
      title: 'Export standalone playable HTML5 game',
      description:
        'Compile the current DuMalEngine 3D world (live Studio OR headless Node store) into a single self-contained playable HTML5 Three.js game and save it inside DUMAL_OUTPUT_ROOT.',
      inputSchema: {
        title: z.string().optional().default('DuMalEngine Playable Build'),
        subtitle: z.string().optional(),
        spawnPoint: vec3Tuple.optional(),
        playerSpeed: z.number().min(1).max(30).optional().default(7.5),
        outputPath: z.string().optional().default('playable-game.html').describe('Filename inside DUMAL_OUTPUT_ROOT'),
      },
      annotations: MUTATES,
    },
    async ({ title, subtitle, spawnPoint, playerSpeed, outputPath }) => {
      const exported = bridge.isStudioConnected()
        ? ((await bridge.sendCommand('export_playable_game', {
            title,
            subtitle,
            spawnPoint,
            playerSpeed,
          })) as { title: string; entityCount: number; bytes: number; html: string })
        : headless.exportPlayableHtml({ title, subtitle, spawnPoint, playerSpeed });

      const savedPath = saveOutputText(outputPath, exported.html);
      return {
        content: [
          text({
            status: 'exported',
            studioSynced: bridge.isStudioConnected(),
            headless: !bridge.isStudioConnected(),
            title: exported.title,
            entityCount: exported.entityCount,
            bytes: exported.bytes,
            savedPath,
          }),
        ],
      };
    }
  );

  // MCP Resources
  server.resource('scene-state', 'dumal://scene/state', async (uri) => {
    const { snapshot } = await syncAndGetSnapshot();
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(snapshot, null, 2),
        },
      ],
    };
  });

  server.resource('atmosphere-presets', 'dumal://atmosphere/presets', async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(ATMOSPHERE_PRESETS, null, 2),
      },
    ],
  }));

  server.resource('colab-status', 'dumal://colab/status', async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(
          {
            configured: colab.isConfigured(),
            config: colab.getConfig(),
            studioConnected: bridge.isStudioConnected(),
          },
          null,
          2
        ),
      },
    ],
  }));

  server.resource('engine-capabilities', 'dumal://engine/capabilities', async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(
          {
            engine: 'DuMalEngine',
            version: MCP_SERVER_VERSION,
            subsystems: 24,
            worldArchetypes: ['haunted_highway', 'cyberpunk_alley', 'horror_dungeon', 'sci_fi_arena', 'forest_outpost'],
            cameraShotKinds: ['static_cut', 'dolly', 'orbit_shot', 'handheld', 'dolly_zoom'],
            blueprintPrimitives: [
              'box',
              'sphere',
              'cylinder',
              'cone',
              'plane',
              'torus',
              'capsule',
              'ring',
              'point_light',
              'spot_light',
              'group',
            ],
            declarativeBehaviors: ['spin', 'float', 'orbit', 'patrol', 'pendulum', 'flicker', 'pulse'],
            spatialQueries: ['raycast', 'nearby', 'line_of_sight', 'snap_to_ground', 'audit_scene'],
            sfxPresets: [
              'footstep',
              'gunshot',
              'impact',
              'pickup',
              'door',
              'alarm',
              'thunder',
              'heartbeat',
              'ui_click',
              'explosion',
              'jump',
              'win',
            ],
            atmospherePresets: Object.keys(ATMOSPHERE_PRESETS),
          },
          null,
          2
        ),
      },
    ],
  }));

  // MCP Prompts
  server.prompt(
    'direct_scene',
    'Act as a 3D Art Director controlling DuMalEngine in Three.js and rendering on Google Colab H100.',
    {
      mood: z.string().describe('Target scene mood, e.g. "stormy Cauldron Lake night with glowing lighthouse"'),
    },
    async ({ mood }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `You are directing a 3D scene in DuMalEngine. Target mood: "${mood}".
1. Call dumal_get_scene_state to inspect the existing entities and camera.
2. Adjust the ambiance with dumal_set_atmosphere and position lighting/props using dumal_spawn_entity.
3. Frame a dramatic composition with dumal_set_camera and dumal_set_flashlight.
4. Call dumal_capture_viewport to look at the result, compare it with the target mood, and iterate on steps 2-3.
5. If Colab H100 is configured, call dumal_colab_render to produce a high-sample GPU render and inspect the result.`,
          },
        },
      ],
    })
  );

  server.prompt(
    'test_2d_game',
    'Drive the DuMalEngine 2D sample game (Route 66 Night Run) through its input actions and verify behavior.',
    {
      goal: z.string().describe('What to verify, e.g. "the player can reach the first fuel can and collect it"'),
    },
    async ({ goal }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `You are testing the 2D sample game of DuMalEngine Studio. Goal: "${goal}".
1. Call dumal_set_studio_mode with mode "2d", then dumal_get_game_state to read the player state and the available input actions.
2. Drive the game with dumal_send_input (hold "right" with down=true, tap "jump", release with down=false) and dumal_step_game to let motion and collisions resolve.
3. After each meaningful step call dumal_get_game_state and dumal_capture_viewport to check the player position, fuel count and the frame.
4. Report what you observed, including the final game state.`,
          },
        },
      ],
    })
  );

  server.prompt(
    'build_playable_level',
    'Design, build, spatially audit, visually verify, and checkpoint a playable 3D level in DuMalEngine.',
    {
      concept: z.string().describe('Game level concept, e.g. "abandoned neon gas station ambush at night"'),
    },
    async ({ concept }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `You are an autonomous Game Architect building a 3D level in DuMalEngine. Concept: "${concept}".
1. Save a safety checkpoint with dumal_scene_checkpoint (op: "save", name: "before-level").
2. Compose a rich SceneBlueprint JSON with environment architecture, dramatic lighting (point_light/spot_light with flicker/pulse), patrolling or floating hazards/pickups, and a fitting atmosphere preset + camera framing.
3. Apply it atomically with dumal_apply_blueprint (clearExisting: true).
4. Run dumal_spatial_query (query: "audit_scene") to inspect floating objects, overlapping bounding boxes, and duplicate names. Fix any floating props using query: "snap_to_ground" or dumal_update_entity.
5. Call dumal_step_simulation (frames: 30) to verify dynamic behaviors and call dumal_capture_viewport to visually critique composition, lighting, and readability.
6. Iterate until the audit score is >= 95 and the viewport looks cinematic, then save a final checkpoint ("level-final") and optionally export the blueprint with dumal_export_blueprint.`,
          },
        },
      ],
    })
  );

  return server;
}

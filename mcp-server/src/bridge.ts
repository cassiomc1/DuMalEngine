import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import type { DuMalSceneStore, SceneSnapshot } from './state.js';
import {
  HEADLESS_WORLD_ARCHETYPES,
  HeadlessDuMalEngine,
  type HeadlessCameraShot,
  type HeadlessSceneBlueprint,
  type HeadlessWorldArchetype,
} from './headlessEngine.js';
import { saveOutputText } from './colabClient.js';

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const AUTH_TIMEOUT_MS = 5000;
const DEFAULT_STUDIO_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:*',
  'http://127.0.0.1:*',
];

function isAllowedOrigin(origin: string): boolean {
  const configured = (process.env.DUMAL_STUDIO_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const allowlist = configured.length > 0 ? configured : DEFAULT_STUDIO_ORIGINS;
  const candidate = origin.toLowerCase();
  return allowlist.some((entry) =>
    entry.endsWith('*') ? candidate.startsWith(entry.slice(0, -1)) : candidate === entry
  );
}

function tokenMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Local WebSocket + HTTP Bridge that links the MCP Server directly to
 * a running DuMalEngine Studio (Three.js) browser tab.
 */
export class StudioBridgeServer {
  private readonly store: DuMalSceneStore;
  private readonly headless: HeadlessDuMalEngine;
  private readonly port: number;
  private readonly token = crypto.randomBytes(24).toString('hex');
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private studioSocket: WebSocket | null = null;
  private pending = new Map<string, PendingCommand>();

  constructor(store: DuMalSceneStore, port = 4173) {
    this.store = store;
    this.headless = new HeadlessDuMalEngine(store);
    this.port = port;
  }

  isStudioConnected(): boolean {
    return this.studioSocket !== null && this.studioSocket.readyState === WebSocket.OPEN;
  }

  getPort(): number {
    return this.port;
  }

  getBridgeToken(): string {
    return this.token;
  }

  async start(): Promise<void> {
    if (this.server) return;

    this.server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;

      if (pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            bridge: 'DuMalEngine Universal Agent Bridge (MCP + REST + OpenAPI)',
            studioConnected: this.isStudioConnected(),
            headlessReady: true,
          })
        );
        return;
      }

      if (pathname === '/openapi.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.buildOpenApiSpec(), null, 2));
        return;
      }

      if (pathname.startsWith('/api/')) {
        void this.handleRestApi(req, res, parsedUrl);
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    });

    this.wss = new WebSocketServer({ server: this.server, path: '/ws/studio' });
    this.wss.on('connection', (ws, req) => {
      const origin = req.headers.origin;
      if (origin && !isAllowedOrigin(origin)) {
        ws.close(4403, 'Origin not allowed');
        return;
      }

      ws.on('error', (err) => {
        console.error('[DuMalEngine MCP] Studio bridge socket error:', err.message);
      });

      const queryToken = new URL(req.url ?? '', 'http://127.0.0.1').searchParams.get('token');
      let authenticated = tokenMatches(queryToken, this.token);
      let authTimer: NodeJS.Timeout | null = null;
      if (authenticated) {
        this.adoptStudio(ws);
      } else {
        authTimer = setTimeout(() => ws.close(4401, 'Studio bridge token required'), AUTH_TIMEOUT_MS);
      }

      ws.on('message', (raw) => {
        if (!authenticated) {
          let provided: unknown = null;
          try {
            const first = JSON.parse(raw.toString('utf-8')) as { type?: string; token?: unknown };
            if (first.type === 'auth') provided = first.token;
          } catch {
            provided = null;
          }
          if (typeof provided !== 'string' || !tokenMatches(provided, this.token)) {
            ws.close(4401, 'Studio bridge token required');
            return;
          }
          authenticated = true;
          clearTimeout(authTimer!);
          authTimer = null;
          this.adoptStudio(ws);
          return;
        }

        try {
          const msg = JSON.parse(raw.toString('utf-8')) as {
            type?: string;
            id?: string;
            ok?: boolean;
            result?: unknown;
            error?: string;
            snapshot?: SceneSnapshot;
          };

          if (msg.type === 'state_sync' && msg.snapshot) {
            this.store.replaceSnapshot(msg.snapshot);
            return;
          }

          if (msg.type === 'response' && msg.id) {
            const entry = this.pending.get(msg.id);
            if (!entry) return;
            clearTimeout(entry.timer);
            this.pending.delete(msg.id);
            if (msg.ok) {
              entry.resolve(msg.result);
            } else {
              entry.reject(new Error(msg.error ?? 'Studio command failed'));
            }
          }
        } catch {
          // ignore malformed messages
        }
      });

      ws.on('close', () => {
        if (authTimer) clearTimeout(authTimer);
        if (this.studioSocket === ws) {
          this.studioSocket = null;
          console.error('[DuMalEngine MCP] Three.js Studio disconnected');
          this.rejectPending(new Error('Studio disconnected before responding'));
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          console.error(`[DuMalEngine MCP] Bridge port ${this.port} already in use; continuing in headless mode`);
          resolve();
          return;
        }
        reject(err);
      });
      this.server!.listen(this.port, '127.0.0.1', () => {
        const addr = this.server!.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : this.port;
        console.error(`[DuMalEngine MCP] Studio WebSocket bridge listening on ws://127.0.0.1:${actualPort}/ws/studio`);
        console.error(`[DuMalEngine MCP] Studio bridge token: ${this.token} (open the Studio with ?bridgeToken=${this.token})`);
        resolve();
      });
    });
  }

  private adoptStudio(ws: WebSocket): void {
    const previous = this.studioSocket;
    this.studioSocket = ws;
    if (previous && previous !== ws) {
      // Commands in flight went to the old tab and will never be answered on the new one.
      this.rejectPending(new Error('Studio connection replaced by a newer tab'));
      previous.close(4409, 'Replaced by a newer Studio connection');
    }
    console.error('[DuMalEngine MCP] Three.js Studio connected on live bridge');
  }

  private rejectPending(err: Error): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  getBoundPort(): number {
    const addr = this.server?.address();
    return typeof addr === 'object' && addr ? addr.port : this.port;
  }

  async sendCommand(action: string, params: Record<string, unknown> = {}, timeoutMs = 6000): Promise<unknown> {
    if (!this.studioSocket || this.studioSocket.readyState !== WebSocket.OPEN) {
      throw new Error('Studio is not connected');
    }

    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Studio command "${action}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.studioSocket!.send(JSON.stringify({ id, action, params }));
    });
  }

  private async readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > 2 * 1024 * 1024) throw new Error('Request body exceeds 2 MB limit');
      chunks.push(buf);
    }
    if (chunks.length === 0) return {};
    return JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>;
  }

  private isRestAuthorized(req: http.IncomingMessage, url: URL): boolean {
    const auth = req.headers.authorization;
    const bearer = auth && auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
    const queryToken = url.searchParams.get('token');
    return tokenMatches(bearer ?? queryToken, this.token);
  }

  private async handleRestApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (!this.isRestAuthorized(req, url)) {
      send(401, { error: 'Unauthorized. Pass Authorization: Bearer <bridgeToken> or ?token=<bridgeToken>.' });
      return;
    }

    try {
      const p = url.pathname;
      if (req.method === 'GET' && p === '/api/capabilities') {
        send(200, {
          engine: 'DuMalEngine',
          subsystems: 24,
          studioConnected: this.isStudioConnected(),
          headlessReady: true,
          worldArchetypes: HEADLESS_WORLD_ARCHETYPES,
          endpoints: [
            'GET /openapi.json',
            'GET /api/capabilities',
            'GET /api/scene',
            'POST /api/world/generate',
            'POST /api/blueprint/apply',
            'GET /api/blueprint/export',
            'POST /api/spatial/query',
            'POST /api/checkpoint',
            'POST /api/simulate/step',
            'POST /api/cinematic/direct',
            'POST /api/export/html',
          ],
        });
        return;
      }

      if (req.method === 'GET' && p === '/api/scene') {
        const result = this.isStudioConnected()
          ? await this.sendCommand('get_scene_state')
          : { snapshot: this.store.getSnapshot(), headless: true };
        send(200, result);
        return;
      }

      if (req.method === 'GET' && p === '/api/blueprint/export') {
        const result = this.isStudioConnected()
          ? await this.sendCommand('export_blueprint')
          : this.headless.exportBlueprint();
        send(200, result);
        return;
      }

      if (req.method === 'POST') {
        const body = await this.readJsonBody(req);
        if (p === '/api/world/generate') {
          const result = this.isStudioConnected()
            ? await this.sendCommand('generate_world', body, 12000)
            : this.headless.generateWorld({
                archetype: String(body.archetype ?? 'haunted_highway') as HeadlessWorldArchetype,
                seed: typeof body.seed === 'string' ? body.seed : undefined,
                density: typeof body.density === 'number' ? body.density : undefined,
                difficulty: (body.difficulty === 1 || body.difficulty === 2 || body.difficulty === 3 ? body.difficulty : 2) as 1 | 2 | 3,
                clearExisting: body.clearExisting !== false,
              });
          send(200, { studioSynced: this.isStudioConnected(), ...result as Record<string, unknown> });
          return;
        }
        if (p === '/api/blueprint/apply') {
          const result = this.isStudioConnected()
            ? await this.sendCommand('apply_blueprint', body, 12000)
            : this.headless.applyBlueprint(body.blueprint as HeadlessSceneBlueprint, {
                clearExisting: body.clearExisting === true,
              });
          send(200, { studioSynced: this.isStudioConnected(), ...result as Record<string, unknown> });
          return;
        }
        if (p === '/api/spatial/query') {
          const result = this.isStudioConnected()
            ? await this.sendCommand('spatial_query', body)
            : this.headless.spatialQuery(body);
          send(200, result);
          return;
        }
        if (p === '/api/checkpoint') {
          const result = this.isStudioConnected()
            ? await this.sendCommand('scene_checkpoint', body)
            : this.headless.checkpoint(String(body.op ?? 'list'), typeof body.name === 'string' ? body.name : undefined);
          send(200, result);
          return;
        }
        if (p === '/api/simulate/step') {
          const result = this.isStudioConnected()
            ? await this.sendCommand('step_simulation', body)
            : this.headless.stepSimulation(Number(body.frames ?? 30), typeof body.dt === 'number' ? body.dt : 1 / 60);
          send(200, result);
          return;
        }
        if (p === '/api/cinematic/direct') {
          const result = this.isStudioConnected()
            ? await this.sendCommand('direct_cinematic', body)
            : this.headless.directCinematic(body.shots as HeadlessCameraShot[], Number(body.atTime ?? 0));
          send(200, result);
          return;
        }
        if (p === '/api/export/html') {
          const exported = this.isStudioConnected()
            ? ((await this.sendCommand('export_playable_game', body)) as { title: string; entityCount: number; bytes: number; html: string })
            : this.headless.exportPlayableHtml({
                title: typeof body.title === 'string' ? body.title : undefined,
                subtitle: typeof body.subtitle === 'string' ? body.subtitle : undefined,
              });
          const outputPath = typeof body.outputPath === 'string' ? body.outputPath : 'playable-game.html';
          const savedPath = saveOutputText(outputPath, exported.html);
          send(200, { status: 'exported', title: exported.title, entityCount: exported.entityCount, bytes: exported.bytes, savedPath });
          return;
        }
      }

      send(404, { error: `Unknown endpoint ${req.method} ${url.pathname}` });
    } catch (err) {
      send(400, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  private buildOpenApiSpec(): Record<string, unknown> {
    return {
      openapi: '3.1.0',
      info: {
        title: 'DuMalEngine Universal Agent API',
        version: '0.2.0-beta.1',
        description: 'HTTP REST interface to DuMalEngine (works live with Three.js Studio or 100% headlessly in Node for Python, LangChain, CrewAI, AutoGen, OpenAI, and shell harnesses).',
      },
      servers: [{ url: `http://127.0.0.1:${this.getBoundPort()}` }],
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      },
      security: [{ bearerAuth: [] }],
      paths: {
        '/api/capabilities': { get: { summary: 'List engine subsystems, archetypes, and endpoints' } },
        '/api/scene': { get: { summary: 'Get current 3D scene snapshot' } },
        '/api/world/generate': { post: { summary: 'Generate a deterministic playable 3D world from 5 archetypes' } },
        '/api/blueprint/apply': { post: { summary: 'Apply a declarative SceneBlueprint JSON' } },
        '/api/blueprint/export': { get: { summary: 'Export current scene as a SceneBlueprint JSON' } },
        '/api/spatial/query': { post: { summary: 'Run raycast, nearby, line_of_sight, snap_to_ground, or audit_scene' } },
        '/api/checkpoint': { post: { summary: 'Save/restore checkpoints or undo/redo' } },
        '/api/simulate/step': { post: { summary: 'Advance 3D ECS simulation deterministically' } },
        '/api/cinematic/direct': { post: { summary: 'Evaluate a multi-shot camera sequence (including dolly_zoom)' } },
        '/api/export/html': { post: { summary: 'Export current scene as a standalone playable HTML5 3D game' } },
      },
    };
  }

  async stop(): Promise<void> {
    this.rejectPending(new Error('Bridge shutting down'));
    if (this.studioSocket) {
      this.studioSocket.close();
      this.studioSocket = null;
    }
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}

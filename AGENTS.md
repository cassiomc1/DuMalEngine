# AGENTS.md — DuMalEngine AI Agent & Harness Guide

DuMalEngine is a unified 2D + 3D game engine (`web/`, `mcp-server/`, `colab-renderer/`, `src/`) built so **any AI agent or harness** can author, audit, simulate, playtest, and ship playable games — with or without a browser.

## 4 Ways Any Agent / Harness Can Drive DuMalEngine

1. **MCP Server (`stdio`)** — Claude Code, Claude Desktop, Cursor, Windsurf, Cline, Zed, Antigravity, LangGraph/OpenAI Agents:
   - Build: `cd mcp-server && npm install && npm run build`
   - Entrypoint: `node mcp-server/dist/index.js`
   - **Works 100% headlessly** (zero browser required) for world generation, blueprints, spatial QA, checkpoints, 3D simulation stepping, cinematic directing, and standalone HTML5 game export.
   - Connect the browser Studio (`cd web && npm run dev`, open with `?bridgeToken=<token>`) when you also want live WebGL viewport captures (`dumal_capture_viewport`) or interactive 2D playtesting.
2. **Universal CLI (`dumal`)** — Codex, Aider, Devin, SWE-agent, CI/CD, or any shell agent:
   - `node mcp-server/dist/cli.js capabilities`
   - `node mcp-server/dist/cli.js world generate cyberpunk_alley --seed=neon-1 --out-blueprint=level.json --out-html=game.html`
   - `node mcp-server/dist/cli.js audit level.json --min-score=90`
   - `node mcp-server/dist/cli.js export level.json --out=game.html --title="Neon Escape"`
   - `node mcp-server/dist/cli.js serve --port=4173` (starts HTTP REST + OpenAPI + Studio WebSocket server)
3. **Local HTTP REST + OpenAPI 3.1 API** — Python, LangChain, CrewAI, AutoGen, OpenAI/Gemini tool-calling, `curl`:
   - `GET http://127.0.0.1:4173/openapi.json` (auto-discover all endpoints)
   - `GET /health`
   - Authenticated with `Authorization: Bearer <bridgeToken>` or `?token=<bridgeToken>`:
     - `GET /api/capabilities`, `GET /api/scene`, `GET /api/blueprint/export`
     - `POST /api/world/generate`, `POST /api/blueprint/apply`, `POST /api/spatial/query`
     - `POST /api/checkpoint`, `POST /api/simulate/step`, `POST /api/cinematic/direct`, `POST /api/export/html`
4. **TypeScript SDK (`dumalengine`)** — Direct code authoring & headless Vitest verification:
   - `web/src/index.ts` exports all **24 unified subsystems** (Three.js 3D, 2D Engine, `SceneBlueprint`, `SceneHistory`, `SpatialOracle`, `EventBus`, `GameRulesEngine`, `ProceduralAudio`, `ProceduralWorldGen`, `NPCBrain`, `CinematicDirector`, `GameExporter`, `PlaytestRecorder`, `NavigationField`, `FelonySystem`, `DistrictSurvey`, `Arsenal`, etc.).

## Verification Commands

```bash
# Web SDK & Studio (113+ headless Vitest tests, typecheck, app + library build)
cd web && npm run typecheck && npm test && npm run build && npm run build:lib

# MCP Server, REST API, Headless Engine & CLI
cd mcp-server && npm run typecheck && npm test && npm run build
```

## Recommended Autonomous Game-Building Loop

1. Generate a base world (`dumal_generate_world` or `dumal world generate`) or compose a `SceneBlueprint` (`dumal_apply_blueprint`).
2. Run `dumal_spatial_query` with `query: "audit_scene"` and fix any floating/overlapping entities (`snap_to_ground` / `dumal_update_entity`).
3. Step simulation (`dumal_step_simulation`) and direct camera angles (`dumal_direct_cinematic` + `dumal_capture_viewport` if Studio is open).
4. Save a checkpoint (`dumal_scene_checkpoint`) and compile a standalone playable game (`dumal_export_playable_game` or `dumal export`).

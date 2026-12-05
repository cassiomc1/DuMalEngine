#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { DuMalSceneStore, inspectBinaryAsset } from './state.js';
import { StudioBridgeServer } from './bridge.js';
import {
  HEADLESS_WORLD_ARCHETYPES,
  HeadlessDuMalEngine,
  type HeadlessSceneBlueprint,
  type HeadlessWorldArchetype,
} from './headlessEngine.js';

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (args[i + 1] && !args[i + 1].startsWith('--')) {
        flags[a.slice(2)] = args[++i];
      } else {
        flags[a.slice(2)] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function printJson(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

function printUsage(): void {
  printJson({
    cli: 'dumal',
    description: 'Universal headless CLI for DuMalEngine — usable by any shell, Python, CI, or AI agent harness without MCP or a browser.',
    commands: [
      'dumal capabilities',
      'dumal world generate <archetype> [--seed=dumal-001] [--difficulty=2] [--density=1.0] [--out-blueprint=level.json] [--out-html=game.html]',
      'dumal audit <blueprint.json> [--ground-y=0] [--min-score=0]',
      'dumal export <blueprint.json> --out=<game.html> [--title="My Game"]',
      'dumal inspect <asset.binmsh|asset.tex>',
      'dumal serve [--port=4173]',
    ],
    archetypes: HEADLESS_WORLD_ARCHETYPES,
  });
}

async function main(): Promise<void> {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const [cmd, sub, arg3] = positional;

  if (!cmd || cmd === 'help' || flags.help) {
    printUsage();
    return;
  }

  const store = new DuMalSceneStore();
  const engine = new HeadlessDuMalEngine(store);

  if (cmd === 'capabilities') {
    printJson({
      engine: 'DuMalEngine',
      version: '0.2.0-beta.1',
      subsystems: 24,
      modes: ['mcp-stdio', 'http-rest-openapi', 'cli-headless', 'typescript-sdk', 'studio-browser'],
      worldArchetypes: HEADLESS_WORLD_ARCHETYPES,
    });
    return;
  }

  if (cmd === 'world' && sub === 'generate') {
    const archetype = (arg3 ?? 'haunted_highway') as HeadlessWorldArchetype;
    if (!HEADLESS_WORLD_ARCHETYPES.includes(archetype)) {
      throw new Error(`Unknown archetype "${archetype}". Available: ${HEADLESS_WORLD_ARCHETYPES.join(', ')}`);
    }
    const seed = typeof flags.seed === 'string' ? flags.seed : 'dumal-001';
    const density = flags.density ? Number(flags.density) : 1.0;
    const diffRaw = flags.difficulty ? Number(flags.difficulty) : 2;
    const difficulty = (diffRaw === 1 || diffRaw === 2 || diffRaw === 3 ? diffRaw : 2) as 1 | 2 | 3;

    const generated = engine.generateWorld({ archetype, seed, density, difficulty, clearExisting: true });
    let blueprintPath: string | null = null;
    let htmlPath: string | null = null;

    if (typeof flags['out-blueprint'] === 'string') {
      blueprintPath = path.resolve(flags['out-blueprint']);
      fs.mkdirSync(path.dirname(blueprintPath), { recursive: true });
      fs.writeFileSync(blueprintPath, JSON.stringify(generated.blueprint, null, 2), 'utf-8');
    }

    if (typeof flags['out-html'] === 'string') {
      const exported = engine.exportPlayableHtml({
        title: typeof flags.title === 'string' ? flags.title : generated.blueprint.name,
        spawnPoint: generated.spawnPoint,
      });
      htmlPath = path.resolve(flags['out-html']);
      fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
      fs.writeFileSync(htmlPath, exported.html, 'utf-8');
    }

    const audit = engine.spatialQuery({ query: 'audit_scene' });
    printJson({
      status: 'generated',
      archetype: generated.archetype,
      seed: generated.seed,
      spawnPoint: generated.spawnPoint,
      entityCount: generated.applied.totalEntities,
      objectives: generated.objectives.length,
      auditScore: audit.score,
      blueprintPath,
      htmlPath,
    });
    return;
  }

  if (cmd === 'audit') {
    if (!sub) throw new Error('Usage: dumal audit <blueprint.json> [--ground-y=0] [--min-score=0]');
    const bp = JSON.parse(fs.readFileSync(path.resolve(sub), 'utf-8')) as HeadlessSceneBlueprint;
    engine.applyBlueprint(bp, { clearExisting: true });
    const report = engine.spatialQuery({
      query: 'audit_scene',
      groundY: flags['ground-y'] !== undefined ? Number(flags['ground-y']) : 0,
    });
    printJson(report);
    const minScore = flags['min-score'] !== undefined ? Number(flags['min-score']) : 0;
    if (typeof report.score === 'number' && report.score < minScore) {
      process.exitCode = 2;
    }
    return;
  }

  if (cmd === 'export') {
    if (!sub) throw new Error('Usage: dumal export <blueprint.json> --out=<game.html> [--title="My Game"]');
    const bp = JSON.parse(fs.readFileSync(path.resolve(sub), 'utf-8')) as HeadlessSceneBlueprint;
    engine.applyBlueprint(bp, { clearExisting: true });
    const exported = engine.exportPlayableHtml({
      title: typeof flags.title === 'string' ? flags.title : bp.name,
      subtitle: typeof flags.subtitle === 'string' ? flags.subtitle : bp.description,
    });
    const out = path.resolve(typeof flags.out === 'string' ? flags.out : 'playable-game.html');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, exported.html, 'utf-8');
    printJson({ status: 'exported', title: exported.title, entityCount: exported.entityCount, bytes: exported.bytes, out });
    return;
  }

  if (cmd === 'inspect') {
    if (!sub) throw new Error('Usage: dumal inspect <asset.binmsh|asset.tex>');
    printJson(inspectBinaryAsset(sub));
    return;
  }

  if (cmd === 'serve') {
    const port = flags.port ? Number(flags.port) : Number(process.env.DUMAL_BRIDGE_PORT ?? 4173);
    const bridge = new StudioBridgeServer(store, port);
    await bridge.start();
    printJson({
      status: 'listening',
      port: bridge.getBoundPort(),
      token: bridge.getBridgeToken(),
      openapi: `http://127.0.0.1:${bridge.getBoundPort()}/openapi.json`,
      studioWs: `ws://127.0.0.1:${bridge.getBoundPort()}/ws/studio?token=${bridge.getBridgeToken()}`,
    });
    const shutdown = async () => {
      await bridge.stop();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run "dumal help" for usage.`);
}

main().catch((err) => {
  process.stderr.write(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) + '\n');
  process.exit(1);
});

import type { GameRulesConfig } from './GameRulesEngine';
import type { SceneBlueprint, Vec3Tuple } from './SceneBlueprint';

export interface PlayableExportOptions {
  title?: string;
  subtitle?: string;
  spawnPoint?: Vec3Tuple;
  rules?: GameRulesConfig;
  playerSpeed?: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * Compiles any DuMalEngine SceneBlueprint (+ optional GameRulesConfig) into a single,
 * zero-build, standalone playable HTML5 3D game file with Three.js, WASD + mouse-look controls,
 * animated behaviors, HUD, collectibles/hazards, and procedural Web Audio SFX.
 */
export function exportPlayableHtmlGame(blueprint: SceneBlueprint, options: PlayableExportOptions = {}): string {
  const title = escapeHtml(options.title ?? blueprint.name ?? 'DuMalEngine Playable Build');
  const subtitle = escapeHtml(options.subtitle ?? blueprint.description ?? 'Created with DuMalEngine AI-First Game Engine');
  const spawnPoint = options.spawnPoint ?? [0, 1.2, 12];
  const playerSpeed = options.playerSpeed ?? 7.5;
  const payload = safeJsonForScript({
    blueprint,
    rules: options.rules ?? null,
    spawnPoint,
    playerSpeed,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} — DuMalEngine</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 100%; height: 100%; overflow: hidden; background: #050810; color: #e2e8f0; font-family: system-ui, -apple-system, sans-serif; }
    #hud { position: fixed; inset: 0; pointer-events: none; padding: 16px; display: flex; flex-direction: column; justify-content: space-between; }
    .top-bar { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
    .card { background: rgba(10, 15, 28, 0.78); backdrop-filter: blur(8px); border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 10px; padding: 10px 14px; }
    h1 { font-size: 16px; color: #38bdf8; letter-spacing: 0.04em; }
    .sub { font-size: 12px; color: #94a3b8; margin-top: 2px; max-width: 360px; }
    .stats { display: flex; gap: 14px; font-size: 13px; font-weight: 600; }
    .stat span { color: #38bdf8; }
    .controls { align-self: center; font-size: 12px; color: #cbd5e1; }
    #banner { position: fixed; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(2, 6, 23, 0.78); backdrop-filter: blur(6px); pointer-events: auto; }
    #banner.show { display: flex; }
    .modal { text-align: center; padding: 28px 36px; border-radius: 14px; background: #0f172a; border: 1px solid #38bdf8; max-width: 420px; }
    .modal h2 { font-size: 26px; margin-bottom: 8px; }
    .modal p { color: #94a3b8; margin-bottom: 18px; }
    .modal button { background: #38bdf8; color: #020617; border: none; padding: 10px 22px; border-radius: 8px; font-weight: 700; cursor: pointer; }
  </style>
  <script type="importmap">
    {
      "imports": {
        "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js"
      }
    }
  </script>
</head>
<body>
  <div id="hud">
    <div class="top-bar">
      <div class="card">
        <h1>${title}</h1>
        <div class="sub">${subtitle}</div>
      </div>
      <div class="card stats" id="stats">
        <div class="stat">HP <span id="hp">100</span></div>
        <div class="stat">SCORE <span id="score">0</span></div>
        <div class="stat">OBJ <span id="obj">0/0</span></div>
      </div>
    </div>
    <div class="card controls">WASD / Arrows: Move &nbsp;|&nbsp; Drag Mouse: Look &nbsp;|&nbsp; Shift: Sprint &nbsp;|&nbsp; R: Restart</div>
  </div>
  <div id="banner">
    <div class="modal">
      <h2 id="banner-title">VICTORY</h2>
      <p id="banner-reason"></p>
      <button id="restart-btn">Play Again</button>
    </div>
  </div>

  <script type="module">
    import * as THREE from 'three';

    const GAME_DATA = ${payload};
    const { blueprint, rules, spawnPoint, playerSpeed } = GAME_DATA;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = blueprint.atmosphere?.exposure ?? 1.15;
    document.body.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const fogColor = blueprint.atmosphere?.fogColor ?? '#0d1524';
    scene.background = new THREE.Color(fogColor);
    scene.fog = new THREE.FogExp2(fogColor, blueprint.atmosphere?.fogDensity ?? 0.02);

    const camera = new THREE.PerspectiveCamera(blueprint.camera?.fov ?? 65, window.innerWidth / window.innerHeight, 0.1, 400);
    scene.add(new THREE.HemisphereLight('#94a3b8', '#0f172a', 0.65));
    const sun = new THREE.DirectionalLight('#ffcf99', 1.4);
    sun.position.set(18, 28, 12);
    sun.castShadow = true;
    scene.add(sun);

    const audioCtx = typeof AudioContext !== 'undefined' ? new AudioContext() : null;
    function playTone(freqStart, freqEnd, dur = 0.16) {
      if (!audioCtx) return;
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freqStart, now);
      osc.frequency.exponentialRampToValueAtTime(freqEnd, now + dur);
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    function makeGeo(kind) {
      switch (kind) {
        case 'sphere': return new THREE.SphereGeometry(0.5, 24, 18);
        case 'cylinder': return new THREE.CylinderGeometry(0.5, 0.5, 1, 20);
        case 'cone': return new THREE.ConeGeometry(0.5, 1, 20);
        case 'plane': return new THREE.PlaneGeometry(1, 1);
        case 'torus': return new THREE.TorusGeometry(0.45, 0.16, 14, 28);
        case 'capsule': return new THREE.CapsuleGeometry(0.35, 0.7, 8, 16);
        case 'ring': return new THREE.RingGeometry(0.3, 0.5, 24);
        default: return new THREE.BoxGeometry(1, 1, 1);
      }
    }

    const dynamicEntries = [];
    const entityMap = new Map();

    function buildNode(node) {
      const pos = node.position ?? [0, 0, 0];
      const rot = node.rotation ?? [0, 0, 0];
      const scl = node.scale ?? [1, 1, 1];
      let obj;
      if (node.kind === 'point_light' || node.kind === 'spot_light') {
        const color = node.light?.color ?? '#ffaa55';
        const light = node.kind === 'spot_light'
          ? new THREE.SpotLight(color, node.light?.intensity ?? 25, node.light?.distance ?? 30)
          : new THREE.PointLight(color, node.light?.intensity ?? 25, node.light?.distance ?? 30);
        obj = new THREE.Group();
        obj.add(light);
        obj.userData.light = light;
        obj.userData.baseIntensity = node.light?.intensity ?? 25;
      } else if (node.kind === 'group') {
        obj = new THREE.Group();
        for (const c of node.children ?? []) obj.add(buildNode(c));
      } else {
        const mat = new THREE.MeshStandardMaterial({
          color: node.material?.color ?? '#94a3b8',
          emissive: node.material?.emissive ?? '#000000',
          emissiveIntensity: node.material?.emissiveIntensity ?? 0,
          roughness: node.material?.roughness ?? 0.55,
          metalness: node.material?.metalness ?? 0.15,
          side: node.material?.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
        });
        obj = new THREE.Mesh(makeGeo(node.kind), mat);
        obj.castShadow = true;
        obj.receiveShadow = true;
        for (const c of node.children ?? []) obj.add(buildNode(c));
      }
      obj.name = node.name;
      obj.position.set(pos[0], pos[1], pos[2]);
      obj.rotation.set(rot[0], rot[1], rot[2]);
      obj.scale.set(scl[0], scl[1], scl[2]);
      return obj;
    }

    for (const node of blueprint.entities) {
      const obj = buildNode(node);
      scene.add(obj);
      entityMap.set(node.name, { obj, node, tags: new Set(node.tags ?? []), alive: true });
      if (node.behavior) {
        dynamicEntries.push({ obj, behavior: node.behavior, basePos: [...(node.position ?? [0, 0, 0])], seg: 0, dir: 1 });
      }
    }

    const player = { x: spawnPoint[0], y: Math.max(1.5, spawnPoint[1] + 0.5), z: spawnPoint[2], yaw: 0, pitch: -0.05 };
    const keys = new Set();
    let dragging = false;
    let lastX = 0, lastY = 0;
    let hp = rules?.vars?.health ?? 100;
    let score = 0;
    let collected = 0;
    let status = 'playing';
    let lastHitTime = -10;
    const totalCollectibles = [...entityMap.values()].filter((e) => e.tags.has('collectible')).length;

    const hpEl = document.getElementById('hp');
    const scoreEl = document.getElementById('score');
    const objEl = document.getElementById('obj');
    const banner = document.getElementById('banner');
    const bannerTitle = document.getElementById('banner-title');
    const bannerReason = document.getElementById('banner-reason');
    document.getElementById('restart-btn').addEventListener('click', () => location.reload());

    function updateHud() {
      hpEl.textContent = String(Math.max(0, Math.round(hp)));
      scoreEl.textContent = String(score);
      objEl.textContent = collected + '/' + totalCollectibles;
    }
    updateHud();

    window.addEventListener('keydown', (e) => {
      keys.add(e.code);
      if (e.code === 'KeyR') location.reload();
    });
    window.addEventListener('keyup', (e) => keys.delete(e.code));
    window.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
    window.addEventListener('pointerup', () => { dragging = false; });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      player.yaw -= (e.clientX - lastX) * 0.005;
      player.pitch = Math.max(-1.1, Math.min(1.1, player.pitch - (e.clientY - lastY) * 0.004));
      lastX = e.clientX; lastY = e.clientY;
    });
    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });

    let elapsed = 0;
    let lastTs = performance.now();

    function animate(ts) {
      requestAnimationFrame(animate);
      const dt = Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;
      elapsed += dt;

      if (status === 'playing') {
        const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight')) ? playerSpeed * 1.65 : playerSpeed;
        const fwd = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
        const strafe = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
        const sinY = Math.sin(player.yaw), cosY = Math.cos(player.yaw);
        player.x += (-sinY * fwd + cosY * strafe) * speed * dt;
        player.z += (-cosY * fwd - sinY * strafe) * speed * dt;
      }

      for (const d of dynamicEntries) {
        const b = d.behavior;
        if (b.type === 'spin') d.obj.rotation[b.axis ?? 'y'] += dt * (b.speed ?? 1.2);
        else if (b.type === 'float') {
          d.obj.position.y = d.basePos[1] + Math.sin(elapsed * (b.frequency ?? 2)) * (b.amplitude ?? 0.3);
          d.obj.rotation.y += dt * (b.spinSpeed ?? 0.8);
        } else if (b.type === 'orbit') {
          const c = b.center ?? [0, d.basePos[1], 0];
          const a = elapsed * (b.speed ?? 1);
          d.obj.position.set(c[0] + Math.cos(a) * (b.radius ?? 5), b.height ?? c[1], c[2] + Math.sin(a) * (b.radius ?? 5));
        } else if (b.type === 'patrol' && b.waypoints?.length >= 2) {
          const next = b.waypoints[d.seg + d.dir] ?? b.waypoints[0];
          const dx = next[0] - d.obj.position.x, dy = next[1] - d.obj.position.y, dz = next[2] - d.obj.position.z;
          const dist = Math.hypot(dx, dy, dz);
          const step = (b.speed ?? 2.5) * dt;
          if (dist <= step) {
            d.obj.position.set(next[0], next[1], next[2]);
            d.seg += d.dir;
            if (d.seg >= b.waypoints.length - 1) d.dir = -1;
            else if (d.seg <= 0) d.dir = 1;
          } else {
            d.obj.position.x += (dx / dist) * step;
            d.obj.position.y += (dy / dist) * step;
            d.obj.position.z += (dz / dist) * step;
          }
        } else if (b.type === 'flicker' && d.obj.userData.light) {
          d.obj.userData.light.intensity = Math.max(1, d.obj.userData.baseIntensity + Math.sin(elapsed * (b.speed ?? 12)) * (b.amount ?? 6));
        }
      }

      if (status === 'playing') {
        for (const entry of entityMap.values()) {
          if (!entry.alive) continue;
          const dist = Math.hypot(entry.obj.position.x - player.x, entry.obj.position.z - player.z);
          if (entry.tags.has('collectible') && dist < 1.8) {
            entry.alive = false;
            entry.obj.visible = false;
            collected++;
            score += 100;
            playTone(520, 1040, 0.16);
            updateHud();
            if (totalCollectibles > 0 && collected >= totalCollectibles) {
              status = 'won';
              playTone(440, 880, 0.4);
              bannerTitle.textContent = 'VICTORY!';
              bannerReason.textContent = 'All ' + totalCollectibles + ' objectives secured! Final score: ' + score;
              banner.classList.add('show');
            }
          } else if (entry.tags.has('hazard') && dist < 1.6 && elapsed - lastHitTime > 1.0) {
            lastHitTime = elapsed;
            hp -= 25;
            playTone(160, 45, 0.2);
            updateHud();
            if (hp <= 0) {
              status = 'lost';
              bannerTitle.textContent = 'DEFEATED';
              bannerReason.textContent = 'You were overtaken in the dark.';
              banner.classList.add('show');
            }
          }
        }
      }

      camera.position.set(player.x, player.y, player.z);
      camera.rotation.order = 'YXZ';
      camera.rotation.y = player.yaw;
      camera.rotation.x = player.pitch;
      renderer.render(scene, camera);
    }
    requestAnimationFrame(animate);
  </script>
</body>
</html>`;
}

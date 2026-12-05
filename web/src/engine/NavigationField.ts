/**
 * DuMalEngine — REDRIVER2 Incremental Navigation Field (Driver 2 Cop Pathfinder)
 *
 * Driver 2's cops never run a search of their own. `UpdateCopMap` keeps **one** distance field on
 * the map and spreads it outwards from the player a few nodes per 1/60 s frame (`iterate`, the
 * `dunyet` scan budget, `pathIterations`), and every cop only reads where the ground goes downhill
 * (`getInterpolatedDistance`, `getHeadingToPlayer`). The field is never cleared: when the player has
 * moved, the surviving distances are aged (`distanceCache[i] + 8192`) and invalidated cell by cell
 * (`BloodyHell`) so the wavefront keeps up with a moving target instead of recomputing the map.
 *
 * This is the same idea on the engine's own hex lattice, in world units: a target-anchored cost field
 * in the XZ plane, spread with a per-update node budget, aged by the distance the target moved (the
 * triangle inequality keeps an aged value an over-estimate, so the wavefront can only lower it back
 * to the truth), sampled inside a lattice triangle and read as a downhill heading for steering. One
 * field serves every pursuer in a district, so a hundred chasers cost one wavefront, not a hundred
 * searches.
 *
 * `findPath()` in `IsoGrid` trades the other way: one exact A* route for one actor. Plan with it
 * when a route is what is wanted; read this field when the target keeps moving and every agent only
 * needs to know where the ground goes down.
 *
 * The field is an approximation on purpose, as the original is: `sample()` is worth a cell on the
 * coarse spots and over-estimates far from the target until the wavefront reaches there again.
 */

const SQRT3_2 = Math.sqrt(3) / 2;

/** The six edges of the axial hex lattice, each one `cellSize` long (the original's `dirs[6]`). */
const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, -1],
  [-1, 1],
];

export interface NavigationFieldOptions {
  /** Lattice cells across, along the axial q axis. */
  cols: number;
  /** Lattice cells down, along the axial r axis. */
  rows: number;
  /** World units between two lattice nodes (default 4, a road lane). */
  cellSize?: number;
  /** World position of node (0, 0), x (default 0). */
  originX?: number;
  /** World position of node (0, 0), z (default 0). */
  originZ?: number;
  /** Nodes expanded per `update()` (default 64; the original spends 36–200 per frame). */
  expansionsPerFrame?: number;
  /** A pass that has not settled restarts after this many updates (default 250, the original's `pathFrames`). */
  restartAfterFrames?: number;
  /** Distance added to the whole field on every pass, on top of the distance the target moved (default one cell). */
  agingStep?: number;
  /** The target has to move this far (or a pass has to age) before the field is re-seeded (default one cell). */
  reseedDistance?: number;
  /** Extra cost multiplier per node, above 1 for rough ground (default 1 everywhere). */
  costOf?: (q: number, r: number) => number;
}

export interface NavigationFieldUpdate {
  /** Lattice nodes expanded by this update. */
  expanded: number;
  /** No node is left in the pass: every reachable node holds the cost the wavefront found. */
  settled: boolean;
  /** This update aged the field and re-seeded it from the target. */
  restarted: boolean;
}

export interface NavigationGradient {
  /** Slope of the cost towards +x, in cost per world unit (uphill). */
  x: number;
  /** Slope of the cost towards +z, in cost per world unit (uphill). */
  z: number;
}

/**
 * A target-anchored cost field over a hex lattice, spread a few nodes per update and shared by every
 * agent in the district. Costs are per step *out of* a node, so `costOf` above 1 makes a node slow to
 * leave (rough ground, a crowded lane) and a blocked node cannot be entered at all.
 */
export class NavigationField {
  readonly cols: number;
  readonly rows: number;
  readonly cellSize: number;
  readonly originX: number;
  readonly originZ: number;
  readonly expansionsPerFrame: number;
  readonly restartAfterFrames: number;
  readonly agingStep: number;
  readonly reseedDistance: number;

  /** Cost from every lattice node to the target; `Infinity` before the wavefront reaches it. */
  private readonly distances: Float32Array;
  /** 1 when the node cannot be entered. */
  private readonly blockedNodes: Uint8Array;
  /** Cost of one step out of each node, `cellSize` scaled by `costOf`. */
  private readonly stepCosts: Float32Array;
  /** Pass that last settled each node, so a node is only expanded once per pass. */
  private readonly closedPass: Uint32Array;
  /** Binary heap over node indices, keyed by `distances`. */
  private readonly heapNodes: Int32Array;
  /** Heap slot of each node, or -1 when it is not in the heap. */
  private readonly heapSlot: Int32Array;

  private heapSize = 0;
  private pass = 0;
  private frames = 0;
  private hasPassed = false;
  private pendingPass = false;
  private hasTarget = false;
  private targetX = 0;
  private targetZ = 0;
  private targetQ = 0;
  private targetR = 0;
  /** Target the running pass was seeded from, so ageing follows the distance the target really moved. */
  private passX = 0;
  private passZ = 0;

  constructor(options: NavigationFieldOptions) {
    const cols = Math.floor(options.cols);
    const rows = Math.floor(options.rows);
    if (!(cols > 0) || !(rows > 0)) {
      throw new Error('NavigationField needs at least one cell in each direction');
    }

    this.cols = cols;
    this.rows = rows;
    this.cellSize = Math.max(1e-3, options.cellSize ?? 4);
    this.originX = options.originX ?? 0;
    this.originZ = options.originZ ?? 0;
    this.expansionsPerFrame = Math.max(1, Math.floor(options.expansionsPerFrame ?? 64));
    this.restartAfterFrames = Math.max(1, Math.floor(options.restartAfterFrames ?? 250));
    this.agingStep = Math.max(0, options.agingStep ?? this.cellSize);
    this.reseedDistance = Math.max(0, options.reseedDistance ?? this.cellSize);

    const nodes = cols * rows;
    this.distances = new Float32Array(nodes).fill(Infinity);
    this.blockedNodes = new Uint8Array(nodes);
    this.stepCosts = new Float32Array(nodes).fill(this.cellSize);
    this.closedPass = new Uint32Array(nodes);
    this.heapNodes = new Int32Array(nodes);
    this.heapSlot = new Int32Array(nodes).fill(-1);

    if (options.costOf) {
      for (let r = 0; r < rows; r++) {
        for (let q = 0; q < cols; q++) {
          const multiplier = options.costOf(q, r);
          this.stepCosts[r * cols + q] = this.cellSize * (Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1);
        }
      }
    }
  }

  /** Lattice nodes in the field. */
  get nodes(): number {
    return this.cols * this.rows;
  }

  /** Passes the field has run since it was built (`pathFrames`). */
  get passes(): number {
    return this.pass;
  }

  /** True when the wavefront has no node left in the current pass. */
  get settled(): boolean {
    return this.hasTarget && this.heapSize === 0;
  }

  /** The point every cost in the field is measured to, or `null` before `setTarget()`. */
  get target(): { x: number; z: number } | null {
    return this.hasTarget ? { x: this.targetX, z: this.targetZ } : null;
  }

  /** World x of the lattice node (q, r). */
  nodeX(q: number, r: number): number {
    return this.originX + this.cellSize * (q + r / 2);
  }

  /** World z of the lattice node (q, r): the row alone sets it, as on any hex lattice. */
  nodeZ(_q: number, r: number): number {
    return this.originZ + this.cellSize * SQRT3_2 * r;
  }

  /** Lattice node nearest a world point. */
  nodeAt(x: number, z: number): { q: number; r: number } {
    const r = Math.round((z - this.originZ) / (this.cellSize * SQRT3_2));
    return { q: Math.round((x - this.originX) / this.cellSize - r / 2), r };
  }

  /**
   * Moves the target the field is measured to. A target that has not left `reseedDistance` keeps the
   * running pass (the field is off by at most that distance); a real move restarts it on the next
   * `update()` and ages the whole field by how far the target went.
   */
  setTarget(x: number, z: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const moved = this.hasTarget ? Math.hypot(x - this.targetX, z - this.targetZ) : 0;
    this.targetX = x;
    this.targetZ = z;
    this.targetR = (z - this.originZ) / (this.cellSize * SQRT3_2);
    this.targetQ = (x - this.originX) / this.cellSize - this.targetR / 2;
    this.hasTarget = true;
    if (!this.hasPassed || moved >= this.reseedDistance) this.pendingPass = true;
  }

  /** Blocks or unblocks a lattice node; changing one starts a pass that reroutes around it. */
  setBlocked(q: number, r: number, blocked = true): boolean {
    if (!this.contains(q, r)) return false;
    const node = r * this.cols + q;
    const next = blocked ? 1 : 0;
    if (this.blockedNodes[node] === next) return false;
    this.blockedNodes[node] = next;
    // The node can no longer be trusted either way: let the wavefront reach it again.
    this.distances[node] = Infinity;
    this.pendingPass = true;
    return true;
  }

  isBlocked(q: number, r: number): boolean {
    return this.contains(q, r) && this.blockedNodes[r * this.cols + q] !== 0;
  }

  /**
   * Re-marks the nodes within `radius` of a world point from a world-space obstacle query, the way
   * the original refreshes the cells around the player (`BloodyHell`, `WunCell`) instead of the whole
   * obstacle map. Returns how many nodes changed.
   */
  probe(x: number, z: number, radius: number, isBlocked: (x: number, z: number) => boolean): number {
    const reach = Math.abs(radius);
    const centre = this.nodeAt(x, z);
    const span = Math.ceil(reach / this.cellSize) + 1;
    let changed = 0;
    for (let r = centre.r - span; r <= centre.r + span; r++) {
      for (let q = centre.q - span; q <= centre.q + span; q++) {
        if (!this.contains(q, r)) continue;
        const nx = this.nodeX(q, r);
        const nz = this.nodeZ(q, r);
        if (Math.abs(nx - x) > reach || Math.abs(nz - z) > reach) continue;
        if (this.setBlocked(q, r, isBlocked(nx, nz))) changed++;
      }
    }
    return changed;
  }

  /** Cost from a lattice node to the target, `Infinity` while the wavefront has not reached it. */
  distanceOf(q: number, r: number): number {
    return this.contains(q, r) ? this.distances[r * this.cols + q] : Infinity;
  }

  /**
   * Cost from a world point to the target, interpolated inside the lattice triangle that holds the
   * point (the original's `getInterpolatedDistance`): unknown corners are dropped and the remaining
   * weights renormalised, so a point beside an obstacle still reads a value.
   */
  sample(x: number, z: number): number {
    const r = (z - this.originZ) / (this.cellSize * SQRT3_2);
    const q = (x - this.originX) / this.cellSize - r / 2;
    const q0 = Math.floor(q);
    const r0 = Math.floor(r);
    const fq = q - q0;
    const fr = r - r0;

    let aq: number;
    let ar: number;
    let aw: number;
    let bq: number;
    let br: number;
    let bw: number;
    let cq: number;
    let cr: number;
    let cw: number;
    if (fq + fr <= 1) {
      aq = q0;
      ar = r0;
      aw = 1 - fq - fr;
      bq = q0 + 1;
      br = r0;
      bw = fq;
      cq = q0;
      cr = r0 + 1;
      cw = fr;
    } else {
      aq = q0 + 1;
      ar = r0;
      aw = 1 - fr;
      bq = q0;
      br = r0 + 1;
      bw = 1 - fq;
      cq = q0 + 1;
      cr = r0 + 1;
      cw = fq + fr - 1;
    }

    let total = 0;
    let weight = 0;
    const da = this.distanceOf(aq, ar);
    if (Number.isFinite(da)) {
      total += da * aw;
      weight += aw;
    }
    const db = this.distanceOf(bq, br);
    if (Number.isFinite(db)) {
      total += db * bw;
      weight += bw;
    }
    const dc = this.distanceOf(cq, cr);
    if (Number.isFinite(dc)) {
      total += dc * cw;
      weight += cw;
    }
    return weight > 1e-9 ? total / weight : Infinity;
  }

  /** Uphill slope of the field at a world point, or `null` while the field says nothing there. */
  gradientAt(x: number, z: number): NavigationGradient | null {
    const step = this.cellSize * 0.5;
    const left = this.sample(x - step, z);
    const right = this.sample(x + step, z);
    const back = this.sample(x, z - step);
    const front = this.sample(x, z + step);
    if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
    if (!Number.isFinite(back) || !Number.isFinite(front)) return null;
    return { x: (right - left) / (2 * step), z: (front - back) / (2 * step) };
  }

  /**
   * Heading to steer towards the target, as `Math.atan2(dz, dx)` gives it: `dx = cos`, `dz = sin`.
   * The field's downhill slope wins; where the field knows nothing, this falls back to the straight
   * bearing to the target, exactly as the original does when a node has no distance yet. `null` when
   * the field has no target at all.
   */
  headingTo(x: number, z: number): number | null {
    const gradient = this.gradientAt(x, z);
    if (gradient && Math.hypot(gradient.x, gradient.z) > 1e-6) {
      return Math.atan2(-gradient.z, -gradient.x);
    }
    if (this.hasTarget) {
      return Math.atan2(this.targetZ - z, this.targetX - x);
    }
    return null;
  }

  /** Advances the wavefront by at most `expansionsPerFrame` nodes. */
  update(): NavigationFieldUpdate {
    this.frames++;
    let restarted = false;
    let expanded = 0;

    if (this.hasTarget) {
      // The original restarts a pass that is still running every ~250 frames: the approximation has
      // drifted by then, and the packed distances are aged so the wavefront can correct them.
      if (this.pendingPass || (this.heapSize > 0 && this.frames >= this.restartAfterFrames)) {
        this.beginPass();
        restarted = true;
      }

      while (expanded < this.expansionsPerFrame && this.heapSize > 0) {
        const node = this.heapPop();
        this.closedPass[node] = this.pass;
        expanded++;
        this.expand(node);
      }
    }

    return { expanded, settled: this.settled, restarted };
  }

  /**
   * Runs the current pass to its end, ignoring the scheduled restart, so the whole reachable field
   * holds its final cost. Prebake a district with it, or assert on a whole field in a test. Returns
   * how many updates it took.
   */
  settle(maxUpdates = 8192): number {
    let updates = 0;
    while (updates < maxUpdates) {
      this.frames = 0;
      const state = this.update();
      updates++;
      if (state.settled) break;
    }
    return updates;
  }

  /** Forgets every cost, obstacle and pass (a district reload). */
  reset(): void {
    this.distances.fill(Infinity);
    this.blockedNodes.fill(0);
    this.closedPass.fill(0);
    this.clearHeap();
    this.pass = 0;
    this.frames = 0;
    this.hasPassed = false;
    this.pendingPass = false;
    this.hasTarget = false;
    this.targetX = 0;
    this.targetZ = 0;
    this.targetQ = 0;
    this.targetR = 0;
    this.passX = 0;
    this.passZ = 0;
  }

  /** Nodes that hold a cost; scans the field, so call it from a test or a debug overlay only. */
  countKnown(): number {
    let known = 0;
    for (let i = 0; i < this.distances.length; i++) {
      if (this.distances[i] < Infinity) known++;
    }
    return known;
  }

  private contains(q: number, r: number): boolean {
    return q >= 0 && r >= 0 && q < this.cols && r < this.rows;
  }

  /**
   * Starts a pass: ages the surviving costs (`distanceCache + 8192`), re-seeds the lattice triangle
   * around the target with its true distance and lets the wavefront spread from there again.
   */
  private beginPass(): void {
    this.pendingPass = false;
    this.clearHeap();
    this.pass++;
    this.frames = 0;

    if (this.hasPassed) {
      // Every value survived from the previous target: raise them all by how far the target went, plus
      // one aging step, so each is an over-estimate the wavefront is allowed to lower again.
      const aging = Math.hypot(this.targetX - this.passX, this.targetZ - this.passZ) + this.agingStep;
      if (aging > 0) {
        const distances = this.distances;
        for (let i = 0; i < distances.length; i++) {
          const distance = distances[i];
          if (distance < Infinity) distances[i] = distance + aging;
        }
      }
    }
    this.hasPassed = true;
    this.passX = this.targetX;
    this.passZ = this.targetZ;
    this.seedAroundTarget();
  }

  /** Seeds the corners of the lattice square around the target, as the original pushes its seeds. */
  private seedAroundTarget(): void {
    const q = Math.floor(this.targetQ);
    const r = Math.floor(this.targetR);
    this.seedNode(q, r);
    this.seedNode(q + 1, r);
    this.seedNode(q, r + 1);
    this.seedNode(q + 1, r + 1);
  }

  private seedNode(q: number, r: number): void {
    if (!this.contains(q, r)) return;
    const node = r * this.cols + q;
    if (this.blockedNodes[node] !== 0) return;
    // A seed is the distance from the target to the node: the wavefront starts from the real point,
    // not from a whole cell, so a target between two nodes does not bias every route.
    const dx = this.targetX - this.nodeX(q, r);
    const dz = this.targetZ - this.nodeZ(q, r);
    this.distances[node] = Math.hypot(dx, dz);
    this.heapUpsert(node);
  }

  private expand(node: number): void {
    const q = node % this.cols;
    const r = (node - q) / this.cols;
    const from = this.distances[node];
    const step = this.stepCosts[node];
    for (let i = 0; i < NEIGHBOURS.length; i++) {
      const nextQ = q + NEIGHBOURS[i][0];
      const nextR = r + NEIGHBOURS[i][1];
      if (!this.contains(nextQ, nextR)) continue;
      const next = nextR * this.cols + nextQ;
      if (this.blockedNodes[next] !== 0) continue;
      const tentative = from + step;
      if (tentative < this.distances[next]) {
        this.distances[next] = tentative;
        this.heapUpsert(next);
      }
    }
  }

  /** Inserts a node, or raises its priority after its distance dropped (decrease-key, no duplicates). */
  private heapUpsert(node: number): void {
    const key = this.distances[node];
    let slot = this.heapSlot[node];
    if (slot < 0) {
      slot = this.heapSize++;
      this.heapNodes[slot] = node;
    }
    this.heapSlot[node] = slot;
    while (slot > 0) {
      const parent = (slot - 1) >> 1;
      const parentNode = this.heapNodes[parent];
      if (this.distances[parentNode] <= key) break;
      this.heapNodes[slot] = parentNode;
      this.heapSlot[parentNode] = slot;
      slot = parent;
    }
    this.heapNodes[slot] = node;
    this.heapSlot[node] = slot;
  }

  private heapPop(): number {
    const top = this.heapNodes[0];
    this.heapSlot[top] = -1;
    const last = --this.heapSize;
    if (last > 0) {
      const node = this.heapNodes[last];
      let slot = 0;
      for (;;) {
        const left = slot * 2 + 1;
        if (left >= last) break;
        const right = left + 1;
        let child = left;
        if (right < last && this.distances[this.heapNodes[right]] < this.distances[this.heapNodes[left]]) {
          child = right;
        }
        if (this.distances[this.heapNodes[child]] >= this.distances[node]) break;
        this.heapNodes[slot] = this.heapNodes[child];
        this.heapSlot[this.heapNodes[slot]] = slot;
        slot = child;
      }
      this.heapNodes[slot] = node;
      this.heapSlot[node] = slot;
    }
    return top;
  }

  private clearHeap(): void {
    for (let i = 0; i < this.heapSize; i++) {
      this.heapSlot[this.heapNodes[i]] = -1;
    }
    this.heapSize = 0;
  }
}

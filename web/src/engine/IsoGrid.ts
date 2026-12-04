import type { Tilemap2D } from './2d/Tilemap2D';

/**
 * Isometric tile world utilities: the diamond projection, painter's draw order, grid pathfinding and
 * trigger zones. The model follows Little Big Adventure 2's isometric renderer (`LIB386/3D`
 * projection, `GRID.CPP` navigation, `ZONE.CPP` triggers): tiles are a rotated square grid, sprites
 * are drawn back to front by their ground tile, and actors walk tile to tile.
 */
export interface IsoCoord {
  col: number;
  row: number;
}

export interface IsoScreenPoint {
  x: number;
  y: number;
}

export interface IsoProjectionOptions {
  /** Full width of one diamond tile in pixels. */
  tileWidth: number;
  /** Full height of one diamond tile in pixels. */
  tileHeight: number;
  /** Screen position of tile (0, 0). */
  originX?: number;
  originY?: number;
  /** Screen pixels removed per unit of elevation, so raised tiles stack upward. */
  elevationStep?: number;
}

/** Maps tile coordinates to screen and back, and gives the painter's-algorithm sort key. */
export class IsoProjection {
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly originX: number;
  readonly originY: number;
  readonly elevationStep: number;

  constructor(options: IsoProjectionOptions) {
    this.tileWidth = Math.max(1, options.tileWidth);
    this.tileHeight = Math.max(1, options.tileHeight);
    this.originX = options.originX ?? 0;
    this.originY = options.originY ?? 0;
    this.elevationStep = options.elevationStep ?? 0;
  }

  /** Tile (col, row) at `elevation` to a screen point at the tile's centre. */
  toScreen(col: number, row: number, elevation = 0): IsoScreenPoint {
    return {
      x: this.originX + ((col - row) * this.tileWidth) / 2,
      y: this.originY + ((col + row) * this.tileHeight) / 2 - elevation * this.elevationStep,
    };
  }

  /** Screen point to the tile whose diamond contains it (elevation is not recovered). */
  toTile(x: number, y: number): IsoCoord {
    const alongColMinusRow = ((x - this.originX) * 2) / this.tileWidth;
    const alongColPlusRow = ((y - this.originY) * 2) / this.tileHeight;
    return {
      col: Math.floor((alongColMinusRow + alongColPlusRow) / 2),
      row: Math.floor((alongColPlusRow - alongColMinusRow) / 2),
    };
  }

  /**
   * Painter's-algorithm key: larger draws later (closer to the camera). Row sum separates depth,
   * the column difference breaks ties inside a diagonal, elevation lifts a sprite one step.
   * Keeps `|col - row|` and `elevation` below 1000 so the terms cannot overlap.
   */
  depthKey(col: number, row: number, elevation = 0): number {
    return (col + row) * 1_000_000 + (col - row) * 1_000 + elevation;
  }
}

/** Copies and sorts items far to near by their depth key. */
export function sortIsoDepth<T>(items: readonly T[], keyOf: (item: T) => number): T[] {
  return [...items].sort((a, b) => keyOf(a) - keyOf(b));
}

export interface IsoWalkGrid {
  cols: number;
  rows: number;
  /** True when an actor may stand on the tile. */
  walkable(col: number, row: number): boolean;
  /** Optional terrain weight; a value above 1 makes the tile more expensive to cross. */
  cost?(col: number, row: number): number;
}

export interface PathOptions {
  /** Allow diagonal steps (default true). */
  diagonal?: boolean;
  /** Node expansion cap, so a hopeless search cannot stall a frame. */
  maxNodes?: number;
  /** Allow a diagonal step that squeezes between two blocked orthogonal tiles (default false). */
  cornerCutting?: boolean;
}

export interface PathResult {
  /** Tiles from the start tile to the goal tile, both included. */
  path: IsoCoord[];
  cost: number;
  /** Nodes expanded; useful to spot a pathfinding hot spot. */
  visited: number;
}

interface Step {
  dc: number;
  dr: number;
  cost: number;
}

const ORTHOGONAL_STEPS: readonly Step[] = [
  { dc: 1, dr: 0, cost: 1 },
  { dc: -1, dr: 0, cost: 1 },
  { dc: 0, dr: 1, cost: 1 },
  { dc: 0, dr: -1, cost: 1 },
];

const DIAGONAL_STEPS: readonly Step[] = [
  ...ORTHOGONAL_STEPS,
  { dc: 1, dr: 1, cost: Math.SQRT2 },
  { dc: 1, dr: -1, cost: Math.SQRT2 },
  { dc: -1, dr: 1, cost: Math.SQRT2 },
  { dc: -1, dr: -1, cost: Math.SQRT2 },
];

/** Binary min-heap over node indices, keyed by f-score. */
class NodeHeap {
  private readonly nodes: number[] = [];
  private readonly scores: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, score: number): void {
    this.nodes.push(node);
    this.scores.push(score);
    let index = this.nodes.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.scores[parent] <= this.scores[index]) break;
      this.swap(index, parent);
      index = parent;
    }
  }

  pop(): number | undefined {
    if (this.nodes.length === 0) return undefined;
    const top = this.nodes[0];
    const lastNode = this.nodes.pop() as number;
    const lastScore = this.scores.pop() as number;
    if (this.nodes.length > 0) {
      this.nodes[0] = lastNode;
      this.scores[0] = lastScore;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < this.nodes.length && this.scores[left] < this.scores[smallest]) smallest = left;
        if (right < this.nodes.length && this.scores[right] < this.scores[smallest]) smallest = right;
        if (smallest === index) break;
        this.swap(index, smallest);
        index = smallest;
      }
    }
    return top;
  }

  private swap(a: number, b: number): void {
    const node = this.nodes[a];
    this.nodes[a] = this.nodes[b];
    this.nodes[b] = node;
    const score = this.scores[a];
    this.scores[a] = this.scores[b];
    this.scores[b] = score;
  }
}

function heuristic(from: IsoCoord, to: IsoCoord, diagonal: boolean): number {
  const dx = Math.abs(from.col - to.col);
  const dy = Math.abs(from.row - to.row);
  if (!diagonal) return dx + dy;
  return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy);
}

/** A* over the tile grid with octile heuristic, corner-cut prevention and an expansion cap. */
export function findPath(grid: IsoWalkGrid, start: IsoCoord, goal: IsoCoord, options: PathOptions = {}): PathResult | null {
  const { cols, rows } = grid;
  if (cols <= 0 || rows <= 0) return null;
  const inBounds = (col: number, row: number): boolean => col >= 0 && row >= 0 && col < cols && row < rows;
  if (!inBounds(start.col, start.row) || !inBounds(goal.col, goal.row)) return null;
  if (!grid.walkable(start.col, start.row) || !grid.walkable(goal.col, goal.row)) return null;

  const startIndex = start.row * cols + start.col;
  const goalIndex = goal.row * cols + goal.col;
  if (startIndex === goalIndex) return { path: [{ col: start.col, row: start.row }], cost: 0, visited: 1 };

  const diagonal = options.diagonal ?? true;
  const cornerCutting = options.cornerCutting ?? false;
  const maxNodes = Math.max(1, options.maxNodes ?? 4096);
  const steps = diagonal ? DIAGONAL_STEPS : ORTHOGONAL_STEPS;

  const size = cols * rows;
  const gScore = new Float64Array(size).fill(Infinity);
  const cameFrom = new Int32Array(size).fill(-1);
  const closed = new Uint8Array(size);
  const open = new NodeHeap();

  gScore[startIndex] = 0;
  open.push(startIndex, heuristic(start, goal, diagonal));

  let visited = 0;
  while (open.size > 0) {
    const current = open.pop() as number;
    if (closed[current]) continue;
    closed[current] = 1;
    visited++;

    if (current === goalIndex) {
      const path: IsoCoord[] = [];
      let node = goalIndex;
      while (node !== -1) {
        const col = node % cols;
        path.push({ col, row: (node - col) / cols });
        node = cameFrom[node];
      }
      path.reverse();
      return { path, cost: gScore[goalIndex], visited };
    }
    if (visited > maxNodes) return null;

    const col = current % cols;
    const row = (current - col) / cols;
    for (const step of steps) {
      const nextCol = col + step.dc;
      const nextRow = row + step.dr;
      if (!inBounds(nextCol, nextRow)) continue;
      if (!grid.walkable(nextCol, nextRow)) continue;
      if (step.dc !== 0 && step.dr !== 0 && !cornerCutting) {
        // A diagonal step may not squeeze past two blocked orthogonal neighbours.
        if (!grid.walkable(col + step.dc, row) || !grid.walkable(col, row + step.dr)) continue;
      }
      const nextIndex = nextRow * cols + nextCol;
      if (closed[nextIndex]) continue;
      const tileCost = grid.cost ? grid.cost(nextCol, nextRow) : 1;
      const tentative = gScore[current] + step.cost * (tileCost > 0 ? tileCost : 1);
      if (tentative < gScore[nextIndex]) {
        gScore[nextIndex] = tentative;
        cameFrom[nextIndex] = current;
        open.push(nextIndex, tentative + heuristic({ col: nextCol, row: nextRow }, goal, diagonal));
      }
    }
  }
  return null;
}

/** Bresenham walk between two tiles; false as soon as a traversed tile is not walkable. */
export function lineOfSight(grid: IsoWalkGrid, from: IsoCoord, to: IsoCoord): boolean {
  let col = from.col;
  let row = from.row;
  const deltaCol = Math.abs(to.col - col);
  const deltaRow = -Math.abs(to.row - row);
  const stepCol = col < to.col ? 1 : -1;
  const stepRow = row < to.row ? 1 : -1;
  let error = deltaCol + deltaRow;

  for (;;) {
    if ((col !== from.col || row !== from.row) && !grid.walkable(col, row)) return false;
    if (col === to.col && row === to.row) return true;
    const doubled = 2 * error;
    if (doubled >= deltaRow) {
      error += deltaRow;
      col += stepCol;
    }
    if (doubled <= deltaCol) {
      error += deltaCol;
      row += stepRow;
    }
  }
}

export interface TilemapWalkOptions {
  /** Extra blocked tiles on top of the map's solid tiles (props, actors, doors). */
  blocked?: (col: number, row: number) => boolean;
  /** Terrain weight passed through to `findPath`; above 1 makes a tile more expensive. */
  cost?: (col: number, row: number) => number;
}

/**
 * Adapts a `Tilemap2D` into an `IsoWalkGrid` for `findPath`/`lineOfSight`. Row 0 stays the map's
 * top row, one-way platforms count as walkable (an actor can stand on them) and tiles outside the
 * map are unreachable.
 */
export function walkGridFromTilemap(map: Tilemap2D, options: TilemapWalkOptions = {}): IsoWalkGrid {
  const cols = map.cols;
  const rows = map.rows;
  const grid: IsoWalkGrid = {
    cols,
    rows,
    walkable: (col, row) =>
      col >= 0 &&
      row >= 0 &&
      col < cols &&
      row < rows &&
      !map.isSolid(col, row) &&
      !(options.blocked?.(col, row) ?? false),
  };
  if (options.cost) grid.cost = options.cost;
  return grid;
}

export type ZoneShape = 'box' | 'diamond';

export interface TriggerZone {
  id: string;
  name?: string;
  /** `box` covers a rectangle of tiles, `diamond` an isometric diamond centred on the tile. */
  shape?: ZoneShape;
  col: number;
  row: number;
  /** Footprint in tiles (default 1 × 1). */
  cols?: number;
  rows?: number;
  /** Fire `enter` once and then stay silent (a one-shot script trigger). */
  once?: boolean;
  enabled?: boolean;
}

export interface ZoneActor {
  id: string;
  col: number;
  row: number;
}

export type ZoneEventType = 'enter' | 'exit' | 'stay';

export interface ZoneEvent {
  type: ZoneEventType;
  zoneId: string;
  entityId: string;
}

/** True when the tile lies inside the zone footprint. */
export function zoneContains(zone: TriggerZone, col: number, row: number): boolean {
  const cols = Math.max(1, zone.cols ?? 1);
  const rows = Math.max(1, zone.rows ?? 1);
  if ((zone.shape ?? 'box') === 'box') {
    return col >= zone.col && col < zone.col + cols && row >= zone.row && row < zone.row + rows;
  }
  const centerCol = zone.col + (cols - 1) / 2;
  const centerRow = zone.row + (rows - 1) / 2;
  return Math.abs(col - centerCol) + Math.abs(row - centerRow) <= Math.max(cols, rows) / 2;
}

/** Tracks which actors stand in which zones and emits enter/stay/exit events once per step. */
export class ZoneTracker {
  private readonly zones = new Map<string, TriggerZone>();
  private readonly occupants = new Map<string, Set<string>>();
  private readonly fired = new Set<string>();

  add(zone: TriggerZone): this {
    const previous = this.zones.get(zone.id);
    this.zones.set(zone.id, { ...zone });
    // A redefined footprint invalidates the occupancy gathered from the old one.
    if (!previous || !sameZone(previous, zone)) this.occupants.set(zone.id, new Set());
    else if (!this.occupants.has(zone.id)) this.occupants.set(zone.id, new Set());
    return this;
  }

  remove(zoneId: string): boolean {
    this.occupants.delete(zoneId);
    this.fired.delete(zoneId);
    return this.zones.delete(zoneId);
  }

  get(zoneId: string): TriggerZone | undefined {
    return this.zones.get(zoneId);
  }

  reset(): void {
    this.occupants.clear();
    this.fired.clear();
  }

  isInside(zoneId: string, entityId: string): boolean {
    return this.occupants.get(zoneId)?.has(entityId) ?? false;
  }

  /** Advances the tracker one simulation step and returns the events it produced. */
  update(actors: readonly ZoneActor[]): ZoneEvent[] {
    const events: ZoneEvent[] = [];
    for (const zone of this.zones.values()) {
      const occupants = this.occupants.get(zone.id) ?? new Set<string>();
      this.occupants.set(zone.id, occupants);

      for (const actor of actors) {
        // Occupancy is tracked even while a zone is silent, so enabling it (or a spent one-shot)
        // never reports an `enter` for an actor that was already standing there.
        const silent = zone.enabled === false || (zone.once === true && this.fired.has(zone.id));
        const inside = zoneContains(zone, actor.col, actor.row);
        const wasInside = occupants.has(actor.id);
        if (inside && !wasInside) {
          occupants.add(actor.id);
          if (silent) continue;
          if (zone.once) this.fired.add(zone.id);
          events.push({ type: 'enter', zoneId: zone.id, entityId: actor.id });
        } else if (inside && wasInside) {
          if (!silent) events.push({ type: 'stay', zoneId: zone.id, entityId: actor.id });
        } else if (!inside && wasInside) {
          occupants.delete(actor.id);
          if (!silent) events.push({ type: 'exit', zoneId: zone.id, entityId: actor.id });
        }
      }
    }
    return events;
  }
}

/** Two zone definitions cover the same tiles with the same triggers. */
function sameZone(a: TriggerZone, b: TriggerZone): boolean {
  return (
    a.shape === b.shape &&
    a.col === b.col &&
    a.row === b.row &&
    (a.cols ?? 1) === (b.cols ?? 1) &&
    (a.rows ?? 1) === (b.rows ?? 1) &&
    (a.once ?? false) === (b.once ?? false)
  );
}

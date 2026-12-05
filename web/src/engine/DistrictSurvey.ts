/**
 * DuMalEngine — MicropolisCore Block Maps & District Survey
 *
 * Micropolis keeps its city in coarse typed *block maps* (`map_type.h`: `Map<DATA, BLKSIZE>`, stored
 * column-major, 1/2/4/8 cells to a block, a default value off the map) and derives every statistic
 * from them in a survey (`scan.cpp`): population density from the zones, then pollution, terrain
 * density and land value (`pollutionTerrainLandValueScan`), then fire and police station coverage and
 * the crime rate (`crimeScan`, `fireAnalysis`). Each map is blurred by `smoothDitherMap` (a 4
 * neighbour average, walked serpentinely to dither away banding) or `smoothStationMap` (three passes
 * for a coverage falloff), and each scan remembers its maximum as a hot spot
 * (`pollutionMaxX`, `crimeMaxY`, a `getRandom16` tie-break) for the news, the monster and the budget.
 *
 * This is that survey for a district of an open world: a grid of cells the game declares (a house, a
 * shop, a road, a power plant, a fire) and the cheap layers a director reads to know where the night
 * is darkest (low land value, high crime), where the streets are fouled (`pollution`) and whether a
 * patrol or a fire engine covers a spot. The formulas, the blur passes and the hot spots are the
 * original's; only the tie-break needs a random source, which takes a seeded stream so a replay and a
 * playtest digest stay identical.
 *
 * Cells are the district grid (Micropolis' world tiles): multiply by the cell size of the world to
 * get metres. Nothing here needs three.js or a renderer, so the survey runs headless in a test.
 */

/** `getPollutionValue`: what a kind of cell adds to the pollution map, 0..255 (bigger is worse). */
export const DISTRICT_POLLUTION = {
  residential: 0,
  commercial: 0,
  /** `Ind` (industry): 50. */
  industrial: 50,
  /** `LTRFBASE` (light traffic): 50. */
  road: 50,
  /** `HTRFBASE` (heavy traffic): 75. */
  highway: 75,
  /** A power plant: 100. */
  power: 100,
  /** `FIREBASE`: 90. */
  fire: 90,
  /** `RADTILE`: 255, as the original's radiation value. */
  radiation: 255,
} as const;

export type DistrictCellKind = keyof typeof DISTRICT_POLLUTION;

export interface DistrictCell {
  kind: DistrictCellKind;
  /**
   * People the cell holds, as a density: the population map stores it ×8 like the original's
   * `getPopulationDensity`, so a house of 4 is a map value of 32. A cell without people is not a
   * zone and never moves the city centre.
   */
  population?: number;
}

/** A fire or police station: covers its Manhattan radius, blurred into its effect map. */
export interface DistrictStation {
  kind: 'fire' | 'police';
  /** Cell position of the station. */
  x: number;
  y: number;
  /** Coverage radius in cells (default 6). */
  radius?: number;
}

export interface DistrictSurveyOptions {
  /** Cells across, Micropolis' `WORLD_W` (default 120). */
  width?: number;
  /** Cells down, Micropolis' `WORLD_H` (default 100). */
  height?: number;
  /** Ticks between two surveys (default 8; the original spreads its scans over its own cycles). */
  period?: number;
  /** Hot-spot tie-break, `0`–`1` (default `Math.random`; seed it to replay a survey). */
  random?: () => number;
}

export interface DistrictReport {
  /** Ticks the survey was taken at. */
  cycle: number;
  /** People the district holds: the population map summed over every cell. */
  population: number;
  pollutionAverage: number;
  crimeAverage: number;
  landValueAverage: number;
  /** Worst fouled cell, or `null` when nothing pollutes (`pollutionMaxX`/`Y`). */
  pollutionHotspot: { x: number; y: number } | null;
  /** Worst crime cell, or `null` when the district is safe (`crimeMaxX`/`Y`). */
  crimeHotspot: { x: number; y: number } | null;
  /** Centre of mass of the zones, or the middle of the map when nothing is built. */
  cityCenter: { x: number; y: number };
}

/**
 * A coarse typed layer over a grid of cells: Micropolis' `Map<DATA, BLKSIZE>`. Blocks are stored
 * column-major (`x * rows + y`, as the original stores them), so a column scan walks memory in
 * order, and every position off the map reads the layer's default value instead of throwing.
 */
export class BlockMap {
  /** Cells across. */
  readonly width: number;
  /** Cells down. */
  readonly height: number;
  /** Cells to a block (1, 2, 4 or 8 in the original). */
  readonly blockSize: number;
  /** Blocks across. */
  readonly cols: number;
  /** Blocks down. */
  readonly rows: number;
  /** The values, column-major: block `(x, y)` lives at `x * rows + y`. */
  readonly data: Float32Array;
  private readonly defaultValue: number;

  constructor(width: number, height: number, blockSize = 1, defaultValue = 0) {
    const size = Math.max(1, Math.floor(blockSize));
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.blockSize = size;
    this.cols = Math.ceil(this.width / size);
    this.rows = Math.ceil(this.height / size);
    this.defaultValue = defaultValue;
    this.data = new Float32Array(this.cols * this.rows).fill(defaultValue);
  }

  /** True when block coordinates are on the map. */
  contains(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.cols && y < this.rows;
  }

  /** True when cell coordinates are on the map. */
  containsCell(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  /** Value of a block; off the map, the layer's default. */
  get(x: number, y: number): number {
    return this.contains(x, y) ? this.data[x * this.rows + y] : this.defaultValue;
  }

  /** Value of a block; off the map, nothing is stored. */
  set(x: number, y: number, value: number): void {
    if (this.contains(x, y)) this.data[x * this.rows + y] = value;
  }

  /** Value of a cell; off the map, the layer's default. */
  worldGet(x: number, y: number): number {
    return this.containsCell(x, y)
      ? this.data[Math.floor(x / this.blockSize) * this.rows + Math.floor(y / this.blockSize)]
      : this.defaultValue;
  }

  /** Value of a cell; off the map, nothing is stored. */
  worldSet(x: number, y: number, value: number): void {
    if (!this.containsCell(x, y)) return;
    this.data[Math.floor(x / this.blockSize) * this.rows + Math.floor(y / this.blockSize)] = value;
  }

  fill(value: number): void {
    this.data.fill(value);
  }

  /** Resets every block to the default value. */
  clear(): void {
    this.data.fill(this.defaultValue);
  }

  /** Copies this layer's values into another of the same shape (`operator=`). */
  copyTo(target: BlockMap): void {
    target.data.set(this.data);
  }

  /** A layer with the same shape, values and default. */
  clone(): BlockMap {
    const copy = new BlockMap(this.width, this.height, this.blockSize, this.defaultValue);
    copy.data.set(this.data);
    return copy;
  }

  /** Largest value in the layer, or the default when the layer is empty. */
  maximum(): number {
    let best = this.defaultValue;
    for (let i = 0; i < this.data.length; i++) {
      if (this.data[i] > best) best = this.data[i];
    }
    return best;
  }
}

/**
 * `smoothDitherMap`: each block becomes the average of itself and its four neighbours. With
 * `dither`, columns are walked up and down alternately and the remainder of each division is carried
 * into the next block, which is how the original keeps the blur from banding.
 */
function smoothMap(source: BlockMap, target: BlockMap, dither = false): void {
  const cols = source.cols;
  const rows = source.rows;
  if (!dither) {
    for (let x = 0; x < cols; x++) {
      for (let y = 0; y < rows; y++) {
        const sum =
          source.get(x - 1, y) + source.get(x + 1, y) + source.get(x, y - 1) + source.get(x, y + 1) + source.get(x, y);
        target.set(x, y, Math.floor(sum / 4));
      }
    }
    return;
  }

  let carry = 0;
  let dir = 1;
  let y = 0;
  for (let x = 0; x < cols; x++) {
    // One column, walked up or down; the next one starts where this one ended.
    while (y >= 0 && y < rows) {
      const sum =
        source.get(x === 0 ? 0 : x - 1, y) +
        source.get(x === cols - 1 ? x : x + 1, y) +
        source.get(x, y === 0 ? 0 : y - 1) +
        source.get(x, y === rows - 1 ? y : y + 1) +
        source.get(x, y);
      carry += sum;
      target.set(x, y, Math.floor(carry / 4));
      carry = Math.floor(carry) % 4;
      y += dir;
    }
    dir = -dir;
    y += dir;
  }
}

/** `smoothStationMap`: three of these turn a station radius into a coverage falloff. */
function smoothStationMap(map: BlockMap): void {
  const source = map.clone();
  for (let x = 0; x < source.cols; x++) {
    for (let y = 0; y < source.rows; y++) {
      let edge = 0;
      if (x > 0) edge += source.get(x - 1, y);
      if (x < source.cols - 1) edge += source.get(x + 1, y);
      if (y > 0) edge += source.get(x, y - 1);
      if (y < source.rows - 1) edge += source.get(x, y + 1);
      edge = Math.floor(edge / 4);
      map.set(x, y, Math.floor((source.get(x, y) + edge) / 2));
    }
  }
}

/** `getCityCenterDistance`: Manhattan distance to the city centre, capped at 64 like the original. */
function cityCenterDistance(fromX: number, fromY: number, centerX: number, centerY: number): number {
  const distance = Math.abs(fromX - centerX) + Math.abs(fromY - centerY);
  return Math.min(distance, 64);
}

function clamp(value: number, low: number, high: number): number {
  return value < low ? low : value > high ? high : value;
}

/**
 * The district survey: cells in, layers and hot spots out. Declare what stands where with
 * `setCell()` and `addStation()`, call `survey()` (or let `update()` run one every `period` ticks)
 * and read the layers back with `pollutionAt()`, `landValueAt()`, `crimeAt()`, `populationAt()`,
 * `fireCoverageAt()` and `policeCoverageAt()`.
 */
export class DistrictSurvey {
  readonly width: number;
  readonly height: number;
  readonly period: number;

  /** Population density per cell, `min(254, population × 8)` blurred three times and doubled. */
  readonly populationMap: BlockMap;
  /** Pollution per 4 × 4 block (`pollutionDensityMap`). */
  readonly pollutionMap: BlockMap;
  /** Land value per 2 × 2 block (`landValueMap`). */
  readonly landValueMap: BlockMap;
  /** Crime rate per 2 × 2 block (`crimeRateMap`). */
  readonly crimeMap: BlockMap;
  /** Development density per 4 × 4 block, blurred (`terrainDensityMap`). */
  readonly terrainMap: BlockMap;
  /** Fire station coverage (`fireStationMap` and its three-pass effect map). */
  readonly fireMap: BlockMap;
  /** Police station coverage (`policeStationMap` and its three-pass effect map). */
  readonly policeMap: BlockMap;

  private readonly cells: (DistrictCell | null)[];
  private readonly stations: DistrictStation[] = [];
  /** Blur layers, one pair per resolution (the population scan and the pollution scan). */
  private readonly cellA: BlockMap;
  private readonly cellB: BlockMap;
  private readonly halfA: BlockMap;
  private readonly halfB: BlockMap;
  private readonly density: BlockMap;
  private readonly densityBlur: BlockMap;
  private readonly random: () => number;
  private cycleCount = 0;
  private lastReport: DistrictReport | null = null;
  private centerX = 0;
  private centerY = 0;

  constructor(options: DistrictSurveyOptions = {}) {
    this.width = Math.max(1, Math.floor(options.width ?? 120));
    this.height = Math.max(1, Math.floor(options.height ?? 100));
    this.period = Math.max(1, Math.floor(options.period ?? 8));
    this.random = options.random ?? Math.random;

    // Every layer takes the resolution the original gives it (1, 2, 4 or 8 cells to a block).
    this.populationMap = new BlockMap(this.width, this.height, 1);
    this.cellA = new BlockMap(this.width, this.height, 1);
    this.cellB = new BlockMap(this.width, this.height, 1);
    this.halfA = new BlockMap(this.width, this.height, 2);
    this.halfB = new BlockMap(this.width, this.height, 2);
    this.density = new BlockMap(this.width, this.height, 4);
    this.densityBlur = new BlockMap(this.width, this.height, 4);

    this.pollutionMap = new BlockMap(this.width, this.height, 4);
    this.landValueMap = new BlockMap(this.width, this.height, 2);
    this.crimeMap = new BlockMap(this.width, this.height, 2);
    this.terrainMap = new BlockMap(this.width, this.height, 4);
    this.fireMap = new BlockMap(this.width, this.height, 8);
    this.policeMap = new BlockMap(this.width, this.height, 8);

    this.cells = new Array(this.width * this.height).fill(null);
  }

  /** Declares what stands on a cell, or clears it with `null`. */
  setCell(x: number, y: number, cell: DistrictCell | null): boolean {
    if (!this.landValueMap.containsCell(x, y)) return false;
    this.cells[x * this.height + y] = cell;
    return true;
  }

  getCell(x: number, y: number): DistrictCell | null {
    return this.landValueMap.containsCell(x, y) ? this.cells[x * this.height + y] : null;
  }

  /** Removes every cell, every station and every layer. */
  clear(): void {
    this.cells.fill(null);
    this.stations.length = 0;
    this.populationMap.clear();
    this.cellA.clear();
    this.cellB.clear();
    this.pollutionMap.clear();
    this.landValueMap.clear();
    this.crimeMap.clear();
    this.terrainMap.clear();
    this.density.clear();
    this.densityBlur.clear();
    this.fireMap.clear();
    this.policeMap.clear();
    this.lastReport = null;
  }

  /** Adds a station; a survey then covers what it reaches and nothing beyond it. */
  addStation(station: DistrictStation): this {
    this.stations.push({ ...station, radius: Math.max(1, station.radius ?? 6) });
    return this;
  }

  clearStations(): void {
    this.stations.length = 0;
  }

  /** Ticks the survey has taken. */
  get cycle(): number {
    return this.cycleCount;
  }

  /** The report of the last survey, or `null` before the first one. */
  get report(): DistrictReport | null {
    return this.lastReport;
  }

  populationAt(x: number, y: number): number {
    return this.populationMap.worldGet(x, y);
  }

  pollutionAt(x: number, y: number): number {
    return this.pollutionMap.worldGet(x, y);
  }

  landValueAt(x: number, y: number): number {
    return this.landValueMap.worldGet(x, y);
  }

  crimeAt(x: number, y: number): number {
    return this.crimeMap.worldGet(x, y);
  }

  terrainAt(x: number, y: number): number {
    return this.terrainMap.worldGet(x, y);
  }

  fireCoverageAt(x: number, y: number): number {
    return this.fireMap.worldGet(x, y);
  }

  policeCoverageAt(x: number, y: number): number {
    return this.policeMap.worldGet(x, y);
  }

  /**
   * `update` each fixed step: takes a survey every `period` ticks (the original runs its scans on
   * its own cycles; a district of a game reads all of them on one), and returns the report the tick
   * produced, or `null` on a tick without one.
   */
  update(ticks = 1): DistrictReport | null {
    let report: DistrictReport | null = null;
    const steps = Math.max(0, Math.floor(ticks));
    for (let tick = 0; tick < steps; tick++) {
      this.cycleCount++;
      if (this.cycleCount % this.period === 0) report = this.survey();
    }
    return report;
  }

  /**
   * Runs the whole survey once, the way `pollutionTerrainLandValueScan`, `crimeScan`, `fireAnalysis`
   * and `populationDensityScan` do after one another: stations first, because a crime rate reads its
   * coverage, then population (which sets the city centre), then pollution, terrain and land value,
   * and the crime rate last, over the land value the rest of the pass just produced.
   */
  survey(): DistrictReport {
    this.scanStations();
    this.scanPopulation();
    this.scanPollutionTerrainLandValue();
    this.scanCrime();

    let population = 0;
    for (let i = 0; i < this.populationMap.data.length; i++) population += this.populationMap.data[i];

    const report: DistrictReport = {
      cycle: this.cycleCount,
      population: Math.round(population),
      pollutionAverage: this.average(this.pollutionMap),
      crimeAverage: this.average(this.crimeMap),
      landValueAverage: this.average(this.landValueMap, true),
      pollutionHotspot: this.hotspot(this.pollutionMap),
      crimeHotspot: this.hotspot(this.crimeMap),
      cityCenter: this.cityCenter(),
    };
    this.lastReport = report;
    return report;
  }

  /** `populationDensityScan`: zones into the population map, blurred three times and doubled. */
  private scanPopulation(): void {
    this.cellA.clear();
    let sumX = 0;
    let sumY = 0;
    let zones = 0;
    for (let x = 0; x < this.width; x++) {
      for (let y = 0; y < this.height; y++) {
        const population = this.cells[x * this.height + y]?.population ?? 0;
        if (population <= 0) continue;
        this.cellA.worldSet(x, y, Math.min(254, population * 8));
        sumX += x;
        sumY += y;
        zones++;
      }
    }

    smoothMap(this.cellA, this.cellB, true);
    smoothMap(this.cellB, this.cellA, true);
    smoothMap(this.cellA, this.cellB, true);

    for (let i = 0; i < this.cellB.data.length; i++) {
      this.populationMap.data[i] = Math.min(255, this.cellB.data[i] * 2);
    }
    //Centre of mass for the city, or the middle of the map when nothing is built on it.
    this.centerX = zones > 0 ? sumX / zones : this.width / 2;
    this.centerY = zones > 0 ? sumY / zones : this.height / 2;
  }

  /**
   * `pollutionTerrainLandValueScan`: what each cell pollutes and how built up its block is, then the
   * land value from the distance to the city centre, the development density, the pollution and the
   * crime rate the previous survey left behind.
   */
  private scanPollutionTerrainLandValue(): void {
    this.density.clear();
    this.halfA.clear();

    for (let x = 0; x < this.landValueMap.cols; x++) {
      for (let y = 0; y < this.landValueMap.rows; y++) {
        let pollution = 0;
        let developed = false;
        for (let cellX = x * 2; cellX <= x * 2 + 1; cellX++) {
          for (let cellY = y * 2; cellY <= y * 2 + 1; cellY++) {
            const cell = this.getCell(cellX, cellY);
            if (!cell) continue;
            developed = true;
            // Every built cell is cleared land: it counts towards the development density.
            const blockX = Math.floor(cellX / 4);
            const blockY = Math.floor(cellY / 4);
            this.density.set(blockX, blockY, Math.min(255, this.density.get(blockX, blockY) + 15));
            pollution += DISTRICT_POLLUTION[cell.kind];
          }
        }
        this.halfA.set(x, y, Math.min(255, pollution));
        if (!developed) {
          this.landValueMap.set(x, y, 0);
          continue;
        }

        const distance = cityCenterDistance(x * 2, y * 2, Math.floor(this.centerX), Math.floor(this.centerY));
        let value = (34 - Math.floor(distance / 2)) * 4;
        value += this.terrainAt(x * 2, y * 2);
        value -= this.pollutionAt(x * 2, y * 2);
        if (this.crimeAt(x * 2, y * 2) > 190) value -= 20;
        this.landValueMap.set(x, y, clamp(value, 1, 250));
      }
    }

    // The pollution of a cell spreads over its four neighbours, twice, before it lands on the map.
    smoothMap(this.halfA, this.halfB, true);
    smoothMap(this.halfB, this.halfA, true);
    for (let x = 0; x < this.pollutionMap.cols; x++) {
      for (let y = 0; y < this.pollutionMap.rows; y++) {
        this.pollutionMap.set(x, y, this.halfA.worldGet(x * this.pollutionMap.blockSize, y * this.pollutionMap.blockSize));
      }
    }

    // The development density is blurred into the terrain map, as smoothTerrain() does.
    smoothMap(this.density, this.densityBlur, false);
    this.densityBlur.copyTo(this.terrainMap);
  }

  /**
   * `crimeScan`: a place with people and little land value breeds crime, a police patrol nearby takes
   * it away, and the worst cell is remembered for the news.
   */
  private scanCrime(): void {
    for (let x = 0; x < this.crimeMap.cols; x++) {
      for (let y = 0; y < this.crimeMap.rows; y++) {
        const landValue = this.landValueMap.get(x, y);
        if (landValue <= 0) {
          this.crimeMap.set(x, y, 0);
          continue;
        }
        let value = 128 - landValue;
        value += this.populationMap.worldGet(x * 2, y * 2);
        value = Math.min(value, 300);
        value -= this.policeMap.worldGet(x * 2, y * 2);
        this.crimeMap.set(x, y, clamp(value, 0, 250));
      }
    }
  }

  /** `fireAnalysis` and the police half of `crimeScan`: station radius in, coverage falloff out. */
  private scanStations(): void {
    this.coverStations('police', this.policeMap);
    this.coverStations('fire', this.fireMap);
  }

  private coverStations(kind: DistrictStation['kind'], map: BlockMap): void {
    map.clear();
    for (let i = 0; i < this.stations.length; i++) {
      const station = this.stations[i];
      if (station.kind !== kind) continue;
      const radius = Math.max(1, Math.floor(station.radius ?? 6));
      for (let x = station.x - radius; x <= station.x + radius; x++) {
        for (let y = station.y - radius; y <= station.y + radius; y++) {
          const coverage = radius - (Math.abs(x - station.x) + Math.abs(y - station.y));
          if (coverage <= 0) continue;
          const inside = map.worldGet(x, y);
          if (coverage > inside) map.worldSet(x, y, coverage);
        }
      }
    }
    smoothStationMap(map);
    smoothStationMap(map);
    smoothStationMap(map);
  }

  /** Centre of mass of the zones, as the population scan found it (`populationDensityScan`). */
  private cityCenter(): { x: number; y: number } {
    return { x: Math.floor(this.centerX), y: Math.floor(this.centerY) };
  }

  private average(map: BlockMap, positiveOnly = false): number {
    let total = 0;
    let count = 0;
    for (let x = 0; x < map.cols; x++) {
      for (let y = 0; y < map.rows; y++) {
        const value = map.get(x, y);
        if (positiveOnly && value <= 0) continue;
        total += value;
        count++;
      }
    }
    return count > 0 ? Math.round(total / count) : 0;
  }

  /**
   * The worst block of a map, with the original's tie-break: an equal value only wins if the random
   * source says so, so the news picks different cells as the city changes.
   */
  private hotspot(map: BlockMap): { x: number; y: number } | null {
    let best = 0;
    let bestX = 0;
    let bestY = 0;
    for (let x = 0; x < map.cols; x++) {
      for (let y = 0; y < map.rows; y++) {
        const value = map.get(x, y);
        if (value <= 0) continue;
        if (value > best || (value === best && (Math.floor(this.random() * 4) & 3) === 0)) {
          best = value;
          bestX = x * map.blockSize;
          bestY = y * map.blockSize;
        }
      }
    }
    return best > 0 ? { x: bestX, y: bestY } : null;
  }
}

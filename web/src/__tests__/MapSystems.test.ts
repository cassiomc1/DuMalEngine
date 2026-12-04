import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { Tilemap2D, type AsciiTilemap } from '../engine/2d';
import { findPath, lineOfSight, walkGridFromTilemap } from '../index';
import {
  GRAVITY,
  JUMP_VELOCITY,
  LEVEL,
  MAX_SPEED,
  ONE_WAY_TILES,
  SOLID_TILES,
  TILE,
  TILE_IDS,
} from '../samples/Route66NightRun';

/** Rebuilds the sample level from its ASCII art (no tileset needed for collision queries). */
function buildLevel(): AsciiTilemap {
  return Tilemap2D.fromAscii(LEVEL, TILE_IDS, {
    tileset: new THREE.Texture(),
    frames: [],
    tileWidth: TILE,
    tileHeight: TILE,
    solid: SOLID_TILES,
    oneWay: ONE_WAY_TILES,
  });
}

const built = buildLevel();
const map = built.map;

describe('Map — Route 66 level art', () => {
  it('builds a rectangular grid that holds every authored row', () => {
    expect(map.rows).toBe(LEVEL.length);
    expect(map.cols).toBe(Math.max(...LEVEL.map((line) => line.length)));
    for (const line of LEVEL) expect(line.length).toBeLessThanOrEqual(map.cols);
  });

  it('anchors every marker on ground or a guardrail', () => {
    expect([...built.markers.keys()].sort()).toEqual(['E', 'F', 'P']);
    expect(built.markers.get('P')).toHaveLength(1);
    expect(built.markers.get('E')).toHaveLength(1);
    expect(built.markers.get('F')).toHaveLength(4);

    for (const [marker, positions] of built.markers) {
      for (const { c, r } of positions) {
        const below = map.getTile(c, r + 1);
        expect(map.isSolidTile(below) || map.isOneWayTile(below), `${marker} at ${c},${r} floats`).toBe(true);
      }
    }
  });

  it('keeps every pit inside a single jump', () => {
    const groundRow = built.markers.get('P')![0].r + 1;
    const airtime = (2 * JUMP_VELOCITY) / -GRAVITY;
    const reachInTiles = Math.floor((MAX_SPEED * airtime) / TILE) - 1;

    let run = 0;
    let widest = 0;
    for (let c = 0; c < map.cols; c++) {
      if (map.isSolid(c, groundRow)) {
        widest = Math.max(widest, run);
        run = 0;
      } else {
        run++;
      }
    }
    expect(widest).toBeGreaterThan(0);
    expect(widest).toBeLessThanOrEqual(reachInTiles);
  });
});

describe('Map — tilemap adapters', () => {
  it('converts world points to tiles and back', () => {
    const out = { x: 0, y: 0 };
    const tiles = [
      { c: 0, r: 0 },
      { c: 3, r: 9 },
      { c: 17, r: map.rows - 1 },
      { c: map.cols - 1, r: 4 },
    ];
    for (const tile of tiles) {
      map.tileCenter(tile.c, tile.r, out);
      expect(map.worldToTile(out.x, out.y)).toEqual(tile);
    }

    expect(map.worldToTile(-1, -1)).toEqual({ c: -1, r: map.rows });
    const groundY = (map.rows - 10 - 0.5) * TILE;
    expect(map.isSolidAt(2 * TILE + 1, groundY)).toBe(true);
    expect(map.isSolidAt(15 * TILE + 1, groundY)).toBe(false);
  });

  it('feeds pathfinding and line of sight from the tilemap', () => {
    const grid = walkGridFromTilemap(map);
    expect(grid.cols).toBe(map.cols);
    expect(grid.rows).toBe(map.rows);
    expect(grid.walkable(2, 9)).toBe(true); // air above the start
    expect(grid.walkable(2, 10)).toBe(false); // the ground itself
    expect(grid.walkable(15, 10)).toBe(true); // pit
    expect(grid.walkable(46, 4)).toBe(true); // guardrail: one-way, still standable
    expect(grid.walkable(-1, 10)).toBe(false); // outside the map
    expect(grid.walkable(map.cols, 10)).toBe(false);

    const blocked = walkGridFromTilemap(map, { blocked: (col, row) => col === 6 && row === 9 });
    expect(blocked.walkable(6, 9)).toBe(false);

    const path = findPath(grid, { col: 2, row: 9 }, { col: 14, row: 9 }, { diagonal: false });
    expect(path?.path).toHaveLength(13);
    expect(lineOfSight(grid, { col: 2, row: 9 }, { col: 14, row: 9 })).toBe(true);
    expect(lineOfSight(grid, { col: 2, row: 9 }, { col: 75, row: 9 })).toBe(false);
  });
});

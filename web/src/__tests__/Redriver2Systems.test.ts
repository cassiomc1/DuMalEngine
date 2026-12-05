import { describe, it, expect } from 'vitest';
import {
  FELONY,
  FELONY_KINDS,
  FELONY_LIMITS,
  FELONY_RULES,
  FelonySystem,
  NavigationField,
  createPrng,
} from '../index';
import type { FelonyKind, NavigationFieldOptions } from '../index';

function openField(overrides: Partial<NavigationFieldOptions> = {}): NavigationField {
  return new NavigationField({
    ...overrides,
    cols: overrides.cols ?? 48,
    rows: overrides.rows ?? 48,
    cellSize: overrides.cellSize ?? 4,
  });
}

describe('NavigationField — REDRIVER2 incremental cop pathfinder', () => {
  it('spreads a settled field one cell per lattice step', () => {
    const field = openField();
    const target = { x: field.nodeX(10, 10), z: field.nodeZ(10, 10) };
    field.setTarget(target.x, target.z);

    const first = field.update();
    expect(first.restarted).toBe(true);
    expect(first.settled).toBe(false);

    field.settle();
    expect(field.settled).toBe(true);
    expect(field.update().expanded).toBe(0);

    // A hex lattice: every step costs exactly one cell.
    expect(field.distanceOf(10, 10)).toBe(0);
    expect(field.distanceOf(11, 10)).toBeCloseTo(field.cellSize, 4);
    expect(field.distanceOf(16, 10)).toBeCloseTo(6 * field.cellSize, 4);
    expect(field.distanceOf(10, 5)).toBeCloseTo(5 * field.cellSize, 4);

    // Sampling on a node reads that node, back out through world coordinates.
    const atNode = field.nodeX(16, 10);
    const atNodeZ = field.nodeZ(16, 10);
    expect(field.sample(atNode, atNodeZ)).toBeCloseTo(field.distanceOf(16, 10), 4);

    // Interpolated halfway between two nodes, inside one cell of either.
    const midway = field.sample(field.nodeX(16.5, 10), field.nodeZ(16.5, 10));
    expect(midway).toBeCloseTo(26, 4);
    expect(midway).toBeGreaterThan(field.distanceOf(16, 10) - 1e-3);
    expect(midway).toBeLessThan(field.distanceOf(17, 10) + 1e-3);
  });

  it('spends a fixed node budget per update and keeps growing the field', () => {
    const field = openField({ expansionsPerFrame: 8 });
    field.setTarget(field.nodeX(20, 20), field.nodeZ(20, 20));

    const first = field.update();
    expect(first.expanded).toBe(8);
    expect(first.settled).toBe(false);

    const knownAfterFirst = field.countKnown();
    expect(knownAfterFirst).toBeGreaterThan(4);
    expect(knownAfterFirst).toBeLessThan(field.nodes);

    const second = field.update();
    expect(second.expanded).toBe(8);
    expect(field.countKnown()).toBeGreaterThan(knownAfterFirst);
    expect(field.settled).toBe(false);

    const updates = field.settle();
    expect(updates).toBeGreaterThan(1);
    expect(field.settled).toBe(true);
    expect(field.countKnown()).toBe(field.nodes);
  });

  it('steers downhill and reaches the target', () => {
    const field = openField();
    const target = { x: field.nodeX(8, 8), z: field.nodeZ(8, 8) };
    field.setTarget(target.x, target.z);
    field.settle();

    let x = field.nodeX(40, 20);
    let z = field.nodeZ(40, 20);
    const heading = field.headingTo(x, z);
    expect(heading).not.toBeNull();

    // Every heading step goes downhill: the field it reads is monotone towards the target.
    for (let step = 0; step < 60; step++) {
      const next = field.headingTo(x, z);
      expect(next).not.toBeNull();
      const before = field.sample(x, z);
      const headingX = Math.cos(next as number) * (field.cellSize / 4);
      const headingZ = Math.sin(next as number) * (field.cellSize / 4);
      expect(field.sample(x + headingX, z + headingZ)).toBeLessThanOrEqual(before + 1e-4);
      x += headingX;
      z += headingZ;
    }

    // A whole agent walk, at half a cell a step, arrives.
    for (let step = 0; step < 400; step++) {
      const next = field.headingTo(x, z);
      if (next === null) break;
      x += Math.cos(next) * field.cellSize * 0.5;
      z += Math.sin(next) * field.cellSize * 0.5;
    }
    expect(Math.hypot(x - target.x, z - target.z)).toBeLessThan(2 * field.cellSize);
  });

  it('leaves the far side of a closed wall unknown and reroutes around a gap', () => {
    const field = openField({ cols: 40, rows: 40 });
    for (let r = 0; r < field.rows; r++) expect(field.setBlocked(20, r)).toBe(true);
    expect(field.setBlocked(20, 10)).toBe(false); // marking the same wall twice changes nothing
    expect(field.isBlocked(20, 10)).toBe(true);

    const target = { x: field.nodeX(5, 20), z: field.nodeZ(5, 20) };
    field.setTarget(target.x, target.z);
    field.settle();

    expect(field.distanceOf(15, 20)).toBeCloseTo(10 * field.cellSize, 4);
    expect(field.distanceOf(30, 20)).toBe(Infinity);
    expect(field.sample(field.nodeX(30, 20), field.nodeZ(30, 20))).toBe(Infinity);

    // A single gap at the end of the wall opens the far side up, the long way around.
    expect(field.setBlocked(20, 0, false)).toBe(true);
    field.settle();

    const around = field.distanceOf(30, 20);
    expect(around).toBeLessThan(Infinity);
    expect(around).toBeGreaterThan(10 * field.cellSize + 20 * field.cellSize);
    expect(field.headingTo(field.nodeX(25, 20), field.nodeZ(25, 20))).not.toBeNull();
  });

  it('falls back to the bearing to the target when the field knows nothing there', () => {
    const field = openField();
    expect(field.headingTo(0, 0)).toBeNull();
    expect(field.target).toBeNull();

    const target = { x: field.nodeX(20, 20), z: field.nodeZ(20, 20) };
    field.setTarget(target.x, target.z);
    expect(field.target).toEqual(target);

    const from = { x: field.nodeX(2, 2), z: field.nodeZ(2, 2) };
    expect(field.headingTo(from.x, from.z)).toBeCloseTo(Math.atan2(target.z - from.z, target.x - from.x), 6);
  });

  it('ages the whole field by how far the target went and converges again', () => {
    const field = openField();
    const first = { x: field.nodeX(5, 5), z: field.nodeZ(5, 5) };
    const second = { x: field.nodeX(30, 25), z: field.nodeZ(30, 25) };

    field.setTarget(first.x, first.z);
    field.settle();
    expect(field.sample(first.x, first.z)).toBeCloseTo(0, 4);

    field.setTarget(second.x, second.z);
    const restarted = field.update();
    expect(restarted.restarted).toBe(true);
    field.settle();

    expect(field.sample(second.x, second.z)).toBeCloseTo(0, 4);
    // The old target now reads the real distance instead of the zero it had before.
    expect(field.sample(first.x, first.z)).toBeGreaterThan(20 * field.cellSize);
    expect(field.sample(first.x, first.z)).toBeLessThan(60 * field.cellSize);
    expect(field.passes).toBe(2);
  });

  it('re-marks obstacles around a point from a world-space query', () => {
    const field = openField({ cols: 32, rows: 32 });
    field.setTarget(field.nodeX(5, 5), field.nodeZ(5, 5));
    field.settle();

    const centre = field.nodeAt(field.nodeX(10, 10), field.nodeZ(10, 10));
    expect(centre).toEqual({ q: 10, r: 10 });

    const changed = field.probe(field.nodeX(10, 10), field.nodeZ(10, 10), 1, () => true);
    expect(changed).toBe(1);
    expect(field.isBlocked(10, 10)).toBe(true);
    expect(field.probe(field.nodeX(10, 10), field.nodeZ(10, 10), 1, () => true)).toBe(0);
    expect(field.probe(field.nodeX(10, 10), field.nodeZ(10, 10), 1, () => false)).toBe(1);
    expect(field.isBlocked(10, 10)).toBe(false);
  });
});

describe('FelonySystem — REDRIVER2 pursuit rating', () => {
  it('only reports a crime a witness saw, then silences it for its window', () => {
    const felony = new FelonySystem();
    expect(felony.witnesses).toBe(false);
    expect(felony.note(FELONY.SPEEDING)).toBe(false);

    felony.witnesses = true;
    expect(felony.note(FELONY.SPEEDING)).toBe(true);
    expect(felony.rating).toBe(659);
    expect(felony.pursued).toBe(true);
    expect(felony.offences).toBe(1);

    // A second report inside the reoccurrence window is dropped.
    expect(felony.note(FELONY.SPEEDING)).toBe(false);
    felony.witnesses = false;
    felony.update(FELONY_RULES[FELONY.SPEEDING].reoccurrenceDelay - 1);
    expect(felony.cooldownOf(FELONY.SPEEDING)).toBe(1);
    expect(felony.note(FELONY.SPEEDING)).toBe(false);
    felony.update(1);
    felony.witnesses = true;
    expect(felony.note(FELONY.SPEEDING)).toBe(true);
    // Already pursued, an angry speeding report is worth nothing more.
    expect(felony.rating).toBe(659);
  });

  it('never reports stealing a cop car without a witness and caps at the maximum', () => {
    const felony = new FelonySystem();
    expect(felony.note(FELONY.COP_CAR_THEFT)).toBe(true); // the one crime with no witness rule
    expect(felony.rating).toBe(FELONY_LIMITS.MAX);
    expect(felony.pursued).toBe(true);
    expect(felony.roadblockWanted).toBe(true);
    felony.update(600);
    expect(felony.rating).toBe(FELONY_LIMITS.MAX);
  });

  it('raises the rating with angry points and requests one roadblock past the threshold', () => {
    const requests: number[] = [];
    const felony = new FelonySystem({ random: () => 0.5, onRoadblock: (delay) => requests.push(delay) });
    felony.witnesses = true;

    expect(felony.note(FELONY.VEHICLE_COLLISION)).toBe(true);
    expect(felony.rating).toBe(659);
    expect(felony.roadblockWanted).toBe(false);

    felony.witnesses = false;
    felony.update(FELONY_RULES[FELONY.VEHICLE_COLLISION].reoccurrenceDelay);
    felony.witnesses = true;
    expect(felony.note(FELONY.VEHICLE_COLLISION)).toBe(true);
    expect(felony.rating).toBe(1318); // an angry collision is worth its angry value
    expect(requests).toHaveLength(0);

    felony.witnesses = false;
    felony.update(FELONY_RULES[FELONY.VEHICLE_COLLISION].reoccurrenceDelay);
    felony.witnesses = true;
    expect(felony.note(FELONY.VEHICLE_COLLISION)).toBe(true);
    expect(felony.rating).toBe(1977);
    expect(felony.roadblockWanted).toBe(true);
    expect(requests).toEqual([128 + 128]);

    // The pursuit scales what an angry crime is worth: at half scale, 659 points is 329.
    const half = new FelonySystem({ random: () => 0.5, pursuitScale: 2048 });
    half.witnesses = true;
    half.note(FELONY.VEHICLE_COLLISION);
    half.witnesses = false;
    half.update(64);
    half.witnesses = true;
    expect(half.note(FELONY.VEHICLE_COLLISION)).toBe(true);
    expect(half.rating).toBe(659 + 329);
  });

  it('counts a sustained crime only once its rate limit is gathered', () => {
    const felony = new FelonySystem();
    felony.witnesses = true;

    for (let frame = 1; frame < FELONY_RULES[FELONY.WRONG_WAY].occurrenceDelay; frame++) {
      expect(felony.sustain(FELONY.WRONG_WAY, true)).toBe(false);
    }
    expect(felony.occurrenceOf(FELONY.WRONG_WAY)).toBe(23);
    expect(felony.rating).toBe(0);

    expect(felony.sustain(FELONY.WRONG_WAY, true)).toBe(true);
    expect(felony.occurrenceOf(FELONY.WRONG_WAY)).toBe(24);
    expect(felony.rating).toBe(659);

    felony.sustain(FELONY.WRONG_WAY, false);
    expect(felony.occurrenceOf(FELONY.WRONG_WAY)).toBe(0);

    // A crime with no rate limit reports on the first frame it is sustained.
    expect(felony.sustain(FELONY.NO_LIGHTS, true)).toBe(true);
  });

  it('cools down below the pursuit threshold and heats up while the cops see the player', () => {
    const mild = new FelonySystem({ rules: { [FELONY.SPEEDING]: { placid: 400 } } });
    mild.witnesses = true;
    expect(mild.note(FELONY.SPEEDING)).toBe(true);
    expect(mild.rating).toBe(400);
    expect(mild.pursued).toBe(false);

    mild.update(32);
    expect(mild.rating).toBe(399);
    mild.update(399 * 32);
    expect(mild.rating).toBe(0);
    mild.update(32);
    expect(mild.rating).toBe(0);

    // Above the threshold the rating is never cooled on its own, even without a witness.
    const hot = new FelonySystem();
    hot.witnesses = true;
    hot.note(FELONY.PEDESTRIAN_SCARE);
    expect(hot.rating).toBe(659);
    hot.witnesses = false;
    hot.update(600);
    expect(hot.rating).toBe(659);

    // While the cops still see the player, it creeps up a point every 32 frames, up to the maximum.
    hot.witnesses = true;
    hot.update(32);
    expect(hot.rating).toBe(660);
    hot.update(32 * (FELONY_LIMITS.MAX - 660));
    expect(hot.rating).toBe(FELONY_LIMITS.MAX);
    hot.update(3200);
    expect(hot.rating).toBe(FELONY_LIMITS.MAX);
  });

  it('drops a driving felony committed on foot and announces the first offence once', () => {
    const lines: FelonyKind[] = [];
    const felony = new FelonySystem({ onFirstOffence: (kind) => lines.push(kind) });
    felony.witnesses = true;

    felony.playerOnFoot = true;
    expect(felony.note(FELONY.RED_LIGHT)).toBe(true);
    expect(felony.rating).toBe(0);

    felony.playerOnFoot = false;
    felony.update(FELONY_RULES[FELONY.RED_LIGHT].reoccurrenceDelay);
    expect(felony.note(FELONY.BUILDING_COLLISION)).toBe(true);
    expect(felony.rating).toBe(659);
    expect(lines).toEqual([FELONY.RED_LIGHT]);
    felony.update(FELONY_RULES[FELONY.BUILDING_COLLISION].reoccurrenceDelay);
    expect(felony.note(FELONY.SPEEDING)).toBe(true);
    expect(lines).toHaveLength(1);
  });

  it('round-trips through a snapshot', () => {
    const felony = new FelonySystem({ random: () => 0.25 });
    felony.witnesses = true;
    felony.note(FELONY.RED_LIGHT);
    felony.note(FELONY.BUILDING_COLLISION);
    felony.update(40);

    const snapshot = felony.snapshot();
    expect(snapshot.rating).toBe(felony.rating);
    expect(snapshot.witnesses).toBe(true);
    expect(snapshot.cooldowns).toHaveLength(FELONY_KINDS.length);

    const copy = new FelonySystem({ random: () => 0.25 });
    copy.restore(snapshot);
    expect(copy.rating).toBe(felony.rating);
    expect(copy.witnesses).toBe(true);
    expect(copy.offences).toBe(felony.offences);
    for (const kind of FELONY_KINDS) {
      expect(copy.cooldownOf(kind)).toBe(felony.cooldownOf(kind));
      expect(copy.occurrenceOf(kind)).toBe(felony.occurrenceOf(kind));
    }
  });

  it('replays identically with a seeded random source', () => {
    const run = (): number[] => {
      const prng = createPrng('route66/pursuit').fork('roadblock');
      const felony = new FelonySystem({ random: () => prng.next() });
      felony.witnesses = true;
      const ratings: number[] = [];
      for (let frame = 0; frame < 200; frame++) {
        felony.sustain(FELONY.RECKLESS_DRIVING, frame % 40 < 30);
        felony.note(FELONY.SPEEDING);
        felony.update();
        ratings.push(felony.rating);
      }
      return ratings;
    };
    expect(run()).toEqual(run());
  });
});

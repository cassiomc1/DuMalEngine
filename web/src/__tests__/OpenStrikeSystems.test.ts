import { describe, it, expect } from 'vitest';
import {
  Arsenal,
  WEAPONS,
  WEAPON_LOADOUT,
  WEAPON_ZONES,
  createPrng,
  damageAt,
  resolveHit,
} from '../index';
import type { FireInput, Stance } from '../index';

const still: Stance = { speed: 0, runSpeed: 6.6, grounded: true, crouched: false, sprinting: false };
const idle: FireInput = { trigger: false, pressed: false, ads: false, reload: false, select: null, wheel: 0 };

describe('WeaponSystem — OpenStrike weapon table & damage', () => {
  it('prices a hit by zone and by falloff, and refuses a claim out of range', () => {
    const carbine = WEAPONS.carbine;
    expect(WEAPON_LOADOUT).toEqual(['carbine', 'shotgun', 'marksman']);
    expect(WEAPON_ZONES.head).toBe(4);

    expect(damageAt(carbine, 'body', 0)).toBe(26);
    expect(damageAt(carbine, 'head', 0)).toBe(104);
    expect(damageAt(carbine, 'limb', 0)).toBe(20); // 26 × 0.75 = 19.5, rounded up
    expect(damageAt(carbine, 'body', 22)).toBe(26); // the falloff starts at 22 m
    expect(damageAt(carbine, 'body', 70)).toBe(16); // 26 × 0.62
    expect(damageAt(carbine, 'body', 500)).toBe(16); // and stops at its minimum

    const shotgun = WEAPONS.shotgun;
    expect(damageAt(shotgun, 'body', 0)).toBe(13); // a pellet of the breacher
    expect(damageAt(shotgun, 'head', 3)).toBe(20); // 13 × 1.5
    expect(damageAt(shotgun, 'body', 22)).toBe(3); // 13 × 0.25

    const shot = { rule: carbine };
    expect(resolveHit(shot, { distance: 30, zone: 'head' })).toBe(damageAt(carbine, 'head', 30));
    expect(resolveHit(shot, { distance: carbine.range, zone: 'body' })).toBe(damageAt(carbine, 'body', carbine.range));
    expect(resolveHit(shot, { distance: carbine.range + 1, zone: 'body' })).toBeNull();
    expect(resolveHit(shot, { distance: Number.POSITIVE_INFINITY, zone: 'body' })).toBeNull();
    expect(resolveHit(shot, { distance: -1, zone: 'body' })).toBeNull();
  });
});

describe('WeaponSystem — fire timing, spread & recoil', () => {
  it('fires an automatic at the table rate inside a single frame', () => {
    const arsenal = new Arsenal({ random: () => 0.5 });
    const shots = arsenal.update(1, { ...idle, trigger: true, pressed: true }, still);

    // 660 rounds a minute is 11 a second: one second in a single frame is 11 of them, timed in it.
    expect(shots.length).toBeGreaterThanOrEqual(11);
    expect(shots.length).toBeLessThanOrEqual(12);
    expect(shots[0].at).toBeCloseTo(0, 6);
    expect(shots[1].at).toBeCloseTo(60 / 660, 6);
    expect(shots[0].pellets).toHaveLength(1);
    expect(shots[0].rule.id).toBe('carbine');
    expect(arsenal.slot.ammo).toBe(30 - shots.length);
    expect(arsenal.clock).toBeCloseTo(1, 6);
  });

  it('fires a semi-automatic once per press', () => {
    const arsenal = new Arsenal({ current: 2, random: () => 0.5 });
    expect(arsenal.rule.id).toBe('marksman');

    expect(arsenal.update(1 / 60, { ...idle, trigger: true, pressed: true }, still)).toHaveLength(1);
    expect(arsenal.update(1 / 60, { ...idle, trigger: true, pressed: false }, still)).toHaveLength(0);

    arsenal.update(0.5, idle, still);
    expect(arsenal.update(1 / 60, { ...idle, trigger: true, pressed: true }, still)).toHaveLength(1);
    expect(arsenal.slot.ammo).toBe(8);
  });

  it('spreads a shotgun into nine pellets inside the cone', () => {
    const arsenal = new Arsenal({ current: 1, random: () => 0.25 });
    const shots = arsenal.update(1, { ...idle, trigger: true, pressed: true }, still);

    expect(arsenal.rule.id).toBe('shotgun');
    expect(shots).toHaveLength(1);
    expect(shots[0].pellets).toHaveLength(9);

    const cone = arsenal.spread(still);
    for (const [right, up] of shots[0].pellets) {
      expect(Math.hypot(right, up)).toBeLessThanOrEqual(cone + 1e-9);
    }
  });

  it('opens the cone with movement, in the air and with every shot', () => {
    const arsenal = new Arsenal({ random: () => 0.5 });
    const hip = arsenal.spread(still);
    expect(hip).toBeCloseTo(WEAPONS.carbine.spread.hip, 9);
    expect(arsenal.spread({ ...still, speed: 6.6 })).toBeGreaterThan(hip);
    expect(arsenal.spread({ ...still, grounded: false })).toBeGreaterThan(hip);
    expect(arsenal.spread({ ...still, crouched: true })).toBeLessThan(hip);

    // The sights close the cone to the table's sight value.
    arsenal.update(0.5, { ...idle, ads: true }, still);
    expect(arsenal.ads).toBe(1);
    expect(arsenal.spread(still)).toBeCloseTo(WEAPONS.carbine.spread.ads, 4);
  });

  it('blooms with every shot and kicks the view back onto the aim', () => {
    const arsenal = new Arsenal({ random: () => 0.5 });
    const shots = arsenal.update(1 / 60, { ...idle, trigger: true, pressed: true }, still);
    expect(shots).toHaveLength(1);

    expect(arsenal.bloom).toBeCloseTo(WEAPONS.carbine.spread.bloom, 9);
    expect(arsenal.kickPitch).toBeGreaterThan(0);
    expect(arsenal.climbPitch).toBeGreaterThan(0);
    const climb = arsenal.climbPitch;
    const kick = arsenal.kickPitch;

    arsenal.update(1, idle, still);
    expect(arsenal.kickPitch).toBeLessThan(kick); // the kick came back
    expect(arsenal.bloom).toBe(0); // and the bloom closed
    expect(arsenal.climbPitch).toBe(climb); // the climb stays until the game takes it
  });

  it('reloads an empty magazine after the table time', () => {
    const events: number[] = [];
    const arsenal = new Arsenal({ random: () => 0.5, onReload: (_rule, at) => events.push(at) });

    const shots = arsenal.update(3, { ...idle, trigger: true, pressed: true }, still);
    expect(shots).toHaveLength(30);
    expect(shots[29].last).toBe(true);
    expect(arsenal.slot.ammo).toBe(0);
    // The empty magazine reloads itself, which the room is not told about (the shot told it).
    expect(arsenal.reloading).toBeCloseTo(WEAPONS.carbine.reload / 1000, 6);
    expect(events).toHaveLength(0);

    arsenal.update(WEAPONS.carbine.reload / 1000, idle, still);
    expect(arsenal.reloading).toBe(0);
    expect(arsenal.slot.ammo).toBe(30);
    expect(arsenal.slot.reserve).toBe(90);

    // A full magazine cannot be reloaded again.
    expect(arsenal.reload()).toBe(false);
  });

  it('loses a reload to a switch, and the room still counts it', () => {
    const events: number[] = [];
    const arsenal = new Arsenal({ random: () => 0.5, onReload: (_rule, at) => events.push(at) });
    const opening = arsenal.update(1, { ...idle, trigger: true, pressed: true }, still);
    expect(arsenal.slot.ammo).toBe(30 - opening.length);

    expect(arsenal.reload()).toBe(true);
    expect(events).toEqual([1]);
    const left = arsenal.reloading;
    expect(left).toBeCloseTo(WEAPONS.carbine.reload / 1000, 6);

    arsenal.update(1, { ...idle, select: 1 }, still);
    expect(arsenal.current).toBe(1);
    expect(arsenal.reloading).toBe(0);
    // The room counts the lost reload from the frame it was lost in (the clock has already moved on).
    expect(arsenal.slots[0].blockedUntil).toBeCloseTo(arsenal.clock + left, 6);

    // The restock of a respawn fills every magazine and the reserve.
    arsenal.slot.ammo = 2;
    arsenal.slot.reserve = 3;
    arsenal.restock();
    expect(arsenal.slot.ammo).toBe(WEAPONS.shotgun.mag);
    expect(arsenal.slot.reserve).toBe(WEAPONS.shotgun.reserve);

    arsenal.reset();
    expect(arsenal.slots.every((slot) => slot.ammo === slot.rule.mag)).toBe(true);
    expect(arsenal.ads).toBe(0);
  });

  it('replays a burst identically with a seeded source', () => {
    const run = (): number[][] => {
      const prng = createPrng('openstrike/burst');
      const arsenal = new Arsenal({ random: () => prng.next() });
      const out: number[][] = [];
      for (let frame = 0; frame < 40; frame++) {
        const shots = arsenal.update(1 / 60, { ...idle, trigger: true, pressed: frame === 0 }, still);
        for (const shot of shots) out.push([shot.at, shot.pellets[0][0], shot.pellets[0][1], arsenal.kickPitch]);
      }
      return out;
    };
    expect(run()).toEqual(run());
  });
});

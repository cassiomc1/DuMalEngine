/**
 * DuMalEngine — OpenStrike Weapon Table, Fire Timing & Hit Damage
 *
 * OpenStrike keeps its three weapons in one table (`src/config.ts`: what the room checks — damage per
 * pellet, hit zone multipliers, range, falloff, rate of fire, magazine, reload, pellets — next to what
 * only the client needs: spread, recoil and handling) and drives them from `src/weapons.ts`: which
 * weapon is up, its magazine and reserve, the reload, the sights, the spread cone that opens with
 * movement, in the air and with every shot, and the recoil that mostly comes back.
 *
 * Two rules from there are worth having in any shooter engine. Shots are timed *inside* a frame (the
 * update walks from the last shot to the end of the frame, not one shot per frame), so the rate of
 * fire is the table's at any frame rate. And the damage of a hit is one formula everywhere — the room
 * the match runs in, the client's own guess and the practice bots all call it —
 * `damageAt(weapon, zone, distance)`, so a claim cannot be paid more than the table allows.
 *
 * This is that: a table of default weapons with the same numbers, an `Arsenal` that turns input and a
 * stance into timed shots with pellets spread over the cone, and `resolveHit()` that prices a claim
 * by zone and distance (out of range pays nothing). Spread, recoil and reload are the client's; the
 * table's damage, zones, range, falloff, rate and pellets are the rules. Seed the random source with
 * `createPrng()` and a replay of a firefight matches shot for shot.
 */

export type HitZone = 'head' | 'body' | 'limb';

/** `zones`: what a hit on a part of a body multiplies the weapon's damage by. */
export const WEAPON_ZONES: Readonly<Record<HitZone, number>> = {
  head: 4,
  body: 1,
  limb: 0.75,
};

export interface WeaponSpread {
  /** Half angle of the cone from the hip, radians. */
  hip: number;
  /** Half angle with the sights up, radians. */
  ads: number;
  /** Added at full run speed. */
  move: number;
  /** Added while in the air. */
  air: number;
  /** Multiplies the cone while crouched and grounded. */
  crouch: number;
  /** Added per shot, up to `bloomMax`, decaying at `bloomDecay` a second. */
  bloom: number;
  bloomMax: number;
  bloomDecay: number;
}

export interface WeaponRecoil {
  /** The view's kick per shot, radians: up, and to a side. */
  up: number;
  side: number;
  /** The share of the kick that comes back, and how fast (1/s). */
  recover: number;
  rate: number;
  /** The kick's scale with the sights up. */
  ads: number;
}

export interface WeaponRule {
  id: string;
  title: string;
  /** Held down, it keeps firing; otherwise one shot per press. */
  auto: boolean;
  /** Damage of one pellet, point blank, on a zone of multiplier 1. */
  damage: number;
  zones: Readonly<Record<HitZone, number>>;
  /** Range, metres: a claim beyond it pays nothing. */
  range: number;
  /** Falloff between `start` and `end` metres down to `min` (a share of the damage). */
  falloff: { start: number; end: number; min: number };
  /** Rounds a minute. */
  rpm: number;
  /** Rounds in a magazine. */
  mag: number;
  /** Reload time, milliseconds. */
  reload: number;
  /** Pellets a shot. */
  pellets: number;
  /** Rounds carried beyond the magazine, refilled on a respawn. */
  reserve: number;
  spread: WeaponSpread;
  recoil: WeaponRecoil;
  /** Field of view with the sights up (degrees), and the time to bring them up (s). */
  adsFov: number;
  adsTime: number;
  /** Time to raise it after a switch (s). */
  draw: number;
  /** Run speed with it in hand, as a share. */
  mobility: number;
}

/** The original's three weapons, with its numbers. */
export const WEAPONS = {
  carbine: {
    id: 'carbine',
    title: 'VK-5 Carbine',
    auto: true,
    damage: 26,
    zones: WEAPON_ZONES,
    range: 120,
    falloff: { start: 22, end: 70, min: 0.62 },
    rpm: 660,
    mag: 30,
    reload: 2300,
    pellets: 1,
    reserve: 120,
    spread: { hip: 0.011, ads: 0.0012, move: 0.022, air: 0.06, crouch: 0.65, bloom: 0.0026, bloomMax: 0.022, bloomDecay: 0.05 },
    recoil: { up: 0.0105, side: 0.0045, recover: 0.6, rate: 7, ads: 0.75 },
    adsFov: 52,
    adsTime: 0.18,
    draw: 0.42,
    mobility: 1,
  },
  shotgun: {
    id: 'shotgun',
    title: 'M12 Breacher',
    auto: false,
    damage: 13,
    zones: { head: 1.5, body: 1, limb: 0.75 },
    range: 32,
    falloff: { start: 6, end: 22, min: 0.25 },
    rpm: 72,
    mag: 7,
    reload: 2700,
    pellets: 9,
    reserve: 28,
    spread: { hip: 0.048, ads: 0.036, move: 0.008, air: 0.02, crouch: 0.9, bloom: 0, bloomMax: 0, bloomDecay: 1 },
    recoil: { up: 0.07, side: 0.012, recover: 0.8, rate: 5, ads: 0.9 },
    adsFov: 62,
    adsTime: 0.2,
    draw: 0.5,
    mobility: 0.97,
  },
  marksman: {
    id: 'marksman',
    title: 'LR-9 Marksman',
    auto: false,
    damage: 64,
    zones: WEAPON_ZONES,
    range: 220,
    falloff: { start: 60, end: 160, min: 0.85 },
    rpm: 170,
    mag: 10,
    reload: 2900,
    pellets: 1,
    reserve: 40,
    spread: { hip: 0.03, ads: 0.0003, move: 0.045, air: 0.09, crouch: 0.6, bloom: 0.006, bloomMax: 0.02, bloomDecay: 0.03 },
    recoil: { up: 0.034, side: 0.008, recover: 0.75, rate: 5.5, ads: 0.8 },
    adsFov: 19,
    adsTime: 0.26,
    draw: 0.6,
    mobility: 0.92,
  },
} as const;

/** Keys 1, 2, 3 and the wheel walk these in order. */
export const WEAPON_LOADOUT = ['carbine', 'shotgun', 'marksman'] as const;

export type WeaponId = keyof typeof WEAPONS;

export interface ArsenalSlot {
  rule: WeaponRule;
  ammo: number;
  reserve: number;
  /** It cannot fire before this time (s): a reload the room has been told about and still counts. */
  blockedUntil: number;
}

export interface Stance {
  /** Speed on the ground plane, m/s. */
  speed: number;
  /** The speed that counts as running flat out, m/s. */
  runSpeed: number;
  grounded: boolean;
  crouched: boolean;
  sprinting: boolean;
}

export interface FireInput {
  /** The trigger is held. */
  trigger: boolean;
  /** The trigger went down this frame. */
  pressed: boolean;
  /** The sights are wanted up. */
  ads: boolean;
  reload: boolean;
  /** A weapon picked by its key (an index into the loadout), or `null`. */
  select: number | null;
  /** Wheel notches, positive for the next weapon. */
  wheel: number;
}

export interface Shot {
  rule: WeaponRule;
  /** Time the shot left, s. */
  at: number;
  /** One direction a pellet, as angles off the view's axis (right, up), radians. */
  pellets: [number, number][];
  /** The magazine was emptied by this shot. */
  last: boolean;
  /** Where the view was off the player's aim as it left (up, left), radians. */
  off: [number, number];
}

export interface ArsenalOptions {
  /** The weapon the player starts with (default the loadout's first). */
  current?: number;
  /** Rounds the player is given, if not the table's reserved pair. */
  table?: Record<string, WeaponRule>;
  /** Random source for the pellets and the kick (default `Math.random`; seed it to replay). */
  random?: () => number;
  /** Called when a reload starts by hand, so the room can count it. */
  onReload?: (rule: WeaponRule, at: number) => void;
  /** Sounds the game may play: `dry`, `reload`, `reloaded`, `switch`, `ads`. */
  onSound?: (name: string) => void;
}

/**
 * Damage of one pellet at `distance` metres on `zone`, as OpenStrike's `damageAt` gives it: the
 * falloff between its two distances, then the zone's multiplier, then a rounding that always pays at
 * least one point. A claim beyond the weapon's range is handled by `resolveHit()`.
 */
export function damageAt(
  rule: Pick<WeaponRule, 'damage' | 'zones' | 'falloff'>,
  zone: HitZone,
  distance: number,
): number {
  const { start, end, min } = rule.falloff;
  const falloff =
    distance <= start ? 1 : distance >= end ? min : 1 - (1 - min) * ((distance - start) / (end - start));
  return Math.max(1, Math.round(rule.damage * rule.zones[zone] * falloff));
}

export interface HitClaim {
  /** Distance from the shooter to the hit, m. */
  distance: number;
  zone: HitZone;
}

/**
 * Prices a hit a client claims against the shot the arsenal actually fired: `null` when the claim is
 * out of the weapon's range (a claim the room refuses), otherwise the damage the table pays.
 */
export function resolveHit(shot: Pick<Shot, 'rule'>, claim: HitClaim): number | null {
  if (!Number.isFinite(claim.distance) || claim.distance < 0 || claim.distance > shot.rule.range) return null;
  return damageAt(shot.rule, claim.zone, claim.distance);
}

/**
 * The player's hands: which weapon is up, its magazine and reserve, the reload, the sights, the
 * spread cone and the recoil. `update()` turns input and a stance into the shots that left during
 * the frame, timed inside it, so the rate of fire is the table's at any frame rate.
 */
export class Arsenal {
  readonly slots: ArsenalSlot[];
  /** Simulation time, s, since the match began. */
  clock = 0;
  /** Which weapon is up. */
  current: number;
  /** The sights, 0 from the hip, 1 up. */
  ads = 0;
  /** Seconds left of the reload (0: none), and of raising the weapon after a switch. */
  reloading = 0;
  drawing = 0;
  /** The spread the shots have added, radians. */
  bloom = 0;
  /** The view's offset from the player's aim, radians: the kick that comes back. */
  kickPitch = 0;
  kickYaw = 0;
  /** Recoil that does not come back: the game takes it into the aim and zeroes it. */
  climbPitch = 0;
  climbYaw = 0;
  /** When the last shot left (s), and how many shots are in the current burst. */
  lastShot = -10;
  burst = 0;

  private readonly random: () => number;
  private readonly onReload?: (rule: WeaponRule, at: number) => void;
  private readonly onSound?: (name: string) => void;
  private nextFire = 0;
  /** Seconds a press of a semi-automatic trigger waits for the weapon to be ready. */
  private wanted = 0;
  private pending: number | null = null;

  constructor(options: ArsenalOptions = {}) {
    const table = options.table ?? WEAPONS;
    this.random = options.random ?? Math.random;
    this.onReload = options.onReload;
    this.onSound = options.onSound;
    this.current = Math.max(0, Math.min(WEAPON_LOADOUT.length - 1, Math.floor(options.current ?? 0)));
    this.slots = WEAPON_LOADOUT.map((id) => {
      const rule = { ...(table[id] ?? WEAPONS[id]) };
      return { rule, ammo: rule.mag, reserve: rule.reserve, blockedUntil: 0 };
    });
  }

  /** The weapon in hand. */
  get slot(): ArsenalSlot {
    return this.slots[this.current] as ArsenalSlot;
  }

  get rule(): WeaponRule {
    return this.slot.rule;
  }

  /** Full magazines and reserves, nothing in progress (a new round). */
  reset(): void {
    for (const slot of this.slots) {
      slot.ammo = slot.rule.mag;
      slot.reserve = slot.rule.reserve;
      slot.blockedUntil = 0;
    }
    this.settle();
  }

  /** Nothing in progress: no reload, no kick, sights down (a respawn). */
  settle(): void {
    this.reloading = 0;
    this.drawing = 0.25;
    this.ads = 0;
    this.bloom = 0;
    this.kickPitch = 0;
    this.kickYaw = 0;
    this.climbPitch = 0;
    this.climbYaw = 0;
    this.pending = null;
    this.wanted = 0;
    this.burst = 0;
  }

  /**
   * The player died: every magazine that is not full is reloaded while it waits (the room is told and
   * counts the reload from now, so a weapon may still be blocked for a moment after a quick respawn),
   * and the reserve is what a fresh spawn carries.
   */
  restock(): void {
    for (const slot of this.slots) {
      if (slot.ammo < slot.rule.mag) {
        slot.ammo = slot.rule.mag;
        slot.blockedUntil = Math.max(slot.blockedUntil, this.clock + slot.rule.reload / 1000);
        this.onReload?.(slot.rule, this.clock);
      }
      slot.reserve = slot.rule.reserve;
    }
    this.reloading = 0;
  }

  /** The cone's half angle now, radians. */
  spread(stance: Stance): number {
    const spread = this.rule.spread;
    let angle = spread.hip + (spread.ads - spread.hip) * this.ads;
    angle += spread.move * Math.min(1, stance.runSpeed > 0 ? stance.speed / stance.runSpeed : 0) * (1 - 0.7 * this.ads);
    if (!stance.grounded) angle += spread.air;
    angle += this.bloom;
    if (stance.crouched && stance.grounded) angle *= spread.crouch;
    return angle;
  }

  /** A reload by hand: false when the magazine is full, the reserve is empty or one is under way. */
  reload(): boolean {
    return this.beginReload(true);
  }

  private beginReload(byHand: boolean): boolean {
    const slot = this.slot;
    if (this.reloading > 0 || slot.ammo >= slot.rule.mag || slot.reserve <= 0) return false;
    this.reloading = slot.rule.reload / 1000;
    this.onSound?.('reload');
    if (byHand) this.onReload?.(slot.rule, this.clock);
    return true;
  }

  /** Switches to a slot, losing a reload in progress (the room still counts it, so it stays blocked). */
  select(index: number): void {
    if (index === this.current || index < 0 || index >= this.slots.length) return;
    if (this.reloading > 0) {
      const slot = this.slot;
      slot.blockedUntil = Math.max(slot.blockedUntil, this.clock + this.reloading);
    }
    this.reloading = 0;
    this.current = index;
    this.drawing = this.rule.draw;
    this.bloom = 0;
    this.burst = 0;
    this.wanted = 0;
    this.onSound?.('switch');
  }

  /** A frame of `dt` seconds; returns the shots that left during it, in order. */
  update(dt: number, input: FireInput, stance: Stance): Shot[] {
    const from = this.clock;
    const to = from + dt;
    this.clock = to;
    const shots: Shot[] = [];
    if (!(dt > 0)) return shots;

    if (input.select !== null) this.pending = input.select;
    if (input.wheel !== 0) {
      const start = this.pending ?? this.current;
      const count = this.slots.length;
      this.pending = (((start + (input.wheel > 0 ? 1 : -1)) % count) + count) % count;
    }
    if (this.pending !== null) {
      this.select(this.pending);
      this.pending = null;
    }

    const slot = this.slot;
    const rule = slot.rule;

    this.drawing = Math.max(0, this.drawing - dt);
    if (this.reloading > 0) {
      this.reloading -= dt;
      if (this.reloading <= 0) {
        this.reloading = 0;
        const take = Math.min(rule.mag - slot.ammo, slot.reserve);
        slot.ammo += take;
        slot.reserve -= take;
        this.onSound?.('reloaded');
      }
    }
    if (input.reload) this.reload();

    // The sights come up while the button is held and the hands are free.
    const up = input.ads && this.reloading === 0 && this.drawing === 0 && !stance.sprinting;
    this.ads = up ? Math.min(1, this.ads + dt / rule.adsTime) : Math.max(0, this.ads - (dt / rule.adsTime) * 1.3);

    // The trigger: an automatic fires while held, a semi-automatic once a press, and a press a moment
    // early still counts (it waits up to 0.15 s for the weapon to be ready).
    this.wanted = input.pressed ? 0.15 : Math.max(0, this.wanted - dt);
    const pulling = rule.auto ? input.trigger : this.wanted > 0;
    const interval = 60 / rule.rpm;

    if (pulling && !stance.sprinting && this.drawing === 0 && this.reloading === 0) {
      let at = Math.max(this.nextFire, slot.blockedUntil, from);
      while (at <= to && slot.ammo > 0) {
        slot.ammo--;
        const cone = this.spread(stance);
        const pellets: [number, number][] = [];
        for (let index = 0; index < rule.pellets; index++) {
          // Uniform over the cone's disc.
          const radius = cone * Math.sqrt(this.random());
          const angle = this.random() * Math.PI * 2;
          pellets.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
        }
        shots.push({
          rule,
          at,
          pellets,
          last: slot.ammo === 0,
          off: [this.kickPitch + this.climbPitch, this.kickYaw + this.climbYaw],
        });

        // The kick: up, and to a side that leans one way for a few shots, then the other.
        const scale = 1 - (1 - rule.recoil.ads) * this.ads;
        const lean = Math.sin(this.burst * 0.7) * 0.6;
        const kickUp = rule.recoil.up * scale * (0.85 + 0.3 * this.random());
        const kickSide = rule.recoil.side * scale * (lean + (this.random() * 2 - 1) * 0.7);
        this.kickPitch += kickUp * rule.recoil.recover;
        this.kickYaw += kickSide * rule.recoil.recover;
        this.climbPitch += kickUp * (1 - rule.recoil.recover);
        this.climbYaw += kickSide * (1 - rule.recoil.recover);
        this.bloom = Math.min(rule.spread.bloomMax, this.bloom + rule.spread.bloom);
        this.burst++;
        this.lastShot = at;
        this.nextFire = at + interval;
        this.wanted = 0;
        if (!rule.auto) break;
        at = this.nextFire;
      }

      if (slot.ammo === 0 && shots.length === 0 && input.pressed) this.onSound?.('dry');
      // An empty magazine reloads itself (the room counts that reload from the shot that emptied it).
      if (slot.ammo === 0 && slot.reserve > 0) this.beginReload(false);
    }

    // The kick that comes back, the bloom that closes, the burst that ends.
    const decay = Math.exp(-rule.recoil.rate * dt);
    this.kickPitch *= decay;
    this.kickYaw *= decay;
    if (to - this.lastShot > interval * 1.5) {
      this.bloom = Math.max(0, this.bloom - rule.spread.bloomDecay * dt);
      if (to - this.lastShot > 0.35) this.burst = 0;
    }

    return shots;
  }
}

/**
 * Level progression for the 200-level campaign and endless mode.
 *
 * Mechanics arrive gradually (levels 1-5 are the hand-made tutorial):
 *   double-deckers L4, diagonal parking L7, bendy buses L11 (not on the L10 boss),
 *   mystery buses L15, wheel clamps L25, planters L31 (not on the L30 boss).
 * scripts/build-levels.ts makes sure each debut level really contains its
 * mechanic and no earlier generated level does, so mechanicIntro is accurate.
 * Every 5th level is a breather (tag 'breather'); every 10th a boss (tag 'boss').
 * Lots stay phone-portrait friendly: lotW <= 9, lotH <= 11, at most 7 bays in total.
 */
import type { LevelDef, VehicleKind } from '../core/types';
import type { GenParams } from './generator';

export const LAST_LEVEL = 200;

export const INTRO = {
  double: 4,
  diagonal: 7,
  bendy: 11,
  mystery: 15,
  clamps: 25,
  planters: 31,
} as const;

export type LevelTag = 'breather' | 'boss';

/** Mechanics that get a one-line tip on their first generated campaign level. */
export type Mechanic = 'diagonal' | 'bendy' | 'mystery' | 'clamps' | 'planters';

export const MECHANICS: readonly Mechanic[] = ['diagonal', 'bendy', 'mystery', 'clamps', 'planters'];

const MECHANIC_TIPS: Record<Mechanic, string> = {
  diagonal: 'Some buses are parked at an angle: they drive out diagonally.',
  bendy: 'Bendy buses are extra long and seat twelve passengers.',
  mystery: 'Mystery buses are back: clear the way to see their colour.',
  clamps: 'Clamped buses wait until enough other buses have left.',
  planters: 'Planters never move, but no bus is parked facing one.',
};

/** True when the level contains at least one instance of the mechanic. */
export function hasMechanic(level: LevelDef, m: Mechanic): boolean {
  switch (m) {
    case 'diagonal':
      return level.vehicles.some((v) => v.dir % 2 === 1);
    case 'bendy':
      return level.vehicles.some((v) => v.kind === 'bendy');
    case 'mystery':
      return level.vehicles.some((v) => !!v.mystery);
    case 'clamps':
      return level.vehicles.some((v) => (v.clamp ?? 0) > 0);
    case 'planters':
      return (level.obstacles ?? []).some((o) => o.kind === 'planter');
  }
}

/** The mechanic whose debut is campaign level n, if any. */
export function mechanicAt(n: number): Mechanic | undefined {
  return MECHANICS.find((m) => INTRO[m] === n);
}

/**
 * One-line tip for the level where a mechanic first appears in the generated
 * campaign. The level pack build guarantees that level contains the mechanic.
 */
export function mechanicIntro(n: number): string | undefined {
  const m = mechanicAt(n);
  return m ? MECHANIC_TIPS[m] : undefined;
}

export function levelTag(n: number): LevelTag | undefined {
  if (n <= 5) return undefined;
  if (n % 10 === 0) return 'boss';
  if (n % 5 === 0) return 'breather';
  return undefined;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Campaign progress 0..1. */
function progress(n: number): number {
  return clamp((n - 1) / (LAST_LEVEL - 1), 0, 1);
}

function lotFor(n: number): [number, number] {
  if (n < 16) return [7, 8];
  if (n < 36) return [7, 9];
  if (n < 61) return [8, 9];
  if (n < 91) return [8, 10];
  if (n < 131) return [9, 10];
  return [9, 11];
}

/** Rough count of vehicles a lot can hold at ~60% coverage with a typical mix. */
export function lotCapacity(w: number, h: number): number {
  return Math.floor((w * h * 0.6) / 1.65);
}

export function paramsForLevel(level: number): GenParams {
  const n = clamp(Math.round(level), 1, LAST_LEVEL);
  const t = progress(n);
  const tag = levelTag(n);
  const [lotW, lotH] = lotFor(n);

  let vehicles = Math.round(6 + 30 * Math.pow(t, 0.65));
  if (tag === 'breather') vehicles = Math.round(vehicles * 0.75);
  if (tag === 'boss') vehicles += 3;
  vehicles = clamp(vehicles, 4, lotCapacity(lotW, lotH));

  let colors = 2 + Math.round(5 * Math.pow(t, 0.7));
  if (tag === 'boss') colors += 1;
  if (tag === 'breather') colors -= 1;
  colors = clamp(colors, 2, Math.min(7, vehicles));

  let bays = n < 20 ? 4 : 5;
  if (tag === 'breather') bays += 1;
  const lockedBays = Math.min(2, 7 - bays);

  // Bay pressure in the intended solution. Early lots are small, so the pressure
  // has to come from the bays; later the sheer number of vehicles and colours
  // carries the difficulty and the planned solution can be roomier.
  let concurrency = n < 20 ? 2 : n < 165 ? 3 : 2;
  if (tag === 'boss') concurrency += 1;
  if (tag === 'breather') concurrency -= 1;
  concurrency = clamp(concurrency, 1, bays);

  let interleave = 0.15 + 0.7 * t;
  if (tag === 'boss') interleave += 0.15;
  if (tag === 'breather') interleave -= 0.2;
  interleave = clamp(interleave, 0, 1);

  const kinds: Partial<Record<VehicleKind, number>> = { mini: 2, midi: 2, city: 2 };
  if (n >= INTRO.double) kinds.double = n < 12 ? 0.8 : 1.2;
  if (n >= INTRO.bendy) kinds.bendy = n < 20 ? 0.6 : 1;
  // Late levels lean towards bigger buses (longer runs of passengers).
  if (n > 120) kinds.mini = 1.5;

  let diagonal = 0;
  if (n >= INTRO.diagonal) diagonal = (0.08 + 0.17 * t) * (n % 3 === 0 ? 0.4 : 1);
  if (n === INTRO.diagonal) diagonal = 0.15;

  let mystery = 0;
  if (n >= INTRO.mystery) {
    mystery = 1 + Math.round(4 * clamp((n - INTRO.mystery) / 150, 0, 1));
    if (tag === 'boss') mystery += 1;
    if (tag === 'breather') mystery -= 1;
    if (n % 4 === 3) mystery -= 1;
    // The level that introduces a mechanic always shows exactly one of it.
    mystery = n === INTRO.mystery ? 1 : Math.max(0, mystery);
  }

  let clamps = 0;
  if (n >= INTRO.clamps) {
    if (n === INTRO.clamps) clamps = 1;
    else if (n % 3 === 1 || tag === 'boss') clamps = 1 + Math.round(2 * clamp((n - INTRO.clamps) / 150, 0, 1));
  }

  let obstacles = 0;
  if (n >= INTRO.planters) {
    if (n === INTRO.planters) obstacles = 1;
    else if (n % 4 === 1 || n % 4 === 2) obstacles = 1 + (n > 100 && n % 2 === 0 ? 1 : 0);
  }

  return {
    lotW,
    lotH,
    vehicles,
    kinds,
    colors,
    bays,
    lockedBays,
    diagonal,
    concurrency,
    interleave,
    mystery,
    clamps,
    obstacles,
    depth: 0.5 + 0.3 * t,
    hold: clamp(0.2 + 0.4 * t + (tag === 'boss' ? 0.2 : 0), 0, 1),
    dig: 0.2 + 0.6 * t,
  };
}

/**
 * Target band [lo, hi] for estimateDifficulty (heuristic fail rate) of level n.
 * Rises over the campaign; breathers dip, bosses spike.
 */
export function targetDifficulty(level: number): [number, number] {
  const n = clamp(Math.round(level), 1, LAST_LEVEL);
  if (n <= 5) return [0, 0.1];
  let base = 0.04 + 0.52 * Math.pow((n - 6) / (LAST_LEVEL - 6), 0.9);
  const tag = levelTag(n);
  if (tag === 'breather') base *= 0.45;
  if (tag === 'boss') base += 0.15;
  const lo = Math.max(0, base - 0.08);
  const hi = Math.min(0.95, base + 0.08);
  return [Math.round(lo * 1000) / 1000, Math.round(hi * 1000) / 1000];
}

/**
 * Endless mode: k = number of endless levels already cleared (0-based). Starts at
 * roughly campaign level 60 and climbs to the level-200 settings; every 5th
 * endless level is a little harder (and tagged 'boss' by makeEndlessLevel).
 */
export function endlessParams(k: number): GenParams {
  const kk = Math.max(0, Math.floor(k));
  let n = Math.min(199, 61 + 6 * kk);
  if (n % 5 === 0) n += n === 200 ? -1 : 1; // skip campaign breather/boss tweaks
  const p = paramsForLevel(n);
  // The campaign tunes bay pressure per level with a seed search; endless uses a
  // steady setting instead and relies on a quick runtime pick (endlessTarget).
  p.concurrency = Math.min(p.bays, 3);
  if (kk % 5 === 4) {
    p.concurrency = Math.min(p.bays, p.concurrency + 1);
    p.interleave = Math.min(1, p.interleave + 0.1);
    p.hold = Math.min(1, (p.hold ?? 0) + 0.2);
  }
  return p;
}

/** Fail-rate band makeEndlessLevel aims for (first candidate inside it wins). */
export function endlessTarget(k: number): [number, number] {
  const kk = Math.max(0, Math.floor(k));
  const base = 0.22 + 0.33 * Math.min(1, kk / 25) + (kk % 5 === 4 ? 0.12 : 0);
  return [Math.round((base - 0.12) * 1000) / 1000, Math.round((base + 0.12) * 1000) / 1000];
}

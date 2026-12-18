/**
 * Level progression for the campaign (interim 200-level pack) and endless mode.
 *
 * Mechanics arrive gradually (levels 1-5 are the hand-made tutorial):
 *   diagonal parking L7, mystery buses L15, wheel clamps L25, planters L31,
 *   ambulances L40, fire engines L60, double-deckers L120.
 * scripts/build-levels.ts makes sure each debut level really contains its
 * mechanic and no earlier generated level does, so mechanicIntro is accurate.
 *
 * Every level ending in 5 is 'tight' (a narrower range of winning lines: the intended
 * solution keeps more bays busy) and every level ending in 0 a 'boss' (tighter still).
 * Lots are square and grow over the campaign, so buses get smaller on screen.
 * Bays: 4 on most levels; in every block of 50 levels one level starts with 5 and one
 * with 3 (never a tight, boss or debut level); there is always exactly one extra bay the game
 * can offer (lockedBays = 1).
 */
import { colorsForLevel } from '../core/palette';
import { hashSeed } from '../core/rng';
import type { LevelDef, VehicleKind } from '../core/types';
import type { GenParams } from './generator';

export const LAST_LEVEL = 200;

export const INTRO = {
  diagonal: 7,
  mystery: 15,
  clamps: 25,
  planters: 31,
  ambulance: 40,
  fire: 60,
  double: 120,
} as const;

export type LevelTag = 'tight' | 'boss';

/** Mechanics that get a one-line tip on their first generated campaign level. */
export type Mechanic = keyof typeof INTRO;

export const MECHANICS: readonly Mechanic[] = ['diagonal', 'mystery', 'clamps', 'planters', 'ambulance', 'fire', 'double'];

/** Real-time limit for firefighters once their clock starts. */
export const FIRE_SECONDS = 20;
/** Design-time move budget for firefighters (what 20 seconds comfortably allows). */
export const FIRE_MOVES = 7;

const MECHANIC_TIPS: Record<Mechanic, string> = {
  diagonal: 'Some buses are parked at an angle: they drive out diagonally.',
  mystery: 'Mystery buses are back: clear the way to see their colour.',
  clamps: 'Clamped buses wait until enough other buses have left.',
  planters: 'Planters never move, but no bus is parked facing one.',
  ambulance: 'Paramedics! Once one is near the front, get them all away within the moves shown.',
  fire: `Firefighters! Once one is near the front you have ${FIRE_SECONDS} seconds to get them all away.`,
  double: 'Double-deckers seat twelve in the space of a city bus.',
};

/** True when the level contains at least one instance of the mechanic. */
export function hasMechanic(level: LevelDef, m: Mechanic): boolean {
  switch (m) {
    case 'diagonal':
      return level.vehicles.some((v) => v.dir % 2 === 1);
    case 'mystery':
      return level.vehicles.some((v) => !!v.mystery);
    case 'clamps':
      return level.vehicles.some((v) => (v.clamp ?? 0) > 0);
    case 'planters':
      return (level.obstacles ?? []).some((o) => o.kind === 'planter');
    case 'ambulance':
      return level.vehicles.some((v) => v.kind === 'ambulance');
    case 'fire':
      return level.vehicles.some((v) => v.kind === 'fire');
    case 'double':
      return level.vehicles.some((v) => v.kind === 'double');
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
  if (n % 10 === 5) return 'tight';
  return undefined;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Campaign progress 0..1. */
function progress(n: number): number {
  return clamp((n - 1) / (LAST_LEVEL - 1), 0, 1);
}

/** Side of the (square) lot on campaign level n. */
export function lotSize(n: number): number {
  if (n <= 5) return 6;
  if (n < 16) return 7;
  if (n < 36) return 8;
  if (n < 61) return 9;
  if (n < 91) return 10;
  if (n < 131) return 11;
  return 12;
}

/** Rough count of vehicles a lot can hold at ~60% coverage with a typical mix. */
export function lotCapacity(w: number, h: number): number {
  return Math.floor((w * h * 0.6) / 1.65);
}

/** Levels per block for the bay variations: one 5-bay and one 3-bay level in each. */
export const BAY_BLOCK = 50;

/** The 5-bay and 3-bay levels of block b (levels b*50+1 .. b*50+50). */
function bayLevels(b: number): { five: number; three: number } {
  const first = b * BAY_BLOCK + 1;
  // Block 0: the 3-bay level is the "bays are limited" tutorial (L3); no 5 bays in the tutorial.
  const five = b === 0 ? 6 + (hashSeed(`bays5:${b}`) % (BAY_BLOCK - 5)) : first + (hashSeed(`bays5:${b}`) % BAY_BLOCK);
  if (b === 0) return { five, three: 3 };
  const cands: number[] = [];
  for (let n = first; n < first + BAY_BLOCK; n++) if (n % 5 !== 0 && n !== five && !mechanicAt(n)) cands.push(n);
  return { five, three: cands[hashSeed(`bays3:${b}`) % cands.length] };
}

/** Open bays at the start of campaign level n (4, or 5 / 3 on about 2% of levels each). */
export function baysForLevel(n: number): number {
  const k = Math.max(1, Math.floor(n));
  const { five, three } = bayLevels(Math.floor((k - 1) / BAY_BLOCK));
  return k === five ? 5 : k === three ? 3 : 4;
}

/** Locked bays (the one extra bay the game may offer after repeated failures). */
export const LOCKED_BAYS = 1;

/**
 * Emergency vehicles on campaign level n: ambulances from L40, fire engines from L60,
 * each on roughly a third of the levels after its debut (debut levels have one, and
 * only their own kind).
 */
export function emergencyFor(n: number): { ambulances: number; fires: number; medicMoves: number } {
  const t = progress(n);
  let ambulances = 0;
  let fires = 0;
  if (n === INTRO.ambulance) ambulances = 1;
  else if (n > INTRO.ambulance && n !== INTRO.fire && hashSeed(`amb:${n}`) % 3 === 0) {
    ambulances = hashSeed(`amb2:${n}`) % 100 < 20 + 35 * t ? 2 : 1;
  }
  if (n === INTRO.fire) fires = 1;
  else if (n > INTRO.fire && hashSeed(`fire:${n}`) % 3 === 0) {
    fires = hashSeed(`fire2:${n}`) % 100 < 15 + 30 * t ? 2 : 1;
  }
  // Two clocks on one level only later on.
  if (ambulances && fires && n < 100) {
    if (hashSeed(`pick:${n}`) % 2) ambulances = 0;
    else fires = 0;
  }
  const medicMoves = n < 100 || hashSeed(`medic:${n}`) % 2 ? 6 : 5;
  return { ambulances, fires, medicMoves };
}

export function paramsForLevel(level: number): GenParams {
  const n = clamp(Math.round(level), 1, LAST_LEVEL);
  const t = progress(n);
  const tag = levelTag(n);
  const side = lotSize(n);

  let vehicles = Math.round(6 + 40 * Math.pow(t, 0.65));
  if (tag === 'boss') vehicles += 3;
  vehicles = clamp(vehicles, 4, lotCapacity(side, side));

  let colors = 2 + Math.round(5 * Math.pow(t, 0.7));
  if (tag === 'boss') colors += 1;
  colors = clamp(colors, 2, Math.min(7, vehicles, colorsForLevel(n).length));

  const bays = baysForLevel(n);
  const lockedBays = LOCKED_BAYS;

  // Bay pressure in the intended solution: tight and boss levels keep more bays busy,
  // which leaves fewer alternative winning lines.
  let concurrency = 2;
  if (tag === 'tight') concurrency += 1;
  if (tag === 'boss') concurrency += 1;
  concurrency = clamp(concurrency, 1, bays);

  let interleave = 0.12 + 0.65 * t;
  if (tag === 'tight') interleave += 0.08;
  if (tag === 'boss') interleave += 0.15;
  interleave = clamp(interleave, 0, 1);

  const kinds: Partial<Record<VehicleKind, number>> = { mini: 2, midi: 2, city: 2 };
  if (n >= INTRO.double) kinds.double = n < 130 ? 0.8 : 1.2;
  // Late levels lean towards bigger buses (longer runs of passengers).
  if (n > 120) kinds.mini = 1.5;

  let diagonal = 0;
  if (n >= INTRO.diagonal) diagonal = (0.08 + 0.17 * t) * (n % 3 === 0 ? 0.4 : 1);
  if (n === INTRO.diagonal) diagonal = 0.15;

  let mystery = 0;
  if (n >= INTRO.mystery) {
    mystery = 1 + Math.round(4 * clamp((n - INTRO.mystery) / 150, 0, 1));
    if (tag === 'boss') mystery += 1;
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

  const em = emergencyFor(n);

  return {
    lotW: side,
    lotH: side,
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
    hold: clamp(0.1 + 0.35 * t + (tag === 'boss' ? 0.2 : tag === 'tight' ? 0.1 : 0), 0, 1),
    dig: 0.2 + 0.6 * t,
    ambulances: em.ambulances,
    fires: em.fires,
    medicMoves: em.medicMoves,
    fireMoves: FIRE_MOVES,
    fireSeconds: FIRE_SECONDS,
    variants: 2,
  };
}

/**
 * Target band [lo, hi] for the heuristic fail rate (estimateLevelDifficulty) of level n.
 * Rises over the campaign; tight levels sit above their neighbours, bosses higher still.
 */
export function targetDifficulty(level: number): [number, number] {
  const n = clamp(Math.round(level), 1, LAST_LEVEL);
  if (n <= 5) return [0, 0.1];
  let base = 0.04 + 0.52 * Math.pow((n - 6) / (LAST_LEVEL - 6), 0.9);
  const tag = levelTag(n);
  if (tag === 'tight') base += 0.08;
  if (tag === 'boss') base += 0.15;
  const lo = Math.max(0, base - 0.08);
  const hi = Math.min(0.95, base + 0.08);
  return [Math.round(lo * 1000) / 1000, Math.round(hi * 1000) / 1000];
}

/**
 * Endless mode: k = number of endless levels already cleared (0-based). Starts at
 * roughly campaign level 60 and climbs to the level-200 settings; every 5th
 * endless level is a little harder (and tagged 'boss' by makeEndlessLevel).
 * Endless always has 4 bays (+1 locked).
 */
export function endlessParams(k: number): GenParams {
  const kk = Math.max(0, Math.floor(k));
  let n = Math.min(199, 61 + 6 * kk);
  if (n % 5 === 0) n += n === 200 ? -1 : 1; // skip campaign tight/boss tweaks
  const p = paramsForLevel(n);
  p.bays = 4;
  // The campaign tunes bay pressure per level with a seed search; endless uses a
  // steady setting instead and relies on a quick runtime pick (endlessTarget).
  // (The campaign build mostly settles a notch or two below the raw schedule.)
  p.concurrency = 1;
  p.hold = Math.max(0, (p.hold ?? 0) - 0.3);
  p.interleave = Math.max(0, p.interleave - 0.16);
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

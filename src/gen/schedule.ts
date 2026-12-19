/**
 * Level progression for the 600-level campaign and endless mode (v3).
 *
 * Everything keys off src/unlocks.ts (UNLOCK, lotSizeFor, multiLineFor, baysFor) and the
 * palette's colorsForLevel, so the UI, tips and generator agree:
 *   - square lots grow fast (6x6 at level 1, the 15x15 maximum from level 30) and fill up
 *     towards the owner's reference density (about 75 vehicles on a 15x15 lot by ~level 120);
 *   - mechanics debut at their UNLOCK level (the debut level always contains exactly that
 *     mechanic's first instance; no earlier level contains it) and then appear on a share of
 *     levels that grows over the campaign;
 *   - every layout comes from a pattern (pickPattern cycles the whole library in shuffled
 *     blocks so consecutive levels look different);
 *   - difficulty knobs (bay pressure, carried buses, buried targets, shortcut avoidance,
 *     rare colours) ramp to "fiendish" by about level 300 and stay there, with tight levels
 *     (n % 10 == 5: few solutions) and bosses (n % 10 == 0: unique or near-unique) above
 *     their neighbours. Every generated level is solvable by construction and verified.
 */
import { colorsForLevel, MAX_LEVEL_COLORS } from '../core/palette';
import { hashSeed } from '../core/rng';
import type { LevelDef } from '../core/types';
import { baysFor, CAMPAIGN_LEVELS, lotSizeFor, multiLineFor, UNLOCK } from '../unlocks';
import type { GenParams } from './generator';
import { pickPattern } from './patterns';

export const LAST_LEVEL = CAMPAIGN_LEVELS;

export type LevelTag = 'tight' | 'boss';

/** Mechanics that get a one-line tip on their debut level (same keys as UNLOCK). */
export type Mechanic = keyof typeof UNLOCK;

/** Debut level of each mechanic (an alias of UNLOCK, kept for older callers). */
export const INTRO: Readonly<Record<Mechanic, number>> = UNLOCK;

/** Mechanics in debut order. */
export const MECHANICS: readonly Mechanic[] = (Object.keys(UNLOCK) as Mechanic[]).sort((a, b) => UNLOCK[a] - UNLOCK[b]);

/** Real-time limit for firefighters once their clock starts. */
export const FIRE_SECONDS = 20;
/** Move budget for firefighters used by solvers and checks (the intended line keeps one spare). */
export const FIRE_MOVES = 7;

const MECHANIC_TIPS: Record<Mechanic, string> = {
  fire: `Firefighters! Once one is in the first 20 of the line you have ${FIRE_SECONDS} seconds to get their group away.`,
  multiFree: 'Three lines! The front of any line can board, so keep an eye on all three.',
  ambulance: 'Paramedics! Once one is in the first 20 of the line, get their group away within the moves shown.',
  mystery: 'Grey buses hide their colour until nothing is in their way.',
  multiLights: 'Traffic lights: only the green line boards, and the light moves one line right every 10 people.',
  carPark: 'Car parks hide buses. Each time the exit is clear, the next one drives out.',
  keys: 'A padlocked bus stays shut until its key bus has left for a bay.',
  double: 'Double-deckers carry 12 passengers.',
};

/** True when the level contains at least one instance of the mechanic. */
export function hasMechanic(level: LevelDef, m: Mechanic): boolean {
  switch (m) {
    case 'fire':
      return level.vehicles.some((v) => v.kind === 'fire');
    case 'ambulance':
      return level.vehicles.some((v) => v.kind === 'ambulance');
    case 'mystery':
      return level.vehicles.some((v) => !!v.mystery);
    case 'carPark':
      return (level.carParks?.length ?? 0) > 0;
    case 'keys':
      return level.vehicles.some((v) => v.key !== undefined);
    case 'double':
      return level.vehicles.some((v) => v.kind === 'double');
    case 'multiFree':
      return level.lines?.mode === 'free';
    case 'multiLights':
      return level.lines?.mode === 'lights';
  }
}

/** The mechanic whose debut is campaign level n, if any. */
export function mechanicAt(n: number): Mechanic | undefined {
  return MECHANICS.find((m) => UNLOCK[m] === n);
}

/** One short tip for the level where a mechanic first appears. */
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
/** Smooth 0..1 ramp between levels a and b. */
const ramp = (n: number, a: number, b: number) => clamp((n - a) / (b - a), 0, 1);
/** Deterministic per-level coin with probability p (salted by name). */
const coin = (n: number, salt: string, p: number) => (hashSeed(`${salt}:${n}`) % 10000) / 10000 < p;
const pickInt = (n: number, salt: string, lo: number, hi: number) => lo + (hashSeed(`${salt}:${n}`) % (hi - lo + 1));

/** Side of the (square) lot on campaign level n. */
export function lotSize(n: number): number {
  return lotSizeFor(n);
}

/** Open bays at the start of campaign level n (4, or 5 / 3 on about 2% of levels each). */
export function baysForLevel(n: number): number {
  return baysFor(n);
}

/** The one extra bay the game may offer after repeated failures. */
export const LOCKED_BAYS = 1;

/** Vehicles a lot of side N holds at full (reference) density. */
export function lotCapacity(N: number): number {
  return Math.round(0.33 * N * N);
}

/**
 * Emergency vehicles on campaign level n: fire engines from UNLOCK.fire, ambulances from
 * UNLOCK.ambulance. Each debut level has exactly one of its own kind (and nothing else
 * new); afterwards each kind turns up on a growing share of levels, one to three vehicles
 * (one group of passengers each). Both kinds on one level only later on.
 */
export function emergencyFor(n: number): { ambulances: number; fires: number; medicMoves: number } {
  let fires = 0;
  let ambulances = 0;
  if (n === UNLOCK.fire) fires = 1;
  else if (n > UNLOCK.fire && n !== UNLOCK.ambulance && coin(n, 'fire', 0.28 + 0.12 * ramp(n, UNLOCK.fire, 300))) {
    fires = 1 + (coin(n, 'fire2', 0.15 + 0.35 * ramp(n, 60, 400)) ? 1 : 0) + (coin(n, 'fire3', 0.25 * ramp(n, 150, 500)) ? 1 : 0);
  }
  if (n === UNLOCK.ambulance) ambulances = 1;
  else if (n > UNLOCK.ambulance && n !== UNLOCK.fire && coin(n, 'amb', 0.28 + 0.12 * ramp(n, UNLOCK.ambulance, 300))) {
    ambulances = 1 + (coin(n, 'amb2', 0.15 + 0.35 * ramp(n, 60, 400)) ? 1 : 0) + (coin(n, 'amb3', 0.25 * ramp(n, 150, 500)) ? 1 : 0);
  }
  // Two kinds of clock on one level only from level 70; never on a later mechanic's debut.
  if (fires && ambulances && n < 70) {
    if (coin(n, 'pick', 0.5)) ambulances = 0;
    else fires = 0;
  }
  const debut = mechanicAt(n);
  if (debut && debut !== 'fire' && debut !== 'ambulance' && debut !== 'multiFree' && debut !== 'multiLights') {
    fires = Math.min(fires, 1);
    ambulances = 0;
  }
  const medicMoves = n < 120 || coin(n, 'medic', 0.5) ? 6 : 5;
  return { ambulances, fires, medicMoves };
}

/** Generator parameters for campaign level n (1..LAST_LEVEL). */
export function paramsForLevel(level: number): GenParams {
  const n = clamp(Math.round(level), 1, LAST_LEVEL);
  const tag = levelTag(n);
  const debut = mechanicAt(n);
  const N = lotSizeFor(n);
  const bays = baysFor(n);
  // Difficulty progress: fast early, fiendish by ~300, then a slow creep to the end.
  const t = 0.85 * ramp(n, 1, 300) + 0.15 * ramp(n, 300, LAST_LEVEL);

  // Density towards the reference board (about 75 vehicles on 15x15 by ~level 120).
  const fill = 0.55 + 0.45 * ramp(n, 1, 120);
  let vehicles = Math.round(lotCapacity(N) * fill);
  if (tag === 'boss') vehicles += 2;
  vehicles = clamp(vehicles, 6, 78);

  // Colours: what the palette has unlocked (sometimes one fewer for variety), at least ~4 buses each.
  // (The deal pool keeps growing past 12; a single level never uses more than 12.)
  const unlockedColors = Math.min(MAX_LEVEL_COLORS, colorsForLevel(n).length);
  let colors = unlockedColors - (n > 20 && coin(n, 'col-', 0.25) && tag !== 'boss' ? 1 : 0);
  colors = clamp(colors, 2, Math.max(2, Math.min(unlockedColors, Math.floor(vehicles / 4))));
  let rareColors = 0;
  if (colors >= 8) rareColors = colors >= 11 ? 3 : colors >= 10 ? 2 : 1;
  if (tag !== 'boss' && !coin(n, 'rare', 0.65)) rareColors = Math.max(0, rareColors - 1 - (coin(n, 'rare2', 0.5) ? 1 : 0));

  // Kinds: cars, midibuses and city buses throughout; double-deckers from their unlock.
  const kinds: GenParams['kinds'] = { mini: 1, midi: 1, city: 1 };
  if (n >= UNLOCK.double) {
    kinds.double = n === UNLOCK.double ? 1 : 0.25 + 0.35 * ramp(n, UNLOCK.double, 400);
    kinds.city = 1 - 0.3 * ramp(n, UNLOCK.double, 400);
  }

  // Difficulty knobs (calibrated against estimateLevelDifficulty's heuristic player, which
  // tracks targetDifficulty): bay pressure first (how many buses the intended solution keeps
  // waiting), then mixed bus sizes within a colour (seats must be counted), buried targets,
  // half-full buses carried across digs, shortcut avoidance and interleaved runs. Tight and
  // boss levels push every knob further; the hardest settings are reserved for them.
  let concurrency = n < 45 ? 1 : 2;
  if (tag === 'boss' && n >= 200) concurrency = 3;
  if (tag === 'tight' && n >= 400) concurrency = 3;
  let dig = 0.05 + 0.4 * t;
  let carry = 0.3 * ramp(n, 40, 550);
  let strict = 0.45 * ramp(n, 20, 500);
  let sizeMix = 0.05 + 0.4 * ramp(n, 25, 450);
  let interleave = 0.1 + 0.25 * t;
  let hold = 0.1 + 0.3 * t;
  const merge = 0.45 - 0.3 * ramp(n, 10, 300);
  if (tag === 'tight') {
    if (n >= 60) concurrency = Math.max(concurrency, 2);
    dig += 0.1;
    carry += 0.1;
    strict += 0.15;
    sizeMix += 0.15;
    interleave += 0.1;
  }
  if (tag === 'boss') {
    if (n >= 30) concurrency = Math.max(concurrency, 2);
    dig += 0.2;
    carry += 0.2;
    strict += 0.25;
    sizeMix += 0.25;
    interleave += 0.1;
    hold += 0.1;
    rareColors = Math.max(rareColors, colors >= 7 ? 1 : 0);
  }
  // Debut levels ease off a little so the new thing is the focus.
  if (debut) {
    carry *= 0.6;
    strict *= 0.6;
    dig *= 0.8;
  }

  // Mystery buses.
  let mystery = 0;
  if (n === UNLOCK.mystery) mystery = 1;
  else if (n > UNLOCK.mystery && (debut === undefined || debut === 'multiFree' || debut === 'multiLights') && coin(n, 'mys', 0.7)) {
    mystery = Math.max(1, Math.round(vehicles * (0.03 + 0.09 * ramp(n, UNLOCK.mystery, 400))));
  }

  // Car parks.
  let carParks = 0;
  let parkSize = 2;
  if (n === UNLOCK.carPark) carParks = 1;
  else if (n > UNLOCK.carPark && debut === undefined && coin(n, 'park', 0.3 + 0.1 * ramp(n, UNLOCK.carPark, 400))) {
    carParks = coin(n, 'park2', 0.35 * ramp(n, 120, 450)) ? 2 : 1;
    parkSize = pickInt(n, 'parksz', 2, 2 + Math.round(2 * ramp(n, UNLOCK.carPark, 300)));
  }

  // Key/lock pairs.
  let keys = 0;
  if (n === UNLOCK.keys) keys = 1;
  else if (n > UNLOCK.keys && debut === undefined && coin(n, 'keys', 0.3 + 0.1 * ramp(n, UNLOCK.keys, 400))) {
    keys = 1 + (coin(n, 'keys2', 0.45 * ramp(n, 110, 400)) ? 1 : 0) + (coin(n, 'keys3', 0.3 * ramp(n, 200, 500)) ? 1 : 0);
  }

  const em = emergencyFor(n);
  const multiLine = multiLineFor(n);

  return {
    lotW: N,
    lotH: N,
    vehicles,
    kinds,
    colors,
    rareColors,
    bays,
    lockedBays: LOCKED_BAYS,
    concurrency: clamp(concurrency, 1, bays - 1),
    interleave: clamp(interleave, 0, 1),
    hold: clamp(hold, 0, 1),
    sizeMix: clamp(sizeMix, 0, 1),
    merge,
    dig: clamp(dig, 0, 1),
    carry: clamp(carry, 0, 1),
    strict: clamp(strict, 0, 1),
    mystery,
    ambulances: em.ambulances,
    fires: em.fires,
    medicMoves: em.medicMoves,
    fireMoves: FIRE_MOVES,
    fireSeconds: FIRE_SECONDS,
    carParks,
    parkSize,
    keys,
    multiLine,
    // Most levels open with plenty of legal first moves; tight levels and bosses may gate more.
    minFree: Math.round(vehicles * (tag === 'boss' ? 0.1 : tag === 'tight' ? 0.14 : 0.2)),
    pattern: pickPattern(n),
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
  let base = 0.04 + 0.62 * Math.pow(ramp(n, 6, 360), 0.85) + 0.12 * ramp(n, 360, LAST_LEVEL);
  const tag = levelTag(n);
  if (tag === 'tight') base += 0.06;
  if (tag === 'boss') base += 0.12;
  const lo = Math.max(0, base - 0.08);
  const hi = Math.min(0.97, base + 0.08);
  return [Math.round(lo * 1000) / 1000, Math.round(hi * 1000) / 1000];
}

/**
 * Endless mode: k = number of endless levels already cleared (0-based). Starts at roughly
 * campaign level 40 and climbs ten campaign levels per depot to the end of the campaign;
 * every 5th endless level is a little harder (tagged 'boss' by makeEndlessLevel).
 * Endless always has 4 bays (+1 locked) and no debut-level softening.
 */
/**
 * Endless depot k. `maxLevel` is the furthest campaign level the player has reached: the
 * depot borrows the parameters of a campaign level no later than that, so Endless (and the
 * Daily depot) never show a mechanic, vehicle type or colour the player hasn't met yet.
 */
export function endlessParams(k: number, maxLevel = LAST_LEVEL): GenParams {
  const kk = Math.max(0, Math.floor(k));
  const cap = Math.max(6, Math.min(LAST_LEVEL - 1, Math.floor(maxLevel)));
  let n = Math.min(cap, 40 + 10 * kk);
  while (n > 6 && (n % 5 === 0 || mechanicAt(n))) n--;
  const p = paramsForLevel(n);
  p.bays = 4;
  p.concurrency = Math.min(p.concurrency, 2 + (kk >= 30 ? 1 : 0));
  // The board fills up over the run: 36 vehicles at first, two more per depot.
  p.vehicles = Math.min(p.vehicles, 36 + 2 * kk);
  p.minFree = Math.round(p.vehicles * 0.2);
  // Endless picks its pattern from the seed instead of the campaign rotation.
  delete p.pattern;
  if (kk % 5 === 4) {
    p.carry = Math.min(1, (p.carry ?? 0) + 0.15);
    p.strict = Math.min(1, (p.strict ?? 0) + 0.15);
    p.dig = Math.min(1, (p.dig ?? 0) + 0.1);
  }
  return p;
}

/** Fail-rate band makeEndlessLevel aims for (first candidate inside it wins). */
export function endlessTarget(k: number): [number, number] {
  const kk = Math.max(0, Math.floor(k));
  const base = 0.22 + 0.4 * Math.min(1, kk / 40) + (kk % 5 === 4 ? 0.12 : 0);
  return [Math.round((base - 0.12) * 1000) / 1000, Math.round(Math.min(0.97, base + 0.12) * 1000) / 1000];
}

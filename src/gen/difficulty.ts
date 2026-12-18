/**
 * Difficulty estimate: the failure rate of a plausible, human-like heuristic player.
 *
 * The simulated player only uses what a person sees: vehicle colours (mystery
 * vehicles stay grey until uncovered), seat counts, the first ~12 passengers of
 * the line and the bays. Each turn it scores every tappable vehicle:
 *   - matching the front passenger scores highest, more so if the visible run of
 *     that colour can fill it (people read the seat pips), less if it would sit
 *     half-empty;
 *   - otherwise, the sooner its colour shows up in the visible line the better;
 *   - clearing the way to a visible vehicle whose colour is wanted now / soon is
 *     rewarded, and so (a little) is clearing the jam in general;
 *   - with a single free bay left it avoids colours that are not needed soon;
 *   - while an emergency clock runs (the countdown is on screen) the emergency
 *     vehicles, and whatever is visibly in their way, come first.
 * It then picks by soft-max over those scores (close calls go either way), never
 * uses boosters, and cannot tap while every bay is taken (the model refuses).
 * Emergency budgets are enforced as moves (fire included), like the generator.
 */
import { Rng } from '../core/rng';
import { ST_LOT } from '../core/model';
import { applyVariant } from '../core/validate';
import type { LevelDef } from '../core/types';
import { FastGame, FG_PLAYING, FG_WON, solveFast } from './solver';

/** How many passengers a person realistically reads ahead. */
export const HUMAN_WINDOW = 12;

/** Soft-max temperature of the simulated player's choices (score units). */
export const HUMAN_TEMPERATURE = 9;

export interface HumanScratch {
  need: Int32Array;
  first: Int32Array;
  count: Int32Array;
  cand: number[];
  score: number[];
}

/** One heuristic decision (vehicle id) or -1 when nothing can be tapped. */
export function humanMove(g: FastGame, rng: Rng, sc?: HumanScratch, temperature = HUMAN_TEMPERATURE): number {
  if (g.status !== FG_PLAYING || g.nbay >= g.openBays) return -1;
  const s = g.s;
  const nc = s.ncolors;
  const need = sc?.need ?? new Int32Array(nc);
  const first = sc?.first ?? new Int32Array(nc);
  const count = sc?.count ?? new Int32Array(nc);
  need.fill(0);
  first.fill(-1);
  count.fill(0);
  for (let k = 0; k < g.nbay; k++) {
    const id = g.bay[k];
    need[s.colors[id]] += s.seats[id] - g.boarded[id];
  }
  const end = Math.min(s.qlen, g.qi + HUMAN_WINDOW);
  for (let k = g.qi; k < end; k++) {
    const c = s.queue[k];
    if (need[c] > 0) {
      need[c]--;
      continue;
    }
    if (first[c] < 0) first[c] = k - g.qi;
    count[c]++;
  }
  const freeBays = g.openBays - g.nbay;
  // Running emergency clocks: which colours are urgent.
  let urgent0 = -1;
  let urgent1 = -1;
  if (s.spColor[0] >= 0 && g.spTrig[0] && !g.spFreed[0]) urgent0 = s.spColor[0];
  if (s.spColor[1] >= 0 && g.spTrig[1] && !g.spFreed[1]) urgent1 = s.spColor[1];
  const urgentOn = urgent0 >= 0 || urgent1 >= 0;
  let cnt = 0;
  let maxScore = -Infinity;
  const cand = sc?.cand ?? [];
  const sco = sc?.score ?? [];
  cand.length = 0;
  sco.length = 0;
  for (let i = 0; i < s.n; i++) {
    if (!g.movable(i)) continue;
    const c = s.colors[i];
    const pos = first[c];
    let score: number;
    const seats = s.seats[i];
    if (pos === 0) {
      // People read the seat pips: a bus the visible run can fill is the natural pick.
      score = 100 + (count[c] >= seats ? 8 + seats : -2 * (seats - count[c]));
    } else if (pos > 0) score = 52 - pos * 3 + (count[c] >= seats ? 4 : -(seats - count[c]));
    else score = 0;
    // Clearing the way to a visible vehicle whose colour is wanted.
    const bl = s.blocks[i];
    let clear = 0;
    for (let k = 0; k < bl.length; k++) {
      const j = bl[k];
      if (g.state[j] !== ST_LOT) continue;
      const hidden = s.mystery[j] && g.blockCnt[j] > 0;
      if (hidden) {
        clear += 2;
        continue;
      }
      const pj = first[s.colors[j]];
      if (pj === 0) clear += g.blockCnt[j] === 1 ? 45 : 18;
      else if (pj > 0) clear += g.blockCnt[j] === 1 ? 16 : 6;
      else clear += 4;
    }
    score += Math.min(clear, 60);
    if (urgentOn) {
      // The countdown is showing: send the emergency vehicles, or clear their way.
      if (c === urgent0 || c === urgent1) score += 90;
      else {
        let help = 0;
        for (let k = 0; k < bl.length; k++) {
          const j = bl[k];
          const cj = s.colors[j];
          if (g.state[j] === ST_LOT && (cj === urgent0 || cj === urgent1)) help += g.blockCnt[j] === 1 ? 70 : 30;
        }
        score += Math.min(help, 80);
      }
    }
    // Careful when only one bay is left: strongly avoid colours that are not needed soon.
    if (freeBays === 1 && pos !== 0) score -= pos < 0 ? 40 : pos * 2;
    cand[cnt] = i;
    sco[cnt] = score;
    cnt++;
    if (score > maxScore) maxScore = score;
  }
  if (!cnt) return -1;
  // Soft-max choice: close calls go either way, clear preferences rarely flip.
  let total = 0;
  for (let k = 0; k < cnt; k++) {
    sco[k] = Math.exp((sco[k] - maxScore) / temperature);
    total += sco[k];
  }
  let r = rng.next() * total;
  for (let k = 0; k < cnt; k++) {
    r -= sco[k];
    if (r < 0) return cand[k];
  }
  return cand[cnt - 1];
}

/**
 * Fraction (0..1) of `playouts` heuristic games that are lost. Deterministic in
 * (level, playouts, seed). Plays the level as given (variant 0 for a level with
 * variants); see estimateLevelDifficulty for the average over its variants.
 */
export function estimateDifficulty(level: LevelDef, playouts = 40, seed = 1): number {
  const base = FastGame.fromLevel(level);
  if (base.status === FG_WON) return 0;
  const g = base.clone();
  const rng = new Rng(seed);
  const nc = base.s.ncolors;
  const sc: HumanScratch = {
    need: new Int32Array(nc),
    first: new Int32Array(nc),
    count: new Int32Array(nc),
    cand: [],
    score: [],
  };
  let fails = 0;
  for (let p = 0; p < playouts; p++) {
    g.copyFrom(base);
    while (g.status === FG_PLAYING) {
      const m = humanMove(g, rng, sc);
      if (m < 0 || !g.tap(m)) break;
    }
    if (g.status !== FG_WON) fails++;
  }
  return playouts > 0 ? fails / playouts : 0;
}

/**
 * Mean estimateDifficulty over a level's variants (each attempt picks one at random),
 * or of the level itself when it has none.
 */
export function estimateLevelDifficulty(level: LevelDef, playouts = 40, seed = 1): number {
  const k = level.variants?.length ?? 0;
  if (!k) return estimateDifficulty(level, playouts, seed);
  let sum = 0;
  for (let v = 0; v < k; v++) sum += estimateDifficulty(applyVariant(level, v), playouts, seed + v);
  return sum / k;
}

/**
 * How many genuinely different winning moves a level offers, on average, along a
 * winning line: at each step, the distinct legal taps (interchangeable free buses
 * of the same colour and size count once) that keep the level winnable, checked
 * by a budget-limited search (an inconclusive search counts as winnable).
 * 1.0 means the line is forced at every step (a unique solution up to swaps).
 * `forced` is the share of steps with exactly one winning move.
 */
export function solutionFreedom(
  level: LevelDef,
  solution: readonly number[],
  probe: { timeMs?: number; maxNodes?: number } = {},
): { mean: number; forced: number } {
  const g = FastGame.fromLevel(level);
  const legal: number[] = [];
  const seen = new Set<string>();
  let sum = 0;
  let forced = 0;
  let steps = 0;
  for (const id of solution) {
    if (g.status !== FG_PLAYING) break;
    g.tappable(legal);
    seen.clear();
    let wins = 0;
    for (const m of legal) {
      let blocks = false;
      for (const j of g.s.blocks[m]) if (g.state[j] === ST_LOT) blocks = true;
      const key = blocks ? `v${m}` : `${g.s.colors[m]}:${g.s.seats[m]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const c = g.clone();
      c.tap(m);
      if (c.status === FG_WON) wins++;
      else if (c.status === FG_PLAYING && solveFast(c, { timeMs: probe.timeMs ?? 30, maxNodes: probe.maxNodes ?? 20_000 }).status !== 'unsolvable') wins++;
    }
    sum += wins;
    if (wins === 1) forced++;
    steps++;
    if (!g.tap(id)) break;
  }
  return steps ? { mean: sum / steps, forced: forced / steps } : { mean: 0, forced: 0 };
}

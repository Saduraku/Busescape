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
 *   - with a single free bay left it avoids colours that are not needed soon.
 * It then picks by soft-max over those scores (close calls go either way), never
 * uses boosters, and cannot tap while every bay is taken (the model refuses).
 */
import { Rng } from '../core/rng';
import { ST_LOT } from '../core/model';
import type { LevelDef } from '../core/types';
import { FastGame, FG_PLAYING, FG_WON } from './solver';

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
 * (level, playouts, seed).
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

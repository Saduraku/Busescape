/**
 * Difficulty estimate: the failure rate of a plausible, human-like heuristic player.
 *
 * The simulated player only uses what a person sees: the visible window of each line
 * (the first 20 passengers on single-line levels, 10 per line on multi-line levels), the
 * bays, seat counts, and the colours of buses that are shown. Hidden colours stay unknown:
 * mystery buses until their way is clear (then they stay known), lock buses while their
 * key is still on the lot, and whatever is still inside a car park. Emergency vehicles are
 * recognisable by shape, and a running countdown is on screen.
 *
 * Each turn it scores every tappable bus:
 *   - matching a passenger at the front of a line that can board now scores highest, more
 *     so if the visible passengers can fill it (people read the seat pips), less if it
 *     would sit half-empty;
 *   - otherwise, the sooner its colour shows up in the visible window(s) the better (in
 *     'lights' mode, in the order the light will serve them);
 *   - clearing the way to a shown bus whose colour is wanted now / soon is rewarded, and so
 *     (a little) is uncovering hidden buses (mystery, locks, car parks);
 *   - with a single free bay left it avoids colours that are not needed soon;
 *   - while an emergency countdown runs, the emergency vehicles and whatever is visibly in
 *     their way come first, more urgently as the moves run out.
 * It then picks by soft-max over those scores (close calls go either way), never uses
 * boosters, and cannot tap while every bay is taken (the model refuses). Emergency budgets
 * are enforced as moves (fire included), like the generator.
 */
import { Rng } from '../core/rng';
import { ST_INSIDE, ST_LOT } from '../core/model';
import { applyVariant } from '../core/validate';
import type { LevelDef } from '../core/types';
import { FastGame, FG_PLAYING, FG_WON, MODE_LIGHTS, lightsOrder } from './solver';

export { solutionFreedom } from './solver';

/** Older name: the read-ahead is now the line's visible window (FastStatic.window). */
export const HUMAN_WINDOW = 20;

/** Soft-max temperature of the simulated player's choices (score units). */
export const HUMAN_TEMPERATURE = 9;

export interface HumanScratch {
  need: Int32Array;
  first: Int32Array;
  count: Int32Array;
  cand: number[];
  score: number[];
  ptr: Int32Array;
  vqLine: Int32Array;
  vqIdx: Int32Array;
  /** Colours already known per vehicle (mystery buses stay known once shown). */
  seen: Uint8Array;
}

export function makeHumanScratch(g: FastGame): HumanScratch {
  const s = g.s;
  return {
    need: new Int32Array(s.ncolors),
    first: new Int32Array(s.ncolors),
    count: new Int32Array(s.ncolors),
    cand: [],
    score: [],
    ptr: new Int32Array(s.nlines),
    vqLine: new Int32Array(s.totalPax + 1),
    vqIdx: new Int32Array(s.totalPax + 1),
    seen: new Uint8Array(s.n),
  };
}

/** Colour of vehicle j is on show right now (GameModel's reveal rule). */
function shownNow(g: FastGame, j: number): boolean {
  if (g.state[j] === ST_INSIDE) return false;
  if (g.locked(j)) return false;
  return !g.s.mystery[j] || (g.blockCnt[j] === 0 && !g.s.blockedForever[j]);
}

/** Mark every lot vehicle whose colour is on show as seen (call after each move). */
export function updateSeen(g: FastGame, seen: Uint8Array): void {
  for (let j = 0; j < g.s.n; j++) if (!seen[j] && g.state[j] === ST_LOT && shownNow(g, j)) seen[j] = 1;
}

/** One heuristic decision (vehicle id) or -1 when nothing can be tapped. */
export function humanMove(g: FastGame, rng: Rng, sc?: HumanScratch, temperature = HUMAN_TEMPERATURE): number {
  if (g.status !== FG_PLAYING || g.nbay >= g.openBays) return -1;
  const s = g.s;
  if (!sc) {
    sc = makeHumanScratch(g);
    updateSeen(g, sc.seen);
  }
  const { need, first, count, seen } = sc;
  need.fill(0);
  first.fill(-1);
  count.fill(0);
  for (let k = 0; k < g.nbay; k++) {
    const id = g.bay[k];
    need[s.colors[id]] += s.seats[id] - g.boarded[id];
  }
  const take = (c: number, pos: number) => {
    if (need[c] > 0) need[c]--;
    else {
      if (first[c] < 0) first[c] = pos;
      count[c]++;
    }
  };
  const win = s.window;
  if (s.mode === MODE_LIGHTS) {
    const n = lightsOrder(g, sc, s.totalPax, -1, -1, win);
    for (let k = 0; k < n; k++) take(s.lines[sc.vqLine[k]][sc.vqIdx[k]], k);
  } else {
    // Single line, or any front may board ('free'): position = place within its line.
    for (let d = 0; d < win; d++) {
      for (let l = 0; l < s.nlines; l++) {
        const idx = g.lqi[l] + d;
        if (idx < s.lineLen[l]) take(s.lines[l][idx], d);
      }
    }
  }
  const freeBays = g.openBays - g.nbay;
  // Running emergency countdowns (on screen) and how pressing they are.
  let urgentMask = 0;
  let pressure = 0;
  for (let r = 0; r < s.nruns; r++) {
    if (!g.runTrig[r] || g.runFreed[r]) continue;
    urgentMask |= 1 << (s.runColor[r] & 31);
    const left = g.runMovesLeft(r);
    pressure = Math.max(pressure, left < 0 ? 1 : left <= 2 ? 2 : 1);
  }
  const isUrgent = (c: number) => urgentMask !== 0 && (urgentMask & (1 << (c & 31))) !== 0;
  let cnt = 0;
  let maxScore = -Infinity;
  const cand = sc.cand;
  const sco = sc.score;
  cand.length = 0;
  sco.length = 0;
  for (let i = 0; i < s.n; i++) {
    if (!g.movable(i)) continue;
    // A tappable bus always shows its colour (its way is clear and it is unlocked).
    const c = s.colors[i];
    const pos = first[c];
    const seats = s.seats[i];
    let score: number;
    if (pos === 0) score = 100 + (count[c] >= seats ? 8 + seats : -2 * (seats - count[c]));
    else if (pos > 0) score = 52 - pos * 3 + (count[c] >= seats ? 4 : -(seats - count[c]));
    else score = 0;
    // Clearing the way to a bus whose colour is wanted, or uncovering hidden ones.
    const bl = s.blocks[i];
    let clear = 0;
    let help = 0;
    for (let k = 0; k < bl.length; k++) {
      const j = bl[k];
      if (g.state[j] !== ST_LOT) continue;
      const last = g.blockCnt[j] === 1;
      // Emergency vehicles are recognisable by shape even when their colour is hidden.
      if (isUrgent(s.colors[j])) help += last ? 70 : 30;
      if (!seen[j] && !shownNow(g, j)) {
        clear += 2;
        continue;
      }
      const pj = first[s.colors[j]];
      if (pj === 0) clear += last ? 45 : 18;
      else if (pj > 0) clear += last ? 16 : 6;
      else clear += 4;
    }
    // A key uncovers its lock bus; a car park bus lets the next one out (colours unknown).
    const lk = s.keyLock[i];
    if (lk >= 0 && g.state[lk] === ST_LOT) clear += g.blockCnt[lk] === 0 ? 6 : 3;
    const p = s.parkOf[i];
    if (p >= 0 && s.slotOf[i] < s.parks[p].length - 1) clear += 2;
    score += Math.min(clear, 60);
    if (urgentMask) {
      // The countdown is showing: send the emergency vehicles, or clear their way.
      if (isUrgent(c)) score += 60 + 30 * pressure;
      else score += Math.min(help, 80) * (pressure > 1 ? 1.2 : 1);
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
  const sc = makeHumanScratch(base);
  const seen0 = new Uint8Array(base.s.n);
  updateSeen(base, seen0);
  let fails = 0;
  for (let p = 0; p < playouts; p++) {
    g.copyFrom(base);
    sc.seen.set(seen0);
    while (g.status === FG_PLAYING) {
      const m = humanMove(g, rng, sc);
      if (m < 0 || !g.tap(m)) break;
      updateSeen(g, sc.seen);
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

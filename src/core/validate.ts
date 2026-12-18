import { forwardSweep, inflate, obbInsideRect, obbOverlap, type OBB } from './geometry';
import { GameModel, levelStatic } from './model';
import { FIRE_COLOR, MEDIC_COLOR, NORMAL_COLORS, PALETTE, isSpecialColor } from './palette';
import type { LevelDef } from './types';

/** Minimum clear gap between parked vehicles (lot units). */
export const MIN_GAP = 0.08;

/** Structural checks. Returns a list of human-readable problems (empty = valid). */
export function validateLevel(level: LevelDef): string[] {
  const errs: string[] = [];
  const st = levelStatic(level);
  if (level.colors < 1 || level.colors > PALETTE.length) errs.push(`colors ${level.colors} out of range`);
  if (level.bays < 1) errs.push('needs at least one bay');
  const seatsByColor = new Map<number, number>();
  for (let i = 0; i < st.n; i++) {
    const v = level.vehicles[i];
    if (isSpecialColor(v.color)) {
      const want = v.color === FIRE_COLOR ? 'fire' : 'ambulance';
      if (v.kind !== want) errs.push(`vehicle ${i}: emergency colour ${v.color} needs a ${want}`);
    } else {
      if (v.color < 0 || v.color >= Math.min(level.colors, NORMAL_COLORS)) errs.push(`vehicle ${i} colour ${v.color} >= colors`);
      if (v.kind === 'fire' || v.kind === 'ambulance') errs.push(`vehicle ${i}: ${v.kind} must carry its emergency colour`);
    }
    seatsByColor.set(v.color, (seatsByColor.get(v.color) ?? 0) + st.seats[i]);
    if (!obbInsideRect(st.obbs[i], 0, 0, level.lotW, level.lotH)) errs.push(`vehicle ${i} outside lot`);
    if (st.blockedForever[i]) errs.push(`vehicle ${i} path hits an obstacle`);
    for (let j = i + 1; j < st.n; j++) {
      if (obbOverlap(inflate(st.obbs[i], MIN_GAP / 2 - 1e-4), inflate(st.obbs[j], MIN_GAP / 2 - 1e-4))) {
        errs.push(`vehicles ${i} and ${j} overlap`);
      }
    }
    for (const o of st.obstacleOBBs) if (obbOverlap(st.obbs[i], o)) errs.push(`vehicle ${i} overlaps an obstacle`);
  }
  const paxByColor = new Map<number, number>();
  for (const c of level.queue) paxByColor.set(c, (paxByColor.get(c) ?? 0) + 1);
  const allColors = new Set([...seatsByColor.keys(), ...paxByColor.keys()]);
  for (const c of allColors) {
    const s = seatsByColor.get(c) ?? 0;
    const p = paxByColor.get(c) ?? 0;
    if (s !== p) errs.push(`colour ${c}: ${s} seats vs ${p} passengers`);
  }
  if (hasCycle(st.blockers)) errs.push('blocking graph has a cycle (some vehicles can never leave)');
  // Emergency passengers: declared in specials, and at most 3 separate runs in the line.
  for (const [c, key] of [[FIRE_COLOR, 'fire'], [MEDIC_COLOR, 'medic']] as const) {
    const present = level.queue.includes(c);
    const declared = !!level.specials?.[key];
    if (present && !declared) errs.push(`${key} passengers present but specials.${key} missing`);
    if (present && specialRuns(level.queue, c) > 3) errs.push(`${key} passengers split into more than 3 runs`);
  }
  // Every alternative line must be a valid, winnable pairing for the same lot.
  level.variants?.forEach((va, k) => {
    if (va.colors.length !== st.n) {
      errs.push(`variant ${k}: ${va.colors.length} colours for ${st.n} vehicles`);
      return;
    }
    const lv = applyVariant(level, k);
    const sub = validateLevel({ ...lv, variants: undefined }).map((e) => `variant ${k}: ${e}`);
    errs.push(...sub);
    if (!sub.length && !checkSolution(lv, va.solution).won) errs.push(`variant ${k}: its solution does not win`);
  });
  return errs;
}

/** Number of separate runs of colour `c` in the line. */
export function specialRuns(queue: readonly number[], c: number): number {
  let runs = 0;
  for (let i = 0; i < queue.length; i++) if (queue[i] === c && (i === 0 || queue[i - 1] !== c)) runs++;
  return runs;
}

/** The level with variant k's colours, line and solution in place. */
export function applyVariant(level: LevelDef, k: number): LevelDef {
  const va = level.variants?.[k];
  if (!va) return level;
  return {
    ...level,
    vehicles: level.vehicles.map((v, i) => ({ ...v, color: va.colors[i] })),
    queue: va.queue.slice(),
    variants: undefined,
    meta: { ...level.meta, solution: va.solution.slice() },
  };
}

/** True if the "i is blocked by j" graph has a cycle. */
export function hasCycle(blockers: readonly (readonly number[])[]): boolean {
  const n = blockers.length;
  const mark = new Uint8Array(n); // 0 new, 1 on stack, 2 done
  const stack: [number, number][] = [];
  for (let s = 0; s < n; s++) {
    if (mark[s]) continue;
    stack.push([s, 0]);
    mark[s] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [v, k] = top;
      if (k < blockers[v].length) {
        top[1]++;
        const w = blockers[v][k];
        if (mark[w] === 1) return true;
        if (mark[w] === 0) {
          mark[w] = 1;
          stack.push([w, 0]);
        }
      } else {
        mark[v] = 2;
        stack.pop();
      }
    }
  }
  return false;
}

/** Replays a tap sequence under the real rules and reports whether it wins. */
export function checkSolution(level: LevelDef, taps: readonly number[]): { won: boolean; failedAt: number } {
  // Fire deadlines are checked as move budgets (the real-time clock is the player's problem).
  const m = new GameModel(level, { events: false, fireByMoves: true });
  for (let i = 0; i < taps.length; i++) {
    const r = m.tap(taps[i]);
    if (!r.ok) return { won: false, failedAt: i };
  }
  return { won: m.status === 'won', failedAt: m.status === 'won' ? -1 : taps.length };
}

/** Projection radius of an OBB onto the unit axis (nx, ny). */
function projRadius(o: OBB, nx: number, ny: number): number {
  return o.hl * Math.abs(o.ux * nx + o.uy * ny) + o.hw * Math.abs(-o.uy * nx + o.ux * ny);
}

/**
 * Separating-axis penetration depth of two boxes: min over the four box axes of
 * (rA + rB - |d.n|). Positive = they overlap by that much; negative = they are
 * at least that far apart along some axis.
 */
export function satDepth(a: OBB, b: OBB): number {
  const dx = a.cx - b.cx;
  const dy = a.cy - b.cy;
  const axis = (nx: number, ny: number) =>
    projRadius(a, nx, ny) + projRadius(b, nx, ny) - Math.abs(dx * nx + dy * ny);
  return Math.min(axis(a.ux, a.uy), axis(-a.uy, a.ux), axis(b.ux, b.uy), axis(-b.uy, b.ux));
}

/**
 * Default band for hasAmbiguousBlocking (lot units): an exit path that clips a
 * bus by less than AMBIGUOUS_HI looks clear, and one that misses by less than
 * -AMBIGUOUS_LO looks blocked.
 */
export const AMBIGUOUS_LO = -0.08;
export const AMBIGUOUS_HI = 0.15;

/** Forward sweep vs body depth for every ordered pair whose depth lies inside (lo, hi). */
export function ambiguousBlockingPairs(
  level: LevelDef,
  lo = AMBIGUOUS_LO,
  hi = AMBIGUOUS_HI,
): { i: number; j: number; depth: number }[] {
  const st = levelStatic(level);
  const reach = level.lotW + level.lotH + 8; // as levelStatic
  const out: { i: number; j: number; depth: number }[] = [];
  for (let i = 0; i < st.n; i++) {
    const path = forwardSweep(st.obbs[i], reach);
    for (let j = 0; j < st.n; j++) {
      if (j === i) continue;
      const depth = satDepth(path, st.obbs[j]);
      if (depth > lo && depth < hi) out.push({ i, j, depth });
    }
  }
  return out;
}

/**
 * True when some bus's exit path is a hair-thin call: it grazes another bus by
 * less than `hi` (counts as blocked but looks clear) or misses it by less than
 * `-lo` (looks blocked but is not). Generated levels reject these.
 */
export function hasAmbiguousBlocking(level: LevelDef, lo = AMBIGUOUS_LO, hi = AMBIGUOUS_HI): boolean {
  return ambiguousBlockingPairs(level, lo, hi).length > 0;
}

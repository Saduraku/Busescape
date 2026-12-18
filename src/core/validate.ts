import { inflate, obbInsideRect, obbOverlap } from './geometry';
import { GameModel, levelStatic } from './model';
import { PALETTE } from './palette';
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
    if (v.color < 0 || v.color >= level.colors) errs.push(`vehicle ${i} colour ${v.color} >= colors`);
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
  return errs;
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
  const m = new GameModel(level, { events: false });
  for (let i = 0; i < taps.length; i++) {
    const r = m.tap(taps[i]);
    if (!r.ok) return { won: false, failedAt: i };
  }
  return { won: m.status === 'won', failedAt: m.status === 'won' ? -1 : taps.length };
}

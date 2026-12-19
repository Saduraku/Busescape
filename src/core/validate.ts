import { forwardSweep, inflate, obbInsideRect, obbOverlap, type OBB } from './geometry';
import { GameModel, levelLines, levelStatic } from './model';
import { KIND_SPECS } from './vehicles';
import { FIRE_COLOR, MEDIC_COLOR, NORMAL_COLORS, PALETTE, isDealableColor, isSpecialColor } from './palette';
import type { LevelDef } from './types';

/** Minimum clear gap between parked vehicles (lot units). */
export const MIN_GAP = 0.08;

/** Ordinary passengers required between any two emergency groups in a line. */
export const EMERGENCY_GAP = 20;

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
      // Level data uses logical colours 0..colors-1 (at most 12); a dealt level (play.ts) uses
      // any dealable palette colour.
      const ok = level.colors > NORMAL_COLORS ? isDealableColor(v.color) : v.color >= 0 && v.color < Math.min(level.colors, NORMAL_COLORS);
      if (!ok) errs.push(`vehicle ${i} colour ${v.color} >= colors`);
      if (v.kind === 'fire' || v.kind === 'ambulance') errs.push(`vehicle ${i}: ${v.kind} must carry its emergency colour`);
    }
    seatsByColor.set(v.color, (seatsByColor.get(v.color) ?? 0) + st.seats[i]);
    if (!obbInsideRect(st.obbs[i], 0, 0, level.lotW, level.lotH)) errs.push(`vehicle ${i} outside lot`);
    if (st.blockedForever[i]) errs.push(`vehicle ${i} path hits an obstacle`);
    for (let j = i + 1; j < st.n; j++) {
      // Vehicles of one car park share its exit spot (only one is ever out).
      if (st.parkOf[i] >= 0 && st.parkOf[i] === st.parkOf[j]) continue;
      if (obbOverlap(inflate(st.obbs[i], MIN_GAP / 2 - 1e-4), inflate(st.obbs[j], MIN_GAP / 2 - 1e-4))) {
        errs.push(`vehicles ${i} and ${j} overlap`);
      }
    }
    for (const o of st.obstacleOBBs) if (obbOverlap(st.obbs[i], o)) errs.push(`vehicle ${i} overlaps an obstacle`);
    if (st.lockPair[i] >= 0 && st.parkOf[i] >= 0) errs.push(`vehicle ${i}: a lock bus cannot start in a car park`);
    if (st.lockPair[i] >= 0 && st.keyPair[i] >= 0) errs.push(`vehicle ${i}: cannot be both key and lock`);
  }
  // Key/lock pairs: exactly one key and one lock each.
  const pairs = new Set<number>();
  for (let i = 0; i < st.n; i++) {
    if (st.keyPair[i] >= 0) pairs.add(st.keyPair[i]);
    if (st.lockPair[i] >= 0) pairs.add(st.lockPair[i]);
  }
  for (const p of pairs) {
    const keys = level.vehicles.filter((v) => v.key === p).length;
    const locks = level.vehicles.filter((v) => v.lock === p).length;
    if (keys !== 1 || locks !== 1) errs.push(`pair ${p}: ${keys} keys and ${locks} locks`);
  }
  // Car parks: inside the lot, slots listed match vehicle.park.
  (level.carParks ?? []).forEach((cp, k) => {
    if (cp.x - cp.w / 2 < -1e-6 || cp.y - cp.h / 2 < -1e-6 || cp.x + cp.w / 2 > level.lotW + 1e-6 || cp.y + cp.h / 2 > level.lotH + 1e-6) {
      errs.push(`car park ${k} outside lot`);
    }
    for (const id of cp.slots) if (level.vehicles[id]?.park !== k) errs.push(`car park ${k}: slot ${id} has park=${level.vehicles[id]?.park}`);
    if (new Set(cp.slots).size !== cp.slots.length) errs.push(`car park ${k}: duplicate slots`);
    if (!cp.slots.length) errs.push(`car park ${k} is empty`);
  });
  // ...and the other way round: a vehicle's park must exist and list it.
  level.vehicles.forEach((v, i) => {
    if (v.park === undefined || v.park < 0) return;
    const cp = level.carParks?.[v.park];
    if (!cp || !cp.slots.includes(i)) errs.push(`vehicle ${i}: park ${v.park} does not list it`);
  });
  // Mystery and padlocked vehicles are ordinary 4/6/8-seaters.
  level.vehicles.forEach((v, i) => {
    const plain = v.kind === 'mini' || v.kind === 'midi' || v.kind === 'city';
    if ((v.mystery || (v.lock !== undefined && v.lock >= 0)) && !plain) errs.push(`vehicle ${i}: ${v.kind} cannot be a mystery or padlocked vehicle`);
  });
  const paxByColor = new Map<number, number>();
  for (const line of levelLines(level)) for (const c of line) paxByColor.set(c, (paxByColor.get(c) ?? 0) + 1);
  const allColors = new Set([...seatsByColor.keys(), ...paxByColor.keys()]);
  for (const c of allColors) {
    const s = seatsByColor.get(c) ?? 0;
    const p = paxByColor.get(c) ?? 0;
    if (s !== p) errs.push(`colour ${c}: ${s} seats vs ${p} passengers`);
  }
  // Dependencies: blockers, plus a lock waits for its key and a car park releases in order.
  const deps = st.blockers.map((b) => b.slice());
  for (let i = 0; i < st.n; i++) if (st.lockPair[i] >= 0 && st.keyOf[st.lockPair[i]] !== undefined) deps[i].push(st.keyOf[st.lockPair[i]]);
  for (const slots of st.parks) for (let k = 1; k < slots.length; k++) deps[slots[k]].push(slots[k - 1]);
  if (hasCycle(deps)) errs.push('dependency graph has a cycle (some vehicles can never leave)');
  // Emergency passengers: declared in specials; each group is whole vehicle-loads, and any two
  // groups (of either kind) in a line have at least 20 ordinary passengers between them.
  const lines = levelLines(level);
  for (const [c, key] of [[FIRE_COLOR, 'fire'], [MEDIC_COLOR, 'medic']] as const) {
    const present = lines.some((l) => l.includes(c));
    const declared = !!level.specials?.[key];
    if (present && !declared) errs.push(`${key} passengers present but specials.${key} missing`);
  }
  lines.forEach((line, li) => {
    let lastEnd = -1;
    let i = 0;
    while (i < line.length) {
      if (!isSpecialColor(line[i])) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < line.length && line[j + 1] === line[i]) j++;
      const cap = line[i] === FIRE_COLOR ? KIND_SPECS.fire.seats : KIND_SPECS.ambulance.seats;
      if ((j - i + 1) % cap !== 0) errs.push(`line ${li}: emergency group at ${i} has ${j - i + 1} people (not whole vehicle-loads)`);
      if (lastEnd >= 0 && i - lastEnd - 1 < EMERGENCY_GAP) errs.push(`line ${li}: emergency groups at ${lastEnd} and ${i} are only ${i - lastEnd - 1} apart`);
      lastEnd = j;
      i = j + 1;
    }
  });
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
    lines: level.lines && va.lines ? { ...level.lines, queues: va.lines.map((l) => l.slice()) } : level.lines,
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

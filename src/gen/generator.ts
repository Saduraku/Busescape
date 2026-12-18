/**
 * Procedural level generator.
 *
 * 1. Planters (optional) are dropped on lane cells first.
 * 2. Vehicles are packed into the lot, emergency vehicles first, then biggest first:
 *    axis-aligned ones snap to lane centres and slide along their lane to a free
 *    0.25-grid slot (usually snug against a neighbour or the kerb); diagonal ones
 *    slide along a random grid row. A placement is rejected if it overlaps anything,
 *    if its exit path would hit a planter, if any exit path would only graze or only
 *    just miss a bus (hasAmbiguousBlocking), or if it would close a cycle in the
 *    blocker graph.
 * 3. For each variant (default 2), a random dig order of the blocker DAG becomes the
 *    intended tap order. Each emergency group (all ambulances, or all fire engines) is
 *    dug out as one unit: what blocks them first, then the group itself in one burst.
 * 4. The passenger line is produced by simulating that order with at most
 *    `concurrency` vehicles waiting in bays; colours are given to ordinary vehicles as
 *    they are dispatched so that waiting vehicles tend to differ in colour.
 *    Passengers always go to the earliest-dispatched open vehicle of their colour,
 *    which is the model's boarding rule, so the intended order stays a solution.
 *    Right after an emergency burst, a short stretch of ordinary passengers is followed
 *    by the emergency passengers in at most 3 runs, two runs separated by a run of a
 *    single ordinary colour. The line is kept only if the intended order frees every
 *    emergency group within its move budget once its clock starts (lineUsage).
 *    Variants share the lot but get their own order, colours and line, and must
 *    differ genuinely from variant 0 (differentLines).
 * 5. Clamps / mystery flags are added where they cannot break any variant's solution
 *    (never on emergency vehicles), and the result is verified with validateLevel
 *    (which checks every variant) + hasAmbiguousBlocking + checkSolution.
 */
import { aabbOBB, forwardSweep, inflate, makeOBB, obbOverlap, sweepInterval, type OBB } from '../core/geometry';
import { GameModel, TRIGGER_WINDOW } from '../core/model';
import { FIRE_COLOR, MEDIC_COLOR, NORMAL_COLORS } from '../core/palette';
import { Rng } from '../core/rng';
import {
  AMBIGUOUS_HI,
  AMBIGUOUS_LO,
  checkSolution,
  hasAmbiguousBlocking,
  MIN_GAP,
  satDepth,
  validateLevel,
} from '../core/validate';
import { KIND_SPECS } from '../core/vehicles';
import type { ColorId, Dir, LevelDef, LevelVariant, ObstacleDef, SpecialRules, VehicleDef, VehicleKind } from '../core/types';

export interface GenParams {
  lotW: number;
  lotH: number;
  /** Requested vehicle count, emergency vehicles included (fewer are placed if the lot cannot fit them). */
  vehicles: number;
  /** Relative weights of the ordinary kinds (mini, midi, city, double; others are ignored). */
  kinds: Partial<Record<VehicleKind, number>>;
  /** Ordinary (logical) colours 0..colors-1. */
  colors: number;
  bays: number;
  lockedBays: number;
  /** Fraction (0..1) of vehicles parked on a diagonal heading. */
  diagonal: number;
  /** Max vehicles waiting in bays at once in the intended solution (<= bays). */
  concurrency: number;
  /** 0 = the line serves the oldest waiting vehicle first, 1 = colours mix freely. */
  interleave: number;
  /** Number of mystery vehicles (only ordinary vehicles that start blocked). */
  mystery: number;
  /** Number of clamped vehicles (never emergency vehicles). */
  clamps: number;
  /** Number of planters. */
  obstacles: number;
  /**
   * Optional, 0..1: how strongly axis-aligned vehicles face into the lot (longer
   * exit paths, deeper blocking chains). Default 0.5 (no preference).
   */
  depth?: number;
  /**
   * Optional, 0..1: in the intended solution, how often the line serves the most
   * recently dispatched vehicle first, so the vehicles dug out of its way wait in
   * the bays. Default 0 (oldest first).
   */
  hold?: number;
  /** Optional, 0..1: preference for buried targets when planning digs. Default 0.3. */
  dig?: number;
  /** Ambulances (6 paramedics each), 0..2. Default 0. */
  ambulances?: number;
  /** Fire engines (8 firefighters each), 0..2. Default 0. */
  fires?: number;
  /** Paramedics' move budget once their clock starts. Default 6. */
  medicMoves?: number;
  /** Firefighters' design-time move budget (the intended line keeps one move spare). Default 7. */
  fireMoves?: number;
  /** Firefighters' real-time limit in seconds (live play). Default 20. */
  fireSeconds?: number;
  /** Alternative lines for the lot (LevelDef.variants), 1..3. Default 2. */
  variants?: number;
}

export interface GenResult {
  level: LevelDef;
  /** Variant 0's winning tap order (also level.meta.solution). */
  solution: number[];
}

/** Clearance used while packing (a little above validate's MIN_GAP). */
const GAP = Math.max(MIN_GAP + 0.02, 0.1);
/** Ordinary kinds, shortest first. */
export const ORDINARY_KINDS: readonly VehicleKind[] = ['mini', 'midi', 'city', 'double'];
const AXIS_DIRS: Dir[] = [0, 2, 4, 6];
const DIAG_DIRS: Dir[] = [1, 3, 5, 7];
/** Placement attempts per vehicle kind, and failed vehicles tolerated before packing stops. */
const ATTEMPTS = 22;
const MAX_MISSES = 6;
/** Attempts at a line per variant before the lot is given up. */
const LINE_TRIES = 8;
/** Minimum share of line positions where a variant differs from variant 0 (after relabelling). */
export const MIN_VARIANT_DIFF = 0.3;

interface Body {
  kind: VehicleKind;
  x: number;
  y: number;
  dir: Dir;
  obb: OBB;
  pad: OBB;
  path: OBB;
}

const snap4 = (v: number) => Math.round(v * 4) / 4;
const ceil4 = (v: number) => Math.ceil(v * 4 - 1e-9) / 4;
const floor4 = (v: number) => Math.floor(v * 4 + 1e-9) / 4;

function deriveSeed(seed: number, attempt: number): number {
  let h = (seed ^ Math.imul(attempt + 1, 0x9e3779b9)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Deterministic in (params, seed). Throws only if 60 derived seeds all fail. */
export function generateLevel(params: GenParams, seed: number, id: string): GenResult {
  for (let attempt = 0; attempt < 60; attempt++) {
    const s = attempt === 0 ? seed >>> 0 : deriveSeed(seed, attempt);
    const r = tryGenerate(params, s, id);
    if (!r) continue;
    r.level.meta = { ...r.level.meta, seed: seed >>> 0, solution: r.solution.slice() };
    if (validateLevel(r.level).length) continue;
    if (hasAmbiguousBlocking(r.level)) continue;
    if (!checkSolution(r.level, r.solution).won) continue;
    return r;
  }
  throw new Error(`generateLevel: no valid level for seed ${seed}`);
}

class Packer {
  bodies: Body[] = [];
  obstacles: OBB[] = [];
  obstaclePads: OBB[] = [];
  obstacleDefs: ObstacleDef[] = [];
  /** blockedBy[i] = bodies in i's exit path. */
  blockedBy: number[][] = [];
  blocks: number[][] = [];
  private seen: Int32Array = new Int32Array(64);
  private isTarget: Int32Array = new Int32Array(64);
  private stamp = 0;
  readonly reach: number;

  constructor(
    readonly W: number,
    readonly H: number,
  ) {
    this.reach = W + H + 8;
  }

  makeBody(kind: VehicleKind, x: number, y: number, dir: Dir): Body {
    const k = KIND_SPECS[kind];
    const obb = makeOBB(x, y, dir, k.length, k.width);
    return { kind, x, y, dir, obb, pad: inflate(obb, GAP / 2), path: forwardSweep(obb, this.reach) };
  }

  addObstacle(x: number, y: number, w: number, h: number): boolean {
    const o = aabbOBB(x, y, w, h);
    const pad = inflate(o, 0.3);
    for (const p of this.obstaclePads) if (obbOverlap(p, pad)) return false;
    this.obstacles.push(o);
    this.obstaclePads.push(inflate(o, GAP / 2));
    this.obstacleDefs.push({ kind: 'planter', x, y, w, h });
    return true;
  }

  /**
   * Valid grid coordinates for the body's centre along one axis, keeping the
   * other coordinate fixed. Only overlap/kerb constraints are applied here.
   */
  freeSlots(kind: VehicleKind, dir: Dir, axis: 'x' | 'y', fixed: number): number[] {
    const probe = axis === 'x' ? this.makeBody(kind, 0, fixed, dir) : this.makeBody(kind, fixed, 0, dir);
    const o = probe.obb;
    const ex = o.hl * Math.abs(o.ux) + o.hw * Math.abs(o.uy);
    const ey = o.hl * Math.abs(o.uy) + o.hw * Math.abs(o.ux);
    const half = axis === 'x' ? ex : ey;
    const other = axis === 'x' ? ey : ex;
    const span = axis === 'x' ? this.W : this.H;
    const otherSpan = axis === 'x' ? this.H : this.W;
    if (fixed - other < -1e-9 || fixed + other > otherSpan + 1e-9) return [];
    const lo = ceil4(half);
    const hi = floor4(span - half);
    if (hi < lo) return [];
    const start = -50;
    const pad = { ...probe.pad, cx: axis === 'x' ? start : probe.pad.cx, cy: axis === 'y' ? start : probe.pad.cy };
    const vx = axis === 'x' ? 1 : 0;
    const vy = axis === 'y' ? 1 : 0;
    const iv: number[] = [];
    const add = (b: OBB) => {
      const r = sweepInterval(pad, vx, vy, b);
      if (r) iv.push(start + r[0], start + r[1]);
    };
    for (const b of this.bodies) add(b.pad);
    for (const b of this.obstaclePads) add(b);
    const out: number[] = [];
    for (let c = lo; c <= hi + 1e-9; c += 0.25) {
      let ok = true;
      for (let k = 0; k < iv.length; k += 2) {
        if (c > iv[k] && c < iv[k + 1]) {
          ok = false;
          break;
        }
      }
      if (ok) out.push(snap4(c));
    }
    return out;
  }

  /**
   * Exit path, obstacle, hair-thin blocking (see hasAmbiguousBlocking) and cycle
   * checks; on success the body is added.
   */
  tryAdd(b: Body): boolean {
    for (const o of this.obstacles) if (obbOverlap(b.path, o)) return false;
    const n = this.bodies.length;
    const by: number[] = [];
    const onto: number[] = [];
    for (let j = 0; j < n; j++) {
      const o = this.bodies[j];
      // Outside the ambiguous band, depth > 0 is exactly obbOverlap.
      const dBy = satDepth(b.path, o.obb);
      const dOnto = satDepth(o.path, b.obb);
      if ((dBy > AMBIGUOUS_LO && dBy < AMBIGUOUS_HI) || (dOnto > AMBIGUOUS_LO && dOnto < AMBIGUOUS_HI)) return false;
      if (dBy > 0) by.push(j);
      if (dOnto > 0) onto.push(j);
    }
    if (by.length && onto.length && this.reaches(by, onto)) return false;
    this.bodies.push(b);
    this.blockedBy.push(by);
    this.blocks.push([]);
    for (const j of by) this.blocks[j].push(n);
    for (const u of onto) {
      this.blockedBy[u].push(n);
      this.blocks[n].push(u);
    }
    return true;
  }

  /** Is any node of `targets` reachable from `from` along blocked-by edges? */
  private reaches(from: number[], targets: number[]): boolean {
    const n = this.bodies.length;
    if (this.seen.length < n) {
      this.seen = new Int32Array(n * 2 + 8);
      this.isTarget = new Int32Array(n * 2 + 8);
    }
    const st = ++this.stamp;
    for (const t of targets) this.isTarget[t] = st;
    const stack: number[] = [];
    for (const f of from) {
      if (this.isTarget[f] === st) return true;
      if (this.seen[f] !== st) {
        this.seen[f] = st;
        stack.push(f);
      }
    }
    while (stack.length) {
      const v = stack.pop()!;
      for (const w of this.blockedBy[v]) {
        if (this.isTarget[w] === st) return true;
        if (this.seen[w] !== st) {
          this.seen[w] = st;
          stack.push(w);
        }
      }
    }
    return false;
  }
}

function pickKind(rng: Rng, weights: [VehicleKind, number][]): VehicleKind {
  return weights[rng.weighted(weights.map((w) => w[1]))][0];
}

/**
 * Packs the lot: the emergency vehicles first (all of them must fit), then the
 * ordinary ones, longest first. Returns false when an emergency vehicle does not fit.
 */
function placeVehicles(p: GenParams, rng: Rng, pk: Packer, emergency: readonly VehicleKind[]): boolean {
  const W = p.lotW;
  const H = p.lotH;

  let weights = ORDINARY_KINDS.map((k) => [k, Math.max(0, p.kinds[k] ?? 0)] as [VehicleKind, number]).filter((w) => w[1] > 0);
  if (!weights.length) weights = [['mini', 1], ['midi', 1], ['city', 1]];
  const allowed = new Set(weights.map((w) => w[0]));
  const target = Math.max(1, Math.round(p.vehicles) - emergency.length);
  const ordinary: { kind: VehicleKind; key: number }[] = [];
  for (let i = 0; i < target; i++) {
    const kind = pickKind(rng, weights);
    ordinary.push({ kind, key: KIND_SPECS[kind].length + rng.range(0, 0.9) });
  }
  ordinary.sort((a, b) => b.key - a.key);
  const list = [...emergency.map((kind) => ({ kind, must: true })), ...ordinary.map((o) => ({ kind: o.kind, must: false }))];
  const depth = p.depth ?? 0.5;
  const diag = Math.max(0, Math.min(1, p.diagonal));
  let misses = 0;

  for (const item of list) {
    // Downgrade to shorter allowed kinds when the requested one does not fit.
    const tryKinds = [item.kind];
    if (!item.must) {
      for (const k of ['city', 'midi', 'mini'] as VehicleKind[]) {
        if (allowed.has(k) && KIND_SPECS[k].length < KIND_SPECS[tryKinds[tryKinds.length - 1]].length) tryKinds.push(k);
      }
      if (!tryKinds.includes('mini')) tryKinds.push('mini');
    }
    const attempts = item.must ? ATTEMPTS * 4 : ATTEMPTS;
    let placed = false;
    for (const kind of tryKinds) {
      for (let attempt = 0; attempt < attempts && !placed; attempt++) {
        const isDiag = diag > 0 && rng.chance(diag);
        let dir: Dir;
        let axis: 'x' | 'y';
        let fixed: number;
        if (isDiag) {
          dir = rng.pick(DIAG_DIRS);
          axis = rng.chance(0.5) ? 'x' : 'y';
          fixed = rng.int(0, (axis === 'x' ? H : W) * 4) / 4;
        } else {
          dir = rng.pick(AXIS_DIRS);
          axis = dir === 0 || dir === 4 ? 'y' : 'x';
          fixed = rng.int(0, (axis === 'y' ? W : H) - 1) + 0.5;
        }
        const slots = pk.freeSlots(kind, dir, axis, fixed);
        if (!slots.length) continue;
        // Runs of consecutive free slots; prefer snug ends.
        const runs: [number, number][] = [];
        let rs = 0;
        for (let i = 1; i <= slots.length; i++) {
          if (i === slots.length || slots[i] - slots[i - 1] > 0.25 + 1e-9) {
            runs.push([rs, i - 1]);
            rs = i;
          }
        }
        for (let t = 0; t < 3 && !placed; t++) {
          const [a, b] = rng.pick(runs);
          let idx: number;
          if (!isDiag && depth !== 0.5 && a !== b) {
            // Facing into the lot = nose pointing towards the far kerb.
            const sign = dir === 0 || dir === 6 ? -1 : 1; // N and W point to smaller coords
            const wantFar = rng.chance(depth);
            // Position near the kerb the vehicle's tail points at when it faces in.
            const lowEnd = wantFar ? sign > 0 : sign < 0;
            idx = rng.chance(0.75) ? (lowEnd ? a : b) : rng.int(a, b);
          } else {
            idx = rng.chance(0.65) ? (rng.chance(0.5) ? a : b) : rng.int(a, b);
          }
          const c = slots[idx];
          const body = axis === 'x' ? pk.makeBody(kind, c, fixed, dir) : pk.makeBody(kind, fixed, c, dir);
          if (pk.tryAdd(body)) placed = true;
          else {
            // Same spot facing the other way often avoids the blocking cycle.
            const flip = ((dir + 4) % 8) as Dir;
            const alt = axis === 'x' ? pk.makeBody(kind, c, fixed, flip) : pk.makeBody(kind, fixed, c, flip);
            if (pk.tryAdd(alt)) placed = true;
          }
        }
      }
      if (placed) break;
    }
    if (!placed) {
      if (item.must) return false;
      if (++misses > MAX_MISSES) break;
    }
  }
  return true;
}

function placeObstacles(p: GenParams, rng: Rng, pk: Packer): void {
  const want = Math.max(0, Math.round(p.obstacles));
  for (let i = 0, tries = 0; i < want && tries < 60; tries++) {
    const cx = rng.int(0, p.lotW - 1) + 0.5;
    const cy = rng.int(0, p.lotH - 1) + 0.5;
    if (pk.addObstacle(cx, cy, 0.75, 0.75)) i++;
  }
}

interface DigPlan {
  order: number[];
  /** Per vehicle: it ends a dig (the line may pause after it). */
  target: boolean[];
  /** Per emergency group: order indices of its first and last vehicle (the burst). */
  spans: [number, number][];
}

/**
 * Intended removal order as a series of "digs": pick a target vehicle (deeper
 * ones more likely when `dig` is high), then remove everything still in its way
 * (random topological order inside that set), then the target itself.
 * Each emergency group (vehicle ids in `groups`) is dug out as a unit when its turn
 * comes (spread over the order, groups apart), or earlier if something else needs it
 * out of the way: first everything in front of its vehicles, then the vehicles
 * themselves back to back where the blocking allows. Returns null when two groups
 * block each other.
 */
function digOrder(pk: Packer, rng: Rng, dig: number, groups: readonly (readonly number[])[]): DigPlan | null {
  const n = pk.bodies.length;
  const removed = new Uint8Array(n);
  const order: number[] = [];
  const target: boolean[] = new Array(n).fill(false);
  const mark = new Int32Array(n);
  let stamp = 0;
  const groupOf = new Int8Array(n).fill(-1);
  groups.forEach((g, gi) => g.forEach((v) => (groupOf[v] = gi)));
  const done = groups.map(() => false);
  const spans: [number, number][] = groups.map(() => [-1, -1]);
  // When each group's turn comes, as a share of the order; two groups well apart.
  let share = groups.map(() => rng.range(0.15, 0.7));
  if (groups.length === 2) {
    share = [rng.range(0.1, 0.4), rng.range(0.55, 0.85)];
    if (rng.chance(0.5)) share.reverse();
  }
  const dueAt = share.map((f) => Math.floor(f * n));
  const ancestors = (v: number): number[] => {
    const st = ++stamp;
    const out: number[] = [];
    const stack = [v];
    mark[v] = st;
    while (stack.length) {
      const x = stack.pop()!;
      for (const w of pk.blockedBy[x]) {
        if (removed[w] || mark[w] === st) continue;
        mark[w] = st;
        out.push(w);
        stack.push(w);
      }
    }
    return out;
  };
  /** Removes `set` in a random topological order; group gi's own vehicles as late as possible. */
  const removeSet = (set: Set<number>, gi: number) => {
    while (set.size) {
      const ready: number[] = [];
      const readyOwn: number[] = [];
      for (const v of set) {
        if (pk.blockedBy[v].every((u) => removed[u] || !set.has(u))) (gi >= 0 && groupOf[v] === gi ? readyOwn : ready).push(v);
      }
      let v: number;
      if (ready.length) {
        ready.sort((x, y) => x - y);
        v = rng.pick(ready);
      } else {
        readyOwn.sort((x, y) => x - y);
        v = rng.pick(readyOwn);
      }
      set.delete(v);
      removed[v] = 1;
      if (gi >= 0 && groupOf[v] === gi) {
        if (spans[gi][0] < 0) spans[gi][0] = order.length;
        spans[gi][1] = order.length;
      }
      order.push(v);
    }
  };
  const runGroup = (gi: number, depth: number): boolean => {
    if (done[gi]) return true;
    if (depth > groups.length) return false;
    for (;;) {
      const set = new Set<number>();
      for (const m of groups[gi]) {
        if (removed[m]) continue;
        set.add(m);
        for (const a of ancestors(m)) set.add(a);
      }
      let other = -1;
      for (const v of set) {
        const gj = groupOf[v];
        if (gj >= 0 && gj !== gi && !done[gj]) {
          other = gj;
          break;
        }
      }
      if (other >= 0) {
        // Another emergency group is in the way: it goes first.
        if (!runGroup(other, depth + 1)) return false;
        continue;
      }
      removeSet(set, gi);
      if (spans[gi][0] > 0) target[order[spans[gi][0] - 1]] = true;
      target[order[order.length - 1]] = true;
      done[gi] = true;
      return true;
    }
  };

  while (order.length < n) {
    const due = groups.findIndex((_, gi) => !done[gi] && order.length >= dueAt[gi]);
    if (due >= 0) {
      if (!runGroup(due, 0)) return null;
      continue;
    }
    const rem: number[] = [];
    const w: number[] = [];
    for (let v = 0; v < n; v++) {
      if (removed[v] || groupOf[v] >= 0) continue;
      rem.push(v);
      w.push(1 + 3 * dig * ancestors(v).length);
    }
    if (!rem.length) {
      // Only emergency vehicles are left.
      if (!runGroup(done.indexOf(false), 0)) return null;
      continue;
    }
    const t = rem[rng.weighted(w)];
    const anc = ancestors(t);
    const blocking = anc.find((v) => groupOf[v] >= 0);
    if (blocking !== undefined) {
      // An emergency vehicle is in the way: its group is dug out now.
      if (!runGroup(groupOf[blocking], 0)) return null;
      continue;
    }
    removeSet(new Set(anc), -1);
    removed[t] = 1;
    order.push(t);
    target[t] = true;
  }
  return { order, target, spans };
}

interface LineResult {
  /** Colour per vehicle (emergency vehicles keep their emergency colour). */
  colors: ColorId[];
  queue: ColorId[];
  /** Departures that happened before each vehicle's dispatch (intended solution). */
  depBefore: number[];
}

/** Splits `total` passengers into `runs` runs of at least two. */
function splitRuns(rng: Rng, total: number, runs: number): number[] {
  const parts = new Array<number>(runs).fill(2);
  for (let rest = total - 2 * runs; rest > 0; rest--) parts[rng.int(0, runs - 1)]++;
  return parts;
}

/**
 * Simulates the intended order and writes the passenger line.
 * - A dig is dispatched in one burst while bays allow it (that is what the
 *   player has to do to reach the target).
 * - Otherwise the next dig starts when the waiting set is empty, or at random
 *   while fewer than `concurrency` vehicles wait.
 * - Each passenger picks a colour among waiting vehicles: usually the "primary"
 *   one (newest with probability `hold`, else oldest), mixed with others as
 *   `interleave` grows, with some stickiness to form runs. It then boards the
 *   earliest-dispatched waiting vehicle of that colour (the model's rule).
 * - An emergency group's vehicles go out back to back once there is room for all of
 *   them; a stretch of ordinary passengers (at most one more ordinary bus) follows,
 *   then the group's passengers in 1-3 runs, consecutive runs split by a run of one
 *   ordinary colour. Emergency passengers appear nowhere else.
 */
function buildLine(
  p: GenParams,
  rng: Rng,
  plan: DigPlan,
  seats: readonly number[],
  special: readonly number[],
  bays: number,
): LineResult | null {
  const { order, target, spans } = plan;
  const n = order.length;
  let nOrd = 0;
  let ordSeats = 0;
  for (let v = 0; v < n; v++) {
    if (special[v] >= 0) continue;
    nOrd++;
    ordSeats += seats[v];
  }
  if (!nOrd) return null;
  const ncol = Math.max(1, Math.min(Math.round(p.colors), nOrd, NORMAL_COLORS));
  const conc = Math.max(1, Math.min(Math.round(p.concurrency), bays));
  const inter = Math.max(0, Math.min(1, p.interleave));
  const hold = Math.max(0, Math.min(1, p.hold ?? 0));
  const share = ordSeats / ncol;
  const colorOf: ColorId[] = special.slice();
  const depBefore: number[] = new Array(n).fill(0);
  const seatsBy = new Array(ncol).fill(0);
  const used = new Array(ncol).fill(false);
  let unused = ncol;
  let ordLeft = nOrd;
  const queue: ColorId[] = [];
  const open: { id: number; left: number }[] = [];
  let next = 0;
  let departed = 0;
  let last = -1;
  const pDispatch = 0.12 + 0.28 * inter;
  const stick = 0.4 + 0.35 * (1 - inter);
  const groupAt = new Map<number, number>();
  spans.forEach(([a], gi) => groupAt.set(a, gi));

  const dispatchNext = () => {
    const id = order[next++];
    if (special[id] < 0) {
      // Colour: balance seats across colours, avoid colours already waiting.
      let c: number;
      if (ordLeft <= unused) {
        const pool: number[] = [];
        for (let k = 0; k < ncol; k++) if (!used[k]) pool.push(k);
        c = rng.pick(pool);
      } else {
        const w: number[] = [];
        for (let k = 0; k < ncol; k++) {
          let wk = Math.max(0.04, (share - seatsBy[k]) / share);
          wk = wk * wk;
          if (open.some((o) => colorOf[o.id] === k)) wk *= 0.1;
          if (!used[k]) wk *= 1.5;
          w.push(wk);
        }
        c = rng.weighted(w);
      }
      if (!used[c]) {
        used[c] = true;
        unused--;
      }
      colorOf[id] = c;
      seatsBy[c] += seats[id];
      ordLeft--;
    }
    depBefore[id] = departed;
    open.push({ id, left: seats[id] });
  };
  const emit = (color: number) => {
    const k = open.findIndex((o) => colorOf[o.id] === color);
    queue.push(color);
    if (--open[k].left === 0) {
      open.splice(k, 1);
      departed++;
    }
  };
  const ordinaryOpen = () => open.filter((o) => special[o.id] < 0);
  /** One passenger for a waiting ordinary vehicle (the usual mix); false when none waits. */
  const emitOrdinary = (): boolean => {
    const cand = ordinaryOpen();
    if (!cand.length) return false;
    let color: number;
    if (last >= 0 && cand.some((o) => colorOf[o.id] === last) && rng.chance(stick)) color = last;
    else if (rng.chance(1 - inter)) color = colorOf[(rng.chance(hold) ? cand[cand.length - 1] : cand[0]).id];
    else color = colorOf[rng.pick(cand).id];
    emit(color);
    last = color;
    return true;
  };
  /** The next vehicle in the order is ordinary and fits in a bay right now. */
  const canSlip = () => next < n && !groupAt.has(next) && special[order[next]] < 0 && open.length < bays;

  const emergency = (gi: number): boolean => {
    const [a, b] = spans[gi];
    if (b - a + 1 > bays) return false;
    while (open.length + (b - a + 1) > bays) if (!emitOrdinary()) return false;
    const color = special[order[a]];
    let total = 0;
    for (let k = a; k <= b; k++) if (special[order[k]] === color) total += seats[order[k]];
    while (next <= b) dispatchNext();
    // A stretch of ordinary passengers (the clock may start during it).
    let slips = rng.chance(0.35) ? 1 : 0;
    const gap = rng.int(6, TRIGGER_WINDOW - 1);
    for (let k = 0; k < gap; ) {
      if (emitOrdinary()) k++;
      else if (slips > 0 && canSlip()) {
        dispatchNext();
        slips--;
      } else break;
    }
    // The emergency passengers: 1-3 runs, consecutive runs split by one ordinary colour.
    const runs = Math.max(1, Math.min(3, Math.floor(total / 2), 1 + rng.weighted([0.4, 0.4, 0.2])));
    const parts = splitRuns(rng, total, runs);
    for (let r = 0; r < parts.length; r++) {
      for (let k = 0; k < parts[r]; k++) emit(color);
      if (r === parts.length - 1) break;
      let cand = ordinaryOpen();
      if (!cand.length && canSlip()) {
        dispatchNext();
        cand = ordinaryOpen();
      }
      if (!cand.length) {
        // No ordinary bus to split the runs: the rest joins this run.
        for (let q = r + 1; q < parts.length; q++) for (let k = 0; k < parts[q]; k++) emit(color);
        break;
      }
      const c = colorOf[rng.pick(cand).id];
      let avail = 0;
      for (const o of cand) if (colorOf[o.id] === c) avail += o.left;
      const len = rng.int(1, Math.min(4, avail));
      for (let k = 0; k < len; k++) emit(c);
    }
    last = -1;
    return true;
  };

  while (next < n || open.length) {
    const midDig = next > 0 && next < n && !target[order[next - 1]];
    const canDispatch = next < n && open.length < conc;
    if (canDispatch && (open.length === 0 || midDig || rng.chance(pDispatch))) {
      const gi = groupAt.get(next);
      if (gi !== undefined) {
        if (!emergency(gi)) return null;
      } else dispatchNext();
      continue;
    }
    if (!emitOrdinary()) return null;
  }
  return { colors: colorOf, queue, depBefore };
}

interface GroupRule {
  color: number;
  /** Move budget the intended line must meet. */
  limit: number;
}

/**
 * Replays an intended order under the model's rules without geometry: instant
 * boarding (earliest-dispatched vehicle of the colour), the bay limit and the
 * emergency clocks (TRIGGER_WINDOW, move budgets). Returns per group the moves used
 * from its clock start until all of it is aboard, or null when the order loses.
 */
function lineUsage(
  order: readonly number[],
  colorOf: readonly number[],
  seats: readonly number[],
  queue: readonly number[],
  bays: number,
  groups: readonly GroupRule[],
): number[] | null {
  const boarded = new Array<number>(colorOf.length).fill(0);
  const open: number[] = [];
  let qi = 0;
  let moves = 0;
  const trig = groups.map(() => -1);
  const freedAt = groups.map(() => -1);
  const update = (): boolean => {
    for (let g = 0; g < groups.length; g++) {
      if (freedAt[g] >= 0) continue;
      let first = -1;
      for (let i = qi; i < queue.length; i++) {
        if (queue[i] === groups[g].color) {
          first = i;
          break;
        }
      }
      if (first < 0) {
        freedAt[g] = moves;
        continue;
      }
      if (trig[g] < 0 && first - qi < TRIGGER_WINDOW) trig[g] = moves;
      if (trig[g] >= 0 && moves - trig[g] >= groups[g].limit) return false;
    }
    return true;
  };
  if (!update()) return null;
  for (const id of order) {
    if (open.length >= bays) return null;
    open.push(id);
    moves++;
    while (qi < queue.length) {
      const c = queue[qi];
      const k = open.findIndex((v) => colorOf[v] === c);
      if (k < 0) break;
      qi++;
      const v = open[k];
      if (++boarded[v] >= seats[v]) open.splice(k, 1);
    }
    if (!update()) return null;
    if (open.length >= bays) return null;
  }
  if (qi < queue.length || open.length) return null;
  return groups.map((_, g) => (trig[g] >= 0 ? freedAt[g] - trig[g] : 0));
}

/**
 * The generator's promise for emergency passengers of colour c: at most 3 runs in the
 * line, and between two runs a run of exactly one ordinary colour.
 */
export function emergencyRunsOk(queue: readonly number[], c: number): boolean {
  let runs = 0;
  let prev = -1;
  for (let i = 0; i < queue.length; i++) {
    if (queue[i] !== c) continue;
    if (prev < 0 || i > prev + 1) runs++;
    if (prev >= 0 && i > prev + 1) {
      const first = queue[prev + 1];
      if (first >= NORMAL_COLORS) return false;
      for (let k = prev + 2; k < i; k++) if (queue[k] !== first) return false;
    }
    prev = i;
  }
  return runs <= 3;
}

/** The line with ordinary colours renamed in order of first appearance (emergency colours kept). */
export function canonicalLine(queue: readonly number[]): number[] {
  const map = new Map<number, number>();
  return queue.map((c) => {
    if (c >= NORMAL_COLORS) return c;
    let m = map.get(c);
    if (m === undefined) {
      m = map.size;
      map.set(c, m);
    }
    return m;
  });
}

/** Share of line positions where two lines differ once colours are renamed (0 = same line). */
export function lineDifference(a: readonly number[], b: readonly number[]): number {
  const ca = canonicalLine(a);
  const cb = canonicalLine(b);
  const len = Math.max(ca.length, cb.length);
  let d = 0;
  for (let i = 0; i < len; i++) if (ca[i] !== cb[i]) d++;
  return len ? d / len : 0;
}

const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));

function tryGenerate(p: GenParams, seed: number, id: string): GenResult | null {
  const rng = new Rng(seed);
  const W = Math.max(3, Math.round(p.lotW));
  const H = Math.max(3, Math.round(p.lotH));
  const bays = Math.max(1, Math.round(p.bays));
  const nAmb = clampInt(p.ambulances ?? 0, 0, 2);
  const nFire = clampInt(p.fires ?? 0, 0, 2);
  const medicMoves = Math.max(1, Math.round(p.medicMoves ?? 6));
  const fireMoves = Math.max(1, Math.round(p.fireMoves ?? 7));
  const emergencyKinds: VehicleKind[] = [...new Array(nFire).fill('fire'), ...new Array(nAmb).fill('ambulance')];
  const pk = new Packer(W, H);
  const pp = { ...p, lotW: W, lotH: H };
  placeObstacles(pp, rng, pk);
  if (!placeVehicles(pp, rng, pk, emergencyKinds)) return null;
  const n = pk.bodies.length;
  if (n < Math.min(2, Math.round(p.vehicles))) return null;
  const special = pk.bodies.map((b) => (b.kind === 'fire' ? FIRE_COLOR : b.kind === 'ambulance' ? MEDIC_COLOR : -1));
  if (!special.some((c) => c < 0)) return null;
  const groups: number[][] = [];
  const rules: GroupRule[] = [];
  if (nFire) {
    groups.push(special.flatMap((c, v) => (c === FIRE_COLOR ? [v] : [])));
    // The intended line keeps a move in hand: the real limit is a clock.
    rules.push({ color: FIRE_COLOR, limit: Math.max(1, fireMoves - 1) });
  }
  if (nAmb) {
    groups.push(special.flatMap((c, v) => (c === MEDIC_COLOR ? [v] : [])));
    rules.push({ color: MEDIC_COLOR, limit: medicMoves });
  }

  // Re-index so vehicle ids run in reading order (top-left first): nicer for debugging.
  const perm = pk.bodies.map((_, i) => i).sort((a, b) => {
    const A = pk.bodies[a];
    const B = pk.bodies[b];
    return A.y - B.y || A.x - B.x;
  });
  const newId = new Array(n);
  perm.forEach((old, i) => (newId[old] = i));
  const seats = pk.bodies.map((b) => KIND_SPECS[b.kind].seats);
  const dig = Math.max(0, Math.min(1, p.dig ?? 0.3));

  // One line per variant, each with its own order; later ones must differ from the first.
  const nv = clampInt(p.variants ?? 2, 1, 3);
  const lines: LineResult[] = [];
  const orders: number[][] = [];
  for (let k = 0; k < nv; k++) {
    let ok = false;
    for (let t = 0; t < LINE_TRIES && !ok; t++) {
      const plan = digOrder(pk, rng, dig, groups);
      if (!plan || plan.order.length !== n) continue;
      const line = buildLine(p, rng, plan, seats, special, bays);
      if (!line) continue;
      if (!lineUsage(plan.order, line.colors, seats, line.queue, bays, rules)) continue;
      if (lines.some((l) => lineDifference(l.queue, line.queue) < MIN_VARIANT_DIFF)) continue;
      lines.push(line);
      orders.push(plan.order);
      ok = true;
    }
    if (!ok) return null;
  }

  const vehicles: VehicleDef[] = perm.map((old, i) => {
    const b = pk.bodies[old];
    return { id: i, kind: b.kind, color: lines[0].colors[old], x: b.x, y: b.y, dir: b.dir };
  });

  // Mystery: ordinary vehicles that are blocked at the start.
  const blockedAtStart = pk.bodies.map((_, v) => v).filter((v) => special[v] < 0 && pk.blockedBy[v].length > 0);
  rng.shuffle(blockedAtStart);
  const nm = Math.min(Math.max(0, Math.round(p.mystery)), blockedAtStart.length);
  const mysterySet = new Set<number>();
  for (let i = 0; i < nm; i++) {
    mysterySet.add(blockedAtStart[i]);
    vehicles[newId[blockedAtStart[i]]].mystery = true;
  }

  // Clamps: only where every variant's intended solution has enough departures first.
  const nc = Math.max(0, Math.round(p.clamps));
  if (nc > 0) {
    const minDep = pk.bodies.map((_, v) => Math.min(...lines.map((l) => l.depBefore[v])));
    const cands = rng.shuffle(pk.bodies.map((_, v) => v).filter((v) => special[v] < 0 && minDep[v] >= 1 && !mysterySet.has(v)));
    // Prefer vehicles that are free from the start (the clamp is what holds them).
    cands.sort((a, b) => (pk.blockedBy[a].length ? 1 : 0) - (pk.blockedBy[b].length ? 1 : 0));
    for (let i = 0; i < Math.min(nc, cands.length); i++) {
      const v = cands[i];
      const max = Math.min(minDep[v], 9);
      vehicles[newId[v]].clamp = rng.int(Math.max(1, Math.ceil(max * 0.6)), max);
    }
  }

  let colors = 1;
  for (const l of lines) for (const c of l.colors) if (c < NORMAL_COLORS) colors = Math.max(colors, c + 1);
  const level: LevelDef = {
    id,
    lotW: W,
    lotH: H,
    bays,
    lockedBays: p.lockedBays,
    colors,
    vehicles,
    queue: lines[0].queue,
  };
  if (pk.obstacleDefs.length) level.obstacles = pk.obstacleDefs;
  if (nAmb || nFire) {
    const sp: SpecialRules = {};
    if (nFire) sp.fire = { color: FIRE_COLOR, seconds: p.fireSeconds ?? 20, moves: fireMoves };
    if (nAmb) sp.medic = { color: MEDIC_COLOR, moves: medicMoves };
    level.specials = sp;
  }
  const solutions = orders.map((o) => o.map((v) => newId[v]));
  if (nv > 1) {
    level.variants = lines.map(
      (l, k): LevelVariant => ({ colors: perm.map((old) => l.colors[old]), queue: l.queue.slice(), solution: solutions[k] }),
    );
  }
  return { level, solution: solutions[0] };
}

/**
 * Moves each emergency group took in a line, from its clock start until all of it
 * was aboard (0 if it never had to wait; -1 if the line never frees it). Fire is
 * counted in moves, as the generator and checkSolution do.
 */
export function emergencyUsage(level: LevelDef, taps: readonly number[]): { medic?: number; fire?: number } {
  const m = new GameModel(level, { events: false, fireByMoves: true });
  const out: { medic?: number; fire?: number } = {};
  const look = () => {
    for (const kind of ['medic', 'fire'] as const) {
      const s = m.special[kind];
      if (s?.freed && out[kind] === undefined) out[kind] = s.triggered ? m.moves - s.at : 0;
    }
  };
  look();
  for (const id of taps) {
    if (!m.tap(id).ok) break;
    look();
  }
  for (const kind of ['medic', 'fire'] as const) if (m.special[kind] && out[kind] === undefined) out[kind] = -1;
  return out;
}

/** Fraction of the lot covered by vehicle footprints. */
export function coverage(level: LevelDef): number {
  let a = 0;
  for (const v of level.vehicles) a += KIND_SPECS[v.kind].length * KIND_SPECS[v.kind].width;
  return a / (level.lotW * level.lotH);
}

/** Longest blocking chain (number of vehicles) in the level's blocker DAG. */
export function blockingDepth(blockers: readonly (readonly number[])[]): number {
  const n = blockers.length;
  const memo = new Int32Array(n).fill(-1);
  const visit = (v: number): number => {
    if (memo[v] >= 0) return memo[v];
    memo[v] = 0;
    let d = 0;
    for (const w of blockers[v]) d = Math.max(d, visit(w));
    memo[v] = d + 1;
    return d + 1;
  };
  let best = 0;
  for (let i = 0; i < n; i++) best = Math.max(best, visit(i));
  return best;
}

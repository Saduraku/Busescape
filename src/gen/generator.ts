/**
 * Procedural level generator.
 *
 * 1. Planters (optional) are dropped on lane cells first.
 * 2. Vehicles are packed into the lot, biggest first: axis-aligned ones snap to
 *    lane centres and slide along their lane to a free 0.25-grid slot (usually
 *    snug against a neighbour or the kerb); diagonal ones slide along a random
 *    grid row. A placement is rejected if it overlaps anything, if its exit path
 *    would hit a planter, if any exit path would only graze or only just miss a
 *    bus (hasAmbiguousBlocking), or if it would close a cycle in the blocker graph.
 * 3. A random topological order of the blocker DAG becomes the intended tap order.
 * 4. The passenger line is produced by simulating that order with at most
 *    `concurrency` vehicles waiting in bays; colours are given to vehicles as they
 *    are dispatched so that waiting vehicles tend to differ in colour.
 *    Passengers always go to the earliest-dispatched open vehicle of their colour,
 *    which is the model's boarding rule, so the intended order stays a solution.
 * 5. Clamps / mystery flags are added where they cannot break that solution, and
 *    the result is verified with validateLevel + hasAmbiguousBlocking + checkSolution.
 */
import { aabbOBB, forwardSweep, inflate, makeOBB, obbOverlap, sweepInterval, type OBB } from '../core/geometry';
import { PALETTE } from '../core/palette';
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
import type { ColorId, Dir, LevelDef, ObstacleDef, VehicleDef, VehicleKind } from '../core/types';

export interface GenParams {
  lotW: number;
  lotH: number;
  /** Requested vehicle count (fewer are placed if the lot cannot fit them). */
  vehicles: number;
  /** Relative weights of the vehicle kinds. */
  kinds: Partial<Record<VehicleKind, number>>;
  colors: number;
  bays: number;
  lockedBays: number;
  /** Fraction (0..1) of vehicles parked on a diagonal heading. */
  diagonal: number;
  /** Max vehicles waiting in bays at once in the intended solution (<= bays). */
  concurrency: number;
  /** 0 = the line serves the oldest waiting vehicle first, 1 = colours mix freely. */
  interleave: number;
  /** Number of mystery vehicles (only vehicles that start blocked). */
  mystery: number;
  /** Number of clamped vehicles. */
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
}

export interface GenResult {
  level: LevelDef;
  solution: number[];
}

/** Clearance used while packing (a little above validate's MIN_GAP). */
const GAP = Math.max(MIN_GAP + 0.02, 0.1);
const KIND_ORDER: VehicleKind[] = ['mini', 'midi', 'city', 'double', 'bendy'];
const AXIS_DIRS: Dir[] = [0, 2, 4, 6];
const DIAG_DIRS: Dir[] = [1, 3, 5, 7];
/** Placement attempts per vehicle kind, and failed vehicles tolerated before packing stops. */
const ATTEMPTS = 22;
const MAX_MISSES = 6;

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

/** Deterministic in (params, seed). Throws only if 40 derived seeds all fail. */
export function generateLevel(params: GenParams, seed: number, id: string): GenResult {
  for (let attempt = 0; attempt < 40; attempt++) {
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

function placeVehicles(p: GenParams, rng: Rng, pk: Packer): void {
  const W = p.lotW;
  const H = p.lotH;

  let weights = KIND_ORDER.map((k) => [k, Math.max(0, p.kinds[k] ?? 0)] as [VehicleKind, number]).filter((w) => w[1] > 0);
  if (!weights.length) weights = [['mini', 1], ['midi', 1], ['city', 1]];
  const allowed = new Set(weights.map((w) => w[0]));
  const target = Math.max(1, Math.round(p.vehicles));
  const list: { kind: VehicleKind; key: number }[] = [];
  for (let i = 0; i < target; i++) {
    const kind = pickKind(rng, weights);
    list.push({ kind, key: KIND_SPECS[kind].length + rng.range(0, 0.9) });
  }
  list.sort((a, b) => b.key - a.key);
  const depth = p.depth ?? 0.5;
  const diag = Math.max(0, Math.min(1, p.diagonal));
  let misses = 0;

  for (const item of list) {
    // Downgrade to shorter allowed kinds when the requested one does not fit.
    const tryKinds = [item.kind];
    for (const k of ['city', 'midi', 'mini'] as VehicleKind[]) {
      if (allowed.has(k) && KIND_SPECS[k].length < KIND_SPECS[tryKinds[tryKinds.length - 1]].length) tryKinds.push(k);
    }
    if (!tryKinds.includes('mini')) tryKinds.push('mini');
    let placed = false;
    for (const kind of tryKinds) {
      for (let attempt = 0; attempt < ATTEMPTS && !placed; attempt++) {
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
    if (!placed && ++misses > MAX_MISSES) break;
  }
}

function placeObstacles(p: GenParams, rng: Rng, pk: Packer): void {
  const want = Math.max(0, Math.round(p.obstacles));
  for (let i = 0, tries = 0; i < want && tries < 60; tries++) {
    const cx = rng.int(0, p.lotW - 1) + 0.5;
    const cy = rng.int(0, p.lotH - 1) + 0.5;
    if (pk.addObstacle(cx, cy, 0.75, 0.75)) i++;
  }
}

/**
 * Intended removal order as a series of "digs": pick a target vehicle (deeper
 * ones more likely when `dig` is high), then remove everything still in its way
 * (random topological order inside that set), then the target itself.
 * Returns the order and, per vehicle, whether it ends a dig.
 */
function digOrder(pk: Packer, rng: Rng, dig: number): { order: number[]; target: boolean[] } {
  const n = pk.bodies.length;
  const removed = new Uint8Array(n);
  const order: number[] = [];
  const target: boolean[] = new Array(n).fill(false);
  const mark = new Int32Array(n);
  let stamp = 0;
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
  while (order.length < n) {
    const rem: number[] = [];
    const w: number[] = [];
    for (let v = 0; v < n; v++) {
      if (removed[v]) continue;
      rem.push(v);
      w.push(1 + 3 * dig * ancestors(v).length);
    }
    const t = rem[rng.weighted(w)];
    const anc = ancestors(t);
    // Random topological order inside the ancestor set.
    const inSet = new Set(anc);
    while (inSet.size) {
      const ready: number[] = [];
      for (const v of inSet) if (pk.blockedBy[v].every((u) => removed[u] || !inSet.has(u))) ready.push(v);
      ready.sort((x, y) => x - y);
      const v = rng.pick(ready);
      inSet.delete(v);
      removed[v] = 1;
      order.push(v);
    }
    removed[t] = 1;
    order.push(t);
    target[t] = true;
  }
  return { order, target };
}

interface LineResult {
  colors: ColorId[];
  queue: ColorId[];
  /** Departures that happened before each vehicle's dispatch (intended solution). */
  depBefore: number[];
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
 */
function buildLine(
  p: GenParams,
  rng: Rng,
  order: number[],
  target: boolean[],
  seats: number[],
): LineResult | null {
  const n = order.length;
  const ncol = Math.max(1, Math.min(Math.round(p.colors), n, PALETTE.length));
  const conc = Math.max(1, Math.min(Math.round(p.concurrency), p.bays));
  const inter = Math.max(0, Math.min(1, p.interleave));
  const hold = Math.max(0, Math.min(1, p.hold ?? 0));
  const totalSeats = seats.reduce((a, b) => a + b, 0);
  const share = totalSeats / ncol;
  const colorOf: ColorId[] = new Array(n).fill(-1);
  const depBefore: number[] = new Array(n).fill(0);
  const seatsBy = new Array(ncol).fill(0);
  const used = new Array(ncol).fill(false);
  let unused = ncol;
  const queue: ColorId[] = [];
  const open: { id: number; left: number }[] = [];
  let next = 0;
  let departed = 0;
  let last = -1;
  const pDispatch = 0.12 + 0.28 * inter;
  const stick = 0.4 + 0.35 * (1 - inter);

  while (next < n || open.length) {
    const midDig = next > 0 && next < n && !target[order[next - 1]];
    const canDispatch = next < n && open.length < conc;
    if (canDispatch && (open.length === 0 || midDig || rng.chance(pDispatch))) {
      const id = order[next++];
      // Colour: balance seats across colours, avoid colours already waiting.
      let c: number;
      if (n - next + 1 <= unused) {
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
      depBefore[id] = departed;
      open.push({ id, left: seats[id] });
      continue;
    }
    // Emit one passenger for a waiting vehicle.
    let color: number;
    if (last >= 0 && open.some((o) => colorOf[o.id] === last) && rng.chance(stick)) color = last;
    else if (rng.chance(1 - inter)) color = colorOf[(rng.chance(hold) ? open[open.length - 1] : open[0]).id];
    else color = colorOf[rng.pick(open).id];
    const k = open.findIndex((o) => colorOf[o.id] === color);
    queue.push(color);
    last = color;
    if (--open[k].left === 0) {
      open.splice(k, 1);
      departed++;
    }
  }
  return { colors: colorOf, queue, depBefore };
}

function tryGenerate(p: GenParams, seed: number, id: string): GenResult | null {
  const rng = new Rng(seed);
  const W = Math.max(3, Math.round(p.lotW));
  const H = Math.max(3, Math.round(p.lotH));
  const pk = new Packer(W, H);
  placeObstacles({ ...p, lotW: W, lotH: H }, rng, pk);
  placeVehicles({ ...p, lotW: W, lotH: H }, rng, pk);
  const n = pk.bodies.length;
  if (n < Math.min(2, Math.round(p.vehicles))) return null;

  // Re-index so vehicle ids run in reading order (top-left first): nicer for debugging.
  const perm = pk.bodies.map((_, i) => i).sort((a, b) => {
    const A = pk.bodies[a];
    const B = pk.bodies[b];
    return A.y - B.y || A.x - B.x;
  });
  const newId = new Array(n);
  perm.forEach((old, i) => (newId[old] = i));

  const { order, target } = digOrder(pk, rng, Math.max(0, Math.min(1, p.dig ?? 0.3)));
  if (order.length !== n) return null;
  const seats = pk.bodies.map((b) => KIND_SPECS[b.kind].seats);
  const line = buildLine(p, rng, order, target, seats);
  if (!line) return null;

  const vehicles: VehicleDef[] = perm.map((old, i) => {
    const b = pk.bodies[old];
    return { id: i, kind: b.kind, color: line.colors[old], x: b.x, y: b.y, dir: b.dir };
  });

  // Mystery: vehicles that are blocked at the start.
  const blockedAtStart = order.filter((v) => pk.blockedBy[v].length > 0);
  rng.shuffle(blockedAtStart);
  const nm = Math.min(Math.max(0, Math.round(p.mystery)), blockedAtStart.length);
  const mysterySet = new Set<number>();
  for (let i = 0; i < nm; i++) {
    mysterySet.add(blockedAtStart[i]);
    vehicles[newId[blockedAtStart[i]]].mystery = true;
  }

  // Clamps: only where the intended solution has enough departures first.
  const nc = Math.max(0, Math.round(p.clamps));
  if (nc > 0) {
    const cands = rng.shuffle(order.filter((v) => line.depBefore[v] >= 1 && !mysterySet.has(v)));
    // Prefer vehicles that are free from the start (the clamp is what holds them).
    cands.sort((a, b) => (pk.blockedBy[a].length ? 1 : 0) - (pk.blockedBy[b].length ? 1 : 0));
    for (let i = 0; i < Math.min(nc, cands.length); i++) {
      const v = cands[i];
      const max = Math.min(line.depBefore[v], 9);
      vehicles[newId[v]].clamp = rng.int(Math.max(1, Math.ceil(max * 0.6)), max);
    }
  }

  const usedColors = new Set(line.colors).size;
  const level: LevelDef = {
    id,
    lotW: W,
    lotH: H,
    bays: p.bays,
    lockedBays: p.lockedBays,
    colors: Math.max(usedColors, 1),
    vehicles,
    queue: line.queue,
  };
  if (pk.obstacleDefs.length) level.obstacles = pk.obstacleDefs;
  const solution = order.map((v) => newId[v]);
  return { level, solution };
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

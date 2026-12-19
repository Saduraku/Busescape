/**
 * Procedural level generator (v3: patterns).
 *
 * 1. Layout. A pattern (patterns.ts) gives structure slots, a symmetry and a fill rule.
 *    Car parks (with their hidden occupants waiting at the exit) are placed first and
 *    reserve their exit zone; then the structure orbits (all symmetric copies or none,
 *    with nudges / smaller sizes as fallbacks; lane-snapped for curved designs), then the
 *    fill, up to the requested count. Every vehicle keeps a MIN_GAP clearance, stays inside
 *    the lot, never crosses a car park or exit zone, never makes a hair-thin block
 *    (hasAmbiguousBlocking) and never closes a blocking cycle. Layouts with too few legal
 *    first moves (minFree) are rejected.
 * 2. Features on the finished lot: emergency vehicles (city -> fire engine, midibus ->
 *    ambulance, only where they can be dug out within their budget), double-deckers,
 *    key/lock pairs (lock = a nearly free car / midi / city bus, key somewhere that does
 *    not depend on the lock), mystery buses (blocked 4/6/8 seaters).
 * 3. Lines, per variant (LineBuilder). The intended solution is simulated with the
 *    model's exact boarding rules (single line, 'free' multi-line or 'lights') while the
 *    line is written LAZILY: a passenger is decided only when it reaches the front of its
 *    line. A front either "continues" (a colour with a free seat in a bay: it boards at
 *    once) or "stops" (a colour nobody in the bays has: a demand). Each demand names a
 *    target vehicle; the intended order digs the target out (its blockers wait in bays)
 *    and then sends it. Colours are given to vehicles as they are needed: balanced, each
 *    colour kept to its planned bus size unless `sizeMix` allows mixing (so runs can be
 *    counted against seats), sometimes repeating the last colour (`merge`), and avoiding
 *    colours that were wanted while that vehicle was free (`strict`, fewer shortcuts).
 *    Difficulty knobs: `concurrency` (buses waiting in bays), `dig`, `carry`, `strict`,
 *    `sizeMix`, `interleave`, `hold`. Rare colours (1-2 buses each) are pre-assigned to
 *    buried vehicles in the middle of the lot. Each emergency group is one vehicle-load,
 *    placed so the intended order frees it within its budget once its clock starts (the
 *    clock start is computed from the recorded line history), with >= EMERGENCY_GAP
 *    ordinary passengers to any other group in its line.
 * 4. Two variants share the lot with their own colours, line(s) and solution; they must
 *    differ genuinely (lineDifference >= MIN_VARIANT_DIFF). The level is verified with
 *    validateLevel (every variant's solution replays to a win under the real model) and
 *    hasAmbiguousBlocking; a failed attempt retries with a derived seed (later attempts
 *    try another pattern, then fewer extras), so generateLevel is deterministic in
 *    (params, seed).
 */
import { aabbOBB, forwardSweep, inflate, makeOBB, obbInsideRect, obbOverlap, type OBB } from '../core/geometry';
import { GameModel, MULTI_WINDOW, TRIGGER_WINDOW } from '../core/model';
import { FIRE_COLOR, MEDIC_COLOR, NORMAL_COLORS } from '../core/palette';
import { Rng } from '../core/rng';
import { AMBIGUOUS_HI, AMBIGUOUS_LO, EMERGENCY_GAP, hasAmbiguousBlocking, satDepth, validateLevel } from '../core/validate';
import { KIND_SPECS } from '../core/vehicles';
import type { CarParkDef, Dir, LevelDef, LevelVariant, SpecialRules, VehicleDef, VehicleKind } from '../core/types';
import { buildPattern, laneSnap, orbitOf, PATTERN_NAMES, patternsForLot, type PatternName, type PatternPlan, type SizeClass, type Slot } from './patterns';

export interface GenParams {
  lotW: number;
  lotH: number;
  /** Requested vehicle count, emergency vehicles and car park occupants included (fewer if the pattern cannot fit them). */
  vehicles: number;
  /** Relative weights of the ordinary kinds (mini, midi, city, double); a weight of 0 removes that size. */
  kinds: Partial<Record<VehicleKind, number>>;
  /** Ordinary (logical) colours 0..colors-1, rare colours included. */
  colors: number;
  bays: number;
  lockedBays: number;
  /** Max vehicles waiting in bays at a pause in the intended solution (clamped to bays - 1). */
  concurrency: number;
  /** 0 = the line serves one bus at a time, 1 = colours mix freely. */
  interleave: number;
  /** Mystery buses (4/6/8 seaters that start blocked). */
  mystery: number;
  /** 0..1: serve the newest bus first, so dug-out blockers wait in the bays. Default 0.3. */
  hold?: number;
  /** 0..1: preference for buried targets. Default 0.4. */
  dig?: number;
  /** 0..1: leave partly-filled buses waiting across digs (fewer free bays). Default 0.3. */
  carry?: number;
  /** 0..1: avoid colours that would give shortcut solutions. Default 0.3. */
  strict?: number;
  /**
   * 0..1: how freely bus sizes mix within a colour. 0 = every bus of a colour has the same
   * size (any of them fits the run at the front); 1 = sizes mix, so seats must be counted. Default 0.5.
   */
  sizeMix?: number;
  /** 0..1: chance that a new target repeats the colour just served (longer, more forgiving runs). Default 0.2. */
  merge?: number;
  /** Rare colours (0..3) with only 1-2 buses each, buried near the middle. Default 0. */
  rareColors?: number;
  /** Ambulances (one group of 6 paramedics each), 0..3. */
  ambulances?: number;
  /** Fire engines (one group of 8 firefighters each), 0..3. */
  fires?: number;
  /** Paramedics' move budget. Default 6. */
  medicMoves?: number;
  /** Firefighters' move budget used by solvers / checks (the intended line keeps one spare). Default 7. */
  fireMoves?: number;
  /** Firefighters' real-time limit in seconds. Default 20. */
  fireSeconds?: number;
  /** Car parks, 0..2. */
  carParks?: number;
  /** Max vehicles inside each car park (2..4). Default 3. */
  parkSize?: number;
  /** Key/lock pairs, 0..3. */
  keys?: number;
  /** Minimum vehicles that can be sent at the very start (layouts with fewer are rejected). Default 0. */
  minFree?: number;
  /** Three-line level of this kind (else one line). */
  multiLine?: 'free' | 'lights' | null;
  /** Layout pattern (default: picked from the seed). */
  pattern?: PatternName;
  /** Alternative lines for the lot (LevelDef.variants), 1..3. Default 2. */
  variants?: number;
  /** Legacy v2 knobs (ignored). */
  diagonal?: number;
  clamps?: number;
  obstacles?: number;
  depth?: number;
}

export interface GenResult {
  level: LevelDef;
  /** Variant 0's winning tap order (also level.meta.solution). */
  solution: number[];
  /** Layout pattern the level was built from. */
  pattern: PatternName;
}

/** Clearance used while packing (a little above validate's MIN_GAP). */
const GAP = 0.1;
/** Paths must clear car parks and exit zones by this much. */
const ZONE_CLEAR = 0.06;
/** Minimum share of line positions where a variant differs from variant 0 (after relabelling). */
export const MIN_VARIANT_DIFF = 0.3;
/** Ordinary kinds, shortest first. */
export const ORDINARY_KINDS: readonly VehicleKind[] = ['mini', 'midi', 'city', 'double'];
const LINE_TRIES = 10;
const LAYOUT_TRIES = 40;
const SWITCH_EVERY = 10;

const snap4 = (v: number) => Math.round(v * 4) / 4;
const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));
const clamp01 = (v: number | undefined, def: number) => Math.max(0, Math.min(1, v ?? def));

function deriveSeed(seed: number, attempt: number): number {
  let h = (seed ^ Math.imul(attempt + 1, 0x9e3779b9)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Deterministic in (params, seed). Throws only if every derived seed fails. */
export function generateLevel(params: GenParams, seed: number, id: string): GenResult {
  for (let attempt = 0; attempt < LAYOUT_TRIES; attempt++) {
    const s = attempt === 0 ? seed >>> 0 : deriveSeed(seed, attempt);
    // After a run of failures, relax: another pattern, then fewer special features.
    const relax = attempt < 12 ? 0 : attempt < 24 ? 1 : 2;
    const r = tryGenerate(params, s, id, relax);
    if (!r) continue;
    r.level.meta = { ...r.level.meta, seed: seed >>> 0, solution: r.solution.slice() };
    if (validateLevel(r.level).length) continue;
    if (hasAmbiguousBlocking(r.level)) continue;
    return r;
  }
  throw new Error(`generateLevel: no valid level for seed ${seed}`);
}

// ───────────────────────────── packing ─────────────────────────────

interface Body {
  kind: VehicleKind;
  size: SizeClass;
  x: number;
  y: number;
  dir: Dir;
  obb: OBB;
  pad: OBB;
  path: OBB;
  /** Car park index for occupants, else -1. */
  park: number;
}

interface Zone {
  park: number;
  /** The car park footprint. */
  cp: OBB;
  /** Exit zone (where occupants wait). */
  zone: OBB;
}

/** Spatial hash cell size (lot units). */
const BUCKET = 3;
/** Sample points (along, across) in units of the body's half extents, for the quick occupancy test. */
const OCC_SAMPLES = [0, 0, 1, 0, -1, 0, 0.5, 0, -0.5, 0, 1, 1, 1, -1, -1, 1, -1, -1];

const SIZE_KIND: Record<SizeClass, VehicleKind> = { S: 'mini', M: 'midi', L: 'city' };
const KIND_SIZE: Partial<Record<VehicleKind, SizeClass>> = { mini: 'S', midi: 'M', city: 'L', double: 'L', fire: 'L', ambulance: 'M' };

class Packer {
  bodies: Body[] = [];
  blockedBy: number[][] = [];
  blocks: number[][] = [];
  zones: Zone[] = [];
  readonly reach: number;
  private occ: Uint8Array;
  private cells: number[][] = [];
  private readonly gw: number;
  private readonly gh: number;
  private seen = new Int32Array(64);
  private isTarget = new Int32Array(64);
  private stamp = 0;
  /** Spatial hash of bodies (BUCKET-unit cells) for overlap tests; per body, the cells it sits in. */
  private buckets: number[][];
  private bucketsOf: number[][] = [];
  private readonly bw: number;
  private readonly bh: number;
  private near: number[] = [];
  private nearStamp = new Int32Array(64);
  private nearTick = 0;

  constructor(
    readonly W: number,
    readonly H: number,
  ) {
    this.reach = W + H + 8;
    this.gw = Math.ceil(W * 4);
    this.gh = Math.ceil(H * 4);
    this.occ = new Uint8Array(this.gw * this.gh);
    this.bw = Math.ceil(W / BUCKET) + 1;
    this.bh = Math.ceil(H / BUCKET) + 1;
    this.buckets = Array.from({ length: this.bw * this.bh }, () => []);
  }

  /** Bucket cells overlapping the body's padded bounding box. */
  private cellsOf(b: Body): number[] {
    const o = b.pad;
    const ex = o.hl * Math.abs(o.ux) + o.hw * Math.abs(o.uy);
    const ey = o.hl * Math.abs(o.uy) + o.hw * Math.abs(o.ux);
    const x0 = Math.max(0, Math.floor((o.cx - ex) / BUCKET));
    const x1 = Math.min(this.bw - 1, Math.floor((o.cx + ex) / BUCKET));
    const y0 = Math.max(0, Math.floor((o.cy - ey) / BUCKET));
    const y1 = Math.min(this.bh - 1, Math.floor((o.cy + ey) / BUCKET));
    const out: number[] = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push(y * this.bw + x);
    return out;
  }

  /** Bodies that share a bucket with b (each once). */
  private neighbours(b: Body): number[] {
    if (this.nearStamp.length < this.bodies.length + 1) this.nearStamp = new Int32Array(this.bodies.length * 2 + 8);
    const tick = ++this.nearTick;
    const out = this.near;
    out.length = 0;
    for (const c of this.cellsOf(b)) {
      for (const j of this.buckets[c]) {
        if (this.nearStamp[j] === tick) continue;
        this.nearStamp[j] = tick;
        out.push(j);
      }
    }
    return out;
  }

  makeBody(kind: VehicleKind, x: number, y: number, dir: Dir, park = -1): Body {
    const k = KIND_SPECS[kind];
    const obb = makeOBB(x, y, dir, k.length, k.width);
    return { kind, size: KIND_SIZE[kind] ?? 'L', x, y, dir, obb, pad: inflate(obb, GAP / 2), path: forwardSweep(obb, this.reach), park };
  }

  /** Quick rejection: a sample point of the body lies in a cell owned by another body. */
  private occupied(b: Body): boolean {
    const o = b.obb;
    const reach = Math.max(0, o.hl - 0.12);
    const side = Math.max(0, o.hw - 0.12);
    for (let k = 0; k < OCC_SAMPLES.length; k += 2) {
      const f = OCC_SAMPLES[k] * reach;
      const r = OCC_SAMPLES[k + 1] * side;
      const px = o.cx + o.ux * f - o.uy * r;
      const py = o.cy + o.uy * f + o.ux * r;
      const gx = Math.floor(px * 4);
      const gy = Math.floor(py * 4);
      if (gx < 0 || gy < 0 || gx >= this.gw || gy >= this.gh) continue;
      if (this.occ[gy * this.gw + gx]) return true;
    }
    return false;
  }

  private markCells(b: Body): number[] {
    const core = inflate(b.obb, -0.19);
    const out: number[] = [];
    if (core.hw <= 0 || core.hl <= 0) return out;
    const ex = core.hl * Math.abs(core.ux) + core.hw * Math.abs(core.uy);
    const ey = core.hl * Math.abs(core.uy) + core.hw * Math.abs(core.ux);
    const x0 = Math.max(0, Math.floor((core.cx - ex) * 4));
    const x1 = Math.min(this.gw - 1, Math.floor((core.cx + ex) * 4));
    const y0 = Math.max(0, Math.floor((core.cy - ey) * 4));
    const y1 = Math.min(this.gh - 1, Math.floor((core.cy + ey) * 4));
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const px = (gx + 0.5) / 4 - core.cx;
        const py = (gy + 0.5) / 4 - core.cy;
        const f = px * core.ux + py * core.uy;
        const r = -px * core.uy + py * core.ux;
        if (Math.abs(f) <= core.hl && Math.abs(r) <= core.hw) {
          const k = gy * this.gw + gx;
          if (!this.occ[k]) {
            this.occ[k] = 1;
            out.push(k);
          }
        }
      }
    }
    return out;
  }

  /** Static checks against everything except body `skip`; returns the new edges or null. */
  check(b: Body, skip = -1): { by: number[]; onto: number[] } | null {
    if (!obbInsideRect(b.obb, 0, 0, this.W, this.H)) return null;
    // (Occupants of one car park share its exit spot, so they skip the quick test.)
    if (skip < 0 && b.park < 0 && this.occupied(b)) return null;
    for (const z of this.zones) {
      if (z.park === b.park) {
        if (obbOverlap(b.obb, z.cp)) return null;
        continue;
      }
      if (obbOverlap(b.pad, inflate(z.cp, GAP / 2)) || obbOverlap(b.pad, z.zone)) return null;
      if (satDepth(b.path, z.cp) > -ZONE_CLEAR || satDepth(b.path, z.zone) > -ZONE_CLEAR) return null;
    }
    const by: number[] = [];
    const onto: number[] = [];
    const rb = b.obb.hl + b.obb.hw + GAP;
    // Overlaps first (cheap, and the usual reason to reject), then exit-path relations.
    for (const j of this.neighbours(b)) {
      if (j === skip) continue;
      const o = this.bodies[j];
      if (b.park >= 0 && o.park === b.park) continue;
      const dx = o.x - b.x;
      const dy = o.y - b.y;
      const rr = rb + o.obb.hl + o.obb.hw;
      if (dx * dx + dy * dy < rr * rr && obbOverlap(b.pad, o.pad)) return null;
    }
    for (let j = 0; j < this.bodies.length; j++) {
      if (j === skip) continue;
      const o = this.bodies[j];
      if (b.park >= 0 && o.park === b.park) continue;
      const dBy = nearPath(b.path, o.obb) ? satDepth(b.path, o.obb) : -1;
      const dOnto = nearPath(o.path, b.obb) ? satDepth(o.path, b.obb) : -1;
      if ((dBy > AMBIGUOUS_LO && dBy < AMBIGUOUS_HI) || (dOnto > AMBIGUOUS_LO && dOnto < AMBIGUOUS_HI)) return null;
      if (dBy > 0) by.push(j);
      if (dOnto > 0) onto.push(j);
    }
    return { by, onto };
  }

  tryAdd(b: Body): boolean {
    const e = this.check(b);
    if (!e) return false;
    if (e.by.length && e.onto.length && this.reaches(e.by, e.onto)) return false;
    const n = this.bodies.length;
    this.bodies.push(b);
    this.blockedBy.push(e.by);
    this.blocks.push([]);
    for (const j of e.by) this.blocks[j].push(n);
    for (const u of e.onto) {
      this.blockedBy[u].push(n);
      this.blocks[n].push(u);
    }
    this.cells.push(this.markCells(b));
    const bc = this.cellsOf(b);
    for (const c of bc) this.buckets[c].push(n);
    this.bucketsOf.push(bc);
    return true;
  }

  /** Undo point: the number of bodies. */
  mark(): number {
    return this.bodies.length;
  }

  /** Remove bodies added after `mark` (LIFO, so edge lists just pop). */
  rollback(mark: number): void {
    while (this.bodies.length > mark) {
      const n = this.bodies.length - 1;
      for (const j of this.blockedBy[n]) this.blocks[j].pop();
      for (const u of this.blocks[n]) this.blockedBy[u].pop();
      for (const k of this.cells[n]) this.occ[k] = 0;
      for (const c of this.bucketsOf[n]) this.buckets[c].pop();
      this.bodies.pop();
      this.blockedBy.pop();
      this.blocks.pop();
      this.cells.pop();
      this.bucketsOf.pop();
    }
  }

  /** Replace body i (same spot, another kind) if every check and acyclicity still hold. */
  replace(i: number, nb: Body): boolean {
    const e = this.check(nb, i);
    if (!e) return false;
    const n = this.bodies.length;
    const blockedBy = this.blockedBy.map((l, u) => (u === i ? e.by.slice() : l.filter((w) => w !== i)));
    for (const u of e.onto) blockedBy[u].push(i);
    if (hasCycleLists(blockedBy)) return false;
    for (const k of this.cells[i]) this.occ[k] = 0;
    for (const c of this.bucketsOf[i]) {
      const list = this.buckets[c];
      list.splice(list.indexOf(i), 1);
    }
    this.bucketsOf[i] = this.cellsOf(nb);
    for (const c of this.bucketsOf[i]) this.buckets[c].push(i);
    this.bodies[i] = nb;
    this.blockedBy = blockedBy;
    this.blocks = Array.from({ length: n }, () => [] as number[]);
    for (let u = 0; u < n; u++) for (const w of blockedBy[u]) this.blocks[w].push(u);
    this.cells[i] = this.markCells(nb);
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

/**
 * Cheap bound: false when box `o` is certainly at least 0.3 clear of the strip `path`
 * (sideways or beyond its ends), so its SAT depth is far below the ambiguous band.
 */
function nearPath(path: OBB, o: OBB): boolean {
  const r = Math.hypot(o.hl, o.hw) + 0.3;
  const dx = o.cx - path.cx;
  const dy = o.cy - path.cy;
  const side = Math.abs(-dx * path.uy + dy * path.ux);
  if (side > path.hw + r) return false;
  const along = Math.abs(dx * path.ux + dy * path.uy);
  return along <= path.hl + r;
}

function hasCycleLists(adj: readonly (readonly number[])[]): boolean {
  const n = adj.length;
  const mark = new Uint8Array(n);
  const stack: number[] = [];
  const it: number[] = [];
  for (let s = 0; s < n; s++) {
    if (mark[s]) continue;
    stack.push(s);
    it.push(0);
    mark[s] = 1;
    while (stack.length) {
      const top = stack.length - 1;
      const v = stack[top];
      if (it[top] < adj[v].length) {
        const w = adj[v][it[top]++];
        if (mark[w] === 1) return true;
        if (mark[w] === 0) {
          mark[w] = 1;
          stack.push(w);
          it.push(0);
        }
      } else {
        mark[v] = 2;
        stack.pop();
        it.pop();
      }
    }
  }
  return false;
}

// ───────────────────────────── layout ─────────────────────────────

/** Size substitution when a kind weight is zero. */
function sizeMap(p: GenParams): Record<SizeClass, SizeClass | null> {
  const w = (k: VehicleKind) => p.kinds[k] ?? 0;
  const any = ORDINARY_KINDS.some((k) => w(k) > 0);
  const okS = !any || w('mini') > 0;
  const okM = !any || w('midi') > 0;
  const okL = !any || w('city') > 0 || w('double') > 0;
  const pick = (order: SizeClass[]): SizeClass | null => order.find((s) => (s === 'S' ? okS : s === 'M' ? okM : okL)) ?? null;
  return { S: pick(['S', 'M', 'L']), M: pick(['M', 'S', 'L']), L: pick(['L', 'M', 'S']) };
}

const SMALLER: Record<SizeClass, SizeClass[]> = { L: ['L', 'M', 'S'], M: ['M', 'S'], S: ['S'] };
const NUDGES: [number, number][] = [
  [0, 0],
  [0.25, 0],
  [-0.25, 0],
  [0, 0.25],
  [0, -0.25],
  [0.25, 0.25],
  [-0.25, -0.25],
  [0.5, 0],
  [-0.5, 0],
  [0, 0.5],
  [0, -0.5],
];

interface LayoutCtx {
  p: GenParams;
  rng: Rng;
  pk: Packer;
  N: number;
  target: number;
  sizes: Record<SizeClass, SizeClass | null>;
}

/** Lane mode nudges: [along the heading, lanes sideways]. */
const LANE_NUDGES: [number, number][] = [
  [0, 0],
  [0.5, 0],
  [-0.5, 0],
  [0, 1],
  [0, -1],
  [1, 0],
  [-1, 0],
  [0.5, 1],
  [-0.5, -1],
  [0.5, -1],
  [-0.5, 1],
];
const UX = [0, Math.SQRT1_2, 1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2];
const UY = [-1, -Math.SQRT1_2, 0, Math.SQRT1_2, 1, Math.SQRT1_2, 0, -Math.SQRT1_2];

/** Place one authored slot with all its symmetric copies (nudged / shrunk as needed). */
function placeOrbit(ctx: LayoutCtx, s: Slot, sym: PatternPlan['sym'], strict: boolean, nudges: number, lanes = false): number {
  const { pk, N } = ctx;
  const base = ctx.sizes[s.size];
  if (!base) return 0;
  for (const size of SMALLER[base]) {
    if (!ctx.sizes[size]) continue;
    for (let k = 0; k < Math.min(nudges, NUDGES.length); k++) {
      let a: Slot;
      if (lanes) {
        const [f, l] = LANE_NUDGES[k];
        a = laneSnap({ x: s.x + UX[s.dir] * f, y: s.y + UY[s.dir] * f, dir: s.dir, size }, N, l);
      } else {
        const [dx, dy] = NUDGES[k];
        a = { x: snap4(s.x + dx), y: snap4(s.y + dy), dir: s.dir, size };
      }
      const orbit = orbitOf(a, sym, N);
      if (orbit.length > 4 && k >= 7) break;
      if (pk.bodies.length + orbit.length > ctx.target + (orbit.length > 1 ? 1 : 0)) continue;
      const m = pk.mark();
      let placed = 0;
      for (const o of orbit) {
        if (pk.tryAdd(pk.makeBody(SIZE_KIND[size], o.x, o.y, o.dir))) placed++;
        else if (strict) break;
      }
      if (placed === orbit.length || (!strict && placed > 0)) return placed;
      pk.rollback(m);
    }
  }
  return 0;
}

function placeFill(ctx: LayoutCtx, plan: PatternPlan): void {
  const f = plan.fill;
  if (!f) return;
  const { rng, N, pk } = ctx;
  const c = N / 2;
  const pts: [number, number, number][] = [];
  for (let y = f.step / 2; y < N; y += f.step) {
    for (let x = f.step / 2; x < N; x += f.step) {
      if (f.mask && !f.mask(x, y)) continue;
      const key = f.outsideIn ? -Math.max(Math.abs(x - c), Math.abs(y - c)) + rng.range(0, 1.2) : rng.next();
      pts.push([x, y, key]);
    }
  }
  pts.sort((a, b) => a[2] - b[2]);
  const sizeOrder = (Object.keys(f.sizes) as SizeClass[]).filter((s) => (f.sizes[s] ?? 0) > 0);
  if (!sizeOrder.length) return;
  for (const [x, y] of pts) {
    if (pk.bodies.length >= ctx.target) break;
    if (!rng.chance(f.density)) continue;
    let a = f.field(x, y);
    if (f.jitter > 0 && rng.chance(f.jitter)) a += (rng.chance(0.5) ? 1 : -1) * (Math.PI / 4);
    const dir = ((((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8) as Dir);
    const first = sizeOrder[rng.weighted(sizeOrder.map((s) => f.sizes[s]!))];
    const tries: SizeClass[] = [first, ...(['L', 'M', 'S'] as SizeClass[]).filter((s) => s !== first && sizeOrder.includes(s))];
    for (const size of tries) {
      if (placeOrbit(ctx, { x, y, dir, size }, plan.sym, plan.strict || !pk.zones.length, 3, !!plan.lanes) > 0) break;
    }
  }
}

/** Car parks first: footprint touching an edge, exit facing into the lot, exit zone reserved. */
function placeCarParks(ctx: LayoutCtx, count: number, maxOcc: number, kindsFor: () => VehicleKind): CarParkDef[] {
  const { rng, pk, N } = ctx;
  const parks: CarParkDef[] = [];
  const occKinds: VehicleKind[][] = [];
  for (let k = 0; k < count; k++) {
    let done = false;
    for (let attempt = 0; attempt < 30 && !done; attempt++) {
      const w = rng.pick([1.5, 1.75, 2]);
      const h = rng.pick([1.5, 1.75, 2]);
      // Which edge it touches, and where along it.
      const edge = rng.int(0, 3);
      const t = rng.range(0.12, 0.88);
      let cx: number;
      let cy: number;
      // Centre on the 0.25 grid (the codec stores quarter units), hugging its edge.
      const lo = (half: number) => Math.ceil(half * 4 - 1e-9) / 4;
      const hi = (half: number) => Math.floor((N - half) * 4 + 1e-9) / 4;
      if (edge === 0 || edge === 2) {
        cx = Math.max(lo(w / 2), Math.min(hi(w / 2), snap4(t * N)));
        cy = edge === 0 ? lo(h / 2) : hi(h / 2);
      } else {
        cy = Math.max(lo(h / 2), Math.min(hi(h / 2), snap4(t * N)));
        cx = edge === 3 ? lo(w / 2) : hi(w / 2);
      }
      // Exit faces into the lot or along the edge (never into the kerb).
      const inward: Dir = ([4, 6, 0, 2] as Dir[])[edge];
      const along: Dir[] = edge === 0 || edge === 2 ? [2, 6] : [0, 4];
      const dir: Dir = rng.chance(0.55) ? inward : rng.pick(along);
      const n = rng.int(2, Math.max(2, Math.min(4, maxOcc)));
      const kinds = Array.from({ length: n }, kindsFor);
      const maxLen = Math.max(...kinds.map((kk) => KIND_SPECS[kk].length));
      const cp = aabbOBB(cx, cy, w, h);
      // Exit zone in front of the exit side.
      const depth = maxLen + 0.12;
      const zw = Math.max(1.05, dir === 0 || dir === 4 ? w : h);
      let zx = cx;
      let zy = cy;
      if (dir === 0) zy = cy - h / 2 - depth / 2;
      if (dir === 4) zy = cy + h / 2 + depth / 2;
      if (dir === 2) zx = cx + w / 2 + depth / 2;
      if (dir === 6) zx = cx - w / 2 - depth / 2;
      const zone = dir === 0 || dir === 4 ? aabbOBB(zx, zy, zw, depth) : aabbOBB(zx, zy, depth, zw);
      if (!obbInsideRect(zone, 0, 0, N, N)) continue;
      // Keep car parks apart from each other.
      if (pk.zones.some((z) => obbOverlap(inflate(z.cp, 0.6), inflate(cp, 0.6)) || obbOverlap(inflate(z.zone, 0.2), cp) || obbOverlap(z.cp, inflate(zone, 0.2)) || obbOverlap(z.zone, zone))) continue;
      const park = parks.length;
      const m = pk.mark();
      pk.zones.push({ park, cp, zone });
      let ok = true;
      const ids: number[] = [];
      for (const kind of kinds) {
        const len = KIND_SPECS[kind].length;
        // Rear just outside the exit, centre on the 0.25 grid.
        const up = (v: number) => Math.ceil(v * 4 - 1e-9) / 4;
        const down = (v: number) => Math.floor(v * 4 + 1e-9) / 4;
        let x = cx;
        let y = cy;
        if (dir === 0) y = down(cy - h / 2 - len / 2 - 0.06);
        if (dir === 4) y = up(cy + h / 2 + len / 2 + 0.06);
        if (dir === 2) x = up(cx + w / 2 + len / 2 + 0.06);
        if (dir === 6) x = down(cx - w / 2 - len / 2 - 0.06);
        const b = pk.makeBody(kind, x, y, dir, park);
        if (!pk.tryAdd(b)) {
          ok = false;
          break;
        }
        ids.push(pk.bodies.length - 1);
      }
      if (!ok) {
        pk.rollback(m);
        pk.zones.pop();
        continue;
      }
      parks.push({ x: cx, y: cy, w, h, dir, slots: ids });
      occKinds.push(kinds);
      done = true;
    }
  }
  return parks;
}

// ───────────────────────────── bitsets ─────────────────────────────

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Transitive prerequisites per vehicle as bitsets (deps must be acyclic). */
function ancestorSets(deps: readonly (readonly number[])[]): Uint32Array[] {
  const n = deps.length;
  const words = Math.max(1, Math.ceil(n / 32));
  const anc: (Uint32Array | null)[] = new Array(n).fill(null);
  const visit = (v: number): Uint32Array => {
    const hit = anc[v];
    if (hit) return hit;
    const a = new Uint32Array(words);
    anc[v] = a; // (acyclic, so no re-entry)
    for (const d of deps[v]) {
      a[d >>> 5] |= 1 << (d & 31);
      const ad = visit(d);
      for (let w = 0; w < words; w++) a[w] |= ad[w];
    }
    return a;
  };
  for (let v = 0; v < n; v++) visit(v);
  return anc as Uint32Array[];
}

function bitCount(a: Uint32Array): number {
  let c = 0;
  for (let w = 0; w < a.length; w++) c += popcount(a[w]);
  return c;
}

const hasBit = (a: Uint32Array, i: number) => (a[i >>> 5] & (1 << (i & 31))) !== 0;

// ───────────────────────────── line building ─────────────────────────────

interface LineSpec {
  n: number;
  seats: number[];
  /** Emergency colour per vehicle, else -1. */
  special: number[];
  deps: number[][];
  anc: Uint32Array[];
  /** Fixed colours (rare colours), else -1. */
  preColor: number[];
  /** Auto-assigned colours are 0..common-1. */
  common: number;
  ncol: number;
  bays: number;
  L: number;
  mode: 'single' | 'free' | 'lights';
  window: number;
  fireLimit: number;
  medicLimit: number;
  cap: number;
  carry: number;
  dig: number;
  strict: number;
  interleave: number;
  hold: number;
  sizeMix: number;
  merge: number;
  /** Per vehicle: share of the line after which its emergency group is due (emergency only). */
  due: number[];
}

interface LineResult {
  order: number[];
  colors: number[];
  lines: number[][];
}

class LineBuilder {
  private readonly disp: Uint8Array;
  private readonly dmask: Uint32Array;
  private readonly color: Int16Array;
  private readonly left: Int16Array;
  private open: number[] = [];
  private readonly lines: number[][];
  private readonly lqi: number[];
  private readonly done: boolean[];
  private active = 0;
  private since = 0;
  private moves = 0;
  private hist: number[][] = [];
  private order: number[] = [];
  private pending: number[] = [];
  private readonly seatsBy: number[];
  /** Planned seat sizes per colour (bit mask): low sizeMix keeps each colour to its home sizes. */
  private readonly home: number[];
  private lastRun = -1;
  private readonly groupRem: number[];
  private readonly groupColor: number[];
  private readonly lastGroupEnd: number[];
  private readonly groupStarted: Uint8Array;
  private readonly avoid: Int32Array;
  private readonly last: number[];
  private emitted = 0;
  private readonly total: number;
  private carryTarget = 0;
  private readonly share: number;
  private failed = false;

  constructor(
    private readonly s: LineSpec,
    private readonly rng: Rng,
  ) {
    const n = s.n;
    this.disp = new Uint8Array(n);
    this.dmask = new Uint32Array(Math.max(1, Math.ceil(n / 32)));
    this.color = new Int16Array(n).fill(-1);
    this.left = new Int16Array(n);
    for (let v = 0; v < n; v++) {
      this.left[v] = s.seats[v];
      if (s.special[v] >= 0) this.color[v] = s.special[v];
      else if (s.preColor[v] >= 0) this.color[v] = s.preColor[v];
    }
    this.lines = Array.from({ length: s.L }, () => []);
    this.lqi = new Array(s.L).fill(0);
    this.done = new Array(s.L).fill(false);
    this.seatsBy = new Array(s.ncol).fill(0);
    let tot = 0;
    let commonSeats = 0;
    for (let v = 0; v < n; v++) {
      tot += s.seats[v];
      if (s.special[v] < 0 && s.preColor[v] < 0) commonSeats += s.seats[v];
      if (s.preColor[v] >= 0) this.seatsBy[s.preColor[v]] += s.seats[v];
    }
    this.total = tot;
    this.share = commonSeats / Math.max(1, s.common);
    this.home = planHomeSizes(s, rng);
    this.groupRem = new Array(s.L).fill(0);
    this.groupColor = new Array(s.L).fill(-1);
    this.lastGroupEnd = new Array(s.L).fill(-1000);
    this.groupStarted = new Uint8Array(n);
    this.avoid = new Int32Array(n);
    this.last = new Array(s.L).fill(-1);
  }

  run(): LineResult | null {
    const { n, bays } = this.s;
    this.hist.push(this.lqi.slice());
    this.burst();
    while (this.order.length < n && !this.failed) {
      const v = this.nextVehicle();
      if (v < 0) return null;
      if (this.color[v] < 0) this.color[v] = this.blockerColor(v);
      const bursting = this.wouldBoard(this.color[v]);
      if (!bursting && this.open.length > bays - 2) return null;
      if (this.open.length > bays - 1) return null;
      this.dispatch(v);
      this.burst();
      if (this.failed) return null;
      if (this.order.length < n && this.open.length > bays - 1) return null;
      this.hist.push(this.lqi.slice());
    }
    if (this.failed || this.open.length) return null;
    for (let l = 0; l < this.s.L; l++) if (this.lqi[l] !== this.lines[l].length) return null;
    // Every colour in use.
    const used = new Array(this.s.ncol).fill(false);
    for (let v = 0; v < n; v++) if (this.color[v] >= 0 && this.color[v] < this.s.ncol) used[this.color[v]] = true;
    if (used.some((u) => !u)) return null;
    return { order: this.order, colors: Array.from(this.color), lines: this.lines };
  }

  // ── state helpers ──

  private movable(v: number): boolean {
    if (this.disp[v]) return false;
    for (const d of this.s.deps[v]) if (!this.disp[d]) return false;
    return true;
  }

  private digSize(v: number): number {
    const a = this.s.anc[v];
    let c = 0;
    for (let w = 0; w < a.length; w++) c += popcount(a[w] & ~this.dmask[w]);
    return c;
  }

  private boardable(c: number): boolean {
    for (const v of this.open) if (this.color[v] === c) return true;
    return false;
  }

  /** Colour of line l's decided-but-unboarded front, or -1. */
  private front(l: number): number {
    return this.lqi[l] < this.lines[l].length ? this.lines[l][this.lqi[l]] : -1;
  }

  /** A dispatch of colour c would board someone at once. */
  private wouldBoard(c: number): boolean {
    if (this.s.mode === 'lights') return this.front(this.active) === c;
    for (let l = 0; l < this.s.L; l++) if (this.front(l) === c) return true;
    return false;
  }

  private demanded(c: number, exceptLine = -1): number {
    let k = 0;
    for (let l = 0; l < this.s.L; l++) if (l !== exceptLine && this.front(l) === c) k++;
    return k;
  }

  private unclaimed(c: number, l: number): number {
    let seats = 0;
    for (const v of this.open) if (this.color[v] === c) seats += this.left[v];
    return seats - this.demanded(c, l);
  }

  private dispatch(v: number): void {
    this.disp[v] = 1;
    this.dmask[v >>> 5] |= 1 << (v & 31);
    this.order.push(v);
    this.open.push(v);
    this.moves++;
    const k = this.pending.indexOf(v);
    if (k >= 0) this.pending.splice(k, 1);
    // A different number of free bays now: a fresh carry target for this burst.
    const maxCarry = Math.floor(this.s.carry * this.s.cap + 0.5);
    this.carryTarget = this.rng.int(0, Math.max(0, maxCarry));
  }

  private board(l: number, c: number): void {
    for (let i = 0; i < this.open.length; i++) {
      const v = this.open[i];
      if (this.color[v] !== c) continue;
      this.left[v]--;
      if (this.left[v] === 0) this.open.splice(i, 1);
      this.lqi[l]++;
      this.emitted++;
      this.last[l] = c;
      if (c < NORMAL_COLORS) this.lastRun = c;
      return;
    }
    this.failed = true;
  }

  private burst(): void {
    const { L, mode } = this.s;
    if (mode === 'lights') {
      if (this.done[this.active] && !this.advance()) return;
      for (let guard = 0; guard < 100000; guard++) {
        if (this.failed) return;
        if (this.done[this.active]) {
          if (!this.advance()) return;
          continue;
        }
        if (this.lqi[this.active] >= this.lines[this.active].length) {
          this.decide(this.active);
          if (this.failed) return;
          if (this.done[this.active]) continue;
        }
        const c = this.front(this.active);
        if (!this.boardable(c)) return;
        this.board(this.active, c);
        this.since++;
        if (this.since >= SWITCH_EVERY) this.advance();
      }
      return;
    }
    for (let guard = 0; guard < 100000; guard++) {
      let progressed = false;
      for (let l = 0; l < L; l++) {
        if (this.failed) return;
        if (this.done[l]) continue;
        if (this.lqi[l] >= this.lines[l].length) {
          this.decide(l);
          if (this.failed) return;
          if (this.done[l]) continue;
        }
        const c = this.front(l);
        if (this.boardable(c)) {
          this.board(l, c);
          progressed = true;
          break;
        }
      }
      if (!progressed) return;
    }
  }

  private advance(): boolean {
    const L = this.s.L;
    for (let k = 1; k <= L; k++) {
      const nl = (this.active + k) % L;
      if (!this.done[nl]) {
        this.active = nl;
        this.since = 0;
        return true;
      }
    }
    return false;
  }

  private push(l: number, c: number): void {
    this.lines[l].push(c);
  }

  // ── decisions ──

  private decide(l: number): void {
    const s = this.s;
    if (this.groupRem[l] > 0) {
      this.groupRem[l]--;
      this.push(l, this.groupColor[l]);
      return;
    }
    const endPhase = this.order.length === s.n;
    const conts = this.continueColors(l);
    if (endPhase) {
      if (!conts.length) {
        this.done[l] = true;
        return;
      }
      if (s.L > 1 && this.otherLineOpen(l) && this.lines[l].length > this.meanLen() + 2 && this.rng.chance(0.6)) {
        this.done[l] = true;
        return;
      }
      this.push(l, this.pickContinue(l, conts));
      return;
    }
    // An emergency vehicle waiting in a bay: start its group as soon as the rules allow.
    for (const v of this.open) {
      if (s.special[v] < 0 || this.groupStarted[v] || this.left[v] !== s.seats[v]) continue;
      if (this.canStartGroup(l, v, true)) {
        this.startGroup(l, v);
        return;
      }
    }
    const wantStop = this.wantStop(l, conts.length > 0);
    if ((wantStop || !conts.length) && this.tryStop(l)) return;
    if (conts.length) {
      this.push(l, this.pickContinue(l, conts));
      return;
    }
    if (this.tryStop(l, true)) return;
    this.failed = true;
  }

  private meanLen(): number {
    let t = 0;
    for (const q of this.lines) t += q.length;
    return t / this.lines.length;
  }

  private otherLineOpen(l: number): boolean {
    for (let k = 0; k < this.s.L; k++) if (k !== l && !this.done[k]) return true;
    return false;
  }

  private continueColors(l: number): number[] {
    const out: number[] = [];
    for (const v of this.open) {
      const c = this.color[v];
      if (this.s.special[v] >= 0 || out.includes(c)) continue;
      if (this.unclaimed(c, l) > 0) out.push(c);
    }
    return out;
  }

  /**
   * Colour for a continuing passenger. Low interleave keeps runs contiguous (a bus's
   * passengers together, so seats can be counted); high interleave mixes the waiting buses.
   */
  private pickContinue(l: number, conts: number[]): number {
    const { interleave, hold } = this.s;
    const stick = 1 - 0.85 * interleave;
    if (this.last[l] >= 0 && conts.includes(this.last[l]) && this.rng.chance(stick)) return this.last[l];
    if (this.rng.chance(1 - interleave * 0.7)) {
      // Next run: the newest (hold) or the oldest bus that still has a free seat for us.
      const list = this.open.filter((v) => this.s.special[v] < 0 && conts.includes(this.color[v]));
      const v = this.rng.chance(hold) ? list[list.length - 1] : list[0];
      return this.color[v];
    }
    return this.rng.pick(conts);
  }

  private wantStop(l: number, canContinue: boolean): boolean {
    const { cap, carry, L } = this.s;
    if (!this.open.length) return true;
    if (!canContinue) return true;
    if (this.open.length > cap) return false;
    if (this.open.length > this.carryTarget && !(L > 1 && this.s.mode === 'free')) return false;
    let p = this.open.length > this.carryTarget ? 0 : 0.35 + 0.45 * carry;
    if (L > 1 && this.s.mode === 'free') {
      // Keep the three lines about the same length: a line ahead of the shortest one waits.
      let shortest = Infinity;
      for (let k = 0; k < L; k++) if (k !== l && !this.done[k]) shortest = Math.min(shortest, this.lines[k].length);
      const lead = this.lines[l].length - (shortest === Infinity ? this.lines[l].length : shortest);
      if (lead > 4) p = Math.max(p, 0.9);
      else if (lead < -4) p *= 0.4;
    }
    return this.rng.chance(p);
  }

  /** Spacing, light-cycle and budget checks for an emergency group of vehicle v starting now in line l. */
  private canStartGroup(l: number, v: number, nowOpen: boolean): boolean {
    const s = this.s;
    const size = s.seats[v];
    const start = this.lines[l].length;
    if (start < this.lastGroupEnd[l] + EMERGENCY_GAP + 1) return false;
    if (s.mode === 'lights' && this.since + size > SWITCH_EVERY) return false;
    const limit = s.special[v] === FIRE_COLOR ? s.fireLimit : s.medicLimit;
    // When does its clock start? The first recorded pause where the group was in view.
    let trig = this.moves;
    for (let k = 0; k < this.hist.length; k++) {
      if (start - this.hist[k][l] < s.window) {
        trig = k;
        break;
      }
    }
    if (nowOpen) return this.moves - trig <= limit;
    const a = this.digSize(v);
    if (this.open.length + a > s.bays - 1) return false;
    if (a + this.pendingDigs() > s.cap) return false;
    return this.moves + a + 1 - trig <= limit;
  }

  private pendingDigs(): number {
    let t = 0;
    for (const p of this.pending) t += this.digSize(p);
    return t;
  }

  private startGroup(l: number, v: number): void {
    const size = this.s.seats[v];
    const start = this.lines[l].length;
    this.groupStarted[v] = 1;
    this.lastGroupEnd[l] = start + size - 1;
    this.groupColor[l] = this.s.special[v];
    this.groupRem[l] = size - 1;
    this.push(l, this.s.special[v]);
  }

  private tryStop(l: number, force = false): boolean {
    const s = this.s;
    // Emergency stop: the group goes to the front now and its vehicle is dug out next.
    const progress = this.emitted / Math.max(1, this.total);
    let ordinaryLeft = 0;
    for (let v = 0; v < s.n; v++) if (!this.disp[v] && s.special[v] < 0) ordinaryLeft += s.seats[v];
    const waiting: number[] = [];
    for (let v = 0; v < s.n; v++) if (!this.disp[v] && s.special[v] >= 0 && !this.groupStarted[v]) waiting.push(v);
    if (waiting.length) {
      const urgent = ordinaryLeft < 30 * waiting.length + 20;
      const due = waiting.filter((v) => progress >= s.due[v] || urgent);
      if (due.length && (urgent || this.rng.chance(0.8))) {
        due.sort((a, b) => this.digSize(a) - this.digSize(b));
        for (const v of due) {
          if (!this.canStartGroup(l, v, false)) continue;
          this.startGroup(l, v);
          this.pending.unshift(v);
          return true;
        }
      }
    }
    // Reuse a target another line is already waiting for (multi-line).
    if (s.L > 1 && this.pending.length && this.rng.chance(0.45)) {
      const opts = this.pending.filter((t) => s.special[t] < 0 && this.color[t] >= 0 && !this.boardable(this.color[t]) && this.demanded(this.color[t], l) < s.seats[t] - 1);
      if (opts.length) {
        const t = this.rng.pick(opts);
        this.push(l, this.color[t]);
        return true;
      }
    }
    // A new target (sometimes repeating the colour just served, for a longer run).
    const capLeft = Math.max(0, s.cap - this.open.length - this.pendingDigs());
    const cands: number[] = [];
    const weights: number[] = [];
    const early = this.moves < 3;
    let mergeTo = -1;
    const lr = this.lastRun;
    if (lr >= 0 && lr < s.common && !this.boardable(lr) && this.demanded(lr) === 0 && this.rng.chance(s.merge)) {
      // Only if some fresh vehicle of a fitting size could take it.
      mergeTo = lr;
    }
    for (let v = 0; v < s.n; v++) {
      if (this.disp[v] || s.special[v] >= 0 || this.pending.includes(v)) continue;
      const pre = this.color[v];
      if (pre >= 0 && (this.boardable(pre) || this.demanded(pre) > 0)) continue;
      if (mergeTo >= 0) {
        if (pre >= 0 && pre !== mergeTo) continue;
        if (pre < 0 && !(this.home[mergeTo] & (1 << (s.seats[v] >> 1))) && !this.rng.chance(s.sizeMix)) continue;
      }
      const a = this.digSize(v);
      if (a > capLeft && !(force && a === 0)) continue;
      // An undispatched emergency vehicle in the way must be able to start its group soon.
      if (a > 0 && waiting.length && waiting.some((e) => hasBit(s.anc[v], e))) {
        let canSpace = false;
        for (let k = 0; k < s.L; k++) if (this.lines[k].length >= this.lastGroupEnd[k] + EMERGENCY_GAP - 4) canSpace = true;
        if (!canSpace) continue;
      }
      // Shallow targets dominate when `dig` is low, buried ones when it is high.
      const shy = 1 + (1 - s.dig) * 2.5 * a;
      let w = (1 + 4 * s.dig * a) / (shy * shy);
      if (early) w = 1 / (1 + a * (1.5 - s.dig));
      if (pre >= 0) w *= 1.5;
      cands.push(v);
      weights.push(w);
    }
    if (!cands.length && mergeTo >= 0) {
      this.lastRun = -1;
      const r = this.tryStop(l, force);
      this.lastRun = lr;
      return r;
    }
    if (!cands.length) return false;
    const t = cands[this.rng.weighted(weights)];
    let f = this.color[t];
    if (f < 0) {
      f = mergeTo >= 0 ? mergeTo : this.targetColor(t);
      if (f < 0) return false;
      this.color[t] = f;
      this.seatsBy[f] += s.seats[t];
    }
    this.push(l, f);
    this.pending.push(t);
    // Anyone free right now should not turn out to be this colour (no shortcut).
    for (let v = 0; v < s.n; v++) if (v !== t && this.color[v] < 0 && this.movable(v)) this.avoid[v] |= 1 << f;
    return true;
  }

  private unusedCommon(): number[] {
    const out: number[] = [];
    for (let c = 0; c < this.s.common; c++) if (this.seatsBy[c] === 0) out.push(c);
    return out;
  }

  private unassignedOrdinary(): number {
    let k = 0;
    for (let v = 0; v < this.s.n; v++) if (this.color[v] < 0) k++;
    return k;
  }

  private colorWeights(v: number, exclude: (c: number) => boolean): number[] {
    const s = this.s;
    const w: number[] = [];
    const unused = this.unusedCommon();
    const force = unused.length > 0 && this.unassignedOrdinary() <= unused.length + 1;
    for (let c = 0; c < s.common; c++) {
      if (exclude(c) || (force && !unused.includes(c))) {
        w.push(0);
        continue;
      }
      let x = Math.max(0.05, (this.share - this.seatsBy[c]) / Math.max(1, this.share));
      x *= x;
      if (this.avoid[v] & (1 << c)) x *= Math.max(0.02, 1 - s.strict);
      // Size affinity: low sizeMix keeps each colour to its planned sizes.
      const bit = 1 << (s.seats[v] >> 1);
      if (!(this.home[c] & bit)) x *= Math.max(0.001, s.sizeMix * s.sizeMix);
      if (this.seatsBy[c] === 0) x *= 1.5;
      w.push(x);
    }
    return w;
  }

  private targetColor(t: number): number {
    const w = this.colorWeights(t, (c) => this.boardable(c) || this.demanded(c) > 0);
    if (!w.some((x) => x > 0)) return -1;
    return this.rng.weighted(w);
  }

  private blockerColor(v: number): number {
    let w = this.colorWeights(v, (c) => this.wouldBoard(c) || this.demanded(c) > 0);
    if (!w.some((x) => x > 0)) w = this.colorWeights(v, () => false);
    if (!w.some((x) => x > 0)) w = new Array(this.s.common).fill(1);
    const c = this.rng.weighted(w);
    this.seatsBy[c] += this.s.seats[v];
    return c;
  }

  private nextVehicle(): number {
    const s = this.s;
    while (this.pending.length && this.disp[this.pending[0]]) this.pending.shift();
    if (!this.pending.length) {
      // Nobody is waiting for anything (lines finished early): send any free vehicle.
      const free: number[] = [];
      for (let v = 0; v < s.n; v++) if (this.movable(v)) free.push(v);
      return free.length ? this.rng.pick(free) : -1;
    }
    const t = this.pending[0];
    const a = s.anc[t];
    const ready: number[] = [];
    for (let v = 0; v < s.n; v++) if (hasBit(a, v) && this.movable(v)) ready.push(v);
    if (ready.length) return this.rng.pick(ready);
    return this.movable(t) ? t : -1;
  }
}

/**
 * Home seat sizes per common colour: colours are shared out between the seat sizes in use in
 * proportion to their seat totals (largest remainder), so with sizeMix low every colour's
 * buses have one size and every colour carries about the same number of passengers.
 */
function planHomeSizes(s: LineSpec, rng: Rng): number[] {
  const totals = new Map<number, number>();
  for (let v = 0; v < s.n; v++) {
    if (s.special[v] >= 0 || s.preColor[v] >= 0) continue;
    totals.set(s.seats[v], (totals.get(s.seats[v]) ?? 0) + s.seats[v]);
  }
  const sizes = [...totals.keys()].sort((a, b) => totals.get(b)! - totals.get(a)!);
  const home = new Array<number>(s.ncol).fill(0);
  if (!sizes.length || s.common <= 0) return home.map(() => ~0);
  const all = sizes.reduce((m, z) => m | (1 << (z >> 1)), 0);
  if (s.common < sizes.length) {
    // Too few colours to keep every size apart: pair sizes up round-robin.
    sizes.forEach((z, i) => (home[i % s.common] |= 1 << (z >> 1)));
  } else {
    const sum = sizes.reduce((a, z) => a + totals.get(z)!, 0);
    const want = sizes.map((z) => (totals.get(z)! / sum) * s.common);
    const got = want.map((w) => Math.max(1, Math.floor(w)));
    while (got.reduce((a, b) => a + b, 0) > s.common) {
      const i = got.indexOf(Math.max(...got));
      got[i]--;
    }
    while (got.reduce((a, b) => a + b, 0) < s.common) {
      let best = 0;
      for (let i = 1; i < got.length; i++) if (want[i] - got[i] > want[best] - got[best]) best = i;
      got[best]++;
    }
    const order = rng.shuffle(Array.from({ length: s.common }, (_, c) => c));
    let k = 0;
    sizes.forEach((z, i) => {
      for (let j = 0; j < got[i]; j++) home[order[k++]] |= 1 << (z >> 1);
    });
  }
  // Rare colours (pre-assigned) accept anything.
  for (let c = s.common; c < s.ncol; c++) home[c] = all;
  return home;
}

/** Order-independent comparison of two variants' lines (single or multi-line). */
export function variantLineDifference(a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number {
  const SEP = 99;
  const fa: number[] = [];
  const fb: number[] = [];
  a.forEach((q, i) => {
    if (i) fa.push(SEP);
    fa.push(...q);
  });
  b.forEach((q, i) => {
    if (i) fb.push(SEP);
    fb.push(...q);
  });
  return lineDifference(fa, fb);
}

// ───────────────────────────── the generator ─────────────────────────────

function pickKind(rng: Rng, p: GenParams, size: SizeClass): VehicleKind {
  if (size === 'L') {
    const wc = p.kinds.city ?? 1;
    const wd = p.kinds.double ?? 0;
    if (wd > 0 && rng.chance(wd / (wc + wd))) return 'double';
    return 'city';
  }
  return SIZE_KIND[size];
}

function tryGenerate(p: GenParams, seed: number, id: string, relax: number): GenResult | null {
  const rng = new Rng(seed);
  const N = Math.max(4, Math.round(Math.min(p.lotW, p.lotH)));
  const bays = Math.max(1, Math.round(p.bays));
  const multi = p.multiLine ?? null;
  let nFire = clampInt(p.fires ?? 0, 0, 3);
  let nAmb = clampInt(p.ambulances ?? 0, 0, 3);
  let nParks = clampInt(p.carParks ?? 0, 0, 2);
  let nKeys = clampInt(p.keys ?? 0, 0, 3);
  if (relax >= 2) {
    // Last resort: keep every feature's presence but drop extras.
    nFire = Math.min(nFire, 1);
    nAmb = Math.min(nAmb, 1);
    nParks = Math.min(nParks, 1);
    nKeys = Math.min(nKeys, 1);
  }
  const medicMoves = Math.max(1, Math.round(p.medicMoves ?? 6));
  const fireMoves = Math.max(2, Math.round(p.fireMoves ?? 7));
  const pool = patternsForLot(N);
  let pattern: PatternName = p.pattern && (PATTERN_NAMES as readonly string[]).includes(p.pattern) ? p.pattern : pool[seed % pool.length];
  if (relax >= 1) pattern = pool[(pool.indexOf(pattern) + 1 + (seed % (pool.length - 1))) % pool.length];
  // Room for every requested special vehicle plus a few ordinary ones.
  const target = Math.max(4 + nFire + nAmb + 4 * nParks + nKeys, Math.round(p.vehicles));
  const pk = new Packer(N, N);
  const sizes = sizeMap(p);
  const ctx: LayoutCtx = { p, rng, pk, N, target, sizes };

  // 1. Car parks.
  const occupantKind = (): VehicleKind => {
    const opts: SizeClass[] = (['S', 'M', 'L'] as SizeClass[]).filter((s) => sizes[s] === s);
    return pickKind(rng, p, opts.length ? rng.pick(opts) : 'S');
  };
  const parks = nParks ? placeCarParks(ctx, nParks, clampInt(p.parkSize ?? 3, 2, 4), occupantKind) : [];
  if (parks.length < nParks) return null;

  // 2. Pattern structure and fill.
  const plan = buildPattern(pattern, N, rng);
  // A car park breaks the symmetry anyway: let orbits place partially around it.
  const strict = plan.strict && !parks.length;
  for (const s of plan.slots) {
    if (pk.bodies.length >= target) break;
    placeOrbit(ctx, s, plan.sym, strict, plan.strict || plan.lanes ? NUDGES.length : 5, !!plan.lanes);
  }
  placeFill(ctx, parks.length ? { ...plan, strict } : plan);
  const n = pk.bodies.length;
  const minCount = Math.min(target, Math.max(3, Math.round(N * N * 0.12)));
  if (n < minCount) return null;

  // Static graph helpers.
  const ancOf = () => ancestorSets(pk.blockedBy);
  let anc = ancOf();
  const depth = (v: number) => bitCount(anc[v]);

  // 3. Emergency vehicles: fire engines on bus-length spots, ambulances on midibus spots.
  const maxDig = (kind: 'fire' | 'ambulance') => Math.max(0, Math.min(3, (kind === 'fire' ? fireMoves - 2 : medicMoves - 2)));
  const isPark = (v: number) => pk.bodies[v].park >= 0;
  const swapKind = (kind: 'fire' | 'ambulance', count: number): boolean => {
    const from: VehicleKind = kind === 'fire' ? 'city' : 'midi';
    const cands = rng.shuffle(pk.bodies.map((_, v) => v).filter((v) => pk.bodies[v].kind === from && !isPark(v) && depth(v) <= maxDig(kind)));
    // Prefer some that are free and some that are buried a little.
    cands.sort((a, b) => depth(a) - depth(b) + rng.range(-1.5, 1.5));
    let got = 0;
    for (const v of cands) {
      if (got >= count) break;
      const b = pk.bodies[v];
      if (pk.replace(v, pk.makeBody(kind, b.x, b.y, b.dir))) {
        got++;
        anc = ancOf();
      }
    }
    // Not enough of the base kind? Try the other ordinary sizes in place.
    if (got < count) {
      const alt = rng.shuffle(pk.bodies.map((_, v) => v).filter((v) => !isPark(v) && ORDINARY_KINDS.includes(pk.bodies[v].kind) && depth(v) <= maxDig(kind)));
      for (const v of alt) {
        if (got >= count) break;
        const b = pk.bodies[v];
        if (pk.replace(v, pk.makeBody(kind, b.x, b.y, b.dir))) {
          got++;
          anc = ancOf();
        }
      }
    }
    return got >= count;
  };
  if (nFire && !swapKind('fire', nFire)) return null;
  if (nAmb && !swapKind('ambulance', nAmb)) return null;

  // 4. Double-deckers (same footprint as a city bus).
  const wd = p.kinds.double ?? 0;
  if (wd > 0) {
    const wc = p.kinds.city ?? 1;
    for (const b of pk.bodies) if (b.kind === 'city' && b.park < 0 && rng.chance(wd / (wc + wd))) b.kind = 'double';
    // Always at least one where double-deckers are on (their debut level must show one).
    if (!pk.bodies.some((b) => b.kind === 'double')) {
      const city = pk.bodies.filter((b) => b.kind === 'city' && b.park < 0);
      if (city.length) rng.pick(city).kind = 'double';
      else if (wd >= 1) return null;
    }
  }

  const kinds = pk.bodies.map((b) => b.kind);
  const special = kinds.map((k) => (k === 'fire' ? FIRE_COLOR : k === 'ambulance' ? MEDIC_COLOR : -1));
  const ordinary = (v: number) => special[v] < 0;

  // 5. Key/lock pairs.
  const deps: number[][] = pk.blockedBy.map((l) => l.slice());
  for (const cp of parks) for (let k = 1; k < cp.slots.length; k++) deps[cp.slots[k]].push(cp.slots[k - 1]);
  const keyOf: number[] = [];
  const lockOf: number[] = [];
  if (nKeys) {
    for (let pair = 0; pair < nKeys; pair++) {
      const a = ancestorSets(deps);
      const used = new Set([...keyOf, ...lockOf]);
      const locks = rng
        .shuffle(pk.bodies.map((_, v) => v).filter((v) => ordinary(v) && !isPark(v) && !used.has(v) && kinds[v] !== 'double' && bitCount(a[v]) <= 1))
        .slice(0, 12);
      let done = false;
      for (const lock of locks) {
        const keys = rng.shuffle(
          pk.bodies
            .map((_, v) => v)
            .filter((v) => v !== lock && ordinary(v) && !isPark(v) && !used.has(v) && !hasBit(a[v], lock) && bitCount(a[v]) <= 4),
        );
        keys.sort((x, y) => Math.abs(bitCount(a[x]) - 2) - Math.abs(bitCount(a[y]) - 2) + rng.range(-1, 1));
        const key = keys[0];
        if (key === undefined) continue;
        deps[lock].push(key);
        keyOf.push(key);
        lockOf.push(lock);
        done = true;
        break;
      }
      if (!done) return null;
    }
  }
  if (hasCycleLists(deps)) return null;
  const ancD = ancestorSets(deps);
  // Initial freedom: how many could be sent right now (on the lot, path clear, unlocked).
  const slotOfPark = new Map<number, number>();
  parks.forEach((cp) => cp.slots.forEach((v, i) => slotOfPark.set(v, i)));
  let free = 0;
  for (let v = 0; v < n; v++) if (deps[v].length === 0 && (slotOfPark.get(v) ?? 0) === 0) free++;
  if (relax < 2 && free < Math.min(Math.round(p.minFree ?? 0), Math.floor(n * 0.6))) return null;

  // 6. Mystery buses: blocked 4/6/8 seaters that are not keys or locks.
  const mysterySet = new Set<number>();
  const nm = Math.max(0, Math.round(p.mystery));
  if (nm) {
    const cands = rng.shuffle(
      pk.bodies
        .map((_, v) => v)
        .filter((v) => ordinary(v) && kinds[v] !== 'double' && pk.blockedBy[v].length > 0 && !keyOf.includes(v) && !lockOf.includes(v)),
    );
    for (const v of cands.slice(0, nm)) mysterySet.add(v);
  }

  // 7. Lines for each variant.
  const seats = kinds.map((k) => KIND_SPECS[k].seats);
  const ordCount = special.filter((c) => c < 0).length;
  const ncol = Math.max(1, Math.min(Math.round(p.colors), NORMAL_COLORS, ordCount));
  const rareWanted = ncol >= 6 && ordCount >= 24 ? clampInt(p.rareColors ?? 0, 0, 3) : 0;
  const L = multi ? 3 : 1;
  const mode: LineSpec['mode'] = multi ?? 'single';
  const capRaw = Math.max(1, Math.round(p.concurrency));
  const cap = Math.max(1, Math.min(capRaw, bays - 1));
  // Emergency due points, spread over the level.
  const emIds = pk.bodies.map((_, v) => v).filter((v) => special[v] >= 0);
  const c0 = N / 2;
  const centrality = (v: number) => {
    const b = pk.bodies[v];
    return 1 - Math.max(Math.abs(b.x - c0), Math.abs(b.y - c0)) / (N / 2);
  };
  const nv = clampInt(p.variants ?? 2, 1, 3);
  const results: LineResult[] = [];
  for (let k = 0; k < nv; k++) {
    let got: LineResult | null = null;
    for (let t = 0; t < LINE_TRIES && !got; t++) {
      const preColor = new Array<number>(n).fill(-1);
      // Rare colours: the last `rare` colour ids, 1-2 buried, central buses each.
      const rare = rareWanted;
      if (rare) {
        const pool0 = pk.bodies.map((_, v) => v).filter((v) => ordinary(v) && !isPark(v) && !lockOf.includes(v) && !keyOf.includes(v));
        // The middle of the pattern first (inner ~60%), then the most buried there.
        let pool1 = pool0.filter((v) => centrality(v) >= 0.4);
        if (pool1.length < rare * 2 + 2) pool1 = pool0;
        const cands = pool1
          .map((v) => ({ v, score: 2 * Math.min(6, bitCount(ancD[v])) + 2 * centrality(v) + rng.range(0, 1) }))
          .sort((a, b) => b.score - a.score);
        const top = cands.slice(0, Math.max(rare * 2 + 2, Math.ceil(cands.length * 0.15)));
        rng.shuffle(top);
        let i = 0;
        for (let r = 0; r < rare; r++) {
          const per = rng.chance(0.5) ? 1 : 2;
          for (let j = 0; j < per && i < top.length; j++) preColor[top[i++].v] = ncol - 1 - r;
        }
      }
      const due = new Array<number>(n).fill(1);
      const em = rng.shuffle(emIds.slice());
      em.forEach((v, i) => (due[v] = Math.min(0.8, ((i + rng.range(0.15, 0.85)) / em.length) * 0.75 + 0.04)));
      const spec: LineSpec = {
        n,
        seats,
        special,
        deps,
        anc: ancD,
        preColor,
        common: ncol - rare,
        ncol,
        bays,
        L,
        mode,
        window: multi ? MULTI_WINDOW : TRIGGER_WINDOW,
        fireLimit: Math.max(1, fireMoves - 1),
        medicLimit: medicMoves,
        cap,
        carry: clamp01(p.carry, 0.3),
        dig: clamp01(p.dig, 0.4),
        strict: clamp01(p.strict, 0.3),
        interleave: clamp01(p.interleave, 0.4),
        hold: clamp01(p.hold, 0.3),
        sizeMix: clamp01(p.sizeMix, 0.5),
        merge: clamp01(p.merge, 0.2),
        due,
      };
      const r = new LineBuilder(spec, rng).run();
      if (!r) continue;
      if (results.some((o) => variantLineDifference(o.lines, r.lines) < MIN_VARIANT_DIFF)) continue;
      got = r;
    }
    if (!got) return null;
    results.push(got);
  }

  // 8. Assemble: ids in reading order, car park occupants last in slot order.
  const slotOf = new Map<number, number>();
  parks.forEach((cp) => cp.slots.forEach((v, i) => slotOf.set(v, i)));
  const perm = pk.bodies
    .map((_, i) => i)
    .sort((a, b) => {
      const A = pk.bodies[a];
      const B = pk.bodies[b];
      if ((A.park >= 0) !== (B.park >= 0)) return A.park >= 0 ? 1 : -1;
      if (A.park >= 0) return A.park - B.park || slotOf.get(a)! - slotOf.get(b)!;
      return A.y - B.y || A.x - B.x;
    });
  const newId = new Array<number>(n);
  perm.forEach((old, i) => (newId[old] = i));
  const vehicles: VehicleDef[] = perm.map((old, i) => {
    const b = pk.bodies[old];
    const v: VehicleDef = { id: i, kind: kinds[old], color: results[0].colors[old], x: b.x, y: b.y, dir: b.dir };
    if (mysterySet.has(old)) v.mystery = true;
    const kp = keyOf.indexOf(old);
    if (kp >= 0) v.key = kp;
    const lp = lockOf.indexOf(old);
    if (lp >= 0) v.lock = lp;
    if (b.park >= 0) v.park = b.park;
    return v;
  });
  let colors = 1;
  for (const r of results) for (let v = 0; v < n; v++) if (special[v] < 0) colors = Math.max(colors, r.colors[v] + 1);
  const level: LevelDef = {
    id,
    lotW: N,
    lotH: N,
    bays,
    lockedBays: Math.max(0, Math.round(p.lockedBays)),
    colors,
    vehicles,
    queue: multi ? [] : results[0].lines[0].slice(),
  };
  if (parks.length) level.carParks = parks.map((cp) => ({ ...cp, slots: cp.slots.map((v) => newId[v]) }));
  if (multi) level.lines = { mode: multi, switchEvery: SWITCH_EVERY, queues: results[0].lines.map((q) => q.slice()) };
  if (nFire || nAmb) {
    const sp: SpecialRules = {};
    if (nFire) sp.fire = { color: FIRE_COLOR, seconds: p.fireSeconds ?? 20, moves: fireMoves };
    if (nAmb) sp.medic = { color: MEDIC_COLOR, moves: medicMoves };
    level.specials = sp;
  }
  const solutions = results.map((r) => r.order.map((v) => newId[v]));
  if (nv > 1) {
    level.variants = results.map((r, k): LevelVariant => {
      const va: LevelVariant = { colors: perm.map((old) => r.colors[old]), queue: multi ? [] : r.lines[0].slice(), solution: solutions[k] };
      if (multi) va.lines = r.lines.map((q) => q.slice());
      return va;
    });
  }
  return { level, solution: solutions[0], pattern: plan.name };
}

// ───────────────────────────── analysis helpers ─────────────────────────────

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

/**
 * Emergency passengers of colour c in a line are laid out to the v3 rules: every group is
 * exactly one vehicle-load, and any two emergency groups (of either kind) are at least
 * EMERGENCY_GAP ordinary passengers apart.
 */
export function emergencyRunsOk(queue: readonly number[], c: number): boolean {
  const per = c === FIRE_COLOR ? KIND_SPECS.fire.seats : KIND_SPECS.ambulance.seats;
  let lastEnd = -1;
  let i = 0;
  while (i < queue.length) {
    const x = queue[i];
    if (x !== FIRE_COLOR && x !== MEDIC_COLOR) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < queue.length && queue[j + 1] === x) j++;
    if (x === c && j - i + 1 !== per) return false;
    if (lastEnd >= 0 && i - lastEnd - 1 < EMERGENCY_GAP) return false;
    lastEnd = j;
    i = j + 1;
  }
  return true;
}

/**
 * Most moves any emergency group of each kind took in a play-through, from its clock start
 * until it was freed (0 if it never had to wait; -1 if it was never freed). Fire is counted
 * in moves, as the generator and checkSolution do.
 */
export function emergencyUsage(level: LevelDef, taps: readonly number[]): { medic?: number; fire?: number } {
  const m = new GameModel(level, { events: false, fireByMoves: true });
  const used = m.runs.map(() => -1);
  const look = () => {
    m.runs.forEach((r, i) => {
      if (r.freed && used[i] < 0) used[i] = r.triggered ? m.moves - r.at : 0;
    });
  };
  look();
  for (const id of taps) {
    if (!m.tap(id).ok) break;
    look();
  }
  const out: { medic?: number; fire?: number } = {};
  m.runs.forEach((r, i) => {
    const prev = out[r.kind];
    const u = used[i];
    out[r.kind] = prev === undefined ? u : prev < 0 || u < 0 ? -1 : Math.max(prev, u);
  });
  return out;
}

/** Fraction of the lot covered by vehicle footprints (car park occupants count once per car park). */
export function coverage(level: LevelDef): number {
  let a = 0;
  const seenPark = new Set<number>();
  for (const v of level.vehicles) {
    if (v.park !== undefined) {
      if (seenPark.has(v.park)) continue;
      seenPark.add(v.park);
    }
    a += KIND_SPECS[v.kind].length * KIND_SPECS[v.kind].width;
  }
  for (const cp of level.carParks ?? []) a += cp.w * cp.h;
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

/** Vehicles a player can send at the very start (on the lot, unlocked, path clear). */
export function initialMoves(level: LevelDef): number {
  return new GameModel(level, { events: false }).tappable().length;
}

export type { PatternName } from './patterns';

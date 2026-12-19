/**
 * Layout patterns for generated levels.
 *
 * A pattern describes WHERE vehicles go and which way they face on an N x N lot, as a
 * list of "structure" slots authored in one fundamental region plus a symmetry
 * (rotation / mirror) that copies them round the lot, and a "fill" rule (a heading
 * field, an optional mask and size preferences) that packs the remaining space in
 * the same spirit. The generator's placer (generator.ts) turns slots into vehicles:
 * it snaps them to the 0.25 grid, keeps MIN_GAP clearances, rejects hair-thin
 * blocks and blocking cycles, and nudges or shrinks a slot (or its whole symmetric
 * orbit) when it does not fit.
 *
 * Headings are chosen so the blocking graph is (almost always) acyclic by design:
 * vehicles mostly move away from the centre (radial, nearest-edge, quadrant-diagonal
 * or swirl fields), so a blocker always sits "further out" along the flow. The outer
 * vehicles facing outward leave many legal first moves.
 *
 * Everything here is deterministic in (name, N, rng state) and allocation-light.
 */
import { Rng } from '../core/rng';
import type { Dir } from '../core/types';
import { lotSizeFor } from '../unlocks';

/** Size class of a slot: car (4 seats), midibus length (6), bus length (8 / 12 / fire). */
export type SizeClass = 'S' | 'M' | 'L';

/** Footprints per class (the widest kind of the class, so any kind of the class fits). */
export const CLASS_LENGTH: Record<SizeClass, number> = { S: 1.6, M: 1.85, L: 2.6 };
export const CLASS_WIDTH: Record<SizeClass, number> = { S: 0.76, M: 0.86, L: 0.9 };
/** Pitch for vehicles side by side, and nose to tail (footprint + clearance). */
export const SIDE: Record<SizeClass, number> = { S: 0.9, M: 1.0, L: 1.04 };
export const LEN: Record<SizeClass, number> = { S: 1.75, M: 2.0, L: 2.75 };

export interface Slot {
  x: number;
  y: number;
  dir: Dir;
  size: SizeClass;
}

export type Symmetry = 'none' | 'mirrorX' | 'mirrorY' | 'rot2' | 'mirrorXY' | 'rot4' | 'd4';

export interface FillSpec {
  /** Heading (radians clockwise from north, y down) at a point. */
  field: (x: number, y: number) => number;
  /** Only fill where this is true (default everywhere). */
  mask?: (x: number, y: number) => boolean;
  /** Size preference weights for fill vehicles. */
  sizes: Partial<Record<SizeClass, number>>;
  /** Share of candidate points tried (0..1): lower leaves more open ground. */
  density: number;
  /** Probability of turning a fill heading by 45 degrees (the "tangle"). */
  jitter: number;
  /** Candidate grid step (lot units). */
  step: number;
  /** Visit candidates outside-in (true) or in random order. */
  outsideIn: boolean;
}

export interface PatternPlan {
  name: PatternName;
  sym: Symmetry;
  /** Authored structure slots (one per symmetric orbit), in placement priority order. */
  slots: Slot[];
  /** If true, a structure orbit is placed only when every copy fits (keeps the symmetry crisp). */
  strict: boolean;
  /** Snap slots sideways onto per-heading lanes (see laneSnap) before placing. */
  lanes?: boolean;
  fill: FillSpec | null;
}

export const PATTERN_NAMES = [
  'rings',
  'spiral',
  'flower',
  'pinwheel',
  'chevrons',
  'diamond',
  'star',
  'heart',
  'waves',
  'cross',
  'scatter',
  'herringbone',
  'lattice',
  'sunburst',
  'depot',
  'bowtie',
  'vortex',
] as const;

export type PatternName = (typeof PATTERN_NAMES)[number];

// ───────────────────────────── geometry helpers ─────────────────────────────

const Q = Math.PI / 4;
const S2 = Math.SQRT2;

/** Heading angle of a vector (radians clockwise from north, y down). */
export function angleOf(vx: number, vy: number): number {
  return Math.atan2(vx, -vy);
}

/** Nearest of the 8 compass headings for an angle. */
export function dirOfAngle(a: number): Dir {
  return ((((Math.round(a / Q) % 8) + 8) % 8) as Dir);
}

const DX = [0, S2 / 2, 1, S2 / 2, 0, -S2 / 2, -1, -S2 / 2];
const DY = [-1, -S2 / 2, 0, S2 / 2, 1, S2 / 2, 0, -S2 / 2];

/** Positions from a to b (inclusive span) with the given pitch, centred in the span. */
function spread(a: number, b: number, pitch: number): number[] {
  if (b < a - 1e-9) return [];
  const k = Math.floor((b - a) / pitch + 1e-9) + 1;
  const start = (a + b) / 2 - ((k - 1) * pitch) / 2;
  const out: number[] = [];
  for (let i = 0; i < k; i++) out.push(start + i * pitch);
  return out;
}

/** Half extent of a class footprint along x or y when facing dir. */
export function halfExtent(size: SizeClass, dir: Dir): number {
  const l = CLASS_LENGTH[size] / 2;
  const w = CLASS_WIDTH[size] / 2;
  return dir % 2 === 0 ? Math.max(l, w) : (l + w) / S2;
}

function slot(x: number, y: number, dir: Dir, size: SizeClass): Slot {
  return { x, y, dir, size };
}

// ───────────────────────────── symmetry ─────────────────────────────

type Xf = (dx: number, dy: number, d: number) => [number, number, number];
const XF_ID: Xf = (dx, dy, d) => [dx, dy, d];
const XF_R90: Xf = (dx, dy, d) => [-dy, dx, d + 2];
const XF_R180: Xf = (dx, dy, d) => [-dx, -dy, d + 4];
const XF_R270: Xf = (dx, dy, d) => [dy, -dx, d + 6];
const XF_MX: Xf = (dx, dy, d) => [-dx, dy, 8 - d];
const XF_MY: Xf = (dx, dy, d) => [dx, -dy, 12 - d];
const compose = (a: Xf, b: Xf): Xf => (dx, dy, d) => {
  const [x1, y1, d1] = b(dx, dy, d);
  return a(x1, y1, d1);
};

const SYM_XFS: Record<Symmetry, Xf[]> = {
  none: [XF_ID],
  mirrorX: [XF_ID, XF_MX],
  mirrorY: [XF_ID, XF_MY],
  rot2: [XF_ID, XF_R180],
  mirrorXY: [XF_ID, XF_MX, XF_MY, XF_R180],
  rot4: [XF_ID, XF_R90, XF_R180, XF_R270],
  d4: [XF_ID, XF_R90, XF_R180, XF_R270, XF_MX, compose(XF_MX, XF_R90), compose(XF_MX, XF_R180), compose(XF_MX, XF_R270)],
};

/** The symmetric copies of a slot on an N x N lot (duplicates removed). */
export function orbitOf(s: Slot, sym: Symmetry, N: number): Slot[] {
  const c = N / 2;
  const out: Slot[] = [];
  for (const f of SYM_XFS[sym]) {
    const [dx, dy, d] = f(s.x - c, s.y - c, s.dir);
    const t: Slot = { x: c + dx, y: c + dy, dir: ((((d % 8) + 8) % 8) as Dir), size: s.size };
    if (!out.some((o) => Math.abs(o.x - t.x) < 1e-6 && Math.abs(o.y - t.y) < 1e-6 && o.dir === t.dir)) out.push(t);
  }
  return out;
}

/**
 * Lanes: vehicles facing the same way share a lateral grid (pitch 1 across axis headings,
 * 1.5 in x+y / x-y for diagonals, about 1.06 across), so an exit path either covers a
 * vehicle of its own heading fully or misses it cleanly. The grids are invariant under
 * every symmetry used here (mirrors and quarter turns about N/2).
 */
export function laneSnap(s: Slot, N: number, shift = 0): Slot {
  const q = (v: number) => Math.round(v * 4) / 4;
  if (s.dir % 4 === 0) return { ...s, x: Math.round(s.x - 0.5) + 0.5 + shift, y: q(s.y) };
  if (s.dir % 4 === 2) return { ...s, y: Math.round(s.y - 0.5) + 0.5 + shift, x: q(s.x) };
  // Offset o (in x+y for NE/SW, x-y for NW/SE) congruent to N modulo 0.75, on the half grid.
  const o1 = [0, 0.5, 1].find((o) => Math.abs((((N - o) % 0.75) + 0.75) % 0.75) < 1e-9 || Math.abs(((((N - o) % 0.75) + 0.75) % 0.75) - 0.75) < 1e-9) ?? 0;
  const ne = s.dir % 4 === 1;
  const u = ne ? s.x + s.y : s.x - s.y;
  const v = ne ? s.x - s.y : s.x + s.y;
  const o = ne ? o1 : ((((N - o1) % 1.5) + 1.5) % 1.5);
  const u2 = Math.round((u - o) / 1.5) * 1.5 + o + shift * 1.5;
  const v2 = Math.round(v * 2) / 2;
  const x = ne ? (u2 + v2) / 2 : (u2 + v2) / 2;
  const y = ne ? (u2 - v2) / 2 : (v2 - u2) / 2;
  return { ...s, x, y };
}

// ───────────────────────────── fields ─────────────────────────────

const radial = (c: number) => (x: number, y: number) => angleOf(x - c, y - c);
const swirl = (c: number, sign: number) => (x: number, y: number) => angleOf(x - c, y - c) + sign * Q;
/** Towards the nearest edge, axis-aligned. */
const edgeField = (c: number) => (x: number, y: number) => {
  const dx = x - c;
  const dy = y - c;
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? Math.PI / 2 : -Math.PI / 2) : dy > 0 ? Math.PI : 0;
};
/** Quadrant diagonal, outward. */
const diagField = (c: number) => (x: number, y: number) => angleOf(x - c >= 0 ? 1 : -1, y - c >= 0 ? 1 : -1);

/** Mild outward fill used by frames and corners. */
function fillSpec(field: FillSpec['field'], over: Partial<FillSpec> = {}): FillSpec {
  return { field, sizes: { S: 1, M: 1, L: 1 }, density: 0.9, jitter: 0, step: 0.5, outsideIn: true, ...over };
}

// ───────────────────────────── building blocks ─────────────────────────────

/**
 * Outermost ring along the top edge (copied round by rot4/d4): vehicles side by side facing
 * out, plus a diagonal vehicle in the corner. Returns the depth the frame takes.
 */
function frameTop(N: number, size: SizeClass, slots: Slot[], style: 'out' | 'tan' = 'out', tanDir: Dir = 2): number {
  const len = CLASS_LENGTH[size];
  const w = CLASS_WIDTH[size];
  if (style === 'tan') {
    const y = w / 2 + 0.05;
    const corner = w + 0.35;
    for (const x of spread(corner + CLASS_LENGTH[size] / 2, N - corner - CLASS_LENGTH[size] / 2, LEN[size])) slots.push(slot(x, y, tanDir, size));
    return w + 0.1;
  }
  const y = len / 2 + 0.05;
  const cs: SizeClass = size === 'M' ? 'S' : size;
  const a = halfExtent(cs, 7) + 0.05;
  slots.push(slot(a, a, 7, cs));
  for (const x of spread(len + 0.15 + w / 2, N - len - 0.15 - w / 2, SIDE[size])) slots.push(slot(x, y, 0, size));
  return len + 0.1;
}

/** Vehicles side by side along a polyline-ish curve, each facing its outward normal. */
function alongCurve(
  pts: (t: number) => [number, number],
  t0: number,
  t1: number,
  pitch: number,
  normal: (t: number) => number,
  size: (t: number) => SizeClass,
  out: Slot[],
  offset = 0,
): void {
  // Walk the curve by arc length.
  const steps = 400;
  let acc = pitch / 2;
  let [px, py] = pts(t0);
  for (let i = 1; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    const [x, y] = pts(t);
    acc += Math.hypot(x - px, y - py);
    px = x;
    py = y;
    if (acc >= pitch) {
      acc -= pitch;
      const a = normal(t);
      const sz = size(t);
      const d = dirOfAngle(a);
      const o = offset ? offset : 0;
      out.push(slot(x + DX[d] * o, y + DY[d] * o, d, sz));
    }
  }
}

/** Lateral lane coordinate and pitch for a heading (matches laneSnap). */
function laneCoord(dir: Dir, x: number, y: number): [number, number] {
  if (dir % 4 === 0) return [x - 0.5, 1];
  if (dir % 4 === 2) return [y - 0.5, 1];
  return dir % 4 === 1 ? [x + y, 1.5] : [x - y, 1.5];
}

/**
 * Vehicles along a curve, one per lane crossing: wherever the curve's (quantised) outward
 * normal is constant the vehicles are parallel and exactly one lane apart, so they never
 * collide and paths through them are clean. `inset` puts the curve at the vehicles' inner end.
 */
function alongCurveLanes(
  pts: (t: number) => [number, number],
  t0: number,
  t1: number,
  normal: (t: number) => number,
  size: (t: number) => SizeClass,
  out: Slot[],
): void {
  const steps = 3000;
  let lastDir = -1;
  let lastLane = 0;
  for (let i = 0; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    const [x, y] = pts(t);
    const d = dirOfAngle(normal(t));
    const [u, p] = laneCoord(d, x, y);
    const lane = Math.round(u / p);
    if (d === lastDir && lane === lastLane) continue;
    lastDir = d;
    lastLane = lane;
    const sz = size(t);
    const len = CLASS_LENGTH[sz];
    out.push(slot(x + DX[d] * (len / 2 + 0.06), y + DY[d] * (len / 2 + 0.06), d, sz));
  }
}

// ───────────────────────────── the patterns ─────────────────────────────

type Builder = (N: number, rng: Rng) => PatternPlan;

/** Concentric square rings facing out, diagonal corners, a diagonal tangle in the middle. */
const rings: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const seq: SizeClass[][] = [['L', 'M', 'S'], ['M', 'L', 'S'], ['L', 'S', 'M'], ['M', 'M', 'S'], ['L', 'L', 'S'], ['S', 'L', 'M']];
  const sizes = rng.pick(seq);
  let inset = 0;
  for (let k = 0; k < 4; k++) {
    const size = sizes[Math.min(k, sizes.length - 1)];
    const len = CLASS_LENGTH[size];
    const w = CLASS_WIDTH[size];
    const inner = N - 2 * inset;
    if (inner < 2 * len + 1.6) break;
    const style = k === 0 ? (rng.chance(0.3) ? 'tan' : 'out') : rng.chance(0.25) ? 'tan' : 'out';
    if (style === 'tan') {
      const d: Dir = rng.chance(0.5) ? 2 : 6;
      const y = inset + w / 2 + 0.05;
      const corner = inset + w + 0.35;
      for (const x of spread(corner + len / 2, N - corner - len / 2, LEN[size])) slots.push(slot(x, y, d, size));
      inset += w + 0.2;
    } else {
      const y = inset + len / 2 + 0.05;
      const cs: SizeClass = size === 'M' ? 'S' : size;
      const a = inset + halfExtent(cs, 7) + 0.05;
      slots.push(slot(a, a, 7, cs));
      for (const x of spread(inset + len + 0.15 + w / 2, N - inset - len - 0.15 - w / 2, SIDE[size])) slots.push(slot(x, y, 0, size));
      inset += len + 0.15;
    }
  }
  // Centre: a small diagonal pinwheel.
  const side = N - 2 * inset;
  if (side >= 2.2) {
    const r = Math.min(side / 4, 1.2);
    slots.push(slot(c + r, c - r, 1, side > 4 ? 'M' : 'S'));
  }
  return { name: 'rings', sym: 'rot4', slots, strict: true, fill: fillSpec(diagField(c), { density: 0.8, jitter: 0.25, sizes: { S: 2, M: 1 } }) };
};

/** A single spiral arm: a band of outward-facing vehicles winding out of the centre. */
const spiral: Builder = (N, rng) => {
  const c = N / 2;
  const sign = rng.chance(0.5) ? 1 : -1;
  const r0 = rng.range(0.7, 1.1);
  // Distance between successive turns: the band (one vehicle length) plus a clear gap.
  const pitch = rng.range(2.9, 3.3);
  const R = c * S2 + 1.5;
  const span = ((R - r0) / pitch) * 2 * Math.PI;
  const a0 = rng.range(0, Math.PI * 2);
  const slots: Slot[] = [];
  const radius = (t: number) => r0 + (pitch * t) / (2 * Math.PI);
  const pts = (t: number): [number, number] => {
    const r = radius(t);
    const a = a0 + sign * t;
    return [c + r * Math.sin(a), c - r * Math.cos(a)];
  };
  const normal = (t: number) => {
    const [x, y] = pts(t);
    const [x2, y2] = pts(t + 0.01);
    let nx = -(y2 - y);
    let ny = x2 - x;
    if (nx * (x - c) + ny * (y - c) < 0) {
      nx = -nx;
      ny = -ny;
    }
    return angleOf(nx, ny);
  };
  const size = (t: number): SizeClass => (radius(t) < 3.2 ? 'S' : radius(t) < 5.6 ? 'M' : 'L');
  const tmp: Slot[] = [];
  alongCurveLanes(pts, 0.4, span, normal, size, tmp);
  for (const t of tmp) if (t.x > -1 && t.y > -1 && t.x < N + 1 && t.y < N + 1) slots.push(t);
  return {
    name: 'spiral',
    sym: 'none',
    slots,
    strict: false,
    lanes: true,
    fill: null,
  };
};

/** A rosette: eight petals (two vehicles side by side plus a tip) round a small bud. */
const flower: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const big: SizeClass = N >= 12 ? 'L' : 'M';
  const scale = N / 15;
  const r1 = 1.3 + 0.6 * scale;
  // North petal: a pair facing out, then a tip.
  const pair: SizeClass = N >= 11 ? 'M' : 'S';
  const pl = CLASS_LENGTH[pair];
  slots.push(slot(c + 0.52, c - r1 - pl / 2, 0, pair));
  const tipY = c - r1 - pl - 0.15 - CLASS_LENGTH[big] / 2;
  if (tipY - CLASS_LENGTH[big] / 2 > 0.05) slots.push(slot(c, tipY, 0, big));
  // NE petal: a pair along the diagonal, then a tip.
  const dr = r1 + 0.35;
  const off = 0.52;
  const ux = 1 / S2;
  const uy = -1 / S2;
  const px = c + ux * (dr + pl / 2);
  const py = c + uy * (dr + pl / 2);
  slots.push(slot(px + off / S2, py + off / S2, 1, pair));
  slots.push(slot(px - off / S2, py - off / S2, 1, pair));
  const tr = dr + pl + 0.2 + CLASS_LENGTH[big] / 2;
  slots.push(slot(c + ux * tr, c + uy * tr, 1, big));
  // Leaves between the petals.
  if (N >= 12) slots.push(slot(c + 2.6 * scale + 0.6, c - 3.9 * scale - 0.9, 0, 'S'));
  // Bud.
  slots.push(slot(c + 0.5, c - 0.5, 1, 'S'));
  const framed = N >= 13 && rng.chance(0.6);
  if (framed) frameTop(N, rng.pick(['S', 'M'] as SizeClass[]), slots);
  return {
    name: 'flower',
    sym: 'd4',
    slots,
    strict: true,
    fill: fillSpec(radial(c), { density: framed ? 0.3 : 0.55, jitter: 0, sizes: { S: 2, M: 1 } }),
  };
};

/** Four blocks of parallel vehicles round a central square, like the classic pinwheel quilt. */
const pinwheel: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const hub = N >= 12 ? rng.pick([2, 2.5, 3]) : 1.5;
  const m = 0.05;
  // Top block: x in [m, c + hub/2], y in [m, c - hub/2].
  const x0 = m;
  const x1 = c + hub / 2;
  const y0 = m;
  const y1 = c - hub / 2;
  const along = rng.chance(0.5); // vehicles lie along the block (facing west) or across it (facing north)
  const size: SizeClass = rng.pick(N >= 11 ? (['L', 'M', 'L'] as SizeClass[]) : (['M', 'S'] as SizeClass[]));
  const len = CLASS_LENGTH[size];
  const w = CLASS_WIDTH[size];
  if (along) {
    for (const y of spread(y0 + w / 2 + 0.03, y1 - w / 2 - 0.03, SIDE[size])) {
      for (const x of spread(x0 + len / 2 + 0.03, x1 - len / 2 - 0.03, LEN[size])) slots.push(slot(x, y, 6, size));
    }
  } else {
    for (const y of spread(y0 + len / 2 + 0.03, y1 - len / 2 - 0.03, LEN[size])) {
      for (const x of spread(x0 + w / 2 + 0.03, x1 - w / 2 - 0.03, SIDE[size])) slots.push(slot(x, y, 0, size));
    }
  }
  if (hub >= 2) slots.push(slot(c + 0.5, c - 0.5, 1, 'S'));
  return { name: 'pinwheel', sym: 'rot4', slots, strict: true, fill: fillSpec(diagField(c), { density: 0.6, jitter: 0.3, sizes: { S: 1 } }) };
};

/** Stacked chevrons (upward arrows) of diagonal vehicles, mirror symmetric. */
const chevrons: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const size: SizeClass = N >= 12 ? rng.pick(['M', 'L', 'S'] as SizeClass[]) : 'S';
  const len = CLASS_LENGTH[size];
  const pitchY = (len + 0.2) * S2;
  const up = rng.chance(0.75);
  // Arms go down-left from the apex; vehicles face up-left (NW), side by side along the arm.
  const first = 0.4 + len * 0.8;
  for (let yk = first; yk < N + 2; yk += pitchY) {
    for (let j = 0; j < 12; j++) {
      const t = 0.8 + j * SIDE[size];
      const x = c - t / S2 - 0.2;
      const y = yk + t / S2;
      if (x < -1 || y > N + 1) break;
      slots.push(slot(x, up ? y : N - y, up ? 7 : 5, size));
    }
  }
  return {
    name: 'chevrons',
    sym: 'mirrorX',
    slots,
    strict: true,
    fill: fillSpec(edgeField(c), { density: 0.7, sizes: { S: 2, M: 1 } }),
  };
};

/** Concentric diamonds of diagonal vehicles facing out; axis vehicles at the tips. */
const diamond: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const sizes: SizeClass[] = rng.pick([['L', 'M', 'S'], ['M', 'M', 'S'], ['M', 'S', 'S'], ['L', 'S', 'M']] as SizeClass[][]);
  let R = c + rng.range(0.3, 1.2);
  for (let k = 0; k < 4; k++) {
    const size = sizes[Math.min(k, sizes.length - 1)];
    const len = CLASS_LENGTH[size];
    if (R < len * 1.2 + 0.6) break;
    // Top-right side from (c, c-R) to (c+R, c); vehicles face NE, centres len/2 inside the line.
    const off = len / 2 + 0.05;
    const n = { x: 1 / S2, y: -1 / S2 };
    const sideLen = R * S2;
    for (const t of spread(0.9, sideLen - 0.9, SIDE[size])) {
      const px = c + t / S2;
      const py = c - R + t / S2;
      slots.push(slot(px - n.x * off, py - n.y * off, 1, size));
    }
    R -= (len + 0.25) * S2;
  }
  if (R > 1) slots.push(slot(c, c - Math.min(R, 1.2), 0, 'S'));
  return {
    name: 'diamond',
    sym: 'd4',
    slots,
    strict: true,
    fill: fillSpec(edgeField(c), { density: 0.85, sizes: { S: 1, M: 1, L: 1 } }),
  };
};

/** An eight-pointed star of rays facing out; open ground between the points. */
const star: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const ray: SizeClass = N >= 12 ? 'L' : 'M';
  // Axis ray (north), nose to tail.
  let y = c - 0.6;
  for (const s of [ray, ray, 'M' as SizeClass]) {
    const len = CLASS_LENGTH[s];
    const cy = y - len / 2;
    if (cy - len / 2 < 0.05) break;
    slots.push(slot(c, cy, 0, s));
    y = cy - len / 2 - 0.15;
  }
  // Diagonal ray (NE).
  let r = 1.4;
  for (const s of ['M', ray, 'S'] as SizeClass[]) {
    const len = CLASS_LENGTH[s];
    const cr = r + len / 2;
    const px = c + cr / S2;
    const py = c - cr / S2;
    if (px + halfExtent(s, 1) > N - 0.05) break;
    slots.push(slot(px, py, 1, s));
    r = cr + len / 2 + 0.2;
  }
  // Shoulders of the points: a pair of cars either side of each axis ray.
  if (N >= 11) slots.push(slot(c + 1.0, c - 2.6, 0, 'S'));
  // Frame of the lot (optional), so the star sits in a border.
  const framed = N >= 12 && rng.chance(0.85);
  if (framed) frameTop(N, rng.pick(['M', 'S', 'L'] as SizeClass[]), slots);
  const starMask = (x: number, yy: number) => {
    const dx = Math.abs(x - c);
    const dy = Math.abs(yy - c);
    const a = Math.max(dx, dy);
    const b = (dx + dy) / S2;
    return Math.min(a, b) < c * 0.55;
  };
  return {
    name: 'star',
    sym: 'd4',
    slots,
    strict: true,
    fill: fillSpec(radial(c), { density: 0.8, mask: starMask, sizes: { S: 3, M: 1 } }),
  };
};

/** Point-in-polygon (even-odd). */
function insidePoly(poly: [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The top-side frame copied onto the other sides by hand (for mirror-only symmetries). */
function frameSides(N: number, size: SizeClass, sides: number[], slots: Slot[]): number {
  const top: Slot[] = [];
  const depth = frameTop(N, size, top);
  const xfs = [XF_ID, XF_R90, XF_R180, XF_R270];
  const c = N / 2;
  for (const k of sides) {
    for (const t of top) {
      const [dx, dy, d] = xfs[k](t.x - c, t.y - c, t.dir);
      slots.push(slot(c + dx, c + dy, ((((d % 8) + 8) % 8) as Dir), t.size));
    }
  }
  return depth;
}

/** A heart: outline vehicles facing out, the inside standing upright; mirror symmetric. */
const heart: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const framed = N >= 14 && rng.chance(0.6);
  let inset = 0.15;
  if (framed) inset = frameSides(N, 'S', [0, 2, 3], slots) + 0.2;
  const box = N - 2 * inset;
  const s = box / 33;
  const cy = c + s * 0.8;
  const pts = (t: number): [number, number] => {
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    return [c + x * s, cy - y * s];
  };
  const poly: [number, number][] = [];
  for (let i = 0; i < 160; i++) poly.push(pts((i / 160) * 2 * Math.PI));
  const ic = cy - 2 * s;
  const normal = (t: number) => {
    const [x, y] = pts(t);
    const [x2, y2] = pts(t + 0.01);
    let nx = y2 - y;
    let ny = -(x2 - x);
    if (nx * (x - c) + ny * (y - ic) < 0) {
      nx = -nx;
      ny = -ny;
    }
    return angleOf(nx, ny);
  };
  const size: SizeClass = box >= 12.5 ? 'M' : 'S';
  const tmp: Slot[] = [];
  alongCurve(pts, Math.PI + 0.1, 2 * Math.PI - 0.06, SIDE[size] + 0.04, normal, () => size, tmp);
  for (const t of tmp) {
    const len = CLASS_LENGTH[t.size];
    const x = t.x - DX[t.dir] * (len / 2 + 0.05);
    const y = t.y - DY[t.dir] * (len / 2 + 0.05);
    if (x < c - 0.45) slots.push(slot(x, y, t.dir, t.size));
  }
  // The inside: shrink the outline towards its middle by a vehicle length.
  const k = Math.max(0.3, 1 - (CLASS_LENGTH[size] + 0.2) / (box / 2));
  const inner = poly.map(([x, y]): [number, number] => [c + (x - c) * k, ic + (y - ic) * k]);
  return {
    name: 'heart',
    sym: 'mirrorX',
    slots,
    strict: false,
    lanes: false,
    fill: fillSpec(() => 0, { density: 1, mask: (x, y) => insidePoly(inner, x, y), sizes: { S: 2, M: 2, L: 1 }, outsideIn: false, step: 0.25 }),
  };
};

/** Waves: upright columns whose stacks rise and fall along a sine, so the rows ripple. */
const waves: Builder = (N, rng) => {
  const c = N / 2;
  const raw: Slot[] = [];
  const A = rng.range(0.55, 0.95);
  const lambda = rng.range(5.5, 8);
  const phase = rng.range(0, Math.PI * 2);
  const sizes: SizeClass[] = rng.pick([['L', 'M', 'S'], ['M', 'M', 'S'], ['L', 'S', 'S'], ['M', 'L', 'S'], ['S', 'M', 'L']] as SizeClass[][]);
  // Top half (others by mirrorY): rows stacked from the middle up, all facing north.
  for (let x = 0.5; x < N; x += 1) {
    let y = c - 0.1 + A * Math.sin((2 * Math.PI * x) / lambda + phase) - A;
    for (let r = 0; r < 6; r++) {
      const size = sizes[Math.min(r, sizes.length - 1)];
      const len = CLASS_LENGTH[size];
      const cy = y - len / 2;
      if (cy - len / 2 < 0.02) {
        // Top it off with a car if one fits.
        const sl = CLASS_LENGTH.S;
        if (y - sl > 0.02) raw.push(slot(x, y - sl / 2 - 0.04, 0, 'S'));
        break;
      }
      raw.push(slot(x, cy, 0, size));
      y = cy - len / 2 - 0.12;
    }
  }
  // Sideways flow for variety: turn the whole design a quarter.
  const turn = rng.chance(0.4);
  const slots = turn ? raw.map((t) => {
    const [dx, dy, d] = XF_R90(t.x - c, t.y - c, t.dir);
    return slot(c + dx, c + dy, ((d % 8) as Dir), t.size);
  }) : raw;
  return { name: 'waves', sym: turn ? 'mirrorX' : 'mirrorY', slots, strict: false, lanes: true, fill: null };
};

/** A plus of stacked vehicles facing out along each arm; diagonal blocks in the corners. */
const cross: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const lanes = N >= 12 ? rng.pick([2, 3]) : N >= 8 ? 2 : 1;
  const size: SizeClass = N >= 11 ? 'L' : 'M';
  const len = CLASS_LENGTH[size];
  const hub = (lanes * SIDE[size]) / 2;
  // Top arm.
  const xs = spread(c - hub + SIDE[size] / 2, c + hub - SIDE[size] / 2, SIDE[size]);
  for (let y = c - hub - 0.1 - len / 2; y - len / 2 > -0.05; y -= LEN[size]) for (const x of xs) slots.push(slot(x, y, 0, size));
  // Corner blocks: diagonal vehicles facing out, side by side along the anti-diagonal.
  const cs: SizeClass = rng.pick(['S', 'M'] as SizeClass[]);
  const clen = CLASS_LENGTH[cs];
  for (let r = hub * S2 + 1.2 + clen / 2; r < c * S2; r += clen + 0.3) {
    for (const t of spread(-r * 0.32, r * 0.32, SIDE[cs])) {
      const px = c + r / S2 + t / S2;
      const py = c - r / S2 + t / S2;
      slots.push(slot(px, py, 1, cs));
    }
  }
  return { name: 'cross', sym: 'rot4', slots, strict: true, fill: fillSpec(diagField(c), { density: 0.7, sizes: { S: 2, M: 1 } }) };
};

/** Free-form scatter in one region, mirrored or rotated round the lot. */
const scatter: Builder = (N, rng) => {
  const c = N / 2;
  const sym = rng.pick(['mirrorX', 'mirrorXY', 'rot2', 'rot4', 'mirrorY'] as Symmetry[]);
  const salt = rng.int(1, 1 << 30);
  const noise = (x: number, y: number) => {
    let h = (Math.imul(Math.round(x * 4) + 1013, 73856093) ^ Math.imul(Math.round(y * 4) + 7919, 19349663) ^ salt) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    return (h >>> 8) / 16777216;
  };
  const field = (x: number, y: number) => {
    const base = angleOf(x - c, y - c);
    const r = noise(x, y);
    return base + (r < 0.4 ? 0 : r < 0.6 ? Q : r < 0.8 ? -Q : r < 0.9 ? 2 * Q : -2 * Q);
  };
  return {
    name: 'scatter',
    sym,
    slots: [],
    strict: true,
    fill: fillSpec(field, { density: 0.95, jitter: 0, sizes: { S: 1, M: 1, L: 1 }, outsideIn: false, step: 0.5 }),
  };
};

/** Herringbone: columns of diagonal vehicles alternating NW / NE, all heading up. */
const herringbone: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const size: SizeClass = N >= 12 ? rng.pick(['S', 'M'] as SizeClass[]) : 'S';
  const len = CLASS_LENGTH[size];
  const colPitch = (len + CLASS_WIDTH[size]) / S2 + 0.3;
  const down = rng.chance(0.3);
  const startY = halfExtent(size, 1) + 0.1;
  for (let k = 0, x = c - colPitch / 2; x > -0.5; k++, x -= colPitch) {
    const dir: Dir = k % 2 === 0 ? 7 : 1;
    const off = k % 2 === 0 ? 0 : SIDE[size] * S2 * 0.5;
    for (let y = startY + off; y < N - halfExtent(size, 1); y += SIDE[size] * S2) slots.push(slot(x, down ? N - y : y, down ? ((dir === 7 ? 5 : 3) as Dir) : dir, size));
  }
  return { name: 'herringbone', sym: 'mirrorX', slots, strict: false, fill: fillSpec(edgeField(c), { density: 0.85, sizes: { S: 2, M: 1 } }) };
};

/** Basket weave: square cells alternating pairs of horizontal and vertical vehicles, facing out. */
const lattice: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const size: SizeClass = N >= 12 ? rng.pick(['L', 'M'] as SizeClass[]) : 'M';
  const cell = LEN[size] + 0.05;
  const per = Math.max(1, Math.floor(cell / SIDE[size] + 1e-9));
  const k = Math.floor(N / cell);
  const start = c - (k * cell) / 2;
  const flip = rng.chance(0.5) ? 1 : 0;
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      const x0 = start + i * cell;
      const y0 = start + j * cell;
      const cx = x0 + cell / 2;
      const cy = y0 + cell / 2;
      // Fundamental region: the top-left quadrant (others by mirrorXY).
      if (cx > c + 1e-6 || cy > c + 1e-6) continue;
      const horiz = (i + j + flip) % 2 === 0;
      const offs = spread(-cell / 2 + SIDE[size] / 2, cell / 2 - SIDE[size] / 2, SIDE[size]).slice(0, per);
      for (const o of offs) {
        if (horiz) slots.push(slot(cx, cy + o, cx < c ? 6 : 2, size));
        else slots.push(slot(cx + o, cy, cy < c ? 0 : 4, size));
      }
    }
  }
  return { name: 'lattice', sym: 'mirrorXY', slots, strict: true, fill: fillSpec(edgeField(c), { density: 0.8, sizes: { S: 2, M: 1 } }) };
};

/** Concentric circles of radial vehicles (a sunburst), corners filled. */
const sunburst: Builder = (N, rng) => {
  const c = N / 2;
  const slots: Slot[] = [];
  const seq: SizeClass[] = rng.pick([['S', 'M', 'L', 'L'], ['S', 'L', 'M', 'L'], ['M', 'S', 'L', 'M']] as SizeClass[][]);
  let r = rng.range(0.8, 1.3);
  for (let k = 0; k < 5; k++) {
    const size = seq[Math.min(k, seq.length - 1)];
    const len = CLASS_LENGTH[size];
    const rc = r + len / 2;
    if (rc - len / 2 > c * 1.05) break;
    // Fundamental: angles in [0, pi/4] of the north-east octant (d4 copies the rest).
    const pitch = SIDE[size] / rc;
    for (let a = pitch / 2; a <= Math.PI / 4 + 1e-6; a += pitch) {
      const x = c + rc * Math.sin(a);
      const y = c - rc * Math.cos(a);
      slots.push(slot(x, y, dirOfAngle(a), size));
    }
    r += len + 0.25;
  }
  return { name: 'sunburst', sym: 'd4', slots, strict: false, fill: fillSpec(diagField(c), { density: 0.8, sizes: { S: 1, M: 1 } }) };
};

/** A depot: pairs of back-to-back rows facing the aisles, with side columns facing out. */
const depot: Builder = (N, rng) => {
  const slots: Slot[] = [];
  const side: SizeClass = rng.pick(['S', 'M'] as SizeClass[]);
  const sideLen = CLASS_LENGTH[side];
  const c = N / 2;
  const xL = sideLen + 0.25;
  // Side column (left), facing west, full height.
  for (const y of spread(0.5, N - 0.5, SIDE[side])) slots.push(slot(sideLen / 2 + 0.05, y, 6, side));
  // Rows from top to bottom: [up, down] pairs separated by aisles, sizes chosen to fill the height.
  const rows: { size: SizeClass; up: boolean }[] = [];
  const aisle = rng.range(0.2, 0.5);
  let used = 0;
  const big: SizeClass = N >= 12 ? rng.pick(['L', 'M'] as SizeClass[]) : 'M';
  for (;;) {
    const left = N - used;
    const pair = (s: SizeClass) => 2 * CLASS_LENGTH[s] + 0.12;
    const sz: SizeClass | null = pair(big) <= left ? big : pair('M') <= left ? 'M' : pair('S') <= left ? 'S' : CLASS_LENGTH['S'] + 0.1 <= left ? 'S' : null;
    if (!sz) break;
    if (pair(sz) <= left) {
      rows.push({ size: sz, up: true }, { size: sz, up: false });
      used += pair(sz) + aisle;
    } else {
      rows.push({ size: sz, up: false });
      used += CLASS_LENGTH[sz] + aisle;
    }
  }
  const total = used - aisle;
  let y = (N - total) / 2;
  for (const r of rows) {
    const len = CLASS_LENGTH[r.size];
    const cy = y + len / 2;
    for (const x of spread(xL + SIDE[r.size] / 2, c - 0.06, SIDE[r.size])) slots.push(slot(x, cy, r.up ? 0 : 4, r.size));
    y += len + (r.up ? 0.12 : aisle);
  }
  return { name: 'depot', sym: 'mirrorX', slots, strict: false, fill: fillSpec(edgeField(c), { density: 0.5, sizes: { S: 1 } }) };
};

/** Bow tie: top and bottom triangles stand upright, the side triangles lean out diagonally. */
const bowtie: Builder = (N, rng) => {
  const c = N / 2;
  const field = (x: number, y: number) => {
    const dx = x - c;
    const dy = y - c;
    if (Math.abs(dy) >= Math.abs(dx) * 0.9) return dy < 0 ? 0 : Math.PI;
    return angleOf(dx >= 0 ? 1 : -1, dy >= 0 ? 1 : -1);
  };
  const slots: Slot[] = [];
  // Top triangle rows.
  const size: SizeClass = N >= 12 ? rng.pick(['L', 'M'] as SizeClass[]) : 'M';
  const len = CLASS_LENGTH[size];
  for (let y = len / 2 + 0.05; y < c - 1; y += LEN[size]) {
    const half = (c - y) * 0.9 - 0.4;
    for (const x of spread(c - half, c + half, SIDE[size])) if (x <= c + 1e-6) slots.push(slot(x, y, 0, size));
  }
  return { name: 'bowtie', sym: 'mirrorXY', slots, strict: false, fill: fillSpec(field, { density: 0.9, sizes: { S: 2, M: 1, L: 1 } }) };
};

/** A turbine: rings of blades (vehicles at 45 degrees to the radius) swirling outward. */
const vortex: Builder = (N, rng) => {
  const c = N / 2;
  const sign = rng.chance(0.5) ? 1 : -1;
  const slots: Slot[] = [];
  const seq: SizeClass[] = rng.pick([['S', 'M', 'M', 'L', 'L'], ['S', 'S', 'M', 'L', 'L'], ['S', 'M', 'L', 'M', 'L']] as SizeClass[][]);
  let r = 1.5;
  for (let k = 0; k < 6; k++) {
    const size = seq[Math.min(k, seq.length - 1)];
    const len = CLASS_LENGTH[size];
    const rc = r + len * 0.36;
    if (rc > c * S2) break;
    const pitch = (CLASS_WIDTH[size] + 0.2) * S2 / rc;
    const off = rng.range(0, pitch);
    for (let a = off; a < Math.PI / 2 - 1e-6; a += pitch) {
      slots.push(slot(c + rc * Math.sin(a), c - rc * Math.cos(a), dirOfAngle(a + sign * Q), size));
    }
    r += len * 0.72 + 0.35;
  }
  return {
    name: 'vortex',
    sym: 'rot4',
    slots,
    strict: false,
    fill: fillSpec(swirl(c, sign), { density: 0.6, sizes: { S: 1, M: 1 }, outsideIn: true }),
  };
};

const BUILDERS: Record<PatternName, Builder> = {
  rings,
  spiral,
  flower,
  pinwheel,
  chevrons,
  diamond,
  star,
  heart,
  waves,
  cross,
  scatter,
  herringbone,
  lattice,
  sunburst,
  depot,
  bowtie,
  vortex,
};

/** Build the plan of a named pattern for an N x N lot. */
export function buildPattern(name: PatternName, N: number, rng: Rng): PatternPlan {
  return BUILDERS[name](N, rng);
}

/** Patterns that read poorly on small lots are kept for bigger ones. */
const MIN_LOT: Partial<Record<PatternName, number>> = { heart: 10, spiral: 9, flower: 9, star: 9, sunburst: 9, waves: 8, chevrons: 8, depot: 8 };

export function patternsForLot(N: number): PatternName[] {
  return PATTERN_NAMES.filter((p) => (MIN_LOT[p] ?? 0) <= N);
}

const pickCache = new Map<number, PatternName[]>();

/**
 * Pattern for campaign level n: walks a seeded shuffle of the library (the patterns that
 * suit the level's lot) in blocks, so every pattern turns up regularly, and never repeats
 * the previous level's pattern.
 */
export function pickPattern(n: number, salt = 0): PatternName {
  const k = Math.max(1, Math.floor(n));
  let list = pickCache.get(salt);
  if (!list) {
    list = [];
    pickCache.set(salt, list);
  }
  for (let m = list.length + 1; m <= k; m++) {
    const pool = patternsForLot(lotSizeFor(m));
    const block = Math.floor((m - 1) / pool.length);
    const order = new Rng((0x9e37 + block * 7919 + salt * 104729 + pool.length * 31) >>> 0).shuffle(pool.slice());
    let pick = order[(m - 1) % pool.length];
    if (m > 1 && pick === list[m - 2]) pick = order[((m - 1) % pool.length + 1) % pool.length];
    list.push(pick);
  }
  return list[k - 1];
}

import type { Dir } from './types';

export interface Vec {
  x: number;
  y: number;
}

/** Oriented bounding box. (ux, uy) is the unit FORWARD axis; the right axis is (-uy, ux). */
export interface OBB {
  cx: number;
  cy: number;
  ux: number;
  uy: number;
  /** Half extent along the forward axis. */
  hl: number;
  /** Half extent along the right axis. */
  hw: number;
}

const S = Math.SQRT1_2;

/** Unit forward vectors for the 8 compass directions (y down, 0 = up). */
export const DIR_VECS: readonly Vec[] = [
  { x: 0, y: -1 },
  { x: S, y: -S },
  { x: 1, y: 0 },
  { x: S, y: S },
  { x: 0, y: 1 },
  { x: -S, y: S },
  { x: -1, y: 0 },
  { x: -S, y: -S },
];

/** Canvas rotation (radians, clockwise) that turns an "up"-pointing sprite to face dir. */
export function dirAngle(d: Dir): number {
  return (d * Math.PI) / 4;
}

/** Rotation for an arbitrary forward vector, matching dirAngle's convention. */
export function vecAngle(x: number, y: number): number {
  return Math.atan2(x, -y);
}

export function makeOBB(cx: number, cy: number, dir: Dir, length: number, width: number): OBB {
  const u = DIR_VECS[dir];
  return { cx, cy, ux: u.x, uy: u.y, hl: length / 2, hw: width / 2 };
}

export function obbFromAngle(cx: number, cy: number, angle: number, length: number, width: number): OBB {
  return { cx, cy, ux: Math.sin(angle), uy: -Math.cos(angle), hl: length / 2, hw: width / 2 };
}

export function inflate(o: OBB, by: number): OBB {
  return { ...o, hl: o.hl + by, hw: o.hw + by };
}

export function obbCorners(o: OBB): Vec[] {
  const rx = -o.uy;
  const ry = o.ux;
  const fx = o.ux * o.hl;
  const fy = o.uy * o.hl;
  const sx = rx * o.hw;
  const sy = ry * o.hw;
  return [
    { x: o.cx + fx - sx, y: o.cy + fy - sy },
    { x: o.cx + fx + sx, y: o.cy + fy + sy },
    { x: o.cx - fx + sx, y: o.cy - fy + sy },
    { x: o.cx - fx - sx, y: o.cy - fy - sy },
  ];
}

/** Projection radius of an OBB onto unit axis (nx, ny). */
function radius(o: OBB, nx: number, ny: number): number {
  return o.hl * Math.abs(o.ux * nx + o.uy * ny) + o.hw * Math.abs(-o.uy * nx + o.ux * ny);
}

function axesOf(a: OBB, b: OBB): [number, number][] {
  return [
    [a.ux, a.uy],
    [-a.uy, a.ux],
    [b.ux, b.uy],
    [-b.uy, b.ux],
  ];
}

const EPS = 1e-7;

/** True when the two boxes overlap with positive area (touching does not count). */
export function obbOverlap(a: OBB, b: OBB): boolean {
  const dx = a.cx - b.cx;
  const dy = a.cy - b.cy;
  for (const [nx, ny] of axesOf(a, b)) {
    const d = Math.abs(dx * nx + dy * ny);
    if (d >= radius(a, nx, ny) + radius(b, nx, ny) - EPS) return false;
  }
  return true;
}

/**
 * Box `a` translates along (vx, vy) (any length; time t means displacement t*(vx,vy)).
 * Returns the [enter, exit] interval of t during which it overlaps `b`, clipped to
 * t >= 0, or null if it never overlaps for t >= 0.
 */
export function sweepInterval(a: OBB, vx: number, vy: number, b: OBB): [number, number] | null {
  let t0 = 0;
  let t1 = Infinity;
  const dx = a.cx - b.cx;
  const dy = a.cy - b.cy;
  for (const [nx, ny] of axesOf(a, b)) {
    const d0 = dx * nx + dy * ny;
    const s = vx * nx + vy * ny;
    const r = radius(a, nx, ny) + radius(b, nx, ny) - EPS;
    if (Math.abs(s) < 1e-12) {
      if (Math.abs(d0) >= r) return null;
      continue;
    }
    let lo = (-r - d0) / s;
    let hi = (r - d0) / s;
    if (lo > hi) {
      const tmp = lo;
      lo = hi;
      hi = tmp;
    }
    if (lo > t0) t0 = lo;
    if (hi < t1) t1 = hi;
    if (t0 >= t1) return null;
  }
  return [t0, t1];
}

/**
 * The region swept by `o` moving forward forever, approximated as a long box
 * reaching `reach` units past its nose.
 */
export function forwardSweep(o: OBB, reach: number): OBB {
  const half = o.hl + reach / 2;
  return {
    cx: o.cx + o.ux * (reach / 2),
    cy: o.cy + o.uy * (reach / 2),
    ux: o.ux,
    uy: o.uy,
    hl: half,
    hw: o.hw,
  };
}

/** True when the box lies fully inside the axis-aligned rectangle. */
export function obbInsideRect(o: OBB, x0: number, y0: number, x1: number, y1: number): boolean {
  const ex = o.hl * Math.abs(o.ux) + o.hw * Math.abs(o.uy);
  const ey = o.hl * Math.abs(o.uy) + o.hw * Math.abs(o.ux);
  return o.cx - ex >= x0 - EPS && o.cx + ex <= x1 + EPS && o.cy - ey >= y0 - EPS && o.cy + ey <= y1 + EPS;
}

/** Axis-aligned half extents of an OBB. */
export function obbExtents(o: OBB): { ex: number; ey: number } {
  return {
    ex: o.hl * Math.abs(o.ux) + o.hw * Math.abs(o.uy),
    ey: o.hl * Math.abs(o.uy) + o.hw * Math.abs(o.ux),
  };
}

/** Point-in-OBB test (with optional padding), used for tap hit testing. */
export function pointInOBB(o: OBB, px: number, py: number, pad = 0): boolean {
  const dx = px - o.cx;
  const dy = py - o.cy;
  const f = dx * o.ux + dy * o.uy;
  const r = -dx * o.uy + dy * o.ux;
  return Math.abs(f) <= o.hl + pad && Math.abs(r) <= o.hw + pad;
}

/** Axis-aligned box as an OBB facing north. */
export function aabbOBB(cx: number, cy: number, w: number, h: number): OBB {
  return { cx, cy, ux: 0, uy: -1, hl: h / 2, hw: w / 2 };
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Shortest signed angular difference b - a, in (-PI, PI]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

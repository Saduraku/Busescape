import { vecAngle, type Vec } from '../core/geometry';
import { parkY, type WorldLayout } from './layout';

/** A smoothed polyline traversed by arc length. */
export class Path {
  readonly pts: Vec[];
  readonly cum: number[];
  readonly length: number;
  /** Named distances along the path (e.g. "hold" = bay entrance). */
  marks: Record<string, number> = {};

  constructor(pts: Vec[]) {
    this.pts = pts.length ? pts : [{ x: 0, y: 0 }];
    this.cum = [0];
    for (let i = 1; i < this.pts.length; i++) {
      const a = this.pts[i - 1];
      const b = this.pts[i];
      this.cum.push(this.cum[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
    }
    this.length = this.cum[this.cum.length - 1];
  }

  /**
   * Position and heading at distance s. Beyond either end the path is extended
   * straight along its end tangent, so vehicle bodies can be placed by two points.
   */
  at(s: number): { x: number; y: number; angle: number } {
    const n = this.pts.length;
    if (n === 1) return { x: this.pts[0].x, y: this.pts[0].y, angle: 0 };
    if (s <= 0) {
      const p = this.sample(0, 0);
      return { x: p.x + Math.sin(p.angle) * s, y: p.y - Math.cos(p.angle) * s, angle: p.angle };
    }
    if (s >= this.length) {
      const p = this.sample(n - 2, 1);
      const e = s - this.length;
      return { x: p.x + Math.sin(p.angle) * e, y: p.y - Math.cos(p.angle) * e, angle: p.angle };
    }
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= s) lo = mid;
      else hi = mid;
    }
    const segLen = this.cum[lo + 1] - this.cum[lo];
    return this.sample(lo, segLen > 0 ? (s - this.cum[lo]) / segLen : 0);
  }

  private sample(i: number, t: number): { x: number; y: number; angle: number } {
    const a = this.pts[i];
    const b = this.pts[i + 1];
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    // Zero-length segments: look ahead/behind for a direction.
    for (let k = i + 1; dx === 0 && dy === 0 && k < this.pts.length - 1; k++) {
      dx = this.pts[k + 1].x - this.pts[k].x;
      dy = this.pts[k + 1].y - this.pts[k].y;
    }
    for (let k = i - 1; dx === 0 && dy === 0 && k >= 0; k--) {
      dx = this.pts[k + 1].x - this.pts[k].x;
      dy = this.pts[k + 1].y - this.pts[k].y;
    }
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: vecAngle(dx, dy) };
  }

  /** Distance along the path of the polyline point closest to p. */
  project(p: Vec): number {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < this.pts.length; i++) {
      const d = Math.hypot(this.pts[i].x - p.x, this.pts[i].y - p.y);
      if (d < bestD) {
        bestD = d;
        best = this.cum[i];
      }
    }
    return best;
  }
}

function dedupe(pts: Vec[]): Vec[] {
  const out: Vec[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 1e-6) out.push(p);
  }
  return out;
}

/** Replace each interior corner with a quadratic curve of (at most) the given radius. */
export function roundCorners(raw: Vec[], radius: number, steps = 10): Vec[] {
  const pts = dedupe(raw);
  if (pts.length < 3) return pts;
  const out: Vec[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = out[out.length - 1];
    const p = pts[i];
    const p1 = pts[i + 1];
    const inLen = Math.hypot(p.x - p0.x, p.y - p0.y);
    const outLen = Math.hypot(p1.x - p.x, p1.y - p.y);
    const r = Math.min(radius, inLen * 0.5, outLen * 0.5);
    if (r < 1e-4) {
      out.push(p);
      continue;
    }
    const ax = p.x - ((p.x - p0.x) / inLen) * r;
    const ay = p.y - ((p.y - p0.y) / inLen) * r;
    const bx = p.x + ((p1.x - p.x) / outLen) * r;
    const by = p.y + ((p1.y - p.y) / outLen) * r;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const u = 1 - t;
      out.push({ x: u * u * ax + 2 * u * t * p.x + t * t * bx, y: u * u * ay + 2 * u * t * p.y + t * t * by });
    }
  }
  out.push(pts[pts.length - 1]);
  return dedupe(out);
}

/** Tunables for the lot-exit manoeuvre (exported for measurement scripts). */
export const EXIT_TUNING = { overshoot: 0.25 };

/** Exit point of the ray (p + u t, t>0) from the axis-aligned rectangle containing p. */
function rayExit(p: Vec, u: Vec, x0: number, y0: number, x1: number, y1: number): Vec {
  let t = Infinity;
  if (u.x > 1e-9) t = Math.min(t, (x1 - p.x) / u.x);
  if (u.x < -1e-9) t = Math.min(t, (x0 - p.x) / u.x);
  if (u.y > 1e-9) t = Math.min(t, (y1 - p.y) / u.y);
  if (u.y < -1e-9) t = Math.min(t, (y0 - p.y) / u.y);
  if (!isFinite(t)) t = 0;
  return { x: p.x + u.x * t, y: p.y + u.y * t };
}

/** Clockwise perimeter coordinate of a point on the ring, starting at the top-left corner. */
function ringS(L: WorldLayout, p: Vec): number {
  const { x0, y0, x1, y1 } = L.ring;
  const w = x1 - x0;
  const h = y1 - y0;
  const e = 1e-6;
  if (Math.abs(p.y - y0) < e) return p.x - x0;
  if (Math.abs(p.x - x1) < e) return w + (p.y - y0);
  if (Math.abs(p.y - y1) < e) return w + h + (x1 - p.x);
  return 2 * w + h + (y1 - p.y);
}

function ringCorners(L: WorldLayout): { s: number; p: Vec }[] {
  const { x0, y0, x1, y1 } = L.ring;
  const w = x1 - x0;
  const h = y1 - y0;
  return [
    { s: 0, p: { x: x0, y: y0 } },
    { s: w, p: { x: x1, y: y0 } },
    { s: w + h, p: { x: x1, y: y1 } },
    { s: 2 * w + h, p: { x: x0, y: y1 } },
  ];
}

/**
 * Path from a vehicle's parking spot, straight out of the lot onto the ring road,
 * around the ring the short way, and nose-first into its bay.
 * Sets marks.exit (on the road) and marks.hold (bay entrance on the top road).
 */
export function dispatchPath(
  L: WorldLayout,
  start: Vec,
  fwd: Vec,
  bay: number,
  length: number,
  width = 0.82,
  /** Force the way round the ring ('auto' = shorter). */
  way: 'auto' | 'cw' | 'ccw' = 'auto',
): Path {
  const { x0, y0, x1, y1 } = L.ring;
  const p1 = rayExit(start, fwd, x0, y0, x1, y1);
  const bx = L.bayX[bay];
  const park = { x: bx, y: parkY(L, length) };

  // Leaving through the top edge close to the target bay: a gentle diagonal lane change
  // across the top road instead of a sideways pirouette on it.
  if (fwd.y < -0.5 && Math.abs(p1.y - y0) < 1e-6 && Math.abs(bx - p1.x) < 1.6) {
    const edge = rayExit(start, fwd, 0, 0, L.lotW, L.lotH);
    const path = new Path(roundCorners([start, edge, { x: bx, y: L.bayBottom }, park], 0.5));
    path.marks.exit = path.project(edge);
    path.marks.hold = holdMark(path, L, length, width, path.project({ x: bx, y: L.bayBottom }) - 0.4);
    return path;
  }

  const pT = { x: bx, y: y0 };
  const per = 2 * (x1 - x0) + 2 * (y1 - y0);
  // Roll a little past the centre line before turning, so the body is clearer of the lot.
  const over = { x: p1.x + fwd.x * EXIT_TUNING.overshoot, y: p1.y + fwd.y * EXIT_TUNING.overshoot };
  const s1 = ringS(L, p1);
  const sT = ringS(L, pT);
  const cw = (((sT - s1) % per) + per) % per;
  const ccw = per - cw;
  const corners = ringCorners(L);
  // Turn onto the road from just beyond the centre line (replaces p1 as the turning point).
  const route: Vec[] = [start, EXIT_TUNING.overshoot > 0 ? over : p1];
  if (way === 'cw' || (way === 'auto' && cw <= ccw)) {
    // Walk clockwise from s1 to s1+cw collecting corners strictly between.
    for (let lap = 0; lap < 2; lap++) {
      for (const c of corners) {
        const s = c.s + lap * per;
        if (s > s1 + 1e-6 && s < s1 + cw - 1e-6) route.push(c.p);
      }
    }
  } else {
    const rev = [...corners].reverse();
    for (let lap = 0; lap < 2; lap++) {
      for (const c of rev) {
        const s = c.s - lap * per;
        if (s < s1 - 1e-6 && s > s1 - ccw + 1e-6) route.push(c.p);
      }
    }
  }
  route.push(pT);
  route.push(park);
  const path = new Path(roundCorners(route, 0.6));
  path.marks.exit = path.project(p1);
  // Hold point: on the top road, a little before turning up into the bay.
  path.marks.hold = holdMark(path, L, length, width, path.project(pT) - 0.9);
  return path;
}

/**
 * Where a bus waits for its bay: at most `ideal`, pulled back until its nose is still
 * below the bay (so a long bus never pokes into a bay that is still occupied).
 */
function holdMark(path: Path, L: WorldLayout, length: number, width: number, ideal: number): number {
  let s = Math.max(0, Math.min(ideal, path.length));
  for (; s > 0; s -= 0.05) {
    // Both front corners (not just the nose centre) must stay below the bays, which
    // matters when the hold point is on a rounded ring corner and the bus is angled.
    const p = bodyPose(path, s, length);
    const fx = Math.sin(p.angle);
    const fy = -Math.cos(p.angle);
    const noseY = p.y + fy * (length / 2);
    const cornerY = noseY - Math.abs(fx) * (width / 2);
    if (cornerY >= L.bayBottom + 0.05) break;
  }
  return Math.max(0, s);
}

/** Path from a parked bay position up into the departure lane and off-screen. */
export function departPath(L: WorldLayout, bay: number, length: number): Path {
  const bx = L.bayX[bay];
  const goRight = bx >= (L.ring.x0 + L.ring.x1) / 2;
  const offX = goRight ? L.maxX + length + 2 : L.minX - length - 2;
  const route = [
    { x: bx, y: parkY(L, length) },
    { x: bx, y: L.laneY },
    { x: offX, y: L.laneY },
  ];
  const path = new Path(roundCorners(route, 0.45));
  // Bay counts as free once the tail has cleared the bay top.
  path.marks.clear = Math.min(path.length, parkY(L, length) - L.bayTop + length / 2 + 0.2);
  return path;
}

/**
 * Pose of a vehicle body whose front and rear axles both follow the path (wheelbase
 * ~65% of the body, measured to clip neighbours least). On curves the body cuts the
 * corner a little instead of swinging its tail.
 */
export function bodyPose(path: Path, s: number, length: number): { x: number; y: number; angle: number } {
  const wb = length * 0.65;
  const f = path.at(s + wb / 2);
  const r = path.at(s - wb / 2);
  const dx = f.x - r.x;
  const dy = f.y - r.y;
  if (dx * dx + dy * dy < 1e-10) return path.at(s);
  return { x: (f.x + r.x) / 2, y: (f.y + r.y) / 2, angle: Math.atan2(dx, -dy) };
}

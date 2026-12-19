/**
 * Multi-storey car park artwork (2.5D, ground transform; see projection.ts).
 *
 * A car park reads as the exit of a multi-storey car park rising out of the ground: a
 * two-storey concrete "portal" block at the back of the footprint (open storeys with parked
 * cars inside, a blue band, a roof deck with bays and a blue P sign) and, in front of it, a
 * ramp that climbs out of a tunnel mouth towards the exit side between low concrete walls,
 * with painted chevrons, a hazard stop line and a striped barrier arm. An upright badge on
 * the roof shows how many vehicles are still inside.
 *
 * The static structure is pre-rendered once per (footprint, exit, scale); per frame only the
 * sprite, the blinking barrier lamp and the counter badge are drawn.
 */
import type { CarParkDef } from '../core/types';
import { PY, Z_TO_GROUND_Y } from './projection';
import { roundRectPath, unitText, mixColor } from './sprites';

type Ctx = CanvasRenderingContext2D;
type P3 = [number, number, number];

const Z = Z_TO_GROUND_Y;
/** Portal block height, ramp depth at the portal, wall height and thickness, barrier arm height. */
const PORTAL_H = 1.1;
const RAMP_DEPTH = 0.55;
const WALL_H = 0.22;
const WALL_T = 0.09;
const BARRIER_Z = 0.34;

const CONCRETE = '#cfc6b3';
const CONCRETE_TOP = '#e4ddcc';
const CONCRETE_FACE = '#b3a996';
const CONCRETE_DARK = '#8d8473';
const SLOT = '#272a31';
const ASPHALT = '#585d66';
const DECK = '#7d838c';
const PARK_BLUE = '#1f62c9';
const HAZARD = '#ffcc1f';
const INK = '#1d2027';

/** Centre of the exit opening at ground level. */
export function carParkExitPoint(cp: CarParkDef): { x: number; y: number } {
  switch (cp.dir) {
    case 0:
      return { x: cp.x, y: cp.y - cp.h / 2 };
    case 2:
      return { x: cp.x + cp.w / 2, y: cp.y };
    case 6:
      return { x: cp.x - cp.w / 2, y: cp.y };
    default:
      return { x: cp.x, y: cp.y + cp.h / 2 };
  }
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Geo {
  foot: Rect;
  portal: Rect;
  ramp: Rect;
  walls: Rect[];
  /** Unit vector from the portal towards the exit. */
  ex: number;
  ey: number;
  /** Barrier post and the far end of its arm (ground), inset from the exit edge. */
  post: { x: number; y: number };
  armEnd: { x: number; y: number };
}

function geometry(cp: CarParkDef): Geo {
  const foot: Rect = { x0: cp.x - cp.w / 2, y0: cp.y - cp.h / 2, x1: cp.x + cp.w / 2, y1: cp.y + cp.h / 2 };
  const dir = cp.dir === 0 || cp.dir === 2 || cp.dir === 6 ? cp.dir : 4;
  const along = dir === 0 || dir === 4 ? cp.h : cp.w;
  const depth = Math.max(0.45, Math.min(1.15, along * 0.44));
  const ex = dir === 2 ? 1 : dir === 6 ? -1 : 0;
  const ey = dir === 4 ? 1 : dir === 0 ? -1 : 0;
  const inset = 0.14;
  if (ey !== 0) {
    const portal = ey > 0 ? { ...foot, y1: foot.y0 + depth } : { ...foot, y0: foot.y1 - depth };
    const ramp = ey > 0 ? { ...foot, y0: portal.y1 } : { ...foot, y1: portal.y0 };
    const by = ey > 0 ? foot.y1 - inset : foot.y0 + inset;
    return {
      foot,
      portal,
      ramp,
      ex,
      ey,
      walls: [
        { x0: ramp.x0, y0: ramp.y0, x1: ramp.x0 + WALL_T, y1: ramp.y1 },
        { x0: ramp.x1 - WALL_T, y0: ramp.y0, x1: ramp.x1, y1: ramp.y1 },
      ],
      post: { x: ramp.x0 + WALL_T / 2, y: by },
      armEnd: { x: ramp.x1 - WALL_T, y: by },
    };
  }
  const portal = ex > 0 ? { ...foot, x1: foot.x0 + depth } : { ...foot, x0: foot.x1 - depth };
  const ramp = ex > 0 ? { ...foot, x0: portal.x1 } : { ...foot, x1: portal.x0 };
  const bx = ex > 0 ? foot.x1 - inset : foot.x0 + inset;
  return {
    foot,
    portal,
    ramp,
    ex,
    ey,
    walls: [
      { x0: ramp.x0, y0: ramp.y0, x1: ramp.x1, y1: ramp.y0 + WALL_T },
      { x0: ramp.x0, y0: ramp.y1 - WALL_T, x1: ramp.x1, y1: ramp.y1 },
    ],
    post: { x: bx, y: ramp.y1 - WALL_T / 2 },
    armEnd: { x: bx, y: ramp.y0 + WALL_T },
  };
}

/** 0 at the exit edge of the ramp, 1 at the portal. */
function rampT(g: Geo, x: number, y: number): number {
  const r = g.ramp;
  let t: number;
  if (g.ey > 0) t = (r.y1 - y) / (r.y1 - r.y0);
  else if (g.ey < 0) t = (y - r.y0) / (r.y1 - r.y0);
  else if (g.ex > 0) t = (r.x1 - x) / (r.x1 - r.x0);
  else t = (x - r.x0) / (r.x1 - r.x0);
  return Math.max(0, Math.min(1, t));
}

/** Ramp surface height: level at the exit, easing down to -RAMP_DEPTH at the tunnel mouth. */
function rampZ(g: Geo, x: number, y: number): number {
  const t = rampT(g, x, y);
  return -RAMP_DEPTH * t * t * (1.6 - 0.6 * t);
}

function proj(p: P3): [number, number] {
  return [p[0], p[1] - p[2] * Z];
}

function poly(ctx: Ctx, pts: P3[]): void {
  ctx.beginPath();
  pts.forEach((p, i) => {
    const [x, y] = proj(p);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
}

function fillPoly(ctx: Ctx, pts: P3[], col: string): void {
  poly(ctx, pts);
  ctx.fillStyle = col;
  ctx.fill();
}

/** Transform so face units (u along +x from x0, v down from height zTop) map onto the south face at ground y = ys. */
function southFace(ctx: Ctx, base: DOMMatrix, x0: number, ys: number, zTop: number): void {
  ctx.setTransform(base);
  ctx.transform(1, 0, 0, Z, x0, ys - zTop * Z);
}

const CAR_COLS = ['#e8413c', '#2f7de1', '#f5c321', '#eef1f4', '#2fb35a', '#8a4fd6', '#f57f1f'];

/** The multi-storey facade on a south face (face units, v down from the parapet). */
function facade(ctx: Ctx, w: number, h: number, seed: number, mouth: { a: number; b: number } | null): void {
  ctx.fillStyle = CONCRETE_FACE;
  ctx.fillRect(-0.02, 0, w + 0.04, h + RAMP_DEPTH);
  // Parapet with a highlight and the car park's blue band.
  ctx.fillStyle = CONCRETE_TOP;
  ctx.fillRect(-0.02, 0, w + 0.04, 0.12);
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillRect(-0.02, 0, w + 0.04, 0.022);
  ctx.fillStyle = PARK_BLUE;
  ctx.fillRect(-0.02, 0.12, w + 0.04, 0.05);
  const storeys: [number, number][] = [
    [0.22, 0.56],
    [0.66, 0.98],
  ];
  storeys.forEach(([v0, v1], si) => {
    ctx.fillStyle = SLOT;
    ctx.fillRect(0.05, v0, w - 0.1, v1 - v0);
    ctx.fillStyle = 'rgba(255,240,200,0.4)';
    ctx.fillRect(0.05, v0, w - 0.1, 0.025);
    // Parked cars glimpsed inside (tail lamps glowing).
    for (let x = 0.12, i = 0; x < w - 0.3; x += 0.4, i++) {
      const col = CAR_COLS[(seed + i * 3 + si * 5) % CAR_COLS.length];
      if ((seed + i + si) % 4 === 3) continue;
      ctx.fillStyle = mixColor(col, SLOT, 0.35);
      ctx.beginPath();
      roundRectPath(ctx, x, v1 - 0.17, 0.27, 0.15, 0.04);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,70,50,0.85)';
      ctx.fillRect(x + 0.02, v1 - 0.1, 0.04, 0.025);
      ctx.fillRect(x + 0.21, v1 - 0.1, 0.04, 0.025);
    }
    ctx.fillStyle = CONCRETE;
    const n = Math.max(1, Math.round((w - 0.1) / 0.55));
    for (let i = 0; i <= n; i++) ctx.fillRect(0.05 + ((w - 0.1) * i) / n - 0.04, v0, 0.08, v1 - v0);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(0.05, v1, w - 0.1, 0.03);
  });
  ctx.fillStyle = CONCRETE_DARK;
  ctx.fillRect(-0.02, h - 0.07, w + 0.04, 0.07);
  if (mouth) {
    // Tunnel mouth down to the ramp: dark opening (below ground level) under a striped lintel.
    const top = 0.62;
    const bot = h + RAMP_DEPTH;
    ctx.fillStyle = CONCRETE;
    ctx.fillRect(mouth.a - 0.07, top - 0.12, mouth.b - mouth.a + 0.14, h - top + 0.12);
    const g = ctx.createLinearGradient(0, top, 0, bot);
    g.addColorStop(0, '#0c0e12');
    g.addColorStop(0.75, '#1b1e24');
    g.addColorStop(1, '#2c3037');
    ctx.fillStyle = g;
    ctx.fillRect(mouth.a, top, mouth.b - mouth.a, bot - top);
    ctx.save();
    ctx.beginPath();
    ctx.rect(mouth.a - 0.07, top - 0.1, mouth.b - mouth.a + 0.14, 0.08);
    ctx.clip();
    ctx.fillStyle = HAZARD;
    ctx.fillRect(mouth.a - 0.07, top - 0.1, mouth.b - mouth.a + 0.14, 0.08);
    ctx.fillStyle = INK;
    for (let x = mouth.a - 0.3; x < mouth.b + 0.3; x += 0.12) {
      ctx.beginPath();
      ctx.moveTo(x, top - 0.02);
      ctx.lineTo(x + 0.06, top - 0.02);
      ctx.lineTo(x + 0.14, top - 0.1);
      ctx.lineTo(x + 0.08, top - 0.1);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    // Ceiling lights receding into the tunnel.
    ctx.fillStyle = 'rgba(255,236,180,0.75)';
    for (let i = 0; i < 3; i++) {
      const ww = (mouth.b - mouth.a) * (0.55 - i * 0.14);
      ctx.fillRect((mouth.a + mouth.b) / 2 - ww / 2, top + 0.06 + i * 0.09, ww, 0.022);
    }
  }
}

/** A P sign as a screen-upright billboard centred at ground point (x, y). */
function pSign(ctx: Ctx, base: DOMMatrix, x: number, y: number, s: number): void {
  ctx.setTransform(base);
  ctx.translate(x, y);
  ctx.scale(1, 1 / PY);
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath();
  roundRectPath(ctx, -s / 2 + 0.025, -s / 2 + 0.035, s, s, s * 0.18);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  roundRectPath(ctx, -s / 2, -s / 2, s, s, s * 0.18);
  ctx.fill();
  ctx.fillStyle = PARK_BLUE;
  ctx.beginPath();
  roundRectPath(ctx, -s / 2 + s * 0.08, -s / 2 + s * 0.08, s * 0.84, s * 0.84, s * 0.13);
  ctx.fill();
  unitText(ctx, 'P', 0, s * 0.02, s * 0.72, '#ffffff', { weight: 900 });
}

/** A tiny parked car on the roof deck (top-down, on the plane at height z). */
function deckCar(ctx: Ctx, cx: number, cy: number, horiz: boolean, col: string, z: number): void {
  const [x, y] = proj([cx, cy, z]);
  const w = horiz ? 0.46 : 0.26;
  const h = horiz ? 0.26 : 0.46;
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath();
  roundRectPath(ctx, x - w / 2 + 0.03, y - h / 2 + 0.03, w, h, 0.06);
  ctx.fill();
  ctx.fillStyle = col;
  ctx.beginPath();
  roundRectPath(ctx, x - w / 2, y - h / 2, w, h, 0.06);
  ctx.fill();
  // Glasshouse with a lighter roof panel in the middle.
  ctx.fillStyle = 'rgba(40,52,68,0.8)';
  ctx.beginPath();
  if (horiz) roundRectPath(ctx, x - 0.12, y - h / 2 + 0.035, 0.22, h - 0.07, 0.03);
  else roundRectPath(ctx, x - w / 2 + 0.035, y - 0.12, w - 0.07, 0.22, 0.03);
  ctx.fill();
  ctx.fillStyle = mixColor(col, '#ffffff', 0.25);
  ctx.beginPath();
  if (horiz) roundRectPath(ctx, x - 0.07, y - h / 2 + 0.05, 0.12, h - 0.1, 0.02);
  else roundRectPath(ctx, x - w / 2 + 0.05, y - 0.07, w - 0.1, 0.12, 0.02);
  ctx.fill();
}

function renderStructure(ctx: Ctx, cp: CarParkDef): void {
  const g = geometry(cp);
  const base = ctx.getTransform();
  const { portal, ramp } = g;
  const seed = Math.abs(Math.round(cp.x * 7 + cp.y * 13)) % 97;
  const rz = (x: number, y: number) => rampZ(g, x, y);

  // 0. Soft cast shadow of the portal block on the ground (down-right, like the vehicles').
  {
    const dx = 0.26 * PORTAL_H;
    const dy = 0.17 * PORTAL_H;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(portal.x0, portal.y0);
    ctx.lineTo(portal.x1, portal.y0);
    ctx.lineTo(portal.x1 + dx, portal.y0 + dy);
    ctx.lineTo(portal.x1 + dx, portal.y1 + dy);
    ctx.lineTo(portal.x0 + dx, portal.y1 + dy);
    ctx.lineTo(portal.x0, portal.y1);
    ctx.closePath();
    ctx.shadowColor = 'rgba(0,0,0,0.28)';
    ctx.shadowBlur = 0.08 * Math.hypot(base.a, base.b);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fill();
    ctx.restore();
  }

  // 1. The sunken ramp, seen only through its opening at ground level.
  ctx.save();
  ctx.beginPath();
  ctx.rect(ramp.x0, ramp.y0, ramp.x1 - ramp.x0, ramp.y1 - ramp.y0);
  ctx.clip();
  const N = 14;
  for (let i = 0; i < N; i++) {
    const t0 = i / N;
    const t1 = (i + 1) / N;
    let q: P3[];
    if (g.ey !== 0) {
      const ya = ramp.y0 + (ramp.y1 - ramp.y0) * t0;
      const yb = ramp.y0 + (ramp.y1 - ramp.y0) * t1;
      q = [
        [ramp.x0, ya, rz(ramp.x0, ya)],
        [ramp.x1, ya, rz(ramp.x1, ya)],
        [ramp.x1, yb, rz(ramp.x1, yb)],
        [ramp.x0, yb, rz(ramp.x0, yb)],
      ];
    } else {
      const xa = ramp.x0 + (ramp.x1 - ramp.x0) * t0;
      const xb = ramp.x0 + (ramp.x1 - ramp.x0) * t1;
      q = [
        [xa, ramp.y0, rz(xa, ramp.y0)],
        [xb, ramp.y0, rz(xb, ramp.y0)],
        [xb, ramp.y1, rz(xb, ramp.y1)],
        [xa, ramp.y1, rz(xa, ramp.y1)],
      ];
    }
    const t = rampT(g, (q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2);
    const col = mixColor(ASPHALT, '#0b0c0f', 0.05 + 0.75 * t * t);
    poly(ctx, q);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.lineWidth = 0.012;
    ctx.stroke();
  }
  // Kerb lines along both edges of the carriageway and chevrons pointing to the exit.
  const cx = (ramp.x0 + ramp.x1) / 2;
  const cy = (ramp.y0 + ramp.y1) / 2;
  const len = g.ey !== 0 ? ramp.y1 - ramp.y0 : ramp.x1 - ramp.x0;
  const wid = (g.ey !== 0 ? ramp.x1 - ramp.x0 : ramp.y1 - ramp.y0) - WALL_T * 2;
  const px = -g.ey;
  const py = g.ex;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let k = 0; k < 3; k++) {
    const tt = 0.2 + k * 0.27;
    if (tt * len < 0.25 || (1 - tt) * len < 0.2) continue;
    // Distance from the exit edge along the ramp.
    const ax = cx + g.ex * (len / 2 - tt * len);
    const ay = cy + g.ey * (len / 2 - tt * len);
    const hw = Math.min(0.3, wid * 0.3);
    const tip: P3 = [ax + g.ex * 0.13, ay + g.ey * 0.13, 0];
    const l: P3 = [ax - g.ex * 0.06 + px * hw, ay - g.ey * 0.06 + py * hw, 0];
    const r: P3 = [ax - g.ex * 0.06 - px * hw, ay - g.ey * 0.06 - py * hw, 0];
    for (const p of [tip, l, r]) p[2] = rz(p[0], p[1]);
    ctx.beginPath();
    ctx.moveTo(...proj(l));
    ctx.lineTo(...proj(tip));
    ctx.lineTo(...proj(r));
    ctx.lineWidth = 0.075;
    ctx.strokeStyle = mixColor('#ffd23f', '#2a2a22', Math.min(1, tt * tt * 0.9));
    ctx.stroke();
  }
  // The far wall of the trench (visible when the ramp runs across the screen).
  if (g.ey === 0) {
    const w = g.walls[0];
    const steps = 10;
    for (let i = 0; i < steps; i++) {
      const xa = w.x0 + ((w.x1 - w.x0) * i) / steps;
      const xb = w.x0 + ((w.x1 - w.x0) * (i + 1)) / steps;
      const za = rz(xa, w.y1 + 0.01);
      const zb = rz(xb, w.y1 + 0.01);
      const t = rampT(g, (xa + xb) / 2, w.y1);
      const col = mixColor(CONCRETE_FACE, '#16171b', 0.1 + 0.75 * t * t);
      fillPoly(ctx, [
        [xa, w.y1, 0.001],
        [xb, w.y1, 0.001],
        [xb, w.y1, zb],
        [xa, w.y1, za],
      ], col);
    }
  }
  ctx.restore();
  // Hazard stop line across the exit edge (at ground level).
  {
    const e = 0.1;
    const [x0, y0, x1, y1] =
      g.ey > 0 ? [ramp.x0, ramp.y1 - e, ramp.x1, ramp.y1] : g.ey < 0 ? [ramp.x0, ramp.y0, ramp.x1, ramp.y0 + e] : g.ex > 0 ? [ramp.x1 - e, ramp.y0, ramp.x1, ramp.y1] : [ramp.x0, ramp.y0, ramp.x0 + e, ramp.y1];
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
    ctx.clip();
    ctx.fillStyle = HAZARD;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.fillStyle = INK;
    for (let s = -3; s < 6; s += 0.15) {
      ctx.beginPath();
      ctx.moveTo(x0 + s, y0 - 0.5);
      ctx.lineTo(x0 + s + 0.075, y0 - 0.5);
      ctx.lineTo(x0 + s + 0.075 - 0.6, y1 + 0.5);
      ctx.lineTo(x0 + s - 0.6, y1 + 0.5);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // 2. Walls, portal and barrier, back to front by their front (south) edge.
  type Item = { key: number; draw: () => void };
  const items: Item[] = [];
  for (const w of g.walls) {
    items.push({
      key: w.y1,
      draw: () => {
        ctx.setTransform(base);
        fillPoly(ctx, [
          [w.x0, w.y1, WALL_H],
          [w.x1, w.y1, WALL_H],
          [w.x1, w.y1, 0],
          [w.x0, w.y1, 0],
        ], CONCRETE_FACE);
        fillPoly(ctx, [
          [w.x0, w.y1, 0.05],
          [w.x1, w.y1, 0.05],
          [w.x1, w.y1, 0],
          [w.x0, w.y1, 0],
        ], 'rgba(0,0,0,0.2)');
        poly(ctx, [
          [w.x0, w.y0, WALL_H],
          [w.x1, w.y0, WALL_H],
          [w.x1, w.y1, WALL_H],
          [w.x0, w.y1, WALL_H],
        ]);
        ctx.fillStyle = CONCRETE_TOP;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.5)';
        ctx.lineWidth = 0.012;
        ctx.stroke();
      },
    });
  }
  items.push({
    key: portal.y1,
    draw: () => {
      const mouthSouth = g.ey > 0;
      const fw = portal.x1 - portal.x0;
      southFace(ctx, base, portal.x0, portal.y1, PORTAL_H);
      const a = ramp.x0 + WALL_T - portal.x0;
      const b = ramp.x1 - WALL_T - portal.x0;
      ctx.save();
      ctx.beginPath();
      ctx.rect(-0.01, -0.01, fw + 0.02, PORTAL_H + 0.01);
      if (mouthSouth) ctx.rect(a, PORTAL_H - 0.005, b - a, RAMP_DEPTH + 0.01);
      ctx.clip();
      facade(ctx, fw, PORTAL_H, seed, mouthSouth ? { a, b } : null);
      ctx.restore();
      ctx.setTransform(base);
      const r = portal;
      fillPoly(ctx, [
        [r.x0, r.y0, PORTAL_H],
        [r.x1, r.y0, PORTAL_H],
        [r.x1, r.y1, PORTAL_H],
        [r.x0, r.y1, PORTAL_H],
      ], CONCRETE_TOP);
      // Roof deck inside the parapet, with bays and a couple of parked cars.
      const i = 0.08;
      fillPoly(ctx, [
        [r.x0 + i, r.y0 + i, PORTAL_H],
        [r.x1 - i, r.y0 + i, PORTAL_H],
        [r.x1 - i, r.y1 - i, PORTAL_H],
        [r.x0 + i, r.y1 - i, PORTAL_H],
      ], DECK);
      const horiz = r.x1 - r.x0 >= r.y1 - r.y0;
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 0.02;
      ctx.beginPath();
      const spots: { x: number; y: number }[] = [];
      if (horiz) {
        const d = Math.min(0.52, (r.y1 - r.y0 - 2 * i) * 0.62);
        for (let x = r.x0 + i + 0.06; x < r.x1 - i - 0.05; x += 0.36) {
          ctx.moveTo(...proj([x, r.y0 + i, PORTAL_H]));
          ctx.lineTo(...proj([x, r.y0 + i + d, PORTAL_H]));
          if (x + 0.36 < r.x1 - i - 0.05) spots.push({ x: x + 0.18, y: r.y0 + i + d / 2 });
        }
      } else {
        const d = Math.min(0.52, (r.x1 - r.x0 - 2 * i) * 0.62);
        for (let y = r.y0 + i + 0.06; y < r.y1 - i - 0.05; y += 0.36) {
          ctx.moveTo(...proj([r.x0 + i, y, PORTAL_H]));
          ctx.lineTo(...proj([r.x0 + i + d, y, PORTAL_H]));
          if (y + 0.36 < r.y1 - i - 0.05) spots.push({ x: r.x0 + i + d / 2, y: y + 0.18 });
        }
      }
      ctx.stroke();
      spots.forEach((s, k) => {
        if ((seed + k) % 3 === 0) deckCar(ctx, s.x, s.y, !horiz, CAR_COLS[(seed + k * 2) % CAR_COLS.length], PORTAL_H);
      });
      // Parapet top edge highlight.
      fillPoly(ctx, [
        [r.x0, r.y1, PORTAL_H],
        [r.x1, r.y1, PORTAL_H],
        [r.x1, r.y1, PORTAL_H - 0.025],
        [r.x0, r.y1, PORTAL_H - 0.025],
      ], 'rgba(255,255,255,0.55)');
    },
  });
  const barrierKey = g.ey > 0 ? g.foot.y1 : g.ey < 0 ? g.foot.y0 : (g.foot.y0 + g.foot.y1) / 2 + 0.01;
  items.push({
    key: barrierKey,
    draw: () => {
      ctx.setTransform(base);
      const { post, armEnd } = g;
      const ps = 0.07;
      const top = BARRIER_Z + 0.1;
      fillPoly(ctx, [
        [post.x - ps, post.y + ps, top],
        [post.x + ps, post.y + ps, top],
        [post.x + ps, post.y + ps, WALL_H],
        [post.x - ps, post.y + ps, WALL_H],
      ], '#c8322a');
      fillPoly(ctx, [
        [post.x - ps, post.y - ps, top],
        [post.x + ps, post.y - ps, top],
        [post.x + ps, post.y + ps, top],
        [post.x - ps, post.y + ps, top],
      ], '#f0574a');
      const [x0, y0] = proj([post.x, post.y, BARRIER_Z]);
      const [x1, y1] = proj([armEnd.x, armEnd.y, BARRIER_Z]);
      ctx.lineCap = 'butt';
      ctx.lineWidth = 0.065;
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.moveTo(x0, y0 + 0.025);
      ctx.lineTo(x1, y1 + 0.025);
      ctx.stroke();
      const n = 6;
      for (let k = 0; k < n; k++) {
        ctx.beginPath();
        ctx.moveTo(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
        ctx.lineTo(x0 + ((x1 - x0) * (k + 1)) / n, y0 + ((y1 - y0) * (k + 1)) / n);
        ctx.strokeStyle = k % 2 ? '#ffffff' : '#e8312a';
        ctx.lineWidth = 0.055;
        ctx.stroke();
      }
    },
  });
  items.sort((p, q) => p.key - q.key);
  for (const it of items) it.draw();

  // 3. The P sign on a pole at the back corner of the roof.
  const sx = g.ex > 0 ? portal.x0 + 0.2 : portal.x1 - 0.2;
  const sy = g.ey < 0 ? portal.y1 - 0.2 : portal.y0 + 0.2;
  const poleTop = PORTAL_H + 0.45;
  ctx.setTransform(base);
  ctx.beginPath();
  ctx.moveTo(...proj([sx, sy, PORTAL_H]));
  ctx.lineTo(...proj([sx, sy, poleTop]));
  ctx.lineWidth = 0.04;
  ctx.strokeStyle = '#5d636c';
  ctx.stroke();
  const [spx, spy] = proj([sx, sy, poleTop]);
  pSign(ctx, base, spx, spy - 0.15, 0.34);
  ctx.setTransform(base);
}

interface CarParkSprite {
  canvas: HTMLCanvasElement;
  x0: number;
  y0: number;
  w: number;
  h: number;
}

const spriteCache = new Map<string, CarParkSprite>();

function bucketPx(px: number): number {
  return Math.max(4, Math.round(Math.pow(1.06, Math.round(Math.log(px) / Math.log(1.06)))));
}

function structureSprite(cp: CarParkDef, px: number): CarParkSprite {
  const key = `${cp.x}|${cp.y}|${cp.w}|${cp.h}|${cp.dir}|${px}`;
  const hit = spriteCache.get(key);
  if (hit) return hit;
  const x0 = cp.x - cp.w / 2 - 0.2;
  const x1 = cp.x + cp.w / 2 + 0.26 * PORTAL_H + 0.25;
  const y0 = cp.y - cp.h / 2 - (PORTAL_H + 0.45) * Z - 0.5;
  const y1 = cp.y + cp.h / 2 + 0.17 * PORTAL_H + 0.2;
  const cw = Math.max(1, Math.ceil((x1 - x0) * px));
  const ch = Math.max(1, Math.ceil((y1 - y0) * px * PY));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  const sx = cw / (x1 - x0);
  const sy = ch / (y1 - y0);
  ctx.setTransform(sx, 0, 0, sy, -x0 * sx, -y0 * sy);
  renderStructure(ctx, cp);
  const s: CarParkSprite = { canvas, x0, y0, w: x1 - x0, h: y1 - y0 };
  if (spriteCache.size > 40) spriteCache.clear();
  spriteCache.set(key, s);
  return s;
}

const badgeCache = new Map<string, HTMLCanvasElement>();

function counterBadge(n: number, size: number): HTMLCanvasElement {
  const key = `${n}|${size}`;
  let c = badgeCache.get(key);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.setTransform(size, 0, 0, size, size / 2, size / 2);
  const empty = n <= 0;
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath();
  ctx.arc(0.02, 0.035, 0.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(0, 0, 0.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = empty ? '#8d96a3' : PARK_BLUE;
  ctx.beginPath();
  ctx.arc(0, 0, 0.34, 0, Math.PI * 2);
  ctx.fill();
  const label = n > 99 ? '99' : String(Math.max(0, n));
  unitText(ctx, label, 0, 0.01, label.length > 1 ? 0.36 : 0.44, '#ffffff', { weight: 900 });
  if (badgeCache.size > 200) badgeCache.clear();
  badgeCache.set(key, c);
  return c;
}

/**
 * Draws a car park (ground transform). `remaining` = vehicles still inside (shown on the
 * roof badge); `time` blinks the barrier lamp. Draw it in depth order with the vehicles, keyed
 * by its front edge (cp.y + cp.h / 2).
 */
export function drawCarPark(ctx: CanvasRenderingContext2D, cp: CarParkDef, remaining: number, time: number): void {
  const m = ctx.getTransform();
  const pxu = Math.hypot(m.a, m.b) || 1;
  const spr = structureSprite(cp, bucketPx(pxu));
  ctx.drawImage(spr.canvas, spr.x0, spr.y0, spr.w, spr.h);
  const g = geometry(cp);
  // Barrier lamp: amber blink on top of the post.
  const blink = 0.5 + 0.5 * Math.sin(time * 5);
  const [lx, ly] = proj([g.post.x, g.post.y, BARRIER_Z + 0.14]);
  ctx.beginPath();
  ctx.arc(lx, ly, 0.045, 0, Math.PI * 2);
  ctx.fillStyle = mixColor('#7a4a00', '#ffb21e', blink);
  ctx.fill();
  if (blink > 0.6) {
    ctx.beginPath();
    ctx.arc(lx, ly, 0.11, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,190,60,${((blink - 0.6) * 0.8).toFixed(3)})`;
    ctx.fill();
  }
  drawCarParkBadge(ctx, cp, remaining);
}

/**
 * The upright "vehicles inside" badge on its own (drawCarPark already draws it); call it
 * again after the vehicles if a tall vehicle in front could hide it.
 */
export function drawCarParkBadge(ctx: CanvasRenderingContext2D, cp: CarParkDef, remaining: number): void {
  const m = ctx.getTransform();
  const pxu = Math.hypot(m.a, m.b) || 1;
  const p = geometry(cp).portal;
  const [bx, by] = proj([(p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2, PORTAL_H]);
  const d = Math.min(0.52, Math.max(0.38, Math.min(cp.w, cp.h) * 0.3));
  const D = d / 0.8;
  const badge = counterBadge(remaining, Math.max(8, Math.ceil((D * pxu) / 4) * 4));
  ctx.setTransform(pxu, 0, 0, pxu, m.a * bx + m.c * by + m.e, m.b * bx + m.d * by + m.f);
  ctx.drawImage(badge, -D / 2, -D / 2, D, D);
  ctx.setTransform(m);
}

/**
 * Vehicle, passenger and glyph artwork for Gridlock Depot.
 *
 * Everything here is original artwork drawn with Canvas 2D paths: no image files, no
 * external fonts. Style: bright "toy diorama", light from the top-left of the SCREEN
 * (shadows fall down-right).
 *
 * Two vehicle renderers live here:
 *  - 2.5D (the game scene): drawVehicle25D / drawVehicleShadow25D / vehicleHull25D, for the
 *    tilted camera of projection.ts. Vehicles are extruded blocks whose faces are baked into
 *    a per-(kind, colour, scale) atlas and drawn with affine transforms; see the "2.5D
 *    vehicles" section at the end of the file.
 *  - Legacy top-down sprites (menus): SpriteCache, drawVehicleShadow, drawVehicleOverlay.
 *    These draw in LOT UNITS centred on the origin with the nose pointing UP (-y); the
 *    caller rotates. Text/glyph overlays are counter-rotated so they always read upright.
 */
import { KIND_SPECS } from '../core/vehicles';
import { PALETTE, MYSTERY_COLORS, FIRE_COLOR, MEDIC_COLOR, type PaletteEntry } from '../core/palette';
import type { ColorId, VehicleKind } from '../core/types';
import { Z_TO_GROUND_Y, PZ } from './projection';

export type ColorKey = ColorId | 'mystery';

export interface VehicleSprite {
  canvas: HTMLCanvasElement;
  /** Size of the canvas in lot units (draw it at -w/2, -h/2, w, h in vehicle-local space). */
  w: number;
  h: number;
}

export interface OverlayOptions {
  color: ColorKey;
  /** Seats already taken (0..seats). */
  filled: number;
  /** Draw roof seat pips. */
  showPips: boolean;
  /** Remaining clamp count (0 = no clamp drawn). */
  clampLeft: number;
  /**
   * Draw the colour-blind glyph on the roof. Optional: the colour-blind option was removed
   * from the game (v2), this stays only so older callers still compile.
   */
  symbols?: boolean;
  /** Seconds, for subtle animation. */
  time: number;
  /**
   * Fire engine / ambulance only: animate the blue light bar (alternating glow).
   * Default true; pass false for reduced motion. Ignored for ordinary buses.
   */
  beacon?: boolean;
}

export interface PassengerOptions {
  /** Walk cycle phase in [0,1), or -1 when standing still. */
  walk: number;
  /** Seconds, for idle animation. */
  t: number;
  /** Size multiplier (1 = normal). */
  scale?: number;
  alpha?: number;
  symbols?: boolean;
}

type Ctx = CanvasRenderingContext2D;
export type Glyph = PaletteEntry['glyph'];
interface Pal {
  base: string;
  light: string;
  dark: string;
}

/** System font stack only (no web fonts). */
export const UI_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

// ---------------------------------------------------------------------------------------
// Colour helpers
// ---------------------------------------------------------------------------------------

function parseHex(h: string): [number, number, number] {
  let s = h.charAt(0) === '#' ? h.slice(1) : h;
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  const n = parseInt(s, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + ((1 << 24) | (c(r) << 16) | (c(g) << 8) | c(b)).toString(16).slice(1);
}

/** Linear blend of two #rrggbb colours (t = 0 gives a, 1 gives b). */
export function mixColor(a: string, b: string, t: number): string {
  const A = parseHex(a);
  const B = parseHex(b);
  return toHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}

/** Lighten (amt > 0, toward white) or darken (amt < 0, toward black) a colour. */
export function shadeColor(hex: string, amt: number): string {
  return amt >= 0 ? mixColor(hex, '#ffffff', amt) : mixColor(hex, '#000000', -amt);
}

/** #rrggbb + alpha -> rgba() string. */
export function withAlpha(hex: string, a: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function palOf(color: ColorKey): Pal {
  return color === 'mystery' ? MYSTERY_COLORS : PALETTE[color] ?? MYSTERY_COLORS;
}

// ---------------------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------------------

const K = 0.5523; // cubic bezier circle constant

/**
 * Adds a rounded rectangle sub-path (no beginPath). r is a radius or [tl, tr, br, bl].
 * (CanvasRenderingContext2D.roundRect is avoided for old Android WebViews.)
 */
export function roundRectPath(ctx: Ctx, x: number, y: number, w: number, h: number, r: number | readonly number[]): void {
  const m = Math.max(0, Math.min(w, h) / 2);
  const rr = typeof r === 'number' ? [r, r, r, r] : r;
  const tl = Math.min(m, Math.max(0, rr[0]));
  const tr = Math.min(m, Math.max(0, rr[1]));
  const br = Math.min(m, Math.max(0, rr[2]));
  const bl = Math.min(m, Math.max(0, rr[3]));
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr > 0) ctx.bezierCurveTo(x + w - tr * (1 - K), y, x + w, y + tr * (1 - K), x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  if (br > 0) ctx.bezierCurveTo(x + w, y + h - br * (1 - K), x + w - br * (1 - K), y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  if (bl > 0) ctx.bezierCurveTo(x + bl * (1 - K), y + h, x, y + h - bl * (1 - K), x, y + h - bl);
  ctx.lineTo(x, y + tl);
  if (tl > 0) ctx.bezierCurveTo(x, y + tl * (1 - K), x + tl * (1 - K), y, x + tl, y);
  ctx.closePath();
}

/**
 * Body outline: a rectangle with independently rounded front (top) and rear (bottom)
 * corners and optionally convex front/rear faces. Spans exactly x0..x1, y0..y1.
 */
function bodyPath(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, rF: number, rR: number, bulgeF: number, bulgeR: number): void {
  const m = Math.min(x1 - x0, y1 - y0) / 2;
  rF = Math.max(0.001, Math.min(rF, m));
  rR = Math.max(0.001, Math.min(rR, m));
  const yt = y0 + bulgeF;
  const yb = y1 - bulgeR;
  const cx = (x0 + x1) / 2;
  ctx.moveTo(x0, yt + rF);
  ctx.bezierCurveTo(x0, yt + rF * (1 - K), x0 + rF * (1 - K), yt, x0 + rF, yt);
  if (bulgeF > 0) ctx.quadraticCurveTo(cx, y0 - bulgeF, x1 - rF, yt);
  else ctx.lineTo(x1 - rF, yt);
  ctx.bezierCurveTo(x1 - rF * (1 - K), yt, x1, yt + rF * (1 - K), x1, yt + rF);
  ctx.lineTo(x1, yb - rR);
  ctx.bezierCurveTo(x1, yb - rR * (1 - K), x1 - rR * (1 - K), yb, x1 - rR, yb);
  if (bulgeR > 0) ctx.quadraticCurveTo(cx, y1 + bulgeR, x0 + rR, yb);
  else ctx.lineTo(x0 + rR, yb);
  ctx.bezierCurveTo(x0 + rR * (1 - K), yb, x0, yb - rR * (1 - K), x0, yb - rR);
  ctx.closePath();
}

function circle(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

function fillCircle(ctx: Ctx, x: number, y: number, r: number, style: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = style;
  ctx.fill();
}

/**
 * Adds the colour-blind glyph as a sub-path centred on (cx, cy), fitting a circle of
 * radius r. Fill with the default nonzero rule (the ring is wound to leave a hole).
 */
export function glyphPath(ctx: Ctx, g: Glyph, cx: number, cy: number, r: number): void {
  switch (g) {
    case 'circle':
      circle(ctx, cx, cy, r * 0.82);
      break;
    case 'square':
      roundRectPath(ctx, cx - r * 0.72, cy - r * 0.72, r * 1.44, r * 1.44, r * 0.18);
      break;
    case 'triangle': {
      const h = r * 0.95;
      ctx.moveTo(cx, cy - h);
      ctx.lineTo(cx + r * 0.95, cy + h * 0.72);
      ctx.lineTo(cx - r * 0.95, cy + h * 0.72);
      ctx.closePath();
      break;
    }
    case 'diamond':
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r * 0.78, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r * 0.78, cy);
      ctx.closePath();
      break;
    case 'star': {
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rad = i % 2 === 0 ? r : r * 0.45;
        const x = cx + Math.cos(a) * rad;
        const y = cy + Math.sin(a) * rad * 1.0 + r * 0.06;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      break;
    }
    case 'plus': {
      const a = r * 0.3;
      const b = r * 0.88;
      ctx.moveTo(cx - a, cy - b);
      ctx.lineTo(cx + a, cy - b);
      ctx.lineTo(cx + a, cy - a);
      ctx.lineTo(cx + b, cy - a);
      ctx.lineTo(cx + b, cy + a);
      ctx.lineTo(cx + a, cy + a);
      ctx.lineTo(cx + a, cy + b);
      ctx.lineTo(cx - a, cy + b);
      ctx.lineTo(cx - a, cy + a);
      ctx.lineTo(cx - b, cy + a);
      ctx.lineTo(cx - b, cy - a);
      ctx.lineTo(cx - a, cy - a);
      ctx.closePath();
      break;
    }
    case 'heart': {
      const top = cy - r * 0.42;
      ctx.moveTo(cx, cy + r * 0.9);
      ctx.bezierCurveTo(cx - r * 0.35, cy + r * 0.55, cx - r * 1.0, cy + r * 0.15, cx - r * 0.95, top + r * 0.05);
      ctx.bezierCurveTo(cx - r * 0.9, cy - r * 1.05, cx - r * 0.1, cy - r * 1.0, cx, top);
      ctx.bezierCurveTo(cx + r * 0.1, cy - r * 1.0, cx + r * 0.9, cy - r * 1.05, cx + r * 0.95, top + r * 0.05);
      ctx.bezierCurveTo(cx + r * 1.0, cy + r * 0.15, cx + r * 0.35, cy + r * 0.55, cx, cy + r * 0.9);
      ctx.closePath();
      break;
    }
    case 'bolt':
      ctx.moveTo(cx + r * 0.22, cy - r);
      ctx.lineTo(cx - r * 0.62, cy + r * 0.12);
      ctx.lineTo(cx - r * 0.04, cy + r * 0.12);
      ctx.lineTo(cx - r * 0.26, cy + r);
      ctx.lineTo(cx + r * 0.64, cy - r * 0.18);
      ctx.lineTo(cx + r * 0.06, cy - r * 0.18);
      ctx.closePath();
      break;
    case 'ring':
      ctx.moveTo(cx + r * 0.86, cy);
      ctx.arc(cx, cy, r * 0.86, 0, Math.PI * 2, false);
      ctx.moveTo(cx + r * 0.44, cy);
      ctx.arc(cx, cy, r * 0.44, Math.PI * 2, 0, true);
      break;
  }
}

/** Draws a glyph with an optional outline (outline drawn first, under the fill). */
export function drawGlyph(ctx: Ctx, g: Glyph, cx: number, cy: number, r: number, fill: string, outline?: string, outlineW = 0): void {
  ctx.beginPath();
  glyphPath(ctx, g, cx, cy, r);
  if (outline && outlineW > 0) {
    ctx.lineJoin = 'round';
    ctx.lineWidth = outlineW;
    ctx.strokeStyle = outline;
    ctx.stroke();
  }
  ctx.fillStyle = fill;
  ctx.fill();
}

/**
 * Text helper that works in lot units without relying on fractional font sizes:
 * the font is laid out at 100x and scaled down. Centred both ways on (x, y) using real
 * glyph bounds where available.
 */
export function unitText(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  size: number,
  fill: string,
  opts: { weight?: string | number; stroke?: string; strokeW?: number; align?: CanvasTextAlign; spacing?: number } = {},
): void {
  const k = 100;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1 / k, 1 / k);
  ctx.font = `${opts.weight ?? 800} ${Math.round(size * k)}px ${UI_FONT}`;
  ctx.textAlign = opts.align ?? 'center';
  ctx.textBaseline = 'alphabetic';
  const m = ctx.measureText(text);
  const asc = m.actualBoundingBoxAscent;
  const desc = m.actualBoundingBoxDescent;
  const dy = asc !== undefined && desc !== undefined && asc + desc > 0 ? (asc - desc) / 2 : size * k * 0.36;
  const sp = opts.spacing ?? 0;
  const draw = (fn: (t: string, x: number, y: number) => void) => {
    if (!sp) {
      fn(text, 0, dy);
      return;
    }
    // Manual letter spacing (canvas letterSpacing is too new for old WebViews).
    const widths = Array.from(text, (ch) => ctx.measureText(ch).width);
    const total = widths.reduce((a, b) => a + b, 0) + sp * k * (text.length - 1);
    let cx = -total / 2;
    const saved = ctx.textAlign;
    ctx.textAlign = 'left';
    Array.from(text).forEach((ch, i) => {
      fn(ch, cx, dy);
      cx += widths[i] + sp * k;
    });
    ctx.textAlign = saved;
  };
  if (opts.stroke && opts.strokeW) {
    ctx.lineJoin = 'round';
    ctx.lineWidth = opts.strokeW * k;
    ctx.strokeStyle = opts.stroke;
    draw((t, a, b) => ctx.strokeText(t, a, b));
  }
  ctx.fillStyle = fill;
  draw((t, a, b) => ctx.fillText(t, a, b));
  ctx.restore();
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

/** Device pixels per lot unit of the current transform (rotation-safe). */
function deviceScale(ctx: Ctx): number {
  const m = ctx.getTransform();
  return Math.hypot(m.a, m.b) || 1;
}

/** Rotate the context so local drawing at (x, y) reads upright on screen. */
function uprightAt(ctx: Ctx, x: number, y: number): void {
  const m = ctx.getTransform();
  const ang = Math.atan2(m.b, m.a);
  ctx.translate(x, y);
  if (Math.abs(ang) > 1e-4) ctx.rotate(-ang);
}

// ---------------------------------------------------------------------------------------
// Vehicle layout (shared by the baked body sprite and the per-frame overlay)
// ---------------------------------------------------------------------------------------

type FeatureType = 'hatch' | 'ac' | 'sign' | 'grille' | 'skylight';

interface Feature {
  t: FeatureType;
  y: number;
  w: number;
  h: number;
}

interface Section {
  y0: number;
  y1: number;
  nose: boolean;
  tail: boolean;
  /** Corner radii at the front / rear of this section. */
  rF: number;
  rR: number;
  /** Half width of this section when narrower than the vehicle (ambulance cab). */
  hw?: number;
}

/** Emergency vehicles paint their own livery whatever colour they are given. */
type Livery = 'fire' | 'ambulance';

interface VLayout {
  kind: VehicleKind;
  hw: number;
  hl: number;
  sections: Section[];
  joint: { y0: number; y1: number } | null;
  axles: number[];
  /** Twin rear tyres (wider wheel boxes) on the last axle. */
  dualRear: boolean;
  /** Windscreen depth from the nose. */
  ws: number;
  /** Bonnet depth ahead of the windscreen (van-style minibus), 0 for flat-fronted buses. */
  bonnet: number;
  /** Distance from body edge to roof panel. */
  roofInset: number;
  pips: { x: number; y: number }[];
  pipR: number;
  glyph: { x: number; y: number; r: number };
  badge: { x: number; y: number };
  mystery: { x: number; y: number; s: number }[];
  features: Feature[];
  mirrorsY: number;
  livery: Livery | null;
  /** Blue light bar centre line and width (emergency vehicles). */
  lightBar: { y: number; w: number } | null;
}

const PIP_R = 0.066;
const PIP_COL = 0.148;
const PIP_ROW = 0.205;

function pipRows(first: number, rows: number, col = PIP_COL): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let r = 0; r < rows; r++) {
    out.push({ x: -col, y: first + r * PIP_ROW });
    out.push({ x: col, y: first + r * PIP_ROW });
  }
  return out;
}

function buildLayout(kind: VehicleKind): VLayout {
  const spec = KIND_SPECS[kind];
  const hw = spec.width / 2;
  const hl = spec.length / 2;
  const base = { kind, hw, hl, joint: null, pipR: PIP_R, roofInset: 0.118, bonnet: 0, dualRear: false, livery: null, lightBar: null };
  switch (kind) {
    case 'mini':
      // The 4-seat 1980s car (1.3 long): bonnet, glasshouse with the 2 x 2 seat pips on its
      // roof, boot. Same pip positions as the 2.5D car (CAR_PIPS).
      return {
        ...base,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.12, rR: 0.1 }],
        axles: [-0.38, 0.38],
        bonnet: 0.37,
        ws: 0.55,
        pips: pipRows(0.0175, 2),
        glyph: { x: 0, y: 0.12, r: 0.13 },
        badge: { x: 0, y: 0.12 },
        mystery: [{ x: 0, y: 0.12, s: 0.42 }],
        features: [],
        mirrorsY: -0.25,
      };
    case 'midi':
      // 1.95 long: three pip rows, one AC pod, rear grille.
      return {
        ...base,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.19, rR: 0.12 }],
        axles: [-hl + 0.37, hl - 0.4],
        ws: 0.29,
        pips: pipRows(-0.47, 3),
        glyph: { x: 0, y: 0.2, r: 0.15 },
        badge: { x: 0, y: -0.06 },
        mystery: [{ x: 0, y: -0.04, s: 0.72 }],
        features: [
          { t: 'ac', y: 0.47, w: 0.46, h: 0.32 },
          { t: 'grille', y: 0.83, w: 0.34, h: 0.1 },
        ],
        mirrorsY: -hl + 0.17,
      };
    case 'city':
      // 2.6 long (twice the minibus): sign, two AC pods, four pip rows.
      return {
        ...base,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.15, rR: 0.1 }],
        axles: [-hl + 0.45, hl - 0.6],
        ws: 0.26,
        pips: pipRows(-0.42, 4),
        glyph: { x: 0, y: 0.5, r: 0.15 },
        badge: { x: 0, y: -0.05 },
        mystery: [{ x: 0, y: -0.02, s: 0.8 }],
        features: [
          { t: 'sign', y: -0.965, w: 0.56, h: 0.075 },
          { t: 'ac', y: -0.715, w: 0.48, h: 0.3 },
          { t: 'ac', y: 0.82, w: 0.48, h: 0.3 },
          { t: 'grille', y: 1.15, w: 0.36, h: 0.1 },
        ],
        mirrorsY: -hl + 0.16,
      };
    case 'double':
      // Same 2.6 footprint as the city bus, 12 seats: six pip rows inside the upper-deck roof.
      return {
        ...base,
        roofInset: 0.164,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.14, rR: 0.12 }],
        axles: [-hl + 0.45, hl - 0.6],
        ws: 0.36,
        pips: pipRows(-0.73, 6, 0.13),
        glyph: { x: 0, y: 0.72, r: 0.13 },
        badge: { x: 0, y: -0.2 },
        mystery: [{ x: 0, y: -0.1, s: 0.74 }],
        features: [
          { t: 'skylight', y: 0.72, w: 0.3, h: 0.2 },
          { t: 'grille', y: 1.0, w: 0.34, h: 0.09 },
        ],
        mirrorsY: -hl + 0.2,
      };
    case 'bendy': {
      // Retired from the level set; still drawable for old data.
      const j0 = 0.2;
      const j1 = 0.44;
      return {
        ...base,
        joint: { y0: j0, y1: j1 },
        sections: [
          { y0: -hl, y1: j0, nose: true, tail: false, rF: 0.15, rR: 0.05 },
          { y0: j1, y1: hl, nose: false, tail: true, rF: 0.05, rR: 0.1 },
        ],
        axles: [-hl + 0.43, -0.14, hl - 0.36],
        ws: 0.26,
        pips: [...pipRows(-0.78, 3), ...pipRows(0.64, 3)],
        glyph: { x: 0, y: -0.1, r: 0.15 },
        badge: { x: 0, y: -0.45 },
        mystery: [
          { x: 0, y: -0.5, s: 0.78 },
          { x: 0, y: 0.95, s: 0.6 },
        ],
        features: [
          { t: 'sign', y: -1.29, w: 0.56, h: 0.075 },
          { t: 'ac', y: -1.05, w: 0.48, h: 0.3 },
          { t: 'grille', y: 1.4, w: 0.36, h: 0.1 },
        ],
        mirrorsY: -hl + 0.16,
      };
    }
    case 'fire':
      // Fire engine: crew cab with a blue light bar, roof ladder down the centre line with
      // the 8 seat pips in two columns either side of it, hose reel at the back.
      return {
        ...base,
        livery: 'fire',
        lightBar: { y: -hl + 0.24 + 0.09, w: hw * 1.5 },
        dualRear: true,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.11, rR: 0.07 }],
        axles: [-hl + 0.42, hl - 0.6],
        ws: 0.24,
        pips: pipRows(-0.31, 4, 0.236),
        glyph: { x: 0, y: -0.72, r: 0.14 },
        badge: { x: 0, y: -0.72 },
        mystery: [],
        features: [],
        mirrorsY: -hl + 0.19,
      };
    case 'ambulance':
      // UK-style box ambulance: narrow van cab, wide box body with Battenburg sides,
      // light bar over the cab, 6 seat pips and a star of life on the roof.
      return {
        ...base,
        livery: 'ambulance',
        lightBar: { y: -0.56 + 0.07, w: hw * 1.45 },
        bonnet: 0.15,
        sections: [
          { y0: -hl, y1: -0.42, nose: true, tail: false, rF: 0.22, rR: 0.04, hw: hw - 0.05 },
          { y0: -0.56, y1: hl, nose: false, tail: true, rF: 0.07, rR: 0.07 },
        ],
        axles: [-hl + 0.3, hl - 0.33],
        ws: 0.4,
        pips: pipRows(-0.12, 3),
        glyph: { x: 0, y: 0.66, r: 0.14 },
        badge: { x: 0, y: -0.1 },
        mystery: [],
        features: [],
        mirrorsY: -hl + 0.31,
      };
  }
}

const LAYOUTS = new Map<VehicleKind, VLayout>();
function layoutOf(kind: VehicleKind): VLayout {
  let l = LAYOUTS.get(kind);
  if (!l) {
    l = buildLayout(kind);
    LAYOUTS.set(kind, l);
  }
  return l;
}

/** Vehicle-local centre of roof seat pip `seat` (0-based, front row first, left then right). */
export function seatPosition(kind: VehicleKind, seat: number): { x: number; y: number } {
  const p = layoutOf(kind).pips;
  const s = p[Math.max(0, Math.min(p.length - 1, seat))];
  return { x: s.x, y: s.y };
}

// ---------------------------------------------------------------------------------------
// Vehicle body painting (baked once per kind/colour/scale)
// ---------------------------------------------------------------------------------------

const GLASS_DARK = '#1b2633';
const GLASS_MID = '#2e4155';
const TYRE = '#262a31';
const CHROME = '#e9edf2';

function drawWheel(ctx: Ctx, x: number, y: number, dbl: boolean): void {
  const w = 0.1;
  const h = dbl ? 0.24 : 0.22;
  ctx.beginPath();
  roundRectPath(ctx, x - w / 2, y - h / 2, w, h, 0.035);
  ctx.fillStyle = TYRE;
  ctx.fill();
  // Tread hints.
  ctx.strokeStyle = 'rgba(255,255,255,0.13)';
  ctx.lineWidth = 0.012;
  ctx.beginPath();
  for (let k = -2; k <= 2; k++) {
    ctx.moveTo(x - w / 2 + 0.012, y + k * 0.045);
    ctx.lineTo(x + w / 2 - 0.012, y + k * 0.045);
  }
  ctx.stroke();
}

/** Half width of the body at local y (the ambulance cab is narrower than its box). */
function hwAt(lay: VLayout, y: number): number {
  for (const s of lay.sections) if (y >= s.y0 && y <= s.y1) return s.hw ?? lay.hw;
  return lay.hw;
}

function drawMirrors(ctx: Ctx, lay: VLayout, pal: Pal): void {
  const y = lay.mirrorsY;
  const hw = hwAt(lay, y);
  for (const s of [-1, 1]) {
    // Short arm out from the body side, mirror head held alongside the windscreen.
    ctx.beginPath();
    ctx.moveTo(s * (hw - 0.015), y + 0.035);
    ctx.lineTo(s * (hw + 0.05), y + 0.01);
    ctx.lineWidth = 0.022;
    ctx.lineCap = 'round';
    ctx.strokeStyle = shadeColor(pal.dark, -0.2);
    ctx.stroke();
    ctx.beginPath();
    roundRectPath(ctx, s > 0 ? hw + 0.035 : -hw - 0.035 - 0.042, y - 0.06, 0.042, 0.1, 0.018);
    ctx.fillStyle = '#2a2e36';
    ctx.fill();
    ctx.beginPath();
    roundRectPath(ctx, s > 0 ? hw + 0.045 : -hw - 0.045 - 0.016, y - 0.048, 0.016, 0.06, 0.008);
    ctx.fillStyle = 'rgba(200,222,240,0.6)';
    ctx.fill();
  }
}

/** Symmetric across-the-width bevel gradient. */
function bevelX(ctx: Ctx, x0: number, x1: number, edge: string, mid: string, centre: string): CanvasGradient {
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  g.addColorStop(0, edge);
  g.addColorStop(0.16, mid);
  g.addColorStop(0.5, centre);
  g.addColorStop(0.84, mid);
  g.addColorStop(1, edge);
  return g;
}

function sectionBody(ctx: Ctx, lay: VLayout, s: Section, inset: number): void {
  const hw = s.hw ?? lay.hw;
  const bF = s.nose ? 0.03 : 0;
  const bR = s.tail ? 0.012 : 0;
  ctx.beginPath();
  bodyPath(ctx, -hw + inset, s.y0 + inset, hw - inset, s.y1 - inset, s.rF - inset * 0.8, s.rR - inset * 0.8, bF, bR);
}

function paintTail(ctx: Ctx, hw: number, y: number, pal: Pal): void {
  // Rear bumper and tail lights.
  ctx.beginPath();
  roundRectPath(ctx, -hw + 0.1, y - 0.045, hw * 2 - 0.2, 0.04, 0.015);
  ctx.fillStyle = shadeColor(pal.dark, -0.25);
  ctx.fill();
  for (const side of [-1, 1]) {
    ctx.beginPath();
    roundRectPath(ctx, side < 0 ? -hw + 0.035 : hw - 0.035 - 0.1, y - 0.05, 0.1, 0.045, 0.018);
    ctx.fillStyle = '#ff3a2f';
    ctx.fill();
    ctx.beginPath();
    roundRectPath(ctx, side < 0 ? -hw + 0.05 : hw - 0.05 - 0.05, y - 0.042, 0.05, 0.016, 0.008);
    ctx.fillStyle = '#ffb3a8';
    ctx.fill();
  }
}

/** Glass strip with body-coloured pillars every ~0.3 units. */
function windowStrip(ctx: Ctx, x: number, w: number, y0: number, y1: number, pillar: string, darkOutside: boolean): void {
  ctx.beginPath();
  roundRectPath(ctx, x, y0, w, y1 - y0, w * 0.45);
  const g = ctx.createLinearGradient(x, 0, x + w, 0);
  g.addColorStop(0, darkOutside ? GLASS_DARK : GLASS_MID);
  g.addColorStop(1, darkOutside ? GLASS_MID : GLASS_DARK);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.fillStyle = pillar;
  const n = Math.max(2, Math.round((y1 - y0) / 0.3));
  const step = (y1 - y0) / n;
  for (let i = 1; i < n; i++) ctx.fillRect(x - 0.002, y0 + i * step - 0.016, w + 0.004, 0.032);
}

/** Raised roof panel: dark seam, light symmetric bevel fill and a white inner rim. */
function roofPanel(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, r: number, pal: Pal, tint: number): void {
  ctx.beginPath();
  roundRectPath(ctx, x0, y0, x1 - x0, y1 - y0, r);
  ctx.fillStyle = withAlpha(pal.dark, 0.5);
  ctx.fill();
  ctx.beginPath();
  roundRectPath(ctx, x0 + 0.012, y0 + 0.012, x1 - x0 - 0.024, y1 - y0 - 0.024, r - 0.01);
  ctx.fillStyle = bevelX(ctx, x0, x1, mixColor(pal.base, pal.light, tint * 0.55), mixColor(pal.base, pal.light, tint * 0.85), mixColor(pal.base, pal.light, tint));
  ctx.fill();
  // Symmetric glossy sheen down the roof's centre line (toy-plastic look).
  const cx = (x0 + x1) / 2;
  const gw = (x1 - x0) * 0.5;
  const sheen = ctx.createLinearGradient(cx - gw, 0, cx + gw, 0);
  sheen.addColorStop(0, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.16)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.beginPath();
  roundRectPath(ctx, x0 + 0.03, y0 + 0.03, x1 - x0 - 0.06, y1 - y0 - 0.06, r - 0.02);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 0.012;
  ctx.beginPath();
  roundRectPath(ctx, x0 + 0.024, y0 + 0.024, x1 - x0 - 0.048, y1 - y0 - 0.048, r - 0.02);
  ctx.stroke();
}

function paintSection(ctx: Ctx, lay: VLayout, s: Section, pal: Pal): void {
  const { hw } = lay;
  // Outer trim.
  sectionBody(ctx, lay, s, 0);
  ctx.fillStyle = pal.dark;
  ctx.fill();
  // Body shoulder with a symmetric cylindrical bevel.
  sectionBody(ctx, lay, s, 0.026);
  ctx.fillStyle = bevelX(ctx, -hw, hw, shadeColor(pal.base, -0.1), pal.base, shadeColor(pal.base, 0.05));
  ctx.fill();
  // Side window strips.
  const glassTop = s.nose ? s.y0 + lay.ws + 0.05 : s.y0 + 0.07;
  const glassBot = s.tail ? s.y1 - 0.15 : s.y1 - 0.06;
  const pillar = shadeColor(pal.base, -0.04);
  windowStrip(ctx, -hw + 0.042, 0.056, glassTop, glassBot, pillar, true);
  windowStrip(ctx, hw - 0.098, 0.056, glassTop, glassBot, pillar, false);
  // Roof panel.
  const ri = lay.roofInset;
  const roofTop = s.nose ? s.y0 + lay.ws + 0.025 : s.y0 + 0.05;
  const roofBot = s.tail ? s.y1 - 0.075 : s.y1 - 0.05;
  const rr = Math.max(0.05, Math.min(s.rF, s.rR) - 0.04);
  roofPanel(ctx, -hw + ri, roofTop, hw - ri, roofBot, rr, pal, 0.8);
  if (s.tail) paintTail(ctx, hw, s.y1, pal);
}

function paintWindscreen(ctx: Ctx, lay: VLayout, pal: Pal): void {
  const s = lay.sections[0];
  const hw = s.hw ?? lay.hw;
  const top = s.y0 + 0.035 + lay.bonnet;
  const bot = s.y0 + lay.ws;
  if (lay.bonnet > 0) {
    // Van-style bonnet: grille slot at the nose and a soft centre crease.
    ctx.beginPath();
    roundRectPath(ctx, -hw * 0.42, s.y0 + 0.035, hw * 0.84, 0.04, 0.018);
    ctx.fillStyle = shadeColor(pal.dark, -0.35);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 0.01;
    ctx.beginPath();
    for (let i = 1; i < 4; i++) {
      const xx = -hw * 0.42 + (hw * 0.84 * i) / 4;
      ctx.moveTo(xx, s.y0 + 0.042);
      ctx.lineTo(xx, s.y0 + 0.068);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, s.y0 + 0.09);
    ctx.lineTo(0, top - 0.02);
    ctx.lineWidth = 0.03;
    ctx.strokeStyle = withAlpha(pal.light, 0.45);
    ctx.stroke();
  }
  ctx.save();
  sectionBody(ctx, lay, s, 0.032);
  ctx.clip();
  ctx.beginPath();
  if (lay.bonnet > 0) {
    ctx.moveTo(-hw, top + 0.05);
    ctx.quadraticCurveTo(0, top - 0.05, hw, top + 0.05);
  } else {
    ctx.moveTo(-hw, top - 0.1);
    ctx.lineTo(hw, top - 0.1);
  }
  ctx.lineTo(hw, bot - 0.02);
  ctx.quadraticCurveTo(0, bot + 0.035, -hw, bot - 0.02);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, top, 0, bot);
  g.addColorStop(0, GLASS_MID);
  g.addColorStop(1, GLASS_DARK);
  ctx.fillStyle = g;
  ctx.fill();
  glassStreaks(ctx, hw, top, bot);
  ctx.restore();
}

/** Two diagonal reflection streaks across glass spanning top..bot (caller clips). */
function glassStreaks(ctx: Ctx, hw: number, top: number, bot: number): void {
  ctx.fillStyle = 'rgba(255,255,255,0.2)';
  ctx.beginPath();
  ctx.moveTo(-hw * 0.3, top - 0.05);
  ctx.lineTo(hw * 0.05, top - 0.05);
  ctx.lineTo(-hw * 0.35, bot + 0.05);
  ctx.lineTo(-hw * 0.7, bot + 0.05);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.beginPath();
  ctx.moveTo(hw * 0.15, top - 0.05);
  ctx.lineTo(hw * 0.27, top - 0.05);
  ctx.lineTo(-hw * 0.12, bot + 0.05);
  ctx.lineTo(-hw * 0.24, bot + 0.05);
  ctx.closePath();
  ctx.fill();
}

const CREAM = '#f8f1df';

/**
 * Double-decker: reads as TALLER than the city bus thanks to a full ring of upper-deck
 * glass (panoramic front, side windows, rear window) framing a cream roof band, with the
 * lower deck visible as a thin outer window strip and a between-decks sign at the nose.
 */
function paintDoubleDecker(ctx: Ctx, lay: VLayout, pal: Pal): void {
  const { hw, hl } = lay;
  const s = lay.sections[0];
  const y0 = -hl;
  const y1 = hl;
  sectionBody(ctx, lay, s, 0);
  ctx.fillStyle = pal.dark;
  ctx.fill();
  sectionBody(ctx, lay, s, 0.024);
  ctx.fillStyle = bevelX(ctx, -hw, hw, shadeColor(pal.base, -0.12), pal.base, shadeColor(pal.base, 0.04));
  ctx.fill();

  // Lower-deck windscreen and the between-decks destination sign.
  ctx.save();
  sectionBody(ctx, lay, s, 0.03);
  ctx.clip();
  const lg = ctx.createLinearGradient(0, y0, 0, y0 + 0.075);
  lg.addColorStop(0, GLASS_MID);
  lg.addColorStop(1, GLASS_DARK);
  ctx.fillStyle = lg;
  ctx.fillRect(-hw, y0 - 0.05, hw * 2, 0.122);
  ctx.restore();
  ctx.beginPath();
  roundRectPath(ctx, -hw * 0.56, y0 + 0.083, hw * 1.12, 0.042, 0.012);
  ctx.fillStyle = '#15181d';
  ctx.fill();
  ctx.fillStyle = '#ffb21e';
  for (let i = 0; i < 6; i++) ctx.fillRect(-hw * 0.48 + i * hw * 0.165, y0 + 0.096, hw * 0.11, 0.016);

  // Lower-deck side windows (outermost, thin).
  const pillar = shadeColor(pal.base, -0.05);
  windowStrip(ctx, -hw + 0.03, 0.03, y0 + 0.4, y1 - 0.24, pillar, true);
  windowStrip(ctx, hw - 0.06, 0.03, y0 + 0.4, y1 - 0.24, pillar, false);
  // Deck seam.
  ctx.strokeStyle = withAlpha(shadeColor(pal.dark, -0.2), 0.7);
  ctx.lineWidth = 0.01;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    ctx.moveTo(side * (hw - 0.067), y0 + 0.2);
    ctx.lineTo(side * (hw - 0.067), y1 - 0.12);
  }
  ctx.stroke();

  // Upper-deck glass ring.
  const gx = hw - 0.074;
  const gTop = y0 + 0.14;
  const gBot = y1 - 0.095;
  const cx = hw - 0.13;
  const cTop = y0 + 0.36;
  const cBot = y1 - 0.17;
  ctx.beginPath();
  roundRectPath(ctx, -gx, gTop, gx * 2, gBot - gTop, [0.17, 0.17, 0.1, 0.1]);
  const gg = ctx.createLinearGradient(0, gTop, 0, cTop);
  gg.addColorStop(0, GLASS_MID);
  gg.addColorStop(1, GLASS_DARK);
  ctx.fillStyle = gg;
  ctx.fill();
  // Front panoramic pane reflections.
  ctx.save();
  ctx.beginPath();
  ctx.rect(-gx, gTop, gx * 2, cTop - gTop);
  ctx.clip();
  glassStreaks(ctx, hw, gTop, cTop);
  ctx.restore();
  // Pillars: centre front pillar, side pillars, rear corner pillars.
  ctx.fillStyle = pillar;
  ctx.fillRect(-0.014, gTop, 0.028, cTop - gTop);
  const n = Math.max(2, Math.round((cBot - cTop) / 0.3));
  const step = (cBot - cTop) / n;
  for (let i = 0; i <= n; i++) {
    const yy = cTop + i * step - 0.017;
    ctx.fillRect(-gx - 0.002, yy, gx - cx + 0.004, 0.034);
    ctx.fillRect(cx - 0.002, yy, gx - cx + 0.004, 0.034);
  }
  // Cream band (upper deck roof edge) and the roof itself.
  ctx.beginPath();
  roundRectPath(ctx, -cx, cTop, cx * 2, cBot - cTop, 0.09);
  ctx.fillStyle = CREAM;
  ctx.fill();
  ctx.strokeStyle = 'rgba(80,60,30,0.25)';
  ctx.lineWidth = 0.01;
  ctx.stroke();
  const ri = 0.034;
  roofPanel(ctx, -cx + ri, cTop + ri, cx - ri, cBot - ri, 0.065, pal, 0.62);
  // Soft dome sheen (symmetric) so the tall roof looks closer to the viewer.
  ctx.beginPath();
  roundRectPath(ctx, -cx + ri + 0.02, cTop + ri + 0.02, (cx - ri - 0.02) * 2, cBot - cTop - ri * 2 - 0.04, 0.05);
  const sh = ctx.createRadialGradient(0, 0, 0.05, 0, 0, hl * 0.9);
  sh.addColorStop(0, 'rgba(255,255,255,0.16)');
  sh.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sh;
  ctx.fill();
  paintTail(ctx, hw, y1, pal);
}

function paintLights(ctx: Ctx, lay: VLayout): void {
  const hw = lay.sections[0].hw ?? lay.hw;
  const y = lay.sections[0].y0;
  for (const side of [-1, 1]) {
    const x = side * (hw - 0.105);
    ctx.beginPath();
    ctx.ellipse(x, y + 0.042, 0.062, 0.026, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,248,214,0.45)';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(x, y + 0.04, 0.045, 0.019, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#fffbe6';
    ctx.fill();
    ctx.lineWidth = 0.008;
    ctx.strokeStyle = 'rgba(60,50,20,0.5)';
    ctx.stroke();
    // Amber indicator at the corner.
    ctx.beginPath();
    ctx.ellipse(side * (hw - 0.03), y + 0.075, 0.012, 0.022, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#ffb02e';
    ctx.fill();
  }
}

function paintJoint(ctx: Ctx, lay: VLayout): void {
  const j = lay.joint;
  if (!j) return;
  const { hw } = lay;
  const y0 = j.y0 - 0.03;
  const y1 = j.y1 + 0.03;
  const x0 = -hw + 0.035;
  const w = hw * 2 - 0.07;
  ctx.beginPath();
  roundRectPath(ctx, x0, y0, w, y1 - y0, 0.03);
  ctx.fillStyle = '#4c525c';
  ctx.fill();
  const n = 7;
  const step = (y1 - y0 - 0.02) / n;
  for (let i = 0; i < n; i++) {
    const yy = y0 + 0.01 + i * step;
    ctx.beginPath();
    roundRectPath(ctx, x0 - 0.012, yy + step * 0.12, w + 0.024, step * 0.76, step * 0.38);
    const g = ctx.createLinearGradient(0, yy, 0, yy + step);
    g.addColorStop(0, '#c3c8cf');
    g.addColorStop(0.5, '#9aa0a9');
    g.addColorStop(1, '#6d737d');
    ctx.fillStyle = g;
    ctx.fill();
  }
  // Turntable hint in the middle.
  ctx.beginPath();
  ctx.ellipse(0, (j.y0 + j.y1) / 2, 0.11, 0.05, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(40,44,52,0.35)';
  ctx.fill();
}

function paintFeature(ctx: Ctx, f: Feature, pal: Pal): void {
  const x0 = -f.w / 2;
  const y0 = f.y - f.h / 2;
  switch (f.t) {
    case 'hatch': {
      // Square roof hatch: dark rim, light lid with a raised centre ridge.
      ctx.beginPath();
      roundRectPath(ctx, x0, y0, f.w, f.h, 0.05);
      ctx.fillStyle = withAlpha(shadeColor(pal.dark, -0.2), 0.6);
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.022, y0 + 0.022, f.w - 0.044, f.h - 0.044, 0.035);
      ctx.fillStyle = bevelX(ctx, x0, x0 + f.w, '#c9ced6', '#e3e7ec', '#f4f6f8');
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.06, y0 + 0.06, f.w - 0.12, f.h - 0.12, 0.02);
      ctx.fillStyle = 'rgba(120,170,205,0.55)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 0.01;
      ctx.stroke();
      break;
    }
    case 'skylight': {
      ctx.beginPath();
      roundRectPath(ctx, x0, y0, f.w, f.h, 0.05);
      ctx.fillStyle = '#f7f1e3';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.2)';
      ctx.lineWidth = 0.01;
      ctx.stroke();
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.04, y0 + 0.04, f.w - 0.08, f.h - 0.08, 0.025);
      ctx.fillStyle = GLASS_MID;
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.fillRect(x0 + 0.06, y0 + 0.05, 0.03, f.h - 0.1);
      break;
    }
    case 'ac': {
      // Air-conditioning pod: pale rounded housing with louvre slats (no dark discs, so
      // it can never be mistaken for a seat pip).
      ctx.beginPath();
      roundRectPath(ctx, x0 - 0.012, y0 - 0.012, f.w + 0.024, f.h + 0.024, 0.09);
      ctx.fillStyle = withAlpha(shadeColor(pal.dark, -0.3), 0.45);
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0, y0, f.w, f.h, 0.08);
      ctx.fillStyle = bevelX(ctx, x0, x0 + f.w, '#c3c9d1', '#e4e8ec', '#f7f8fa');
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.045, y0 + 0.045, f.w - 0.09, f.h - 0.09, 0.04);
      ctx.fillStyle = '#d3d9df';
      ctx.fill();
      ctx.save();
      ctx.clip();
      const n = Math.max(3, Math.round((f.h - 0.09) / 0.045));
      const step = (f.h - 0.09) / n;
      ctx.lineWidth = 0.012;
      for (let i = 1; i < n; i++) {
        const yy = y0 + 0.045 + i * step;
        ctx.strokeStyle = 'rgba(95,105,120,0.55)';
        ctx.beginPath();
        ctx.moveTo(x0, yy);
        ctx.lineTo(x0 + f.w, yy);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,0.8)';
        ctx.beginPath();
        ctx.moveTo(x0, yy + 0.012);
        ctx.lineTo(x0 + f.w, yy + 0.012);
        ctx.stroke();
      }
      ctx.restore();
      break;
    }
    case 'sign': {
      // Destination sign strip: dark panel with amber dot-matrix dashes.
      ctx.beginPath();
      roundRectPath(ctx, x0, y0, f.w, f.h, 0.02);
      ctx.fillStyle = '#15181d';
      ctx.fill();
      ctx.fillStyle = '#ffb21e';
      const dashes = [0.06, 0.03, 0.08, 0.05, 0.03, 0.07, 0.04];
      const total = dashes.reduce((a, b) => a + b + 0.022, 0);
      let x = -total / 2 + 0.011;
      for (const d of dashes) {
        ctx.fillRect(x, f.y - 0.013, d, 0.026);
        x += d + 0.022;
      }
      break;
    }
    case 'grille': {
      ctx.beginPath();
      roundRectPath(ctx, x0, y0, f.w, f.h, 0.025);
      ctx.fillStyle = withAlpha(shadeColor(pal.dark, -0.3), 0.55);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 0.01;
      ctx.beginPath();
      const n = 5;
      for (let i = 1; i < n; i++) {
        const xx = x0 + (f.w * i) / n;
        ctx.moveTo(xx, y0 + 0.02);
        ctx.lineTo(xx, y0 + f.h - 0.02);
      }
      ctx.stroke();
      break;
    }
  }
}

function paintPipSockets(ctx: Ctx, lay: VLayout, pal: Pal): void {
  for (const p of lay.pips) {
    fillCircle(ctx, p.x, p.y, lay.pipR + 0.012, 'rgba(255,255,255,0.35)');
    fillCircle(ctx, p.x, p.y, lay.pipR, withAlpha(shadeColor(pal.dark, -0.35), 0.62));
    fillCircle(ctx, p.x, p.y + lay.pipR * 0.22, lay.pipR * 0.62, 'rgba(0,0,0,0.18)');
  }
}

/**
 * Mystery decal disc. The "?" itself is drawn upright by drawVehicleOverlay (color
 * 'mystery'), so it reads correctly at any heading.
 */
function paintMysteryDecal(ctx: Ctx, lay: VLayout): void {
  for (const m of lay.mystery) {
    const r = Math.min(m.s * 0.46, lay.hw - 0.13);
    ctx.beginPath();
    ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(60,68,80,0.42)';
    ctx.fill();
    ctx.setLineDash([0.05, 0.035]);
    ctx.lineWidth = 0.02;
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

// ---------------------------------------------------------------------------------------
// Emergency vehicles (own livery, whatever colour they are given)
// ---------------------------------------------------------------------------------------

/** Blood red: clearly darker than the red bus colour. */
const FIRE_RED: Pal = { base: '#990c0c', light: '#c93a32', dark: '#560404' };
const CAB_WHITE: Pal = { base: '#e6e9ee', light: '#ffffff', dark: '#8e98a4' };
const HIVIS = '#ffd21f';
const AMB_YELLOW: Pal = { base: '#f6d51f', light: '#fff38a', dark: '#9d8306' };
const AMB_ROOF: Pal = { base: '#eeece0', light: '#ffffff', dark: '#a39d83' };
const AMB_GREEN = '#13893f';
const LIFE_BLUE = '#1f5bd6';

/** Accent colours for filled seats and sockets on emergency vehicles. */
const LIVERY_PAL: Record<Livery, Pal> = { fire: FIRE_RED, ambulance: AMB_ROOF };

/**
 * Blue light bar across the roof, centred on (0, y). Lenses alternate deep and bright
 * blue with a clear centre lamp, on a dark housing.
 */
function lightBar(ctx: Ctx, y: number, w: number, h: number): void {
  const x0 = -w / 2;
  ctx.beginPath();
  roundRectPath(ctx, x0 - 0.012, y - h / 2 - 0.012, w + 0.024, h + 0.024, h * 0.5);
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fill();
  ctx.beginPath();
  roundRectPath(ctx, x0, y - h / 2, w, h, h * 0.45);
  ctx.fillStyle = '#1b2029';
  ctx.fill();
  const n = 5;
  const gap = 0.012;
  const lw = (w - 0.03 - gap * (n - 1)) / n;
  for (let i = 0; i < n; i++) {
    const lx = x0 + 0.015 + i * (lw + gap);
    const centre = i === (n - 1) / 2;
    ctx.beginPath();
    roundRectPath(ctx, lx, y - h / 2 + 0.016, lw, h - 0.032, Math.min(lw, h) * 0.35);
    const g = ctx.createLinearGradient(0, y - h / 2, 0, y + h / 2);
    if (centre) {
      g.addColorStop(0, '#ffffff');
      g.addColorStop(1, '#c9d3df');
    } else {
      g.addColorStop(0, '#8fc0ff');
      g.addColorStop(0.45, '#2f7bff');
      g.addColorStop(1, '#123fb8');
    }
    ctx.fillStyle = g;
    ctx.fill();
  }
  // Glossy highlight along the top of the lenses.
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.beginPath();
  roundRectPath(ctx, x0 + 0.03, y - h / 2 + 0.02, w - 0.06, h * 0.18, h * 0.09);
  ctx.fill();
}

/** Red/yellow rear chevrons across the tail edge (y0..y1). */
function chevrons(ctx: Ctx, hw: number, y0: number, y1: number, red: string): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(-hw, y0, hw * 2, y1 - y0);
  ctx.clip();
  ctx.fillStyle = HIVIS;
  ctx.fillRect(-hw, y0, hw * 2, y1 - y0);
  ctx.fillStyle = red;
  const h = y1 - y0;
  const step = 0.11;
  ctx.beginPath();
  for (let x = -hw - step * 2; x < hw + step; x += step * 2) {
    // Chevrons point up the centre line: left half slants one way, right half the other.
    const m = x < 0 ? 1 : -1;
    ctx.moveTo(x, y1);
    ctx.lineTo(x + step, y1);
    ctx.lineTo(x + step + m * h, y0);
    ctx.lineTo(x + m * h, y0);
    ctx.closePath();
  }
  ctx.fill();
  ctx.restore();
}

function paintFireEngine(ctx: Ctx, lay: VLayout): void {
  const { hw, hl } = lay;
  const s = lay.sections[0];
  const pal = FIRE_RED;
  const cabEnd = -hl + 0.8;
  sectionBody(ctx, lay, s, 0);
  ctx.fillStyle = pal.dark;
  ctx.fill();
  sectionBody(ctx, lay, s, 0.026);
  ctx.fillStyle = bevelX(ctx, -hw, hw, shadeColor(pal.base, -0.16), pal.base, shadeColor(pal.base, 0.07));
  ctx.fill();
  // Crew-cab side windows, then the hi-vis stripe (yellow with a white pinstripe) along
  // both flanks of the body.
  const pillar = shadeColor(pal.base, -0.05);
  windowStrip(ctx, -hw + 0.04, 0.056, -hl + lay.ws + 0.05, cabEnd - 0.06, pillar, true);
  windowStrip(ctx, hw - 0.096, 0.056, -hl + lay.ws + 0.05, cabEnd - 0.06, pillar, false);
  for (const side of [-1, 1]) {
    const xo = side > 0 ? hw - 0.078 : -hw + 0.036;
    ctx.beginPath();
    roundRectPath(ctx, xo, cabEnd + 0.01, 0.042, hl - cabEnd - 0.12, 0.018);
    ctx.fillStyle = HIVIS;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(xo + 0.016, cabEnd + 0.03, 0.01, hl - cabEnd - 0.16);
  }
  // Yellow band round the cab front, under the windscreen.
  paintWindscreen(ctx, lay, pal);
  // White cab roof carrying the light bar.
  const cabTop = -hl + lay.ws + 0.02;
  roofPanel(ctx, -hw + 0.1, cabTop, hw - 0.1, cabEnd - 0.04, 0.07, CAB_WHITE, 0.55);
  // Seam between cab and body.
  ctx.fillStyle = withAlpha(shadeColor(pal.dark, -0.4), 0.75);
  ctx.fillRect(-hw + 0.03, cabEnd - 0.02, hw * 2 - 0.06, 0.025);
  // Body roof (locker tops).
  const roofTop = cabEnd + 0.02;
  const roofBot = hl - 0.09;
  roofPanel(ctx, -hw + 0.1, roofTop, hw - 0.1, roofBot, 0.06, pal, 0.45);
  // Ladder gantry bars across the roof.
  for (const gy of [roofTop + 0.05, 0.62]) {
    ctx.beginPath();
    roundRectPath(ctx, -hw + 0.12, gy - 0.025, hw * 2 - 0.24, 0.05, 0.02);
    ctx.fillStyle = '#3a3f49';
    ctx.fill();
  }
  paintPipSockets(ctx, lay, pal);
  // Roof ladder: shadow, rails, rungs, head roller.
  const ly0 = cabEnd - 0.2;
  const ly1 = hl - 0.34;
  const rx = 0.088;
  ctx.fillStyle = 'rgba(40,0,0,0.3)';
  ctx.fillRect(-rx + 0.02, ly0 + 0.03, rx * 2 + 0.02, ly1 - ly0);
  ctx.fillStyle = '#c3c9d1';
  const step = 0.078;
  for (let y = ly0 + 0.05; y < ly1 - 0.02; y += step) ctx.fillRect(-rx, y, rx * 2, 0.02);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    roundRectPath(ctx, side * rx - 0.019, ly0, 0.038, ly1 - ly0, 0.015);
    ctx.fillStyle = '#717a86';
    ctx.fill();
    ctx.beginPath();
    roundRectPath(ctx, side * rx - 0.012, ly0 + 0.006, 0.024, ly1 - ly0 - 0.012, 0.01);
    ctx.fillStyle = '#eef1f4';
    ctx.fill();
  }
  ctx.beginPath();
  roundRectPath(ctx, -rx - 0.03, ly0 - 0.02, rx * 2 + 0.06, 0.05, 0.022);
  ctx.fillStyle = '#2a2f38';
  ctx.fill();
  // Hose reel: a drum lying across the back of the roof, hose coils seen side-on.
  const ry = hl - 0.2;
  const rh = 0.17;
  const rw = 0.27;
  ctx.beginPath();
  roundRectPath(ctx, -rw - 0.04, ry - rh / 2 - 0.02, rw * 2 + 0.08, rh + 0.04, 0.04);
  ctx.fillStyle = 'rgba(40,0,0,0.35)';
  ctx.fill();
  ctx.beginPath();
  roundRectPath(ctx, -rw, ry - rh / 2, rw * 2, rh, 0.05);
  const hg = ctx.createLinearGradient(0, ry - rh / 2, 0, ry + rh / 2);
  hg.addColorStop(0, '#6e0c09');
  hg.addColorStop(0.45, '#ef4b3c');
  hg.addColorStop(1, '#5a0807');
  ctx.fillStyle = hg;
  ctx.fill();
  ctx.strokeStyle = 'rgba(60,0,0,0.55)';
  ctx.lineWidth = 0.008;
  ctx.beginPath();
  for (let x = -rw + 0.04; x < rw - 0.02; x += 0.04) {
    ctx.moveTo(x, ry - rh / 2 + 0.01);
    ctx.lineTo(x, ry + rh / 2 - 0.01);
  }
  ctx.stroke();
  for (const side of [-1, 1]) {
    ctx.beginPath();
    roundRectPath(ctx, side * rw - 0.022, ry - rh / 2 - 0.025, 0.044, rh + 0.05, 0.018);
    ctx.fillStyle = '#d6dbe1';
    ctx.fill();
    ctx.strokeStyle = '#6d7580';
    ctx.lineWidth = 0.008;
    ctx.stroke();
  }
  // Tail: chevrons and lamps.
  chevrons(ctx, hw - 0.05, hl - 0.075, hl - 0.02, pal.base);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    roundRectPath(ctx, side < 0 ? -hw + 0.03 : hw - 0.03 - 0.07, hl - 0.07, 0.07, 0.05, 0.015);
    ctx.fillStyle = '#ff3a2f';
    ctx.fill();
  }
  // Front bumper and lamps.
  ctx.beginPath();
  roundRectPath(ctx, -hw + 0.06, -hl + 0.005, hw * 2 - 0.12, 0.035, 0.015);
  ctx.fillStyle = '#2a2e36';
  ctx.fill();
  paintLights(ctx, lay);
  if (lay.lightBar) lightBar(ctx, lay.lightBar.y, lay.lightBar.w, 0.1);
}

function paintAmbulance(ctx: Ctx, lay: VLayout): void {
  const { hw, hl } = lay;
  const [cab, box] = lay.sections;
  const cw = cab.hw ?? hw;
  const pal = AMB_YELLOW;
  // Van cab.
  sectionBody(ctx, lay, cab, 0);
  ctx.fillStyle = pal.dark;
  ctx.fill();
  sectionBody(ctx, lay, cab, 0.024);
  ctx.fillStyle = bevelX(ctx, -cw, cw, shadeColor(pal.base, -0.1), pal.base, shadeColor(pal.base, 0.08));
  ctx.fill();
  paintWindscreen(ctx, lay, pal);
  // Battenburg chequer band round the bonnet front.
  ctx.save();
  sectionBody(ctx, lay, cab, 0.024);
  ctx.clip();
  const sq = 0.055;
  for (let i = 0; i * sq < cw * 2; i++) {
    ctx.fillStyle = i % 2 ? AMB_GREEN : pal.base;
    ctx.fillRect(-cw + i * sq, cab.y0 + 0.075, sq, 0.04);
  }
  ctx.restore();
  paintLights(ctx, lay);
  // Box body: trim, yellow shoulders, Battenburg chequer down both flanks.
  sectionBody(ctx, lay, box, 0);
  ctx.fillStyle = shadeColor(pal.dark, -0.15);
  ctx.fill();
  sectionBody(ctx, lay, box, 0.022);
  ctx.fillStyle = bevelX(ctx, -hw, hw, shadeColor(pal.base, -0.1), pal.base, shadeColor(pal.base, 0.08));
  ctx.fill();
  const by0 = box.y0 + 0.07;
  const by1 = box.y1 - 0.1;
  ctx.save();
  sectionBody(ctx, lay, box, 0.022);
  ctx.clip();
  for (const side of [-1, 1]) {
    const xo = side < 0 ? -hw + 0.026 : hw - 0.026 - sq * 2;
    let row = 0;
    for (let y = by0; y < by1; y += sq, row++) {
      const hgt = Math.min(sq, by1 - y);
      for (let c = 0; c < 2; c++) {
        ctx.fillStyle = (row + c) % 2 ? AMB_GREEN : pal.base;
        ctx.fillRect(xo + c * sq, y, sq, hgt);
      }
    }
  }
  ctx.restore();
  // Roof: pale panel inside the chequer.
  const ri = 0.026 + sq * 2 + 0.012;
  roofPanel(ctx, -hw + ri, box.y0 + 0.045, hw - ri, hl - 0.075, 0.05, AMB_ROOF, 0.5);
  paintPipSockets(ctx, lay, AMB_ROOF);
  // Star of life on the roof.
  const sy = lay.glyph.y;
  const sr = 0.155;
  ctx.save();
  ctx.translate(0, sy);
  ctx.lineCap = 'butt';
  for (const [col, wd] of [
    ['#ffffff', 0.118],
    [LIFE_BLUE, 0.086],
  ] as const) {
    ctx.strokeStyle = col;
    ctx.lineWidth = wd;
    ctx.beginPath();
    for (let k = 0; k < 3; k++) {
      const a = Math.PI / 2 + (k * Math.PI) / 3;
      const r = col === LIFE_BLUE ? sr : sr + 0.016;
      ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      ctx.lineTo(-Math.cos(a) * r, -Math.sin(a) * r);
    }
    ctx.stroke();
  }
  // Rod of Asclepius: white staff with a serpent kink.
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 0.016;
  ctx.beginPath();
  ctx.moveTo(0, -sr * 0.72);
  ctx.lineTo(0, sr * 0.72);
  ctx.stroke();
  ctx.lineWidth = 0.012;
  ctx.beginPath();
  ctx.moveTo(-0.025, sr * 0.5);
  ctx.bezierCurveTo(0.04, sr * 0.3, -0.04, sr * 0.05, 0.025, -sr * 0.15);
  ctx.bezierCurveTo(0.05, -sr * 0.3, 0, -sr * 0.45, -0.015, -sr * 0.5);
  ctx.stroke();
  ctx.restore();
  // Light bar over the cab, blue corner lamps at the back.
  if (lay.lightBar) lightBar(ctx, lay.lightBar.y, lay.lightBar.w, 0.095);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    roundRectPath(ctx, side < 0 ? -hw + 0.035 : hw - 0.035 - 0.075, hl - 0.135, 0.075, 0.055, 0.02);
    ctx.fillStyle = '#2f7bff';
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fillRect(side < 0 ? -hw + 0.045 : hw - 0.045 - 0.05, hl - 0.127, 0.05, 0.012);
  }
  chevrons(ctx, hw - 0.05, hl - 0.07, hl - 0.018, '#e2231a');
  for (const side of [-1, 1]) {
    ctx.beginPath();
    roundRectPath(ctx, side < 0 ? -hw + 0.03 : hw - 0.03 - 0.065, hl - 0.065, 0.065, 0.045, 0.015);
    ctx.fillStyle = '#ff3a2f';
    ctx.fill();
  }
}

/** Legacy top-down art for the 4-seat car: bonnet, windscreen, roof, rear window, boot. */
function paintCarTopDown(ctx: Ctx, lay: VLayout, pal: Pal, mystery: boolean): void {
  const { hw, hl } = lay;
  const s = lay.sections[0];
  sectionBody(ctx, lay, s, 0);
  ctx.fillStyle = pal.dark;
  ctx.fill();
  sectionBody(ctx, lay, s, 0.022);
  ctx.fillStyle = bevelX(ctx, -hw, hw, shadeColor(pal.base, -0.1), pal.base, shadeColor(pal.base, 0.06));
  ctx.fill();
  // Bonnet creases and boot shut line.
  ctx.strokeStyle = withAlpha(pal.light, 0.5);
  ctx.lineWidth = 0.014;
  ctx.beginPath();
  for (const x of [-0.17, 0.17]) {
    ctx.moveTo(x, -hl + 0.06);
    ctx.lineTo(x, -0.32);
  }
  ctx.stroke();
  ctx.fillStyle = withAlpha(shadeColor(pal.dark, -0.4), 0.55);
  ctx.fillRect(-hw + 0.06, 0.45, hw * 2 - 0.12, 0.014);
  // Glasshouse: windscreen, side glass, rear window around the roof.
  const gw = 0.33;
  ctx.beginPath();
  ctx.moveTo(-gw, -0.28);
  ctx.lineTo(gw, -0.28);
  ctx.lineTo(gw, 0.42);
  ctx.lineTo(-gw, 0.42);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, -0.28, 0, 0.42);
  g.addColorStop(0, GLASS_MID);
  g.addColorStop(1, GLASS_DARK);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  ctx.clip();
  glassStreaks(ctx, gw, -0.28, -0.1);
  ctx.restore();
  ctx.strokeStyle = shadeColor(pal.base, -0.1);
  ctx.lineWidth = 0.03;
  ctx.stroke();
  roofPanel(ctx, -0.3, -0.1, 0.3, 0.34, 0.04, pal, 0.75);
  // Square headlamps, chrome bumpers, tail lamps.
  for (const side of [-1, 1]) {
    ctx.beginPath();
    roundRectPath(ctx, side < 0 ? -hw + 0.05 : hw - 0.05 - 0.12, -hl + 0.02, 0.12, 0.04, 0.01);
    ctx.fillStyle = '#fffbe6';
    ctx.fill();
  }
  ctx.fillStyle = CHROME;
  ctx.fillRect(-hw + 0.08, -hl - 0.005, hw * 2 - 0.16, 0.022);
  ctx.fillRect(-hw + 0.08, hl - 0.017, hw * 2 - 0.16, 0.022);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    roundRectPath(ctx, side < 0 ? -hw + 0.04 : hw - 0.04 - 0.14, hl - 0.06, 0.14, 0.035, 0.01);
    ctx.fillStyle = '#e0352b';
    ctx.fill();
  }
  if (mystery) paintMysteryDecal(ctx, lay);
  else paintPipSockets(ctx, lay, pal);
}

function paintVehicle(ctx: Ctx, kind: VehicleKind, color: ColorKey): void {
  const lay = layoutOf(kind);
  const pal = lay.livery ? LIVERY_PAL[lay.livery] : palOf(color);
  const isDouble = kind === 'double';
  lay.axles.forEach((ay, i) => {
    const dbl = isDouble || (lay.dualRear && i === lay.axles.length - 1);
    for (const side of [-1, 1]) drawWheel(ctx, side * (hwAt(lay, ay) - 0.01), ay, dbl);
  });
  drawMirrors(ctx, lay, lay.livery === 'ambulance' ? AMB_YELLOW : pal);
  if (kind === 'mini') {
    paintCarTopDown(ctx, lay, pal, color === 'mystery');
    return;
  }
  if (lay.livery === 'fire') {
    paintFireEngine(ctx, lay);
    return;
  }
  if (lay.livery === 'ambulance') {
    paintAmbulance(ctx, lay);
    return;
  }
  paintJoint(ctx, lay);
  if (isDouble) paintDoubleDecker(ctx, lay, pal);
  else {
    for (const s of lay.sections) paintSection(ctx, lay, s, pal);
    paintWindscreen(ctx, lay, pal);
  }
  paintLights(ctx, lay);
  for (const f of lay.features) paintFeature(ctx, f, pal);
  if (color === 'mystery') paintMysteryDecal(ctx, lay);
  else paintPipSockets(ctx, lay, pal);
  // Chrome grab-rail glint along the nose (symmetric).
  const s0 = lay.sections[0];
  ctx.strokeStyle = withAlpha(CHROME, 0.5);
  ctx.lineWidth = 0.01;
  ctx.beginPath();
  ctx.moveTo(-lay.hw * 0.45, s0.y0 + 0.012);
  ctx.quadraticCurveTo(0, s0.y0 - 0.005, lay.hw * 0.45, s0.y0 + 0.012);
  ctx.stroke();
}

// ---------------------------------------------------------------------------------------
// Sprite cache
// ---------------------------------------------------------------------------------------

/** Transparent padding around the body in the sprite (mirrors, wheels). */
const SPRITE_PAD = 0.13;

export class SpriteCache {
  private cache = new Map<string, VehicleSprite>();

  /** pxPerUnit = DEVICE pixels per lot unit. */
  vehicle(kind: VehicleKind, color: ColorKey, pxPerUnit: number): VehicleSprite {
    // Emergency vehicles wear one livery whatever colour (or mystery) they are given.
    const key = `${kind}|${layoutOf(kind).livery ? 'livery' : color}|${pxPerUnit.toFixed(2)}`;
    let s = this.cache.get(key);
    if (!s) {
      const spec = KIND_SPECS[kind];
      const px = Math.max(4, pxPerUnit);
      const cw = Math.ceil((spec.width + SPRITE_PAD * 2) * px);
      const ch = Math.ceil((spec.length + SPRITE_PAD * 2) * px);
      const canvas = makeCanvas(cw, ch);
      const w = cw / px;
      const h = ch / px;
      const ctx = canvas.getContext('2d')!;
      ctx.setTransform(px, 0, 0, px, (w / 2) * px, (h / 2) * px);
      paintVehicle(ctx, kind, color);
      s = { canvas, w, h };
      if (this.cache.size > 400) this.cache.clear();
      this.cache.set(key, s);
    }
    return s;
  }

  clear(): void {
    this.cache.clear();
  }
}

// ---------------------------------------------------------------------------------------
// Shadows
// ---------------------------------------------------------------------------------------

interface ShadowSprite {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
}

const shadowCache = new Map<string, ShadowSprite>();

function bucketPx(px: number): number {
  // Geometric buckets (~6%) keep caches small while zoom animates.
  return Math.max(4, Math.round(Math.pow(1.06, Math.round(Math.log(px) / Math.log(1.06)))));
}

/** 0 for ordinary single-deck height, 1 for the double-decker; emergency vehicles in between. */
function tallness(kind: VehicleKind): number {
  return Math.max(0, Math.min(1, (KIND_SPECS[kind].height - 0.85) / 0.5));
}

function shadowSprite(kind: VehicleKind, px: number, soft: boolean): ShadowSprite {
  const key = `${kind}|${px}|${soft ? 1 : 0}`;
  let s = shadowCache.get(key);
  if (s) return s;
  const lay = layoutOf(kind);
  const spec = KIND_SPECS[kind];
  const blur = soft ? 0.02 + spec.height * 0.075 : 0.03;
  const grow = soft ? 0.02 + 0.03 * tallness(kind) : 0.0;
  const pad = blur * 2.2 + grow + 0.05;
  const cw = Math.ceil((spec.width + pad * 2) * px);
  const ch = Math.ceil((spec.length + pad * 2) * px);
  const canvas = makeCanvas(cw, ch);
  const ctx = canvas.getContext('2d')!;
  const w = cw / px;
  const h = ch / px;
  // Draw the silhouette far off-canvas and keep only its blurred shadow.
  const OFF = 10000;
  ctx.setTransform(px, 0, 0, px, (w / 2) * px - OFF, (h / 2) * px);
  ctx.shadowColor = 'rgba(0,0,0,1)';
  ctx.shadowBlur = blur * px;
  ctx.shadowOffsetX = OFF;
  ctx.fillStyle = '#000';
  for (const sec of lay.sections) {
    ctx.beginPath();
    const hw = sec.hw ?? lay.hw;
    bodyPath(ctx, -hw - grow, sec.y0 - grow, hw + grow, sec.y1 + grow, sec.rF, sec.rR, 0, 0);
    ctx.fill();
  }
  if (lay.joint) ctx.fillRect(-lay.hw + 0.04, lay.joint.y0 - 0.05, lay.hw * 2 - 0.08, lay.joint.y1 - lay.joint.y0 + 0.1);
  s = { canvas, w, h };
  if (shadowCache.size > 200) shadowCache.clear();
  shadowCache.set(key, s);
  return s;
}

/**
 * Recommended screen-space shadow offset (lot units, down-right) for a vehicle kind.
 * The game scene applies its own equivalent offset (SHADOW_DX/DY * height).
 */
export function shadowOffset(kind: VehicleKind): { dx: number; dy: number } {
  const h = KIND_SPECS[kind].height;
  return { dx: 0.07 * h, dy: 0.11 * h };
}

/**
 * Soft drop shadow silhouette for a vehicle, drawn CENTRED in vehicle-local space (call it
 * before the body). The caller positions it: translate by a screen-space down-right
 * offset (see shadowOffset) before rotating. Taller kinds get a larger, softer shadow
 * (the double-decker's is noticeably bigger and blurrier).
 */
export function drawVehicleShadow(ctx: CanvasRenderingContext2D, kind: VehicleKind): void {
  const px = bucketPx(deviceScale(ctx));
  const prevAlpha = ctx.globalAlpha;
  // Denser core plus a soft penumbra.
  const tall = tallness(kind);
  const core = shadowSprite(kind, px, false);
  ctx.globalAlpha = prevAlpha * (0.2 - 0.06 * tall);
  ctx.drawImage(core.canvas, -core.w / 2, -core.h / 2, core.w, core.h);
  const soft = shadowSprite(kind, px, true);
  ctx.globalAlpha = prevAlpha * (0.22 + 0.08 * tall);
  ctx.drawImage(soft.canvas, -soft.w / 2, -soft.h / 2, soft.w, soft.h);
  ctx.globalAlpha = prevAlpha;
}

// ---------------------------------------------------------------------------------------
// Per-frame overlay: seat pips, colour glyph, wheel clamp
// ---------------------------------------------------------------------------------------

function drawFilledPip(ctx: Ctx, x: number, y: number, r: number, pal: Pal, livery: Livery | null): void {
  if (livery === 'fire') {
    // A firefighter's yellow helmet seen from above: dark rim, glossy dome, centre comb.
    fillCircle(ctx, x, y, r * 1.55, 'rgba(255,240,170,0.35)');
    fillCircle(ctx, x, y, r * 1.2, '#2a1f05');
    ctx.beginPath();
    ctx.arc(x, y, r * 1.02, 0, Math.PI * 2);
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r * 1.05);
    g.addColorStop(0, '#fff6b8');
    g.addColorStop(0.55, '#ffd21f');
    g.addColorStop(1, '#d99a00');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.fillStyle = 'rgba(150,95,0,0.7)';
    ctx.fillRect(x - r * 0.14, y - r * 0.85, r * 0.28, r * 1.7);
    return;
  }
  if (livery === 'ambulance') {
    // Paramedic green with a white cross.
    fillCircle(ctx, x, y, r * 1.55, 'rgba(255,255,255,0.4)');
    fillCircle(ctx, x, y, r * 1.2, '#0b3d20');
    ctx.beginPath();
    ctx.arc(x, y, r * 1.02, 0, Math.PI * 2);
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r * 1.05);
    g.addColorStop(0, '#62d68c');
    g.addColorStop(1, '#17803f');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x - r * 0.62, y - r * 0.2, r * 1.24, r * 0.4);
    ctx.fillRect(x - r * 0.2, y - r * 0.62, r * 0.4, r * 1.24);
    return;
  }
  // Bright "lit" seat: soft halo, dark rim, solid white face with a faint cool edge.
  fillCircle(ctx, x, y, r * 1.6, 'rgba(255,255,255,0.28)');
  fillCircle(ctx, x, y, r * 1.18, shadeColor(pal.dark, -0.35));
  ctx.beginPath();
  ctx.arc(x, y, r * 1.0, 0, Math.PI * 2);
  const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.35, r * 0.1, x, y, r);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.7, '#ffffff');
  g.addColorStop(1, '#dfe8f2');
  ctx.fillStyle = g;
  ctx.fill();
}

function drawClamp(ctx: Ctx, lay: VLayout, left: number, time: number): void {
  const { hw } = lay;
  const wy = lay.axles[0];
  const wx = -(hw - 0.01);
  // Chunky yellow wheel clamp over the front-left tyre, with a locking arm onto the body.
  const INK = '#1d2027';
  const YEL = '#ffd21f';
  ctx.save();
  ctx.lineJoin = 'round';
  // Locking arm reaching onto the body.
  ctx.beginPath();
  roundRectPath(ctx, wx, wy - 0.05, 0.22, 0.1, 0.04);
  ctx.fillStyle = INK;
  ctx.fill();
  ctx.beginPath();
  roundRectPath(ctx, wx + 0.012, wy - 0.035, 0.195, 0.07, 0.03);
  ctx.fillStyle = YEL;
  ctx.fill();
  // Claw around the tyre.
  ctx.beginPath();
  roundRectPath(ctx, wx - 0.13, wy - 0.185, 0.2, 0.37, 0.07);
  ctx.fillStyle = INK;
  ctx.fill();
  ctx.beginPath();
  roundRectPath(ctx, wx - 0.113, wy - 0.168, 0.166, 0.336, 0.055);
  const g0 = ctx.createLinearGradient(wx - 0.11, 0, wx + 0.05, 0);
  g0.addColorStop(0, '#ffe55c');
  g0.addColorStop(1, '#f5b800');
  ctx.fillStyle = g0;
  ctx.fill();
  // Hazard bars and the round lock barrel.
  ctx.fillStyle = INK;
  ctx.fillRect(wx - 0.113, wy - 0.105, 0.166, 0.028);
  ctx.fillRect(wx - 0.113, wy + 0.077, 0.166, 0.028);
  fillCircle(ctx, wx - 0.03, wy, 0.052, INK);
  fillCircle(ctx, wx - 0.03, wy, 0.032, '#c9cfd8');
  ctx.fillStyle = INK;
  ctx.fillRect(wx - 0.036, wy - 0.018, 0.012, 0.036);
  ctx.restore();

  // Round counter badge, kept upright on screen.
  const pulse = 1 + 0.04 * Math.sin(time * 4);
  const b = lay.badge;
  ctx.save();
  uprightAt(ctx, b.x, b.y);
  const R = 0.2 * pulse;
  fillCircle(ctx, 0.02, 0.03, R + 0.02, 'rgba(0,0,0,0.3)');
  fillCircle(ctx, 0, 0, R + 0.025, '#1d2027');
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  const g = ctx.createRadialGradient(-R * 0.3, -R * 0.35, R * 0.1, 0, 0, R);
  g.addColorStop(0, '#fff07a');
  g.addColorStop(1, '#ffc800');
  ctx.fillStyle = g;
  ctx.fill();
  // Hazard ticks around the rim.
  ctx.strokeStyle = '#1d2027';
  ctx.lineWidth = 0.022;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 + Math.PI / 8;
    ctx.moveTo(Math.cos(a) * R * 0.82, Math.sin(a) * R * 0.82);
    ctx.lineTo(Math.cos(a) * R, Math.sin(a) * R);
  }
  ctx.stroke();
  const label = left > 99 ? '99' : String(left);
  unitText(ctx, label, 0, 0.005, label.length > 1 ? 0.2 : 0.25, '#1d2027', { weight: 900 });
  ctx.restore();
}

/**
 * Per-frame vehicle overlay in vehicle-local space (nose up): filled seat pips, the
 * colour-blind glyph and the wheel clamp with its counter badge. Text and glyphs are
 * counter-rotated so they read upright on screen.
 */
export function drawVehicleOverlay(ctx: CanvasRenderingContext2D, kind: VehicleKind, o: OverlayOptions): void {
  const lay = layoutOf(kind);
  const pal = palOf(o.color);
  // Emergency liveries are never disguised: their kind already says who they carry.
  const mystery = o.color === 'mystery' && !lay.livery;
  if (o.showPips && o.filled > 0 && !mystery) {
    const n = Math.min(lay.pips.length, Math.max(0, Math.floor(o.filled)));
    for (let i = 0; i < n; i++) drawFilledPip(ctx, lay.pips[i].x, lay.pips[i].y, lay.pipR, pal, lay.livery);
  }
  if (o.symbols && o.color !== 'mystery' && !lay.livery) {
    const g = lay.glyph;
    const glyph = PALETTE[o.color]?.glyph;
    if (glyph) {
      ctx.save();
      uprightAt(ctx, g.x, g.y);
      fillCircle(ctx, 0, 0, g.r + 0.018, 'rgba(255,255,255,0.85)');
      fillCircle(ctx, 0, 0, g.r, shadeColor(pal.dark, -0.15));
      drawGlyph(ctx, glyph, 0, 0, g.r * 0.68, '#ffffff');
      ctx.restore();
    }
  }
  if (mystery) {
    // The "?" sits on the decal disc baked into the mystery sprite, kept upright.
    for (const m of lay.mystery) {
      ctx.save();
      uprightAt(ctx, m.x, m.y);
      unitText(ctx, '?', 0, 0, m.s * 0.74, '#ffffff', { weight: 900, stroke: '#3d4550', strokeW: m.s * 0.11 });
      ctx.restore();
    }
  }
  if (lay.lightBar && o.beacon !== false) drawBeacon(ctx, lay.lightBar, o.time);
  if (o.clampLeft > 0) drawClamp(ctx, lay, o.clampLeft, o.time);
}

/** Alternating left/right blue glow over an emergency light bar. */
function drawBeacon(ctx: Ctx, bar: { y: number; w: number }, time: number): void {
  const ph = time * 7;
  const prev = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = 'lighter';
  for (const side of [-1, 1]) {
    const a = Math.pow(Math.max(0, side * Math.sin(ph)), 1.5) * 0.85;
    if (a < 0.02) continue;
    const x = side * bar.w * 0.3;
    const r = 0.34;
    const g = ctx.createRadialGradient(x, bar.y, 0, x, bar.y, r);
    g.addColorStop(0, `rgba(150,200,255,${a})`);
    g.addColorStop(0.3, `rgba(60,130,255,${a * 0.55})`);
    g.addColorStop(1, 'rgba(40,100,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, bar.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalCompositeOperation = prev;
}

// ---------------------------------------------------------------------------------------
// Passengers
// ---------------------------------------------------------------------------------------

/** Half-size of the passenger sprite box in units (at scale 1). */
const PAX_BOX = 0.23;
const PAX_FRAMES = 8;
const paxCache = new Map<string, { canvas: HTMLCanvasElement; px: number }>();

type Uniform = 'fire' | 'medic' | null;

/** Body paint for a passenger: ordinary palette colours, or a uniform. */
interface PaxLook {
  /** Body gradient top-left -> mid -> bottom-right. */
  body: [string, string, string];
  arm: string;
  outline: string;
  hair: string;
  boots: string;
  hand: string;
  skinEdge: string;
}

function paxLook(color: ColorId, uniform: Uniform): PaxLook {
  if (uniform === 'fire') {
    return { body: ['#56607a', '#2c3240', '#1b1f28'], arm: '#2a303d', outline: '#0e1015', hair: '#3a2c22', boots: '#14161b', hand: '#2b2b2b', skinEdge: '#f3dcc0' };
  }
  if (uniform === 'medic') {
    return { body: ['#3fae6c', '#1d7a44', '#145a32'], arm: '#1b7240', outline: '#0b3a1f', hair: '#4a3426', boots: '#1d2027', hand: '#fff1de', skinEdge: '#f3dcc0' };
  }
  const pal = palOf(color);
  const outline = shadeColor(pal.dark, -0.15);
  const skin = mixColor(pal.light, '#fff1de', 0.6);
  return {
    body: [pal.light, pal.base, shadeColor(pal.base, -0.12)],
    arm: shadeColor(pal.base, -0.06),
    outline,
    hair: withAlpha(pal.dark, 0.85),
    boots: '#353a45',
    hand: skin,
    skinEdge: mixColor(pal.light, '#fff1de', 0.55),
  };
}

function bodyBell(ctx: Ctx): void {
  ctx.beginPath();
  ctx.moveTo(-0.07, -0.05);
  ctx.quadraticCurveTo(0, -0.075, 0.07, -0.05);
  ctx.quadraticCurveTo(0.105, -0.035, 0.108, 0.02);
  ctx.lineTo(0.112, 0.11);
  ctx.quadraticCurveTo(0.112, 0.15, 0.07, 0.152);
  ctx.lineTo(-0.07, 0.152);
  ctx.quadraticCurveTo(-0.112, 0.15, -0.112, 0.11);
  ctx.lineTo(-0.108, 0.02);
  ctx.quadraticCurveTo(-0.105, -0.035, -0.07, -0.05);
  ctx.closePath();
}

/** Reflective band across the clipped body: bright band with a silver centre stripe. */
function band(ctx: Ctx, y: number, h: number, col: string, stripe: string | null): void {
  ctx.fillStyle = col;
  ctx.fillRect(-0.13, y - h / 2, 0.26, h);
  if (stripe) {
    ctx.fillStyle = stripe;
    ctx.fillRect(-0.13, y - h * 0.16, 0.26, h * 0.32);
  }
}

function paintPassenger(ctx: Ctx, color: ColorId, frame: number, symbols: boolean): void {
  const uniform: Uniform = color === FIRE_COLOR ? 'fire' : color === MEDIC_COLOR ? 'medic' : null;
  const look = paxLook(color, uniform);
  const walking = frame >= 0;
  const ph = walking ? (frame / PAX_FRAMES) * Math.PI * 2 : 0;
  const sw = walking ? Math.sin(ph) : 0;
  const bob = walking ? -Math.abs(Math.cos(ph)) * 0.018 : 0;
  const outline = look.outline;

  // Shadow on the ground (down-right).
  ctx.beginPath();
  ctx.ellipse(0.025, 0.168, 0.12, 0.04, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(20,25,35,0.24)';
  ctx.fill();

  // Feet.
  for (const side of [-1, 1]) {
    const fy = 0.148 + side * sw * 0.022;
    ctx.beginPath();
    ctx.ellipse(side * 0.045, fy, 0.034, 0.026, 0, 0, Math.PI * 2);
    ctx.fillStyle = look.boots;
    ctx.fill();
  }

  ctx.save();
  ctx.translate(0, bob);
  ctx.lineJoin = 'round';
  // Body: rounded bell shape.
  bodyBell(ctx);
  const bg = ctx.createLinearGradient(-0.11, -0.06, 0.11, 0.15);
  bg.addColorStop(0, look.body[0]);
  bg.addColorStop(0.45, look.body[1]);
  bg.addColorStop(1, look.body[2]);
  ctx.fillStyle = bg;
  ctx.fill();
  if (uniform) {
    ctx.save();
    ctx.clip();
    if (uniform === 'fire') {
      // Tunic with two hi-vis yellow bands, each with a silver strip.
      band(ctx, 0.03, 0.04, '#ffd21f', '#e9eef3');
      band(ctx, 0.118, 0.036, '#ffd21f', '#e9eef3');
    } else {
      // Silver-white reflective band low on the tunic and a white cross on the chest.
      band(ctx, 0.112, 0.036, '#f4f7f5', '#b9c6c0');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-0.04, 0.012, 0.08, 0.03);
      ctx.fillRect(-0.015, -0.013, 0.03, 0.08);
    }
    ctx.restore();
  }
  bodyBell(ctx);
  ctx.lineWidth = 0.02;
  ctx.strokeStyle = outline;
  ctx.stroke();
  const glyph = PALETTE[color]?.glyph;
  if (uniform) {
    // No extra decoration: the uniform is the identity.
  } else if (symbols && glyph) {
    drawGlyph(ctx, glyph, 0, 0.058, 0.062, '#ffffff', outline, 0.018);
  } else {
    // Collar / zip detail.
    ctx.beginPath();
    ctx.moveTo(-0.035, -0.042);
    ctx.quadraticCurveTo(0, -0.012, 0.035, -0.042);
    ctx.lineWidth = 0.014;
    ctx.strokeStyle = withAlpha('#ffffff', 0.55);
    ctx.stroke();
  }
  // Arms hang just outside the body; while walking each arm alternately swings toward
  // the viewer (foreshortened) in step with the opposite foot.
  for (const side of [-1, 1]) {
    const lift = walking ? Math.max(0, side * sw) : 0;
    ctx.save();
    ctx.translate(side * 0.1, -0.03);
    ctx.rotate(-side * (0.22 + lift * 0.25));
    const len = 0.062 * (1 - lift * 0.3);
    ctx.beginPath();
    ctx.ellipse(0, len, 0.03, len, 0, 0, Math.PI * 2);
    ctx.fillStyle = look.arm;
    ctx.fill();
    if (uniform === 'fire') {
      // Yellow cuff band.
      ctx.save();
      ctx.clip();
      ctx.fillStyle = '#ffd21f';
      ctx.fillRect(-0.04, len * 1.35, 0.08, len * 0.42);
      ctx.restore();
    }
    ctx.lineWidth = 0.016;
    ctx.strokeStyle = outline;
    ctx.beginPath();
    ctx.ellipse(0, len, 0.03, len, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, len * 1.85, 0.021, 0, Math.PI * 2);
    ctx.fillStyle = look.hand;
    ctx.fill();
    ctx.lineWidth = 0.012;
    ctx.stroke();
    ctx.restore();
  }
  // Head.
  const hy = -0.098;
  ctx.beginPath();
  ctx.arc(0, hy, 0.083, 0, Math.PI * 2);
  const hg = ctx.createRadialGradient(-0.03, hy - 0.035, 0.01, 0, hy, 0.085);
  hg.addColorStop(0, '#fffaf2');
  hg.addColorStop(1, look.skinEdge);
  ctx.fillStyle = hg;
  ctx.fill();
  ctx.lineWidth = 0.02;
  ctx.strokeStyle = outline;
  ctx.stroke();
  let eyeY = hy + 0.012;
  if (uniform === 'fire') {
    // Yellow helmet: glossy dome over the top of the head, a brim, and a centre comb.
    eyeY = hy + 0.03;
    ctx.beginPath();
    ctx.arc(0, hy - 0.008, 0.094, Math.PI * 1.0, Math.PI * 2.0);
    ctx.lineTo(0.106, hy + 0.012);
    ctx.quadraticCurveTo(0, hy + 0.03, -0.106, hy + 0.012);
    ctx.closePath();
    const yg = ctx.createRadialGradient(-0.035, hy - 0.06, 0.01, 0, hy - 0.01, 0.11);
    yg.addColorStop(0, '#fff6b5');
    yg.addColorStop(0.5, '#ffd21f');
    yg.addColorStop(1, '#d89800');
    ctx.fillStyle = yg;
    ctx.fill();
    ctx.lineWidth = 0.018;
    ctx.strokeStyle = '#5a3d00';
    ctx.stroke();
    // Comb ridge and the dark visor rim.
    ctx.beginPath();
    ctx.moveTo(0, hy - 0.1);
    ctx.lineTo(0, hy + 0.0);
    ctx.lineWidth = 0.022;
    ctx.strokeStyle = '#c98c00';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-0.096, hy + 0.012);
    ctx.quadraticCurveTo(0, hy + 0.03, 0.096, hy + 0.012);
    ctx.lineWidth = 0.014;
    ctx.strokeStyle = '#2b2f3a';
    ctx.stroke();
  } else if (uniform === 'medic') {
    // Hair, then a small white peaked cap with a green band.
    ctx.beginPath();
    ctx.arc(0, hy, 0.074, Math.PI * 1.05, Math.PI * 1.95);
    ctx.quadraticCurveTo(0, hy - 0.03, -0.072, hy - 0.016);
    ctx.closePath();
    ctx.fillStyle = look.hair;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, hy - 0.026, 0.07, Math.PI * 1.08, Math.PI * 1.92);
    ctx.quadraticCurveTo(0, hy - 0.045, -0.066, hy - 0.05);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 0.014;
    ctx.strokeStyle = '#0b3a1f';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-0.068, hy - 0.046);
    ctx.quadraticCurveTo(0, hy - 0.03, 0.068, hy - 0.046);
    ctx.lineWidth = 0.016;
    ctx.strokeStyle = '#1d7a44';
    ctx.stroke();
  } else {
    // Hair cap in the dark tone (reads as "top of the head" from above).
    ctx.beginPath();
    ctx.arc(0, hy, 0.074, Math.PI * 1.05, Math.PI * 1.95);
    ctx.quadraticCurveTo(0, hy - 0.03, -0.072, hy - 0.016);
    ctx.closePath();
    ctx.fillStyle = look.hair;
    ctx.fill();
  }
  // Eyes.
  fillCircle(ctx, -0.029, eyeY, 0.0125, '#2a2730');
  fillCircle(ctx, 0.029, eyeY, 0.0125, '#2a2730');
  fillCircle(ctx, -0.033, eyeY - 0.004, 0.004, '#ffffff');
  fillCircle(ctx, 0.025, eyeY - 0.004, 0.004, '#ffffff');
  ctx.restore();
}

function passengerSprite(color: ColorId, frame: number, symbols: boolean, px: number): { canvas: HTMLCanvasElement; px: number } {
  const key = `${color}|${frame}|${symbols ? 1 : 0}|${px}`;
  let s = paxCache.get(key);
  if (s) return s;
  const size = Math.ceil(PAX_BOX * 2 * px);
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const realPx = size / (PAX_BOX * 2);
  ctx.setTransform(realPx, 0, 0, realPx, size / 2, size / 2);
  paintPassenger(ctx, color, frame, symbols);
  s = { canvas, px: realPx };
  if (paxCache.size > 900) paxCache.clear();
  paxCache.set(key, s);
  return s;
}

/**
 * Draws one waiting/walking passenger centred on (x, y) in lot units (about 0.36 units
 * tall at scale 1). Uses small cached bitmaps keyed by colour, animation frame and the
 * current device scale, so it is cheap to call ~100 times per frame.
 */
export function drawPassenger(ctx: CanvasRenderingContext2D, x: number, y: number, color: ColorId, o: PassengerOptions): void {
  const scale = o.scale ?? 1;
  const alpha = o.alpha ?? 1;
  if (alpha <= 0 || scale <= 0) return;
  // Cache by device scale only; the per-call `scale` (e.g. a boarding shrink) just
  // scales the destination rect, so animations never mint new sprites mid-frame.
  const m = ctx.getTransform();
  const px = bucketPx(Math.hypot(m.a, m.b) || 1);
  // In the 2.5D scene's ground transform (vertical axis foreshortened by PY) people are
  // upright billboards: undo the squash so they keep their proportions.
  const upright = m.b === 0 && m.c === 0 && m.d !== 0 && Math.abs(m.d) < Math.abs(m.a) ? Math.abs(m.a / m.d) : 1;
  const walking = o.walk >= 0;
  const frame = walking ? Math.floor((((o.walk % 1) + 1) % 1) * PAX_FRAMES) % PAX_FRAMES : -1;
  const spr = passengerSprite(color, frame, !!o.symbols, px);
  let bob = 0;
  let sy = 1;
  if (!walking) {
    // Idle breathing, de-phased by position so the line does not bob in sync.
    const ph = o.t * 2.6 + x * 1.9 + y * 0.7;
    bob = -Math.max(0, Math.sin(ph)) * 0.012;
    sy = 1 + Math.sin(ph) * 0.015;
  }
  const half = PAX_BOX * scale;
  const prev = ctx.globalAlpha;
  if (alpha < 1) ctx.globalAlpha = prev * alpha;
  // Feet stay planted: squash/stretch about the bottom edge.
  const hh = half * 2 * sy * upright;
  ctx.drawImage(spr.canvas, x - half, y + half - hh + bob * upright, half * 2, hh);
  if (alpha < 1) ctx.globalAlpha = prev;
}

// =======================================================================================
// 2.5D vehicles (tilted camera, see projection.ts)
// =======================================================================================
//
// Every vehicle is a few extruded blocks: a box with chamfered corners, plus a raked
// glasshouse for the car and the ambulance cab. Under the camera's orthographic tilt every
// face is a parallelogram, so its artwork is pre-rendered once per (kind, colour, scale)
// into one atlas and drawn with a single affine setTransform + drawImage. Only faces that
// turn towards the camera are drawn (projected winding test) and blocks are painted back to
// front, so a vehicle costs ~4-9 drawImage calls and no path building.
//
// Local space: x across (+x = the vehicle's right), y along (-y = nose), z up, in lot
// units. GROUND space as in projection.ts: the caller's transform maps lot units with the
// vertical axis already scaled by PY, and a point at height z is drawn at y - z*Z_TO_GROUND_Y.

/** Options for drawVehicle25D. */
export interface Vehicle25DOptions {
  color: ColorKey;
  /** Seats already taken (0..seats). */
  filled: number;
  /** Draw the filled seat pips (the empty sockets are part of the roof). */
  showPips: boolean;
  /** Seconds, for subtle animation (beacons). */
  time: number;
  /** Emergency vehicles: animate the blue beacons (default true; false for reduced motion). */
  beacon?: boolean;
  /** Uniform scale about the vehicle centre (pop / press feedback). */
  scale?: number;
  alpha?: number;
  /** Lift height in lot units (crane). */
  alt?: number;
  /** Draw a key badge for this key/lock pair. */
  keyPair?: number;
  /** Draw a padlock badge for this pair (the vehicle is hidden: color is 'mystery'). */
  lockPair?: number;
  /** Number shown on the key / padlock badge (only when a level has several pairs). */
  pairLabel?: string;
  /** White direction arrow on the roof (vehicles waiting on the lot). */
  arrow?: boolean;
}

type V3 = [number, number, number];
type Painter = (ctx: Ctx, k: Look25, w: number, h: number) => void;

interface Face25 {
  /** Index into Model25.tex (textured faces) or -1 (flat glass polygon). */
  ti: number;
  /** Textured: TL, TR, BL corners as seen from outside. Polygon: all corners, clockwise from outside. */
  p: V3[];
  /** Outward horizontal normal in local space (0, 0 for horizontal faces): drives shading. */
  nx: number;
  ny: number;
  /** Polygon faces: a pillar line drawn across the glass. */
  pillar?: [V3, V3];
  /** Polygon faces: more pillars (line and width in lot units). */
  pillars?: [V3, V3, number][];
  /** Polygon faces: frame / pillar colour instead of the body-coloured default. */
  trim?: string;
}

interface Block25 {
  /** Segment along the vehicle (0 = nose end) and stacking level (0 = on the ground). */
  seg: number;
  level: number;
  faces: Face25[];
}

interface TexSpec25 {
  id: string;
  w: number;
  h: number;
  /** Vertical face: the texture is stored foreshortened like it will be displayed. */
  vert: boolean;
  paint: Painter;
}

interface Model25 {
  id: string;
  blocks: Block25[];
  /** Faces drawn after every block (roof ladder). */
  post: Face25[];
  tex: TexSpec25[];
  /** Block order when the nose points towards the camera / away from it. */
  orderNear: number[];
  orderFar: number[];
  roofZ: number;
  pips: { x: number; y: number }[];
  pipR: number;
  badge: { x: number; y: number; z: number; s: number };
  beacon: { y: number; w: number; z: number } | null;
  corners: V3[];
  /** Footprint points with the height of the block above them (shadow casting). */
  shadow: V3[];
  livery: Livery | null;
}

/** Derived paint for one colour. */
interface Look25 {
  pal: Pal;
  mystery: boolean;
  /** Body is very light / very dark (trims and glass adapt). */
  light: boolean;
  dark: boolean;
  /** Front/rear faces, side faces, horizontal surfaces. */
  body: string;
  side: string;
  roof: string;
  roofRim: string;
  /** Rounded roof edge band at the top of vertical faces. */
  edge: string;
  trim: string;
  stripe: string;
  /** Band between the decks of a double-decker. */
  deckBand: string;
  glassA: string;
  glassB: string;
  frame: string;
}

function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function look25(color: ColorKey | 'livery'): Look25 {
  const pal = color === 'livery' ? MYSTERY_COLORS : palOf(color);
  const lum = luminance(pal.base);
  const light = lum > 0.72;
  const dark = lum < 0.3;
  return {
    pal,
    mystery: color === 'mystery',
    light,
    dark,
    body: shadeColor(pal.base, -0.03),
    side: shadeColor(pal.base, light ? -0.11 : -0.14),
    roof: mixColor(pal.base, pal.light, dark ? 0.38 : 0.3),
    roofRim: shadeColor(pal.base, light ? -0.16 : -0.12),
    edge: mixColor(pal.base, pal.light, 0.45),
    trim: dark ? '#9aa2ad' : shadeColor(pal.dark, -0.35),
    stripe: light ? shadeColor(pal.dark, -0.1) : dark ? '#c9ced6' : pal.light,
    deckBand: light ? mixColor(pal.dark, '#ffffff', 0.25) : CREAM,
    glassA: dark ? '#55708c' : GLASS_MID,
    glassB: dark ? '#2f4258' : GLASS_DARK,
    frame: dark ? '#a3abb5' : shadeColor(pal.base, -0.1),
  };
}

// ---------------------------------------------------------------------------------------
// Model construction
// ---------------------------------------------------------------------------------------

type Role = 'front' | 'cornerF' | 'right' | 'cornerR' | 'rear' | 'left';
const EDGE_ROLES: readonly Role[] = ['front', 'cornerF', 'right', 'cornerR', 'rear', 'cornerR', 'left', 'cornerF'];

/** Chamfered rectangle, clockwise (y down) from the front-left: 8 points (duplicates when c = 0). */
function footprint(x0: number, y0: number, x1: number, y1: number, cF: number, cR: number): [number, number][] {
  return [
    [x0 + cF, y0],
    [x1 - cF, y0],
    [x1, y0 + cF],
    [x1, y1 - cR],
    [x1 - cR, y1],
    [x0 + cR, y1],
    [x0, y1 - cR],
    [x0, y0 + cF],
  ];
}

interface PrismArt {
  front?: Painter;
  rear?: Painter;
  /** Side painter: s runs from the rear (0) to the front (w). Called mirrored for the left side. */
  side?: (ctx: Ctx, k: Look25, w: number, h: number, right: boolean) => void;
  cornerF?: Painter;
  cornerR?: Painter;
  top?: Painter;
}

class ModelBuilder {
  blocks: Block25[] = [];
  post: Face25[] = [];
  tex: TexSpec25[] = [];
  corners: V3[] = [];
  shadow: V3[] = [];

  texIndex(id: string, w: number, h: number, vert: boolean, paint: Painter): number {
    const i = this.tex.findIndex((t) => t.id === id);
    if (i >= 0) return i;
    this.tex.push({ id, w, h, vert, paint });
    return this.tex.length - 1;
  }

  block(seg: number, level: number): Block25 {
    const b: Block25 = { seg, level, faces: [] };
    this.blocks.push(b);
    return b;
  }

  /** Extruded chamfered box. Faces whose painter is missing are not drawn (hidden joints). */
  prism(b: Block25, name: string, x0: number, y0: number, x1: number, y1: number, cF: number, cR: number, z0: number, z1: number, art: PrismArt): void {
    const pts = footprint(x0, y0, x1, y1, cF, cR);
    const h = z1 - z0;
    for (let i = 0; i < 8; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % 8];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1e-6) continue;
      const role = EDGE_ROLES[i];
      let ti = -1;
      if (role === 'right' || role === 'left') {
        const side = art.side;
        if (!side) continue;
        const right = role === 'right';
        ti = this.texIndex(`${name}.${role}`, len, h, true, (ctx, k, w, hh) => {
          if (!right) {
            ctx.translate(w, 0);
            ctx.scale(-1, 1);
          }
          side(ctx, k, w, hh, right);
        });
      } else {
        const paint = art[role];
        if (!paint) continue;
        ti = this.texIndex(`${name}.${role}`, len, h, true, paint);
      }
      const dx = (bx - ax) / len;
      const dy = (by - ay) / len;
      b.faces.push({ ti, p: [[bx, by, z1], [ax, ay, z1], [bx, by, z0]], nx: dy, ny: -dx });
    }
    if (art.top) {
      const ti = this.texIndex(`${name}.top`, x1 - x0, y1 - y0, false, art.top);
      b.faces.push({ ti, p: [[x0, y0, z1], [x1, y0, z1], [x0, y1, z1]], nx: 0, ny: 0 });
    }
    for (const [x, y] of pts) {
      this.corners.push([x, y, z0], [x, y, z1]);
      this.shadow.push([x, y, z1]);
    }
  }

  /**
   * Raked glasshouse: base rectangle (yb0..yb1) at z0, roof (yt0..yt1) at z1, half width hw.
   * Windscreen and rear window are textured parallelograms; the side glass is a trapezoid
   * drawn as a flat polygon with a pillar.
   */
  cabin(
    b: Block25,
    name: string,
    hw: number,
    yb0: number,
    yb1: number,
    yt0: number,
    yt1: number,
    z0: number,
    z1: number,
    art: { wind: Painter; rearw?: Painter; top: Painter; pillar?: number; pillars?: { y: number; w: number }[]; trim?: string },
  ): void {
    const wsH = Math.hypot(yt0 - yb0, z1 - z0);
    b.faces.push({ ti: this.texIndex(`${name}.wind`, hw * 2, wsH, false, art.wind), p: [[hw, yt0, z1], [-hw, yt0, z1], [hw, yb0, z0]], nx: 0, ny: -1 });
    if (art.rearw) {
      const rwH = Math.hypot(yb1 - yt1, z1 - z0);
      b.faces.push({ ti: this.texIndex(`${name}.rearw`, hw * 2, rwH, false, art.rearw), p: [[-hw, yt1, z1], [hw, yt1, z1], [-hw, yb1, z0]], nx: 0, ny: 1 });
    }
    const pt = art.pillar;
    const pil = (x: number): [V3, V3] | undefined => (pt === undefined ? undefined : [[x, pt, z1], [x, pt, z0]]);
    const pils = (x: number): [V3, V3, number][] | undefined => art.pillars?.map((q) => [[x, q.y, z1], [x, q.y, z0], q.w] as [V3, V3, number]);
    b.faces.push({ ti: -1, p: [[hw, yt1, z1], [hw, yt0, z1], [hw, yb0, z0], [hw, yb1, z0]], nx: 1, ny: 0, pillar: pil(hw), pillars: pils(hw), trim: art.trim });
    b.faces.push({ ti: -1, p: [[-hw, yt0, z1], [-hw, yt1, z1], [-hw, yb1, z0], [-hw, yb0, z0]], nx: -1, ny: 0, pillar: pil(-hw), pillars: pils(-hw), trim: art.trim });
    b.faces.push({ ti: this.texIndex(`${name}.top`, hw * 2, yt1 - yt0, false, art.top), p: [[-hw, yt0, z1], [hw, yt0, z1], [-hw, yt1, z1]], nx: 0, ny: 0 });
    for (const [x, y, z] of [
      [-hw, yb0, z0],
      [hw, yb0, z0],
      [-hw, yb1, z0],
      [hw, yb1, z0],
      [-hw, yt0, z1],
      [hw, yt0, z1],
      [-hw, yt1, z1],
      [hw, yt1, z1],
    ] as V3[]) {
      this.corners.push([x, y, z]);
      this.shadow.push([x, y, z]);
    }
  }

  /** A horizontal textured plate drawn after all blocks (e.g. the fire engine's ladder). */
  plate(name: string, x0: number, y0: number, x1: number, y1: number, z: number, paint: Painter): void {
    const ti = this.texIndex(name, x1 - x0, y1 - y0, false, paint);
    this.post.push({ ti, p: [[x0, y0, z], [x1, y0, z], [x0, y1, z]], nx: 0, ny: 0 });
    this.corners.push([x0, y0, z], [x1, y0, z], [x0, y1, z], [x1, y1, z]);
  }

  build(id: string, extra: Omit<Model25, 'id' | 'blocks' | 'post' | 'tex' | 'orderNear' | 'orderFar' | 'corners' | 'shadow'>): Model25 {
    const idx = this.blocks.map((_, i) => i);
    const orderNear = [...idx].sort((a, b) => this.blocks[b].seg - this.blocks[a].seg || this.blocks[a].level - this.blocks[b].level);
    const orderFar = [...idx].sort((a, b) => this.blocks[a].seg - this.blocks[b].seg || this.blocks[a].level - this.blocks[b].level);
    return { id, blocks: this.blocks, post: this.post, tex: this.tex, orderNear, orderFar, corners: this.corners, shadow: this.shadow, ...extra };
  }
}

// ---------------------------------------------------------------------------------------
// Face painting helpers (face units: u to the right, v down from the top edge)
// ---------------------------------------------------------------------------------------

const UNDER = '#1a1c21';
const ARCH = '#16181d';
const BUMPER = '#2a2e36';
const PLATE_FRONT = '#f2f4f6';
const PLATE_REAR = '#f6cd2b';
const LAMP = '#fff6d6';
const TAIL = '#d6261d';
const AMBER = '#ffa526';
const ALU_A = '#dfe3e8';
const ALU_B = '#9aa2ad';

function bg(ctx: Ctx, col: string, w: number, h: number): void {
  ctx.fillStyle = col;
  ctx.fillRect(-0.08, -0.08, w + 0.16, h + 0.16);
}

function hband(ctx: Ctx, col: string, w: number, v0: number, v1: number): void {
  ctx.fillStyle = col;
  ctx.fillRect(-0.08, v0, w + 0.16, v1 - v0);
}

function rrect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, col: string | CanvasGradient): void {
  ctx.beginPath();
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = col;
  ctx.fill();
}

/** Rounded roof edge: a band in the edge tone with a thin highlight line along the top. */
function roofEdge(ctx: Ctx, col: string, w: number, depth: number): void {
  hband(ctx, col, w, -0.08, depth);
  ctx.fillStyle = 'rgba(255,255,255,0.32)';
  ctx.fillRect(-0.08, 0.004, w + 0.16, Math.min(0.016, depth * 0.35));
}

function glassPane(ctx: Ctx, k: { glassA: string; glassB: string }, x: number, y: number, w: number, h: number, r: number, streaks = true): void {
  if (w <= 0 || h <= 0) return;
  ctx.beginPath();
  roundRectPath(ctx, x, y, w, h, r);
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, k.glassA);
  g.addColorStop(1, k.glassB);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  ctx.clip();
  // Sky reflection along the top.
  ctx.fillStyle = 'rgba(200,222,245,0.16)';
  ctx.fillRect(x, y, w, h * 0.24);
  if (streaks) {
    const sk = h * 0.5;
    const x0 = x + w * 0.2;
    ctx.fillStyle = 'rgba(255,255,255,0.17)';
    ctx.beginPath();
    ctx.moveTo(x0 + sk, y);
    ctx.lineTo(x0 + sk + Math.max(0.03, w * 0.13), y);
    ctx.lineTo(x0 + Math.max(0.03, w * 0.13), y + h);
    ctx.lineTo(x0, y + h);
    ctx.closePath();
    ctx.fill();
    const x1 = x0 + w * 0.2;
    ctx.fillStyle = 'rgba(255,255,255,0.09)';
    ctx.beginPath();
    ctx.moveTo(x1 + sk, y);
    ctx.lineTo(x1 + sk + Math.max(0.015, w * 0.05), y);
    ctx.lineTo(x1 + Math.max(0.015, w * 0.05), y + h);
    ctx.lineTo(x1, y + h);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Row of side windows from s0 to s1 with pillars about every `pitch` units. */
function windowRow(ctx: Ctx, k: Look25, s0: number, s1: number, v0: number, v1: number, pitch: number, pillar: string): void {
  if (s1 - s0 < 0.02) return;
  rrect(ctx, s0 - 0.014, v0 - 0.014, s1 - s0 + 0.028, v1 - v0 + 0.028, 0.03, withAlpha(shadeColor(k.pal.dark, -0.4), 0.55));
  glassPane(ctx, k, s0, v0, s1 - s0, v1 - v0, 0.025, false);
  // Soft reflection running along the glass.
  ctx.fillStyle = 'rgba(255,255,255,0.1)';
  ctx.fillRect(s0, v0 + (v1 - v0) * 0.3, s1 - s0, (v1 - v0) * 0.12);
  const n = Math.max(1, Math.round((s1 - s0) / pitch));
  const step = (s1 - s0) / n;
  ctx.fillStyle = pillar;
  for (let i = 1; i < n; i++) ctx.fillRect(s0 + i * step - 0.018, v0 - 0.01, 0.036, v1 - v0 + 0.02);
}

function sideWheel(ctx: Ctx, s: number, h: number, R: number, dual = false): void {
  const v = h - R;
  const A = R * 1.25;
  ctx.beginPath();
  ctx.arc(s, v, A, Math.PI, 0);
  ctx.lineTo(s + A, h + 0.1);
  ctx.lineTo(s - A, h + 0.1);
  ctx.closePath();
  ctx.fillStyle = ARCH;
  ctx.fill();
  fillCircle(ctx, s, v, R, TYRE);
  ctx.beginPath();
  ctx.arc(s, v, R * 0.82, 0, Math.PI * 2);
  ctx.lineWidth = R * 0.08;
  ctx.strokeStyle = 'rgba(255,255,255,0.1)';
  ctx.stroke();
  const hubR = R * (dual ? 0.56 : 0.5);
  const g = ctx.createRadialGradient(s - hubR * 0.3, v - hubR * 0.4, hubR * 0.1, s, v, hubR);
  g.addColorStop(0, '#f4f6f8');
  g.addColorStop(1, '#8c949f');
  fillCircle(ctx, s, v, hubR, g as unknown as string);
  if (dual) {
    ctx.beginPath();
    ctx.arc(s, v, hubR * 0.7, 0, Math.PI * 2);
    ctx.lineWidth = R * 0.06;
    ctx.strokeStyle = 'rgba(60,66,76,0.6)';
    ctx.stroke();
  }
  fillCircle(ctx, s, v, R * 0.15, '#565d67');
}

function amberDashes(ctx: Ctx, cx: number, cy: number, w: number, h: number, n: number): void {
  ctx.fillStyle = '#ffb21e';
  const gap = w * 0.06;
  const dw = (w - gap * (n - 1)) / n;
  for (let i = 0; i < n; i++) ctx.fillRect(cx - w / 2 + i * (dw + gap), cy - h / 2, dw * (0.55 + 0.45 * (((i * 7) % 5) / 4)), h);
}

function destDisplay(ctx: Ctx, x: number, y: number, w: number, h: number): void {
  rrect(ctx, x, y, w, h, Math.min(h * 0.3, 0.03), '#14171c');
  amberDashes(ctx, x + w / 2, y + h / 2, w * 0.78, h * 0.34, 5);
}

function plateAt(ctx: Ctx, cx: number, cy: number, w: number, h: number, col: string): void {
  rrect(ctx, cx - w / 2, cy - h / 2, w, h, h * 0.22, col);
  ctx.fillStyle = 'rgba(25,28,34,0.8)';
  const cw = w * 0.13;
  for (let i = 0; i < 5; i++) ctx.fillRect(cx - w * 0.4 + i * w * 0.17, cy - h * 0.22, cw, h * 0.44);
}

function bumperBar(ctx: Ctx, x: number, y: number, w: number, h: number, chrome: boolean): void {
  if (chrome) {
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, '#f6f8fa');
    g.addColorStop(0.5, '#c3c9d1');
    g.addColorStop(1, '#7e8792');
    rrect(ctx, x, y, w, h, h * 0.35, g);
  } else {
    rrect(ctx, x, y, w, h, h * 0.3, BUMPER);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(x + 0.01, y + h * 0.08, w - 0.02, h * 0.16);
  }
}

function headlamp(ctx: Ctx, x: number, y: number, w: number, h: number, round = false): void {
  if (round) {
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#c9ced6';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w * 0.38, h * 0.36, 0, 0, Math.PI * 2);
    ctx.fillStyle = LAMP;
    ctx.fill();
    return;
  }
  rrect(ctx, x, y, w, h, Math.min(w, h) * 0.22, '#c9ced6');
  rrect(ctx, x + w * 0.1, y + h * 0.14, w * 0.8, h * 0.72, Math.min(w, h) * 0.16, LAMP);
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(x + w * 0.18, y + h * 0.22, w * 0.3, h * 0.2);
}

/** Red/yellow chevrons pointing up, filling a rectangle. */
function chevronBlock(ctx: Ctx, x: number, y: number, w: number, h: number, red: string): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = HIVIS;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = red;
  const step = Math.max(0.05, w / 7);
  const cx = x + w / 2;
  ctx.beginPath();
  for (let o = -w; o < w * 1.5; o += step * 2) {
    // Left half slants up-right, right half up-left: a V with its point at the top centre.
    ctx.moveTo(cx - o, y + h);
    ctx.lineTo(cx - o - step, y + h);
    ctx.lineTo(cx - o - step + h * 0.9, y);
    ctx.lineTo(cx - o + h * 0.9, y);
    ctx.closePath();
    ctx.moveTo(cx + o, y + h);
    ctx.lineTo(cx + o + step, y + h);
    ctx.lineTo(cx + o + step - h * 0.9, y);
    ctx.lineTo(cx + o - h * 0.9, y);
    ctx.closePath();
  }
  ctx.fill();
  ctx.restore();
}

/** Battenburg chequer band: `rows` rows of squares of size sq from (x, y) for width w. */
function chequer(ctx: Ctx, x: number, y: number, w: number, rows: number, sq: number, a: string, b: string, phase = 0): void {
  for (let r = 0; r < rows; r++) {
    for (let i = 0; i * sq < w; i++) {
      ctx.fillStyle = (i + r + phase) % 2 ? a : b;
      ctx.fillRect(x + i * sq, y + r * sq, Math.min(sq, w - i * sq) + 0.002, sq + 0.002);
    }
  }
}

/** Chamfered outline path in roof-local coordinates (centred), with front/rear chamfers. */
function chamferPath(ctx: Ctx, hw: number, y0: number, y1: number, cF: number, cR: number): void {
  const pts = footprint(-hw, y0, hw, y1, cF, cR);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < 8; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

/** Roof surface (centred local coords) for a box roof: rim, bevelled panel, sheen. */
function roofSurface(ctx: Ctx, hw: number, y0: number, y1: number, cF: number, cR: number, base: string, rim: string, light: string): void {
  chamferPath(ctx, hw, y0, y1, cF, cR);
  ctx.fillStyle = rim;
  ctx.fill();
  const i = Math.min(0.05, hw * 0.14);
  chamferPath(ctx, hw - i, y0 + i, y1 - i, Math.max(0, cF - i * 0.4), Math.max(0, cR - i * 0.4));
  ctx.fillStyle = bevelX(ctx, -hw, hw, mixColor(base, rim, 0.35), base, mixColor(base, light, 0.35));
  ctx.fill();
  const gw = hw * 0.55;
  const sheen = ctx.createLinearGradient(-gw, 0, gw, 0);
  sheen.addColorStop(0, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.13)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(-gw, y0 + i * 2, gw * 2, y1 - y0 - i * 4);
}

function pipSockets(ctx: Ctx, pips: readonly { x: number; y: number }[], r: number, pal: Pal): void {
  for (const p of pips) {
    fillCircle(ctx, p.x, p.y, r + 0.014, 'rgba(255,255,255,0.4)');
    fillCircle(ctx, p.x, p.y, r, withAlpha(shadeColor(pal.dark, -0.35), 0.66));
    fillCircle(ctx, p.x, p.y + r * 0.22, r * 0.62, 'rgba(0,0,0,0.18)');
  }
}

function mysteryDecal(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(60,68,80,0.42)';
  ctx.fill();
  ctx.setLineDash([0.05, 0.035]);
  ctx.lineWidth = 0.02;
  ctx.strokeStyle = 'rgba(255,255,255,0.8)';
  ctx.stroke();
  ctx.setLineDash([]);
}

// ---------------------------------------------------------------------------------------
// Buses (midi, city, double-decker; the retired bendy reuses the city art)
// ---------------------------------------------------------------------------------------

interface BusSpec {
  kind: VehicleKind;
  L: number;
  W: number;
  H: number;
  /** Corner chamfer. */
  c: number;
  /** Axle positions (local y) and tyre radius. */
  axles: number[];
  R: number;
  /** Doors on the right-hand side: centre (local y) and width. */
  doors: { y: number; w: number }[];
  deck2: boolean;
}

const BUS_SPECS: Partial<Record<VehicleKind, BusSpec>> = {
  midi: { kind: 'midi', L: 1.95, W: 0.82, H: 0.95, c: 0.08, axles: [-0.52, 0.555], R: 0.13, doors: [{ y: -0.79, w: 0.18 }, { y: 0.0, w: 0.22 }], deck2: false },
  city: { kind: 'city', L: 2.6, W: 0.84, H: 1.0, c: 0.08, axles: [-0.8, 0.7], R: 0.135, doors: [{ y: -1.08, w: 0.22 }, { y: 0.05, w: 0.26 }], deck2: false },
  double: { kind: 'double', L: 2.6, W: 0.84, H: 1.5, c: 0.08, axles: [-0.8, 0.7], R: 0.15, doors: [{ y: -1.09, w: 0.2 }, { y: 0.05, w: 0.26 }], deck2: true },
  bendy: { kind: 'bendy', L: 3.2, W: 0.82, H: 1.0, c: 0.08, axles: [-1.17, -0.14, 1.24], R: 0.135, doors: [{ y: -1.38, w: 0.22 }, { y: 0.35, w: 0.26 }], deck2: false },
};

function busDoor(ctx: Ctx, k: Look25, s0: number, dw: number, v0: number, v1: number): void {
  rrect(ctx, s0 - 0.016, v0 - 0.016, dw + 0.032, v1 - v0 + 0.032, 0.02, withAlpha(shadeColor(k.pal.dark, -0.45), 0.9));
  const lw = dw / 2 - 0.008;
  glassPane(ctx, k, s0, v0, lw, v1 - v0, 0.014, false);
  glassPane(ctx, k, s0 + dw / 2 + 0.008, v0, lw, v1 - v0, 0.014, false);
  ctx.fillStyle = withAlpha(k.light ? '#7d8691' : '#d9dee4', 0.85);
  ctx.fillRect(s0, v0 + (v1 - v0) * 0.52, dw, 0.018);
}

function louvres(ctx: Ctx, x: number, y: number, w: number, h: number, n: number, col: string): void {
  const step = h / n;
  for (let i = 0; i < n; i++) rrect(ctx, x, y + i * step, w, step * 0.5, step * 0.2, col);
}

function tailCluster(ctx: Ctx, x: number, y: number, w: number, h: number): void {
  const r = Math.min(w, h) * 0.25;
  rrect(ctx, x, y, w, h, r, '#3a1411');
  rrect(ctx, x + w * 0.12, y + h * 0.05, w * 0.76, h * 0.25, r * 0.6, AMBER);
  rrect(ctx, x + w * 0.12, y + h * 0.34, w * 0.76, h * 0.42, r * 0.6, TAIL);
  rrect(ctx, x + w * 0.12, y + h * 0.8, w * 0.76, h * 0.15, r * 0.6, '#f1f1ee');
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fillRect(x + w * 0.2, y + h * 0.38, w * 0.2, h * 0.3);
}

function busSide(b: BusSpec): NonNullable<PrismArt['side']> {
  return (ctx, k, w, h, right) => {
    const yR = b.L / 2 - b.c;
    const sOf = (y: number) => yR - y;
    bg(ctx, k.side, w, h);
    roofEdge(ctx, k.edge, w, 0.06);
    const pillar = shadeColor(k.side, -0.07);
    if (b.deck2) {
      windowRow(ctx, k, 0.05, w - 0.05, 0.1, 0.5, 0.36, pillar);
      hband(ctx, k.deckBand, w, 0.535, 0.655);
      hband(ctx, 'rgba(0,0,0,0.16)', w, 0.655, 0.667);
      windowRow(ctx, k, 0.05, w - 0.24, 0.71, 1.06, 0.36, pillar);
      windowRow(ctx, k, w - 0.2, w - 0.05, 0.71, 1.06, 1, pillar);
    } else {
      windowRow(ctx, k, 0.05, w - 0.22, 0.13 * h, 0.56 * h, 0.34, pillar);
      windowRow(ctx, k, w - 0.2, w - 0.05, 0.13 * h, 0.56 * h, 1, pillar);
    }
    const waist = b.deck2 ? 1.1 : 0.6 * h;
    hband(ctx, withAlpha(shadeColor(k.pal.dark, -0.3), 0.32), w, waist - 0.02, waist);
    const st = b.deck2 ? 1.14 : 0.645 * h;
    hband(ctx, k.stripe, w, st, st + 0.05);
    if (right) for (const d of b.doors) busDoor(ctx, k, sOf(d.y) - d.w / 2, d.w, b.deck2 ? 0.71 : 0.13 * h, h - 0.075);
    hband(ctx, shadeColor(k.side, -0.3), w, h - 0.085, h - 0.035);
    hband(ctx, UNDER, w, h - 0.035, h + 0.1);
    b.axles.forEach((ay, i) => sideWheel(ctx, sOf(ay), h, b.R, b.deck2 && i === b.axles.length - 1));
  };
}

function busFront(b: BusSpec): Painter {
  return (ctx, k, w, h) => {
    bg(ctx, k.body, w, h);
    roofEdge(ctx, k.edge, w, 0.05);
    let lampV: number;
    let bumperV: number;
    if (b.deck2) {
      const pw = (w - 0.07) / 2 - 0.012;
      glassPane(ctx, k, 0.035, 0.085, pw, 0.4, 0.045);
      glassPane(ctx, k, w - 0.035 - pw, 0.085, pw, 0.4, 0.045);
      hband(ctx, k.deckBand, w, 0.5, 0.52);
      destDisplay(ctx, 0.08, 0.53, w - 0.16, 0.11);
      glassPane(ctx, k, 0.03, 0.68, w - 0.06, 0.42, 0.04);
      lampV = 1.17;
      bumperV = 1.335;
    } else {
      destDisplay(ctx, 0.07, 0.065 * h, w - 0.14, 0.085 * h);
      glassPane(ctx, k, 0.03, 0.17 * h, w - 0.06, 0.43 * h, 0.05);
      lampV = 0.685 * h;
      bumperV = 0.85 * h;
    }
    // Wipers resting at the bottom of the screen.
    const wb = b.deck2 ? 1.09 : 0.59 * h;
    ctx.strokeStyle = 'rgba(18,20,24,0.75)';
    ctx.lineWidth = 0.013;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(w * 0.32, wb);
    ctx.lineTo(w * 0.12, wb - 0.07);
    ctx.moveTo(w * 0.66, wb);
    ctx.lineTo(w * 0.46, wb - 0.07);
    ctx.stroke();
    const lh = 0.1;
    headlamp(ctx, 0.035, lampV, 0.14, lh);
    headlamp(ctx, w - 0.175, lampV, 0.14, lh);
    rrect(ctx, 0.035, lampV - 0.055, 0.06, 0.04, 0.012, AMBER);
    rrect(ctx, w - 0.095, lampV - 0.055, 0.06, 0.04, 0.012, AMBER);
    rrect(ctx, w / 2 - 0.13, lampV + 0.015, 0.26, 0.07, 0.018, shadeColor(k.pal.dark, -0.45));
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    for (let i = 1; i < 6; i++) ctx.fillRect(w / 2 - 0.13 + i * 0.043, lampV + 0.025, 0.008, 0.05);
    bumperBar(ctx, -0.03, bumperV, w + 0.06, 0.09, false);
    plateAt(ctx, w / 2, bumperV + 0.045, 0.18, 0.055, PLATE_FRONT);
    hband(ctx, UNDER, w, bumperV + 0.095, h + 0.1);
  };
}

function busRear(b: BusSpec): Painter {
  return (ctx, k, w, h) => {
    bg(ctx, k.body, w, h);
    roofEdge(ctx, k.edge, w, 0.05);
    let tailV: number;
    let tailH: number;
    let bumperV: number;
    if (b.deck2) {
      glassPane(ctx, k, 0.07, 0.11, w - 0.14, 0.34, 0.04);
      hband(ctx, k.deckBand, w, 0.535, 0.655);
      glassPane(ctx, k, 0.13, 0.71, w - 0.26, 0.2, 0.03);
      louvres(ctx, 0.17, 0.99, w - 0.34, 0.24, 4, shadeColor(k.pal.dark, -0.4));
      tailV = 0.98;
      tailH = 0.3;
      bumperV = 1.335;
    } else {
      rrect(ctx, w / 2 - 0.1, 0.065 * h, 0.2, 0.07 * h, 0.015, '#14171c');
      amberDashes(ctx, w / 2, 0.1 * h, 0.12, 0.025, 2);
      glassPane(ctx, k, 0.07, 0.17 * h, w - 0.14, 0.27 * h, 0.04);
      louvres(ctx, 0.17, 0.51 * h, w - 0.34, 0.26 * h, 4, shadeColor(k.pal.dark, -0.4));
      tailV = 0.5 * h;
      tailH = 0.32 * h;
      bumperV = 0.85 * h;
    }
    tailCluster(ctx, 0.02, tailV, 0.09, tailH);
    tailCluster(ctx, w - 0.11, tailV, 0.09, tailH);
    bumperBar(ctx, -0.03, bumperV, w + 0.06, 0.09, false);
    plateAt(ctx, w / 2, bumperV + 0.045, 0.18, 0.055, PLATE_REAR);
    hband(ctx, UNDER, w, bumperV + 0.095, h + 0.1);
  };
}

function busCorner(b: BusSpec, front: boolean): Painter {
  return (ctx, k, w, h) => {
    bg(ctx, mixColor(k.side, k.body, 0.5), w, h);
    roofEdge(ctx, k.edge, w, front ? 0.05 : 0.06);
    if (b.deck2) {
      glassPane(ctx, k, -0.05, front ? 0.085 : 0.1, w + 0.1, 0.4, 0, false);
      hband(ctx, k.deckBand, w, 0.535, 0.655);
      glassPane(ctx, k, -0.05, front ? 0.68 : 0.71, w + 0.1, front ? 0.42 : 0.35, 0, false);
    } else {
      glassPane(ctx, k, -0.05, (front ? 0.17 : 0.13) * h, w + 0.1, (front ? 0.43 : 0.43) * h, 0, false);
    }
    const st = b.deck2 ? 1.14 : 0.645 * h;
    if (!front) hband(ctx, k.stripe, w, st, st + 0.05);
    const bv = b.deck2 ? 1.335 : 0.85 * h;
    hband(ctx, BUMPER, w, bv, bv + 0.09);
    hband(ctx, UNDER, w, bv + 0.095, h + 0.1);
    if (front) rrect(ctx, -0.02, (b.deck2 ? 1.17 : 0.685 * h) - 0.055, w * 0.7, 0.04, 0.01, AMBER);
  };
}

function busRoof(b: BusSpec): Painter {
  return (ctx, k, w, h) => {
    ctx.translate(w / 2, h / 2);
    roofSurface(ctx, b.W / 2, -b.L / 2, b.L / 2, b.c, b.c, k.roof, k.roofRim, k.pal.light);
    const lay = layoutOf(b.kind);
    for (const f of lay.features) if (f.t !== 'sign') paintFeature(ctx, f, k.pal);
    if (b.deck2) {
      // Front dome of the upper deck: a slightly darker lip across the nose.
      ctx.fillStyle = withAlpha(shadeColor(k.pal.dark, -0.2), 0.25);
      ctx.fillRect(-b.W / 2 + 0.08, -b.L / 2 + 0.04, b.W - 0.16, 0.035);
    }
    // Clean roofs on the lot (just the direction arrow); seat sockets are drawn per frame
    // while a vehicle boards (drawVehicle25D, showPips).
    if (k.mystery) for (const m of lay.mystery) mysteryDecal(ctx, m.x, m.y, Math.min(m.s * 0.46, lay.hw - 0.13));
  };
}

function busModel(b: BusSpec): Model25 {
  const mb = new ModelBuilder();
  const hw = b.W / 2;
  const hl = b.L / 2;
  mb.prism(mb.block(0, 0), 'body', -hw, -hl, hw, hl, b.c, b.c, 0, b.H, {
    front: busFront(b),
    rear: busRear(b),
    side: busSide(b),
    cornerF: busCorner(b, true),
    cornerR: busCorner(b, false),
    top: busRoof(b),
  });
  const lay = layoutOf(b.kind);
  return mb.build(b.kind, { roofZ: b.H, pips: lay.pips, pipR: lay.pipR, badge: { x: 0, y: lay.badge.y, z: b.H, s: 0.5 }, beacon: null, livery: null });
}

// ---------------------------------------------------------------------------------------
// The 4-seat car: a boxy late-80s five-door hatchback (after the owner's photo). Short
// sloping bonnet with a black scuttle panel, a tall glasshouse with black frames and B/C
// pillars, a flat roof running almost to the back and a near-vertical hatch, black plastic
// wrap-round bumpers, rubbing strips and wheel-arch trims, big rectangular headlamps with a
// slatted grille between them, silver wheels and amber side repeaters. No badges.
// ---------------------------------------------------------------------------------------

const CAR = {
  L: KIND_SPECS.mini.length,
  W: KIND_SPECS.mini.width,
  /** Waist (bonnet / hatch lip) height and roof height. */
  zw: 0.36,
  zr: 0.62,
  cF: 0.06,
  cR: 0.06,
  /** Glasshouse: half width; windscreen base / roof front; roof rear / hatch glass base. */
  ghw: 0.335,
  yb0: -0.36,
  yb1: 0.76,
  yt0: -0.1,
  yt1: 0.7,
  /** B pillar (between the doors) and C pillar (rear door / quarter light). */
  bPillar: 0.2,
  cPillar: 0.56,
  axles: [-0.5, 0.52],
  R: 0.12,
};
/** Car seat pips: 2 x 2 in the middle of the long roof (local coordinates). */
const CAR_PIPS = pipRows((CAR.yt0 + CAR.yt1) / 2 - PIP_ROW / 2, 2);
const CAR_TRIM = '#1d2025';
const CAR_PLASTIC = '#2b2e34';

function carFront(ctx: Ctx, k: Look25, w: number, h: number): void {
  bg(ctx, k.body, w, h);
  hband(ctx, k.edge, w, -0.08, 0.02);
  // Big rectangular headlamps with a body-coloured slatted grille between them.
  const lw = w * 0.3;
  headlamp(ctx, 0.012, 0.038, lw, 0.1);
  headlamp(ctx, w - 0.012 - lw, 0.038, lw, 0.1);
  const gx = 0.024 + lw;
  const gw = w - 2 * gx;
  rrect(ctx, gx, 0.044, gw, 0.088, 0.008, shadeColor(k.body, -0.16));
  ctx.fillStyle = '#15171b';
  for (let i = 0; i < 4; i++) ctx.fillRect(gx + 0.01, 0.054 + i * 0.019, gw - 0.02, 0.009);
  // Black plastic bumper with the number plate set into it.
  rrect(ctx, -0.04, 0.163, w + 0.08, 0.108, 0.02, CAR_PLASTIC);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(-0.04, 0.166, w + 0.08, 0.01);
  plateAt(ctx, w / 2, 0.214, 0.18, 0.05, PLATE_FRONT);
  hband(ctx, UNDER, w, 0.275, h + 0.1);
}

function carRear(ctx: Ctx, k: Look25, w: number, h: number): void {
  bg(ctx, k.body, w, h);
  hband(ctx, k.edge, w, -0.08, 0.02);
  // Tall tail-lamp clusters at the corners: red over amber over white.
  for (const x of [0.006, w - 0.096]) {
    rrect(ctx, x, 0.018, 0.09, 0.145, 0.01, '#3a1411');
    ctx.fillStyle = TAIL;
    ctx.fillRect(x + 0.008, 0.026, 0.074, 0.07);
    ctx.fillStyle = AMBER;
    ctx.fillRect(x + 0.008, 0.1, 0.074, 0.03);
    ctx.fillStyle = '#efefeb';
    ctx.fillRect(x + 0.008, 0.133, 0.074, 0.022);
  }
  // Number plate recess on the hatch.
  rrect(ctx, w / 2 - 0.11, 0.05, 0.22, 0.075, 0.01, shadeColor(k.body, -0.12));
  plateAt(ctx, w / 2, 0.088, 0.17, 0.05, PLATE_REAR);
  rrect(ctx, -0.04, 0.17, w + 0.08, 0.1, 0.02, CAR_PLASTIC);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(-0.04, 0.173, w + 0.08, 0.01);
  hband(ctx, UNDER, w, 0.275, h + 0.1);
}

function carSide(ctx: Ctx, k: Look25, w: number, h: number, right: boolean): void {
  const yR = CAR.L / 2 - CAR.cR;
  const sOf = (y: number) => yR - y;
  bg(ctx, k.side, w, h);
  hband(ctx, k.edge, w, -0.08, 0.02);
  // Door shut lines (front door, rear door) and handles.
  ctx.fillStyle = withAlpha(shadeColor(k.pal.dark, -0.45), 0.75);
  for (const y of [CAR.yb0 + 0.03, CAR.bPillar, CAR.cPillar]) ctx.fillRect(sOf(y) - 0.005, 0, 0.01, 0.21);
  for (const y of [CAR.bPillar - 0.07, CAR.cPillar - 0.07]) rrect(ctx, sOf(y) - 0.025, 0.04, 0.05, 0.016, 0.006, '#202328');
  // Wide black rubbing strip along the doors.
  hband(ctx, CAR_PLASTIC, w, 0.112, 0.162);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(-0.05, 0.114, w + 0.1, 0.008);
  // Bumper ends wrapping round both corners, amber repeater on the front wing.
  rrect(ctx, -0.05, 0.163, 0.17, 0.108, 0.02, CAR_PLASTIC);
  rrect(ctx, w - 0.12, 0.163, 0.17, 0.108, 0.02, CAR_PLASTIC);
  rrect(ctx, sOf(CAR.axles[0] + 0.17) - 0.02, 0.068, 0.04, 0.02, 0.008, AMBER);
  // Black sill.
  hband(ctx, CAR_PLASTIC, w, 0.27, 0.3);
  hband(ctx, UNDER, w, 0.3, h + 0.1);
  // Wheels inside black plastic arch trims.
  for (const ay of CAR.axles) {
    const sx = sOf(ay);
    ctx.beginPath();
    ctx.arc(sx, h - CAR.R, CAR.R * 1.42, Math.PI, 0);
    ctx.lineWidth = 0.04;
    ctx.strokeStyle = CAR_PLASTIC;
    ctx.stroke();
    sideWheel(ctx, sx, h, CAR.R);
  }
  void right;
}

function carCorner(front: boolean): Painter {
  return (ctx, k, w, h) => {
    bg(ctx, mixColor(k.side, k.body, 0.5), w, h);
    hband(ctx, k.edge, w, -0.08, 0.02);
    if (front) rrect(ctx, -0.02, 0.05, w + 0.04, 0.05, 0.008, AMBER);
    else {
      ctx.fillStyle = '#3a1411';
      ctx.fillRect(-0.05, 0.018, w + 0.1, 0.145);
      ctx.fillStyle = TAIL;
      ctx.fillRect(-0.05, 0.026, w + 0.1, 0.07);
      ctx.fillStyle = AMBER;
      ctx.fillRect(-0.05, 0.1, w + 0.1, 0.03);
    }
    hband(ctx, CAR_PLASTIC, w, 0.112, 0.162);
    hband(ctx, CAR_PLASTIC, w, 0.163, 0.271);
    hband(ctx, UNDER, w, 0.275, h + 0.1);
  };
}

function carDeck(ctx: Ctx, k: Look25, w: number, h: number): void {
  ctx.translate(w / 2, h / 2);
  const hw = CAR.W / 2;
  const hl = CAR.L / 2;
  const top = mixColor(k.roof, k.body, 0.35);
  chamferPath(ctx, hw, -hl, hl, CAR.cF, CAR.cR);
  ctx.fillStyle = shadeColor(top, -0.1);
  ctx.fill();
  chamferPath(ctx, hw - 0.022, -hl + 0.022, hl - 0.022, CAR.cF - 0.01, CAR.cR - 0.01);
  ctx.fillStyle = bevelX(ctx, -hw, hw, shadeColor(top, -0.06), top, mixColor(top, k.pal.light, 0.25));
  ctx.fill();
  // Bonnet shut lines down both wings.
  ctx.lineWidth = 0.011;
  ctx.strokeStyle = withAlpha(shadeColor(k.pal.dark, -0.35), 0.45);
  for (const x of [-hw + 0.055, hw - 0.055]) {
    ctx.beginPath();
    ctx.moveTo(x, -hl + 0.03);
    ctx.lineTo(x, CAR.yb0 - 0.08);
    ctx.stroke();
  }
  // A soft crease along the bonnet's front edge.
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fillRect(-hw + 0.06, -hl + 0.035, CAR.W - 0.12, 0.01);
  // Black scuttle panel at the foot of the windscreen.
  rrect(ctx, -hw + 0.05, CAR.yb0 - 0.075, CAR.W - 0.1, 0.065, 0.012, CAR_TRIM);
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(-hw + 0.08, CAR.yb0 - 0.05, CAR.W - 0.16, 0.008);
  // The hatch's lower lip behind the glass.
  ctx.fillStyle = withAlpha(shadeColor(k.pal.dark, -0.5), 0.5);
  ctx.fillRect(-hw + 0.05, CAR.yb1 + 0.005, CAR.W - 0.1, 0.01);
}

/** Car glass catches more sky than a bus's (it is small and raked). */
function skyGlass(k: Look25): { glassA: string; glassB: string } {
  return { glassA: mixColor(k.glassA, '#a9c2da', 0.38), glassB: mixColor(k.glassB, '#4a5f76', 0.3) };
}

function carWind(ctx: Ctx, k: Look25, w: number, h: number): void {
  bg(ctx, CAR_TRIM, w, h);
  glassPane(ctx, skyGlass(k), 0.03, 0.026, w - 0.06, h - 0.05, 0.028);
  ctx.strokeStyle = 'rgba(18,20,24,0.85)';
  ctx.lineWidth = 0.012;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(w * 0.32, h - 0.032);
  ctx.lineTo(w * 0.1, h - 0.1);
  ctx.moveTo(w * 0.64, h - 0.032);
  ctx.lineTo(w * 0.42, h - 0.1);
  ctx.stroke();
}

function carRearWindow(ctx: Ctx, k: Look25, w: number, h: number): void {
  bg(ctx, CAR_TRIM, w, h);
  glassPane(ctx, skyGlass(k), 0.035, 0.028, w - 0.07, h - 0.056, 0.028, false);
  ctx.fillStyle = 'rgba(255,140,90,0.26)';
  for (let i = 1; i < 5; i++) ctx.fillRect(0.07, 0.028 + ((h - 0.056) * i) / 5, w - 0.14, 0.005);
  // Rear wiper.
  ctx.strokeStyle = 'rgba(18,20,24,0.85)';
  ctx.lineWidth = 0.011;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(w * 0.5, h - 0.03);
  ctx.lineTo(w * 0.28, h - 0.11);
  ctx.stroke();
}

function carRoof(ctx: Ctx, k: Look25, w: number, h: number): void {
  rrect(ctx, 0, 0, w, h, 0.03, k.roofRim);
  ctx.beginPath();
  roundRectPath(ctx, 0.025, 0.022, w - 0.05, h - 0.044, 0.022);
  ctx.fillStyle = bevelX(ctx, 0, w, mixColor(k.roof, k.roofRim, 0.3), k.roof, mixColor(k.roof, k.pal.light, 0.35));
  ctx.fill();
  // Aerial stub at the front of the roof (as in the photo).
  fillCircle(ctx, w / 2, 0.06, 0.016, '#16181c');
  ctx.translate(w / 2, -CAR.yt0);
  if (k.mystery) mysteryDecal(ctx, 0, (CAR.yt0 + CAR.yt1) / 2, 0.17);
}

function carModel(): Model25 {
  const mb = new ModelBuilder();
  const b = mb.block(0, 0);
  const hw = CAR.W / 2;
  const hl = CAR.L / 2;
  mb.prism(b, 'lower', -hw, -hl, hw, hl, CAR.cF, CAR.cR, 0, CAR.zw, { front: carFront, rear: carRear, side: carSide, cornerF: carCorner(true), cornerR: carCorner(false), top: carDeck });
  mb.cabin(mb.block(0, 1), 'cab', CAR.ghw, CAR.yb0, CAR.yb1, CAR.yt0, CAR.yt1, CAR.zw, CAR.zr, {
    wind: carWind,
    rearw: carRearWindow,
    top: carRoof,
    pillars: [
      { y: CAR.bPillar, w: 0.06 },
      { y: CAR.cPillar, w: 0.05 },
    ],
    trim: CAR_TRIM,
  });
  return mb.build('mini', { roofZ: CAR.zr, pips: CAR_PIPS, pipR: PIP_R, badge: { x: 0, y: (CAR.yt0 + CAR.yt1) / 2, z: CAR.zr, s: 0.44 }, beacon: null, livery: null });
}

// ---------------------------------------------------------------------------------------
// Fire engine (blood red) and ambulance (UK yellow/green Battenburg)
// ---------------------------------------------------------------------------------------

const FIRE25 = { base: '#990c0c', side: '#850909', roof: '#a8201b', dark: '#560404', light: '#c93a32' };
const FIRE_LOOK = (): Look25 => ({ ...look25('livery'), pal: { base: FIRE25.base, light: FIRE25.light, dark: FIRE25.dark }, body: FIRE25.base, side: FIRE25.side, roof: FIRE25.roof, roofRim: FIRE25.dark, edge: '#b8bec7', frame: '#2a2e36' });
const FIRE = { L: 2.6, W: 0.86, cabEnd: -0.5, zCab: 0.98, zBody: 1.1, c: 0.08, axles: [-0.88, 0.7], R: 0.15 };

function hivis(ctx: Ctx, w: number, v: number, hgt: number): void {
  hband(ctx, HIVIS, w, v, v + hgt);
  hband(ctx, '#f4f6f8', w, v + hgt * 0.38, v + hgt * 0.62);
}

function fireCabFront(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = FIRE_LOOK();
  bg(ctx, FIRE25.base, w, h);
  roofEdge(ctx, CAB_WHITE.base, w, 0.075);
  glassPane(ctx, k, 0.035, 0.1, w - 0.07, 0.37, 0.04);
  hivis(ctx, w, 0.5, 0.07);
  // Chrome grille, headlamps and blue grille flashers.
  rrect(ctx, w / 2 - 0.16, 0.6, 0.32, 0.2, 0.02, '#c9ced6');
  ctx.fillStyle = '#3a3f48';
  for (let i = 0; i < 5; i++) ctx.fillRect(w / 2 - 0.14, 0.62 + i * 0.036, 0.28, 0.018);
  headlamp(ctx, 0.03, 0.62, 0.12, 0.09);
  headlamp(ctx, w - 0.15, 0.62, 0.12, 0.09);
  rrect(ctx, 0.04, 0.73, 0.09, 0.04, 0.01, '#2f7bff');
  rrect(ctx, w - 0.13, 0.73, 0.09, 0.04, 0.01, '#2f7bff');
  bumperBar(ctx, -0.03, 0.83, w + 0.06, 0.09, true);
  plateAt(ctx, w / 2, 0.875, 0.18, 0.05, PLATE_FRONT);
  hband(ctx, UNDER, w, 0.925, h + 0.1);
}

function fireCabSide(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = FIRE_LOOK();
  const yR = FIRE.cabEnd - FIRE.c;
  const sOf = (y: number) => yR - y;
  bg(ctx, FIRE25.side, w, h);
  roofEdge(ctx, CAB_WHITE.base, w, 0.075);
  glassPane(ctx, k, 0.05, 0.12, 0.23, 0.3, 0.03, false);
  glassPane(ctx, k, 0.32, 0.1, w - 0.36, 0.36, 0.03, false);
  ctx.fillStyle = withAlpha(FIRE25.dark, 0.8);
  ctx.fillRect(0.3, 0.08, 0.012, 0.75);
  ctx.fillRect(0.02, 0.08, 0.012, 0.75);
  hivis(ctx, w, 0.56, 0.08);
  hband(ctx, shadeColor(FIRE25.side, -0.3), w, h - 0.085, h - 0.035);
  hband(ctx, UNDER, w, h - 0.035, h + 0.1);
  rrect(ctx, 0.04, h - 0.17, 0.2, 0.05, 0.015, '#c9ced6');
  sideWheel(ctx, sOf(FIRE.axles[0]), h, FIRE.R);
}

function fireCabCorner(front: boolean): Painter {
  return (ctx, _k, w, h) => {
    const k = FIRE_LOOK();
    bg(ctx, mixColor(FIRE25.side, FIRE25.base, 0.5), w, h);
    roofEdge(ctx, CAB_WHITE.base, w, 0.075);
    if (front) glassPane(ctx, k, -0.05, 0.1, w + 0.1, 0.37, 0, false);
    hivis(ctx, w, front ? 0.5 : 0.56, front ? 0.07 : 0.08);
    hband(ctx, front ? '#c9ced6' : shadeColor(FIRE25.side, -0.3), w, front ? 0.83 : h - 0.085, front ? 0.92 : h - 0.035);
    hband(ctx, UNDER, w, front ? 0.925 : h - 0.035, h + 0.1);
  };
}

function fireCabTop(ctx: Ctx, _k: Look25, w: number, h: number): void {
  ctx.translate(w / 2, 0);
  roofSurface(ctx, FIRE.W / 2, 0, h, FIRE.c, FIRE.c, CAB_WHITE.base, CAB_WHITE.dark, CAB_WHITE.light);
  lightBar(ctx, -0.97 - -FIRE.L / 2, 0.6, 0.1);
}

function fireBodySide(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const yR = FIRE.L / 2 - 0.06;
  const sOf = (y: number) => yR - y;
  bg(ctx, FIRE25.side, w, h);
  roofEdge(ctx, '#b8bec7', w, 0.05);
  // Three roller-shutter lockers.
  const s0 = 0.05;
  const s1 = w - 0.04;
  const gap = 0.045;
  const lw = (s1 - s0 - gap * 2) / 3;
  for (let i = 0; i < 3; i++) {
    const x = s0 + i * (lw + gap);
    const g = ctx.createLinearGradient(0, 0.08, 0, 0.62);
    g.addColorStop(0, ALU_A);
    g.addColorStop(1, ALU_B);
    rrect(ctx, x, 0.08, lw, 0.54, 0.02, g);
    ctx.fillStyle = 'rgba(70,78,90,0.32)';
    for (let v = 0.11; v < 0.6; v += 0.036) ctx.fillRect(x + 0.01, v, lw - 0.02, 0.008);
    rrect(ctx, x + lw * 0.3, 0.56, lw * 0.4, 0.03, 0.01, '#3a3f48');
  }
  hivis(ctx, w, 0.66, 0.085);
  hband(ctx, shadeColor(FIRE25.side, -0.3), w, h - 0.085, h - 0.035);
  hband(ctx, UNDER, w, h - 0.035, h + 0.1);
  sideWheel(ctx, sOf(FIRE.axles[1]), h, FIRE.R + 0.01, true);
}

function fireBodyRear(ctx: Ctx, _k: Look25, w: number, h: number): void {
  bg(ctx, FIRE25.base, w, h);
  roofEdge(ctx, '#b8bec7', w, 0.05);
  const g = ctx.createLinearGradient(0, 0.08, 0, 0.5);
  g.addColorStop(0, ALU_A);
  g.addColorStop(1, ALU_B);
  rrect(ctx, 0.06, 0.08, w - 0.12, 0.42, 0.02, g);
  ctx.fillStyle = 'rgba(70,78,90,0.32)';
  for (let v = 0.11; v < 0.48; v += 0.036) ctx.fillRect(0.07, v, w - 0.14, 0.008);
  chevronBlock(ctx, 0.12, 0.55, w - 0.24, 0.32, FIRE25.base);
  tailCluster(ctx, 0.015, 0.55, 0.085, 0.3);
  tailCluster(ctx, w - 0.1, 0.55, 0.085, 0.3);
  bumperBar(ctx, -0.03, 0.9, w + 0.06, 0.09, false);
  plateAt(ctx, w / 2, 0.945, 0.18, 0.05, PLATE_REAR);
  hband(ctx, UNDER, w, 1.0, h + 0.1);
}

function fireBodyFront(ctx: Ctx, _k: Look25, w: number, h: number): void {
  bg(ctx, FIRE25.base, w, h);
  roofEdge(ctx, '#b8bec7', w, 0.05);
  hband(ctx, shadeColor(FIRE25.base, -0.35), w, 0.07, 0.12);
}

function fireBodyCorner(ctx: Ctx, _k: Look25, w: number, h: number): void {
  bg(ctx, mixColor(FIRE25.side, FIRE25.base, 0.5), w, h);
  roofEdge(ctx, '#b8bec7', w, 0.05);
  hivis(ctx, w, 0.66, 0.085);
  hband(ctx, BUMPER, w, 0.9, 0.99);
  hband(ctx, UNDER, w, 1.0, h + 0.1);
}

function fireBodyTop(ctx: Ctx, _k: Look25, w: number, _h: number): void {
  const y0 = FIRE.cabEnd;
  ctx.translate(w / 2, -y0);
  const hl = FIRE.L / 2;
  roofSurface(ctx, FIRE.W / 2, y0, hl, 0, 0.06, FIRE25.roof, FIRE25.dark, FIRE25.light);
  // Locker-top seams and ladder gantry bars.
  ctx.fillStyle = withAlpha(FIRE25.dark, 0.55);
  for (const y of [-0.1, 0.5]) ctx.fillRect(-FIRE.W / 2 + 0.06, y, FIRE.W - 0.12, 0.012);
  for (const gy of [-0.42, 0.62]) rrect(ctx, -FIRE.W / 2 + 0.1, gy - 0.025, FIRE.W - 0.2, 0.05, 0.02, '#3a3f49');
  // Shadow cast by the raised ladder.
  ctx.fillStyle = 'rgba(30,0,0,0.3)';
  ctx.fillRect(-0.1, y0, 0.24, 0.96 - y0 + 0.04);

  // Hose reel lying across the back.
  const ry = hl - 0.2;
  const rh = 0.17;
  const rw = 0.27;
  rrect(ctx, -rw - 0.04, ry - rh / 2 - 0.02, rw * 2 + 0.08, rh + 0.04, 0.04, 'rgba(40,0,0,0.35)');
  const hg = ctx.createLinearGradient(0, ry - rh / 2, 0, ry + rh / 2);
  hg.addColorStop(0, '#5a0807');
  hg.addColorStop(0.45, '#d8443a');
  hg.addColorStop(1, '#4a0606');
  rrect(ctx, -rw, ry - rh / 2, rw * 2, rh, 0.05, hg);
  ctx.strokeStyle = 'rgba(40,0,0,0.5)';
  ctx.lineWidth = 0.008;
  ctx.beginPath();
  for (let x = -rw + 0.04; x < rw - 0.02; x += 0.04) {
    ctx.moveTo(x, ry - rh / 2 + 0.01);
    ctx.lineTo(x, ry + rh / 2 - 0.01);
  }
  ctx.stroke();
  for (const side of [-1, 1]) rrect(ctx, side * rw - 0.022, ry - rh / 2 - 0.025, 0.044, rh + 0.05, 0.018, '#d6dbe1');
}

/** The roof ladder, a plate raised above the roof (drawn after the body and cab). */
function fireLadder(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const rx = 0.088;
  const cx = w / 2;
  ctx.fillStyle = '#c3c9d1';
  for (let y = 0.07; y < h - 0.03; y += 0.078) ctx.fillRect(cx - rx, y, rx * 2, 0.022);
  for (const side of [-1, 1]) {
    rrect(ctx, cx + side * rx - 0.02, 0.02, 0.04, h - 0.04, 0.015, '#69727e');
    rrect(ctx, cx + side * rx - 0.012, 0.028, 0.024, h - 0.056, 0.01, '#f1f3f6');
  }
  rrect(ctx, cx - rx - 0.035, 0.0, rx * 2 + 0.07, 0.055, 0.024, '#2a2f38');
}

function fireModel(): Model25 {
  const mb = new ModelBuilder();
  const hw = FIRE.W / 2;
  const hl = FIRE.L / 2;
  mb.prism(mb.block(0, 0), 'cab', -hw, -hl, hw, FIRE.cabEnd, FIRE.c, FIRE.c, 0, FIRE.zCab, {
    front: fireCabFront,
    side: fireCabSide,
    cornerF: fireCabCorner(true),
    cornerR: fireCabCorner(false),
    top: fireCabTop,
  });
  mb.prism(mb.block(1, 0), 'body', -hw, FIRE.cabEnd, hw, hl, 0, 0.06, 0, FIRE.zBody, {
    front: fireBodyFront,
    rear: fireBodyRear,
    side: fireBodySide,
    cornerR: fireBodyCorner,
    top: fireBodyTop,
  });
  mb.plate('ladder', -0.13, -0.75, 0.13, 0.96, FIRE.zBody + 0.07, fireLadder);
  const lay = layoutOf('fire');
  return mb.build('fire', { roofZ: FIRE.zBody, pips: lay.pips, pipR: lay.pipR, badge: { x: 0, y: 0, z: FIRE.zBody, s: 0.5 }, beacon: { y: -0.97, w: 0.6, z: FIRE.zCab }, livery: 'fire' });
}

const AMB = { L: 1.95, W: 0.84, boxY0: -0.42, zBox: 1.05, cabHW: 0.4, zBonnet: 0.46, zCab: 0.84, cabB0: -0.76, cabT0: -0.6, axles: [-0.675, 0.645], R: 0.13 };
/** Ambulance seat pips: 2 x 3 on the box roof. */
const AMB_PIPS = pipRows(-0.12, 3);
const AMB_LOOK = (): Look25 => ({ ...look25('livery'), pal: AMB_YELLOW, body: AMB_YELLOW.base, side: shadeColor(AMB_YELLOW.base, -0.08), roof: AMB_ROOF.base, roofRim: AMB_ROOF.dark, edge: '#f4f6f2', frame: shadeColor(AMB_YELLOW.base, -0.15) });

function ambBoxSide(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = AMB_LOOK();
  const yR = AMB.L / 2 - 0.06;
  const sOf = (y: number) => yR - y;
  bg(ctx, k.side, w, h);
  roofEdge(ctx, '#f4f6f2', w, 0.05);
  // Frosted side window at the front of the box, blue corner lamps.
  glassPane(ctx, { glassA: '#d9e6ee', glassB: '#a9bccb' }, w - 0.36, 0.12, 0.27, 0.25, 0.025, false);
  rrect(ctx, 0.02, 0.06, 0.09, 0.05, 0.015, '#2f7bff');
  rrect(ctx, w - 0.11, 0.06, 0.09, 0.05, 0.015, '#2f7bff');
  chequer(ctx, -0.02, 0.5, w + 0.04, 2, 0.085, AMB_GREEN, k.side);
  hband(ctx, '#e9edf0', w, 0.69, 0.71);
  hband(ctx, shadeColor(k.side, -0.3), w, h - 0.085, h - 0.035);
  hband(ctx, UNDER, w, h - 0.035, h + 0.1);
  sideWheel(ctx, sOf(AMB.axles[1]), h, AMB.R);
}

function ambBoxRear(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = AMB_LOOK();
  bg(ctx, k.body, w, h);
  roofEdge(ctx, '#f4f6f2', w, 0.05);
  ctx.fillStyle = withAlpha(shadeColor(AMB_YELLOW.dark, -0.3), 0.8);
  ctx.fillRect(w / 2 - 0.006, 0.07, 0.012, 0.82);
  glassPane(ctx, k, 0.08, 0.14, w / 2 - 0.13, 0.22, 0.02, false);
  glassPane(ctx, k, w / 2 + 0.05, 0.14, w / 2 - 0.13, 0.22, 0.02, false);
  rrect(ctx, 0.015, 0.06, 0.07, 0.05, 0.015, '#2f7bff');
  rrect(ctx, w - 0.085, 0.06, 0.07, 0.05, 0.015, '#2f7bff');
  chequer(ctx, -0.02, 0.5, w + 0.04, 2, 0.09, AMB_GREEN, k.body, 1);
  chevronBlock(ctx, 0.09, 0.73, w - 0.18, 0.15, '#e2231a');
  tailCluster(ctx, 0.012, 0.72, 0.065, 0.17);
  tailCluster(ctx, w - 0.077, 0.72, 0.065, 0.17);
  bumperBar(ctx, -0.03, 0.9, w + 0.06, 0.08, false);
  plateAt(ctx, w / 2, 0.94, 0.17, 0.05, PLATE_REAR);
  hband(ctx, UNDER, w, 0.985, h + 0.1);
}

function ambBoxFront(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = AMB_LOOK();
  bg(ctx, k.body, w, h);
  roofEdge(ctx, '#f4f6f2', w, 0.04);
  // Blue light bar across the top of the box, above the cab.
  rrect(ctx, 0.04, 0.05, w - 0.08, 0.1, 0.03, '#1b2029');
  const n = 6;
  const lw = (w - 0.12) / n;
  for (let i = 0; i < n; i++) rrect(ctx, 0.06 + i * lw, 0.065, lw - 0.012, 0.07, 0.015, i === 2 || i === 3 ? '#eef3fa' : '#2f7bff');
  chequer(ctx, -0.02, 0.5, w + 0.04, 2, 0.09, AMB_GREEN, k.body);
}

function ambBoxCorner(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = AMB_LOOK();
  bg(ctx, mixColor(k.side, k.body, 0.5), w, h);
  roofEdge(ctx, '#f4f6f2', w, 0.05);
  chequer(ctx, -0.02, 0.5, w + 0.04, 2, 0.085, AMB_GREEN, k.body);
  hband(ctx, BUMPER, w, 0.9, 0.98);
  hband(ctx, UNDER, w, 0.985, h + 0.1);
}

function ambBoxTop(ctx: Ctx, _k: Look25, w: number, _h: number): void {
  const y0 = AMB.boxY0;
  ctx.translate(w / 2, -y0);
  const hl = AMB.L / 2;
  const hw = AMB.W / 2;
  roofSurface(ctx, hw, y0, hl, 0.06, 0.06, AMB_ROOF.base, AMB_ROOF.dark, AMB_ROOF.light);
  // Chequer trim along the roof edges.
  ctx.save();
  chamferPath(ctx, hw - 0.04, y0 + 0.04, hl - 0.04, 0.04, 0.04);
  ctx.clip();
  for (const side of [-1, 1]) {
    for (let i = 0, y = y0; y < hl; y += 0.07, i++) {
      ctx.fillStyle = i % 2 ? AMB_GREEN : AMB_YELLOW.base;
      ctx.fillRect(side < 0 ? -hw : hw - 0.1, y, 0.06, 0.07);
    }
  }
  ctx.restore();

  lightBar(ctx, -0.33, 0.62, 0.09);
  // Star of life.
  const sy = 0.66;
  const sr = 0.14;
  ctx.save();
  ctx.translate(0, sy);
  ctx.lineCap = 'butt';
  for (const [col, wd, rad] of [
    ['#ffffff', 0.11, sr + 0.016],
    [LIFE_BLUE, 0.08, sr],
  ] as const) {
    ctx.strokeStyle = col;
    ctx.lineWidth = wd;
    ctx.beginPath();
    for (let q = 0; q < 3; q++) {
      const a = Math.PI / 2 + (q * Math.PI) / 3;
      ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
      ctx.lineTo(-Math.cos(a) * rad, -Math.sin(a) * rad);
    }
    ctx.stroke();
  }
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 0.016;
  ctx.beginPath();
  ctx.moveTo(0, -sr * 0.7);
  ctx.lineTo(0, sr * 0.7);
  ctx.stroke();
  ctx.restore();
}

function ambCabFront(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = AMB_LOOK();
  bg(ctx, k.body, w, h);
  hband(ctx, '#fff38a', w, -0.08, 0.03);
  chequer(ctx, -0.02, 0.04, w + 0.04, 1, 0.06, AMB_GREEN, k.body);
  headlamp(ctx, 0.02, 0.12, 0.12, 0.09);
  headlamp(ctx, w - 0.14, 0.12, 0.12, 0.09);
  rrect(ctx, 0.16, 0.12, w - 0.32, 0.12, 0.015, '#1b1e23');
  ctx.fillStyle = 'rgba(200,206,214,0.5)';
  for (let i = 1; i < 4; i++) ctx.fillRect(0.17, 0.12 + i * 0.03, w - 0.34, 0.007);
  rrect(ctx, 0.03, 0.235, 0.08, 0.035, 0.01, '#2f7bff');
  rrect(ctx, w - 0.11, 0.235, 0.08, 0.035, 0.01, '#2f7bff');
  bumperBar(ctx, -0.03, 0.31, w + 0.06, 0.085, false);
  plateAt(ctx, w / 2, 0.352, 0.17, 0.05, PLATE_FRONT);
  hband(ctx, UNDER, w, 0.4, h + 0.1);
}

function ambCabSide(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = AMB_LOOK();
  const yR = AMB.boxY0;
  const sOf = (y: number) => yR - y;
  bg(ctx, k.side, w, h);
  hband(ctx, '#fff38a', w, -0.08, 0.025);
  chequer(ctx, -0.02, 0.04, w + 0.04, 1, 0.06, AMB_GREEN, k.side, 1);
  ctx.fillStyle = withAlpha(shadeColor(AMB_YELLOW.dark, -0.3), 0.7);
  ctx.fillRect(0.02, 0.0, 0.01, 0.38);
  rrect(ctx, 0.06, 0.13, 0.05, 0.016, 0.006, '#2a2d33');
  hband(ctx, shadeColor(k.side, -0.3), w, h - 0.085, h - 0.035);
  hband(ctx, UNDER, w, h - 0.035, h + 0.1);
  sideWheel(ctx, sOf(AMB.axles[0]), h, AMB.R);
}

function ambCabCorner(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = AMB_LOOK();
  bg(ctx, mixColor(k.side, k.body, 0.5), w, h);
  hband(ctx, '#fff38a', w, -0.08, 0.03);
  chequer(ctx, -0.02, 0.04, w + 0.04, 1, 0.06, AMB_GREEN, k.body);
  rrect(ctx, 0.0, 0.13, w, 0.05, 0.01, AMBER);
  hband(ctx, BUMPER, w, 0.31, 0.395);
  hband(ctx, UNDER, w, 0.4, h + 0.1);
}

function ambBonnet(ctx: Ctx, _k: Look25, w: number, _h: number): void {
  const k = AMB_LOOK();
  const y0 = -AMB.L / 2;
  ctx.translate(w / 2, -y0);
  chamferPath(ctx, AMB.cabHW, y0, AMB.boxY0, 0.1, 0);
  ctx.fillStyle = shadeColor(k.body, -0.12);
  ctx.fill();
  chamferPath(ctx, AMB.cabHW - 0.022, y0 + 0.022, AMB.boxY0, 0.09, 0);
  ctx.fillStyle = bevelX(ctx, -AMB.cabHW, AMB.cabHW, shadeColor(k.body, -0.05), k.body, '#fff38a');
  ctx.fill();
  ctx.fillStyle = withAlpha(shadeColor(AMB_YELLOW.dark, -0.4), 0.5);
  ctx.fillRect(-AMB.cabHW + 0.05, AMB.cabB0 - 0.03, AMB.cabHW * 2 - 0.1, 0.018);
}

function ambWind(ctx: Ctx, _k: Look25, w: number, h: number): void {
  const k = AMB_LOOK();
  bg(ctx, k.frame, w, h);
  glassPane(ctx, look25(0), 0.03, 0.03, w - 0.06, h - 0.06, 0.03);
}

function ambCabTop(ctx: Ctx, _k: Look25, w: number, h: number): void {
  rrect(ctx, 0, 0, w, h, 0.02, AMB_YELLOW.dark);
  rrect(ctx, 0.02, 0.018, w - 0.04, h - 0.036, 0.015, mixColor(AMB_YELLOW.base, '#ffffff', 0.25));
}

function ambulanceModel(): Model25 {
  const mb = new ModelBuilder();
  const hw = AMB.W / 2;
  const hl = AMB.L / 2;
  mb.prism(mb.block(0, 0), 'bonnet', -AMB.cabHW, -hl, AMB.cabHW, AMB.boxY0, 0.1, 0, 0, AMB.zBonnet, { front: ambCabFront, side: ambCabSide, cornerF: ambCabCorner, top: ambBonnet });
  mb.cabin(mb.block(0, 1), 'cab', AMB.cabHW - 0.02, AMB.cabB0, AMB.boxY0, AMB.cabT0, AMB.boxY0, AMB.zBonnet, AMB.zCab, { wind: ambWind, top: ambCabTop });
  mb.prism(mb.block(1, 0), 'box', -hw, AMB.boxY0, hw, hl, 0.06, 0.06, 0, AMB.zBox, { front: ambBoxFront, rear: ambBoxRear, side: ambBoxSide, cornerF: ambBoxCorner, cornerR: ambBoxCorner, top: ambBoxTop });
  return mb.build('ambulance', { roofZ: AMB.zBox, pips: AMB_PIPS, pipR: PIP_R, badge: { x: 0, y: 0.1, z: AMB.zBox, s: 0.5 }, beacon: { y: -0.33, w: 0.62, z: AMB.zBox }, livery: 'ambulance' });
}

const MODELS25 = new Map<VehicleKind, Model25>();
function model25(kind: VehicleKind): Model25 {
  let m = MODELS25.get(kind);
  if (!m) {
    if (kind === 'mini') m = carModel();
    else if (kind === 'fire') m = fireModel();
    else if (kind === 'ambulance') m = ambulanceModel();
    else m = busModel(BUS_SPECS[kind] ?? BUS_SPECS.city!);
    MODELS25.set(kind, m);
  }
  return m;
}

// ---------------------------------------------------------------------------------------
// Baked art: one atlas per (model, colour, device scale)
// ---------------------------------------------------------------------------------------

/** Vertical faces are stored foreshortened (as they are displayed) with a little supersampling. */
const VERT_RES = PZ * 1.35;

interface Art25 {
  atlas: HTMLCanvasElement;
  /** Per texture: sx, sy, sw, sh in atlas pixels. */
  rects: Float32Array;
  glass: string;
  frame: string;
}

const artCache = new Map<string, Art25>();

function lookForModel(model: Model25, color: ColorKey | 'livery'): Look25 {
  if (model.livery === 'fire') return FIRE_LOOK();
  if (model.livery === 'ambulance') return AMB_LOOK();
  return look25(color);
}

function art25(model: Model25, color: ColorKey | 'livery', px: number): Art25 {
  const key = `${model.id}|${color}|${px}`;
  const hit = artCache.get(key);
  if (hit) return hit;
  const look = lookForModel(model, color);
  const n = model.tex.length;
  const sizes = model.tex.map((t) => [Math.max(2, Math.ceil(t.w * px)), Math.max(2, Math.ceil(t.h * px * (t.vert ? VERT_RES : 1)))]);
  const G = 3;
  const area = sizes.reduce((s, [w, h]) => s + (w + G) * (h + G), 0);
  const maxW = Math.max(...sizes.map(([w]) => w));
  const W = Math.max(maxW + G * 2, Math.ceil(Math.sqrt(area) * 1.25));
  const order = sizes.map((_, i) => i).sort((p, q) => sizes[q][1] - sizes[p][1]);
  const rects = new Float32Array(n * 4);
  let x = G;
  let y = G;
  let rowH = 0;
  for (const i of order) {
    const [w, h] = sizes[i];
    if (x + w + G > W) {
      x = G;
      y += rowH + G;
      rowH = 0;
    }
    rects[i * 4] = x;
    rects[i * 4 + 1] = y;
    rects[i * 4 + 2] = w;
    rects[i * 4 + 3] = h;
    x += w + G;
    rowH = Math.max(rowH, h);
  }
  const canvas = makeCanvas(W, y + rowH + G);
  const ctx = canvas.getContext('2d')!;
  for (let i = 0; i < n; i++) {
    const t = model.tex[i];
    const rx = rects[i * 4];
    const ry = rects[i * 4 + 1];
    const rw = rects[i * 4 + 2];
    const rh = rects[i * 4 + 3];
    ctx.save();
    ctx.beginPath();
    ctx.rect(rx - 1, ry - 1, rw + 2, rh + 2);
    ctx.clip();
    ctx.setTransform(rw / t.w, 0, 0, rh / t.h, rx, ry);
    t.paint(ctx, look, t.w, t.h);
    ctx.restore();
  }
  const art: Art25 = { atlas: canvas, rects, glass: mixColor(mixColor(look.glassA, look.glassB, 0.45), '#8fa6bd', 0.28), frame: look.frame };
  if (artCache.size >= 280) {
    let drop = 70;
    for (const k of artCache.keys()) {
      artCache.delete(k);
      if (--drop <= 0) break;
    }
  }
  artCache.set(key, art);
  return art;
}

// ---------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------

const SHADE_DARK: readonly string[] = Array.from({ length: 17 }, (_, i) => `rgba(6,8,14,${((i / 16) * 0.26).toFixed(3)})`);
const SHADE_LIGHT: readonly string[] = Array.from({ length: 17 }, (_, i) => `rgba(255,255,255,${((i / 16) * 0.12).toFixed(3)})`);

/** Vehicle pose: centre, scaled rotation, height-to-ground factor and lift. */
interface Pose25 {
  x: number;
  y: number;
  /** cos/sin of the heading times the scale. */
  C: number;
  S: number;
  /** Unscaled cos/sin (normals). */
  cos: number;
  sin: number;
  /** Ground-y offset per unit of local height, and for the lift. */
  zs: number;
  z0: number;
  s: number;
}

function pose25(x: number, y: number, angle: number, s: number, alt: number): Pose25 {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x, y, C: cos * s, S: sin * s, cos, sin, zs: s * Z_TO_GROUND_Y, z0: alt * Z_TO_GROUND_Y, s };
}

function faceShade(f: Face25, P: Pose25): string | null {
  if (f.nx === 0 && f.ny === 0) return null;
  const gnx = f.nx * P.cos - f.ny * P.sin;
  const gny = f.nx * P.sin + f.ny * P.cos;
  const d = (gnx + gny) * Math.SQRT1_2;
  const q = Math.min(16, Math.round(Math.abs(d) * 16));
  if (q === 0) return null;
  return d > 0 ? SHADE_DARK[q] : SHADE_LIGHT[q];
}

const PX = new Float64Array(8);
const PYS = new Float64Array(8);

function drawGlass25(ctx: Ctx, m: DOMMatrix, art: Art25, f: Face25, P: Pose25): void {
  const p = f.p;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const q = p[i];
    PX[i] = P.x + q[0] * P.C - q[1] * P.S;
    PYS[i] = P.y + q[0] * P.S + q[1] * P.C - q[2] * P.zs - P.z0;
  }
  let area = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += PX[i] * PYS[j] - PX[j] * PYS[i];
  }
  if (area <= 1e-5 * P.s * P.s) return;
  ctx.setTransform(m);
  ctx.beginPath();
  ctx.moveTo(PX[0], PYS[0]);
  for (let i = 1; i < n; i++) ctx.lineTo(PX[i], PYS[i]);
  ctx.closePath();
  ctx.fillStyle = art.glass;
  ctx.fill();
  const sh = faceShade(f, P);
  if (sh) {
    ctx.fillStyle = sh;
    ctx.fill();
  }
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.032 * P.s;
  ctx.strokeStyle = f.trim ?? art.frame;
  ctx.stroke();
  const line = (a: V3, b: V3, wid: number) => {
    ctx.beginPath();
    ctx.moveTo(P.x + a[0] * P.C - a[1] * P.S, P.y + a[0] * P.S + a[1] * P.C - a[2] * P.zs - P.z0);
    ctx.lineTo(P.x + b[0] * P.C - b[1] * P.S, P.y + b[0] * P.S + b[1] * P.C - b[2] * P.zs - P.z0);
    ctx.lineWidth = wid * P.s;
    ctx.stroke();
  };
  if (f.pillar) line(f.pillar[0], f.pillar[1], 0.05);
  if (f.pillars) for (const [a, b, wid] of f.pillars) line(a, b, wid);
}

function drawFace25(ctx: Ctx, m: DOMMatrix, art: Art25, f: Face25, P: Pose25): void {
  if (f.ti < 0) {
    drawGlass25(ctx, m, art, f, P);
    return;
  }
  const [a, b, c] = f.p;
  const tlx = P.x + a[0] * P.C - a[1] * P.S;
  const tly = P.y + a[0] * P.S + a[1] * P.C - a[2] * P.zs - P.z0;
  const dbx = b[0] - a[0];
  const dby = b[1] - a[1];
  const dcx = c[0] - a[0];
  const dcy = c[1] - a[1];
  const ux = dbx * P.C - dby * P.S;
  const uy = dbx * P.S + dby * P.C - (b[2] - a[2]) * P.zs;
  const vx = dcx * P.C - dcy * P.S;
  const vy = dcx * P.S + dcy * P.C - (c[2] - a[2]) * P.zs;
  if (ux * vy - uy * vx <= 1e-5 * P.s * P.s) return;
  const A = m.a * ux + m.c * uy;
  const B = m.b * ux + m.d * uy;
  const Cc = m.a * vx + m.c * vy;
  const D = m.b * vx + m.d * vy;
  ctx.setTransform(A, B, Cc, D, m.a * tlx + m.c * tly + m.e, m.b * tlx + m.d * tly + m.f);
  // Grow each face by ~half a device pixel so neighbouring faces overlap (no seams).
  const eu = Math.min(0.25, 0.5 / (Math.hypot(A, B) + 1e-6));
  const ev = Math.min(0.25, 0.5 / (Math.hypot(Cc, D) + 1e-6));
  const r = art.rects;
  const i = f.ti * 4;
  ctx.drawImage(art.atlas, r[i], r[i + 1], r[i + 2], r[i + 3], -eu, -ev, 1 + 2 * eu, 1 + 2 * ev);
  const sh = faceShade(f, P);
  if (sh) {
    ctx.fillStyle = sh;
    ctx.fillRect(-eu, -ev, 1 + 2 * eu, 1 + 2 * ev);
  }
}

// --- overlays -----------------------------------------------------------------------------

const overlayCache = new Map<string, HTMLCanvasElement>();

function cachedSprite(key: string, size: number, paint: (ctx: Ctx, size: number) => void): HTMLCanvasElement {
  let c = overlayCache.get(key);
  if (c) return c;
  c = makeCanvas(size, size);
  paint(c.getContext('2d')!, size);
  if (overlayCache.size > 400) overlayCache.clear();
  overlayCache.set(key, c);
  return c;
}

/** Filled seat pip sprite covering a square of side 2 * PIP_R * 1.7. */
function pipSprite(livery: Livery | null, color: ColorKey, px: number): HTMLCanvasElement {
  const R = PIP_R * 1.7;
  const size = Math.max(4, Math.ceil(R * 2 * px));
  return cachedSprite(`pip|${livery ?? color}|${size}`, size, (ctx, sz) => {
    ctx.setTransform(sz / (R * 2), 0, 0, sz / (R * 2), sz / 2, sz / 2);
    drawFilledPip(ctx, 0, 0, PIP_R, palOf(color), livery);
  });
}

/** An empty seat socket (radius r) as a sprite, tinted for the vehicle's colour or livery. */
function socketSprite(livery: Livery | null, color: ColorKey, r: number, px: number): HTMLCanvasElement {
  const R = r * 1.7;
  const size = Math.max(4, Math.ceil(R * 2 * px));
  return cachedSprite(`socket|${livery ?? color}|${r}|${size}`, size, (ctx, sz) => {
    ctx.setTransform(sz / (R * 2), 0, 0, sz / (R * 2), sz / 2, sz / 2);
    const pal: Pal =
      livery === 'fire'
        ? { base: FIRE25.base, light: FIRE25.light, dark: FIRE25.dark }
        : livery === 'ambulance'
          ? AMB_ROOF
          : palOf(color);
    pipSockets(ctx, [{ x: 0, y: 0 }], r, pal);
  });
}

/** Key / padlock pair colours (pair index modulo the list). */
export const PAIR_TINTS: readonly string[] = ['#ffc629', '#3fb6ff', '#ff6fb1', '#7ed957', '#b48cff', '#ff8a3d', '#2fd4c4', '#e9edf2'];

export function pairTint(pair: number): string {
  return PAIR_TINTS[((pair % PAIR_TINTS.length) + PAIR_TINTS.length) % PAIR_TINTS.length];
}

const BADGE_INK = '#1d2027';

/** Small numbered tag (pair number) at (x, y) in badge units. */
function pairTag(ctx: Ctx, x: number, y: number, label: string, tint: string): void {
  fillCircle(ctx, x, y, 0.15, BADGE_INK);
  fillCircle(ctx, x, y, 0.12, tint);
  unitText(ctx, label, x, y + 0.005, label.length > 1 ? 0.13 : 0.17, BADGE_INK, { weight: 900 });
}

function paintKeyBadge(ctx: Ctx, pair: number, label: string): void {
  const tint = pairTint(pair);
  fillCircle(ctx, 0.02, 0.035, 0.4, 'rgba(0,0,0,0.3)');
  fillCircle(ctx, 0, 0, 0.4, BADGE_INK);
  fillCircle(ctx, 0, 0, 0.345, '#ffffff');
  ctx.save();
  ctx.rotate(-Math.PI / 4);
  ctx.lineJoin = 'round';
  // Key: ring bow, shaft and two teeth, tint over a dark outline.
  for (const [col, grow] of [
    [BADGE_INK, 0.035],
    [tint, 0],
  ] as const) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(-0.14, 0, 0.115 + grow, 0, Math.PI * 2);
    ctx.arc(-0.14, 0, Math.max(0.01, 0.05 - grow), 0, Math.PI * 2, true);
    ctx.fill();
    ctx.fillRect(-0.04 - grow, -0.035 - grow, 0.3 + grow * 2, 0.07 + grow * 2);
    ctx.fillRect(0.12 - grow, 0.0, 0.05 + grow * 2, 0.11 + grow);
    ctx.fillRect(0.2 - grow, 0.0, 0.05 + grow * 2, 0.085 + grow);
  }
  ctx.restore();
  if (label) pairTag(ctx, 0.25, 0.25, label, tint);
}

function paintLockBadge(ctx: Ctx, pair: number, label: string): void {
  const tint = pairTint(pair);
  fillCircle(ctx, 0.02, 0.035, 0.4, 'rgba(0,0,0,0.3)');
  fillCircle(ctx, 0, 0, 0.4, BADGE_INK);
  fillCircle(ctx, 0, 0, 0.345, '#ffffff');
  ctx.lineCap = 'round';
  // Shackle.
  ctx.beginPath();
  ctx.moveTo(-0.11, -0.01);
  ctx.lineTo(-0.11, -0.1);
  ctx.arc(0, -0.1, 0.11, Math.PI, 0);
  ctx.lineTo(0.11, -0.01);
  ctx.lineWidth = 0.09;
  ctx.strokeStyle = BADGE_INK;
  ctx.stroke();
  ctx.lineWidth = 0.045;
  ctx.strokeStyle = '#b9c1cc';
  ctx.stroke();
  // Body and keyhole.
  rrect(ctx, -0.19, -0.04, 0.38, 0.27, 0.06, BADGE_INK);
  rrect(ctx, -0.16, -0.015, 0.32, 0.22, 0.045, tint);
  fillCircle(ctx, 0, 0.06, 0.04, BADGE_INK);
  ctx.fillStyle = BADGE_INK;
  ctx.fillRect(-0.016, 0.06, 0.032, 0.08);
  if (label) pairTag(ctx, 0.25, 0.25, label, tint);
}

function paintQuestion(ctx: Ctx): void {
  unitText(ctx, '?', 0, 0.01, 0.62, '#ffffff', { weight: 900, stroke: '#3d4550', strokeW: 0.1 });
}

/** Upright badge sprite: covers [-0.5, 0.5] badge units (the disc has radius 0.4). */
function badgeSprite(type: 'q' | 'key' | 'lock', pair: number, devSize: number, label = ''): HTMLCanvasElement {
  const size = Math.max(8, Math.ceil(devSize / 4) * 4);
  return cachedSprite(`badge|${type}|${pair}|${label}|${size}`, size, (ctx, sz) => {
    ctx.setTransform(sz, 0, 0, sz, sz / 2, sz / 2);
    if (type === 'q') paintQuestion(ctx);
    else if (type === 'key') paintKeyBadge(ctx, pair, label);
    else paintLockBadge(ctx, pair, label);
  });
}

/** Draw an upright badge whose disc has diameter `d` lot units at ground point (gx, gy). */
function drawBadgeAt(ctx: Ctx, m: DOMMatrix, pxu: number, gx: number, gy: number, d: number, type: 'q' | 'key' | 'lock', pair: number, label = ''): void {
  const D = d / 0.8;
  const spr = badgeSprite(type, pair, D * pxu, label);
  ctx.setTransform(pxu, 0, 0, pxu, m.a * gx + m.c * gy + m.e, m.b * gx + m.d * gy + m.f);
  ctx.drawImage(spr, -D / 2, -D / 2, D, D);
}

let glowCanvas: HTMLCanvasElement | null = null;
function glowSprite(): HTMLCanvasElement {
  if (glowCanvas) return glowCanvas;
  const c = makeCanvas(64, 64);
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(170,210,255,1)');
  gr.addColorStop(0.3, 'rgba(60,130,255,0.55)');
  gr.addColorStop(1, 'rgba(40,100,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  glowCanvas = c;
  return c;
}

function groundOf(P: Pose25, lx: number, ly: number, z: number): [number, number] {
  return [P.x + lx * P.C - ly * P.S, P.y + lx * P.S + ly * P.C - z * P.zs - P.z0];
}

/**
 * Draws a vehicle in 2.5D. `ctx` must be in the scene's GROUND transform (see
 * projection.ts); (x, y) is the vehicle centre on the ground and `angle` its heading
 * (0 = nose up the screen, clockwise radians). Draw shadows (drawVehicleShadow25D) for all
 * vehicles first, then vehicles back to front (depthKey). The transform is left unchanged.
 */
export function drawVehicle25D(ctx: CanvasRenderingContext2D, kind: VehicleKind, x: number, y: number, angle: number, o: Vehicle25DOptions): void {
  const alpha = o.alpha ?? 1;
  const s = o.scale ?? 1;
  if (alpha <= 0 || s <= 0) return;
  const model = model25(kind);
  const m = ctx.getTransform();
  const pxu = Math.hypot(m.a, m.b) || 1;
  const px = bucketPx(pxu);
  const art = art25(model, model.livery ? 'livery' : o.color, px);
  const P = pose25(x, y, angle, s, o.alt ?? 0);
  const prevAlpha = ctx.globalAlpha;
  if (alpha < 1) ctx.globalAlpha = prevAlpha * alpha;
  // Forward vector's ground y is -cos(angle): positive means the nose is nearer the camera.
  const order = -P.cos > 0 ? model.orderNear : model.orderFar;
  for (const bi of order) {
    const faces = model.blocks[bi].faces;
    for (let i = 0; i < faces.length; i++) drawFace25(ctx, m, art, faces[i], P);
  }
  for (const f of model.post) drawFace25(ctx, m, art, f, P);
  ctx.setTransform(m);

  // Overlays on the roof plane.
  const mystery = o.color === 'mystery' && !model.livery;
  if (o.showPips && !mystery) {
    // Boarding: every seat as a socket, filled ones as pips.
    const spr = pipSprite(model.livery, o.color, px);
    const hole = socketSprite(model.livery, o.color, model.pipR, px);
    const R = PIP_R * 1.7 * s;
    const Rs = model.pipR * 1.7 * s;
    const n = Math.min(model.pips.length, Math.floor(o.filled));
    for (let i = 0; i < model.pips.length; i++) {
      const p = model.pips[i];
      const [gx, gy] = groundOf(P, p.x, p.y, model.roofZ);
      if (i < n) ctx.drawImage(spr, gx - R, gy - R, R * 2, R * 2);
      else ctx.drawImage(hole, gx - Rs, gy - Rs, Rs * 2, Rs * 2);
    }
  }
  if (model.beacon && o.beacon !== false) {
    const b = model.beacon;
    const ph = o.time * 7;
    const prevOp = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    const base = ctx.globalAlpha;
    for (const side of [-1, 1]) {
      const a = Math.pow(Math.max(0, side * Math.sin(ph)), 1.5) * 0.85;
      if (a < 0.02) continue;
      const [gx, gy] = groundOf(P, side * b.w * 0.3, b.y, b.z + 0.03);
      const r = 0.36 * s;
      ctx.globalAlpha = base * a;
      ctx.drawImage(glowSprite(), gx - r, gy - r, r * 2, r * 2);
    }
    ctx.globalAlpha = base;
    ctx.globalCompositeOperation = prevOp;
  }
  const bd = model.badge;
  const d = bd.s * s;
  if (o.arrow) {
    // Roof arrow pointing the way the vehicle drives (local -y is the nose). When a badge
    // sits on the roof the arrow moves towards the nose so both stay readable.
    const badged = mystery || o.lockPair !== undefined || o.keyPair !== undefined;
    const W = KIND_SPECS[kind].width;
    const len = KIND_SPECS[kind].length;
    const cy = bd.y - (badged ? Math.min(0.55, len * 0.24) : 0);
    const hw = 0.31 * W;
    const hl = 0.3 * W;
    const sw = 0.115 * W;
    const sl = 0.3 * W;
    const tip = cy - (hl + sl) / 2;
    const pts: [number, number][] = [
      [0, tip],
      [hw, tip + hl],
      [sw, tip + hl],
      [sw, tip + hl + sl],
      [-sw, tip + hl + sl],
      [-sw, tip + hl],
      [-hw, tip + hl],
    ];
    const z = model.roofZ + 0.01;
    ctx.beginPath();
    pts.forEach(([lx, ly], i) => {
      const [gx, gy] = groundOf(P, bd.x + lx, ly, z);
      if (i === 0) ctx.moveTo(gx, gy);
      else ctx.lineTo(gx, gy);
    });
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.05 * s;
    ctx.strokeStyle = 'rgba(20,26,36,0.28)';
    ctx.stroke();
    // White vehicles (palette 10) get a dark arrow so it still reads.
    ctx.fillStyle = o.color === 10 ? '#5a6374' : 'rgba(255,255,255,0.96)';
    ctx.fill();
  }
  if (o.lockPair !== undefined) {
    const [gx, gy] = groundOf(P, bd.x, bd.y, bd.z);
    drawBadgeAt(ctx, m, pxu, gx, gy, d, 'lock', o.lockPair, o.pairLabel ?? '');
  } else {
    if (mystery) {
      const [gx, gy] = groundOf(P, bd.x, bd.y, bd.z);
      drawBadgeAt(ctx, m, pxu, gx, gy, d * 1.05, 'q', 0);
    }
    if (o.keyPair !== undefined) {
      const [gx, gy] = groundOf(P, bd.x, bd.y + (mystery ? Math.min(0.5, KIND_SPECS[kind].length * 0.28) : 0), bd.z);
      drawBadgeAt(ctx, m, pxu, gx, gy, mystery ? d * 0.8 : d, 'key', o.keyPair, o.pairLabel ?? '');
    }
  }
  ctx.setTransform(m);
  ctx.globalAlpha = prevAlpha;
}

// --- shadows ------------------------------------------------------------------------------

/** Ground offset of the shadow per unit of height: light from the top-left, high and behind. */
const SHADOW_DIR = { x: 0.26, y: 0.17 };
const SHADOW_STEPS = 72;

interface Shadow25 {
  canvas: HTMLCanvasElement;
  /** Ground-space rectangle relative to the vehicle centre. */
  x: number;
  y: number;
  w: number;
  h: number;
}

const shadow25Cache = new Map<string, Shadow25>();

/** Convex hull of a flat [x0, y0, x1, y1, ...] list (monotone chain), flat, clockwise in y-down. */
function convexHull(pts: readonly number[]): number[] {
  const n = pts.length / 2;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => pts[2 * a] - pts[2 * b] || pts[2 * a + 1] - pts[2 * b + 1]);
  const cross = (o: number, a: number, b: number) => (pts[2 * a] - pts[2 * o]) * (pts[2 * b + 1] - pts[2 * o + 1]) - (pts[2 * a + 1] - pts[2 * o + 1]) * (pts[2 * b] - pts[2 * o]);
  const lower: number[] = [];
  for (const i of idx) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop();
    lower.push(i);
  }
  const upper: number[] = [];
  for (let k = idx.length - 1; k >= 0; k--) {
    const i = idx[k];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop();
    upper.push(i);
  }
  lower.pop();
  upper.pop();
  const out: number[] = [];
  for (const i of lower.concat(upper)) out.push(pts[2 * i], pts[2 * i + 1]);
  return out;
}

function polyPath(ctx: Ctx, flat: readonly number[], dx = 0, dy = 0, grow = 0): void {
  let cx = 0;
  let cy = 0;
  const n = flat.length / 2;
  if (grow) {
    for (let i = 0; i < n; i++) {
      cx += flat[2 * i] / n;
      cy += flat[2 * i + 1] / n;
    }
  }
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    let x = flat[2 * i];
    let y = flat[2 * i + 1];
    if (grow) {
      const l = Math.hypot(x - cx, y - cy) || 1;
      x += ((x - cx) / l) * grow;
      y += ((y - cy) / l) * grow;
    }
    if (i === 0) ctx.moveTo(x + dx, y + dy);
    else ctx.lineTo(x + dx, y + dy);
  }
  ctx.closePath();
}

function shadow25(model: Model25, px: number, bucket: number): Shadow25 {
  const key = `${model.id}|${px}|${bucket}`;
  const hit = shadow25Cache.get(key);
  if (hit) return hit;
  const ang = (bucket / SHADOW_STEPS) * Math.PI * 2;
  const C = Math.cos(ang);
  const S = Math.sin(ang);
  const cast: number[] = [];
  const base: number[] = [];
  let maxZ = 0;
  for (const [lx, ly, z] of model.shadow) {
    const gx = lx * C - ly * S;
    const gy = lx * S + ly * C;
    base.push(gx, gy);
    cast.push(gx, gy, gx + SHADOW_DIR.x * z, gy + SHADOW_DIR.y * z);
    maxZ = Math.max(maxZ, z);
  }
  const hullCast = convexHull(cast);
  const hullBase = convexHull(base);
  const blur = 0.045 + 0.035 * maxZ;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < hullCast.length; i += 2) {
    x0 = Math.min(x0, hullCast[i]);
    x1 = Math.max(x1, hullCast[i]);
    y0 = Math.min(y0, hullCast[i + 1]);
    y1 = Math.max(y1, hullCast[i + 1]);
  }
  const pad = blur * 2.6 + 0.05;
  x0 -= pad;
  y0 -= pad;
  x1 += pad;
  y1 += pad;
  const spx = Math.max(6, px * 0.5);
  const cw = Math.ceil((x1 - x0) * spx);
  const ch = Math.ceil((y1 - y0) * spx);
  const canvas = makeCanvas(cw, ch);
  const ctx = canvas.getContext('2d')!;
  const sx = cw / (x1 - x0);
  const sy = ch / (y1 - y0);
  const OFF = 10000;
  ctx.setTransform(sx, 0, 0, sy, -x0 * sx - OFF, -y0 * sy);
  ctx.shadowOffsetX = OFF;
  ctx.fillStyle = '#000';
  ctx.shadowColor = 'rgba(0,0,0,0.3)';
  ctx.shadowBlur = blur * spx;
  polyPath(ctx, hullCast);
  ctx.fill();
  ctx.shadowColor = 'rgba(0,0,0,0.3)';
  ctx.shadowBlur = Math.max(1, 0.03 * spx);
  polyPath(ctx, hullBase, 0, 0, 0.025);
  ctx.fill();
  const sh: Shadow25 = { canvas, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  if (shadow25Cache.size >= 420) {
    let drop = 100;
    for (const k of shadow25Cache.keys()) {
      shadow25Cache.delete(k);
      if (--drop <= 0) break;
    }
  }
  shadow25Cache.set(key, sh);
  return sh;
}

/**
 * Soft ground shadow of a vehicle (ground transform), falling down-right. With `alt` (crane
 * lift) it moves further from the vehicle, grows and fades. Draw before the vehicles.
 */
export function drawVehicleShadow25D(ctx: CanvasRenderingContext2D, kind: VehicleKind, x: number, y: number, angle: number, alt = 0): void {
  const model = model25(kind);
  const px = bucketPx(deviceScale(ctx));
  const TAU = Math.PI * 2;
  let a = angle % TAU;
  if (a < 0) a += TAU;
  const sh = shadow25(model, px, Math.round((a / TAU) * SHADOW_STEPS) % SHADOW_STEPS);
  const lift = Math.max(0, alt);
  const grow = 1 + lift * 0.12;
  const prev = ctx.globalAlpha;
  if (lift > 0) ctx.globalAlpha = prev / (1 + lift * 0.9);
  ctx.drawImage(sh.canvas, x + SHADOW_DIR.x * lift + sh.x * grow, y + SHADOW_DIR.y * lift + sh.y * grow, sh.w * grow, sh.h * grow);
  ctx.globalAlpha = prev;
}

/** Convex outline (ground coordinates) of the vehicle as drawn: for tap hit-testing. */
export function vehicleHull25D(kind: VehicleKind, x: number, y: number, angle: number, alt = 0): { x: number; y: number }[] {
  const model = model25(kind);
  const P = pose25(x, y, angle, 1, alt);
  const flat: number[] = [];
  for (const [lx, ly, z] of model.corners) {
    const [gx, gy] = groundOf(P, lx, ly, z);
    flat.push(gx, gy);
  }
  const h = convexHull(flat);
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < h.length; i += 2) out.push({ x: h[i], y: h[i + 1] });
  return out;
}

/** Ground point of roof seat pip `seat` of a vehicle (e.g. for boarding animations). */
export function seatPoint25D(kind: VehicleKind, x: number, y: number, angle: number, seat: number, alt = 0): { x: number; y: number } {
  const model = model25(kind);
  const p = model.pips[Math.max(0, Math.min(model.pips.length - 1, seat))];
  const [gx, gy] = groundOf(pose25(x, y, angle, 1, alt), p.x, p.y, model.roofZ);
  return { x: gx, y: gy };
}

/** Height of the roof the seat pips sit on (lot units). */
export function roofHeight25D(kind: VehicleKind): number {
  return model25(kind).roofZ;
}

/** Ground point of a local point (lx, ly) at height z on a vehicle pose. */
export function projectLocal25D(x: number, y: number, angle: number, lx: number, ly: number, z: number, alt = 0): { x: number; y: number } {
  const [gx, gy] = groundOf(pose25(x, y, angle, 1, alt), lx, ly, z);
  return { x: gx, y: gy };
}

/**
 * Bakes the art for these kinds and colours at the given device scale ahead of time (e.g.
 * while a level loads) so the first frame does not stall.
 */
export function prewarm25D(kinds: readonly VehicleKind[], colors: readonly ColorKey[], pxPerUnit: number): void {
  const px = bucketPx(pxPerUnit);
  for (const k of kinds) {
    const model = model25(k);
    if (model.livery) art25(model, 'livery', px);
    else for (const c of colors) art25(model, c, px);
  }
}

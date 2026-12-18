/**
 * Vehicle, passenger and glyph artwork for Gridlock Depot.
 *
 * Everything here is original artwork drawn with Canvas 2D paths: no image files, no
 * external fonts. Style: bright "toy diorama" seen from directly above, light from the
 * top-left of the SCREEN (shadows fall down-right).
 *
 * All drawing functions work in LOT UNITS: the caller sets the context transform so that
 * 1 unit = one lot unit. Vehicle-local functions draw centred on the origin with the nose
 * pointing UP (-y). Vehicle bodies rotate with the vehicle, so they only carry symmetric
 * bevels; the directional shadow is placed in screen space by drawVehicleShadow, and
 * text/glyph overlays are counter-rotated so they always read upright.
 */
import { KIND_SPECS } from '../core/vehicles';
import { PALETTE, MYSTERY_COLORS, FIRE_COLOR, MEDIC_COLOR, type PaletteEntry } from '../core/palette';
import type { ColorId, VehicleKind } from '../core/types';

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
      // 1.3 long: van nose, two pip rows, roof hatch.
      return {
        ...base,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.28, rR: 0.15 }],
        axles: [-hl + 0.29, hl - 0.26],
        bonnet: 0.14,
        ws: 0.42,
        pips: pipRows(-0.1, 2),
        glyph: { x: 0, y: 0.385, r: 0.14 },
        badge: { x: 0, y: 0 },
        mystery: [{ x: 0, y: 0.1, s: 0.6 }],
        features: [{ t: 'hatch', y: 0.39, w: 0.27, h: 0.21 }],
        mirrorsY: -hl + 0.29,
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
        pips: pipRows(-0.3, 3),
        glyph: { x: 0, y: 0.56, r: 0.14 },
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

const FIRE_RED: Pal = { base: '#d8251c', light: '#ff6a55', dark: '#86130f' };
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

function paintVehicle(ctx: Ctx, kind: VehicleKind, color: ColorKey): void {
  const lay = layoutOf(kind);
  const pal = lay.livery ? LIVERY_PAL[lay.livery] : palOf(color);
  const isDouble = kind === 'double';
  lay.axles.forEach((ay, i) => {
    const dbl = isDouble || (lay.dualRear && i === lay.axles.length - 1);
    for (const side of [-1, 1]) drawWheel(ctx, side * (hwAt(lay, ay) - 0.01), ay, dbl);
  });
  drawMirrors(ctx, lay, lay.livery === 'ambulance' ? AMB_YELLOW : pal);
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
  const px = bucketPx(deviceScale(ctx));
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
  ctx.drawImage(spr.canvas, x - half, y + half - half * 2 * sy + bob, half * 2, half * 2 * sy);
  if (alpha < 1) ctx.globalAlpha = prev;
}

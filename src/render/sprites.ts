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
import { PALETTE, MYSTERY_COLORS, type PaletteEntry } from '../core/palette';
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
  /** Draw the colour-blind glyph on the roof. */
  symbols: boolean;
  /** Seconds, for subtle animation. */
  time: number;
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
}

interface VLayout {
  kind: VehicleKind;
  hw: number;
  hl: number;
  sections: Section[];
  joint: { y0: number; y1: number } | null;
  axles: number[];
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
  const base = { kind, hw, hl, joint: null, pipR: PIP_R, roofInset: 0.118, bonnet: 0 };
  switch (kind) {
    case 'mini':
      return {
        ...base,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.3, rR: 0.15 }],
        axles: [-hl + 0.3, hl - 0.28],
        bonnet: 0.15,
        ws: 0.45,
        pips: pipRows(-0.115, 2),
        glyph: { x: 0, y: 0.4, r: 0.15 },
        badge: { x: 0, y: -0.02 },
        mystery: [{ x: 0, y: 0.12, s: 0.62 }],
        features: [{ t: 'hatch', y: 0.4, w: 0.29, h: 0.24 }],
        mirrorsY: -hl + 0.3,
      };
    case 'midi':
      return {
        ...base,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.19, rR: 0.12 }],
        axles: [-hl + 0.37, hl - 0.4],
        ws: 0.29,
        pips: pipRows(-0.49, 3),
        glyph: { x: 0, y: 0.17, r: 0.15 },
        badge: { x: 0, y: -0.1 },
        mystery: [{ x: 0, y: -0.05, s: 0.72 }],
        features: [
          { t: 'ac', y: 0.5, w: 0.46, h: 0.32 },
          { t: 'grille', y: 0.82, w: 0.34, h: 0.1 },
        ],
        mirrorsY: -hl + 0.17,
      };
    case 'city':
      return {
        ...base,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.15, rR: 0.1 }],
        axles: [-hl + 0.43, hl - 0.58],
        ws: 0.26,
        pips: pipRows(-0.39, 4),
        glyph: { x: 0, y: 0.47, r: 0.15 },
        badge: { x: 0, y: 0 },
        mystery: [{ x: 0, y: 0.02, s: 0.78 }],
        features: [
          { t: 'sign', y: -0.915, w: 0.56, h: 0.075 },
          { t: 'ac', y: -0.66, w: 0.48, h: 0.3 },
          { t: 'ac', y: 0.8, w: 0.48, h: 0.3 },
          { t: 'grille', y: 1.08, w: 0.36, h: 0.1 },
        ],
        mirrorsY: -hl + 0.16,
      };
    case 'double':
      return {
        ...base,
        roofInset: 0.164,
        sections: [{ y0: -hl, y1: hl, nose: true, tail: true, rF: 0.14, rR: 0.12 }],
        axles: [-hl + 0.43, hl - 0.58],
        ws: 0.36,
        pips: pipRows(-0.71, 5, 0.13),
        glyph: { x: 0, y: 0.4, r: 0.15 },
        badge: { x: 0, y: -0.1 },
        mystery: [{ x: 0, y: -0.1, s: 0.74 }],
        features: [
          { t: 'skylight', y: 0.7, w: 0.3, h: 0.2 },
          { t: 'grille', y: 0.935, w: 0.34, h: 0.09 },
        ],
        mirrorsY: -hl + 0.2,
      };
    case 'bendy': {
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

function drawMirrors(ctx: Ctx, lay: VLayout, pal: Pal): void {
  const { hw, mirrorsY: y } = lay;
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
  const { hw } = lay;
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
  const { hw } = lay;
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
  const { hw } = lay;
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

function paintVehicle(ctx: Ctx, kind: VehicleKind, color: ColorKey): void {
  const lay = layoutOf(kind);
  const pal = palOf(color);
  const isDouble = kind === 'double';
  for (const ay of lay.axles) for (const side of [-1, 1]) drawWheel(ctx, side * (lay.hw - 0.01), ay, isDouble);
  drawMirrors(ctx, lay, pal);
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
    const key = `${kind}|${color}|${pxPerUnit.toFixed(2)}`;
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

function shadowSprite(kind: VehicleKind, px: number, soft: boolean): ShadowSprite {
  const key = `${kind}|${px}|${soft ? 1 : 0}`;
  let s = shadowCache.get(key);
  if (s) return s;
  const lay = layoutOf(kind);
  const spec = KIND_SPECS[kind];
  const blur = soft ? 0.02 + spec.height * 0.075 : 0.03;
  const grow = soft ? (kind === 'double' ? 0.05 : 0.02) : 0.0;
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
    bodyPath(ctx, -lay.hw - grow, sec.y0 - grow, lay.hw + grow, sec.y1 + grow, sec.rF, sec.rR, 0, 0);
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
  const core = shadowSprite(kind, px, false);
  ctx.globalAlpha = prevAlpha * (kind === 'double' ? 0.14 : 0.2);
  ctx.drawImage(core.canvas, -core.w / 2, -core.h / 2, core.w, core.h);
  const soft = shadowSprite(kind, px, true);
  ctx.globalAlpha = prevAlpha * (kind === 'double' ? 0.3 : 0.22);
  ctx.drawImage(soft.canvas, -soft.w / 2, -soft.h / 2, soft.w, soft.h);
  ctx.globalAlpha = prevAlpha;
}

// ---------------------------------------------------------------------------------------
// Per-frame overlay: seat pips, colour glyph, wheel clamp
// ---------------------------------------------------------------------------------------

function drawFilledPip(ctx: Ctx, x: number, y: number, r: number, pal: Pal): void {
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
  if (o.showPips && o.filled > 0 && o.color !== 'mystery') {
    const n = Math.min(lay.pips.length, Math.max(0, Math.floor(o.filled)));
    for (let i = 0; i < n; i++) drawFilledPip(ctx, lay.pips[i].x, lay.pips[i].y, lay.pipR, pal);
  }
  if (o.symbols && o.color !== 'mystery') {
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
  if (o.color === 'mystery') {
    // The "?" sits on the decal disc baked into the mystery sprite, kept upright.
    for (const m of lay.mystery) {
      ctx.save();
      uprightAt(ctx, m.x, m.y);
      unitText(ctx, '?', 0, 0, m.s * 0.74, '#ffffff', { weight: 900, stroke: '#3d4550', strokeW: m.s * 0.11 });
      ctx.restore();
    }
  }
  if (o.clampLeft > 0) drawClamp(ctx, lay, o.clampLeft, o.time);
}

// ---------------------------------------------------------------------------------------
// Passengers
// ---------------------------------------------------------------------------------------

/** Half-size of the passenger sprite box in units (at scale 1). */
const PAX_BOX = 0.23;
const PAX_FRAMES = 8;
const paxCache = new Map<string, { canvas: HTMLCanvasElement; px: number }>();

function paintPassenger(ctx: Ctx, color: ColorId, frame: number, symbols: boolean): void {
  const pal = palOf(color);
  const walking = frame >= 0;
  const ph = walking ? (frame / PAX_FRAMES) * Math.PI * 2 : 0;
  const sw = walking ? Math.sin(ph) : 0;
  const bob = walking ? -Math.abs(Math.cos(ph)) * 0.018 : 0;
  const outline = shadeColor(pal.dark, -0.15);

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
    ctx.fillStyle = '#353a45';
    ctx.fill();
  }

  ctx.save();
  ctx.translate(0, bob);
  ctx.lineJoin = 'round';
  // Body: rounded bell shape.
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
  const bg = ctx.createLinearGradient(-0.11, -0.06, 0.11, 0.15);
  bg.addColorStop(0, pal.light);
  bg.addColorStop(0.45, pal.base);
  bg.addColorStop(1, shadeColor(pal.base, -0.12));
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = 0.02;
  ctx.strokeStyle = outline;
  ctx.stroke();
  const glyph = PALETTE[color]?.glyph;
  if (symbols && glyph) {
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
    ctx.fillStyle = shadeColor(pal.base, -0.06);
    ctx.fill();
    ctx.lineWidth = 0.016;
    ctx.strokeStyle = outline;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, len * 1.85, 0.021, 0, Math.PI * 2);
    ctx.fillStyle = mixColor(pal.light, '#fff1de', 0.6);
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
  hg.addColorStop(1, mixColor(pal.light, '#fff1de', 0.55));
  ctx.fillStyle = hg;
  ctx.fill();
  ctx.lineWidth = 0.02;
  ctx.strokeStyle = outline;
  ctx.stroke();
  // Hair cap in the dark tone (reads as "top of the head" from above).
  ctx.beginPath();
  ctx.arc(0, hy, 0.074, Math.PI * 1.05, Math.PI * 1.95);
  ctx.quadraticCurveTo(0, hy - 0.03, -0.072, hy - 0.016);
  ctx.closePath();
  ctx.fillStyle = withAlpha(pal.dark, 0.85);
  ctx.fill();
  // Eyes.
  fillCircle(ctx, -0.029, hy + 0.012, 0.0125, '#2a2730');
  fillCircle(ctx, 0.029, hy + 0.012, 0.0125, '#2a2730');
  fillCircle(ctx, -0.033, hy + 0.008, 0.004, '#ffffff');
  fillCircle(ctx, 0.025, hy + 0.008, 0.004, '#ffffff');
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

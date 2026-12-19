/**
 * Colour palette for vehicles and passengers. Chosen for strong hue separation;
 * each colour also has a glyph used by the optional colour-blind symbols mode.
 */
export interface PaletteEntry {
  name: string;
  /** Main body colour. */
  base: string;
  /** Lighter roof / highlight colour. */
  light: string;
  /** Darker trim / outline colour. */
  dark: string;
  /** Glyph drawn in symbols mode. */
  glyph: 'circle' | 'square' | 'triangle' | 'diamond' | 'star' | 'plus' | 'heart' | 'bolt' | 'ring';
}

/**
 * The colours are sampled from the owner's photos of a gallery of painted glass panels.
 * Panels whose colours look alike (CIEDE2000 <= 12: the two pinks, cyan and teal, lemon
 * and golden yellow, orange and red-orange, brown and burgundy, gold and amber, navy and
 * black) are merged into one bus colour; black is never used. That leaves 14 colours.
 * Indices 0..11 are the logical ordinary colours stored in level data (11, Black, is never
 * dealt); 12 and 13 are the emergency uniforms; 14 and up are the extra panel colours that
 * only appear through the per-attempt colour deal (levels/play.ts).
 */
export const PALETTE: readonly PaletteEntry[] = [
  { name: 'Red', base: '#d0352f', light: '#e2827e', dark: '#85221e', glyph: 'circle' },
  { name: 'Blue', base: '#2a6fcc', light: '#7ba6df', dark: '#1b4783', glyph: 'square' },
  { name: 'Green', base: '#4fa64f', light: '#92c892', dark: '#336a33', glyph: 'triangle' },
  { name: 'Yellow', base: '#f6df16', light: '#f9eb6f', dark: '#9d8f0e', glyph: 'diamond' },
  { name: 'Purple', base: '#8872c2', light: '#b5a8d9', dark: '#57497c', glyph: 'star' },
  { name: 'Orange', base: '#ec6834', light: '#f3a181', dark: '#974321', glyph: 'plus' },
  { name: 'Turquoise', base: '#55bac2', light: '#96d4d9', dark: '#36777c', glyph: 'ring' },
  { name: 'Pink', base: '#eb85ad', light: '#f3b3cc', dark: '#96556f', glyph: 'heart' },
  { name: 'Brown', base: '#6c3a36', light: '#a48582', dark: '#452523', glyph: 'bolt' },
  { name: 'Light green', base: '#7fd98a', light: '#b0e7b6', dark: '#518b58', glyph: 'circle' },
  { name: 'White', base: '#dde9ea', light: '#f2f7f7', dark: '#8d9596', glyph: 'square' },
  // Never dealt (the owner excluded black); kept so indices stay stable.
  { name: 'Black', base: '#33363d', light: '#5c616b', dark: '#16181c', glyph: 'triangle' },
  // Special uniforms (not part of the random colour deal).
  { name: 'Firefighters', base: '#2b2f3a', light: '#ffcf2e', dark: '#15171d', glyph: 'plus' },
  { name: 'Paramedics', base: '#2e9d5a', light: '#f2f5f3', dark: '#1d6b3c', glyph: 'plus' },
  // The remaining panel colours, joining the deal later in the campaign.
  { name: 'Amber', base: '#eca52c', light: '#f3c77c', dark: '#976a1c', glyph: 'circle' },
  { name: 'Indigo', base: '#553c96', light: '#9686be', dark: '#362660', glyph: 'circle' },
  { name: 'Copper', base: '#ad6a45', light: '#cca38c', dark: '#6f442c', glyph: 'circle' },
];

/** Logical ordinary colours in level data are 0..NORMAL_COLORS-1 (at most 12 per level). */
export const NORMAL_COLORS = 12;
export const FIRE_COLOR = 12;
export const MEDIC_COLOR = 13;
export const BLACK = 11;

export function isSpecialColor(c: number): boolean {
  return c === FIRE_COLOR || c === MEDIC_COLOR;
}

/** Palette indices that can be dealt to a level's ordinary colours: everything but black. */
export const DEALABLE: readonly number[] = PALETTE.map((_, i) => i).filter((i) => i !== BLACK && !isSpecialColor(i));

export function isDealableColor(c: number): boolean {
  return c >= 0 && c < PALETTE.length && c !== BLACK && !isSpecialColor(c);
}

/**
 * The campaign level at which each palette colour joins the deal (indexed by palette index;
 * Infinity = never dealt): red, blue and green from the start, yellow by 8, orange by 15,
 * cyan at 20, then the rest at seeded-random levels until every panel colour has joined.
 */
export const COLOR_UNLOCK: readonly number[] = (() => {
  // Deterministic "random" unlocks (an LCG so this file needs no imports).
  let s = 0x5eed1234;
  const rnd = (lo: number, hi: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return lo + (s % (hi - lo + 1));
  };
  const u = new Array<number>(PALETTE.length).fill(Infinity);
  u[0] = u[1] = u[2] = 1;
  u[3] = 8; // yellow
  u[5] = 15; // orange
  u[6] = 20; // cyan
  // (The draws below keep their original order, so earlier unlock levels never move.)
  u[4] = rnd(30, 42); // purple
  u[7] = rnd(50, 70); // pink
  u[8] = rnd(80, 110); // brown
  u[9] = rnd(120, 160); // lime
  u[10] = rnd(180, 240); // white
  rnd(260, 330); // (was black: never dealt)
  u[14] = rnd(250, 275); // amber
  u[15] = rnd(320, 360); // indigo
  u[16] = rnd(400, 450); // copper
  return u;
})();

/** Palette indices in the random colour deal on campaign level n (may exceed 12). */
export function colorsForLevel(n: number): number[] {
  return DEALABLE.filter((c) => COLOR_UNLOCK[c] <= n);
}

/** Most logical colours a single level uses. */
export const MAX_LEVEL_COLORS = 12;

/** Perceptual distance between two palette colours (CIEDE2000). */
export function colorDistance(a: number, b: number): number {
  const [L1, a1, b1] = labOf(a);
  const [L2, a2, b2] = labOf(b);
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cb7 = Math.pow((C1 + C2) / 2, 7);
  const G = 0.5 * (1 - Math.sqrt(Cb7 / (Cb7 + Math.pow(25, 7))));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const h1p = (Math.atan2(b1, a1p) / rad + 360) % 360;
  const h2p = (Math.atan2(b2, a2p) / rad + 360) % 360;
  let dh = h2p - h1p;
  if (C1p * C2p === 0) dh = 0;
  else if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  const dL = L2 - L1;
  const dC = C2p - C1p;
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin((dh / 2) * rad);
  const Lb = (L1 + L2) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hb = Math.abs(h1p - h2p) <= 180 ? (h1p + h2p) / 2 : (h1p + h2p + 360) / 2;
  if (C1p * C2p === 0) hb = h1p + h2p;
  const T = 1 - 0.17 * Math.cos((hb - 30) * rad) + 0.24 * Math.cos(2 * hb * rad) + 0.32 * Math.cos((3 * hb + 6) * rad) - 0.2 * Math.cos((4 * hb - 63) * rad);
  const dth = 30 * Math.exp(-Math.pow((hb - 275) / 25, 2));
  const Cbp7 = Math.pow(Cbp, 7);
  const RC = 2 * Math.sqrt(Cbp7 / (Cbp7 + Math.pow(25, 7)));
  const SL = 1 + (0.015 * Math.pow(Lb - 50, 2)) / Math.sqrt(20 + Math.pow(Lb - 50, 2));
  const SC = 1 + 0.045 * Cbp;
  const SH = 1 + 0.015 * Cbp * T;
  const RT = -Math.sin(2 * dth * rad) * RC;
  return Math.sqrt(Math.pow(dL / SL, 2) + Math.pow(dC / SC, 2) + Math.pow(dH / SH, 2) + RT * (dC / SC) * (dH / SH));
}

const labCache = new Map<number, [number, number, number]>();
function labOf(c: number): [number, number, number] {
  const hit = labCache.get(c);
  if (hit) return hit;
  const hex = PALETTE[c].base;
  const lin = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  const x = (lin[0] * 0.4124 + lin[1] * 0.3576 + lin[2] * 0.1805) / 0.95047;
  const y = lin[0] * 0.2126 + lin[1] * 0.7152 + lin[2] * 0.0722;
  const z = (lin[0] * 0.0193 + lin[1] * 0.1192 + lin[2] * 0.9505) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const lab: [number, number, number] = [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
  labCache.set(c, lab);
  return lab;
}

export const MYSTERY_COLORS = { base: '#8d96a3', light: '#b9c1cc', dark: '#5d6570' };

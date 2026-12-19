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
 * The colours are taken from the owner's photos of a gallery of painted glass panels.
 * Indices 0..11 are the logical ordinary colours stored in level data (11, Black, is never
 * dealt); 12 and 13 are the emergency uniforms; 14 and up are extra panel colours that only
 * ever appear through the per-attempt colour deal (levels/play.ts).
 */
export const PALETTE: readonly PaletteEntry[] = [
  { name: 'Red', base: '#d8302e', light: '#e77f7d', dark: '#8a1f1d', glyph: 'circle' },
  { name: 'Blue', base: '#1f6fd6', light: '#74a6e6', dark: '#144789', glyph: 'square' },
  { name: 'Green', base: '#22a24e', light: '#76c591', dark: '#166832', glyph: 'triangle' },
  { name: 'Yellow', base: '#f5d90f', light: '#f9e76a', dark: '#9d8b0a', glyph: 'diamond' },
  { name: 'Purple', base: '#7b52d2', light: '#ad94e3', dark: '#4f3486', glyph: 'star' },
  { name: 'Orange', base: '#f07a1e', light: '#f6ad74', dark: '#9a4e13', glyph: 'plus' },
  { name: 'Cyan', base: '#3dc2cc', light: '#87d9df', dark: '#277c83', glyph: 'ring' },
  { name: 'Pink', base: '#e0579e', light: '#ec97c3', dark: '#8f3865', glyph: 'heart' },
  { name: 'Brown', base: '#74361f', light: '#a98274', dark: '#4a2314', glyph: 'bolt' },
  { name: 'Lime', base: '#5ed64d', light: '#9be691', dark: '#3c8931', glyph: 'circle' },
  { name: 'White', base: '#e2ebe8', light: '#f4f8f6', dark: '#919694', glyph: 'square' },
  // Never dealt (the owner excluded black); kept so indices stay stable.
  { name: 'Black', base: '#33363d', light: '#5c616b', dark: '#16181c', glyph: 'triangle' },
  // Special uniforms (not part of the random colour deal).
  { name: 'Firefighters', base: '#2b2f3a', light: '#ffcf2e', dark: '#15171d', glyph: 'plus' },
  { name: 'Paramedics', base: '#2e9d5a', light: '#f2f5f3', dark: '#1d6b3c', glyph: 'plus' },
  // More panel colours, joining the deal gradually through the campaign.
  { name: 'Marigold', base: '#f6a514', light: '#f9c76d', dark: '#9d6a0d', glyph: 'circle' },
  { name: 'Aquamarine', base: '#2fb89c', light: '#7ed3c2', dark: '#1e7664', glyph: 'circle' },
  { name: 'Indigo', base: '#4a26a6', light: '#8f78c8', dark: '#2f186a', glyph: 'circle' },
  { name: 'Burgundy', base: '#7a1f36', light: '#ad7482', dark: '#4e1423', glyph: 'circle' },
  { name: 'Rose', base: '#f294b8', light: '#f7bdd3', dark: '#9b5f76', glyph: 'circle' },
  { name: 'Forest', base: '#1e6a3c', light: '#74a386', dark: '#134426', glyph: 'circle' },
  { name: 'Copper', base: '#b2592d', light: '#cf987d', dark: '#72391d', glyph: 'circle' },
  { name: 'Mustard', base: '#c9a12a', light: '#dec57b', dark: '#81671b', glyph: 'circle' },
  { name: 'Navy', base: '#27395b', light: '#798499', dark: '#19243a', glyph: 'circle' },
  { name: 'Vermilion', base: '#e8532b', light: '#f1947c', dark: '#94351c', glyph: 'circle' },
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
  u[14] = rnd(250, 275); // marigold
  u[15] = rnd(285, 310); // aquamarine
  u[16] = rnd(320, 345); // indigo
  u[18] = rnd(355, 380); // rose
  u[19] = rnd(390, 415); // forest
  u[20] = rnd(425, 450); // copper
  u[17] = rnd(460, 485); // burgundy
  u[21] = rnd(495, 520); // mustard
  u[22] = rnd(530, 555); // navy
  u[23] = rnd(565, 590); // vermilion
  return u;
})();

/** Palette indices in the random colour deal on campaign level n (may exceed 12). */
export function colorsForLevel(n: number): number[] {
  return DEALABLE.filter((c) => COLOR_UNLOCK[c] <= n);
}

/** Most logical colours a single level uses. */
export const MAX_LEVEL_COLORS = 12;

/** Perceptual distance between two palette colours (CIE76 in Lab). */
export function colorDistance(a: number, b: number): number {
  const la = labOf(a);
  const lb = labOf(b);
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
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

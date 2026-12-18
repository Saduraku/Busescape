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

export const PALETTE: readonly PaletteEntry[] = [
  { name: 'Red', base: '#e8413c', light: '#ff7a6e', dark: '#a8231f', glyph: 'circle' },
  { name: 'Blue', base: '#2f7de1', light: '#6aaaf5', dark: '#1b4f99', glyph: 'square' },
  { name: 'Green', base: '#2fb35a', light: '#6bd98b', dark: '#1c7a3b', glyph: 'triangle' },
  { name: 'Yellow', base: '#f5c321', light: '#ffe172', dark: '#b88a0a', glyph: 'diamond' },
  { name: 'Purple', base: '#8a4fd6', light: '#b78af0', dark: '#5a2d99', glyph: 'star' },
  { name: 'Orange', base: '#f57f1f', light: '#ffab61', dark: '#b2540a', glyph: 'plus' },
  { name: 'Cyan', base: '#1fc2c8', light: '#6de6ea', dark: '#0f8589', glyph: 'ring' },
  { name: 'Pink', base: '#ef5fa7', light: '#ff9acb', dark: '#a8306d', glyph: 'heart' },
  { name: 'Brown', base: '#9a6a3f', light: '#c99a6c', dark: '#66421f', glyph: 'bolt' },
  { name: 'Lime', base: '#8fd13a', light: '#bdf07a', dark: '#5a8e17', glyph: 'circle' },
  // Special uniforms (not part of the random colour deal).
  { name: 'Firefighters', base: '#2b2f3a', light: '#ffcf2e', dark: '#15171d', glyph: 'plus' },
  { name: 'Paramedics', base: '#2e9d5a', light: '#f2f5f3', dark: '#1d6b3c', glyph: 'plus' },
];

/** Ordinary colours are palette indices 0..NORMAL_COLORS-1. */
export const NORMAL_COLORS = 10;
export const FIRE_COLOR = 10;
export const MEDIC_COLOR = 11;

export function isSpecialColor(c: number): boolean {
  return c === FIRE_COLOR || c === MEDIC_COLOR;
}

/**
 * The campaign level at which each ordinary colour joins the deal: red, blue and green
 * from the start, yellow by 8, orange by 15, cyan at 20, the rest at seeded-random levels.
 */
export const COLOR_UNLOCK: readonly number[] = (() => {
  // Deterministic "random" unlocks (an LCG so this file needs no imports).
  let s = 0x5eed1234;
  const rnd = (lo: number, hi: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return lo + (s % (hi - lo + 1));
  };
  const u = new Array<number>(NORMAL_COLORS).fill(1);
  u[3] = 8; // yellow
  u[5] = 15; // orange
  u[6] = 20; // cyan
  u[4] = rnd(34, 48); // purple
  u[7] = rnd(60, 85); // pink
  u[8] = rnd(100, 140); // brown
  u[9] = rnd(160, 230); // lime
  return u;
})();

/** Palette indices available for the random colour deal on campaign level n. */
export function colorsForLevel(n: number): number[] {
  const out: number[] = [];
  for (let c = 0; c < NORMAL_COLORS; c++) if (COLOR_UNLOCK[c] <= n) out.push(c);
  return out;
}

export const MYSTERY_COLORS = { base: '#8d96a3', light: '#b9c1cc', dark: '#5d6570' };

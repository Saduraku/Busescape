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
];

export const MYSTERY_COLORS = { base: '#8d96a3', light: '#b9c1cc', dark: '#5d6570' };

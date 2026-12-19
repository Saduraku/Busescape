/**
 * Depot backgrounds. The look changes every 10 campaign levels, cycling through the
 * themes unlocked so far; new themes join the rotation as the campaign goes on.
 */
export type WorldTheme = 'park' | 'autumn' | 'winter' | 'night' | 'seaside' | 'city' | 'blossom';

export interface ThemeUnlock {
  theme: WorldTheme;
  name: string;
  /** First campaign level at which this theme joins the rotation. */
  from: number;
  accent: string;
}

export const THEME_ROTATION: readonly ThemeUnlock[] = [
  { theme: 'park', name: 'Parkside', from: 1, accent: '#57b65a' },
  { theme: 'autumn', name: 'Harvest', from: 11, accent: '#e08a2e' },
  { theme: 'winter', name: 'Frostgate', from: 21, accent: '#8fc6f0' },
  { theme: 'night', name: 'Midnight', from: 31, accent: '#8f7cf0' },
  { theme: 'seaside', name: 'Seaside', from: 101, accent: '#3fb7d6' },
  { theme: 'city', name: 'Downtown', from: 201, accent: '#c4a36a' },
  { theme: 'blossom', name: 'Blossom', from: 301, accent: '#f08cb4' },
];

/** Theme for campaign level n: block of 10 levels -> next theme in the unlocked rotation. */
export function themeForLevel(n: number): ThemeUnlock {
  const block = Math.floor((Math.max(1, n) - 1) / 10);
  const blockStart = block * 10 + 1;
  const pool = THEME_ROTATION.filter((t) => t.from <= blockStart);
  // A theme debuts on its own unlock block, then the rotation continues.
  const debut = THEME_ROTATION.find((t) => t.from === blockStart);
  if (debut) return debut;
  return pool[block % pool.length];
}

/** Endless/daily: any theme, chosen by index. */
/** Endless / Daily background k, drawn only from themes the player has already reached. */
export function themeForProgress(k: number, reached: number): WorldTheme {
  const pool = THEME_ROTATION.filter((t) => t.from <= Math.max(1, reached));
  const i = ((k % pool.length) + pool.length) % pool.length;
  return pool[i].theme;
}

export function themeForIndex(k: number): WorldTheme {
  const i = ((k % THEME_ROTATION.length) + THEME_ROTATION.length) % THEME_ROTATION.length;
  return THEME_ROTATION[i].theme;
}

/** Level-select sections: one per block of 10 levels. */
export function sectionForLevel(n: number): { first: number; last: number; theme: ThemeUnlock } {
  const first = Math.floor((n - 1) / 10) * 10 + 1;
  return { first, last: first + 9, theme: themeForLevel(first) };
}

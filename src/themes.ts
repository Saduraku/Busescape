/** Depot worlds: every 50 campaign levels get their own look. */
export type WorldTheme = 'park' | 'autumn' | 'winter' | 'night';

export interface WorldInfo {
  theme: WorldTheme;
  name: string;
  first: number;
  last: number;
  /** UI tint for the level-select section. */
  accent: string;
}

export const WORLDS: readonly WorldInfo[] = [
  { theme: 'park', name: 'Parkside Depot', first: 1, last: 50, accent: '#57b65a' },
  { theme: 'autumn', name: 'Harvest Depot', first: 51, last: 100, accent: '#e08a2e' },
  { theme: 'winter', name: 'Frostgate Depot', first: 101, last: 150, accent: '#8fc6f0' },
  { theme: 'night', name: 'Midnight Depot', first: 151, last: 200, accent: '#8f7cf0' },
];

export function worldForLevel(n: number): WorldInfo {
  return WORLDS.find((w) => n >= w.first && n <= w.last) ?? WORLDS[WORLDS.length - 1];
}

/** Endless and daily depots rotate through the worlds. */
export function themeForIndex(k: number): WorldTheme {
  return WORLDS[((k % WORLDS.length) + WORLDS.length) % WORLDS.length].theme;
}

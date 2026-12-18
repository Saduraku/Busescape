import type { Action } from './core/model';

export interface Settings {
  sound: boolean;
  haptics: boolean;
  /** Colour-blind glyphs on buses and passengers. */
  symbols: boolean;
  reducedMotion: boolean;
}

export interface InProgress {
  /** Level number (campaign), -1 for endless, -2 for the daily depot. */
  level: number;
  /** Endless: level seed and index. */
  seed?: number;
  k?: number;
  actions: Action[];
  boosters: { undo: number; bay: number; hint: number };
}

export type PlayMode = 'campaign' | 'endless' | 'daily';

export interface SaveData {
  v: 1;
  /** Highest campaign level the player may open (1-based). */
  unlocked: number;
  /** Best stars per level id. */
  stars: Record<string, number>;
  endlessBest: number;
  settings: Settings;
  /** Legacy single slot (migrated into `slots` on load). */
  current: InProgress | null;
  /** One in-progress level per mode, so switching modes never throws progress away. */
  slots: Partial<Record<PlayMode, InProgress>>;
  /** Shown the "full line" tip already. */
  seenLineTip: boolean;
  /** Daily depot results: date key (YYYY-MM-DD) -> stars. */
  daily: Record<string, number>;
  /** Fewest moves for each cleared level id. */
  bestMoves: Record<string, number>;
  /** Lifetime totals. */
  stats: LifetimeStats;
}

export interface LifetimeStats {
  dispatched: number;
  boarded: number;
  cleared: number;
  boosters: number;
}

const KEY = 'gridlock-depot.save.v1';

export function defaultSave(): SaveData {
  return {
    v: 1,
    unlocked: 1,
    stars: {},
    endlessBest: 0,
    settings: { sound: true, haptics: true, symbols: false, reducedMotion: false },
    current: null,
    slots: {},
    seenLineTip: false,
    daily: {},
    bestMoves: {},
    stats: { dispatched: 0, boarded: 0, cleared: 0, boosters: 0 },
  };
}

export function loadSave(): SaveData {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultSave();
    const d = JSON.parse(raw) as Partial<SaveData>;
    const def = defaultSave();
    const out = {
      ...def,
      ...d,
      settings: { ...def.settings, ...(d.settings ?? {}) },
      stars: d.stars ?? {},
      daily: d.daily ?? {},
      bestMoves: d.bestMoves ?? {},
      stats: { ...def.stats, ...(d.stats ?? {}) },
      slots: { ...(d.slots ?? {}) },
    } as SaveData;
    if (out.current) {
      const mode: PlayMode = out.current.level > 0 ? 'campaign' : out.current.level === -1 ? 'endless' : 'daily';
      if (!out.slots[mode]) out.slots[mode] = out.current;
      out.current = null;
    }
    return out;
  } catch {
    return defaultSave();
  }
}

export function writeSave(d: SaveData): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    /* storage full or unavailable: progress just isn't persisted */
  }
}

export function clearSave(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

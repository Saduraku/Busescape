import type { Action } from './core/model';

export interface Settings {
  sound: boolean;
  haptics: boolean;
  /** Retired (colour-blind glyphs); always false. */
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
  /** Fingerprint of the level the actions were recorded on (detects changed levels after an update). */
  fp?: number;
  /** Save revision when last touched (to keep only the most recent campaign levels). */
  at?: number;
}

export type PlayMode = 'campaign' | 'endless' | 'daily';

export interface SaveData {
  v: 1;
  /** Monotonic revision: the newer of the web and native copies wins on load. */
  rev: number;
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
  /** Campaign progress per level number (a few most recent), so replaying an old level never clobbers another. */
  campaign: Record<number, InProgress>;
  /** Shown the "full line" tip already. */
  seenLineTip: boolean;
  /** Daily depot results: date key (YYYY-MM-DD) -> stars. */
  daily: Record<string, number>;
  /** Fewest moves for each cleared level id. */
  bestMoves: Record<string, number>;
  /** Failed attempts per level id (losses, and restarts after a move). */
  fails: Record<string, number>;
  /** Levels where the player accepted the one extra bus bay (it stays for later attempts). */
  extraBay: Record<string, boolean>;
  /** Levels beaten with the extra bay (shown with an asterisk). */
  asterisk: Record<string, boolean>;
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
    rev: 0,
    unlocked: 1,
    stars: {},
    endlessBest: 0,
    settings: { sound: true, haptics: true, symbols: false, reducedMotion: false },
    current: null,
    slots: {},
    campaign: {},
    seenLineTip: false,
    daily: {},
    bestMoves: {},
    fails: {},
    extraBay: {},
    asterisk: {},
    stats: { dispatched: 0, boarded: 0, cleared: 0, boosters: 0 },
  };
}

interface NativeStore {
  backup?: (json: string) => void;
  restore?: () => string | null;
}

function native(): NativeStore | undefined {
  return (window as unknown as { GDNative?: NativeStore }).GDNative;
}

function parse(raw: string | null | undefined): Partial<SaveData> | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<SaveData>;
    return d && typeof d === 'object' ? d : null;
  } catch {
    return null;
  }
}

export function loadSave(): SaveData {
  try {
    let web: Partial<SaveData> | null = null;
    try {
      web = parse(localStorage.getItem(KEY));
    } catch {
      web = null;
    }
    let nat: Partial<SaveData> | null = null;
    try {
      nat = parse(native()?.restore?.());
    } catch {
      nat = null;
    }
    // Use whichever copy is newer (the native mirror survives an unflushed WebView).
    const d = web && nat ? ((nat.rev ?? 0) > (web.rev ?? 0) ? nat : web) : web ?? nat;
    if (!d) return defaultSave();
    const def = defaultSave();
    const out = {
      ...def,
      ...d,
      settings: { ...def.settings, ...(d.settings ?? {}) },
      stars: d.stars ?? {},
      daily: d.daily ?? {},
      bestMoves: d.bestMoves ?? {},
      fails: d.fails ?? {},
      extraBay: d.extraBay ?? {},
      asterisk: d.asterisk ?? {},
      stats: { ...def.stats, ...(d.stats ?? {}) },
      slots: { ...(d.slots ?? {}) },
      campaign: { ...(d.campaign ?? {}) },
    } as SaveData;
    if (out.current) {
      const mode: PlayMode = out.current.level > 0 ? 'campaign' : out.current.level === -1 ? 'endless' : 'daily';
      if (!out.slots[mode]) out.slots[mode] = out.current;
      out.current = null;
    }
    // Campaign progress moved from the single slot to per-level entries.
    const legacy = out.slots.campaign;
    if (legacy && legacy.level > 0) {
      if (!out.campaign[legacy.level]) out.campaign[legacy.level] = legacy;
      delete out.slots.campaign;
    }
    return out;
  } catch {
    return defaultSave();
  }
}

export function writeSave(d: SaveData): void {
  d.rev = (d.rev ?? 0) + 1;
  const json = JSON.stringify(d);
  try {
    localStorage.setItem(KEY, json);
  } catch {
    /* storage full or unavailable: the native mirror may still keep it */
  }
  try {
    native()?.backup?.(json);
  } catch {
    /* no native bridge (browser) */
  }
}

export function clearSave(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

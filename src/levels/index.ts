/**
 * Campaign levels (1..LEVEL_COUNT) and endless-mode generation.
 *
 * Levels 1-5 are the hand-made tutorial (tutorial.ts); 6..600 come from pack.json, which is
 * produced offline by `npm run levels` (scripts/build-levels.ts). Every level (and every
 * endless level) has two variants: the same lot with a different line and colour
 * assignment; levels/play.ts picks one per attempt.
 */
import { unpackLevel } from '../core/codec';
import type { LevelDef, LevelMeta, PackedLevel } from '../core/types';
import { hashSeed } from '../core/rng';
import { estimateLevelDifficulty } from '../gen/difficulty';
import { generateLevel } from '../gen/generator';
import { endlessParams, endlessTarget, paramsForLevel } from '../gen/schedule';
import { CAMPAIGN_LEVELS } from '../unlocks';
import packData from './pack.json';
import { TUTORIAL_LEVELS } from './tutorial';

/**
 * Extra measurements the pack builder records in meta for generated campaign levels.
 * (LevelMeta's own fields: seed, difficulty, solution, tag.)
 */
export interface CampaignMeta extends LevelMeta {
  /**
   * solutionFreedom along the stored solutions (mean over both variants): legal taps
   * (interchangeable twins once) that keep the level winnable, averaged over the steps.
   */
  freedom?: number;
  /** Share of solution steps with exactly one winning tap (mean over both variants). */
  forced?: number;
  /**
   * Boss levels: countSolutions per variant (distinct winning tap sequences, twins
   * collapsed, capped); exact = false when the cap or the search budget was hit.
   */
  solutions?: { count: number; exact: boolean }[];
  /** Layout pattern the generator used. */
  pattern?: string;
  /** Tight / boss levels: the line was re-ordered to keep the bays under pressure. */
  tightened?: boolean;
}

const PACK = packData as unknown as PackedLevel[];
const FIRST_PACKED = TUTORIAL_LEVELS.length + 1;

/** Campaign length (src/unlocks.ts). */
export const LEVEL_COUNT = CAMPAIGN_LEVELS;

const cache = new Map<number, LevelDef>();

/** The builder's measurements for a level (empty for tutorials and endless levels). */
export function campaignMeta(level: LevelDef): CampaignMeta {
  return (level.meta ?? {}) as CampaignMeta;
}

/** 1-based level number; out-of-range or non-integer numbers are clamped to 1..LEVEL_COUNT. */
export function getLevel(n: number): LevelDef {
  const k = Math.min(LEVEL_COUNT, Math.max(1, Math.floor(Number.isFinite(n) ? n : 1)));
  const hit = cache.get(k);
  if (hit) return hit;
  let level: LevelDef;
  if (k < FIRST_PACKED) level = TUTORIAL_LEVELS[k - 1];
  else {
    const packed = PACK[k - FIRST_PACKED];
    // A pack that is shorter than the campaign (only while the pack is being rebuilt) falls
    // back to an unfiltered, deterministic generated level so the game never breaks.
    level = packed ? unpackLevel(packed) : fallbackLevel(k);
  }
  cache.set(k, level);
  return level;
}

function fallbackLevel(n: number): LevelDef {
  const id = `L${String(n).padStart(3, '0')}`;
  const { level } = generateLevel(paramsForLevel(n), hashSeed(`gridlock-depot:fallback:${n}`), id);
  return level;
}

/** Candidates tried per endless level (each costs a generation plus a short estimate). */
const ENDLESS_TRIES = 6;

/**
 * Endless mode level k (0-based count of endless levels cleared) from a random seed.
 * Deterministic in (k, seed); always two variants. A few derived seeds are tried and the
 * first whose estimated difficulty (mean over its variants) lands in endlessTarget(k) is
 * used (else the closest), so a run ramps up smoothly instead of swinging between trivial
 * and brutal. Every 5th endless level is tagged 'boss'.
 */
/** `maxLevel`: furthest campaign level reached (gates mechanics; see endlessParams). */
export function makeEndlessLevel(k: number, seed: number, maxLevel?: number): LevelDef {
  const s = seed >>> 0;
  const params = endlessParams(k, maxLevel);
  const [lo, hi] = endlessTarget(k);
  let best: LevelDef | null = null;
  let bestDist = Infinity;
  for (let t = 0; t < ENDLESS_TRIES; t++) {
    const { level } = generateLevel(params, t === 0 ? s : hashSeed(`${s}:${t}`), 'E-' + s);
    const d = estimateLevelDifficulty(level, 12, 1);
    const dist = d < lo ? lo - d : d > hi ? d - hi : 0;
    if (dist < bestDist) {
      best = level;
      bestDist = dist;
      level.meta = { ...level.meta, difficulty: Math.round(d * 1000) / 1000 };
    }
    if (dist === 0) break;
  }
  const level = best!;
  if (Math.floor(k) % 5 === 4) level.meta = { ...level.meta, tag: 'boss' };
  return level;
}

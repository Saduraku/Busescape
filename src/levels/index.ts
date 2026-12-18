/**
 * Campaign levels (1..LEVEL_COUNT) and endless-mode generation.
 *
 * Levels 1-5 are the hand-made tutorial; 6..200 come from pack.json, which is
 * produced offline by `npm run levels` (scripts/build-levels.ts). Every level (and
 * every endless level) has two variants: the same lot with a different line and
 * colour assignment; levels/play.ts picks one per attempt.
 */
import { unpackLevel } from '../core/codec';
import type { LevelDef, PackedLevel } from '../core/types';
import { hashSeed } from '../core/rng';
import { estimateLevelDifficulty } from '../gen/difficulty';
import { generateLevel } from '../gen/generator';
import { endlessParams, endlessTarget } from '../gen/schedule';
import packData from './pack.json';
import { TUTORIAL_LEVELS } from './tutorial';

const PACK = packData as unknown as PackedLevel[];

export const LEVEL_COUNT = TUTORIAL_LEVELS.length + PACK.length;

const cache = new Map<number, LevelDef>();

/** 1-based level number; out-of-range numbers are clamped to 1..LEVEL_COUNT. */
export function getLevel(n: number): LevelDef {
  const k = Math.min(LEVEL_COUNT, Math.max(1, Math.floor(Number.isFinite(n) ? n : 1)));
  const hit = cache.get(k);
  if (hit) return hit;
  const level = k <= TUTORIAL_LEVELS.length ? TUTORIAL_LEVELS[k - 1] : unpackLevel(PACK[k - TUTORIAL_LEVELS.length - 1]);
  cache.set(k, level);
  return level;
}

/** Candidates tried per endless level (each costs a generation plus a short estimate). */
const ENDLESS_TRIES = 6;

/**
 * Endless mode level k (0-based count of endless levels cleared) from a random seed.
 * Deterministic in (k, seed). A few derived seeds are tried and the first whose
 * estimated difficulty (mean over its variants) lands in endlessTarget(k) is used
 * (else the closest), so a run ramps up smoothly instead of swinging between
 * trivial and brutal.
 */
export function makeEndlessLevel(k: number, seed: number): LevelDef {
  const s = seed >>> 0;
  const params = endlessParams(k);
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

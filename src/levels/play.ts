/**
 * Per-attempt presentation of a level: pick one of its alternative line orderings at
 * random, then deal its logical colours onto the palette colours unlocked at that point
 * of the campaign, also at random. Colours are only labels to the rules, so this changes
 * nothing but the look; the variant choice changes which (valid) line you face.
 */
import type { LevelDef } from '../core/types';
import { Rng } from '../core/rng';
import { COLOR_UNLOCK, NORMAL_COLORS, colorsForLevel, isSpecialColor } from '../core/palette';
import { applyVariant } from '../core/validate';

export interface PlaySetup {
  level: LevelDef;
  variant: number;
  /** mapping[logical colour] = palette index. */
  mapping: number[];
}

/** Palette colours for a level, topped up in unlock order if a level needs more. */
function palettePool(campaignLevel: number, need: number): number[] {
  const pool = colorsForLevel(campaignLevel);
  if (pool.length >= need) return pool;
  const rest = Array.from({ length: NORMAL_COLORS }, (_, c) => c)
    .filter((c) => !pool.includes(c))
    .sort((a, b) => COLOR_UNLOCK[a] - COLOR_UNLOCK[b]);
  return pool.concat(rest).slice(0, Math.max(need, pool.length));
}

export function preparePlay(level: LevelDef, campaignLevel: number, seed: number): PlaySetup {
  const rng = new Rng(seed);
  const variant = level.variants?.length ? rng.int(0, level.variants.length - 1) : -1;
  const base = variant >= 0 ? applyVariant(level, variant) : level;

  // Logical ordinary colours in use, in a stable order.
  const used = new Set<number>();
  for (const v of base.vehicles) if (!isSpecialColor(v.color)) used.add(v.color);
  for (const c of base.queue) if (!isSpecialColor(c)) used.add(c);
  const logical = [...used].sort((a, b) => a - b);
  const pool = rng.shuffle(palettePool(campaignLevel, logical.length).slice());
  const mapping: number[] = [];
  logical.forEach((c, i) => (mapping[c] = pool[i]));
  const map = (c: number) => (isSpecialColor(c) ? c : mapping[c] ?? c);

  const out: LevelDef = {
    ...base,
    colors: NORMAL_COLORS,
    vehicles: base.vehicles.map((v) => ({ ...v, color: map(v.color) })),
    queue: base.queue.map(map),
    variants: undefined,
  };
  return { level: out, variant: Math.max(0, variant), mapping };
}

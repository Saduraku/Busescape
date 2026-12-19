/**
 * Per-attempt presentation of a level: pick one of its alternative line orderings at
 * random, then deal its logical colours onto the palette colours unlocked at that point
 * of the campaign, also at random. Colours are only labels to the rules, so this changes
 * nothing but the look; the variant choice changes which (valid) line you face.
 */
import type { LevelDef } from '../core/types';
import { Rng } from '../core/rng';
import { COLOR_UNLOCK, DEALABLE, PALETTE, colorDistance, colorsForLevel, isSpecialColor } from '../core/palette';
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
  const rest = DEALABLE.filter((c) => !pool.includes(c)).sort((a, b) => COLOR_UNLOCK[a] - COLOR_UNLOCK[b]);
  return pool.concat(rest).slice(0, Math.max(need, pool.length));
}

/**
 * Deal `need` colours from the pool at random, keeping the closest shades (orange/copper,
 * green/light green, ...) out of the same level whenever the pool is big enough: the first
 * shuffled colours that are all at least `gap` apart win, relaxing `gap` only as needed.
 */
function dealDistinct(pool: number[], need: number, rng: Rng): number[] {
  const order = rng.shuffle(pool.slice());
  // (CIEDE2000: every pair of panel colours is >= 12.7 apart; prefer much more.)
  for (let gap = 22; gap >= 0; gap -= 2) {
    const out: number[] = [];
    for (const c of order) {
      if (out.length >= need) break;
      if (out.every((o) => colorDistance(c, o) >= gap)) out.push(c);
    }
    if (out.length >= need) return rng.shuffle(out);
  }
  return order.slice(0, need);
}

export function preparePlay(level: LevelDef, campaignLevel: number, seed: number): PlaySetup {
  const rng = new Rng(seed);
  const variant = level.variants?.length ? rng.int(0, level.variants.length - 1) : -1;
  const base = variant >= 0 ? applyVariant(level, variant) : level;

  // Logical ordinary colours in use, in a stable order.
  const used = new Set<number>();
  for (const v of base.vehicles) if (!isSpecialColor(v.color)) used.add(v.color);
  for (const c of base.queue) if (!isSpecialColor(c)) used.add(c);
  for (const q of base.lines?.queues ?? []) for (const c of q) if (!isSpecialColor(c)) used.add(c);
  const logical = [...used].sort((a, b) => a - b);
  const pool = dealDistinct(palettePool(campaignLevel, logical.length), logical.length, rng);
  const mapping: number[] = [];
  logical.forEach((c, i) => (mapping[c] = pool[i]));
  const map = (c: number) => (isSpecialColor(c) ? c : mapping[c] ?? c);

  const out: LevelDef = {
    ...base,
    colors: PALETTE.length,
    vehicles: base.vehicles.map((v) => ({ ...v, color: map(v.color) })),
    queue: base.queue.map(map),
    lines: base.lines ? { ...base.lines, queues: base.lines.queues.map((q) => q.map(map)) } : undefined,
    variants: undefined,
  };
  return { level: out, variant: Math.max(0, variant), mapping };
}

import { describe, expect, it } from 'vitest';
import { preparePlay } from '../src/levels/play';
import { colorsForLevel, MEDIC_COLOR } from '../src/core/palette';
import { checkSolution } from '../src/core/validate';
import type { LevelDef } from '../src/core/types';

const level: LevelDef = {
  id: 'PV',
  lotW: 7,
  lotH: 6,
  bays: 3,
  lockedBays: 1,
  colors: 2,
  vehicles: [
    { id: 0, kind: 'ambulance', color: MEDIC_COLOR, x: 1, y: 4, dir: 0 },
    { id: 1, kind: 'mini', color: 0, x: 3, y: 4, dir: 0 },
    { id: 2, kind: 'mini', color: 1, x: 5, y: 4, dir: 0 },
  ],
  queue: [0, 0, 0, 0, ...Array(6).fill(MEDIC_COLOR), 1, 1, 1, 1],
  specials: { medic: { color: MEDIC_COLOR, moves: 3 } },
  meta: { solution: [1, 0, 2] },
  variants: [
    { colors: [MEDIC_COLOR, 0, 1], queue: [0, 0, 0, 0, ...Array(6).fill(MEDIC_COLOR), 1, 1, 1, 1], solution: [1, 0, 2] },
    { colors: [MEDIC_COLOR, 1, 0], queue: [0, 0, 0, 0, ...Array(6).fill(MEDIC_COLOR), 1, 1, 1, 1], solution: [2, 0, 1] },
  ],
};

describe('preparePlay', () => {
  it('picks both variants across seeds and keeps every deal winnable', () => {
    const seen = new Set<number>();
    for (let seed = 1; seed < 60; seed++) {
      const { level: l, variant, mapping } = preparePlay(level, 1, seed);
      seen.add(variant);
      const pool = colorsForLevel(1);
      // bijection onto the unlocked palette
      const used = mapping.filter((c) => c !== undefined);
      expect(new Set(used).size).toBe(used.length);
      for (const c of used) expect(pool).toContain(c);
      // emergency colours untouched
      expect(l.vehicles[0].color).toBe(MEDIC_COLOR);
      // the variant's solution still wins after the colour deal
      expect(checkSolution(l, l.meta!.solution!).won).toBe(true);
    }
    expect(seen.size).toBe(2);
  });

  it('uses every unlocked colour across many deals', () => {
    const hit = new Set<number>();
    for (let seed = 1; seed < 200; seed++) {
      const { level: l } = preparePlay(level, 1, seed);
      for (const v of l.vehicles) if (v.color !== MEDIC_COLOR) hit.add(v.color);
    }
    expect([...hit].sort()).toEqual(colorsForLevel(1).sort());
  });
});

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

describe('preparePlay: multi-line', () => {
  const ml: LevelDef = {
    id: 'PM',
    lotW: 8,
    lotH: 6,
    bays: 4,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0 },
      { id: 1, kind: 'mini', color: 1, x: 3, y: 4, dir: 0 },
      { id: 2, kind: 'mini', color: 2, x: 5, y: 4, dir: 0 },
    ],
    queue: [],
    lines: { mode: 'free', switchEvery: 10, queues: [[0, 0, 1, 1], [1, 1, 0, 0], [2, 2, 2, 2]] },
    meta: { solution: [0, 1, 2] },
  };

  it('deals the same colour mapping onto every line and the buses', () => {
    for (let seed = 1; seed < 30; seed++) {
      const { level: l, mapping } = preparePlay(ml, 30, seed);
      expect(l.lines!.queues).toEqual(ml.lines!.queues.map((q) => q.map((c) => mapping[c])));
      expect(l.vehicles.map((v) => v.color)).toEqual([0, 1, 2].map((c) => mapping[c]));
      expect(checkSolution(l, [0, 1, 2]).won).toBe(true);
    }
  });
});

describe('colour deal from the gallery palette', () => {
  it('never deals black, deals at most 12, and keeps look-alikes apart when it can', async () => {
    const { BLACK, colorDistance, colorsForLevel: pool, MAX_LEVEL_COLORS } = await import('../src/core/palette');
    const { getLevel } = await import('../src/levels/index');
    expect(pool(600).length).toBeGreaterThan(MAX_LEVEL_COLORS);
    expect(pool(600)).not.toContain(BLACK);
    for (const n of [300, 450, 600]) {
      const lv = getLevel(n);
      expect(lv.colors).toBeLessThanOrEqual(MAX_LEVEL_COLORS);
      let minGap = Infinity;
      for (let seed = 1; seed < 25; seed++) {
        const { level: l } = preparePlay(lv, n, seed);
        const used = [...new Set(l.vehicles.map((v) => v.color).filter((c) => c < 12 || c > 13))];
        expect(used).not.toContain(BLACK);
        expect(used.length).toBeLessThanOrEqual(MAX_LEVEL_COLORS);
        for (const a of used) for (const b of used) if (a < b) minGap = Math.min(minGap, colorDistance(a, b));
      }
      if (n === 600) expect(minGap).toBeGreaterThanOrEqual(12);
    }
  });
});

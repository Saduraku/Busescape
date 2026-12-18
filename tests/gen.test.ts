import { describe, expect, it } from 'vitest';
import { packLevel, unpackLevel } from '../src/core/codec';
import { levelStatic } from '../src/core/model';
import { PALETTE } from '../src/core/palette';
import { checkSolution, validateLevel } from '../src/core/validate';
import type { LevelDef } from '../src/core/types';
import { estimateDifficulty } from '../src/gen/difficulty';
import { blockingDepth, coverage, generateLevel, type GenParams } from '../src/gen/generator';
import { endlessParams, INTRO, levelTag, paramsForLevel, targetDifficulty } from '../src/gen/schedule';
import { TUTORIAL_LEVELS } from '../src/levels/tutorial';

const onGrid = (v: number) => Math.abs(v * 4 - Math.round(v * 4)) < 1e-9;

function checkGenerated(level: LevelDef, solution: number[], p: GenParams): void {
  expect(validateLevel(level), level.id).toEqual([]);
  expect(checkSolution(level, solution).won, level.id).toBe(true);
  expect(level.meta?.solution).toEqual(solution);
  expect(solution.slice().sort((a, b) => a - b)).toEqual(level.vehicles.map((v) => v.id));
  expect(level.lotW).toBe(p.lotW);
  expect(level.lotH).toBe(p.lotH);
  expect(level.bays).toBe(p.bays);
  expect(level.lockedBays).toBe(p.lockedBays);
  // Every colour 0..colors-1 is used and fits the palette.
  expect(new Set(level.vehicles.map((v) => v.color)).size).toBe(level.colors);
  expect(level.colors).toBeLessThanOrEqual(Math.min(p.colors, PALETTE.length));
  const st = levelStatic(level);
  for (const v of level.vehicles) {
    expect(onGrid(v.x) && onGrid(v.y), `${level.id} v${v.id} off grid`).toBe(true);
    if (v.dir === 0 || v.dir === 4) expect(v.x % 1).toBe(0.5);
    if (v.dir === 2 || v.dir === 6) expect(v.y % 1).toBe(0.5);
    if (v.mystery) expect(st.blockers[v.id].length, 'mystery vehicles start blocked').toBeGreaterThan(0);
    if (v.clamp) {
      expect(v.clamp).toBeGreaterThan(0);
      expect(v.clamp).toBeLessThan(level.vehicles.length);
    }
  }
  for (const o of level.obstacles ?? []) {
    expect(onGrid(o.x) && onGrid(o.y) && onGrid(o.w) && onGrid(o.h)).toBe(true);
  }
  // The packed form is lossless.
  expect(unpackLevel(JSON.parse(JSON.stringify(packLevel(level))))).toEqual(level);
}

describe('generateLevel', () => {
  it('is deterministic in (params, seed)', () => {
    for (const n of [8, 47, 133, 200]) {
      const p = paramsForLevel(n);
      const a = generateLevel(p, 4242 + n, 'A');
      const b = generateLevel(p, 4242 + n, 'A');
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      const c = generateLevel(p, 4243 + n, 'A');
      expect(JSON.stringify(c.level)).not.toBe(JSON.stringify(a.level));
    }
  });

  it('produces valid, solvable levels across the whole schedule', () => {
    let count = 0;
    for (let n = 6; n <= 200; n += 3) {
      const p = paramsForLevel(n);
      for (let s = 0; s < 4; s++) {
        const { level, solution } = generateLevel(p, n * 100 + s, 'G' + n);
        checkGenerated(level, solution, p);
        expect(level.meta?.seed).toBe(n * 100 + s);
        count++;
      }
    }
    for (let k = 0; k < 30; k += 2) {
      const p = endlessParams(k);
      const { level, solution } = generateLevel(p, 777 + k, 'E');
      checkGenerated(level, solution, p);
      count++;
    }
    expect(count).toBeGreaterThan(250);
  });

  it('survives awkward parameters', () => {
    const base = paramsForLevel(150);
    const odd: GenParams[] = [
      { ...base, vehicles: 80 },
      { ...base, vehicles: 1, colors: 5 },
      { ...base, colors: 9, concurrency: 9, bays: 3, lockedBays: 0 },
      { ...base, colors: 14 },
      { ...base, diagonal: 1 },
      { ...base, kinds: {} },
      { ...base, kinds: { bendy: 1 }, obstacles: 6 },
      { ...base, clamps: 20, mystery: 40 },
      { ...base, lotW: 5, lotH: 5, vehicles: 12 },
      { ...base, interleave: 1, hold: 1, dig: 1, depth: 1, concurrency: 5 },
      { ...base, interleave: 0, hold: 0, dig: 0, depth: 0, concurrency: 1 },
    ];
    for (const [i, p] of odd.entries()) {
      for (let s = 0; s < 3; s++) {
        const { level, solution } = generateLevel(p, 31 * i + s, 'O' + i);
        expect(validateLevel(level), `case ${i}`).toEqual([]);
        expect(checkSolution(level, solution).won, `case ${i}`).toBe(true);
      }
    }
  });

  it('packs the lot densely with real blocking depth on late levels', () => {
    let cov = 0;
    let depth = 0;
    const N = 20;
    for (let s = 0; s < N; s++) {
      const { level } = generateLevel(paramsForLevel(196), 900 + s, 'D');
      cov += coverage(level);
      depth += blockingDepth(levelStatic(level).blockers);
      expect(level.vehicles.length).toBeGreaterThanOrEqual(26);
    }
    expect(cov / N).toBeGreaterThan(0.52);
    expect(cov / N).toBeLessThan(0.7);
    expect(depth / N).toBeGreaterThan(5);
  });

  it('keeps planters out of every exit path and introduces mechanics on schedule', () => {
    for (let n = 6; n <= 200; n++) {
      const p = paramsForLevel(n);
      if (n < INTRO.bendy) expect(p.kinds.bendy ?? 0).toBe(0);
      if (n < INTRO.diagonal) expect(p.diagonal).toBe(0);
      if (n < INTRO.mystery) expect(p.mystery).toBe(0);
      if (n < INTRO.clamps) expect(p.clamps).toBe(0);
      if (n < INTRO.planters) expect(p.obstacles).toBe(0);
    }
    const p = { ...paramsForLevel(120), obstacles: 3 };
    for (let s = 0; s < 10; s++) {
      const { level } = generateLevel(p, s, 'P');
      const st = levelStatic(level);
      expect(Array.from(st.blockedForever).every((b) => b === 0)).toBe(true);
      expect(level.obstacles?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('is fast enough for runtime endless generation', () => {
    const p = paramsForLevel(200);
    generateLevel(p, 1, 'warm');
    const t0 = performance.now();
    const N = 30;
    for (let s = 0; s < N; s++) generateLevel(p, 5000 + s, 'perf');
    const avg = (performance.now() - t0) / N;
    expect(avg).toBeLessThan(50);
  });
});

describe('schedule', () => {
  it('stays inside phone-friendly limits and ramps up', () => {
    let prevColors = 0;
    for (let n = 1; n <= 200; n++) {
      const p = paramsForLevel(n);
      expect(p.lotW).toBeLessThanOrEqual(9);
      expect(p.lotH).toBeLessThanOrEqual(11);
      expect(p.bays + p.lockedBays).toBeLessThanOrEqual(7);
      expect(p.bays).toBeGreaterThanOrEqual(4);
      expect(p.colors).toBeGreaterThanOrEqual(2);
      expect(p.colors).toBeLessThanOrEqual(7);
      expect(p.concurrency).toBeGreaterThanOrEqual(1);
      expect(p.concurrency).toBeLessThanOrEqual(p.bays);
      const [lo, hi] = targetDifficulty(n);
      expect(lo).toBeGreaterThanOrEqual(0);
      expect(hi).toBeLessThanOrEqual(1);
      expect(lo).toBeLessThan(hi);
      if (!levelTag(n)) {
        expect(p.colors).toBeGreaterThanOrEqual(prevColors);
        prevColors = p.colors;
      }
    }
    expect(paramsForLevel(6).vehicles).toBeLessThan(12);
    expect(paramsForLevel(200).vehicles).toBeGreaterThanOrEqual(30);
    expect(paramsForLevel(200).colors).toBe(7);
    expect(levelTag(30)).toBe('boss');
    expect(levelTag(35)).toBe('breather');
    expect(levelTag(37)).toBeUndefined();
    // Breathers sit below their neighbours, bosses above.
    expect(targetDifficulty(35)[1]).toBeLessThan(targetDifficulty(34)[1]);
    expect(targetDifficulty(40)[0]).toBeGreaterThan(targetDifficulty(39)[0]);
    expect(targetDifficulty(190)[0]).toBeGreaterThan(targetDifficulty(16)[1]);
  });
});

describe('estimateDifficulty', () => {
  it('is deterministic, in [0,1], and zero on the tutorial', () => {
    for (const t of TUTORIAL_LEVELS) expect(estimateDifficulty(t)).toBe(0);
    const { level } = generateLevel(paramsForLevel(160), 3, 'D');
    const a = estimateDifficulty(level, 40, 5);
    expect(a).toBe(estimateDifficulty(level, 40, 5));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(1);
  });

  it('rates tight-bay versions of a level as harder', () => {
    let easier = 0;
    let harder = 0;
    for (let s = 0; s < 12; s++) {
      const { level } = generateLevel(paramsForLevel(110), 600 + s, 'B');
      easier += estimateDifficulty({ ...level, bays: 7, lockedBays: 0 });
      harder += estimateDifficulty({ ...level, bays: 3, lockedBays: 0 });
    }
    expect(harder).toBeGreaterThan(easier);
  });

  it('is fast', () => {
    const { level } = generateLevel(paramsForLevel(200), 8, 'F');
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) estimateDifficulty(level, 40, i);
    expect((performance.now() - t0) / 10).toBeLessThan(60);
  });
});

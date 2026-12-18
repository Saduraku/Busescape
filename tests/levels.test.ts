import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GameModel } from '../src/core/model';
import { checkSolution, validateLevel } from '../src/core/validate';
import { targetDifficulty } from '../src/gen/schedule';
import { getLevel, LEVEL_COUNT, makeEndlessLevel } from '../src/levels/index';
import { TUTORIAL_LEVELS } from '../src/levels/tutorial';

const PACK_PATH = new URL('../src/levels/pack.json', import.meta.url);

describe('level pack', () => {
  it('has 200 levels with sequential ids', () => {
    expect(LEVEL_COUNT).toBe(200);
    for (let n = 1; n <= LEVEL_COUNT; n++) expect(getLevel(n).id).toBe(`L${String(n).padStart(3, '0')}`);
  });

  it('every level validates and its stored solution wins', () => {
    for (let n = 1; n <= LEVEL_COUNT; n++) {
      const level = getLevel(n);
      expect(validateLevel(level), level.id).toEqual([]);
      const sol = level.meta?.solution;
      expect(sol, level.id).toBeDefined();
      expect(checkSolution(level, sol!).won, level.id).toBe(true);
      const m = new GameModel(level, { events: false });
      expect(m.status, level.id).toBe('playing');
      expect(level.lotW).toBeLessThanOrEqual(9);
      expect(level.lotH).toBeLessThanOrEqual(11);
      expect(level.bays + level.lockedBays).toBeLessThanOrEqual(7);
    }
  });

  it('tutorial levels teach one thing each', () => {
    expect(TUTORIAL_LEVELS.length).toBe(5);
    for (let n = 1; n <= 5; n++) {
      const t = getLevel(n).meta?.tutorial;
      expect(t && t.length > 10 && t.length < 120, `L${n}`).toBe(true);
      expect(t!.split(/[.!?](\s|$)/).filter((s) => s && s.trim()).length, `L${n} one sentence`).toBe(1);
    }
    expect(new GameModel(getLevel(2), { events: false }).st.blockers.some((b) => b.length > 0)).toBe(true);
    expect(getLevel(4).vehicles.some((v) => v.mystery)).toBe(true);
    expect(getLevel(4).vehicles.some((v) => v.kind === 'double')).toBe(true);
    expect(getLevel(5).vehicles.some((v) => v.clamp)).toBe(true);
    for (let n = 6; n <= 200; n++) expect(getLevel(n).meta?.tutorial).toBeUndefined();
  });

  it('difficulty rises over the campaign with breathers and bosses', () => {
    const diff = (n: number) => getLevel(n).meta!.difficulty!;
    const mean = (a: number, b: number) => {
      let s = 0;
      for (let n = a; n <= b; n++) s += diff(n);
      return s / (b - a + 1);
    };
    const q = [mean(6, 50), mean(51, 100), mean(101, 150), mean(151, 200)];
    for (let i = 1; i < q.length; i++) expect(q[i]).toBeGreaterThan(q[i - 1]);
    let inBand = 0;
    for (let n = 6; n <= 200; n++) {
      const d = diff(n);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(1);
      const [lo, hi] = targetDifficulty(n);
      if (d >= lo - 1e-9 && d <= hi + 1e-9) inBand++;
      if (n % 10 === 0) expect(getLevel(n).meta?.tag).toBe('boss');
      else if (n % 5 === 0) expect(getLevel(n).meta?.tag).toBe('breather');
      else expect(getLevel(n).meta?.tag).toBeUndefined();
    }
    expect(inBand / 195).toBeGreaterThan(0.9);
    // Vehicles and colours grow too.
    expect(getLevel(199).vehicles.length).toBeGreaterThan(getLevel(11).vehicles.length * 2);
    expect(getLevel(199).colors).toBeGreaterThan(getLevel(11).colors);
  });

  it('clamps and caches getLevel', () => {
    expect(getLevel(0)).toBe(getLevel(1));
    expect(getLevel(-5)).toBe(getLevel(1));
    expect(getLevel(999)).toBe(getLevel(200));
    expect(getLevel(Number.NaN)).toBe(getLevel(1));
    expect(getLevel(57.9)).toBe(getLevel(57));
  });

  it('pack file is compact', () => {
    const size = statSync(PACK_PATH).size;
    expect(size).toBeLessThan(600 * 1024);
    const text = readFileSync(PACK_PATH, 'utf8').trim();
    expect(text.split('\n').length).toBe(1);
    expect(JSON.parse(text).length).toBe(195);
  });
});

describe('endless', () => {
  it('generates valid, deterministic levels from any seed', () => {
    for (let k = 0; k < 40; k += 3) {
      const seed = 1000003 * (k + 1);
      const a = makeEndlessLevel(k, seed);
      expect(a.id).toBe('E-' + (seed >>> 0));
      expect(validateLevel(a)).toEqual([]);
      expect(checkSolution(a, a.meta!.solution!).won).toBe(true);
      expect(JSON.stringify(makeEndlessLevel(k, seed))).toBe(JSON.stringify(a));
    }
    expect(makeEndlessLevel(4, 1).meta?.tag).toBe('boss');
  });

  it('gets bigger as the run goes on', () => {
    expect(makeEndlessLevel(30, 5).vehicles.length).toBeGreaterThan(makeEndlessLevel(0, 5).vehicles.length);
  });
});

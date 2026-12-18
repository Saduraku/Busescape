import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GameModel } from '../src/core/model';
import { colorsForLevel, FIRE_COLOR, MEDIC_COLOR } from '../src/core/palette';
import { ambiguousBlockingPairs, applyVariant, checkSolution, hasAmbiguousBlocking, validateLevel } from '../src/core/validate';
import type { LevelDef } from '../src/core/types';
import { emergencyRunsOk, emergencyUsage, lineDifference, MIN_VARIANT_DIFF } from '../src/gen/generator';
import {
  baysForLevel,
  hasMechanic,
  INTRO,
  levelTag,
  lotSize,
  mechanicIntro,
  MECHANICS,
  targetDifficulty,
} from '../src/gen/schedule';
import { getLevel, LEVEL_COUNT, makeEndlessLevel } from '../src/levels/index';
import { TUTORIAL_LEVELS } from '../src/levels/tutorial';

const PACK_PATH = new URL('../src/levels/pack.json', import.meta.url);
const ALL = (): LevelDef[] => Array.from({ length: LEVEL_COUNT }, (_, k) => getLevel(k + 1));

/** Both variants win with their own solutions, emergency rules included. */
function checkVariants(level: LevelDef): void {
  const vs = level.variants!;
  expect(vs.length, level.id).toBe(2);
  expect(vs[0].colors, level.id).toEqual(level.vehicles.map((v) => v.color));
  expect(vs[0].queue, level.id).toEqual(level.queue);
  expect(vs[0].solution, level.id).toEqual(level.meta!.solution);
  expect(lineDifference(vs[0].queue, vs[1].queue), level.id).toBeGreaterThanOrEqual(MIN_VARIANT_DIFF);
  vs.forEach((va, k) => {
    const lv = applyVariant(level, k);
    expect(checkSolution(lv, va.solution).won, `${level.id} v${k}`).toBe(true);
    const use = emergencyUsage(lv, va.solution);
    if (level.specials?.medic) {
      expect(emergencyRunsOk(va.queue, MEDIC_COLOR), `${level.id} v${k} medic runs`).toBe(true);
      expect(use.medic!, `${level.id} v${k}`).toBeLessThanOrEqual(level.specials.medic.moves);
    }
    if (level.specials?.fire) {
      expect(emergencyRunsOk(va.queue, FIRE_COLOR), `${level.id} v${k} fire runs`).toBe(true);
      expect(use.fire!, `${level.id} v${k}`).toBeLessThanOrEqual(level.specials.fire.moves);
    }
  });
}

describe('level pack', () => {
  it('has 200 levels with sequential ids', () => {
    expect(LEVEL_COUNT).toBe(200);
    for (let n = 1; n <= LEVEL_COUNT; n++) expect(getLevel(n).id).toBe(`L${String(n).padStart(3, '0')}`);
  });

  it('every level validates (both variants) and its stored solutions win', () => {
    for (let n = 1; n <= LEVEL_COUNT; n++) {
      const level = getLevel(n);
      expect(validateLevel(level), level.id).toEqual([]);
      const sol = level.meta?.solution;
      expect(sol, level.id).toBeDefined();
      expect(checkSolution(level, sol!).won, level.id).toBe(true);
      checkVariants(level);
      const m = new GameModel(level, { events: false });
      expect(m.status, level.id).toBe('playing');
      // Square lots that never shrink, 4 bays (+1 to offer) bar the scheduled exceptions.
      expect(level.lotW, level.id).toBe(level.lotH);
      expect(level.lotW, level.id).toBe(lotSize(n));
      expect(level.bays, level.id).toBe(baysForLevel(n));
      expect(level.lockedBays, level.id).toBe(1);
      // Logical colours fit the palette colours unlocked by then.
      expect(level.colors, level.id).toBeLessThanOrEqual(colorsForLevel(n).length);
      for (const v of level.vehicles) {
        expect(v.kind, level.id).not.toBe('bendy');
        if (n < INTRO.double) expect(v.kind, level.id).not.toBe('double');
        if (n < INTRO.ambulance) expect(v.kind, level.id).not.toBe('ambulance');
        if (n < INTRO.fire) expect(v.kind, level.id).not.toBe('fire');
      }
    }
  });

  it('no exit path is a hair-thin call (grazes a bus or only just misses it)', () => {
    for (const level of [...TUTORIAL_LEVELS, ...ALL()]) {
      expect(hasAmbiguousBlocking(level), `${level.id} ${JSON.stringify(ambiguousBlockingPairs(level))}`).toBe(false);
    }
  });

  it('emergency vehicles: ambulances from L40, fire engines from L60, on about a third of levels each', () => {
    const levels = ALL();
    const amb = levels.filter((l) => l.vehicles.some((v) => v.kind === 'ambulance'));
    const fire = levels.filter((l) => l.vehicles.some((v) => v.kind === 'fire'));
    expect(amb.length / (LEVEL_COUNT - INTRO.ambulance + 1)).toBeGreaterThan(0.22);
    expect(amb.length / (LEVEL_COUNT - INTRO.ambulance + 1)).toBeLessThan(0.45);
    expect(fire.length / (LEVEL_COUNT - INTRO.fire + 1)).toBeGreaterThan(0.22);
    expect(fire.length / (LEVEL_COUNT - INTRO.fire + 1)).toBeLessThan(0.45);
    for (const l of amb) {
      const k = l.vehicles.filter((v) => v.kind === 'ambulance').length;
      expect(k).toBeLessThanOrEqual(2);
      expect(l.queue.filter((c) => c === MEDIC_COLOR).length).toBe(6 * k);
      expect([5, 6]).toContain(l.specials!.medic!.moves);
    }
    for (const l of fire) {
      const k = l.vehicles.filter((v) => v.kind === 'fire').length;
      expect(k).toBeLessThanOrEqual(2);
      expect(l.queue.filter((c) => c === FIRE_COLOR).length).toBe(8 * k);
      expect(l.specials!.fire!.seconds).toBe(20);
    }
    expect(amb.some((l) => l.vehicles.filter((v) => v.kind === 'ambulance').length === 2)).toBe(true);
    expect(fire.some((l) => l.vehicles.filter((v) => v.kind === 'fire').length === 2)).toBe(true);
  });

  it('tutorial levels teach one thing each, in one or two short sentences, and have two variants', () => {
    expect(TUTORIAL_LEVELS.length).toBe(5);
    for (let n = 1; n <= 5; n++) {
      const level = getLevel(n);
      const t = level.meta?.tutorial;
      expect(t && t.length > 10 && t.length <= 120, `L${n}`).toBe(true);
      const sentences = t!.split(/[.!?](\s|$)/).filter((s) => s && s.trim());
      expect(sentences.length, `L${n} sentences`).toBeGreaterThanOrEqual(1);
      expect(sentences.length, `L${n} sentences`).toBeLessThanOrEqual(2);
      expect(level.lotW).toBe(6);
      expect(level.lotH).toBe(6);
      expect(level.meta?.difficulty).toBe(0);
    }
    // L1 explains the seat dots, L2 that a blocked bus bumps and backs up.
    expect(getLevel(1).meta!.tutorial).toMatch(/dots on its roof.*seats/i);
    expect(getLevel(2).meta!.tutorial).toMatch(/backs up/i);
    expect(getLevel(2).meta!.tutorial).not.toMatch(/preview|press and hold/i);
    expect(new GameModel(getLevel(2), { events: false }).st.blockers.some((b) => b.length > 0)).toBe(true);
    expect(getLevel(3).bays).toBe(3);
    expect(getLevel(4).vehicles.some((v) => v.mystery)).toBe(true);
    expect(getLevel(5).vehicles.some((v) => v.clamp)).toBe(true);
    for (let n = 6; n <= 200; n++) expect(getLevel(n).meta?.tutorial).toBeUndefined();
  });

  it('difficulty rises over the campaign; tight levels and bosses stand out', () => {
    const diff = (n: number) => getLevel(n).meta!.difficulty!;
    const mean = (a: number, b: number) => {
      let s = 0;
      for (let n = a; n <= b; n++) s += diff(n);
      return s / (b - a + 1);
    };
    const q = [mean(6, 50), mean(51, 100), mean(101, 150), mean(151, 200)];
    for (let i = 1; i < q.length; i++) expect(q[i]).toBeGreaterThan(q[i - 1]);
    let inBand = 0;
    const tagMean = { tight: 0, boss: 0, none: 0 };
    const tagCount = { tight: 0, boss: 0, none: 0 };
    for (let n = 6; n <= 200; n++) {
      const d = diff(n);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(1);
      const [lo, hi] = targetDifficulty(n);
      if (d >= lo - 1e-9 && d <= hi + 1e-9) inBand++;
      const tag = levelTag(n);
      expect(getLevel(n).meta?.tag).toBe(tag);
      if (n % 10 === 0) expect(tag).toBe('boss');
      else if (n % 5 === 0) expect(tag).toBe('tight');
      else expect(tag).toBeUndefined();
      tagMean[tag ?? 'none'] += d;
      tagCount[tag ?? 'none']++;
    }
    expect(inBand / 195).toBeGreaterThan(0.9);
    const avg = (k: keyof typeof tagMean) => tagMean[k] / tagCount[k];
    expect(avg('tight')).toBeGreaterThan(avg('none'));
    expect(avg('boss')).toBeGreaterThan(avg('tight'));
    // Vehicles and colours grow too.
    expect(getLevel(199).vehicles.length).toBeGreaterThan(getLevel(11).vehicles.length * 2);
    expect(getLevel(199).colors).toBeGreaterThan(getLevel(11).colors);
  });

  it('each mechanic tip is shown on the first generated level that contains the mechanic', () => {
    const first = TUTORIAL_LEVELS.length + 1;
    for (const m of MECHANICS) {
      const n = INTRO[m];
      expect(n, m).toBeGreaterThanOrEqual(first);
      expect(mechanicIntro(n), m).toBeDefined();
      expect(hasMechanic(getLevel(n), m), `L${n} should contain ${m}`).toBe(true);
      for (let k = first; k < n; k++) expect(hasMechanic(getLevel(k), m), `L${k} has ${m} before L${n}`).toBe(false);
    }
    // Only the tutorial teaches mystery buses and clamps before their campaign tip...
    const taught = new Set(['mystery', 'clamps']);
    for (const t of TUTORIAL_LEVELS) {
      for (const m of MECHANICS) if (!taught.has(m)) expect(hasMechanic(t, m), `${t.id} has ${m}`).toBe(false);
    }
    expect(TUTORIAL_LEVELS.some((t) => hasMechanic(t, 'mystery'))).toBe(true);
    expect(TUTORIAL_LEVELS.some((t) => hasMechanic(t, 'clamps'))).toBe(true);
    // ...and no other level shows a tip.
    const debuts = new Set(MECHANICS.map((m) => INTRO[m] as number));
    for (let n = 1; n <= LEVEL_COUNT; n++) if (!debuts.has(n)) expect(mechanicIntro(n), `L${n}`).toBeUndefined();
    // Emergency debuts show their own kind only.
    expect(getLevel(INTRO.ambulance).vehicles.some((v) => v.kind === 'fire')).toBe(false);
    expect(getLevel(INTRO.fire).vehicles.some((v) => v.kind === 'ambulance')).toBe(false);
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
  it('generates valid, deterministic levels with two variants from any seed', () => {
    for (let k = 0; k < 40; k += 3) {
      const seed = 1000003 * (k + 1);
      const a = makeEndlessLevel(k, seed);
      expect(a.id).toBe('E-' + (seed >>> 0));
      expect(validateLevel(a)).toEqual([]);
      expect(hasAmbiguousBlocking(a)).toBe(false);
      expect(checkSolution(a, a.meta!.solution!).won).toBe(true);
      expect(a.bays).toBe(4);
      expect(a.lockedBays).toBe(1);
      checkVariants(a);
      expect(JSON.stringify(makeEndlessLevel(k, seed))).toBe(JSON.stringify(a));
    }
    expect(makeEndlessLevel(4, 1).meta?.tag).toBe('boss');
  });

  it('gets bigger as the run goes on', () => {
    expect(makeEndlessLevel(30, 5).vehicles.length).toBeGreaterThan(makeEndlessLevel(0, 5).vehicles.length);
  });
});

import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GameModel, levelLines } from '../src/core/model';
import { colorsForLevel, FIRE_COLOR, isSpecialColor, MEDIC_COLOR } from '../src/core/palette';
import { ambiguousBlockingPairs, applyVariant, checkSolution, EMERGENCY_GAP, hasAmbiguousBlocking, validateLevel } from '../src/core/validate';
import { KIND_SPECS } from '../src/core/vehicles';
import type { LevelDef } from '../src/core/types';
import { MIN_VARIANT_DIFF, variantLineDifference } from '../src/gen/generator';
import { hasMechanic, levelTag, mechanicIntro, MECHANICS, targetDifficulty } from '../src/gen/schedule';
import { campaignMeta, getLevel, LEVEL_COUNT, makeEndlessLevel } from '../src/levels/index';
import { TUTORIAL_LEVELS } from '../src/levels/tutorial';
import { baysFor, CAMPAIGN_LEVELS, lotSizeFor, multiLineFor, UNLOCK } from '../src/unlocks';
import { bandFor, COUNT_FINAL, counts, freedomOf } from '../scripts/build-levels';

const PACK_PATH = new URL('../src/levels/pack.json', import.meta.url);
const FIRST = TUTORIAL_LEVELS.length + 1;
const ALL: LevelDef[] = Array.from({ length: LEVEL_COUNT }, (_, k) => getLevel(k + 1));
const GENERATED = ALL.slice(FIRST - 1);
const num = (l: LevelDef) => Number(l.id.slice(1));
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const variantLines = (l: LevelDef, k: number) => levelLines(applyVariant(l, k));

describe('campaign pack', () => {
  it(`has ${CAMPAIGN_LEVELS} levels with sequential ids`, () => {
    expect(LEVEL_COUNT).toBe(CAMPAIGN_LEVELS);
    expect(CAMPAIGN_LEVELS).toBe(600);
    ALL.forEach((l, k) => expect(l.id).toBe(`L${String(k + 1).padStart(3, '0')}`));
  });

  it('pack file is compact and complete', () => {
    const size = statSync(PACK_PATH).size;
    expect(size).toBeLessThan(4 * 1024 * 1024);
    const text = readFileSync(PACK_PATH, 'utf8').trim();
    expect(text.split('\n').length).toBe(1);
    expect(JSON.parse(text).length).toBe(CAMPAIGN_LEVELS - TUTORIAL_LEVELS.length);
  });

  it('every level validates (both variants replay their solutions to a win)', () => {
    for (const level of ALL) {
      // validateLevel also validates each variant and replays its solution (emergency budgets as moves).
      expect(validateLevel(level), level.id).toEqual([]);
      const vs = level.variants!;
      expect(vs.length, level.id).toBe(2);
      expect(vs[0].colors, level.id).toEqual(level.vehicles.map((v) => v.color));
      expect(levelLines(applyVariant(level, 0)), level.id).toEqual(levelLines(level));
      expect(level.meta?.solution, level.id).toEqual(vs[0].solution);
      expect(checkSolution(level, level.meta!.solution!).won, level.id).toBe(true);
      expect(variantLineDifference(variantLines(level, 0), variantLines(level, 1)), level.id).toBeGreaterThanOrEqual(MIN_VARIANT_DIFF);
      expect(new GameModel(level, { events: false }).status, level.id).toBe('playing');
    }
  });

  it('no exit path is a hair-thin call', () => {
    for (const level of ALL) expect(hasAmbiguousBlocking(level), `${level.id} ${JSON.stringify(ambiguousBlockingPairs(level))}`).toBe(false);
  });

  it('follows the schedule: lot size, bays, colours, multi-line, tags', () => {
    for (const level of ALL) {
      const n = num(level);
      expect(level.lotW, level.id).toBe(lotSizeFor(n));
      expect(level.lotH, level.id).toBe(lotSizeFor(n));
      expect(level.bays, level.id).toBe(baysFor(n));
      expect(level.lockedBays, level.id).toBe(1);
      expect(level.colors, level.id).toBeLessThanOrEqual(colorsForLevel(n).length);
      expect(level.lines?.mode ?? null, level.id).toBe(multiLineFor(n));
      if (level.lines) expect(level.lines.queues.length, level.id).toBe(3);
      expect(level.meta?.tag, level.id).toBe(levelTag(n));
      for (const v of level.vehicles) expect(['bendy'], level.id).not.toContain(v.kind);
      for (const v of level.vehicles) expect(v.clamp ?? 0, level.id).toBe(0);
    }
    // The lot reaches its 15x15 maximum by level 30; boards get busy.
    expect(getLevel(30).lotW).toBe(15);
    expect(mean(GENERATED.filter((l) => num(l) > 300).map((l) => l.vehicles.length))).toBeGreaterThan(50);
    expect(Math.max(...GENERATED.map((l) => l.colors))).toBe(12);
    expect(GENERATED.filter((l) => l.lines).length / GENERATED.length).toBeGreaterThan(0.07);
  });

  it('mechanics debut on their unlock level and never earlier', () => {
    for (const m of MECHANICS) {
      const at = UNLOCK[m];
      expect(at, m).toBeGreaterThanOrEqual(FIRST);
      expect(hasMechanic(getLevel(at), m), `L${at} should contain ${m}`).toBe(true);
      expect(mechanicIntro(at), m).toBeDefined();
      for (let n = 1; n < at; n++) expect(hasMechanic(getLevel(n), m), `L${n} has ${m} before L${at}`).toBe(false);
      // ...and keeps turning up afterwards.
      expect(GENERATED.filter((l) => num(l) > at && hasMechanic(l, m)).length, m).toBeGreaterThan(5);
    }
    const debuts = new Set(MECHANICS.map((m) => UNLOCK[m] as number));
    for (let n = 1; n <= LEVEL_COUNT; n++) if (!debuts.has(n)) expect(mechanicIntro(n), `L${n}`).toBeUndefined();
    // Emergency debuts show their own kind only.
    expect(getLevel(UNLOCK.fire).vehicles.some((v) => v.kind === 'ambulance')).toBe(false);
    expect(getLevel(UNLOCK.ambulance).vehicles.some((v) => v.kind === 'fire')).toBe(false);
  });

  it('emergency groups are whole vehicle-loads, declared, and at least 20 ordinary passengers apart', () => {
    let fire = 0;
    let medic = 0;
    for (const level of ALL) {
      for (let k = 0; k < 2; k++) {
        const lv = applyVariant(level, k);
        for (const line of levelLines(lv)) {
          let lastEnd = -1;
          for (let i = 0; i < line.length; ) {
            if (!isSpecialColor(line[i])) {
              i++;
              continue;
            }
            let j = i;
            while (j + 1 < line.length && line[j + 1] === line[i]) j++;
            const cap = line[i] === FIRE_COLOR ? KIND_SPECS.fire.seats : KIND_SPECS.ambulance.seats;
            expect((j - i + 1) % cap, `${level.id} v${k} group at ${i}`).toBe(0);
            if (lastEnd >= 0) expect(i - lastEnd - 1, `${level.id} v${k} gap before ${i}`).toBeGreaterThanOrEqual(EMERGENCY_GAP);
            lastEnd = j;
            i = j + 1;
          }
        }
      }
      const lines = levelLines(level);
      const hasFire = lines.some((l) => l.includes(FIRE_COLOR));
      const hasMedic = lines.some((l) => l.includes(MEDIC_COLOR));
      expect(hasFire, level.id).toBe(level.vehicles.some((v) => v.kind === 'fire'));
      expect(hasMedic, level.id).toBe(level.vehicles.some((v) => v.kind === 'ambulance'));
      if (hasFire) {
        fire++;
        expect(level.specials?.fire?.seconds, level.id).toBe(20);
      }
      if (hasMedic) {
        medic++;
        expect([5, 6], level.id).toContain(level.specials!.medic!.moves);
      }
    }
    expect(fire).toBeGreaterThan(100);
    expect(medic).toBeGreaterThan(100);
  });

  it('difficulty ramps from easy to fiendish; tight levels and bosses stand out', () => {
    let inBand = 0;
    const byTag: Record<string, number[]> = { tight: [], boss: [], none: [] };
    for (const level of GENERATED) {
      const n = num(level);
      const d = level.meta!.difficulty!;
      expect(d, level.id).toBeGreaterThanOrEqual(0);
      expect(d, level.id).toBeLessThanOrEqual(1);
      // The builder's band: the schedule's targetDifficulty, with extra headroom on top for tagged levels.
      const [lo, hi] = bandFor(n);
      expect(lo, level.id).toBe(targetDifficulty(n)[0]);
      expect(hi, level.id).toBeGreaterThanOrEqual(targetDifficulty(n)[1]);
      expect(hi, level.id).toBeLessThan(1);
      if (d >= lo - 1e-9 && d <= hi + 1e-9) inBand++;
      byTag[levelTag(n) ?? 'none'].push(d);
    }
    expect(inBand / GENERATED.length).toBeGreaterThan(0.95);
    const block = (a: number, b: number) => mean(GENERATED.filter((l) => num(l) >= a && num(l) <= b).map((l) => l.meta!.difficulty!));
    const blocks = [block(6, 100), block(101, 200), block(201, 300), block(301, 400), block(401, 500), block(501, 600)];
    for (let i = 1; i < blocks.length; i++) expect(blocks[i], `block ${i}`).toBeGreaterThan(blocks[i - 1]);
    // Late levels: the heuristic player loses most attempts.
    expect(block(551, 600)).toBeGreaterThan(0.7);
    expect(mean(byTag.tight)).toBeGreaterThan(mean(byTag.none));
    expect(mean(byTag.boss)).toBeGreaterThan(mean(byTag.tight));
    for (const l of TUTORIAL_LEVELS) expect(l.meta?.difficulty).toBe(0);
  });

  it('tight levels and bosses have clearly fewer winning moves per step than their neighbours', () => {
    let tagged = 0;
    let tightened = 0;
    for (const level of GENERATED) {
      const m = campaignMeta(level);
      expect(m.freedom, level.id).toBeGreaterThanOrEqual(1);
      expect(m.forced, level.id).toBeGreaterThanOrEqual(0);
      expect(m.forced, level.id).toBeLessThanOrEqual(1);
      if (levelTag(num(level))) {
        tagged++;
        if (m.tightened) tightened++;
      }
    }
    expect(tagged).toBe(119);
    expect(tightened / tagged).toBeGreaterThan(0.9);
    // Ordinary levels are only ever tightened as a last resort (nothing landed in band).
    expect(GENERATED.filter((l) => !l.meta?.tag && campaignMeta(l).tightened).length).toBeLessThan(15);
    // Freedom grows with the number of vehicles, so compare per vehicle, in blocks of 100.
    for (let a = 1; a <= 600; a += 100) {
      const g = GENERATED.filter((l) => num(l) >= a && num(l) < a + 100);
      const per = (t?: string) => mean(g.filter((l) => l.meta?.tag === t).map((l) => campaignMeta(l).freedom! / l.vehicles.length));
      const raw = (t?: string) => mean(g.filter((l) => l.meta?.tag === t).map((l) => campaignMeta(l).freedom!));
      expect(per('tight'), `tight ${a}+`).toBeLessThan(0.75 * per(undefined));
      expect(per('boss'), `boss ${a}+`).toBeLessThan(0.75 * per(undefined));
      expect(raw('tight'), `tight ${a}+ raw`).toBeLessThan(raw(undefined));
      expect(raw('boss'), `boss ${a}+ raw`).toBeLessThan(raw(undefined));
    }
    // The share of forced steps is far higher on bosses than on ordinary levels.
    const forced = (t?: string) => mean(GENERATED.filter((l) => l.meta?.tag === t).map((l) => campaignMeta(l).forced!));
    expect(forced('boss')).toBeGreaterThan(3 * forced(undefined));
  });

  it('boss solution counts are recorded for both variants (and re-check where exact)', () => {
    const bosses = GENERATED.filter((l) => l.meta?.tag === 'boss');
    expect(bosses.length).toBe(60);
    for (const level of bosses) {
      const sols = campaignMeta(level).solutions;
      expect(sols?.length, level.id).toBe(2);
      for (const s of sols!) {
        expect(s.count, level.id).toBeGreaterThanOrEqual(1);
        expect(s.count, level.id).toBeLessThanOrEqual(COUNT_FINAL.cap);
        // A count at the cap is never exact (it is a lower bound).
        if (s.count === COUNT_FINAL.cap) expect(s.exact, level.id).toBe(false);
      }
    }
    // Exact claims are reproducible (node budgets make the counts deterministic).
    for (const level of bosses.filter((l) => campaignMeta(l).solutions!.some((s) => s.exact)).slice(0, 4)) {
      const again = counts(level, COUNT_FINAL);
      campaignMeta(level).solutions!.forEach((s, k) => {
        if (s.exact) expect(again[k], `${level.id} v${k}`).toEqual(s);
      });
    }
    for (const level of GENERATED.filter((l) => l.meta?.tag !== 'boss')) expect(campaignMeta(level).solutions, level.id).toBeUndefined();
  });

  it('recorded freedom is reproducible', () => {
    for (const n of [15, 20, 25, 33]) {
      const level = getLevel(n);
      const f = freedomOf(level);
      expect(Math.round(f.mean * 100) / 100, level.id).toBe(campaignMeta(level).freedom);
      expect(Math.round(f.forced * 100) / 100, level.id).toBe(campaignMeta(level).forced);
    }
  });

  it('clamps and caches getLevel', () => {
    expect(getLevel(0)).toBe(getLevel(1));
    expect(getLevel(-5)).toBe(getLevel(1));
    expect(getLevel(9999)).toBe(getLevel(600));
    expect(getLevel(Number.NaN)).toBe(getLevel(1));
    expect(getLevel(57.9)).toBe(getLevel(57));
    expect(getLevel(123)).toBe(getLevel(123));
  });
});

describe('tutorial', () => {
  it('five hand-made levels, one idea each in one line, two variants, cars and buses only', () => {
    expect(TUTORIAL_LEVELS.length).toBe(5);
    for (let n = 1; n <= 5; n++) {
      const level = getLevel(n);
      expect(level).toBe(TUTORIAL_LEVELS[n - 1]);
      const t = level.meta?.tutorial;
      expect(t && t.length > 10 && t.length <= 110, `L${n}`).toBe(true);
      expect(t!.includes('\n')).toBe(false);
      for (const v of level.vehicles) {
        expect(['mini', 'midi', 'city'], `L${n}`).toContain(v.kind);
        expect(v.mystery || v.key !== undefined || v.lock !== undefined || v.park !== undefined, `L${n}`).toBeFalsy();
      }
      expect(level.carParks, `L${n}`).toBeUndefined();
      expect(level.lines, `L${n}`).toBeUndefined();
      expect(level.specials, `L${n}`).toBeUndefined();
      expect(level.colors).toBeLessThanOrEqual(colorsForLevel(n).length);
    }
    expect(getLevel(1).meta!.tutorial).toMatch(/tap a bus/i);
    expect(getLevel(2).meta!.tutorial).toMatch(/bumps/i);
    expect(getLevel(3).meta!.tutorial).toMatch(/three bays/i);
    expect(getLevel(4).meta!.tutorial).toMatch(/line/i);
    // L1 has nothing blocked; L2 has a blocked bus; L3 has three bays; L5 is the biggest.
    const blocked = (n: number) => new GameModel(getLevel(n), { events: false }).st.blockers.filter((b) => b.length > 0).length;
    expect(blocked(1)).toBe(0);
    expect(blocked(2)).toBeGreaterThan(0);
    expect(getLevel(3).bays).toBe(3);
    expect(getLevel(5).vehicles.length).toBeGreaterThan(Math.max(...[1, 2, 3, 4].map((n) => getLevel(n).vehicles.length)));
    for (let n = FIRST; n <= LEVEL_COUNT; n++) expect(getLevel(n).meta?.tutorial, `L${n}`).toBeUndefined();
  });
});

describe('endless', () => {
  it('generates valid, deterministic levels with two variants from any seed', () => {
    for (let k = 0; k < 30; k += 4) {
      const seed = 1000003 * (k + 1);
      const a = makeEndlessLevel(k, seed);
      expect(a.id).toBe('E-' + (seed >>> 0));
      expect(validateLevel(a)).toEqual([]);
      expect(hasAmbiguousBlocking(a)).toBe(false);
      expect(a.variants?.length).toBe(2);
      expect(a.bays).toBe(4);
      expect(a.lockedBays).toBe(1);
      expect(JSON.stringify(makeEndlessLevel(k, seed))).toBe(JSON.stringify(a));
    }
    expect(makeEndlessLevel(4, 1).meta?.tag).toBe('boss');
  });

  it('gets bigger as the run goes on', () => {
    expect(makeEndlessLevel(30, 5).vehicles.length).toBeGreaterThan(makeEndlessLevel(0, 5).vehicles.length);
  });
});

describe('endless/daily respect campaign progress', () => {
  it('a player at level 10 meets no later mechanic, vehicle or colour', () => {
    for (const k of [0, 3, 12, 30]) {
      const lv = makeEndlessLevel(k, 11 + k, 10);
      const kinds = new Set(lv.vehicles.map((v) => v.kind));
      expect(kinds.has('fire') || kinds.has('ambulance') || kinds.has('double')).toBe(false);
      expect(lv.vehicles.some((v) => v.mystery || (v.key ?? -1) >= 0 || (v.lock ?? -1) >= 0 || (v.park ?? -1) >= 0)).toBe(false);
      expect(lv.carParks?.length ?? 0).toBe(0);
      expect(lv.lines).toBeUndefined();
      expect(lv.colors).toBeLessThanOrEqual(colorsForLevel(10).length);
    }
  });
});

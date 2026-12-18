import { describe, expect, it } from 'vitest';
import { packLevel, unpackLevel } from '../src/core/codec';
import { levelStatic } from '../src/core/model';
import { colorsForLevel, FIRE_COLOR, MEDIC_COLOR, NORMAL_COLORS } from '../src/core/palette';
import { applyVariant, checkSolution, hasAmbiguousBlocking, satDepth, specialRuns, validateLevel } from '../src/core/validate';
import { makeOBB } from '../src/core/geometry';
import type { LevelDef, VehicleKind } from '../src/core/types';
import { estimateDifficulty, estimateLevelDifficulty, solutionFreedom } from '../src/gen/difficulty';
import {
  blockingDepth,
  canonicalLine,
  coverage,
  emergencyRunsOk,
  emergencyUsage,
  generateLevel,
  lineDifference,
  MIN_VARIANT_DIFF,
  type GenParams,
} from '../src/gen/generator';
import {
  BAY_BLOCK,
  baysForLevel,
  emergencyFor,
  endlessParams,
  FIRE_MOVES,
  FIRE_SECONDS,
  hasMechanic,
  INTRO,
  LAST_LEVEL,
  levelTag,
  lotSize,
  mechanicAt,
  mechanicIntro,
  MECHANICS,
  paramsForLevel,
  targetDifficulty,
} from '../src/gen/schedule';
import { TUTORIAL_LEVELS } from '../src/levels/tutorial';

const onGrid = (v: number) => Math.abs(v * 4 - Math.round(v * 4)) < 1e-9;
const isEmergency = (k: VehicleKind) => k === 'fire' || k === 'ambulance';

/** Everything a generated level promises, for every variant. */
function checkGenerated(level: LevelDef, solution: number[], p: GenParams): void {
  expect(validateLevel(level), level.id).toEqual([]);
  expect(hasAmbiguousBlocking(level), level.id).toBe(false);
  expect(checkSolution(level, solution).won, level.id).toBe(true);
  expect(level.meta?.solution).toEqual(solution);
  expect(solution.slice().sort((a, b) => a - b)).toEqual(level.vehicles.map((v) => v.id));
  expect(level.lotW).toBe(p.lotW);
  expect(level.lotH).toBe(p.lotH);
  expect(level.bays).toBe(p.bays);
  expect(level.lockedBays).toBe(p.lockedBays);
  // Ordinary colours 0..colors-1, all used, within the requested count.
  const ordinary = level.vehicles.filter((v) => !isEmergency(v.kind));
  expect(new Set(ordinary.map((v) => v.color)).size).toBe(level.colors);
  expect(level.colors).toBeLessThanOrEqual(Math.min(p.colors, NORMAL_COLORS));
  // Kinds: ordinary ones only from the requested weights; the emergency fleet exactly as asked.
  for (const v of ordinary) expect((p.kinds[v.kind] ?? 0) > 0 || v.kind === 'mini' || !Object.values(p.kinds).some((w) => w! > 0), v.kind).toBe(true);
  expect(level.vehicles.some((v) => v.kind === 'bendy')).toBe(false);
  expect(level.vehicles.filter((v) => v.kind === 'ambulance').length).toBe(p.ambulances ?? 0);
  expect(level.vehicles.filter((v) => v.kind === 'fire').length).toBe(p.fires ?? 0);
  expect(!!level.specials?.medic).toBe((p.ambulances ?? 0) > 0);
  expect(!!level.specials?.fire).toBe((p.fires ?? 0) > 0);
  if (level.specials?.medic) expect(level.specials.medic).toEqual({ color: MEDIC_COLOR, moves: p.medicMoves ?? 6 });
  if (level.specials?.fire) expect(level.specials.fire).toEqual({ color: FIRE_COLOR, seconds: p.fireSeconds ?? 20, moves: p.fireMoves ?? 7 });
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
    if (isEmergency(v.kind)) {
      expect(v.mystery, 'emergency vehicles are never mystery buses').toBeUndefined();
      expect(v.clamp, 'emergency vehicles are never clamped').toBeUndefined();
    }
  }
  for (const o of level.obstacles ?? []) {
    expect(onGrid(o.x) && onGrid(o.y) && onGrid(o.w) && onGrid(o.h)).toBe(true);
  }
  // Variants: same lot, own colours / line / winning solution, genuinely different lines.
  const nv = Math.max(1, Math.min(3, Math.round(p.variants ?? 2)));
  if (nv > 1) {
    const vs = level.variants!;
    expect(vs.length).toBe(nv);
    expect(vs[0].colors).toEqual(level.vehicles.map((v) => v.color));
    expect(vs[0].queue).toEqual(level.queue);
    expect(vs[0].solution).toEqual(solution);
    for (let i = 0; i < vs.length; i++) {
      for (let j = 0; j < i; j++) expect(lineDifference(vs[i].queue, vs[j].queue)).toBeGreaterThanOrEqual(MIN_VARIANT_DIFF);
    }
  } else expect(level.variants).toBeUndefined();
  const all = nv > 1 ? level.variants!.map((_, k) => applyVariant(level, k)) : [level];
  all.forEach((lv, k) => {
    const sol = lv.meta!.solution!;
    expect(checkSolution(lv, sol).won, `${level.id} variant ${k}`).toBe(true);
    lv.vehicles.forEach((v, i) => {
      if (v.kind === 'ambulance') expect(v.color).toBe(MEDIC_COLOR);
      else if (v.kind === 'fire') expect(v.color).toBe(FIRE_COLOR);
      else expect(v.color).toBeLessThan(level.colors);
      expect(v.x).toBe(level.vehicles[i].x);
    });
    // Emergency passengers: at most 3 runs split by a single ordinary colour, and the
    // stored solution frees them within budget (fire with a move to spare).
    const use = emergencyUsage(lv, sol);
    if (level.specials?.medic) {
      expect(emergencyRunsOk(lv.queue, MEDIC_COLOR), `${level.id} v${k} medic runs`).toBe(true);
      expect(use.medic!).toBeGreaterThanOrEqual(0);
      expect(use.medic!).toBeLessThanOrEqual(level.specials.medic.moves);
    }
    if (level.specials?.fire) {
      expect(emergencyRunsOk(lv.queue, FIRE_COLOR), `${level.id} v${k} fire runs`).toBe(true);
      expect(use.fire!).toBeGreaterThanOrEqual(0);
      expect(use.fire!).toBeLessThanOrEqual(level.specials.fire.moves - 1);
    }
  });
  // The packed form is lossless.
  expect(unpackLevel(JSON.parse(JSON.stringify(packLevel(level))))).toEqual(level);
}

describe('generateLevel', () => {
  it('is deterministic in (params, seed)', () => {
    for (const n of [8, 47, 66, 133, 200]) {
      const p = paramsForLevel(n);
      const a = generateLevel(p, 4242 + n, 'A');
      const b = generateLevel(p, 4242 + n, 'A');
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      const c = generateLevel(p, 4243 + n, 'A');
      expect(JSON.stringify(c.level)).not.toBe(JSON.stringify(a.level));
    }
  });

  it('produces valid, solvable levels with two variants across the whole schedule', () => {
    let count = 0;
    let withEmergency = 0;
    for (let n = 6; n <= 200; n += 3) {
      const p = paramsForLevel(n);
      for (let s = 0; s < 3; s++) {
        const { level, solution } = generateLevel(p, n * 100 + s, 'G' + n);
        checkGenerated(level, solution, p);
        expect(level.meta?.seed).toBe(n * 100 + s);
        expect(level.colors).toBeLessThanOrEqual(colorsForLevel(n).length);
        if (level.specials) withEmergency++;
        count++;
      }
    }
    for (let k = 0; k < 30; k += 2) {
      const p = endlessParams(k);
      const { level, solution } = generateLevel(p, 777 + k, 'E');
      checkGenerated(level, solution, p);
      count++;
    }
    expect(count).toBeGreaterThan(200);
    expect(withEmergency).toBeGreaterThan(40);
  });

  it('builds emergency lines to spec: one or two vehicles per kind, every budget met', () => {
    const runs = new Map<number, number>();
    for (let s = 0; s < 40; s++) {
      const p: GenParams = { ...paramsForLevel(100 + s), ambulances: 1 + (s % 2), fires: 1 + ((s >> 1) % 2), medicMoves: 5 + (s % 2) };
      const { level, solution } = generateLevel(p, 31337 + s, 'S' + s);
      checkGenerated(level, solution, p);
      for (const va of level.variants!) {
        for (const c of [MEDIC_COLOR, FIRE_COLOR]) {
          const r = specialRuns(va.queue, c);
          runs.set(r, (runs.get(r) ?? 0) + 1);
          // 6 paramedics per ambulance, 8 firefighters per engine.
          const per = c === MEDIC_COLOR ? 6 : 8;
          const kind = c === MEDIC_COLOR ? 'ambulance' : 'fire';
          expect(va.queue.filter((x) => x === c).length).toBe(per * level.vehicles.filter((v) => v.kind === kind).length);
        }
      }
    }
    // All of 1, 2 and 3 runs occur.
    for (const r of [1, 2, 3]) expect(runs.get(r) ?? 0, `${r} runs`).toBeGreaterThan(3);
    expect([...runs.keys()].every((r) => r >= 1 && r <= 3)).toBe(true);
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
      { ...base, kinds: { bendy: 1, fire: 3 }, obstacles: 6 },
      { ...base, clamps: 20, mystery: 40 },
      { ...base, lotW: 6, lotH: 6, vehicles: 12 },
      { ...base, interleave: 1, hold: 1, dig: 1, depth: 1, concurrency: 5 },
      { ...base, interleave: 0, hold: 0, dig: 0, depth: 0, concurrency: 1 },
      { ...base, ambulances: 2, fires: 2, medicMoves: 5, fireMoves: 5 },
      { ...base, ambulances: 2, fires: 2, bays: 3, lockedBays: 1, concurrency: 3 },
      { ...base, lotW: 7, lotH: 7, vehicles: 8, ambulances: 1, fires: 1 },
      { ...base, variants: 1 },
      { ...base, variants: 3 },
    ];
    for (const [i, p] of odd.entries()) {
      for (let s = 0; s < 3; s++) {
        const { level, solution } = generateLevel(p, 31 * i + s, 'O' + i);
        expect(validateLevel(level), `case ${i}`).toEqual([]);
        expect(hasAmbiguousBlocking(level), `case ${i}`).toBe(false);
        expect(checkSolution(level, solution).won, `case ${i}`).toBe(true);
        expect(level.vehicles.some((v) => v.kind === 'bendy'), `case ${i}`).toBe(false);
        expect(level.variants?.length ?? 1, `case ${i}`).toBe(Math.max(1, Math.min(3, p.variants ?? 2)));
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
      expect(level.vehicles.length).toBeGreaterThanOrEqual(36);
    }
    expect(cov / N).toBeGreaterThan(0.45);
    expect(cov / N).toBeLessThan(0.7);
    expect(depth / N).toBeGreaterThan(5);
  });

  it('keeps planters out of every exit path and introduces mechanics on schedule', () => {
    for (let n = 6; n <= 200; n++) {
      const p = paramsForLevel(n);
      expect(Object.keys(p.kinds).every((k) => ['mini', 'midi', 'city', 'double'].includes(k))).toBe(true);
      if (n < INTRO.double) expect(p.kinds.double ?? 0).toBe(0);
      if (n < INTRO.diagonal) expect(p.diagonal).toBe(0);
      if (n < INTRO.mystery) expect(p.mystery).toBe(0);
      if (n < INTRO.clamps) expect(p.clamps).toBe(0);
      if (n < INTRO.planters) expect(p.obstacles).toBe(0);
      if (n < INTRO.ambulance) expect(p.ambulances ?? 0).toBe(0);
      if (n < INTRO.fire) expect(p.fires ?? 0).toBe(0);
    }
    expect(paramsForLevel(INTRO.double).kinds.double ?? 0).toBeGreaterThan(0);
    expect(paramsForLevel(INTRO.ambulance).ambulances).toBe(1);
    expect(paramsForLevel(INTRO.ambulance).fires).toBe(0);
    expect(paramsForLevel(INTRO.fire).fires).toBe(1);
    expect(paramsForLevel(INTRO.fire).ambulances).toBe(0);
    const p = { ...paramsForLevel(120), obstacles: 3 };
    for (let s = 0; s < 10; s++) {
      const { level } = generateLevel(p, s, 'P');
      const st = levelStatic(level);
      expect(Array.from(st.blockedForever).every((b) => b === 0)).toBe(true);
      expect(level.obstacles?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('is fast enough for runtime endless generation', () => {
    for (const p of [paramsForLevel(200), { ...paramsForLevel(190), ambulances: 2, fires: 2 }]) {
      generateLevel(p, 1, 'warm');
      const t0 = performance.now();
      const N = 30;
      for (let s = 0; s < N; s++) generateLevel(p, 5000 + s, 'perf');
      const avg = (performance.now() - t0) / N;
      expect(avg).toBeLessThan(60);
    }
  });
});

describe('variants', () => {
  it('canonical lines ignore colour names but not order', () => {
    expect(canonicalLine([3, 3, 1, 1, 3, MEDIC_COLOR, 0])).toEqual([0, 0, 1, 1, 0, MEDIC_COLOR, 2]);
    expect(lineDifference([0, 0, 1, 1], [2, 2, 0, 0])).toBe(0);
    expect(lineDifference([0, 0, 1, 1], [0, 1, 0, 1])).toBe(0.5);
    expect(lineDifference([0, MEDIC_COLOR], [0, 1])).toBe(0.5);
  });

  it('emergencyRunsOk spots extra runs and mixed gaps', () => {
    const M = MEDIC_COLOR;
    expect(emergencyRunsOk([0, M, M, 1, 1, M, 2, M, 0], M)).toBe(true);
    expect(emergencyRunsOk([M, 1, M, 1, M, 1, M], M)).toBe(false); // 4 runs
    expect(emergencyRunsOk([M, 1, 2, M], M)).toBe(false); // two colours between runs
    expect(emergencyRunsOk([M, FIRE_COLOR, M], M)).toBe(false); // the gap must be ordinary
  });
});

describe('hasAmbiguousBlocking', () => {
  // A north-facing minibus in lane x=1.5 (path spans x 1.11..1.89) and an east-facing
  // minibus across its path whose west end sits at `westEnd`.
  const lot = (westEnd: number): LevelDef => ({
    id: 'A',
    lotW: 6,
    lotH: 7,
    bays: 3,
    lockedBays: 0,
    colors: 1,
    vehicles: [
      { id: 0, kind: 'mini', color: 0, x: 1.5, y: 5, dir: 0 },
      { id: 1, kind: 'mini', color: 0, x: westEnd + 0.65, y: 2.5, dir: 2 },
    ],
    queue: [0, 0, 0, 0, 0, 0, 0, 0],
  });

  it('measures SAT penetration depth', () => {
    const a = makeOBB(0, 0, 0, 2, 1);
    expect(satDepth(a, makeOBB(1.4, 0, 0, 2, 1))).toBeCloseTo(-0.4);
    expect(satDepth(a, makeOBB(0.9, 0, 0, 2, 1))).toBeCloseTo(0.1);
    expect(satDepth(a, makeOBB(0, 1, 2, 2, 1))).toBeCloseTo(0.5);
    expect(satDepth(a, makeOBB(0, 1.5, 2, 2, 1))).toBeCloseTo(0); // touching
  });

  it('flags paths that graze a bus or only just miss it', () => {
    expect(hasAmbiguousBlocking(lot(1.88))).toBe(true); // clipped by 0.01: blocked, looks clear
    expect(levelStatic(lot(1.88)).blockers[0]).toEqual([1]);
    expect(hasAmbiguousBlocking(lot(1.92))).toBe(true); // misses by 0.03: free, looks blocked
    expect(levelStatic(lot(1.92)).blockers[0]).toEqual([]);
    expect(hasAmbiguousBlocking(lot(1.5))).toBe(false); // clearly in the way
    expect(hasAmbiguousBlocking(lot(2.0))).toBe(false); // clearly beside it
    expect(hasAmbiguousBlocking(lot(1.88), -0.08, 0.005)).toBe(false);
  });
});

describe('schedule', () => {
  it('uses square lots that grow, and ramps up', () => {
    let prevColors = 0;
    let prevSide = 0;
    for (let n = 1; n <= LAST_LEVEL; n++) {
      const p = paramsForLevel(n);
      expect(p.lotW).toBe(p.lotH);
      expect(p.lotW).toBe(lotSize(n));
      expect(p.lotW).toBeGreaterThanOrEqual(prevSide);
      prevSide = p.lotW;
      expect(p.bays).toBe(baysForLevel(n));
      expect(p.lockedBays).toBe(1);
      expect(p.colors).toBeGreaterThanOrEqual(2);
      expect(p.colors).toBeLessThanOrEqual(colorsForLevel(n).length);
      expect(p.concurrency).toBeGreaterThanOrEqual(1);
      expect(p.concurrency).toBeLessThanOrEqual(p.bays);
      expect(p.variants).toBe(2);
      const [lo, hi] = targetDifficulty(n);
      expect(lo).toBeGreaterThanOrEqual(0);
      expect(hi).toBeLessThanOrEqual(1);
      expect(lo).toBeLessThan(hi);
      if (!levelTag(n)) {
        expect(p.colors).toBeGreaterThanOrEqual(prevColors);
        prevColors = p.colors;
      }
    }
    expect(lotSize(1)).toBe(6);
    expect(lotSize(200)).toBeGreaterThan(lotSize(6));
    expect(paramsForLevel(6).vehicles).toBeLessThan(12);
    expect(paramsForLevel(200).vehicles).toBeGreaterThanOrEqual(40);
    expect(paramsForLevel(200).colors).toBe(7);
    expect(levelTag(30)).toBe('boss');
    expect(levelTag(35)).toBe('tight');
    expect(levelTag(37)).toBeUndefined();
    // Tight levels sit above their neighbours, bosses above those.
    expect(targetDifficulty(35)[0]).toBeGreaterThan(targetDifficulty(34)[0]);
    expect(targetDifficulty(40)[0]).toBeGreaterThan(targetDifficulty(35)[0]);
    expect(targetDifficulty(190)[0]).toBeGreaterThan(targetDifficulty(16)[1]);
  });

  it('bays: 4 almost everywhere, one 5-bay and one 3-bay level per 50, never 3 on a tight / boss / debut level', () => {
    const count = { 3: 0, 4: 0, 5: 0 } as Record<number, number>;
    const N = 600;
    for (let n = 1; n <= N; n++) {
      const b = baysForLevel(n);
      expect([3, 4, 5]).toContain(b);
      count[b]++;
      if (b === 3) {
        expect(n % 5 === 0 && n > 5, `L${n}`).toBe(false);
        if (n > 5) expect(mechanicAt(n)).toBeUndefined();
      }
    }
    expect(count[5]).toBe(N / BAY_BLOCK);
    expect(count[3]).toBe(N / BAY_BLOCK);
    for (let b = 0; b < N / BAY_BLOCK; b++) {
      let five = 0;
      let three = 0;
      for (let n = b * BAY_BLOCK + 1; n <= (b + 1) * BAY_BLOCK; n++) {
        if (baysForLevel(n) === 5) five++;
        if (baysForLevel(n) === 3) three++;
      }
      expect([five, three]).toEqual([1, 1]);
    }
    // The "bays are limited" tutorial is the first 3-bay level; no tutorial has 5.
    expect(TUTORIAL_LEVELS.map((t) => t.bays)).toEqual([1, 2, 3, 4, 5].map(baysForLevel));
    expect(baysForLevel(3)).toBe(3);
  });

  it('emergency vehicles: ambulances from L40 and fire engines from L60, each on about a third of levels', () => {
    let amb = 0;
    let fire = 0;
    let two = 0;
    for (let n = 1; n <= LAST_LEVEL; n++) {
      const e = emergencyFor(n);
      if (n < INTRO.ambulance) expect(e.ambulances).toBe(0);
      if (n < INTRO.fire) expect(e.fires).toBe(0);
      expect(e.ambulances).toBeLessThanOrEqual(2);
      expect(e.fires).toBeLessThanOrEqual(2);
      expect([5, 6]).toContain(e.medicMoves);
      if (e.ambulances && e.fires) expect(n).toBeGreaterThanOrEqual(100);
      if (e.ambulances) amb++;
      if (e.fires) fire++;
      if (e.ambulances === 2 || e.fires === 2) two++;
    }
    const ambShare = amb / (LAST_LEVEL - INTRO.ambulance + 1);
    const fireShare = fire / (LAST_LEVEL - INTRO.fire + 1);
    expect(ambShare).toBeGreaterThan(0.22);
    expect(ambShare).toBeLessThan(0.45);
    expect(fireShare).toBeGreaterThan(0.22);
    expect(fireShare).toBeLessThan(0.45);
    expect(two).toBeGreaterThan(10);
    expect(paramsForLevel(80).fireMoves).toBe(FIRE_MOVES);
    expect(paramsForLevel(80).fireSeconds).toBe(FIRE_SECONDS);
    expect(FIRE_SECONDS).toBe(20);
  });

  it('has one tip per mechanic, on its debut level only', () => {
    for (const m of MECHANICS) {
      expect(mechanicAt(INTRO[m])).toBe(m);
      expect(mechanicIntro(INTRO[m])).toMatch(/\w/);
    }
    let tips = 0;
    for (let n = 1; n <= 200; n++) if (mechanicIntro(n)) tips++;
    expect(tips).toBe(MECHANICS.length);
    expect(mechanicIntro(INTRO.ambulance)).toMatch(/paramedics.*moves/i);
    expect(mechanicIntro(INTRO.fire)).toMatch(/firefighters.*20 seconds/i);
    expect(mechanicIntro(INTRO.double)).toMatch(/double-deckers seat twelve/i);
    expect(INTRO.ambulance).toBe(40);
    expect(INTRO.fire).toBe(60);
    expect(INTRO.double).toBe(120);
    const base: LevelDef = { ...TUTORIAL_LEVELS[0], vehicles: TUTORIAL_LEVELS[0].vehicles.map((v) => ({ ...v })) };
    for (const m of MECHANICS) expect(hasMechanic(base, m), m).toBe(false);
    const v = base.vehicles[0];
    expect(hasMechanic({ ...base, vehicles: [{ ...v, dir: 3 }] }, 'diagonal')).toBe(true);
    expect(hasMechanic({ ...base, vehicles: [{ ...v, mystery: true }] }, 'mystery')).toBe(true);
    expect(hasMechanic({ ...base, vehicles: [{ ...v, clamp: 2 }] }, 'clamps')).toBe(true);
    expect(hasMechanic({ ...base, obstacles: [{ kind: 'planter', x: 1, y: 1, w: 0.75, h: 0.75 }] }, 'planters')).toBe(true);
    expect(hasMechanic({ ...base, vehicles: [{ ...v, kind: 'ambulance', color: MEDIC_COLOR }] }, 'ambulance')).toBe(true);
    expect(hasMechanic({ ...base, vehicles: [{ ...v, kind: 'fire', color: FIRE_COLOR }] }, 'fire')).toBe(true);
    expect(hasMechanic({ ...base, vehicles: [{ ...v, kind: 'double' }] }, 'double')).toBe(true);
  });
});

describe('estimateDifficulty', () => {
  it('is deterministic, in [0,1], and zero on the tutorial', () => {
    for (const t of TUTORIAL_LEVELS) {
      expect(estimateDifficulty(t)).toBe(0);
      expect(estimateLevelDifficulty(t)).toBe(0);
    }
    const { level } = generateLevel(paramsForLevel(160), 3, 'D');
    const a = estimateDifficulty(level, 40, 5);
    expect(a).toBe(estimateDifficulty(level, 40, 5));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(1);
    const b = estimateLevelDifficulty(level, 40, 5);
    expect(b).toBeCloseTo((estimateDifficulty(applyVariant(level, 0), 40, 5) + estimateDifficulty(applyVariant(level, 1), 40, 6)) / 2);
  });

  it('rates tight-bay versions of a level as harder', () => {
    let easier = 0;
    let harder = 0;
    for (let s = 0; s < 12; s++) {
      const { level } = generateLevel(paramsForLevel(110), 600 + s, 'B');
      easier += estimateDifficulty({ ...level, bays: 6, lockedBays: 0 });
      harder += estimateDifficulty({ ...level, bays: 3, lockedBays: 0 });
    }
    expect(harder).toBeGreaterThan(easier);
  });

  it('rates tighter emergency budgets as harder', () => {
    let loose = 0;
    let tight = 0;
    for (let s = 0; s < 12; s++) {
      const { level } = generateLevel({ ...paramsForLevel(110), ambulances: 2, fires: 1 }, 700 + s, 'B');
      const sp = level.specials!;
      loose += estimateDifficulty({ ...level, specials: { medic: { ...sp.medic!, moves: 30 }, fire: { ...sp.fire!, moves: 30 } } });
      tight += estimateDifficulty({ ...level, specials: { medic: { ...sp.medic!, moves: 3 }, fire: { ...sp.fire!, moves: 3 } } });
    }
    expect(tight).toBeGreaterThan(loose);
  });

  it('is fast', () => {
    const { level } = generateLevel(paramsForLevel(200), 8, 'F');
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) estimateDifficulty(level, 40, i);
    expect((performance.now() - t0) / 10).toBeLessThan(80);
  });
});

describe('solutionFreedom', () => {
  it('is 1 on a forced line and higher where moves are interchangeable', () => {
    // L1: three free buses and four bays, nearly any order wins.
    const easy = solutionFreedom(TUTORIAL_LEVELS[0], TUTORIAL_LEVELS[0].meta!.solution!);
    expect(easy.mean).toBeGreaterThan(1);
    // One bay and a line that dictates the order: every step is forced.
    const forcedLevel: LevelDef = {
      id: 'F1',
      lotW: 6,
      lotH: 6,
      bays: 1,
      lockedBays: 1,
      colors: 3,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 0.5, y: 3, dir: 0 },
        { id: 1, kind: 'mini', color: 1, x: 2.5, y: 3, dir: 0 },
        { id: 2, kind: 'mini', color: 2, x: 4.5, y: 3, dir: 0 },
      ],
      queue: [1, 1, 1, 1, 0, 0, 0, 0, 2, 2, 2, 2],
    };
    const f = solutionFreedom(forcedLevel, [1, 0, 2]);
    expect(f.mean).toBe(1);
    expect(f.forced).toBe(1);
  });
});

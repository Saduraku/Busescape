import { describe, expect, it } from 'vitest';
import { packLevel, unpackLevel } from '../src/core/codec';
import { GameModel, levelStatic } from '../src/core/model';
import { colorsForLevel, FIRE_COLOR, MEDIC_COLOR, NORMAL_COLORS } from '../src/core/palette';
import { applyVariant, checkSolution, EMERGENCY_GAP, hasAmbiguousBlocking, validateLevel } from '../src/core/validate';
import { KIND_SPECS } from '../src/core/vehicles';
import type { LevelDef } from '../src/core/types';
import {
  emergencyRunsOk,
  emergencyUsage,
  generateLevel,
  initialMoves,
  MIN_VARIANT_DIFF,
  variantLineDifference,
  type GenParams,
} from '../src/gen/generator';
import { buildPattern, laneSnap, orbitOf, PATTERN_NAMES, patternsForLot, pickPattern } from '../src/gen/patterns';
import {
  emergencyFor,
  endlessParams,
  FIRE_MOVES,
  FIRE_SECONDS,
  hasMechanic,
  LAST_LEVEL,
  levelTag,
  mechanicAt,
  mechanicIntro,
  MECHANICS,
  paramsForLevel,
} from '../src/gen/schedule';
import { Rng } from '../src/core/rng';
import { baysFor, lotSizeFor, multiLineFor, UNLOCK } from '../src/unlocks';

const onGrid = (v: number) => Math.abs(v * 4 - Math.round(v * 4)) < 1e-9;
const isEmergency = (k: string) => k === 'fire' || k === 'ambulance';
const linesOf = (l: LevelDef) => (l.lines ? l.lines.queues : [l.queue]);

/** Emergency groups per line: [start, end, colour]. */
function groups(line: readonly number[]): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < line.length; ) {
    const c = line[i];
    if (c !== FIRE_COLOR && c !== MEDIC_COLOR) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < line.length && line[j + 1] === c) j++;
    out.push([i, j, c]);
    i = j + 1;
  }
  return out;
}

/** Everything a generated level promises, for every variant. */
function checkGenerated(level: LevelDef, solution: number[], p: GenParams): void {
  const id = level.id;
  expect(validateLevel(level), id).toEqual([]);
  expect(hasAmbiguousBlocking(level), id).toBe(false);
  expect(level.meta?.solution, id).toEqual(solution);
  expect(solution.slice().sort((a, b) => a - b), id).toEqual(level.vehicles.map((v) => v.id));
  expect(level.lotW).toBe(Math.round(p.lotW));
  expect(level.lotH).toBe(level.lotW);
  expect(level.bays).toBe(p.bays);
  expect(level.lockedBays).toBe(p.lockedBays);
  expect(level.colors).toBeLessThanOrEqual(Math.min(Math.round(p.colors), NORMAL_COLORS));
  expect(level.vehicles.some((v) => v.kind === 'bendy' || v.clamp)).toBe(false);
  expect(level.vehicles.filter((v) => v.kind === 'fire').length, id).toBe(p.fires ?? 0);
  expect(level.vehicles.filter((v) => v.kind === 'ambulance').length, id).toBe(p.ambulances ?? 0);
  if (level.specials?.medic) expect(level.specials.medic).toEqual({ color: MEDIC_COLOR, moves: p.medicMoves ?? 6 });
  if (level.specials?.fire) expect(level.specials.fire).toEqual({ color: FIRE_COLOR, seconds: p.fireSeconds ?? 20, moves: p.fireMoves ?? 7 });
  for (const v of level.vehicles) {
    expect(onGrid(v.x) && onGrid(v.y), `${id} v${v.id} off grid`).toBe(true);
    if (v.mystery) {
      expect(['mini', 'midi', 'city'], 'mystery buses seat 4, 6 or 8').toContain(v.kind);
      expect(levelStatic(level).blockers[v.id].length, 'mystery buses start blocked').toBeGreaterThan(0);
    }
    if (v.lock !== undefined) expect(['mini', 'midi', 'city']).toContain(v.kind);
    if (isEmergency(v.kind)) expect(v.mystery || v.key !== undefined || v.lock !== undefined || v.park !== undefined).toBeFalsy();
  }
  // Car parks: 1.5-2 units, 2-4 hidden vehicles, nothing else's exit path through the exit spot.
  const st = levelStatic(level);
  for (const cp of level.carParks ?? []) {
    expect(cp.w).toBeGreaterThanOrEqual(1.5);
    expect(cp.w).toBeLessThanOrEqual(2);
    expect(cp.h).toBeGreaterThanOrEqual(1.5);
    expect(cp.h).toBeLessThanOrEqual(2);
    expect(cp.slots.length).toBeGreaterThanOrEqual(2);
    expect(cp.slots.length).toBeLessThanOrEqual(4);
  }
  for (let i = 0; i < st.n; i++) {
    if (st.parkOf[i] >= 0) continue;
    for (const j of st.blockers[i]) expect(st.parkOf[j], `${id}: v${i} drives through a car park exit`).toBe(-1);
  }
  // Variants: same lot, own colours / lines / winning solution, genuinely different lines.
  const vs = level.variants!;
  expect(vs.length).toBe(p.variants ?? 2);
  expect(vs[0].colors).toEqual(level.vehicles.map((v) => v.color));
  expect(vs[0].solution).toEqual(solution);
  for (let i = 1; i < vs.length; i++) {
    const a = vs[0].lines ?? [vs[0].queue];
    const b = vs[i].lines ?? [vs[i].queue];
    expect(variantLineDifference(a, b), id).toBeGreaterThanOrEqual(MIN_VARIANT_DIFF);
  }
  vs.forEach((_, k) => {
    const lv = applyVariant(level, k);
    const sol = lv.meta!.solution!;
    expect(checkSolution(lv, sol).won, `${id} variant ${k}`).toBe(true);
    // Emergency groups: one vehicle-load each, at most 3 per kind, spaced, within budget.
    for (const line of linesOf(lv)) {
      const gs = groups(line);
      gs.forEach(([a, b, c], g) => {
        expect(b - a + 1, `${id} v${k} group size`).toBe(c === FIRE_COLOR ? KIND_SPECS.fire.seats : KIND_SPECS.ambulance.seats);
        if (g > 0) expect(a - gs[g - 1][1] - 1).toBeGreaterThanOrEqual(EMERGENCY_GAP);
      });
    }
    for (const c of [FIRE_COLOR, MEDIC_COLOR]) {
      const all = linesOf(lv).flatMap((l) => groups(l)).filter((g) => g[2] === c);
      expect(all.length).toBeLessThanOrEqual(3);
      for (const line of linesOf(lv)) expect(emergencyRunsOk(line, c)).toBe(true);
    }
    const use = emergencyUsage(lv, sol);
    if (level.specials?.medic) expect(use.medic!, `${id} v${k} medic`).toBeLessThanOrEqual(level.specials.medic.moves);
    if (level.specials?.fire) expect(use.fire!, `${id} v${k} fire`).toBeLessThanOrEqual(level.specials.fire.moves - 1);
    if (level.specials?.medic) expect(use.medic!).toBeGreaterThanOrEqual(0);
    if (level.specials?.fire) expect(use.fire!).toBeGreaterThanOrEqual(0);
    // Keys go before their locks in the intended order.
    for (const v of lv.vehicles) {
      if (v.lock === undefined) continue;
      const key = lv.vehicles.find((u) => u.key === v.lock)!;
      expect(sol.indexOf(key.id)).toBeLessThan(sol.indexOf(v.id));
    }
  });
  expect(unpackLevel(JSON.parse(JSON.stringify(packLevel(level))))).toEqual(level);
}

/** A sample of campaign levels: a stride over 1..600, every debut, and some tight/boss levels. */
const SAMPLE = [...new Set([...Array.from({ length: 27 }, (_, k) => 1 + k * 23), ...MECHANICS.map((m) => UNLOCK[m]), 25, 30, 95, 100, 305, 450, 595, 600])].sort((a, b) => a - b);
const cache = new Map<number, ReturnType<typeof generateLevel>>();
const gen = (n: number) => {
  let r = cache.get(n);
  if (!r) {
    r = generateLevel(paramsForLevel(n), 4000 + n, 'L' + n);
    cache.set(n, r);
  }
  return r;
};

describe('generateLevel', () => {
  it('is deterministic in (params, seed)', () => {
    for (const n of [9, 47, 66, 133, 420]) {
      const p = paramsForLevel(n);
      const a = generateLevel(p, 4242 + n, 'A');
      const b = generateLevel(p, 4242 + n, 'A');
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      const c = generateLevel(p, 4243 + n, 'A');
      expect(JSON.stringify(c.level)).not.toBe(JSON.stringify(a.level));
    }
  });

  it('makes valid levels with two winnable variants across the campaign', () => {
    for (const n of SAMPLE) {
      const p = paramsForLevel(n);
      const { level, solution } = gen(n);
      checkGenerated(level, solution, p);
      expect(level.lotW).toBe(lotSizeFor(n));
      expect(level.bays).toBe(baysFor(n));
      expect(level.colors).toBeLessThanOrEqual(colorsForLevel(n).length);
      expect(level.meta?.seed).toBe(4000 + n);
      expect(!!level.lines).toBe(multiLineFor(n) !== null);
      if (level.lines) {
        expect(level.lines.mode).toBe(multiLineFor(n));
        expect(level.lines.queues.length).toBe(3);
        expect(level.lines.switchEvery).toBe(10);
        expect(level.queue).toEqual([]);
      }
    }
  });

  it('stays valid over many seeds (levels 1..600, three seeds each)', () => {
    let count = 0;
    let withEmergency = 0;
    let multi = 0;
    for (let n = 3; n <= LAST_LEVEL; n += 13) {
      const p = paramsForLevel(n);
      for (let s = 0; s < 3; s++) {
        const { level, solution } = generateLevel(p, n * 101 + s, 'G' + n);
        checkGenerated(level, solution, p);
        if (level.specials) withEmergency++;
        if (level.lines) multi++;
        count++;
      }
    }
    expect(count).toBeGreaterThan(130);
    expect(withEmergency).toBeGreaterThan(30);
    expect(multi).toBeGreaterThan(3);
  });

  it('makes valid endless levels', () => {
    for (let k = 0; k < 60; k += 7) {
      const p = endlessParams(k);
      const { level, solution } = generateLevel(p, 777 + k, 'E');
      checkGenerated(level, solution, p);
      expect(level.bays).toBe(4);
    }
  });

  it('puts every requested feature in: emergencies, car parks, keys, mystery, doubles, both multi-line kinds', () => {
    const base = paramsForLevel(260);
    const cases: Partial<GenParams>[] = [
      { fires: 3, ambulances: 0, medicMoves: 5 },
      { fires: 0, ambulances: 3, medicMoves: 5 },
      { fires: 2, ambulances: 2 },
      { carParks: 2, parkSize: 4 },
      { keys: 3 },
      { mystery: 8, kinds: { mini: 1, midi: 1, city: 1, double: 1 } },
      { multiLine: 'free', fires: 1, ambulances: 1 },
      { multiLine: 'lights', fires: 1, ambulances: 1 },
      { multiLine: 'lights', carParks: 1, keys: 2 },
    ];
    cases.forEach((c, i) => {
      const p: GenParams = { ...base, ...c };
      const { level, solution } = generateLevel(p, 31337 + i, 'F' + i);
      checkGenerated(level, solution, p);
      if (c.carParks) expect(level.carParks?.length).toBe(c.carParks);
      if (c.keys) expect(level.vehicles.filter((v) => v.key !== undefined).length).toBe(c.keys);
      if (c.mystery) expect(level.vehicles.some((v) => v.mystery)).toBe(true);
      if (c.kinds?.double) expect(level.vehicles.some((v) => v.kind === 'double')).toBe(true);
      if (c.multiLine) expect(level.lines?.mode).toBe(c.multiLine);
    });
  });

  it('survives awkward parameters', () => {
    const base = paramsForLevel(150);
    const odd: Partial<GenParams>[] = [
      { vehicles: 90 },
      { vehicles: 1, colors: 5 },
      { colors: 9, concurrency: 9, bays: 3, lockedBays: 0 },
      { colors: 14 },
      { kinds: {} },
      { kinds: { mini: 1 } },
      { kinds: { city: 1 } },
      { lotW: 6, lotH: 6, vehicles: 12 },
      { lotW: 7, lotH: 7, vehicles: 9, ambulances: 1, fires: 1 },
      { interleave: 1, hold: 1, dig: 1, carry: 1, strict: 1, sizeMix: 1, merge: 1 },
      { interleave: 0, hold: 0, dig: 0, carry: 0, strict: 0, sizeMix: 0, merge: 0, concurrency: 1 },
      { variants: 1 },
      { variants: 3 },
      { rareColors: 3, colors: 12 },
    ];
    odd.forEach((o, i) => {
      const p: GenParams = { ...base, ...o };
      const { level } = generateLevel(p, 99 + i, 'O' + i);
      expect(validateLevel(level), JSON.stringify(o)).toEqual([]);
      expect(level.variants?.length ?? 1).toBe(Math.max(1, Math.min(3, Math.round(o.variants ?? 2))));
    });
  });

  it('is fast on a full 15x15 lot', () => {
    const p = paramsForLevel(200);
    expect(p.lotW).toBe(15);
    const t0 = performance.now();
    let veh = 0;
    for (let s = 0; s < 12; s++) veh += generateLevel(p, 500 + s, 'T').level.vehicles.length;
    const avg = (performance.now() - t0) / 12;
    expect(veh / 12).toBeGreaterThan(45);
    expect(avg).toBeLessThan(150);
  });
});

describe('patterns', () => {
  it('has a big library and every pattern builds valid levels on a 15x15 lot', () => {
    expect(PATTERN_NAMES.length).toBeGreaterThanOrEqual(12);
    const p = paramsForLevel(140);
    const signatures = new Set<string>();
    for (const name of PATTERN_NAMES) {
      const r = generateLevel({ ...p, pattern: name, fires: 0, ambulances: 0, carParks: 0, keys: 0 }, 2024, name);
      expect(r.pattern).toBe(name);
      expect(validateLevel(r.level), name).toEqual([]);
      expect(r.level.vehicles.length, name).toBeGreaterThan(25);
      // Heading histogram + rough density: patterns are genuinely different layouts.
      const h = new Array(8).fill(0);
      for (const v of r.level.vehicles) h[v.dir]++;
      signatures.add(h.map((x) => Math.round((x / r.level.vehicles.length) * 10)).join(','));
    }
    expect(signatures.size).toBeGreaterThanOrEqual(12);
  });

  it('keeps structure slots symmetric and on the lot grid', () => {
    for (const name of PATTERN_NAMES) {
      const plan = buildPattern(name, 15, new Rng(7));
      for (const s of plan.slots.slice(0, 12)) {
        for (const o of orbitOf({ ...s, x: Math.round(s.x * 4) / 4, y: Math.round(s.y * 4) / 4 }, plan.sym, 15)) {
          expect(onGrid(o.x) && onGrid(o.y), name).toBe(true);
          expect(o.dir).toBeGreaterThanOrEqual(0);
          expect(o.dir).toBeLessThan(8);
        }
      }
    }
    // Lanes are symmetric under mirrors / quarter turns, for odd and even lots.
    for (const N of [12, 13, 14, 15]) {
      for (const sym of ['mirrorX', 'rot4', 'd4'] as const) {
        const a = laneSnap({ x: 3.3, y: 4.1, dir: 1, size: 'M' }, N);
        for (const o of orbitOf(a, sym, N)) {
          const b = laneSnap(o, N);
          expect(b.x).toBeCloseTo(o.x, 9);
          expect(b.y).toBeCloseTo(o.y, 9);
        }
      }
    }
  });

  it('picks a different pattern on consecutive levels and cycles through the whole library', () => {
    const seen = new Set<string>();
    for (let n = 1; n <= LAST_LEVEL; n++) {
      const a = pickPattern(n);
      if (n > 1) expect(a, `L${n}`).not.toBe(pickPattern(n - 1));
      expect(patternsForLot(lotSizeFor(n))).toContain(a);
      if (n >= 30 && n < 30 + PATTERN_NAMES.length * 2) seen.add(a);
    }
    expect(seen.size).toBe(PATTERN_NAMES.length);
  });
});

describe('schedule', () => {
  it('grows square lots to 15x15 by level 30 and fills them up', () => {
    let prev = 0;
    for (let n = 1; n <= LAST_LEVEL; n++) {
      const p = paramsForLevel(n);
      expect(p.lotW).toBe(p.lotH);
      expect(p.lotW).toBe(lotSizeFor(n));
      expect(p.lotW).toBeGreaterThanOrEqual(prev);
      prev = p.lotW;
      expect(p.lockedBays).toBe(1);
      expect(p.bays).toBe(baysFor(n));
      expect(p.colors).toBeLessThanOrEqual(colorsForLevel(n).length);
      expect(p.colors).toBeGreaterThanOrEqual(2);
      expect(p.variants).toBe(2);
      expect(p.concurrency).toBeLessThanOrEqual(p.bays - 1);
    }
    expect(paramsForLevel(1).lotW).toBe(6);
    expect(paramsForLevel(30).lotW).toBe(15);
    expect(paramsForLevel(150).vehicles).toBeGreaterThanOrEqual(70);
    expect(paramsForLevel(600).colors).toBe(Math.min(12, colorsForLevel(600).length));
  });

  it('unlocks mechanics in order, each debut level containing its mechanic', () => {
    const order = ['fire', 'ambulance', 'mystery', 'carPark', 'keys', 'double'] as const;
    for (let i = 1; i < order.length; i++) expect(UNLOCK[order[i]]).toBeGreaterThan(UNLOCK[order[i - 1]]);
    for (let n = 1; n <= LAST_LEVEL; n++) {
      const p = paramsForLevel(n);
      if (n < UNLOCK.fire) expect(p.fires).toBe(0);
      if (n < UNLOCK.ambulance) expect(p.ambulances).toBe(0);
      if (n < UNLOCK.mystery) expect(p.mystery).toBe(0);
      if (n < UNLOCK.carPark) expect(p.carParks).toBe(0);
      if (n < UNLOCK.keys) expect(p.keys).toBe(0);
      if (n < UNLOCK.double) expect(p.kinds.double ?? 0).toBe(0);
      if (n < UNLOCK.multiFree) expect(p.multiLine ?? null).toBe(null);
      if (n < UNLOCK.multiLights) expect(p.multiLine).not.toBe('lights');
      expect(p.fires ?? 0).toBeLessThanOrEqual(3);
      expect(p.ambulances ?? 0).toBeLessThanOrEqual(3);
      expect(p.keys ?? 0).toBeLessThanOrEqual(3);
      expect(p.carParks ?? 0).toBeLessThanOrEqual(2);
      expect([5, 6]).toContain(p.medicMoves);
      expect(p.fireMoves).toBe(FIRE_MOVES);
      expect(p.fireSeconds).toBe(FIRE_SECONDS);
    }
    for (const m of MECHANICS) {
      const n = UNLOCK[m];
      expect(mechanicAt(n)).toBe(m);
      const tip = mechanicIntro(n)!;
      expect(tip.length).toBeGreaterThan(10);
      expect(tip.length).toBeLessThan(120);
      expect(hasMechanic(gen(n).level, m), `L${n} shows ${m}`).toBe(true);
    }
    expect(mechanicIntro(UNLOCK.fire)).toMatch(/20 seconds/);
    expect(mechanicIntro(7)).toBeUndefined();
    // Nothing shows up before its debut.
    for (const n of SAMPLE) {
      const lv = gen(n).level;
      for (const m of MECHANICS) if (n < UNLOCK[m]) expect(hasMechanic(lv, m), `L${n} has ${m} early`).toBe(false);
    }
  });

  it('tags tight and boss levels', () => {
    expect(levelTag(15)).toBe('tight');
    expect(levelTag(20)).toBe('boss');
    expect(levelTag(21)).toBeUndefined();
    const norm = paramsForLevel(301);
    const boss = paramsForLevel(300);
    expect(boss.carry!).toBeGreaterThan(norm.carry!);
    expect(boss.strict!).toBeGreaterThan(norm.strict!);
    expect(boss.minFree!).toBeLessThan(norm.minFree!);
  });

  it('ramps difficulty knobs towards fiendish', () => {
    const a = paramsForLevel(11);
    const b = paramsForLevel(301);
    const c = paramsForLevel(591);
    for (const k of ['dig', 'carry', 'strict', 'sizeMix', 'interleave'] as const) {
      expect(b[k]!, k).toBeGreaterThan(a[k]!);
      expect(c[k]!, k).toBeGreaterThanOrEqual(b[k]!);
    }
    expect(c.concurrency).toBeGreaterThan(a.concurrency);
    expect(c.rareColors!).toBeGreaterThanOrEqual(1);
  });

  it('has emergencies on about a third of levels, spaced groups, multi-line about one level in ten', () => {
    let fire = 0;
    let amb = 0;
    let multi = 0;
    let five = 0;
    let three = 0;
    const span = LAST_LEVEL - UNLOCK.multiFree + 1;
    for (let n = 1; n <= LAST_LEVEL; n++) {
      const e = emergencyFor(n);
      if (e.fires) fire++;
      if (e.ambulances) amb++;
      if (n >= UNLOCK.multiFree && multiLineFor(n)) multi++;
      if (baysFor(n) === 5) five++;
      if (baysFor(n) === 3) three++;
    }
    expect(fire / LAST_LEVEL).toBeGreaterThan(0.2);
    expect(fire / LAST_LEVEL).toBeLessThan(0.5);
    expect(amb / LAST_LEVEL).toBeGreaterThan(0.2);
    expect(amb / LAST_LEVEL).toBeLessThan(0.5);
    expect(multi / span).toBeGreaterThan(0.07);
    expect(multi / span).toBeLessThan(0.14);
    expect(five).toBeGreaterThanOrEqual(10);
    expect(three).toBeGreaterThanOrEqual(10);
    expect(five + three).toBeLessThan(LAST_LEVEL * 0.06);
  });
});

describe('level shape', () => {
  it('buries the rare colours (1-2 buses each) near the middle', () => {
    let checked = 0;
    for (const n of [212, 333, 371, 452, 488, 523, 577]) {
      const p = { ...paramsForLevel(n), rareColors: 2 };
      const { level } = generateLevel(p, 600 + n, 'R' + n);
      const st = levelStatic(level);
      const c = level.lotW / 2;
      const depth = (i: number) => {
        const seen = new Set<number>();
        const stack = [i];
        while (stack.length) for (const j of st.blockers[stack.pop()!]) if (!seen.has(j)) (seen.add(j), stack.push(j));
        return seen.size;
      };
      const dist = (i: number) => Math.max(Math.abs(level.vehicles[i].x - c), Math.abs(level.vehicles[i].y - c));
      for (const va of level.variants!) {
        const count = new Map<number, number[]>();
        va.colors.forEach((col, i) => {
          if (col < NORMAL_COLORS) count.set(col, [...(count.get(col) ?? []), i]);
        });
        const rare = [...count.entries()].filter(([, ids]) => ids.length <= 2).flatMap(([, ids]) => ids);
        expect(rare.length, `L${n}`).toBeGreaterThanOrEqual(2);
        // (Car park occupants are never rare: they are hidden anyway.)
        const ordinary = va.colors.map((col, i) => (col < NORMAL_COLORS && level.vehicles[i].park === undefined ? i : -1)).filter((i) => i >= 0);
        const mean = (ids: number[], f: (i: number) => number) => ids.reduce((s, i) => s + f(i), 0) / ids.length;
        expect(mean(rare, dist), `L${n} rare buses central`).toBeLessThan(mean(ordinary, dist));
        expect(mean(rare, depth), `L${n} rare buses buried`).toBeGreaterThan(mean(ordinary, depth));
        checked++;
      }
    }
    expect(checked).toBe(14);
  });

  it('opens most levels with plenty of legal first moves', () => {
    let normal = 0;
    let generous = 0;
    for (const n of SAMPLE) {
      if (n < 6 || levelTag(n)) continue;
      const { level } = gen(n);
      const free = initialMoves(level);
      expect(free, `L${n}`).toBeGreaterThanOrEqual(Math.min(paramsForLevel(n).minFree!, Math.floor(level.vehicles.length * 0.6)));
      normal++;
      if (free >= Math.max(6, level.vehicles.length * 0.25)) generous++;
    }
    expect(generous / normal).toBeGreaterThan(0.7);
  });

  it('keeps the colour count within the palette and uses many colours late', () => {
    const late = gen(SAMPLE.find((n) => n >= 500)!).level;
    expect(late.colors).toBeGreaterThanOrEqual(10);
    for (const n of SAMPLE) {
      const lv = gen(n).level;
      expect(lv.colors).toBeLessThanOrEqual(colorsForLevel(n).length);
      // The intended solutions actually play through the real model.
      const m = new GameModel(applyVariant(lv, 1), { events: false, fireByMoves: true });
      for (const id of lv.variants![1].solution) m.tap(id);
      expect(m.status, `L${n}`).toBe('won');
    }
  });
});

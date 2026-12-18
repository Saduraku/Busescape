/**
 * Builds src/levels/pack.json: campaign levels 6..200 (1..5 are the hand-made
 * tutorial in src/levels/tutorial.ts). This is the interim pack; the final
 * hand-patterned levels replace it later.
 *
 * For each level: generate with successive seeds until the heuristic-player fail
 * rate (mean over the level's two variants) lands inside targetDifficulty(n). If a
 * run of seeds all miss on the same side, a difficulty knob (bay pressure / hold /
 * interleave) is nudged. After MAX_TRIES the closest candidate is kept. Every level
 * is checked with validateLevel (which also validates every variant and replays its
 * solution with the emergency budgets) + checkSolution + hasAmbiguousBlocking, and
 * the solver is run on each variant as an extra cross-check.
 *
 * Mechanic debuts (schedule.ts INTRO, whose tip mechanicIntro shows) are made
 * true by construction: on a debut level, candidates without the mechanic are
 * skipped (more seeds are tried), and every level is checked to contain no
 * mechanic whose debut comes later.
 *
 *   npm run levels            (tsx scripts/build-levels.ts)
 *   npm run levels -- --from 50 --to 60 --dry   (inspect a range without writing)
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { packLevel } from '../src/core/codec';
import { GameModel } from '../src/core/model';
import { colorsForLevel } from '../src/core/palette';
import { hashSeed } from '../src/core/rng';
import { applyVariant, checkSolution, hasAmbiguousBlocking, validateLevel } from '../src/core/validate';
import type { LevelDef, PackedLevel } from '../src/core/types';
import { estimateLevelDifficulty, solutionFreedom } from '../src/gen/difficulty';
import { emergencyUsage, generateLevel, lineDifference, type GenParams } from '../src/gen/generator';
import {
  hasMechanic,
  INTRO,
  LAST_LEVEL,
  levelTag,
  mechanicAt,
  MECHANICS,
  paramsForLevel,
  targetDifficulty,
} from '../src/gen/schedule';
import { solve } from '../src/gen/solver';
import { TUTORIAL_LEVELS } from '../src/levels/tutorial';

const MAX_TRIES = 48;
/** Seed budget on a mechanic's debut level, where candidates without it are skipped. */
const MAX_DEBUT_SEEDS = MAX_TRIES * 10;
const IN_BAND_PICKS = 4;
/** In-band candidates compared for solution freedom on tight / boss levels. */
const NARROW_PICKS: Record<string, number> = { tight: 8, boss: 12 };
const BATCH = 8;
/** Heuristic playouts per difficulty estimate and variant (more than the default 40: the pack is built offline). */
const PLAYOUTS = 120;
/** Search budget per probed move in solutionFreedom. */
const FREEDOM_PROBE = { timeMs: 30, maxNodes: 20_000 };

const args = process.argv.slice(2);
const argNum = (name: string, def: number) => {
  const i = args.indexOf(name);
  return i >= 0 ? Number(args[i + 1]) : def;
};
const FIRST = TUTORIAL_LEVELS.length + 1;
const from = Math.max(FIRST, argNum('--from', FIRST));
const to = Math.min(LAST_LEVEL, argNum('--to', LAST_LEVEL));
const dry = args.includes('--dry');

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** knob > 0 = harder. One unit is roughly one notch of bay pressure. */
function applyKnob(p: GenParams, knob: number): GenParams {
  if (knob === 0) return p;
  return {
    ...p,
    concurrency: clamp(p.concurrency + Math.trunc(knob / 2), 1, p.bays),
    hold: clamp((p.hold ?? 0) + 0.15 * knob, 0, 1),
    interleave: clamp(p.interleave + 0.08 * knob, 0, 1),
  };
}

interface Built {
  level: LevelDef;
  difficulty: number;
  tries: number;
  inBand: boolean;
  knob: number;
  solver: string;
  /** solutionFreedom of variant 0's stored solution. */
  freedom: number;
  /** Moves the stored solutions use on each emergency clock (max over variants). */
  medicUse?: number;
  fireUse?: number;
  ms: number;
}

function buildOne(n: number): Built {
  const t0 = performance.now();
  const base = paramsForLevel(n);
  const [lo, hi] = targetDifficulty(n);
  const mid = (lo + hi) / 2;
  const id = `L${String(n).padStart(3, '0')}`;
  const debut = mechanicAt(n);
  let knob = 0;
  let best: { level: LevelDef; d: number; dist: number; knob: number; free?: number } | null = null;
  let below = 0;
  let above = 0;
  let tries = 0;
  let hits = 0;
  let seedNo = 0;
  // Tight and boss levels: among the in-band candidates keep the one with the fewest
  // alternative winning moves along its solution (see solutionFreedom).
  const narrow = !!levelTag(n);
  const picks = narrow ? NARROW_PICKS[levelTag(n)!] : IN_BAND_PICKS;
  const maxTries = narrow ? MAX_TRIES * 2 : MAX_TRIES;
  const freedomOf = (l: LevelDef) => solutionFreedom(l, l.meta!.solution!, FREEDOM_PROBE).mean;
  for (let t = 0; t < maxTries; t++) {
    const params = applyKnob(base, knob);
    // A debut level must show its mechanic: skip seeds whose level does not.
    let level: LevelDef | null = null;
    while (!level && seedNo < (debut ? MAX_DEBUT_SEEDS : maxTries)) {
      const cand = generateLevel(params, hashSeed(`gridlock-depot:L${n}:${seedNo++}`), id).level;
      if (!debut || hasMechanic(cand, debut)) level = cand;
    }
    if (!level) break;
    tries++;
    const d = estimateLevelDifficulty(level, PLAYOUTS, 1);
    const dist = d < lo ? lo - d : d > hi ? d - hi : 0;
    if (narrow && dist === 0) {
      const free = freedomOf(level);
      if (!best || best.dist > 0 || free < best.free!) best = { level, d, dist, knob, free };
    } else if (!best || dist < best.dist || (dist === best.dist && Math.abs(d - mid) < Math.abs(best.d - mid))) {
      best = { level, d, dist, knob };
    }
    // Among a few in-band candidates keep the one nearest the middle of the band
    // (tight / boss: the narrowest one).
    if (dist === 0 && (++hits >= picks || (!narrow && Math.abs(d - mid) < 0.03))) break;
    if (dist === 0) continue;
    if (d < lo) below++;
    else above++;
    if ((t + 1) % BATCH === 0) {
      if (below === BATCH) knob = Math.min(4, knob + 1);
      else if (above === BATCH) knob = Math.max(-4, knob - 1);
      below = 0;
      above = 0;
    }
  }
  if (!best) throw new Error(`L${n}: no candidate in ${seedNo} seeds contains its debut mechanic (${debut})`);
  const level = best.level;
  const errs = validateLevel(level);
  if (errs.length) throw new Error(`L${n}: invalid level: ${errs.join('; ')}`);
  if (hasAmbiguousBlocking(level)) throw new Error(`L${n}: hair-thin blocking between buses`);
  if (debut && !hasMechanic(level, debut)) throw new Error(`L${n}: debut level without ${debut}`);
  for (const m of MECHANICS) {
    if (INTRO[m] > n && hasMechanic(level, m)) throw new Error(`L${n}: has ${m} before its debut on L${INTRO[m]}`);
  }
  const sol = level.meta!.solution!;
  if (!checkSolution(level, sol).won) throw new Error(`L${n}: stored solution does not win`);
  const variants = level.variants ?? [];
  if (variants.length !== 2) throw new Error(`L${n}: expected 2 variants, got ${variants.length}`);
  if (lineDifference(variants[0].queue, variants[1].queue) <= 0) throw new Error(`L${n}: variants share a line`);
  if (level.colors > colorsForLevel(n).length) throw new Error(`L${n}: ${level.colors} colours, only ${colorsForLevel(n).length} unlocked`);
  // The solver must confirm every variant (emergency budgets as moves).
  const statuses: string[] = [];
  let medicUse: number | undefined;
  let fireUse: number | undefined;
  variants.forEach((va, k) => {
    const lv = applyVariant(level, k);
    const sr = solve(new GameModel(lv, { events: false, fireByMoves: true }), { timeMs: 400, maxNodes: 400_000 });
    if (sr.status === 'unsolvable') throw new Error(`L${n} v${k}: solver says unsolvable but a solution exists (solver bug)`);
    if (sr.status === 'solved' && !checkSolution(lv, sr.taps).won) throw new Error(`L${n} v${k}: solver returned a non-winning line`);
    statuses.push(sr.status);
    const use = emergencyUsage(lv, va.solution);
    if (use.medic !== undefined) medicUse = Math.max(medicUse ?? 0, use.medic);
    if (use.fire !== undefined) fireUse = Math.max(fireUse ?? 0, use.fire);
  });
  const tag = levelTag(n);
  level.meta = {
    seed: level.meta!.seed,
    difficulty: Math.round(best.d * 1000) / 1000,
    ...(tag ? { tag } : {}),
    solution: sol,
  };
  return {
    level,
    difficulty: best.d,
    tries,
    inBand: best.dist === 0,
    knob: best.knob,
    solver: statuses.every((x) => x === 'solved') ? 'solved' : statuses.join('/'),
    freedom: best.free ?? freedomOf(level),
    medicUse,
    fireUse,
    ms: performance.now() - t0,
  };
}

const built: Built[] = [];
const t0 = performance.now();
for (let n = from; n <= to; n++) {
  const b = buildOne(n);
  built.push(b);
  if (args.includes('--verbose')) {
    const l = b.level;
    const em = [
      l.specials?.medic ? `amb${l.vehicles.filter((v) => v.kind === 'ambulance').length}:${b.medicUse}/${l.specials.medic.moves}` : '',
      l.specials?.fire ? `fire${l.vehicles.filter((v) => v.kind === 'fire').length}:${b.fireUse}/${l.specials.fire.moves}` : '',
    ].filter((x) => x);
    console.log(
      `${l.id} ${l.lotW}x${l.lotH} v${l.vehicles.length} c${l.colors} b${l.bays}+${l.lockedBays} q${l.queue.length} ${em.join(' ')} d=${b.difficulty.toFixed(2)} ` +
        `band=${targetDifficulty(n).map((x) => x.toFixed(2)).join('-')} free=${b.freedom.toFixed(2)} tries=${b.tries} knob=${b.knob} solver=${b.solver} ${b.ms.toFixed(0)}ms`,
    );
  }
}

// Summary per decade.
const pad = (s: string | number, w: number) => String(s).padStart(w);
console.log(`\nGridlock Depot level pack: levels ${from}..${to} built in ${((performance.now() - t0) / 1000).toFixed(1)} s\n`);
console.log(' levels   | lot | vehicles | colours | bays | queue | amb | fire | difficulty (target) | in band | solver ok');
console.log('----------+-----+----------+---------+------+-------+-----+------+---------------------+---------+----------');
for (let d0 = Math.floor(from / 10) * 10; d0 <= to; d0 += 10) {
  const group = built.filter((b) => {
    const n = Number(b.level.id.slice(1));
    return n >= Math.max(d0, from) && n < d0 + 10 && n <= to;
  });
  if (!group.length) continue;
  const ns = group.map((b) => Number(b.level.id.slice(1)));
  const avg = (f: (b: Built) => number) => group.reduce((a, b) => a + f(b), 0) / group.length;
  const tgt = ns.map((n) => targetDifficulty(n)).reduce((a, [lo, hi]) => a + (lo + hi) / 2, 0) / ns.length;
  const lots = [...new Set(group.map((b) => b.level.lotW))].join('/');
  console.log(
    `${pad(Math.min(...ns), 3)}-${pad(Math.max(...ns), 3)}  | ${pad(lots, 3)} | ${pad(avg((b) => b.level.vehicles.length).toFixed(1), 8)} | ` +
      `${pad(avg((b) => b.level.colors).toFixed(1), 7)} | ${pad(avg((b) => b.level.bays).toFixed(1), 4)} | ` +
      `${pad(avg((b) => b.level.queue.length).toFixed(0), 5)} | ${pad(group.filter((b) => b.level.specials?.medic).length, 3)} | ` +
      `${pad(group.filter((b) => b.level.specials?.fire).length, 4)} | ${pad(avg((b) => b.difficulty).toFixed(2), 5)} (${tgt.toFixed(2)})` +
      `${' '.repeat(6)} | ${pad(`${group.filter((b) => b.inBand).length}/${group.length}`, 7)} | ` +
      `${pad(`${group.filter((b) => b.solver === 'solved').length}/${group.length}`, 8)}`,
  );
}
const inBand = built.filter((b) => b.inBand).length;
console.log(`\nin band: ${inBand}/${built.length}; solver confirmed: ${built.filter((b) => b.solver === 'solved').length}/${built.length}`);
const meanOf = (g: Built[], f: (b: Built) => number) => (g.length ? g.reduce((a, b) => a + f(b), 0) / g.length : 0);
for (const tag of ['tight', 'boss', undefined]) {
  const g = built.filter((b) => b.level.meta?.tag === tag && Number(b.level.id.slice(1)) > 5);
  if (g.length) {
    console.log(
      `${tag ?? 'other'}: ${g.length} levels, mean difficulty ${meanOf(g, (b) => b.difficulty).toFixed(2)}, ` +
        `mean solution freedom ${meanOf(g, (b) => b.freedom).toFixed(2)} winning moves per step`,
    );
  }
}
const debuts = MECHANICS.map((m) => {
  const b = built.find((x) => x.level.id === `L${String(INTRO[m]).padStart(3, '0')}`);
  return b ? `${m} L${INTRO[m]} d=${b.difficulty.toFixed(2)}` : null;
}).filter((x) => x);
if (debuts.length) console.log(`debuts (each contains its mechanic): ${debuts.join(', ')}`);
const withKind = (k: string) => built.filter((b) => b.level.vehicles.some((v) => v.kind === k));
const amb = withKind('ambulance');
const fire = withKind('fire');
console.log(
  `ambulances: ${amb.length} levels (${amb.filter((b) => b.level.vehicles.filter((v) => v.kind === 'ambulance').length === 2).length} with two); ` +
    `fire engines: ${fire.length} levels (${fire.filter((b) => b.level.vehicles.filter((v) => v.kind === 'fire').length === 2).length} with two); ` +
    `both: ${amb.filter((b) => fire.includes(b)).length}`,
);
const hist = (xs: number[]) => {
  const h = new Map<number, number>();
  for (const x of xs) h.set(x, (h.get(x) ?? 0) + 1);
  return [...h.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(' ');
};
console.log(`paramedic moves used by the stored solutions (worst variant, budget 5-6): ${hist(amb.map((b) => b.medicUse!))}`);
console.log(`firefighter moves used by the stored solutions (worst variant, budget 7): ${hist(fire.map((b) => b.fireUse!))}`);
const bayLevels = (k: number) => built.filter((b) => b.level.bays === k).map((b) => b.level.id);
console.log(`bays: 3 on ${bayLevels(3).length} (${bayLevels(3).join(' ')}), 5 on ${bayLevels(5).length} (${bayLevels(5).join(' ')}), 4 on ${bayLevels(4).length}`);

if (!dry) {
  if (from !== FIRST || to !== LAST_LEVEL) {
    console.log('\n(partial range: pack.json not written; omit --from/--to to write)');
  } else {
    const packed: PackedLevel[] = built.map((b) => packLevel(b.level));
    const json = JSON.stringify(packed);
    const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'levels', 'pack.json');
    writeFileSync(out, json + '\n');
    console.log(`\nwrote ${out} (${(json.length / 1024).toFixed(1)} KB, ${packed.length} levels)`);
  }
}

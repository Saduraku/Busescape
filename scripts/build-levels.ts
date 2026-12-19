/**
 * Builds src/levels/pack.json: campaign levels 6..600 (1..5 are the hand-made tutorial in
 * src/levels/tutorial.ts).
 *
 *   npm run levels                                    build everything (4 worker processes)
 *   npm run levels -- --from 50 --to 60 --dry         inspect a range without writing the pack
 *   npm run levels -- --workers 2 --cache DIR --fresh --verbose
 *
 * Deterministic: every level depends only on its number (seeds are derived from it and
 * every search runs on a node budget, never a clock), so the worker count and the order in
 * which levels finish change nothing. Resumable: each finished level is cached as JSON in
 * the cache directory (default: <os tmp>/gridlock-depot-levels) and reused on the next run
 * (--fresh ignores the cache). The pack is written once all of 6..600 are in the cache.
 *
 * Per level, candidates are generated with successive seeds (generateLevel with
 * paramsForLevel, nudged by a difficulty knob) and kept only if:
 *   - validateLevel passes (it validates both variants and replays their solutions under the
 *     real rules, emergency budgets as moves) and no exit path is a hair-thin call;
 *   - the mechanic debuting on this level is present and nothing debuts early;
 *   - the heuristic player's fail rate (estimateLevelDifficulty, mean over both variants)
 *     lands inside bandFor(n): targetDifficulty(n), which ramps from easy to fiendish, with
 *     extra room on top for tight levels and bosses;
 *   - solve() confirms both variants on its own (node budget).
 * Tight levels (n % 10 == 5) and bosses (n % 10 == 0) also get their lines re-ordered by a
 * hill climb ("tightening") that keeps each variant's stored solution winning while leaving
 * as few spare bays as possible before each of its taps. A spare bay is what lets a player
 * deviate from the solution and recover, so this cuts the number of winning moves per step
 * (solutionFreedom) sharply; it also raises the difficulty, so it stops at the top of the
 * level's band. Among the qualifying candidates the narrowest one wins. Bosses prefer a
 * candidate with at most 3 solutions per variant (countSolutions, exact) if one turns up;
 * otherwise the one with the least freedom, and the (capped) counts are recorded.
 * Re-ordering only swaps ordinary passengers (emergency groups keep their places and
 * spacing) and never lets a fire group use more moves than the generator planned (it keeps
 * one of FIRE_MOVES spare, because the real clock is 20 seconds).
 * Fallbacks for an ordinary level with nothing in band: re-deal the lines of the least-hard
 * lots (too hard) or tighten the hardest too-easy ones (too easy). If still nothing
 * qualifies, the closest solver-confirmed candidate is kept: the build never stalls.
 * Cache entries carry a version per kind of level (ORDINARY_VERSION / TAG_VERSION).
 */
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packLevel } from '../src/core/codec';
import { GameModel, levelLines } from '../src/core/model';
import { colorsForLevel, isSpecialColor } from '../src/core/palette';
import { hashSeed, Rng } from '../src/core/rng';
import { applyVariant, checkSolution, hasAmbiguousBlocking, validateLevel } from '../src/core/validate';
import type { LevelDef, PackedLevel } from '../src/core/types';
import { estimateLevelDifficulty } from '../src/gen/difficulty';
import { emergencyUsage, generateLevel, MIN_VARIANT_DIFF, variantLineDifference, type GenParams } from '../src/gen/generator';
import { FIRE_MOVES, hasMechanic, INTRO, LAST_LEVEL, levelTag, mechanicAt, MECHANICS, paramsForLevel, targetDifficulty } from '../src/gen/schedule';
import { countSolutions, solutionFreedom, solve } from '../src/gen/solver';
import type { CampaignMeta } from '../src/levels/index';
import { TUTORIAL_LEVELS } from '../src/levels/tutorial';

/** Bump when the selection logic changes (invalidates cached levels of that kind). */
const ORDINARY_VERSION = 'v3.7';
const TAG_VERSION = 'v3.7-t';
const versionFor = (n: number) => (levelTag(n) ? TAG_VERSION : ORDINARY_VERSION);
/**
 * Tightened levels may go further above their ordinary neighbours than the schedule's
 * +0.06 (tight) / +0.12 (boss): the heuristic player picks by soft-max, so it overstates how
 * hard an unforgiving line is for someone who plans ahead. Capped below "never wins".
 */
const TAG_HEADROOM: Record<'tight' | 'boss', number> = { tight: 0.14, boss: 0.18 };
const TAG_CEILING: Record<'tight' | 'boss', number> = { tight: 0.985, boss: 0.99 };
/** Tightening continues through this many consecutive stages above the band (estimates are noisy). */
const STAGE_PATIENCE = 2;
/** Fallback re-deals for too-hard ordinary levels: rounds and random swaps per round. */
const WANDER_ROUNDS = 12;
const WANDER_ITERS = 120;
/** Heuristic playouts per variant for every difficulty estimate. */
const PLAYOUTS = 120;
/** Seeds tried on an ordinary level before falling back. */
const MAX_TRIES = 90;
/** Hard cap on seeds per level (a debut level skips seeds whose level lacks its mechanic). */
const MAX_SEEDS = 400;
/** In-band candidates compared on an ordinary level (the one nearest mid-band wins). */
const IN_BAND_PICKS = 3;
/** Knob batches: after this many candidates all on one side of the band, nudge the knob. */
const BATCH = 6;
/** Tight / boss: seeds tried, candidates tightened, qualifying candidates compared. */
const TAG_TRIES = 120;
const TAG_TIGHTENED = 60;
/** Qualifying (in-band once tightened) candidates collected, and how many get solutionFreedom. */
const TAG_POOL = 40;
const TAG_MEASURED = 10;
/** Narrowness is compared only among candidates near the fullest lot seen (no shrunken boards). */
const TAG_MIN_FILL = 0.85;
/** Tight / boss levels start from easier lots: tightening adds the difficulty back. */
const TAG_KNOB = -5;
/** Solver confirmation budget per variant (nodes; deterministic). */
const SOLVE_NODES = 1_500_000;
/** solutionFreedom probe budget per move (nodes). */
const FREEDOM_NODES = 4000;
/** Boss solution counting: a cheap screen per candidate, then the recorded count. */
export const COUNT_SCREEN = { cap: 4, maxNodes: 60_000 };
export const COUNT_FINAL = { cap: 1000, maxNodes: 400_000 };
/** Tightening: geometric slack targets per stage, and the climb budget per stage. */
const STAGE_RATIO = 0.7;
const MAX_STAGES = 14;
const STAGE_ITERS = 2500;
const STAGE_STALL = 700;
const NO_CLOCK = 1e12;

const FIRST = TUTORIAL_LEVELS.length + 1;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACK_PATH = join(ROOT, 'src', 'levels', 'pack.json');

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number | undefined) => clamp(v ?? 0, 0, 1);
const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const levelId = (n: number) => `L${String(n).padStart(3, '0')}`;

// ───────────────────────────── difficulty knob ─────────────────────────────

/** knob > 0 = harder, < 0 = easier (generator bay pressure, digging, carrying, mixing). */
export function applyKnob(p: GenParams, knob: number): GenParams {
  if (knob === 0) return p;
  const k = knob;
  return {
    ...p,
    concurrency: clamp(p.concurrency + (k >= 2 ? 1 : k <= -2 ? -1 : 0), 1, Math.max(1, p.bays - 1)),
    hold: clamp01((p.hold ?? 0.3) + 0.12 * k),
    interleave: clamp01(p.interleave + 0.06 * k),
    dig: clamp01((p.dig ?? 0.4) + 0.08 * k),
    carry: clamp01((p.carry ?? 0.3) + 0.06 * k),
    strict: clamp01((p.strict ?? 0.3) + 0.06 * k),
    sizeMix: clamp01((p.sizeMix ?? 0.5) + 0.05 * k),
    // Last resort for lots that stay too hard (multi-line levels): fewer vehicles.
    vehicles: k <= -6 ? Math.round(p.vehicles * (1 + 0.08 * (k + 5))) : p.vehicles,
  };
}

// ───────────────────────────── tightening ─────────────────────────────

/** Free bays before each tap of `sol` (null if it does not win). */
export function bayProfile(level: LevelDef, sol: readonly number[], fireLimit = Infinity): number[] | null {
  const m = new GameModel(level, { events: false, fireByMoves: true });
  const out: number[] = [];
  // A fire group may use at most fireLimit moves from its clock start to being freed.
  const done = m.runs.map((r) => r.freed);
  for (const id of sol) {
    let free = 0;
    for (let b = 0; b < m.bays.length; b++) if (m.bayOpen[b] && m.bays[b] < 0) free++;
    out.push(free);
    if (!m.tap(id).ok) return null;
    for (let r = 0; r < m.runs.length; r++) {
      const run = m.runs[r];
      if (run.kind !== 'fire' || !run.triggered || done[r]) continue;
      if (m.moves - run.at > fireLimit) return null;
      done[r] = run.freed;
    }
  }
  return m.status === 'won' ? out : null;
}

/** Most moves any fire group takes from its clock start until it is freed, along `sol`. */
function fireUse(level: LevelDef, sol: readonly number[]): number {
  return emergencyUsage(level, sol).fire ?? 0;
}

/** Spare bays (beyond the one the tap needs), squared so big reserves weigh most. */
const slackOf = (p: readonly number[]) => p.reduce((a, f) => a + (f - 1) * (f - 1), 0);

/**
 * Re-orders the ordinary passengers of one variant's line(s) in place (emergency passengers
 * keep their places, so group sizes and spacing are untouched) by a hill climb on slack,
 * accepting only orders under which the stored solution still wins (emergency budgets
 * included). The level object must own its line arrays (applyVariant gives a copy);
 * GameModel copies the lines on construction and levelStatic does not depend on them.
 */
class Tightener {
  readonly lines: number[][];
  private readonly slots: number[][];
  private readonly weights: number[];
  slack: number;

  constructor(
    private readonly level: LevelDef,
    private readonly sol: readonly number[],
    private readonly rng: Rng,
  ) {
    this.lines = levelLines(level);
    this.slots = this.lines.map((q) => q.map((c, i) => (isSpecialColor(c) ? -1 : i)).filter((i) => i >= 0));
    this.weights = this.slots.map((s) => Math.max(0, s.length - 1));
    // Keep the generator's spare fire move (never use more than it planned, at most FIRE_MOVES - 1).
    this.fireLimit = Math.max(FIRE_MOVES - 1, fireUse(level, sol));
    const p = bayProfile(level, sol, this.fireLimit);
    if (!p) throw new Error(`${level.id}: stored solution does not win`);
    this.slack = slackOf(p);
  }

  private readonly fireLimit: number;

  /** One random swap of two ordinary passengers (or none); returns the undo, or null. */
  private trySwap(): { q: number[]; ia: number; ib: number } | null {
    const l = this.rng.weighted(this.weights);
    const q = this.lines[l];
    const sl = this.slots[l];
    if (sl.length < 2) return null;
    const a = this.rng.int(0, sl.length - 2);
    const b = this.rng.chance(0.5) ? a + 1 : this.rng.int(a + 1, Math.min(sl.length - 1, a + 30));
    const ia = sl[a];
    const ib = sl[b];
    if (q[ia] === q[ib]) return null;
    const t = q[ia];
    q[ia] = q[ib];
    q[ib] = t;
    return { q, ia, ib };
  }

  private undo(u: { q: number[]; ia: number; ib: number }): void {
    const t = u.q[u.ia];
    u.q[u.ia] = u.q[u.ib];
    u.q[u.ib] = t;
  }

  /** Random re-ordering that keeps the stored solution winning (slack is ignored). */
  wander(iters: number): void {
    for (let it = 0; it < iters; it++) {
      const u = this.trySwap();
      if (!u) continue;
      const p = bayProfile(this.level, this.sol, this.fireLimit);
      if (p) this.slack = slackOf(p);
      else this.undo(u);
    }
  }

  /** Climb until slack <= target (or the budget / a stall ends it). True if slack fell. */
  climb(target: number, iters: number, stall: number): boolean {
    const start = this.slack;
    let since = 0;
    for (let it = 0; it < iters && this.slack > target && since < stall; it++, since++) {
      const u = this.trySwap();
      if (!u) continue;
      const p = bayProfile(this.level, this.sol, this.fireLimit);
      const s = p ? slackOf(p) : Infinity;
      if (s <= this.slack) {
        if (s < this.slack) since = 0;
        this.slack = s;
      } else this.undo(u);
    }
    return this.slack < start;
  }

  snapshot(): number[][] {
    return this.lines.map((q) => q.slice());
  }
}

/** The level with each variant's lines replaced by snaps[k] (variant 0 also in queue / lines). */
function withLines(level: LevelDef, snaps: readonly (readonly number[])[][]): LevelDef {
  const multi = !!level.lines;
  const variants = level.variants!.map((va, k) =>
    multi ? { ...va, lines: snaps[k].map((q) => q.slice()) } : { ...va, queue: snaps[k][0].slice() },
  );
  return {
    ...level,
    queue: multi ? level.queue.slice() : snaps[0][0].slice(),
    lines: multi ? { ...level.lines!, queues: snaps[0].map((q) => q.slice()) } : undefined,
    variants,
  };
}

const variantLines = (level: LevelDef, k: number): number[][] => levelLines(applyVariant(level, k));

interface Stage {
  level: LevelDef;
  d: number;
  slack: number;
  stage: number;
}

/**
 * Tightens both variants in lock-step through geometric slack targets, measuring the
 * difficulty after each stage; stops past the band's top (or, with `untilLo`, as soon as
 * the band is reached). Stage 0 is the level as generated.
 */
export function tightenStages(level: LevelDef, d0: number, band: [number, number], salt: string, untilLo: boolean): Stage[] {
  const ks = level.variants!.map((_, k) => k);
  const vls = ks.map((k) => applyVariant(level, k));
  const ts = ks.map((k) => new Tightener(vls[k], level.variants![k].solution, new Rng(hashSeed(`${salt}:tighten:${k}`))));
  const s0 = ts.map((t) => t.slack);
  const stages: Stage[] = [{ level, d: d0, slack: s0.reduce((a, b) => a + b, 0), stage: 0 }];
  let over = 0;
  for (let j = 1; j <= MAX_STAGES; j++) {
    let fell = false;
    for (const k of ks) if (ts[k].climb(s0[k] * Math.pow(STAGE_RATIO, j), STAGE_ITERS, STAGE_STALL)) fell = true;
    if (!fell) break;
    const lv = withLines(level, ts.map((t) => t.snapshot()));
    if (ks.length > 1 && variantLineDifference(variantLines(lv, 0), variantLines(lv, 1)) < MIN_VARIANT_DIFF) break;
    const d = estimateLevelDifficulty(lv, PLAYOUTS, 1);
    stages.push({ level: lv, d, slack: ts.reduce((a, t) => a + t.slack, 0), stage: j });
    if (d > band[1]) {
      if (++over >= STAGE_PATIENCE) break;
    } else over = 0;
    if (untilLo && d >= band[0]) break;
  }
  return stages;
}

/**
 * The heuristic's fail rate depends a lot on the exact line, not just on the lot: for an
 * ordinary level whose lots all came out too hard, re-deal the order of the ordinary
 * passengers at random (each variant's stored solution still wins) a few times and stop
 * at the first deal inside the band.
 */
function wanderStages(level: LevelDef, band: [number, number], salt: string): Stage | null {
  const ks = level.variants!.map((_, k) => k);
  const vls = ks.map((k) => applyVariant(level, k));
  const ts = ks.map((k) => new Tightener(vls[k], level.variants![k].solution, new Rng(hashSeed(`${salt}:wander:${k}`))));
  for (let j = 1; j <= WANDER_ROUNDS; j++) {
    for (const t of ts) t.wander(WANDER_ITERS);
    const lv = withLines(level, ts.map((t) => t.snapshot()));
    if (ks.length > 1 && variantLineDifference(variantLines(lv, 0), variantLines(lv, 1)) < MIN_VARIANT_DIFF) continue;
    const d = estimateLevelDifficulty(lv, PLAYOUTS, 1);
    if (d >= band[0] && d <= band[1]) return { level: lv, d, slack: ts.reduce((a, t) => a + t.slack, 0), stage: 0 };
  }
  return null;
}

// ───────────────────────────── per-level build ─────────────────────────────

export interface LevelStats {
  n: number;
  difficulty: number;
  band: [number, number];
  inBand: boolean;
  /** solve() status per variant. */
  solver: string[];
  freedom: number;
  forced: number;
  /** Total slack of the stored solutions (sum over variants) and the tightening stage used. */
  slack: number;
  stage: number;
  tightened: boolean;
  solutions?: { count: number; exact: boolean }[];
  tries: number;
  knob: number;
  medicUse?: number;
  fireUse?: number;
  pattern: string;
  /** How the level was chosen. */
  route: 'band' | 'tag' | 'redeal' | 'tighten' | 'closest';
  ms: number;
}

export interface LevelRecord {
  version: string;
  packed: PackedLevel;
  stats: LevelStats;
}

interface Candidate {
  level: LevelDef;
  d: number;
  knob: number;
  pattern: string;
  stage: number;
  slack: number;
  free?: { mean: number; forced: number };
  /** solve() verdict once checked. */
  solver?: { status: string[]; ok: boolean };
}

/** Difficulty band for level n: targetDifficulty, with extra headroom on top for tight levels and bosses. */
export function bandFor(n: number): [number, number] {
  const [lo, hi] = targetDifficulty(n);
  const tag = levelTag(n);
  if (!tag) return [lo, hi];
  return [lo, r3(Math.min(TAG_CEILING[tag], hi + TAG_HEADROOM[tag]))];
}

function checkRules(level: LevelDef, n: number): string | null {
  const debut = mechanicAt(n);
  if (debut && !hasMechanic(level, debut)) return `debut level without ${debut}`;
  for (const m of MECHANICS) if (INTRO[m] > n && hasMechanic(level, m)) return `has ${m} before L${INTRO[m]}`;
  if (level.colors > colorsForLevel(n).length) return `${level.colors} colours, ${colorsForLevel(n).length} unlocked`;
  if ((level.variants?.length ?? 0) !== 2) return 'needs two variants';
  return null;
}

/** solutionFreedom of both variants along their stored solutions (mean). */
export function freedomOf(level: LevelDef): { mean: number; forced: number } {
  const fs = level.variants!.map((va, k) => solutionFreedom(applyVariant(level, k), va.solution, { timeMs: NO_CLOCK, maxNodes: FREEDOM_NODES }));
  return { mean: fs.reduce((a, f) => a + f.mean, 0) / fs.length, forced: fs.reduce((a, f) => a + f.forced, 0) / fs.length };
}

function solverStatus(level: LevelDef): { status: string[]; ok: boolean } {
  const status = level.variants!.map((_, k) => {
    const lv = applyVariant(level, k);
    const r = solve(new GameModel(lv, { events: false, fireByMoves: true }), { timeMs: NO_CLOCK, maxNodes: SOLVE_NODES });
    // A stored solution wins, so 'unsolvable' (or a losing line) would be a solver bug: flag it, never ship it.
    if (r.status === 'unsolvable') {
      console.error(`WARNING ${level.id} v${k}: solver says unsolvable but the stored solution wins (solver bug)`);
      return 'unsolvable!';
    }
    if (r.status === 'solved' && !checkSolution(lv, r.taps).won) {
      console.error(`WARNING ${level.id} v${k}: solver returned a losing line (solver bug)`);
      return 'bad-line!';
    }
    return r.status;
  });
  return { status, ok: status.every((s) => s === 'solved') };
}

/** countSolutions per variant (twins collapsed, emergency budgets as moves). */
export function counts(level: LevelDef, opts: { cap: number; maxNodes: number }): { count: number; exact: boolean }[] {
  return level.variants!.map((_, k) => {
    const c = countSolutions(new GameModel(applyVariant(level, k), { events: false, fireByMoves: true }), {
      ...opts,
      timeMs: NO_CLOCK,
      collapseTwins: true,
      fireByMoves: true,
    });
    // The stored solution wins, so an inconclusive search that found none still means >= 1.
    return { count: Math.max(1, c.count), exact: c.exact };
  });
}

const nearUnique = (cs: { count: number; exact: boolean }[]) => cs.every((c) => c.exact && c.count <= 3);

/** Builds campaign level n (deterministic in n). */
export function buildLevel(n: number): LevelRecord {
  const t0 = performance.now();
  const id = levelId(n);
  const tag = levelTag(n);
  const band = bandFor(n);
  const [lo, hi] = band;
  const mid = (lo + hi) / 2;
  const base = paramsForLevel(n);
  let knob = tag ? TAG_KNOB : 0;
  let seedNo = 0;
  let tries = 0;
  const pool: Candidate[] = [];

  /** Next valid candidate (null once `budget` valid candidates or MAX_SEEDS seeds are spent). */
  const next = (budget: number): Candidate | null => {
    while (tries < budget && seedNo < MAX_SEEDS) {
      const seed = hashSeed(`gridlock-depot:v3:${id}:${seedNo++}`);
      let gen;
      try {
        gen = generateLevel(applyKnob(base, knob), seed, id);
      } catch {
        continue;
      }
      // (On a debut level this skips the seeds whose level lacks the new mechanic.)
      if (checkRules(gen.level, n)) continue;
      tries++;
      const d = estimateLevelDifficulty(gen.level, PLAYOUTS, 1);
      const slack = gen.level.variants!.reduce((a, va, k) => a + slackOf(bayProfile(applyVariant(gen.level, k), va.solution) ?? []), 0);
      return { level: gen.level, d, knob, pattern: gen.pattern, stage: 0, slack };
    }
    return null;
  };
  /** Knob feedback: after BATCH candidates all too easy (-1) or all too hard (+1), nudge it. */
  let batch = 0;
  let batchSum = 0;
  const feedback = (side: -1 | 0 | 1) => {
    batch++;
    batchSum += side;
    if (batch < BATCH) return;
    if (batchSum === -BATCH) knob = Math.min(4, knob + 1);
    else if (batchSum === BATCH) knob = Math.max(-8, knob - 1);
    batch = 0;
    batchSum = 0;
  };
  const side = (d: number): -1 | 0 | 1 => (d < lo ? -1 : d > hi ? 1 : 0);
  const dist = (d: number) => (d < lo ? lo - d : d > hi ? d - hi : 0);

  let chosen: Candidate | null = null;
  let route: LevelStats['route'] = 'band';
  let solverRes: { status: string[]; ok: boolean } | null = null;

  if (!tag) {
    // Ordinary level: the first few solver-confirmed in-band candidates; nearest mid-band wins.
    const inBand: Candidate[] = [];
    let c: Candidate | null;
    while (inBand.length < IN_BAND_PICKS && (c = next(MAX_TRIES))) {
      pool.push(c);
      feedback(side(c.d));
      if (side(c.d) !== 0) continue;
      c.solver = solverStatus(c.level);
      if (!c.solver.ok) continue;
      inBand.push(c);
      if (Math.abs(c.d - mid) < 0.025) break;
    }
    inBand.sort((a, b) => Math.abs(a.d - mid) - Math.abs(b.d - mid));
    if (inBand.length) {
      chosen = inBand[0];
      solverRes = chosen.solver!;
    }
    if (!chosen) {
      // Nothing in band. Too hard: re-deal the lines of the least-hard lots. Too easy: tighten
      // the hardest too-easy lots a little.
      const hard = pool.filter((p) => p.d > hi).sort((a, b) => a.d - b.d).slice(0, 3);
      const easy = pool.filter((p) => p.d < lo).sort((a, b) => b.d - a.d).slice(0, 3);
      for (const cand of hard) {
        const hit = wanderStages(cand.level, band, `${id}:${cand.pattern}:${cand.knob}`);
        if (!hit) continue;
        const sr = solverStatus(hit.level);
        if (!sr.ok) continue;
        chosen = { ...cand, level: hit.level, d: hit.d, slack: hit.slack, stage: 0 };
        solverRes = sr;
        route = 'redeal';
        break;
      }
      for (const cand of chosen ? [] : easy) {
        const st = tightenStages(cand.level, cand.d, band, `${id}:${cand.pattern}:${cand.knob}`, true);
        const hit = st.find((s) => s.stage > 0 && side(s.d) === 0);
        if (!hit) continue;
        const sr = solverStatus(hit.level);
        if (!sr.ok) continue;
        chosen = { ...cand, level: hit.level, d: hit.d, stage: hit.stage, slack: hit.slack };
        solverRes = sr;
        route = 'tighten';
        break;
      }
    }
  } else {
    // Tight / boss: tighten candidates up to the top of the band; among those that land in
    // band, the tightest few (least slack per tap) are measured and the narrowest one wins.
    const qualified: (Candidate & { proxy: number })[] = [];
    let tightened = 0;
    let c: Candidate | null;
    while (qualified.length < TAG_POOL && tightened < TAG_TIGHTENED && (c = next(TAG_TRIES))) {
      pool.push(c);
      if (c.d > hi) {
        feedback(1);
        continue;
      }
      tightened++;
      const st = tightenStages(c.level, c.d, band, `${id}:${c.pattern}:${c.knob}:${seedNo}`, false);
      let best: Stage | null = null;
      for (const s of st) if (s.d <= hi) best = s;
      // Too easy even when tight: ask the generator for harder lots.
      feedback(st[st.length - 1].d < lo ? -1 : 0);
      if (!best) continue;
      const cand: Candidate = { ...c, level: best.level, d: best.d, stage: best.stage, slack: best.slack };
      pool.push(cand);
      if (side(cand.d) !== 0) continue;
      const taps = cand.level.variants!.reduce((a, va) => a + va.solution.length, 0);
      qualified.push({ ...cand, proxy: cand.slack / taps });
    }
    // Fewer vehicles mean fewer moves, so a sparse lot would win on freedom alone: compare
    // only candidates reasonably close to the fullest qualifying lot.
    const fullest = Math.max(0, ...qualified.map((q) => q.level.vehicles.length));
    const top = qualified
      .filter((q) => q.level.vehicles.length >= TAG_MIN_FILL * fullest)
      .sort((a, b) => a.proxy - b.proxy)
      .slice(0, TAG_MEASURED);
    for (const cand of top) cand.free = freedomOf(cand.level);
    top.sort((a, b) => a.free!.mean - b.free!.mean || a.proxy - b.proxy);
    if (tag === 'boss') {
      // A (near-)unique solution beats everything else.
      const unique = top.find((cand) => nearUnique(counts(cand.level, COUNT_SCREEN)));
      if (unique) top.unshift(unique);
    }
    for (const cand of top) {
      cand.solver = solverStatus(cand.level);
      if (cand.solver.ok) {
        chosen = cand;
        solverRes = cand.solver;
        route = 'tag';
        break;
      }
    }
  }

  if (!chosen) {
    // Give up gracefully: the closest candidate whose solver check passes, else the closest.
    route = 'closest';
    const ranked = pool.slice().sort((a, b) => dist(a.d) - dist(b.d) || a.slack - b.slack);
    for (const cand of ranked.filter((p) => !p.solver || p.solver.ok).slice(0, 10)) {
      const sr = cand.solver ?? solverStatus(cand.level);
      if (sr.ok) {
        chosen = cand;
        solverRes = sr;
        break;
      }
    }
    if (!chosen) {
      if (!ranked.length) throw new Error(`${id}: no valid candidate in ${seedNo} seeds`);
      chosen = ranked[0];
      solverRes = solverStatus(chosen.level);
    }
  }

  const level = chosen.level;
  // Final checks (the generator checked the layout; tightening only re-ordered lines).
  const errs = validateLevel(level);
  if (errs.length) throw new Error(`${id}: invalid level: ${errs.slice(0, 3).join('; ')}`);
  if (hasAmbiguousBlocking(level)) throw new Error(`${id}: hair-thin blocking`);
  const rule = checkRules(level, n);
  if (rule) throw new Error(`${id}: ${rule}`);
  if (variantLineDifference(variantLines(level, 0), variantLines(level, 1)) < MIN_VARIANT_DIFF) throw new Error(`${id}: variants too alike`);
  const free = chosen.free ?? freedomOf(level);
  const solutions = tag === 'boss' ? counts(level, COUNT_FINAL) : undefined;
  let medicUse: number | undefined;
  let fireUse: number | undefined;
  level.variants!.forEach((va, k) => {
    const use = emergencyUsage(applyVariant(level, k), va.solution);
    if (use.medic !== undefined) medicUse = Math.max(medicUse ?? 0, use.medic);
    if (use.fire !== undefined) fireUse = Math.max(fireUse ?? 0, use.fire);
  });
  const meta: CampaignMeta = {
    seed: level.meta!.seed,
    difficulty: r3(chosen.d),
    ...(tag ? { tag } : {}),
    solution: level.variants![0].solution.slice(),
    freedom: r2(free.mean),
    forced: r2(free.forced),
    ...(solutions ? { solutions } : {}),
    ...(chosen.stage > 0 ? { tightened: true } : {}),
    pattern: chosen.pattern,
  };
  level.meta = meta;
  return {
    version: versionFor(n),
    packed: packLevel(level),
    stats: {
      n,
      difficulty: chosen.d,
      band,
      inBand: dist(chosen.d) === 0,
      solver: solverRes!.status,
      freedom: free.mean,
      forced: free.forced,
      slack: chosen.slack,
      stage: chosen.stage,
      tightened: chosen.stage > 0,
      solutions,
      tries,
      knob: chosen.knob,
      medicUse,
      fireUse,
      pattern: chosen.pattern,
      route,
      ms: performance.now() - t0,
    },
  };
}

// ───────────────────────────── worker ─────────────────────────────

if (process.argv.includes('--worker')) {
  process.on('message', (msg: { n: number }) => {
    try {
      process.send!({ n: msg.n, record: buildLevel(msg.n) });
    } catch (e) {
      process.send!({ n: msg.n, error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    }
  });
} else if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

// ───────────────────────────── coordinator ─────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const argVal = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const from = Math.max(FIRST, Number(argVal('--from') ?? FIRST));
  const to = Math.min(LAST_LEVEL, Number(argVal('--to') ?? LAST_LEVEL));
  const dry = args.includes('--dry');
  const fresh = args.includes('--fresh');
  const verbose = args.includes('--verbose');
  const workers = Math.max(1, Number(argVal('--workers') ?? Math.min(4, availableParallelism())));
  const cacheDir = argVal('--cache') ?? join(tmpdir(), 'gridlock-depot-levels');
  mkdirSync(cacheDir, { recursive: true });
  const cacheFile = (n: number) => join(cacheDir, `${levelId(n)}.json`);
  const readCache = (n: number): LevelRecord | null => {
    if (!existsSync(cacheFile(n))) return null;
    try {
      const r = JSON.parse(readFileSync(cacheFile(n), 'utf8')) as LevelRecord;
      return r.version === versionFor(n) ? r : null;
    } catch {
      return null;
    }
  };

  const records = new Map<number, LevelRecord>();
  const todo: number[] = [];
  for (let n = from; n <= to; n++) {
    const r = fresh ? null : readCache(n);
    if (r) records.set(n, r);
    else todo.push(n);
  }
  // Slowest first (tight levels and bosses), so the tail of the run stays busy.
  todo.sort((a, b) => Number(!!levelTag(b)) - Number(!!levelTag(a)) || a - b);
  console.log(`Gridlock Depot levels ${from}..${to}: ${records.size} cached, ${todo.length} to build on ${workers} workers (cache ${cacheDir})`);

  const t0 = performance.now();
  let done = 0;
  const failed: number[] = [];
  const total = todo.length;
  await new Promise<void>((resolve) => {
    if (!total) return resolve();
    let active = 0;
    const startWorker = () => {
      const child: ChildProcess = fork(fileURLToPath(import.meta.url), ['--worker'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      active++;
      const feed = () => {
        const n = todo.shift();
        if (n === undefined) {
          child.kill();
          return;
        }
        child.send({ n });
      };
      child.on('message', (msg: { n: number; record?: LevelRecord; error?: string }) => {
        done++;
        if (msg.record) {
          records.set(msg.n, msg.record);
          const tmp = cacheFile(msg.n) + '.tmp';
          writeFileSync(tmp, JSON.stringify(msg.record));
          renameSync(tmp, cacheFile(msg.n));
          const el = (performance.now() - t0) / 1000;
          const eta = (el / done) * (total - done);
          console.log(`[${String(done).padStart(3)}/${total}] ${describe(msg.record)}  | ${fmtTime(el)} elapsed, ~${fmtTime(eta)} left`);
        } else {
          failed.push(msg.n);
          console.log(`[${String(done).padStart(3)}/${total}] ${levelId(msg.n)} FAILED: ${msg.error}`);
        }
        feed();
      });
      child.on('exit', () => {
        active--;
        if (active === 0) resolve();
      });
      feed();
    };
    for (let w = 0; w < Math.min(workers, total); w++) startWorker();
  });

  const range = [...records.values()].filter((r) => r.stats.n >= from && r.stats.n <= to).sort((a, b) => a.stats.n - b.stats.n);
  if (verbose) for (const r of range) console.log(describe(r));
  summary(range);
  if (failed.length) console.log(`\nFAILED levels: ${failed.sort((a, b) => a - b).join(' ')}`);
  if (dry) return;
  // The pack needs every level 6..LAST_LEVEL (from this run or the cache).
  const all: LevelRecord[] = [];
  const missing: number[] = [];
  for (let n = FIRST; n <= LAST_LEVEL; n++) {
    const r = records.get(n) ?? readCache(n);
    if (r) all.push(r);
    else missing.push(n);
  }
  if (missing.length) {
    console.log(`\npack.json not written: ${missing.length} levels not built yet (e.g. ${missing.slice(0, 8).map(levelId).join(' ')})`);
    return;
  }
  const json = JSON.stringify(all.map((r) => r.packed));
  writeFileSync(PACK_PATH, json + '\n');
  console.log(`\nwrote ${PACK_PATH} (${(json.length / 1024 / 1024).toFixed(2)} MB, ${all.length} levels)`);
}

function fmtTime(s: number): string {
  return s >= 3600 ? `${(s / 3600).toFixed(1)}h` : s >= 60 ? `${(s / 60).toFixed(1)}m` : `${s.toFixed(0)}s`;
}

function describe(r: LevelRecord): string {
  const p = r.packed;
  const s = r.stats;
  const nv = p.v.length;
  const lines = p.ln ? `${p.ln[0] ? 'lights' : 'free'}3` : `q${p.q.length}`;
  const kinds = (k: number) => p.v.filter((v) => v[0] === k).length;
  const feats = [
    kinds(5) ? `fire${kinds(5)}` : '',
    kinds(6) ? `amb${kinds(6)}` : '',
    p.v.some((v) => v[5] & 1) ? `mys${p.v.filter((v) => v[5] & 1).length}` : '',
    p.cp?.length ? `park${p.cp.length}` : '',
    p.v.some((v) => (v[7] ?? -1) >= 0) ? `key${p.v.filter((v) => (v[7] ?? -1) >= 0).length}` : '',
    kinds(3) ? `dd${kinds(3)}` : '',
  ].filter(Boolean);
  const cnt = s.solutions ? ` sol=${s.solutions.map((c) => `${c.count}${c.exact ? '' : '+'}`).join('/')}` : '';
  return (
    `${levelId(s.n)} ${(p.m?.tag ?? '').padEnd(5)} ${p.w}x${p.h} v${nv} c${p.c} b${p.b} ${lines} ${feats.join(' ')} ` +
    `d=${s.difficulty.toFixed(2)} [${s.band[0].toFixed(2)}-${s.band[1].toFixed(2)}]${s.inBand ? '' : ' OUT'} free=${s.freedom.toFixed(1)} ` +
    `forced=${s.forced.toFixed(2)}${s.tightened ? ` tight#${s.stage}` : ''}${cnt} solver=${s.solver.join('/')} ${s.route} knob=${s.knob} tries=${s.tries} ${s.pattern} ${(s.ms / 1000).toFixed(1)}s`
  );
}

function summary(recs: LevelRecord[]): void {
  if (!recs.length) return;
  const pad = (v: string | number, w: number) => String(v).padStart(w);
  console.log('\nlevels  | lot   | veh  | col  | bays | multi | fire/amb | parks | keys | mys | dd | difficulty (target) | in band | freedom norm/tight/boss | boss solutions');
  console.log('--------+-------+------+------+------+-------+----------+-------+------+-----+----+---------------------+---------+-------------------------+---------------');
  for (let b0 = Math.floor((recs[0].stats.n - 1) / 50) * 50 + 1; b0 <= recs[recs.length - 1].stats.n; b0 += 50) {
    const g = recs.filter((r) => r.stats.n >= b0 && r.stats.n < b0 + 50);
    if (!g.length) continue;
    const avg = (f: (r: LevelRecord) => number, gg = g) => (gg.length ? gg.reduce((a, r) => a + f(r), 0) / gg.length : NaN);
    const has = (f: (p: PackedLevel) => boolean) => g.filter((r) => f(r.packed)).length;
    const kind = (k: number) => (p: PackedLevel) => p.v.some((v) => v[0] === k);
    const lots = [...new Set(g.map((r) => r.packed.w))];
    const tagged = (t?: string) => g.filter((r) => r.packed.m?.tag === t);
    const bosses = tagged('boss');
    const sols = bosses.flatMap((r) => r.stats.solutions ?? []);
    const solTxt = sols.length
      ? `${sols.filter((c) => c.exact && c.count <= 3).length}/${sols.length} <=3, min ${Math.min(...sols.map((c) => c.count))}${sols.every((c) => c.exact) ? '' : '+'}`
      : '-';
    const tgt = avg((r) => (r.stats.band[0] + r.stats.band[1]) / 2);
    console.log(
      `${pad(g[0].stats.n, 3)}-${pad(g[g.length - 1].stats.n, 3)} | ${pad(lots.length > 1 ? `${Math.min(...lots)}-${Math.max(...lots)}` : lots[0], 5)} | ` +
        `${pad(avg((r) => r.packed.v.length).toFixed(0), 4)} | ${pad(avg((r) => r.packed.c).toFixed(1), 4)} | ${pad(avg((r) => r.packed.b).toFixed(2), 4)} | ` +
        `${pad(has((p) => !!p.ln), 5)} | ${pad(`${has(kind(5))}/${has(kind(6))}`, 8)} | ${pad(has((p) => !!p.cp?.length), 5)} | ` +
        `${pad(has((p) => p.v.some((v) => (v[7] ?? -1) >= 0)), 4)} | ${pad(has((p) => p.v.some((v) => v[5] & 1)), 3)} | ${pad(has(kind(3)), 2)} | ` +
        `${pad(avg((r) => r.stats.difficulty).toFixed(2), 5)} (${tgt.toFixed(2)})        | ${pad(`${g.filter((r) => r.stats.inBand).length}/${g.length}`, 7)} | ` +
        `${pad(`${avg((r) => r.stats.freedom, tagged(undefined)).toFixed(1)}/${avg((r) => r.stats.freedom, tagged('tight')).toFixed(1)}/${avg((r) => r.stats.freedom, bosses).toFixed(1)}`, 23)} | ${solTxt}`,
    );
  }
  const inBand = recs.filter((r) => r.stats.inBand).length;
  const solved = recs.filter((r) => r.stats.solver.every((s) => s === 'solved')).length;
  const routes = new Map<string, number>();
  for (const r of recs) routes.set(r.stats.route, (routes.get(r.stats.route) ?? 0) + 1);
  console.log(`\nin band ${inBand}/${recs.length}; solver confirmed both variants ${solved}/${recs.length}; routes ${[...routes].map(([k, v]) => `${k}:${v}`).join(' ')}`);
  for (const t of ['tight', 'boss', undefined]) {
    const g = recs.filter((r) => r.packed.m?.tag === t);
    if (!g.length) continue;
    const m = (f: (r: LevelRecord) => number) => (g.reduce((a, r) => a + f(r), 0) / g.length).toFixed(2);
    console.log(
      `${(t ?? 'ordinary').padEnd(8)} ${pad(g.length, 3)} levels: difficulty ${m((r) => r.stats.difficulty)}, freedom ${m((r) => r.stats.freedom)}, ` +
        `forced ${m((r) => r.stats.forced)}, tightened ${g.filter((r) => r.stats.tightened).length}`,
    );
  }
  const amb = recs.filter((r) => r.packed.v.some((v) => v[0] === 6));
  const fire = recs.filter((r) => r.packed.v.some((v) => v[0] === 5));
  const hist = (xs: (number | undefined)[]) => {
    const h = new Map<number, number>();
    for (const x of xs) if (x !== undefined) h.set(x, (h.get(x) ?? 0) + 1);
    return [...h.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(' ');
  };
  console.log(`paramedic moves used by stored solutions (worst group): ${hist(amb.map((r) => r.stats.medicUse))}`);
  console.log(`firefighter moves used by stored solutions (worst group): ${hist(fire.map((r) => r.stats.fireUse))}`);
  const bays = (k: number) => recs.filter((r) => r.packed.b === k).map((r) => r.stats.n);
  console.log(`bays: 3 on ${bays(3).join(' ') || '-'}; 5 on ${bays(5).join(' ') || '-'}`);
  const slow = recs.slice().sort((a, b) => b.stats.ms - a.stats.ms).slice(0, 5);
  console.log(`slowest: ${slow.map((r) => `${levelId(r.stats.n)} ${(r.stats.ms / 1000).toFixed(0)}s`).join(', ')}`);
}

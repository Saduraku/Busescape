import { describe, expect, it } from 'vitest';
import { GameModel, ST_LOT, type LostReason } from '../src/core/model';
import { FIRE_COLOR, MEDIC_COLOR } from '../src/core/palette';
import { Rng } from '../src/core/rng';
import { applyVariant, checkSolution, validateLevel } from '../src/core/validate';
import { KIND_SPECS } from '../src/core/vehicles';
import type { Dir, LevelDef, VehicleKind } from '../src/core/types';
import { generateLevel } from '../src/gen/generator';
import { endlessParams, paramsForLevel } from '../src/gen/schedule';
import {
  FastGame,
  FG_LOST,
  FG_PLAYING,
  FG_WON,
  hint,
  LOST_BAYS,
  LOST_FIRE,
  LOST_MEDIC,
  LOST_NONE,
  LOST_STUCK,
  SP_FIRE,
  SP_MEDIC,
  solve,
  solveFast,
} from '../src/gen/solver';
import { getLevel, LEVEL_COUNT } from '../src/levels/index';
import { TUTORIAL_LEVELS } from '../src/levels/tutorial';

const LOST: Record<LostReason, number> = { bays: LOST_BAYS, stuck: LOST_STUCK, fire: LOST_FIRE, medic: LOST_MEDIC };

function sameState(m: GameModel, g: FastGame): void {
  const status = m.status === 'won' ? FG_WON : m.status === 'lost' ? FG_LOST : FG_PLAYING;
  expect(g.status).toBe(status);
  expect(g.lost).toBe(m.lostReason ? LOST[m.lostReason] : LOST_NONE);
  expect(g.qi).toBe(m.qi);
  expect(g.departed).toBe(m.departed);
  expect(g.moves).toBe(m.moves);
  for (const [k, kind] of [
    [SP_MEDIC, 'medic'],
    [SP_FIRE, 'fire'],
  ] as const) {
    const sp = m.special[kind];
    expect(!!g.spTrig[k], kind).toBe(!!sp?.triggered);
    expect(!!g.spFreed[k], kind).toBe(!!sp?.freed);
    if (sp?.triggered) expect(g.spAt[k], kind).toBe(sp.at);
    if (sp && (kind === 'medic' || m.fireByMoves)) expect(g.movesLeft(k), kind).toBe(m.movesLeft(kind));
  }
  expect(Array.from(g.state)).toEqual(Array.from(m.state));
  expect(Array.from(g.boarded)).toEqual(Array.from(m.boarded));
  expect(g.openBays).toBe(m.openBayCount());
  const tap: number[] = [];
  g.tappable(tap);
  expect(tap).toEqual(m.tappable());
  // Bay order (boarding priority) must match the model's dispatch order.
  const inBay: number[] = [];
  for (let b = 0; b < m.bays.length; b++) if (m.bays[b] >= 0) inBay.push(m.bays[b]);
  inBay.sort((a, b) => m.seq[a] - m.seq[b]);
  expect(Array.from(g.bay.slice(0, g.nbay))).toEqual(inBay);
}

const MED = MEDIC_COLOR;
const FIRE = FIRE_COLOR;

/** Small hand-made lot: an ambulance, a fire engine and three minis, all free. */
function emergencyFixture(queue: number[], medic: number, fire: number, bays = 3): LevelDef {
  return {
    id: 'EMX',
    lotW: 9,
    lotH: 6,
    bays,
    lockedBays: 1,
    colors: 2,
    vehicles: [
      { id: 0, kind: 'ambulance', color: MED, x: 0.5, y: 4, dir: 0 },
      { id: 1, kind: 'fire', color: FIRE, x: 2.5, y: 3.5, dir: 0 },
      { id: 2, kind: 'mini', color: 0, x: 4.5, y: 4, dir: 0 },
      { id: 3, kind: 'mini', color: 1, x: 6.5, y: 4, dir: 0 },
      { id: 4, kind: 'mini', color: 0, x: 8.5, y: 4, dir: 0 },
    ],
    queue,
    specials: { medic: { color: MED, moves: medic }, fire: { color: FIRE, seconds: 20, moves: fire } },
  };
}

function crossLevels(): LevelDef[] {
  const out: LevelDef[] = [...TUTORIAL_LEVELS, applyVariant(TUTORIAL_LEVELS[1], 1)];
  for (const n of [6, 12, 25, 40, 60, 77, 120, 160, 200]) out.push(getLevel(n));
  // Pack levels with ambulances and fire engines (both variants).
  let em = 0;
  for (let n = 41; n <= LEVEL_COUNT && em < 8; n += 3) {
    const l = getLevel(n);
    if (!l.specials) continue;
    out.push(l, applyVariant(l, 1));
    em++;
  }
  for (const n of [9, 33, 61, 99, 150, 199]) out.push(generateLevel(paramsForLevel(n), 1000 + n, 'X' + n).level);
  // Emergencies with tight budgets and bays, to exercise the losing paths.
  out.push(generateLevel({ ...paramsForLevel(90), ambulances: 2, fires: 2, medicMoves: 5, fireMoves: 5 }, 3, 'EM').level);
  out.push(generateLevel({ ...paramsForLevel(70), ambulances: 1, fires: 1, bays: 3, concurrency: 2 }, 5, 'EB').level);
  out.push(emergencyFixture([0, 0, 0, 0, ...Array(6).fill(MED), 1, 1, 1, 1, ...Array(8).fill(FIRE), 0, 0, 0, 0], 3, 3));
  out.push(emergencyFixture([0, 0, 0, 0, 1, 1, 1, 1, ...Array(8).fill(FIRE), ...Array(6).fill(MED), 0, 0, 0, 0], 2, 2, 2));
  // Tight bays and clamps to exercise losing paths.
  out.push(generateLevel({ ...paramsForLevel(140), bays: 2, lockedBays: 3, concurrency: 2, clamps: 4 }, 7, 'T').level);
  out.push(generateLevel(endlessParams(10), 99, 'E').level);
  return out;
}

describe('FastGame mirrors GameModel', () => {
  it('stays identical over thousands of random playouts (taps, illegal taps, unlocks, boosters)', () => {
    const rng = new Rng(12345);
    const levels = crossLevels();
    let steps = 0;
    let playouts = 0;
    for (let round = 0; round < 3000; round++) {
      const level = levels[round % levels.length];
      const m = new GameModel(level, { events: false, fireByMoves: true });
      let g = FastGame.fromLevel(level);
      sameState(m, g);
      for (let s = 0; s < 200 && m.status !== 'won'; s++) {
        const r = rng.next();
        if (m.status === 'lost' && r < 0.6) break;
        if (r < 0.04) {
          const before = m.lockedBayCount();
          m.unlockBay();
          expect(g.unlock()).toBe(before > 0);
        } else if (r < 0.06) {
          m.shuffle(rng.u32());
          g = FastGame.fromModel(m);
        } else if (r < 0.075) {
          m.sortLine();
          g = FastGame.fromModel(m);
        } else if (r < 0.095) {
          // Crane: any lot vehicle (or an invalid id), also on a lost game.
          const lot: number[] = [];
          for (let i = 0; i < m.st.n; i++) if (m.state[i] === ST_LOT) lot.push(i);
          const id = lot.length && rng.chance(0.9) ? rng.pick(lot) : rng.int(-1, m.st.n);
          expect(g.lift(id)).toBe(m.lift(id).ok);
        } else {
          // Mostly legal taps, sometimes anything (blocked / clamped / gone / out of range).
          const legal = m.tappable();
          const id = legal.length && rng.chance(0.8) ? rng.pick(legal) : rng.int(-1, m.st.n);
          const ok = m.tap(id).ok;
          expect(g.tap(id)).toBe(ok);
        }
        sameState(m, g);
        // Rebuilding from the model must give the same state as stepping.
        if (s % 7 === 0) {
          const h = FastGame.fromModel(m);
          expect(h.key()).toBe(g.key());
          expect(h.status).toBe(g.status);
        }
        steps++;
      }
      playouts++;
    }
    expect(playouts).toBe(3000);
    expect(steps).toBeGreaterThan(20000);
  });

  it('plays the emergency rules identically, budgets and losses included', () => {
    const rng = new Rng(4242);
    const levels = crossLevels().filter((l) => l.specials);
    expect(levels.length).toBeGreaterThan(12);
    const lost = { medic: 0, fire: 0, freed: 0 };
    for (let round = 0; round < 1500; round++) {
      const level = levels[round % levels.length];
      const m = new GameModel(level, { events: false, fireByMoves: true });
      const g = FastGame.fromLevel(level);
      sameState(m, g);
      // Mostly sensible play (front colour first), so the clocks actually start.
      while (m.status === 'playing') {
        const legal = m.tappable();
        if (!legal.length) break;
        const front = legal.filter((i) => m.colors[i] === m.frontColor());
        const id = front.length && rng.chance(0.7) ? rng.pick(front) : rng.pick(legal);
        expect(g.tap(id)).toBe(m.tap(id).ok);
        sameState(m, g);
      }
      if (m.lostReason === 'medic') lost.medic++;
      if (m.lostReason === 'fire') lost.fire++;
      if (m.special.medic?.freed || m.special.fire?.freed) lost.freed++;
      // A lost clock is final: opening a bay does not revive it.
      if (m.lostReason === 'medic' || m.lostReason === 'fire') {
        m.unlockBay();
        g.unlock();
        sameState(m, g);
        expect(g.status).toBe(FG_LOST);
      }
    }
    expect(lost.medic).toBeGreaterThan(20);
    expect(lost.fire).toBeGreaterThan(20);
    expect(lost.freed).toBeGreaterThan(100);
  });

  it('without fireByMoves the fire clock has no move limit (live play)', () => {
    const rng = new Rng(99);
    const levels = crossLevels().filter((l) => l.specials?.fire);
    for (let round = 0; round < 300; round++) {
      const level = levels[round % levels.length];
      const m = new GameModel(level, { events: false });
      const g = FastGame.fromLevel(level, false);
      while (m.status === 'playing') {
        const legal = m.tappable();
        if (!legal.length) break;
        const id = rng.pick(legal);
        expect(g.tap(id)).toBe(m.tap(id).ok);
        sameState(m, g);
        expect(g.lost).not.toBe(LOST_FIRE);
      }
      const h = FastGame.fromModel(m, false);
      expect(h.key()).toBe(g.key());
    }
  });

  it('keys equal exactly when model keys are equal (same open bays, no boosters)', () => {
    const rng = new Rng(3);
    const em = Array.from({ length: LEVEL_COUNT }, (_, k) => getLevel(k + 1)).filter((l) => l.specials?.medic && l.specials.fire);
    expect(em.length).toBeGreaterThan(0);
    for (const level of [getLevel(60), em[0], emergencyFixture([0, 0, 0, 0, ...Array(6).fill(MED), 1, 1, 1, 1, ...Array(8).fill(FIRE), 0, 0, 0, 0], 3, 3)]) {
    const seen = new Map<string, string>();
    for (let p = 0; p < 300; p++) {
      const m = new GameModel(level, { events: false, fireByMoves: true });
      while (m.status === 'playing') {
        const t = m.tappable();
        if (!t.length) break;
        m.tap(rng.pick(t));
        const fk = FastGame.fromModel(m).key();
        const mk = m.key();
        const prev = seen.get(fk);
        if (prev !== undefined) expect(prev).toBe(mk);
        else seen.set(fk, mk);
      }
    }
    expect(seen.size).toBeGreaterThan(level.vehicles.length > 6 ? 100 : 10);
    }
  });
});

function levelBlocked(level: LevelDef, id: number): number[] {
  return new GameModel(level, { events: false }).st.blockers[id];
}

/** Exhaustive search on GameModel itself (no pruning heuristics). */
function bruteSolvable(level: LevelDef): boolean {
  const dead = new Set<string>();
  const rec = (m: GameModel): boolean => {
    if (m.status === 'won') return true;
    if (m.status !== 'playing') return false;
    const k = m.key();
    if (dead.has(k)) return false;
    for (const id of m.tappable()) {
      const c = m.clone();
      c.tap(id);
      if (rec(c)) return true;
    }
    dead.add(k);
    return false;
  };
  return rec(new GameModel(level, { events: false, fireByMoves: true }));
}

/** Small random level with a random (often unsolvable) line. */
function randomSmallLevel(rng: Rng, id: number): LevelDef {
  const kinds: VehicleKind[] = ['mini', 'midi', 'city', 'double'];
  const colors = rng.int(2, 3);
  const vehicles: LevelDef['vehicles'] = [];
  const W = 5;
  const H = 6;
  let tries = 0;
  const want = rng.int(3, 7);
  while (vehicles.length < want && tries++ < 200) {
    const kind = rng.pick(kinds);
    const dir = rng.pick([0, 2, 4, 6] as Dir[]);
    const vert = dir === 0 || dir === 4;
    const x = vert ? rng.int(0, W - 1) + 0.5 : rng.int(6, W * 4 - 6) / 4;
    const y = vert ? rng.int(6, H * 4 - 6) / 4 : rng.int(0, H - 1) + 0.5;
    const v = { id: vehicles.length, kind, color: rng.int(0, colors - 1), x, y, dir };
    if (rng.chance(0.15)) Object.assign(v, { clamp: rng.int(1, 2) });
    const cand: LevelDef = { id: 'R', lotW: W, lotH: H, bays: 1, lockedBays: 0, colors, vehicles: [...vehicles, v], queue: [] };
    // keep only placements that are structurally fine apart from the queue
    const errs = validateLevel(cand).filter((e) => !e.startsWith('colour'));
    if (!errs.length) vehicles.push(v);
  }
  const queue: number[] = [];
  for (const v of vehicles) {
    const seats = KIND_SPECS[v.kind].seats;
    for (let k = 0; k < seats; k++) queue.push(v.color);
  }
  // Partially shuffle the line: sometimes solvable, often not.
  for (let k = 0; k < queue.length; k++) {
    if (rng.chance(0.35)) {
      const j = rng.int(0, queue.length - 1);
      [queue[k], queue[j]] = [queue[j], queue[k]];
    }
  }
  return { id: 'R' + id, lotW: W, lotH: H, bays: rng.int(1, 3), lockedBays: 0, colors, vehicles, queue };
}

/**
 * Small random level with an ambulance and/or a fire engine, their passengers in a
 * few runs somewhere in a partly shuffled line, and small move budgets.
 */
function randomEmergencyLevel(rng: Rng, id: number): LevelDef {
  const base = randomSmallLevel(rng, id);
  const W = 7;
  const H = 6;
  const kinds: VehicleKind[] = [];
  if (rng.chance(0.7)) kinds.push('ambulance');
  if (!kinds.length || rng.chance(0.4)) kinds.push('fire');
  const vehicles = base.vehicles.map((v) => ({ ...v }));
  for (const kind of kinds) {
    for (let tries = 0; tries < 200; tries++) {
      const dir = rng.pick([0, 2, 4, 6] as Dir[]);
      const vert = dir === 0 || dir === 4;
      const x = vert ? rng.int(0, W - 1) + 0.5 : rng.int(8, W * 4 - 8) / 4;
      const y = vert ? rng.int(8, H * 4 - 8) / 4 : rng.int(0, H - 1) + 0.5;
      const v = { id: vehicles.length, kind, color: kind === 'fire' ? FIRE : MED, x, y, dir };
      const cand: LevelDef = { ...base, lotW: W, lotH: H, vehicles: [...vehicles, v], queue: [] };
      if (!validateLevel(cand).some((e) => !e.startsWith('colour') && !e.includes('passengers'))) {
        vehicles.push(v);
        break;
      }
    }
  }
  const queue = base.queue.slice();
  for (const kind of kinds) {
    if (!vehicles.some((v) => v.kind === kind)) continue;
    const c = kind === 'fire' ? FIRE : MED;
    const total = KIND_SPECS[kind].seats;
    // One or two runs, split by one ordinary passenger.
    const split = rng.chance(0.5) ? rng.int(2, total - 2) : total;
    const at = rng.int(0, queue.length);
    const runs = [...new Array(split).fill(c), ...(split < total ? [queue[at] ?? 0] : []), ...new Array(total - split).fill(c)];
    if (split < total) queue.splice(at, 1);
    queue.splice(Math.min(at, queue.length), 0, ...runs);
  }
  return {
    ...base,
    lotW: W,
    lotH: H,
    vehicles,
    queue,
    specials: {
      ...(vehicles.some((v) => v.kind === 'ambulance') ? { medic: { color: MED, moves: rng.int(1, 4) } } : {}),
      ...(vehicles.some((v) => v.kind === 'fire') ? { fire: { color: FIRE, seconds: 20, moves: rng.int(1, 4) } } : {}),
    },
  };
}

describe('solve', () => {
  it('solves every tutorial level with a winning line', () => {
    for (const level of TUTORIAL_LEVELS) {
      const r = solve(new GameModel(level, { events: false }), { timeMs: 2000 });
      expect(r.status, level.id).toBe('solved');
      expect(checkSolution(level, r.taps).won, level.id).toBe(true);
    }
  });

  it('solves generated levels from the schedule and the answer replays as a win', () => {
    for (const n of [6, 20, 45, 80, 120, 170, 200]) {
      const level = getLevel(n);
      const r = solve(new GameModel(level, { events: false }), { timeMs: 3000 });
      expect(r.status, level.id).toBe('solved');
      expect(checkSolution(level, r.taps).won, level.id).toBe(true);
    }
  });

  it('agrees with exhaustive search on small random levels', () => {
    const rng = new Rng(77);
    let solvable = 0;
    let unsolvable = 0;
    for (let i = 0; i < 400; i++) {
      const level = randomSmallLevel(rng, i);
      if (validateLevel(level).length) continue;
      const truth = bruteSolvable(level);
      const r = solve(new GameModel(level, { events: false }), { timeMs: 5000, maxNodes: 1e7 });
      expect(r.status, JSON.stringify(level)).toBe(truth ? 'solved' : 'unsolvable');
      if (truth) {
        solvable++;
        expect(checkSolution(level, r.taps).won).toBe(true);
      } else unsolvable++;
    }
    expect(solvable).toBeGreaterThan(20);
    expect(unsolvable).toBeGreaterThan(20);
  });

  it('agrees with exhaustive search when emergency budgets apply', () => {
    const rng = new Rng(2024);
    let solvable = 0;
    let unsolvable = 0;
    let budgetBound = 0;
    for (let i = 0; i < 500; i++) {
      const level = randomEmergencyLevel(rng, i);
      if (validateLevel(level).length) continue;
      const truth = bruteSolvable(level);
      const r = solve(new GameModel(level, { events: false, fireByMoves: true }), { timeMs: 5000, maxNodes: 1e7 });
      expect(r.status, JSON.stringify(level)).toBe(truth ? 'solved' : 'unsolvable');
      if (truth) {
        solvable++;
        expect(checkSolution(level, r.taps).won).toBe(true);
      } else {
        unsolvable++;
        // Unsolvable only because of a clock?
        const relaxed: LevelDef = {
          ...level,
          specials: {
            ...(level.specials?.medic ? { medic: { ...level.specials.medic, moves: 99 } } : {}),
            ...(level.specials?.fire ? { fire: { ...level.specials.fire, moves: 99 } } : {}),
          },
        };
        if (bruteSolvable(relaxed)) budgetBound++;
      }
    }
    expect(solvable).toBeGreaterThan(20);
    expect(unsolvable).toBeGreaterThan(20);
    expect(budgetBound).toBeGreaterThan(10);
  });

  it('meets the paramedic budget where the obvious line does not', () => {
    // Two red minis serve the reds ahead of the paramedics; only the one parked across
    // the ambulance's path (2) lets the ambulance out in time.
    const level: LevelDef = {
      id: 'MB',
      lotW: 7,
      lotH: 6,
      bays: 3,
      lockedBays: 1,
      colors: 1,
      vehicles: [
        { id: 0, kind: 'ambulance', color: MED, x: 1.5, y: 4.5, dir: 0 },
        { id: 1, kind: 'mini', color: 0, x: 4.5, y: 4, dir: 0 },
        { id: 2, kind: 'mini', color: 0, x: 1.75, y: 1.5, dir: 2 },
      ],
      queue: [0, 0, 0, 0, ...Array(6).fill(MED), 0, 0, 0, 0],
      specials: { medic: { color: MED, moves: 2 } },
    };
    expect(validateLevel(level)).toEqual([]);
    expect(levelBlocked(level, 0)).toEqual([2]);
    expect(checkSolution(level, [1, 2, 0]).won).toBe(false);
    expect(checkSolution(level, [2, 0, 1]).won).toBe(true);
    const r = solve(new GameModel(level, { events: false, fireByMoves: true }));
    expect(r.status).toBe('solved');
    expect(r.taps[0]).toBe(2);
    expect(checkSolution(level, r.taps).won).toBe(true);
    const tooTight: LevelDef = { ...level, specials: { medic: { color: MED, moves: 1 } } };
    expect(solve(new GameModel(tooTight, { events: false })).status).toBe('unsolvable');
    // The solver refuses a position whose clock can no longer be met.
    const late = new GameModel(level, { events: false });
    late.tap(1);
    expect(late.status).toBe('playing');
    expect(solve(late).status).toBe('unsolvable');
    // Hints follow the budget too.
    expect(hint(new GameModel(level, { events: false }))).toBe(2);
  });

  it('live play: prefers the fire move budget but still finds a slower win', () => {
    const level = emergencyFixture([0, 0, 0, 0, 1, 1, 1, 1, ...Array(8).fill(FIRE), ...Array(6).fill(MED), 0, 0, 0, 0], 9, 1);
    expect(validateLevel(level)).toEqual([]);
    // Firefighters are 8th in line: the clock runs from the start, one move is not enough.
    const live = new GameModel(level, { events: false });
    expect(live.special.fire!.triggered).toBe(true);
    expect(solve(live, { fireByMoves: true }).status).toBe('unsolvable');
    expect(solve(new GameModel(level, { events: false, fireByMoves: true })).status).toBe('unsolvable');
    expect(solve(new GameModel(level, { events: false, fireByMoves: true }), { fireByMoves: false }).status).toBe('solved');
    const r = solve(live);
    expect(r.status).toBe('solved');
    const replay = new GameModel(level, { events: false });
    for (const id of r.taps) expect(replay.tap(id).ok).toBe(true);
    expect(replay.status).toBe('won');
    expect(hint(new GameModel(level, { events: false }))).toBeGreaterThanOrEqual(0);
    // With a budget that can be met, the solver's line meets it.
    const fair = emergencyFixture([0, 0, 0, 0, 1, 1, 1, 1, ...Array(8).fill(FIRE), ...Array(6).fill(MED), 0, 0, 0, 0], 9, 3);
    const r2 = solve(new GameModel(fair, { events: false }));
    expect(r2.status).toBe('solved');
    expect(checkSolution(fair, r2.taps).won).toBe(true);
  });

  it('finds the known-unsolvable fixtures unsolvable', () => {
    // 1. One bay, the colours alternate: whichever bus goes first blocks the bay.
    const alternating: LevelDef = {
      id: 'U1',
      lotW: 5,
      lotH: 5,
      bays: 1,
      lockedBays: 1,
      colors: 2,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 1.5, y: 2.5, dir: 0 },
        { id: 1, kind: 'mini', color: 1, x: 3.5, y: 2.5, dir: 0 },
      ],
      queue: [0, 0, 1, 1, 1, 1, 0, 0],
    };
    // 2. The red bus the line needs is behind a blue one whose passengers come last; two bays
    //    are not enough because a green bus must also wait.
    const buried: LevelDef = {
      id: 'U2',
      lotW: 6,
      lotH: 7,
      bays: 2,
      lockedBays: 0,
      colors: 3,
      vehicles: [
        { id: 0, kind: 'mini', color: 1, x: 2.5, y: 2.5, dir: 2 },
        { id: 1, kind: 'midi', color: 0, x: 2.5, y: 5, dir: 0 },
        { id: 2, kind: 'mini', color: 2, x: 0.5, y: 5, dir: 0 },
      ],
      queue: [2, 2, 0, 0, 0, 0, 0, 0, 2, 2, 1, 1, 1, 1],
    };
    // 3. Clamp deadlock: the only free bus waits for passengers that come after the clamped bus.
    const clamped: LevelDef = {
      id: 'U3',
      lotW: 5,
      lotH: 5,
      bays: 3,
      lockedBays: 0,
      colors: 2,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 1.5, y: 2.5, dir: 0, clamp: 1 },
        { id: 1, kind: 'mini', color: 1, x: 3.5, y: 2.5, dir: 0 },
      ],
      queue: [0, 0, 0, 0, 1, 1, 1, 1],
    };
    for (const level of [alternating, buried, clamped]) {
      expect(validateLevel(level), level.id).toEqual([]);
      expect(bruteSolvable(level), level.id).toBe(false);
      const r = solve(new GameModel(level, { events: false }));
      expect(r.status, level.id).toBe('unsolvable');
    }
    // ...and one more open bay makes the first two solvable (sanity check of the fixtures).
    expect(solve(new GameModel({ ...alternating, bays: 2 }, { events: false })).status).toBe('solved');
    expect(solve(new GameModel({ ...buried, bays: 3 }, { events: false })).status).toBe('solved');
  });

  it('handles finished games and respects the node budget', () => {
    const level = getLevel(1);
    const m = new GameModel(level, { events: false });
    for (const id of level.meta!.solution!) m.tap(id);
    expect(m.status).toBe('won');
    expect(solve(m)).toEqual({ status: 'solved', taps: [], nodes: 0 });
    const lost = new GameModel({ ...level, bays: 1, lockedBays: 0, queue: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1] }, { events: false });
    lost.tap(1);
    expect(lost.status).toBe('lost');
    expect(solve(lost).status).toBe('unsolvable');
    const big = new GameModel(getLevel(190), { events: false });
    const r = solveFast(FastGame.fromModel(big), { maxNodes: 3 });
    expect(['unknown', 'solved']).toContain(r.status);
    expect(r.nodes).toBeLessThanOrEqual(4);
  });

  it('does not modify the model it is given', () => {
    const m = new GameModel(getLevel(70), { events: false });
    const before = m.key();
    solve(m, { timeMs: 500 });
    hint(m, 50);
    expect(m.key()).toBe(before);
    expect(m.actions.length).toBe(0);
  });
});

describe('hint', () => {
  it('returns -1 when nothing can be tapped', () => {
    const level = getLevel(1);
    const m = new GameModel({ ...level, bays: 1, lockedBays: 0, queue: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1] }, { events: false });
    m.tap(1);
    expect(m.status).toBe('lost');
    expect(hint(m)).toBe(-1);
  });

  it('when lost without help, points along a line that wins after opening a locked bay', () => {
    const buried: LevelDef = {
      id: 'H1',
      lotW: 6,
      lotH: 7,
      bays: 2,
      lockedBays: 1,
      colors: 3,
      vehicles: [
        { id: 0, kind: 'mini', color: 1, x: 2.5, y: 2.5, dir: 2 },
        { id: 1, kind: 'midi', color: 0, x: 2.5, y: 5, dir: 0 },
        { id: 2, kind: 'mini', color: 2, x: 0.5, y: 5, dir: 0 },
      ],
      queue: [2, 2, 0, 0, 0, 0, 0, 0, 2, 2, 1, 1, 1, 1],
    };
    const m = new GameModel(buried, { events: false });
    expect(solve(m).status).toBe('unsolvable');
    const id = hint(m, 200);
    expect(m.tappable()).toContain(id);
    m.tap(id);
    m.unlockBay();
    expect(solve(m).status).toBe('solved');
  });

  it('following hints wins pack levels, with and without the stored solution', () => {
    for (const n of [3, 14, 37, 66, 101, 147, 188]) {
      const base = getLevel(n);
      for (const strip of [false, true]) {
        const level: LevelDef = strip ? { ...base, meta: { ...base.meta, solution: undefined } } : base;
        const m = new GameModel(level, { events: false });
        let guard = 0;
        while (m.status === 'playing' && guard++ < 200) {
          const id = hint(m, 1500);
          expect(id, `${level.id} strip=${strip}`).toBeGreaterThanOrEqual(0);
          expect(m.tap(id).ok).toBe(true);
        }
        expect(m.status, `${level.id} strip=${strip}`).toBe('won');
      }
    }
  });

  it('recovers a winnable line after a detour, and answers quickly', () => {
    const level = getLevel(120);
    const rng = new Rng(9);
    let won = 0;
    let slowest = 0;
    for (let trial = 0; trial < 12; trial++) {
      const m = new GameModel(level, { events: false });
      // Two random taps, then follow hints if the position is still winnable.
      for (let k = 0; k < 2 && m.status === 'playing'; k++) m.tap(rng.pick(m.tappable()));
      if (m.status !== 'playing') continue;
      if (solve(m, { timeMs: 3000 }).status !== 'solved') continue;
      while (m.status === 'playing') {
        const t0 = performance.now();
        const id = hint(m, 150);
        slowest = Math.max(slowest, performance.now() - t0);
        m.tap(id);
      }
      if (m.status === 'won') won++;
    }
    expect(won).toBeGreaterThan(0);
    expect(slowest).toBeLessThan(400);
  });
});

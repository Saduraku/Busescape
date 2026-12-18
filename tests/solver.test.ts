import { describe, expect, it } from 'vitest';
import { GameModel, ST_LOT } from '../src/core/model';
import { Rng } from '../src/core/rng';
import { checkSolution, validateLevel } from '../src/core/validate';
import type { Dir, LevelDef, VehicleKind } from '../src/core/types';
import { generateLevel } from '../src/gen/generator';
import { endlessParams, paramsForLevel } from '../src/gen/schedule';
import { FastGame, FG_LOST, FG_PLAYING, FG_WON, hint, solve, solveFast } from '../src/gen/solver';
import { getLevel } from '../src/levels/index';
import { TUTORIAL_LEVELS } from '../src/levels/tutorial';

function sameState(m: GameModel, g: FastGame): void {
  const status = m.status === 'won' ? FG_WON : m.status === 'lost' ? FG_LOST : FG_PLAYING;
  expect(g.status).toBe(status);
  expect(g.qi).toBe(m.qi);
  expect(g.departed).toBe(m.departed);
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

function crossLevels(): LevelDef[] {
  const out: LevelDef[] = [...TUTORIAL_LEVELS];
  for (const n of [6, 12, 25, 40, 77, 120, 160, 200]) out.push(getLevel(n));
  for (const n of [9, 33, 61, 99, 150, 199]) out.push(generateLevel(paramsForLevel(n), 1000 + n, 'X' + n).level);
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
      const m = new GameModel(level, { events: false });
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
        } else if (r < 0.085) {
          const lot: number[] = [];
          for (let i = 0; i < m.st.n; i++) if (m.state[i] === ST_LOT) lot.push(i);
          if (lot.length) m.lift(rng.pick(lot));
          g = FastGame.fromModel(m);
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

  it('keys equal exactly when model keys are equal (same open bays, no boosters)', () => {
    const level = getLevel(60);
    const rng = new Rng(3);
    const seen = new Map<string, string>();
    for (let p = 0; p < 300; p++) {
      const m = new GameModel(level, { events: false });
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
    expect(seen.size).toBeGreaterThan(100);
  });
});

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
  return rec(new GameModel(level, { events: false }));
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
    const seats = { mini: 4, midi: 6, city: 8, double: 10, bendy: 12 }[v.kind];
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

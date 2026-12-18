import { describe, expect, it } from 'vitest';
import { GameModel } from '../src/core/model';
import { validateLevel, checkSolution } from '../src/core/validate';
import { packLevel, unpackLevel } from '../src/core/codec';
import type { LevelDef } from '../src/core/types';

// Lot 6x6. Vehicle 0: mini facing N at column 1. Vehicle 1: mini facing E sitting in 0's path (row 1).
// Vehicle 2: midi facing S on the right.
const level: LevelDef = {
  id: 'T1',
  lotW: 6,
  lotH: 6,
  bays: 2,
  lockedBays: 1,
  colors: 2,
  vehicles: [
    { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0 },
    { id: 1, kind: 'mini', color: 1, x: 1.5, y: 1, dir: 2, mystery: true },
    { id: 2, kind: 'midi', color: 0, x: 5, y: 4, dir: 4 },
  ],
  // reds: 4 + 6 = 10, blues: 4
  queue: [1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0],
};

describe('GameModel', () => {
  it('validates the fixture', () => {
    expect(validateLevel(level)).toEqual([]);
  });

  it('computes blockers', () => {
    const m = new GameModel(level);
    expect(m.st.blockers[0]).toEqual([1]);
    expect(m.st.blockers[1]).toEqual([]);
    expect(m.isPathFree(0)).toBe(false);
    expect(m.revealed[1]).toBe(1); // free from the start so revealed
  });

  it('reports a blocked tap with the contact distance', () => {
    const m = new GameModel(level);
    const r = m.tap(0);
    expect(r.ok).toBe(false);
    if (!r.ok && r.reason === 'blocked') {
      expect(r.blocker).toBe(1);
      // vehicle 0 nose at y = 4 - 1.3/2 = 3.35; vehicle 1 bottom edge at 1 + 0.78/2 = 1.39
      expect(r.dist).toBeCloseTo(3.35 - 1.39, 5);
    } else throw new Error('expected blocked');
  });

  it('boards in queue order and frees bays when full', () => {
    const m = new GameModel(level);
    expect(m.tap(1)).toEqual({ ok: true, bay: 0 });
    const ev = m.drain();
    // two blue passengers board, then the front is red so boarding stops
    expect(ev.filter((e) => e.t === 'board').length).toBe(2);
    expect(m.qi).toBe(2);
    expect(m.tap(0)).toEqual({ ok: true, bay: 1 });
    // red mini takes 4 reds, departs; next 2 blues board vehicle 1 which fills and departs
    expect(m.qi).toBe(8);
    expect(m.departed).toBe(2);
    expect(m.freeBay()).toBe(0);
    expect(m.tap(2).ok).toBe(true);
    expect(m.status).toBe('won');
  });

  it('loses when bays fill with no match', () => {
    const l2: LevelDef = { ...level, bays: 1, lockedBays: 1, queue: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1] };
    const m = new GameModel(l2);
    expect(m.tap(1).ok).toBe(true); // blue in the only bay, front is red
    expect(m.status).toBe('lost');
    expect(m.lostReason).toBe('bays');
    expect(m.unlockBay()).toBe(1);
    expect(m.status).toBe('playing');
    expect(m.tap(0).ok).toBe(true);
    expect(m.tap(2).ok).toBe(true);
    expect(m.status).toBe('won');
  });

  it('replays to the same state', () => {
    const m = new GameModel(level);
    m.tap(1);
    m.tap(0);
    const r = GameModel.replay(level, m.actions);
    expect(r.key()).toBe(m.key());
    expect(checkSolution(level, [1, 0, 2]).won).toBe(true);
    expect(checkSolution(level, [0]).won).toBe(false);
  });

  it('respects clamps', () => {
    const l3: LevelDef = { ...level, vehicles: level.vehicles.map((v) => (v.id === 2 ? { ...v, clamp: 1 } : v)) };
    const m = new GameModel(l3);
    const r = m.tap(2);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('clamped');
    m.tap(1);
    m.tap(0); // red mini departs -> departed = 2 (blue fills too)
    expect(m.clampLeft(2)).toBe(0);
    expect(m.tap(2).ok).toBe(true);
  });

  it('round-trips through the packed format', () => {
    const p = packLevel(level);
    const u = unpackLevel(JSON.parse(JSON.stringify(p)));
    expect(u).toEqual(level);
  });
});

describe('boosters', () => {
  it('lift moves a blocked bus straight to a bay', () => {
    const m = new GameModel(level);
    expect(m.isPathFree(0)).toBe(false);
    const r = m.lift(0);
    expect(r.ok).toBe(true);
    expect(m.state[0]).toBe(1);
    expect(m.actions.at(-1)).toEqual({ t: 'lift', id: 0 });
    const ev = m.drain();
    expect(ev[0]).toMatchObject({ t: 'dispatch', id: 0, lift: true });
  });

  it('shuffle keeps seat totals per colour and replays deterministically', () => {
    const l: LevelDef = {
      ...level,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0 },
        { id: 1, kind: 'mini', color: 1, x: 3, y: 4, dir: 0 },
        { id: 2, kind: 'mini', color: 0, x: 5, y: 4, dir: 0 },
      ],
      queue: [0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0],
    };
    expect(validateLevel(l)).toEqual([]);
    const m = new GameModel(l);
    let changed: number[] = [];
    let seed = 1;
    while (!changed.length && seed < 50) changed = m.shuffle(seed++);
    expect(changed.length).toBeGreaterThan(0);
    const seats = (mm: GameModel, c: number) => [0, 1, 2].filter((i) => mm.colors[i] === c).length;
    expect(seats(m, 0)).toBe(2);
    expect(seats(m, 1)).toBe(1);
    const r = GameModel.replay(l, m.actions);
    expect(Array.from(r.colors)).toEqual(Array.from(m.colors));
    expect(r.key()).toBe(m.key());
  });

  it('sort pulls boardable passengers to the front and boards them', () => {
    const l2: LevelDef = { ...level, bays: 1, lockedBays: 1, queue: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1] };
    const m = new GameModel(l2);
    m.tap(1); // blue bus in the only bay; front is red -> lost
    expect(m.status).toBe('lost');
    expect(m.sortLine()).toBe(true);
    // the 4 blues jump the line, fill the blue mini, it departs
    expect(m.state[1]).toBe(2);
    expect(m.status).toBe('playing');
    expect(m.queue.slice(0, 4)).toEqual([1, 1, 1, 1]);
    expect(m.tap(0).ok).toBe(true);
    expect(m.tap(2).ok).toBe(true);
    expect(m.status).toBe('won');
    const r = GameModel.replay(l2, m.actions);
    expect(r.status).toBe('won');
  });

  it('sort does nothing when nobody can board', () => {
    const m = new GameModel(level);
    expect(m.sortLine()).toBe(false);
    expect(m.actions.length).toBe(0);
  });
});

describe('swapColors', () => {
  it('swaps only same-size lot buses and replays', () => {
    const l: LevelDef = {
      ...level,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0 },
        { id: 1, kind: 'mini', color: 1, x: 3, y: 4, dir: 0 },
        { id: 2, kind: 'midi', color: 0, x: 5, y: 4, dir: 0 },
      ],
      queue: [0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0],
    };
    const m = new GameModel(l);
    expect(m.swapColors([[0, 2]])).toEqual([]); // different capacity: ignored
    expect(m.swapColors([[0, 1]]).sort()).toEqual([0, 1]);
    expect(Array.from(m.colors)).toEqual([1, 0, 0]);
    expect(m.actions).toEqual([{ t: 'swap', pairs: [[0, 1]] }]);
    const r = GameModel.replay(l, m.actions);
    expect(Array.from(r.colors)).toEqual([1, 0, 0]);
    expect(r.key()).toBe(m.key());
  });
});

describe('crane rescue', () => {
  it('lifts a clamped bus out of a clamp gridlock', () => {
    const l: LevelDef = {
      ...level,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0, clamp: 1 },
        { id: 1, kind: 'mini', color: 1, x: 3, y: 4, dir: 0, clamp: 1 },
      ],
      queue: [0, 0, 0, 0, 1, 1, 1, 1],
    };
    const m = new GameModel(l);
    expect(m.status).toBe('lost');
    expect(m.lostReason).toBe('stuck');
    expect(m.lift(0).ok).toBe(true);
    expect(m.status).toBe('playing');
    expect(m.tap(1).ok).toBe(true);
    expect(m.status).toBe('won');
    expect(GameModel.replay(l, m.actions).status).toBe('won');
  });
});

describe('emergency passengers', () => {
  const MED = 11;
  const FIRE = 10;
  const base = (extraFront: number): LevelDef => ({
    id: 'EM',
    lotW: 7,
    lotH: 6,
    bays: 3,
    lockedBays: 1,
    colors: 1,
    vehicles: [
      { id: 0, kind: 'ambulance', color: MED, x: 1, y: 4, dir: 0 },
      { id: 1, kind: 'mini', color: 0, x: 3, y: 4, dir: 0 },
      { id: 2, kind: 'mini', color: 0, x: 5, y: 4, dir: 0 },
    ],
    queue: [...Array(extraFront).fill(0), ...Array(6).fill(MED), ...Array(8 - extraFront).fill(0)],
    specials: { medic: { color: MED, moves: 2 } },
  });

  it('validates', () => {
    expect(validateLevel(base(4))).toEqual([]);
  });

  it('starts the clock when a paramedic is within the first 20 and frees them in budget', () => {
    const m = new GameModel(base(4));
    expect(m.special.medic!.triggered).toBe(true);
    expect(m.movesLeft('medic')).toBe(2);
    expect(m.tap(1).ok).toBe(true); // reds board, mini leaves; medics now at the front
    expect(m.movesLeft('medic')).toBe(1);
    expect(m.tap(0).ok).toBe(true); // ambulance fills and leaves
    expect(m.special.medic!.freed).toBe(true);
    expect(m.movesLeft('medic')).toBe(-1);
    expect(m.tap(2).ok).toBe(true);
    expect(m.status).toBe('won');
  });

  it('loses when the move budget runs out', () => {
    const m = new GameModel(base(4));
    m.tap(1);
    m.tap(2); // second red mini: medics still waiting after 2 moves
    expect(m.status).toBe('lost');
    expect(m.lostReason).toBe('medic');
  });

  it('only triggers inside the window', () => {
    const l = base(4);
    const far: LevelDef = { ...l, queue: [...Array(8).fill(0), ...Array(6).fill(MED)], vehicles: l.vehicles };
    // pad the front so the paramedics start beyond place 20
    far.queue = [...Array(8).fill(0), ...Array(6).fill(MED)];
    const m = new GameModel(far);
    expect(m.special.medic!.triggered).toBe(true); // index 8 < 20
    const l2: LevelDef = {
      ...l,
      vehicles: [
        ...l.vehicles,
        { id: 3, kind: 'city', color: 0, x: 5.5, y: 1.5, dir: 2 },
        { id: 4, kind: 'city', color: 0, x: 2.5, y: 1.5, dir: 2 },
      ],
      queue: [...Array(24).fill(0), ...Array(6).fill(MED)],
    };
    expect(validateLevel(l2)).toEqual([]);
    const m2 = new GameModel(l2);
    expect(m2.special.medic!.triggered).toBe(false);
  });

  it('fire uses real time in play and a move budget for solvers', () => {
    const l: LevelDef = {
      ...base(4),
      vehicles: [{ ...base(4).vehicles[0], kind: 'fire', color: FIRE, y: 3.5 }, base(4).vehicles[1], base(4).vehicles[2]],
      queue: [0, 0, 0, 0, ...Array(8).fill(FIRE), 0, 0, 0, 0],
      specials: { fire: { color: FIRE, seconds: 20, moves: 1 } },
    };
    expect(validateLevel(l)).toEqual([]);
    const live = new GameModel(l);
    live.tap(1);
    live.tap(2);
    expect(live.status).toBe('playing'); // no move budget in live play
    live.fireTimeout();
    expect(live.status).toBe('lost');
    expect(live.lostReason).toBe('fire');
    const solver = new GameModel(l, { fireByMoves: true });
    solver.tap(1);
    expect(solver.status).toBe('lost');
    expect(solver.lostReason).toBe('fire');
    expect(checkSolution(l, [0, 1, 2]).won).toBe(false); // fire engine first: reds block the front
  });

  it('emergency vehicles must carry their own colour', () => {
    const l = base(4);
    const bad: LevelDef = { ...l, vehicles: [{ ...l.vehicles[0], color: 0 }, l.vehicles[1], { ...l.vehicles[2], color: MED }] };
    expect(validateLevel(bad).join(' ')).toMatch(/ambulance/);
  });
});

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
      // vehicle 0 nose at y = 4 - 0.725 = 3.275; vehicle 1 bottom edge at 1 + 0.39 = 1.39
      expect(r.dist).toBeCloseTo(3.275 - 1.39, 5);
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

import { describe, expect, it } from 'vitest';
import { GameModel } from '../src/core/model';
import { validateLevel, checkSolution } from '../src/core/validate';
import { packLevel, unpackLevel } from '../src/core/codec';
import { FIRE_COLOR, MEDIC_COLOR } from '../src/core/palette';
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
      // vehicle 0 nose at y = 4 - 1.6/2 = 3.2; vehicle 1 bottom edge at 1 + 0.76/2 = 1.38
      expect(r.dist).toBeCloseTo(3.2 - 1.38, 5);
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
  const MED = MEDIC_COLOR;
  const FIRE = FIRE_COLOR;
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
    expect(m.runs[0].triggered).toBe(true);
    expect(m.movesLeft('medic')).toBe(2);
    expect(m.tap(1).ok).toBe(true); // reds board, mini leaves; medics now at the front
    expect(m.movesLeft('medic')).toBe(1);
    expect(m.tap(0).ok).toBe(true); // ambulance fills and leaves
    expect(m.runs[0].freed).toBe(true);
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
    expect(m.runs[0].triggered).toBe(true); // index 8 < 20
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
    expect(m2.runs[0].triggered).toBe(false);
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


describe('v3: key/lock pairs', () => {
  const l: LevelDef = {
    id: 'KL',
    lotW: 7,
    lotH: 6,
    bays: 3,
    lockedBays: 1,
    colors: 2,
    vehicles: [
      { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0, key: 0 },
      { id: 1, kind: 'mini', color: 1, x: 3, y: 4, dir: 0, lock: 0 },
      { id: 2, kind: 'mini', color: 0, x: 5, y: 4, dir: 0 },
    ],
    queue: [0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0],
  };
  it('validates', () => expect(validateLevel(l)).toEqual([]));
  it('lock is hidden and immovable until its key leaves', () => {
    const m = new GameModel(l);
    expect(m.revealed[1]).toBe(0);
    const r = m.tap(1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('locked');
    expect(m.tap(0).ok).toBe(true);
    const ev = m.drain();
    expect(ev.some((e) => e.t === 'unlockPair' && e.lock === 1)).toBe(true);
    expect(ev.some((e) => e.t === 'reveal' && e.id === 1)).toBe(true);
    expect(m.tap(1).ok).toBe(true);
    expect(m.tap(2).ok).toBe(true);
    expect(m.status).toBe('won');
  });
});

describe('v3: car parks', () => {
  // Car park at the top-left with its exit facing south; two buses inside.
  const l: LevelDef = {
    id: 'CP',
    lotW: 7,
    lotH: 7,
    bays: 3,
    lockedBays: 1,
    colors: 2,
    carParks: [{ x: 1, y: 1, w: 1.5, h: 1.5, dir: 4, slots: [0, 1] }],
    vehicles: [
      { id: 0, kind: 'mini', color: 0, x: 1, y: 2.75, dir: 4, park: 0 },
      { id: 1, kind: 'midi', color: 1, x: 1, y: 2.75, dir: 4, park: 0 },
      { id: 2, kind: 'mini', color: 0, x: 5, y: 4, dir: 0 },
    ],
    queue: [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0],
  };
  it('validates', () => expect(validateLevel(l)).toEqual([]));
  it('releases hidden vehicles one at a time', () => {
    const m = new GameModel(l);
    expect(m.state[1]).toBe(3); // ST_INSIDE
    expect(m.revealed[1]).toBe(0);
    expect(m.isMovable(1)).toBe(false);
    expect(m.tap(0).ok).toBe(true);
    const ev = m.drain();
    expect(ev.some((e) => e.t === 'emerge' && e.id === 1)).toBe(true);
    expect(m.state[1]).toBe(0);
    expect(m.revealed[1]).toBe(1);
    expect(m.tap(1).ok).toBe(true);
    expect(m.tap(2).ok).toBe(true);
    expect(m.status).toBe('won');
  });
  it('round-trips through the codec', () => {
    const u = unpackLevel(JSON.parse(JSON.stringify(packLevel(l))));
    expect(u).toEqual(l);
  });
});

describe('v3: multi-line', () => {
  const base: LevelDef = {
    id: 'ML',
    lotW: 7,
    lotH: 6,
    bays: 2,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0 },
      { id: 1, kind: 'mini', color: 1, x: 3, y: 4, dir: 0 },
      { id: 2, kind: 'mini', color: 2, x: 5, y: 4, dir: 0 },
    ],
    queue: [],
    lines: { mode: 'free', switchEvery: 10, queues: [[0, 0, 1, 1], [1, 1, 0, 0], [2, 2, 2, 2]] },
  };
  it('free mode: any line front can board', () => {
    expect(validateLevel(base)).toEqual([]);
    const m = new GameModel(base);
    expect(m.tap(1).ok).toBe(true); // blue: line 1 fronts (1,1) board, line 0 is red-front
    expect(m.lqi).toEqual([0, 2, 0]);
    expect(m.tap(0).ok).toBe(true); // red: line 0 (0,0) + line 1 (0,0) -> red full; then blues from line 0
    expect(m.lqi).toEqual([4, 4, 0]);
    expect(m.tap(2).ok).toBe(true);
    expect(m.status).toBe('won');
    expect(unpackLevel(JSON.parse(JSON.stringify(packLevel(base))))).toEqual(base);
  });
  it('lights mode: only the green line boards, switching every N', () => {
    const l: LevelDef = { ...base, bays: 3, lines: { mode: 'lights', switchEvery: 2, queues: [[0, 0, 1, 1], [1, 1, 0, 0], [2, 2, 2, 2]] } };
    const m = new GameModel(l);
    expect(m.tap(1).ok).toBe(true); // green line 0 front is red: nothing boards
    expect(m.lqi).toEqual([0, 0, 0]);
    expect(m.tap(0).ok).toBe(true); // reds from line 0 (2) -> light to line 1: blues (2) -> line 2 needs yellow
    expect(m.lqi).toEqual([2, 2, 0]);
    expect(m.activeLine).toBe(2);
    expect(m.tap(2).ok).toBe(true); // line 2: 2 boards -> light to line 0 (blue x2 -> blue full) -> line 1 reds -> red full -> line 2 rest
    expect(m.status).toBe('won');
  });
});

describe('v3: emergency spacing', () => {
  it('needs 20 ordinary passengers between emergency groups', () => {
    const MED = MEDIC_COLOR;
    const l: LevelDef = {
      id: 'SP',
      lotW: 9,
      lotH: 9,
      bays: 3,
      lockedBays: 1,
      colors: 1,
      vehicles: [
        { id: 0, kind: 'ambulance', color: MED, x: 1, y: 6, dir: 0 },
        { id: 1, kind: 'ambulance', color: MED, x: 3, y: 6, dir: 0 },
        { id: 2, kind: 'city', color: 0, x: 5, y: 6, dir: 0 },
        { id: 3, kind: 'city', color: 0, x: 7, y: 6, dir: 0 },
      ],
      queue: [...Array(6).fill(MED), ...Array(10).fill(0), ...Array(6).fill(MED), ...Array(6).fill(0)],
      specials: { medic: { color: MED, moves: 4 } },
    };
    expect(validateLevel(l).join(' ')).toMatch(/only 10 apart/);
    const ok: LevelDef = {
      ...l,
      vehicles: [...l.vehicles, { id: 4, kind: 'city', color: 0, x: 8.5, y: 6, dir: 0 }],
      queue: [...Array(6).fill(MED), ...Array(20).fill(0), ...Array(6).fill(MED), ...Array(4).fill(0)],
    };
    expect(validateLevel(ok).filter((e) => /apart/.test(e))).toEqual([]);
    const m = new GameModel(ok);
    expect(m.runs.length).toBe(2);
  });
});

describe('v3 review regressions', () => {
  it('Sort keeps emergency groups (and their indices) intact', () => {
    const F = FIRE_COLOR;
    const l: LevelDef = {
      id: 'S', lotW: 15, lotH: 15, bays: 4, lockedBays: 1, colors: 2,
      vehicles: [
        { id: 0, kind: 'fire', color: F, x: 1, y: 12, dir: 0 },
        { id: 1, kind: 'fire', color: F, x: 3, y: 12, dir: 0 },
        { id: 2, kind: 'mini', color: 0, x: 5, y: 12, dir: 0 },
        { id: 3, kind: 'mini', color: 0, x: 7, y: 12, dir: 0 },
        { id: 4, kind: 'mini', color: 1, x: 9, y: 12, dir: 0 },
      ],
      queue: [...Array(16).fill(F), 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0],
      specials: { fire: { color: F, seconds: 20, moves: 6 } },
    };
    const m = new GameModel(l);
    m.tap(0);
    m.tap(2);
    expect(m.runs.length).toBe(1);
    expect(m.runs[0].triggered).toBe(true);
    expect(m.sortLine()).toBe(true);
    expect(m.runs.length).toBe(1);
    expect(m.runs[0].triggered).toBe(true);
    expect(m.runs[0].freed).toBe(false);
    expect(m.runs[0].end).toBeGreaterThanOrEqual(19);
  });

  it('lights-mode Sort serves the green line first', () => {
    const Y = 3, G = 2, R = 0, P = 4, W = 5, B = 1;
    const l: LevelDef = {
      id: 'LS', lotW: 15, lotH: 15, bays: 2, lockedBays: 1, colors: 6,
      vehicles: [
        { id: 0, kind: 'mini', color: Y, x: 1, y: 12, dir: 0 },
        { id: 1, kind: 'mini', color: G, x: 3, y: 12, dir: 0 },
        { id: 2, kind: 'mini', color: R, x: 5, y: 12, dir: 0 },
        { id: 3, kind: 'mini', color: P, x: 7, y: 12, dir: 0 },
        { id: 4, kind: 'mini', color: W, x: 9, y: 12, dir: 0 },
        { id: 5, kind: 'mini', color: B, x: 11, y: 12, dir: 0 },
        { id: 6, kind: 'mini', color: R, x: 13, y: 12, dir: 0 },
      ],
      queue: [],
      lines: { mode: 'lights', switchEvery: 4, queues: [[Y, Y, Y, Y, P, P, P, P], [G, G, G, G, W, R, R, R, R, W, W, W], [B, R, R, R, R, B, B, B]] },
    };
    const m = new GameModel(l);
    for (const t of [0, 1, 2, 3]) m.tap(t);
    expect(m.status).toBe('lost');
    const c = m.clone();
    expect(c.sortLine()).toBe(true);
    expect(c.status).toBe('playing');
  });

  it('an unlocked padlock bus shows its colour even if it was also flagged mystery', () => {
    const l: LevelDef = {
      id: 'LM', lotW: 7, lotH: 7, bays: 3, lockedBays: 1, colors: 3,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 5, y: 4, dir: 0, key: 0 },
        { id: 1, kind: 'mini', color: 1, x: 1, y: 5, dir: 0, lock: 0, mystery: true },
        { id: 2, kind: 'mini', color: 2, x: 1, y: 2.75, dir: 0 },
      ],
      queue: [0, 0, 0, 0, 2, 2, 2, 2, 1, 1, 1, 1],
    };
    const m = new GameModel(l);
    expect(m.revealed[1]).toBe(0);
    m.tap(0);
    expect(m.revealed[1]).toBe(1);
  });

  it('validateLevel rejects a vehicle pointing at a car park that does not list it', () => {
    const l: LevelDef = {
      id: 'PK', lotW: 7, lotH: 7, bays: 3, lockedBays: 1, colors: 1,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0, park: 0 },
        { id: 1, kind: 'mini', color: 0, x: 4, y: 4, dir: 0 },
      ],
      queue: Array(8).fill(0),
    };
    expect(validateLevel(l).some((e) => e.includes('park'))).toBe(true);
  });
});

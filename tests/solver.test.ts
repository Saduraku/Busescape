import { describe, expect, it } from 'vitest';
import { GameModel, ST_INSIDE, ST_LOT, type LostReason } from '../src/core/model';
import { FIRE_COLOR, MEDIC_COLOR } from '../src/core/palette';
import { Rng } from '../src/core/rng';
import { checkSolution, validateLevel } from '../src/core/validate';
import { KIND_SPECS } from '../src/core/vehicles';
import type { CarParkDef, Dir, LevelDef, VehicleDef, VehicleKind } from '../src/core/types';
import {
  classifyMoves,
  countSolutions,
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
  MODE_LIGHTS,
  RUN_FIRE,
  RUN_MEDIC,
  solutionFreedom,
  solve,
  solveFast,
  winningMoves,
} from '../src/gen/solver';
import { estimateDifficulty, estimateLevelDifficulty } from '../src/gen/difficulty';

// ───────────────────────────── fixtures ─────────────────────────────

interface FixOpts {
  mode?: 'single' | 'free' | 'lights';
  switchEvery?: number;
  cols?: number;
  perCol?: number;
  colors?: number;
  bays?: number;
  lockedBays?: number;
  carPark?: number;
  keys?: number;
  medic?: number;
  fire?: number;
  /** Slack added to the reference line's emergency needs (negative = probably unwinnable). */
  slack?: number;
  /** Bays the reference line may use at once (lines get harder with more). */
  conc?: number;
  /** Fully shuffled lines instead of a line derived from a dispatch order. */
  shuffled?: boolean;
  double?: boolean;
  bands?: boolean;
}

const KINDS: VehicleKind[] = ['mini', 'midi', 'city', 'double'];

/**
 * A random valid level: columns of buses facing north or south, an east-facing row across
 * the top and a west-facing row along the bottom (they block the columns), optionally a car
 * park at the top of column 0, key/lock pairs and emergency vehicles. The line is dealt
 * from a random dispatch order using `conc` bays (or shuffled). Retries until valid.
 */
function fixture(seed: number, o: FixOpts = {}): LevelDef {
  const rng = new Rng(seed);
  for (let attempt = 0; attempt < 400; attempt++) {
    const l = tryFixture(rng, o, seed);
    if (l && validateLevel(l).length === 0) return l;
  }
  throw new Error(`no valid fixture for seed ${seed} ${JSON.stringify(o)}`);
}

function tryFixture(rng: Rng, o: FixOpts, seed: number): LevelDef | null {
  const cols = o.cols ?? 4;
  const perCol = o.perCol ?? 2;
  const ncol = o.colors ?? 3;
  const lotW = cols + 2;
  const lotH = 4 + perCol * 2.8;
  const vehicles: VehicleDef[] = [];
  const kinds = o.double ? KINDS : KINDS.slice(0, 3);
  const add = (kind: VehicleKind, x: number, y: number, dir: Dir, extra: Partial<VehicleDef> = {}) => {
    vehicles.push({ id: vehicles.length, kind, color: 0, x, y, dir, ...extra });
  };
  const carParks: CarParkDef[] = [];
  const parkN = o.carPark ?? 0;
  if (parkN > 0) {
    const cp: CarParkDef = { x: 1.5, y: 1.0, w: 1.0, h: 1.6, dir: 4, slots: [] };
    for (let k = 0; k < parkN; k++) {
      const kind = rng.pick(kinds);
      const len = KIND_SPECS[kind].length;
      cp.slots.push(vehicles.length);
      add(kind, 1.5, 1.9 + len / 2, 4, { park: 0 });
    }
    carParks.push(cp);
  }
  const yTop = 2.0;
  const yBot = lotH - 2.0;
  for (let c = 0; c < cols; c++) {
    const x = 1.5 + c;
    const south = c === 0 && parkN > 0 ? true : rng.chance(0.5);
    let y0 = c === 0 && parkN > 0 ? 1.9 + 2.6 + 0.2 : yTop;
    const want = rng.int(1, perCol);
    for (let k = 0; k < want; k++) {
      const kind = rng.pick(kinds);
      const len = KIND_SPECS[kind].length;
      if (y0 + len > yBot) break;
      add(kind, x, y0 + len / 2, south ? 4 : 0);
      y0 += len + rng.range(0.15, 0.6);
    }
  }
  if (o.bands ?? true) {
    // Top row (east-facing) and bottom row (west-facing).
    let x0 = parkN > 0 ? 2.1 : 0.1;
    while (rng.chance(0.6)) {
      const kind = rng.pick(KINDS.slice(0, 2));
      const len = KIND_SPECS[kind].length;
      if (x0 + len > lotW - 0.1) break;
      add(kind, x0 + len / 2, 1.0, 2);
      x0 += len + rng.range(0.3, 1.5);
    }
    x0 = 0.1;
    while (rng.chance(0.6)) {
      const kind = rng.pick(KINDS.slice(0, 2));
      const len = KIND_SPECS[kind].length;
      if (x0 + len > lotW - 0.1) break;
      add(kind, x0 + len / 2, lotH - 1.0, 6);
      x0 += len + rng.range(0.3, 1.5);
    }
  }
  const n = vehicles.length;
  if (n < 2) return null;
  // Emergency vehicles (midi -> ambulance, city -> fire engine), then colours.
  const ids = rng.shuffle([...Array(n).keys()]);
  let amb = o.medic ?? 0;
  let fire = o.fire ?? 0;
  for (const i of ids) {
    const v = vehicles[i];
    if (v.park !== undefined) continue;
    if (amb > 0 && v.kind === 'midi') {
      v.kind = 'ambulance';
      v.color = MEDIC_COLOR;
      amb--;
    } else if (fire > 0 && v.kind === 'city') {
      v.kind = 'fire';
      v.color = FIRE_COLOR;
      fire--;
    }
  }
  if (amb > 0 || fire > 0) return null;
  for (const v of vehicles) if (v.kind !== 'ambulance' && v.kind !== 'fire') v.color = rng.int(0, ncol - 1);
  // Key/lock pairs between lot buses (locks never start in a car park).
  for (let p = 0; p < (o.keys ?? 0); p++) {
    const free = vehicles.filter((v) => v.key === undefined && v.lock === undefined);
    if (free.length < 2) return null;
    const key = rng.pick(free);
    const lock = rng.pick(free.filter((v) => v !== key && v.park === undefined));
    if (!lock) return null;
    key.key = p;
    lock.lock = p;
  }
  const level: LevelDef = {
    id: `FX${seed}`,
    lotW,
    lotH,
    bays: o.bays ?? 3,
    lockedBays: o.lockedBays ?? 1,
    colors: ncol,
    vehicles,
    queue: [],
    carParks: carParks.length ? carParks : undefined,
  };
  // Dispatch order respecting blockers, keys and car park order.
  const probe = new GameModel({ ...level, queue: vehicles.flatMap((v) => Array(KIND_SPECS[v.kind].seats).fill(v.color)) }, { events: false });
  const st = probe.st;
  const removed = new Uint8Array(n);
  const order: number[] = [];
  while (order.length < n) {
    const avail: number[] = [];
    for (let i = 0; i < n; i++) {
      if (removed[i]) continue;
      if (st.blockers[i].some((j) => !removed[j])) continue;
      if (st.lockPair[i] >= 0 && !removed[st.keyOf[st.lockPair[i]]]) continue;
      if (st.parkOf[i] >= 0) {
        const slots = st.parks[st.parkOf[i]];
        const k = slots.indexOf(i);
        if (k > 0 && !removed[slots[k - 1]]) continue;
      }
      avail.push(i);
    }
    if (!avail.length) return null;
    const v = rng.pick(avail);
    removed[v] = 1;
    order.push(v);
  }
  // Deal passengers from the order with up to `conc` buses boarding at once.
  const conc = o.conc ?? 2;
  let queue: number[] = [];
  const open: { c: number; left: number; em: boolean }[] = [];
  let next = 0;
  while (next < n || open.length) {
    while (next < n && open.length < conc) {
      const v = vehicles[order[next++]];
      open.push({ c: v.color, left: KIND_SPECS[v.kind].seats, em: v.color >= 12 });
    }
    const emi = open.findIndex((e) => e.em);
    const k = emi >= 0 ? emi : rng.int(0, open.length - 1);
    const e = open[k];
    const take = e.em ? e.left : Math.min(e.left, rng.int(1, 3));
    for (let t = 0; t < take; t++) queue.push(e.c);
    e.left -= take;
    if (e.left === 0) open.splice(k, 1);
  }
  if (o.shuffled) {
    // Shuffle ordinary passengers only, keeping emergency groups where they are.
    const ord = queue.filter((c) => c < 12);
    rng.shuffle(ord);
    let j = 0;
    queue = queue.map((c) => (c < 12 ? ord[j++] : c));
  }
  const mode = o.mode ?? 'single';
  if (mode === 'lights' && !o.shuffled) {
    // Deal on the light's schedule, so the lights boarding order is the dealt order.
    const sw = o.switchEvery ?? ((o.medic ?? 0) + (o.fire ?? 0) > 0 ? rng.pick([8, 12, 16]) : rng.int(3, 8));
    const lines: number[][] = [[], [], []];
    for (let j = 0; j * sw < queue.length; j++) lines[j % 3].push(...queue.slice(j * sw, (j + 1) * sw));
    level.lines = { mode, switchEvery: sw, queues: lines };
  } else if (mode !== 'single') {
    // Cut the line into chunks (emergency groups stay whole) dealt to three lines.
    const lines: number[][] = [[], [], []];
    let i = 0;
    while (i < queue.length) {
      let j = i;
      if (queue[i] >= 12) while (j + 1 < queue.length && queue[j + 1] === queue[i]) j++;
      else j = Math.min(queue.length - 1, i + rng.int(0, 4));
      while (j + 1 < queue.length && queue[j + 1] >= 12 && queue[j] >= 12 && queue[j + 1] === queue[j]) j++;
      if (queue[i] < 12) while (j > i && queue[j] >= 12) j--;
      lines[rng.int(0, 2)].push(...queue.slice(i, j + 1));
      i = j + 1;
    }
    level.lines = { mode, switchEvery: o.switchEvery ?? rng.int(2, 6), queues: lines };
  } else level.queue = queue;
  // Emergency budgets: what the reference order needs, plus slack.
  if ((o.medic ?? 0) > 0 || (o.fire ?? 0) > 0) {
    level.specials = {};
    if (o.medic) level.specials.medic = { color: MEDIC_COLOR, moves: 99 };
    if (o.fire) level.specials.fire = { color: FIRE_COLOR, seconds: 20, moves: 99 };
    const m = new GameModel(level, { events: false, fireByMoves: true });
    const needed = { medic: 1, fire: 1 };
    for (const id of order) {
      if (m.status !== 'playing') break;
      m.tap(id);
      for (const r of m.runs) if (r.triggered) needed[r.kind] = Math.max(needed[r.kind], (r.freed ? 0 : 1) + m.moves - r.at);
    }
    const slack = o.slack ?? 2;
    if (level.specials.medic) level.specials.medic.moves = Math.max(1, needed.medic + slack);
    if (level.specials.fire) level.specials.fire.moves = Math.max(1, needed.fire + slack);
  }
  // Keep the reference order as the known solution when it wins.
  if (checkSolution(level, order).won) level.meta = { solution: order };
  return level;
}

/** Every way the fixtures exercise the rules. */
const FIX_KINDS: FixOpts[] = [
  { mode: 'single' },
  { mode: 'single', bays: 2, lockedBays: 2, shuffled: true },
  { mode: 'free', cols: 5 },
  { mode: 'free', cols: 5, shuffled: true, bays: 2 },
  { mode: 'lights', cols: 5 },
  { mode: 'lights', cols: 5, shuffled: true, switchEvery: 3 },
  { mode: 'single', carPark: 3, cols: 5 },
  { mode: 'lights', carPark: 2, cols: 5, keys: 1 },
  { mode: 'single', keys: 2, cols: 5 },
  { mode: 'free', keys: 1, carPark: 2, cols: 5 },
  { mode: 'single', medic: 1, cols: 6, perCol: 3, slack: 0 },
  { mode: 'single', medic: 1, fire: 1, cols: 7, perCol: 3, colors: 3, slack: 1, conc: 3 },
  { mode: 'free', medic: 1, fire: 1, cols: 7, perCol: 3, slack: 0 },
  { mode: 'lights', medic: 1, cols: 7, perCol: 3, slack: 1 },
  { mode: 'single', medic: 2, cols: 8, perCol: 3, slack: -1, double: true },
  { mode: 'single', fire: 1, carPark: 2, keys: 1, cols: 7, perCol: 3, slack: 0 },
];

function crossLevels(): LevelDef[] {
  const out: LevelDef[] = [];
  FIX_KINDS.forEach((o, k) => {
    for (let s = 0; s < 3; s++) out.push(fixture(1000 + k * 37 + s, o));
  });
  return out;
}

const LOST: Record<LostReason, number> = { bays: LOST_BAYS, stuck: LOST_STUCK, fire: LOST_FIRE, medic: LOST_MEDIC };

function sameState(m: GameModel, g: FastGame): void {
  const status = m.status === 'won' ? FG_WON : m.status === 'lost' ? FG_LOST : FG_PLAYING;
  expect(g.status).toBe(status);
  expect(g.lost).toBe(m.lostReason ? LOST[m.lostReason] : LOST_NONE);
  expect(Array.from(g.lqi)).toEqual(m.lqi);
  expect(g.activeLine).toBe(m.activeLine);
  expect(g.sinceSwitch).toBe(m.sinceSwitch);
  expect(g.departed).toBe(m.departed);
  expect(g.moves).toBe(m.moves);
  expect(g.inLot).toBe(m.inLot);
  expect(g.paxLeft).toBe(m.remainingPassengers);
  expect(Array.from(g.state)).toEqual(Array.from(m.state));
  expect(Array.from(g.boarded)).toEqual(Array.from(m.boarded));
  expect(g.openBays).toBe(m.openBayCount());
  expect(g.s.nruns).toBe(m.runs.length);
  m.runs.forEach((r, k) => {
    expect(!!g.runTrig[k]).toBe(r.triggered);
    expect(!!g.runFreed[k]).toBe(r.freed);
    if (r.triggered) expect(g.runAt[k]).toBe(r.at);
  });
  if (m.fireByMoves || !m.runs.some((r) => r.kind === 'fire')) {
    expect(g.movesLeft(RUN_MEDIC)).toBe(m.movesLeft('medic'));
    expect(g.movesLeft(RUN_FIRE)).toBe(m.movesLeft('fire'));
  }
  const tap: number[] = [];
  g.tappable(tap);
  expect(tap).toEqual(m.tappable());
  if (g.s.mode === MODE_LIGHTS) {
    // The precomputed lights boarding order: exactly its first nextRank() places have boarded.
    const cur = g.nextRank();
    for (let l = 0; l < g.s.nlines; l++) {
      if (m.lqi[l] > 0) expect(g.s.vrank[l][m.lqi[l] - 1]).toBeLessThan(cur);
      if (m.lqi[l] < m.lines[l].length) expect(g.s.vrank[l][m.lqi[l]]).toBeGreaterThanOrEqual(cur);
    }
  }
  // Bay order (boarding priority) must match the model's dispatch order.
  const inBay: number[] = [];
  for (let b = 0; b < m.bays.length; b++) if (m.bays[b] >= 0) inBay.push(m.bays[b]);
  inBay.sort((a, b) => m.seq[a] - m.seq[b]);
  expect(Array.from(g.bay.slice(0, g.nbay))).toEqual(inBay);
}

// ───────────────────────────── brute force reference ─────────────────────────────

/** Every winning tap sequence from m (exhaustive, no memo). */
function bruteCount(m: GameModel): number {
  if (m.status === 'won') return 1;
  if (m.status !== 'playing') return 0;
  let total = 0;
  for (const id of m.tappable()) {
    const c = m.clone();
    c.tap(id);
    total += bruteCount(c);
  }
  return total;
}

function tinyLevels(): LevelDef[] {
  const out: LevelDef[] = [];
  const kinds: FixOpts[] = [
    { mode: 'single', cols: 3, perCol: 2, bays: 2, shuffled: true, bands: true },
    { mode: 'single', cols: 3, perCol: 2, bays: 2, conc: 2 },
    { mode: 'free', cols: 3, perCol: 2, bays: 2, shuffled: true },
    { mode: 'lights', cols: 3, perCol: 2, bays: 2, shuffled: true, switchEvery: 2 },
    { mode: 'lights', cols: 3, perCol: 2, bays: 3, conc: 3, switchEvery: 3 },
    { mode: 'single', cols: 3, perCol: 1, carPark: 2, bays: 2, shuffled: true },
    { mode: 'free', cols: 3, perCol: 2, keys: 1, bays: 2, shuffled: true },
    { mode: 'single', cols: 3, perCol: 2, keys: 1, carPark: 2, bays: 3, conc: 3 },
    { mode: 'single', cols: 4, perCol: 2, medic: 1, bays: 3, slack: 0, conc: 3, bands: false },
    { mode: 'free', cols: 4, perCol: 2, fire: 1, medic: 1, bays: 3, slack: -1, conc: 2, bands: false },
  ];
  kinds.forEach((o, k) => {
    for (let s = 0; out.length < (k + 1) * 6 && s < 200; s++) {
      const l = fixture(5000 + k * 101 + s, o);
      if (l.vehicles.length >= 3 && l.vehicles.length <= 7) out.push(l);
    }
  });
  return out;
}

// ───────────────────────────── tests ─────────────────────────────

describe('fixtures', () => {
  it('cover every mechanic and validate', () => {
    const ls = crossLevels();
    for (const l of ls) expect(validateLevel(l)).toEqual([]);
    expect(ls.some((l) => l.lines?.mode === 'free')).toBe(true);
    expect(ls.some((l) => l.lines?.mode === 'lights')).toBe(true);
    expect(ls.some((l) => l.carParks?.length)).toBe(true);
    expect(ls.some((l) => l.vehicles.some((v) => v.lock !== undefined))).toBe(true);
    expect(ls.some((l) => l.specials?.medic && l.lines)).toBe(true);
    expect(ls.some((l) => l.specials?.fire)).toBe(true);
  });
});

describe('FastGame mirrors GameModel v3', () => {
  it('stays identical over thousands of random steps (taps, illegal taps, unlocks, crane, boosters)', () => {
    const rng = new Rng(12345);
    const levels = crossLevels();
    let steps = 0;
    let boosters = 0;
    const seen = { won: 0, lost: 0, emerge: 0, unlock: 0, light: 0 };
    for (let round = 0; round < 1400; round++) {
      const level = levels[round % levels.length];
      const m = new GameModel(level, { events: false, fireByMoves: true });
      let g = FastGame.fromLevel(level);
      sameState(m, g);
      for (let s = 0; s < 60 && m.status !== 'won'; s++) {
        const r = rng.next();
        const inside = m.state.filter((x) => x === ST_INSIDE).length;
        const light = m.activeLine;
        if (m.status === 'lost' && r < 0.5) break;
        if (r < 0.03) {
          const before = m.lockedBayCount();
          m.unlockBay();
          expect(g.unlock()).toBe(before > 0);
        } else if (r < 0.05) {
          if (m.shuffle(rng.u32()).length) boosters++;
          g = FastGame.fromModel(m);
        } else if (r < 0.065) {
          if (m.sortLine()) boosters++;
          g = FastGame.fromModel(m);
        } else if (r < 0.075) {
          const lot: number[] = [];
          for (let i = 0; i < m.st.n; i++) if (m.state[i] === ST_LOT) lot.push(i);
          if (lot.length >= 2 && m.swapColors([[rng.pick(lot), rng.pick(lot)]]).length) boosters++;
          g = FastGame.fromModel(m);
        } else if (r < 0.095) {
          // Crane: any lot vehicle (or an invalid id), also on a lost game.
          const lot: number[] = [];
          for (let i = 0; i < m.st.n; i++) if (m.state[i] === ST_LOT) lot.push(i);
          const id = lot.length && rng.chance(0.9) ? rng.pick(lot) : rng.int(-1, m.st.n);
          expect(g.lift(id)).toBe(m.lift(id).ok);
        } else {
          // Mostly legal taps, sometimes anything (blocked / locked / inside / gone / out of range).
          const legal = m.tappable();
          const id = legal.length && rng.chance(0.85) ? rng.pick(legal) : rng.int(-1, m.st.n);
          expect(g.tap(id)).toBe(m.tap(id).ok);
        }
        sameState(m, g);
        if (m.state.filter((x) => x === ST_INSIDE).length < inside) seen.emerge++;
        if (m.activeLine !== light) seen.light++;
        // Rebuilding from the model gives the same state as stepping.
        if (s % 5 === 0) {
          const h = FastGame.fromModel(m);
          expect(h.key()).toBe(g.key());
          expect(h.status).toBe(g.status);
        }
        steps++;
      }
      if (m.status === 'won') seen.won++;
      if (m.status === 'lost') seen.lost++;
    }
    expect(steps).toBeGreaterThan(8000);
    expect(boosters).toBeGreaterThan(50);
    expect(seen.won).toBeGreaterThan(20);
    expect(seen.lost).toBeGreaterThan(50);
    expect(seen.emerge).toBeGreaterThan(20);
    expect(seen.light).toBeGreaterThan(50);
  });

  it('plays the emergency rules identically, budgets and losses included', () => {
    const rng = new Rng(4242);
    const levels = crossLevels().filter((l) => l.specials);
    expect(levels.length).toBeGreaterThanOrEqual(15);
    const tally = { medic: 0, fire: 0, freed: 0, won: 0 };
    // Also with tight budgets (1..3 moves), so clocks run out.
    const tight = (l: LevelDef, k: number): LevelDef => ({
      ...l,
      specials: {
        medic: l.specials!.medic && { ...l.specials!.medic, moves: 1 + (k % 3) },
        fire: l.specials!.fire && { ...l.specials!.fire, moves: 1 + ((k + 1) % 3) },
      },
    });
    const all = [...levels, ...levels.map(tight)];
    for (let round = 0; round < 900; round++) {
      const level = all[round % all.length];
      const m = new GameModel(level, { events: false, fireByMoves: true });
      const g = FastGame.fromLevel(level);
      // Mostly sensible play (front colour first), so the clocks actually start.
      while (m.status === 'playing') {
        const legal = m.tappable();
        if (!legal.length) break;
        const fronts = new Set(m.lines.map((q, l) => q[m.lqi[l]]));
        const front = legal.filter((i) => fronts.has(m.colors[i]));
        const id = front.length && rng.chance(0.75) ? rng.pick(front) : rng.pick(legal);
        expect(g.tap(id)).toBe(m.tap(id).ok);
        sameState(m, g);
      }
      if (m.lostReason === 'medic') tally.medic++;
      if (m.lostReason === 'fire') tally.fire++;
      if (m.status === 'won') tally.won++;
      if (m.runs.some((r) => r.freed)) tally.freed++;
      // A lost clock is final: opening a bay does not revive it.
      if (m.lostReason === 'medic' || m.lostReason === 'fire') {
        m.unlockBay();
        g.unlock();
        sameState(m, g);
        expect(g.status).toBe(FG_LOST);
      }
    }
    expect(tally.medic).toBeGreaterThan(10);
    expect(tally.fire).toBeGreaterThan(5);
    expect(tally.freed).toBeGreaterThan(50);
    expect(tally.won).toBeGreaterThan(10);
  });

  it('without fireByMoves the fire clock has no move limit (live play)', () => {
    const rng = new Rng(99);
    const levels = crossLevels().filter((l) => l.specials?.fire);
    for (let round = 0; round < 150; round++) {
      const level = levels[round % levels.length];
      const m = new GameModel(level, { events: false });
      const g = FastGame.fromModel(m, false);
      while (m.status === 'playing') {
        const legal = m.tappable();
        if (!legal.length) break;
        const id = rng.pick(legal);
        expect(g.tap(id)).toBe(m.tap(id).ok);
        sameState(m, g);
      }
      expect(m.lostReason).not.toBe('fire');
    }
  });

  it('a lock bus whose key is still inside a car park stays hidden and locked', () => {
    const l: LevelDef = {
      id: 'KP',
      lotW: 7,
      lotH: 7,
      bays: 3,
      lockedBays: 0,
      colors: 3,
      carParks: [{ x: 1, y: 1, w: 1.5, h: 1.5, dir: 4, slots: [0, 1] }],
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 1, y: 2.6, dir: 4, park: 0 },
        { id: 1, kind: 'mini', color: 1, x: 1, y: 2.6, dir: 4, park: 0, key: 0 },
        { id: 2, kind: 'mini', color: 2, x: 5, y: 4, dir: 0, lock: 0 },
      ],
      queue: [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2],
    };
    expect(validateLevel(l)).toEqual([]);
    const m = new GameModel(l, { events: false });
    const g = FastGame.fromLevel(l);
    expect(m.revealed[2]).toBe(0);
    expect(g.locked(2)).toBe(true);
    m.tap(0);
    g.tap(0);
    expect(m.revealed[2]).toBe(0); // key is out of the car park but still on the lot
    expect(g.movable(2)).toBe(false);
    m.tap(1);
    g.tap(1);
    expect(m.revealed[2]).toBe(1);
    expect(g.movable(2)).toBe(true);
    sameState(m, g);
  });

  it('keys are equal exactly when model keys are equal (same open bays, no boosters)', () => {
    const rng = new Rng(7);
    for (const level of crossLevels()) {
      const byModel = new Map<string, string>();
      const byFast = new Map<string, string>();
      for (let p = 0; p < 40; p++) {
        const m = new GameModel(level, { events: false, fireByMoves: true });
        const g = FastGame.fromLevel(level);
        while (m.status === 'playing') {
          const legal = m.tappable();
          const id = rng.pick(legal);
          m.tap(id);
          g.tap(id);
          const mk = m.key();
          const fk = g.key();
          if (byModel.has(mk)) expect(byModel.get(mk)).toBe(fk);
          else byModel.set(mk, fk);
          if (byFast.has(fk)) expect(byFast.get(fk)).toBe(mk);
          else byFast.set(fk, mk);
        }
      }
    }
  });

  it('fromModel reads live colours, lines, light and clocks after boosters', () => {
    const rng = new Rng(31);
    let checked = 0;
    for (const level of crossLevels()) {
      for (let p = 0; p < 6; p++) {
        const m = new GameModel(level, { events: false, fireByMoves: true });
        for (let s = 0; s < 3 && m.status === 'playing'; s++) m.tap(rng.pick(m.tappable()));
        if (m.status !== 'playing') continue;
        const sorted = m.sortLine();
        const shuffled = m.shuffle(rng.u32()).length > 0;
        if (!sorted && !shuffled) continue;
        const g = FastGame.fromModel(m);
        sameState(m, g);
        while (m.status === 'playing') {
          const id = rng.pick(m.tappable());
          expect(g.tap(id)).toBe(m.tap(id).ok);
          sameState(m, g);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });
});

describe('search agrees with brute force on tiny levels', () => {
  const tiny = tinyLevels();

  it('has a mix of winnable and unwinnable tiny levels', () => {
    expect(tiny.length).toBeGreaterThanOrEqual(50);
    const counts = tiny.map((l) => bruteCount(new GameModel(l, { events: false, fireByMoves: true })));
    expect(counts.filter((c) => c > 0).length).toBeGreaterThan(15);
    expect(counts.filter((c) => c === 0).length).toBeGreaterThan(8);
  });

  it('solve, countSolutions, winningMoves and hint match exhaustive search', () => {
    for (const level of tiny) {
      const m = new GameModel(level, { events: false, fireByMoves: true });
      const want = bruteCount(m);
      const r = solve(m, { timeMs: 2000 });
      expect(r.status, level.id).toBe(want > 0 ? 'solved' : 'unsolvable');
      if (want > 0) expect(checkSolution(level, r.taps).won).toBe(true);
      const c = countSolutions(m, { cap: 1_000_000, timeMs: 5000 });
      expect(c.exact).toBe(true);
      expect(c.count, level.id).toBe(want);
      const cc = countSolutions(m, { cap: 1_000_000, timeMs: 5000, collapseTwins: true });
      expect(cc.count).toBeLessThanOrEqual(want);
      expect(cc.count > 0).toBe(want > 0);
      // Root moves: winning exactly when the brute force finds a win after them.
      const wins: number[] = [];
      for (const id of m.tappable()) {
        const ch = m.clone();
        ch.tap(id);
        if (bruteCount(ch) > 0) wins.push(id);
      }
      expect(winningMoves(m, 1000).sort((a, b) => a - b)).toEqual(wins);
      const cls = classifyMoves(m, { timeMs: 1000 });
      expect(cls.unknown).toEqual([]);
      expect(cls.winning.length + cls.losing.length).toBe(m.tappable().length);
      if (wins.length && m.status === 'playing') expect(wins).toContain(hint(m, 500));
      // Also from a mid-game position.
      const mid = m.clone();
      if (mid.status === 'playing' && r.taps.length > 1) {
        mid.tap(r.taps[0]);
        expect(countSolutions(mid, { cap: 1_000_000 }).count).toBe(bruteCount(mid));
      }
    }
  });

  it('cap and twins behave as documented', () => {
    // Three identical free red cars and a blue one, one bay: the reds go first in any order.
    const l: LevelDef = {
      id: 'TW',
      lotW: 7,
      lotH: 6,
      bays: 1,
      lockedBays: 0,
      colors: 2,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0 },
        { id: 1, kind: 'mini', color: 0, x: 2.5, y: 4, dir: 0 },
        { id: 2, kind: 'mini', color: 0, x: 4, y: 4, dir: 0 },
        { id: 3, kind: 'mini', color: 1, x: 5.5, y: 4, dir: 0 },
      ],
      queue: [...Array(12).fill(0), 1, 1, 1, 1],
    };
    expect(validateLevel(l)).toEqual([]);
    const m = new GameModel(l, { events: false, fireByMoves: true });
    expect(bruteCount(m)).toBe(6);
    expect(countSolutions(m)).toMatchObject({ count: 6, exact: true });
    expect(countSolutions(m, { collapseTwins: true })).toMatchObject({ count: 1, exact: true });
    expect(countSolutions(m, { cap: 2 })).toMatchObject({ count: 2, exact: false });
    expect(countSolutions(m, { cap: 6 })).toMatchObject({ count: 6, exact: false });
    expect(countSolutions(m, { cap: 7 })).toMatchObject({ count: 6, exact: true });
    // With four bays the blue car can also wait in a bay: it fits in 4 places among the reds.
    const roomy = new GameModel({ ...l, bays: 4 }, { events: false, fireByMoves: true });
    expect(countSolutions(roomy)).toMatchObject({ count: bruteCount(roomy), exact: true });
    expect(countSolutions(roomy, { collapseTwins: true }).count).toBe(4);
  });
});

/** Winning tap sequences from m by exhaustive search memoised on GameModel.key(). */
function refCount(m: GameModel, memo: Map<string, number>): number {
  if (m.status === 'won') return 1;
  if (m.status !== 'playing') return 0;
  const k = m.key();
  const hit = memo.get(k);
  if (hit !== undefined) return hit;
  let t = 0;
  for (const id of m.tappable()) {
    const c = m.clone();
    c.tap(id);
    t += refCount(c, memo);
  }
  memo.set(k, t);
  return t;
}

describe('search agrees with a memoised exhaustive search on medium levels', () => {
  it('solve status and exact solution counts match for every mechanic', () => {
    let winnable = 0;
    let dead = 0;
    FIX_KINDS.forEach((o, k) => {
      for (let s = 0; s < 4; s++) {
        const l = fixture(30000 + 17 * k + s, { ...o, cols: 5, perCol: 2, colors: 3 });
        if (l.vehicles.length > 12) continue;
        const m = new GameModel(l, { events: false, fireByMoves: true });
        const want = refCount(m, new Map());
        const r = solve(m, { timeMs: 5000, maxNodes: 2_000_000 });
        expect(r.status, l.id).toBe(want > 0 ? 'solved' : 'unsolvable');
        if (want > 0) expect(checkSolution(l, r.taps).won).toBe(true);
        expect(countSolutions(m, { cap: 1e12, timeMs: 5000 }), l.id).toMatchObject({ count: want, exact: true });
        if (want > 0) winnable++;
        else dead++;
      }
    });
    expect(winnable).toBeGreaterThan(25);
    expect(dead).toBeGreaterThan(5);
  });
});

describe('fire clock in live play', () => {
  it('solve prefers the move budget but accepts a slower win; fireByMoves forbids it', () => {
    let checked = 0;
    for (let seed = 0; seed < 60 && checked < 3; seed++) {
      const base = fixture(1200 + seed, { cols: 7, perCol: 3, fire: 1, slack: 2 });
      if (!base.meta?.solution) continue;
      const l: LevelDef = { ...base, specials: { fire: { ...base.specials!.fire!, moves: 1 } } };
      const strict = new GameModel(l, { events: false, fireByMoves: true });
      if (solve(strict, { timeMs: 1000 }).status !== 'unsolvable') continue;
      const live = new GameModel(l, { events: false });
      const r = solve(live, { timeMs: 1000 });
      expect(r.status).toBe('solved');
      for (const id of r.taps) expect(live.tap(id).ok).toBe(true);
      expect(live.status).toBe('won');
      // hint in live play still points along a winning line.
      const again = new GameModel(l, { events: false });
      for (let k = 0; k < 80 && again.status === 'playing'; k++) expect(again.tap(hint(again, 200)).ok).toBe(true);
      expect(again.status).toBe('won');
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('solve on bigger levels', () => {
  it('finds winning lines for generated depots of every kind', () => {
    let known = 0;
    for (let s = 0; s < 3; s++) {
      FIX_KINDS.forEach((o, k) => {
        const l = fixture(9000 + 50 * s + k, { ...o, cols: 11, perCol: 4, colors: 7, conc: 3, bays: 4, double: true });
        const r = solve(new GameModel(l, { events: false, fireByMoves: true }), { timeMs: l.meta?.solution ? 1000 : 300, maxNodes: 400_000 });
        if (r.status === 'solved') expect(checkSolution(l, r.taps).won).toBe(true);
        if (l.meta?.solution) {
          // Winnable by construction: the solver must find a line.
          expect(r.status, l.id).toBe('solved');
          known++;
        }
      });
    }
    expect(known).toBeGreaterThanOrEqual(25);
  });

  it('proves dead positions unsolvable quickly', () => {
    let found = 0;
    for (let seed = 0; seed < 30 && found < 4; seed++) {
      const l = fixture(70 + seed, { cols: 8, perCol: 3, bays: 3, colors: 5, conc: 3 });
      const m = new GameModel(l, { events: false, fireByMoves: true });
      const cls = classifyMoves(m, { timeMs: 500 });
      if (!cls.losing.length) continue;
      m.tap(cls.losing[0]);
      if (m.status !== 'playing') continue;
      const r = solve(m, { timeMs: 2000 });
      expect(r.status).toBe('unsolvable');
      expect(r.nodes).toBeLessThan(200_000);
      found++;
    }
    expect(found).toBeGreaterThanOrEqual(2);
  });

  it('handles finished games, budgets and does not modify the model', () => {
    const l = fixture(4, { cols: 6, perCol: 3 });
    const m = new GameModel(l, { events: false, fireByMoves: true });
    const key = m.key();
    const r = solve(m, { timeMs: 1000 });
    expect(m.key()).toBe(key);
    expect(m.actions.length).toBe(0);
    expect(r.status).toBe('solved');
    for (const id of r.taps) m.tap(id);
    expect(m.status).toBe('won');
    expect(solve(m)).toMatchObject({ status: 'solved', taps: [] });
    const g = FastGame.fromLevel(l);
    expect(solveFast(g, { maxNodes: 1 }).status).not.toBe('unsolvable');
  });
});

describe('hint', () => {
  it('returns -1 when the game is over and a winning tap otherwise', () => {
    const l = fixture(11, { cols: 6, perCol: 3, mode: 'free' });
    const m = new GameModel(l, { events: false });
    for (let k = 0; k < 40 && m.status === 'playing'; k++) {
      const id = hint(m, 300);
      expect(id).toBeGreaterThanOrEqual(0);
      expect(m.tap(id).ok).toBe(true);
    }
    expect(m.status).toBe('won');
    expect(hint(m)).toBe(-1);
  });

  it('when lost without help, points along a line that wins after opening a locked bay', () => {
    let found = 0;
    for (let seed = 0; seed < 200 && found < 2; seed++) {
      const l = fixture(300 + seed, { cols: 5, perCol: 2, bays: 2, lockedBays: 1, conc: 3, colors: 4 });
      const m = new GameModel(l, { events: false, fireByMoves: true });
      if (solve(m).status !== 'unsolvable') continue;
      const more = m.clone();
      more.unlockBay();
      if (solve(more).status !== 'solved') continue;
      const id = hint(m, 300);
      expect(m.tappable()).toContain(id);
      const after = more.clone();
      after.tap(id);
      expect(solve(after).status).toBe('solved');
      found++;
    }
    expect(found).toBeGreaterThan(0);
  });
});

describe('solutionFreedom', () => {
  it('is 1 on a forced line and higher on a loose one', () => {
    const forced: LevelDef = {
      id: 'FO',
      lotW: 7,
      lotH: 6,
      bays: 1,
      lockedBays: 0,
      colors: 3,
      vehicles: [
        { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0 },
        { id: 1, kind: 'mini', color: 1, x: 3, y: 4, dir: 0 },
        { id: 2, kind: 'mini', color: 2, x: 5, y: 4, dir: 0 },
      ],
      queue: [1, 1, 1, 1, 0, 0, 0, 0, 2, 2, 2, 2],
    };
    expect(validateLevel(forced)).toEqual([]);
    expect(solutionFreedom(forced, [1, 0, 2])).toEqual({ mean: 1, forced: 1 });
    const loose = fixture(21, { cols: 7, perCol: 2, bays: 4, colors: 3, conc: 1 });
    const sol = solve(new GameModel(loose, { events: false, fireByMoves: true })).taps;
    expect(solutionFreedom(loose, sol).mean).toBeGreaterThan(1);
  });
});

describe('estimateDifficulty', () => {
  it('is deterministic, handles every mode and reacts to bays and budgets', () => {
    for (const o of FIX_KINDS) {
      const l = fixture(600, { ...o, cols: 8, perCol: 3, colors: 4 });
      const a = estimateDifficulty(l, 20, 3);
      expect(a).toBe(estimateDifficulty(l, 20, 3));
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
    }
    let easier = 0;
    let harder = 0;
    let loose = 0;
    let tight = 0;
    for (let s = 0; s < 8; s++) {
      const l = fixture(700 + s, { cols: 8, perCol: 3, colors: 5, conc: 3, medic: 1 });
      easier += estimateDifficulty({ ...l, bays: 6, lockedBays: 0 }, 30, s);
      harder += estimateDifficulty({ ...l, bays: 2, lockedBays: 0 }, 30, s);
      const sp = l.specials!;
      loose += estimateDifficulty({ ...l, specials: { medic: { ...sp.medic!, moves: 40 } } }, 30, s);
      tight += estimateDifficulty({ ...l, specials: { medic: { ...sp.medic!, moves: 1 } } }, 30, s);
    }
    expect(easier).toBeLessThan(harder);
    expect(loose).toBeLessThan(tight);
    const l = fixture(800, { cols: 6, perCol: 2 });
    expect(estimateLevelDifficulty(l, 10, 1)).toBe(estimateDifficulty(l, 10, 1));
  });
});

/**
 * Search over tap sequences, plus a fast rules engine shared by the generator and the
 * difficulty estimator.
 *
 * FastGame re-implements GameModel's v3 INSTANT rules on flat typed arrays so a search
 * can copy whole states cheaply: one or three passenger lines ('free' or 'lights'
 * boarding), per-group emergency clocks, key/lock pairs, car parks and clamps.
 * tests/solver.test.ts replays thousands of random action sequences through both and
 * asserts they stay identical.
 *
 * Fire deadlines: in live play the fire clock is real time (GameModel.fireTimeout).
 * FastGame enforces it as the move budget specials.fire.moves when `fireByMoves` is set
 * (the default here, matching GameModel with ModelOptions.fireByMoves), which is what
 * the generator and checkSolution guarantee.
 *
 * Boosters: FastGame plays taps, crane lifts and bay unlocks. Shuffle / swap / sort change
 * colours and lines; FastGame.fromModel then searches on a copy of the static data that
 * holds the live colours, lines and emergency groups.
 *
 * Search (solve, countSolutions, winningMoves, hint) never unlocks bays or uses boosters.
 * Exact pruning used by every search:
 *  - memo of dead states by FastGame.key() (equivalent to GameModel.key());
 *  - interchangeable buses ("twins": same colour and seats, free now and forever, and
 *    dispatching them changes nothing else) lead to isomorphic positions, so only one is
 *    searched; countSolutions multiplies by the group size;
 *  - frozen front: when no line can board, nothing frees a bay until a bus of a front
 *    colour arrives, so one must be reachable within the free bays;
 *  - emergency budget: a lower bound on the dispatches still needed to free a running
 *    group (colour deficits ahead of its last member, plus everything in the way of buses
 *    that are all needed) must fit in the moves left.
 */
import { GameModel, ST_BAY, ST_GONE, ST_INSIDE, ST_LOT, levelLines, levelStatic, type LevelStatic, type LostReason } from '../core/model';
import { FIRE_COLOR, MEDIC_COLOR } from '../core/palette';
import type { LevelDef } from '../core/types';

export interface SolveResult {
  status: 'solved' | 'unsolvable' | 'unknown';
  /** Winning tap sequence from the given state (when solved). */
  taps: number[];
  nodes: number;
}

export interface SolveOptions {
  maxNodes?: number;
  timeMs?: number;
  /**
   * Treat the fire deadline as its move budget (specials.fire.moves). Default: the
   * model's own setting; for a live model (real-time fire clock) a line that meets the
   * move budget is preferred and any winning line is accepted otherwise.
   */
  fireByMoves?: boolean;
}

export const FG_PLAYING = 0;
export const FG_WON = 1;
export const FG_LOST = 2;

/** FastGame.lost codes (GameModel.lostReason). */
export const LOST_NONE = 0;
export const LOST_BAYS = 1;
export const LOST_STUCK = 2;
export const LOST_FIRE = 3;
export const LOST_MEDIC = 4;

/** Emergency group kinds (FastStatic.runKind). */
export const RUN_MEDIC = 0;
export const RUN_FIRE = 1;
/** Older names of the run kinds. */
export const SP_MEDIC = RUN_MEDIC;
export const SP_FIRE = RUN_FIRE;
export const SP_KINDS = ['medic', 'fire'] as const;

/** Boarding modes (FastStatic.mode). */
export const MODE_SINGLE = 0;
export const MODE_FREE = 1;
export const MODE_LIGHTS = 2;

/** Immutable per-level data for FastGame, derived from LevelStatic (plus live colours / lines). */
export interface FastStatic {
  n: number;
  seats: Uint8Array;
  colors: Uint8Array;
  clamp: Uint16Array;
  hasClamps: boolean;
  mystery: Uint8Array;
  blockedForever: Uint8Array;
  /** blockers[i]: vehicles in i's exit path; blocks[j]: vehicles whose path j is in. */
  blockers: Int16Array[];
  blocks: Int16Array[];
  /** Key vehicle that must leave before vehicle i can move, -1 if i is no lock. */
  lockKey: Int16Array;
  /** Lock vehicle that key vehicle i unlocks, -1 if i is no key. */
  keyLock: Int16Array;
  /** Car park of each vehicle (-1 none), its slot index there, and each car park's slots. */
  parkOf: Int16Array;
  slotOf: Int16Array;
  parks: Int16Array[];
  /** Passenger lines (live order). */
  lines: Uint8Array[];
  lineLen: Int32Array;
  nlines: number;
  totalPax: number;
  mode: number;
  switchEvery: number;
  /** Visible window per line (TRIGGER_WINDOW single-line, MULTI_WINDOW multi-line). */
  window: number;
  ncolors: number;
  totalBays: number;
  /** Emergency groups in GameModel.runs order. */
  nruns: number;
  runKind: Uint8Array;
  runColor: Uint8Array;
  runLine: Uint8Array;
  runStart: Int32Array;
  runEnd: Int32Array;
  runLimit: Int32Array;
  /** Vehicle ids per colour. */
  byColor: Int16Array[];
  /** pre[l][k * ncolors + c]: passengers of colour c in line l before index k. */
  pre: Int32Array[];
  /**
   * Lights mode: the boarding order, which is fixed (only the green line boards and the
   * light moves on a schedule), from the state the static was built for. vrank[l][k] is
   * the place of line l's passenger k in it (-1 before that state); vpre holds prefix
   * counts per colour over the order; vbase is the total line front index at that state.
   */
  vLine: Int32Array;
  vIdx: Int32Array;
  vrank: Int32Array[];
  vpre: Int32Array;
  vbase: number;
  /**
   * Per emergency group: passengers per colour from the place boarded in the dispatch that
   * starts its clock (line index start - window) to its last member; all of them board
   * within limit + 1 dispatches (see triggerInfeasible).
   */
  runWin: Int32Array[];
  /** Scratch for FastGame.key(). */
  keyBuf: Uint16Array;
}

/** Where a static's lights order starts (line fronts, green line, boardings since green). */
interface LightsFrom {
  lqi: ArrayLike<number>;
  active: number;
  since: number;
}

/** The fixed lights-mode boarding order from `from` (GameModel.board with every boarding succeeding). */
function lightsSequence(lines: readonly (readonly number[])[], switchEvery: number, from: LightsFrom): { line: number[]; idx: number[] } {
  const L = lines.length;
  const ptr = Array.from(from.lqi);
  const line: number[] = [];
  const idx: number[] = [];
  let a = from.active;
  let since = from.since;
  const done = (l: number) => ptr[l] >= lines[l].length;
  const advance = () => {
    for (let k = 1; k <= L; k++) {
      const nl = (a + k) % L;
      if (!done(nl)) {
        a = nl;
        since = 0;
        return;
      }
    }
  };
  if (done(a)) advance();
  for (;;) {
    if (done(a)) {
      advance();
      if (done(a)) break;
    }
    line.push(a);
    idx.push(ptr[a]++);
    since++;
    if (since >= switchEvery || done(a)) advance();
  }
  return { line, idx };
}

interface RunGeom {
  kind: number;
  color: number;
  line: number;
  start: number;
  end: number;
  limit: number;
}

/** GameModel.findRuns on the given lines. */
function findRuns(level: LevelDef, lines: readonly (readonly number[])[]): RunGeom[] {
  const out: RunGeom[] = [];
  const sp = level.specials;
  for (let l = 0; l < lines.length; l++) {
    const q = lines[l];
    let i = 0;
    while (i < q.length) {
      const c = q[i];
      const kind = c === FIRE_COLOR && sp?.fire ? RUN_FIRE : c === MEDIC_COLOR && sp?.medic ? RUN_MEDIC : -1;
      if (kind < 0) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < q.length && q[j + 1] === c) j++;
      const limit = kind === RUN_FIRE ? sp!.fire!.moves : sp!.medic!.moves;
      out.push({ kind, color: c, line: l, start: i, end: j, limit });
      i = j + 1;
    }
  }
  return out;
}

function buildStatic(
  st: LevelStatic,
  colors: ArrayLike<number>,
  lines: readonly (readonly number[])[],
  runs: readonly RunGeom[],
  from: LightsFrom,
): FastStatic {
  const n = st.n;
  let ncolors = Math.max(1, st.level.colors);
  for (let i = 0; i < n; i++) ncolors = Math.max(ncolors, colors[i] + 1);
  for (const l of lines) for (const c of l) ncolors = Math.max(ncolors, c + 1);
  const lockKey = new Int16Array(n).fill(-1);
  const keyLock = new Int16Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const lp = st.lockPair[i];
    if (lp >= 0 && st.keyOf[lp] !== undefined) lockKey[i] = st.keyOf[lp];
    const kp = st.keyPair[i];
    if (kp >= 0 && st.lockOf[kp] !== undefined) keyLock[i] = st.lockOf[kp];
  }
  const slotOf = new Int16Array(n).fill(-1);
  st.parks.forEach((slots) => slots.forEach((id, k) => (slotOf[id] = k)));
  const byColorArr: number[][] = Array.from({ length: ncolors }, () => []);
  for (let i = 0; i < n; i++) byColorArr[colors[i]].push(i);
  let hasClamps = false;
  for (let i = 0; i < n; i++) if (st.clamp[i] > 0) hasClamps = true;
  let totalPax = 0;
  for (const l of lines) totalPax += l.length;
  const nruns = runs.length;
  const nc = ncolors;
  const pre = lines.map((q) => {
    const p = new Int32Array((q.length + 1) * nc);
    for (let k = 0; k < q.length; k++) {
      p.copyWithin((k + 1) * nc, k * nc, (k + 1) * nc);
      p[(k + 1) * nc + q[k]]++;
    }
    return p;
  });
  const lights = st.mode === 'lights';
  const seq = lights ? lightsSequence(lines, st.switchEvery, from) : { line: [], idx: [] };
  const vrank = lines.map((q) => new Int32Array(q.length).fill(-1));
  const vlen = seq.line.length;
  const vpre = new Int32Array((vlen + 1) * nc);
  for (let k = 0; k < vlen; k++) {
    vrank[seq.line[k]][seq.idx[k]] = k;
    vpre.copyWithin((k + 1) * nc, k * nc, (k + 1) * nc);
    vpre[(k + 1) * nc + lines[seq.line[k]][seq.idx[k]]]++;
  }
  let vbase = 0;
  for (let l = 0; l < lines.length; l++) vbase += from.lqi[l];
  const runWin = runs.map((r) => {
    const d = new Int32Array(nc);
    const lo = Math.max(0, r.start - st.window);
    if (lights) {
      const a = vrank[r.line][lo];
      const b = vrank[r.line][r.end];
      if (a >= 0 && b >= a) for (let c = 0; c < nc; c++) d[c] = vpre[(b + 1) * nc + c] - vpre[a * nc + c];
    } else {
      const p = pre[r.line];
      for (let c = 0; c < nc; c++) d[c] = p[(r.end + 1) * nc + c] - p[lo * nc + c];
    }
    return d;
  });
  return {
    n,
    seats: st.seats,
    colors: Uint8Array.from(colors),
    clamp: st.clamp,
    hasClamps,
    mystery: st.mystery,
    blockedForever: st.blockedForever,
    blockers: st.blockers.map((b) => Int16Array.from(b)),
    blocks: st.blocks.map((b) => Int16Array.from(b)),
    lockKey,
    keyLock,
    parkOf: st.parkOf,
    slotOf,
    parks: st.parks.map((p) => Int16Array.from(p)),
    lines: lines.map((l) => Uint8Array.from(l)),
    lineLen: Int32Array.from(lines.map((l) => l.length)),
    nlines: lines.length,
    totalPax,
    mode: st.mode === 'lights' ? MODE_LIGHTS : st.mode === 'free' ? MODE_FREE : MODE_SINGLE,
    switchEvery: st.switchEvery,
    window: st.window,
    ncolors,
    totalBays: st.totalBays,
    nruns,
    runKind: Uint8Array.from(runs.map((r) => r.kind)),
    runColor: Uint8Array.from(runs.map((r) => r.color)),
    runLine: Uint8Array.from(runs.map((r) => r.line)),
    runStart: Int32Array.from(runs.map((r) => r.start)),
    runEnd: Int32Array.from(runs.map((r) => r.end)),
    runLimit: Int32Array.from(runs.map((r) => r.limit)),
    byColor: byColorArr.map((a) => Int16Array.from(a)),
    pre,
    vLine: Int32Array.from(seq.line),
    vIdx: Int32Array.from(seq.idx),
    vrank,
    vpre,
    vbase,
    runWin,
    keyBuf: new Uint16Array(lines.length + Math.ceil(n / 15) + st.totalBays + nruns + 8),
  };
}

const fastCache = new WeakMap<LevelStatic, FastStatic>();

/** FastStatic of a level as authored (cached per level object). */
export function fastStatic(level: LevelDef): FastStatic {
  const st = levelStatic(level);
  const hit = fastCache.get(st);
  if (hit) return hit;
  const lines = levelLines(level);
  const fs = buildStatic(st, st.colors, lines, findRuns(level, lines), { lqi: lines.map(() => 0), active: 0, since: 0 });
  fastCache.set(st, fs);
  return fs;
}

/** The level's FastStatic, or a copy with the model's live colours, lines and groups. */
function liveStatic(m: GameModel): FastStatic {
  const s = fastStatic(m.level);
  let differs = m.lines.length !== s.nlines || m.runs.length !== s.nruns;
  for (let i = 0; !differs && i < s.n; i++) if (m.colors[i] !== s.colors[i]) differs = true;
  for (let l = 0; !differs && l < s.nlines; l++) {
    const q = m.lines[l];
    const ref = s.lines[l];
    if (q.length !== ref.length) differs = true;
    for (let k = 0; !differs && k < q.length; k++) if (q[k] !== ref[k]) differs = true;
  }
  for (let r = 0; !differs && r < s.nruns; r++) {
    const run = m.runs[r];
    if (run.start !== s.runStart[r] || run.end !== s.runEnd[r] || run.line !== s.runLine[r] || run.limit !== s.runLimit[r]) differs = true;
  }
  if (!differs) return s;
  const runs = m.runs.map((r) => ({
    kind: r.kind === 'fire' ? RUN_FIRE : RUN_MEDIC,
    color: r.color,
    line: r.line,
    start: r.start,
    end: r.end,
    limit: r.limit,
  }));
  return buildStatic(m.st, m.colors, m.lines, runs, { lqi: m.lqi, active: m.activeLine, since: m.sinceSwitch });
}

const LOST_CODE: Record<LostReason, number> = { bays: LOST_BAYS, stuck: LOST_STUCK, fire: LOST_FIRE, medic: LOST_MEDIC };

/**
 * GameModel's rules on compact state. `bay` holds the ids of vehicles waiting in bays in
 * dispatch order (= boarding priority); bay indices themselves never matter for the rules.
 */
export class FastGame {
  readonly s: FastStatic;
  /** Fire deadline enforced as a move budget (see the file comment). */
  readonly fireByMoves: boolean;
  private readonly u8: Uint8Array;
  private readonly i32: Int32Array;
  /** ST_LOT | ST_BAY | ST_GONE | ST_INSIDE per vehicle. */
  readonly state: Uint8Array;
  /** Number of this vehicle's blockers currently on the lot (ST_LOT). */
  readonly blockCnt: Uint8Array;
  readonly boarded: Uint8Array;
  readonly bay: Int16Array;
  nbay = 0;
  openBays: number;
  /** Front index of each line. */
  readonly lqi: Int32Array;
  /** Lights mode: green line and boardings from it since it turned green. */
  activeLine = 0;
  sinceSwitch = 0;
  departed = 0;
  /** Vehicles on the lot surface (ST_LOT). */
  inLot = 0;
  /** Passengers still waiting, all lines. */
  paxLeft: number;
  status = FG_PLAYING;
  /** LOST_* code while status is FG_LOST. */
  lost = LOST_NONE;
  /** Successful dispatches (taps and lifts): the unit of the emergency budgets. */
  moves = 0;
  /** Per emergency group: clock started, `moves` when it started, all aboard. */
  readonly runTrig: Uint8Array;
  readonly runAt: Int32Array;
  readonly runFreed: Uint8Array;

  constructor(s: FastStatic, openBays: number, fireByMoves = true) {
    this.s = s;
    this.fireByMoves = fireByMoves;
    const n = s.n;
    const R = s.nruns;
    // Two backing buffers (byte-sized and int-sized fields) so copyFrom is two set() calls.
    this.u8 = new Uint8Array(3 * n + 2 * R);
    this.i32 = new Int32Array(s.nlines + R);
    this.state = this.u8.subarray(0, n);
    this.blockCnt = this.u8.subarray(n, 2 * n);
    this.boarded = this.u8.subarray(2 * n, 3 * n);
    this.runTrig = this.u8.subarray(3 * n, 3 * n + R);
    this.runFreed = this.u8.subarray(3 * n + R, 3 * n + 2 * R);
    this.lqi = this.i32.subarray(0, s.nlines);
    this.runAt = this.i32.subarray(s.nlines, s.nlines + R);
    this.bay = new Int16Array(Math.max(1, s.totalBays));
    this.openBays = openBays;
    this.paxLeft = s.totalPax;
    for (const slots of s.parks) for (let k = 1; k < slots.length; k++) this.state[slots[k]] = ST_INSIDE;
    this.recount();
  }

  /** Recompute inLot and blockCnt from `state`. */
  private recount(): void {
    const s = this.s;
    let lot = 0;
    for (let i = 0; i < s.n; i++) {
      if (this.state[i] === ST_LOT) lot++;
      const bl = s.blockers[i];
      let c = 0;
      for (let k = 0; k < bl.length; k++) if (this.state[bl[k]] === ST_LOT) c++;
      this.blockCnt[i] = c;
    }
    this.inLot = lot;
  }

  /** Start of `level`, as `new GameModel(level, { fireByMoves })`. */
  static fromLevel(level: LevelDef, fireByMoves = true): FastGame {
    const g = new FastGame(fastStatic(level), level.bays, fireByMoves);
    g.updateSpecials();
    g.checkEnd();
    return g;
  }

  /** The model's current state (live colours, lines, light and emergency clocks included). */
  static fromModel(m: GameModel, fireByMoves = true): FastGame {
    const s = liveStatic(m);
    const g = new FastGame(s, m.openBayCount(), fireByMoves);
    g.state.set(m.state);
    g.boarded.set(m.boarded);
    for (let l = 0; l < s.nlines; l++) g.lqi[l] = m.lqi[l];
    g.activeLine = m.activeLine;
    g.sinceSwitch = m.sinceSwitch;
    g.departed = m.departed;
    g.moves = m.moves;
    let left = 0;
    for (let l = 0; l < s.nlines; l++) left += s.lineLen[l] - g.lqi[l];
    g.paxLeft = left;
    g.recount();
    const inBay: number[] = [];
    for (let i = 0; i < s.n; i++) if (m.state[i] === ST_BAY) inBay.push(i);
    inBay.sort((a, b) => m.seq[a] - m.seq[b]);
    for (const id of inBay) g.bay[g.nbay++] = id;
    for (let r = 0; r < s.nruns; r++) {
      const run = m.runs[r];
      g.runTrig[r] = run.triggered ? 1 : 0;
      g.runAt[r] = run.at;
      g.runFreed[r] = run.freed ? 1 : 0;
    }
    g.status = m.status === 'won' ? FG_WON : m.status === 'lost' ? FG_LOST : FG_PLAYING;
    g.lost = m.lostReason ? LOST_CODE[m.lostReason] : LOST_NONE;
    return g;
  }

  clone(): FastGame {
    const g = new FastGame(this.s, this.openBays, this.fireByMoves);
    g.copyFrom(this);
    return g;
  }

  copyFrom(o: FastGame): void {
    this.u8.set(o.u8);
    this.i32.set(o.i32);
    this.bay.set(o.bay);
    this.nbay = o.nbay;
    this.openBays = o.openBays;
    this.activeLine = o.activeLine;
    this.sinceSwitch = o.sinceSwitch;
    this.departed = o.departed;
    this.inLot = o.inLot;
    this.paxLeft = o.paxLeft;
    this.status = o.status;
    this.lost = o.lost;
    this.moves = o.moves;
  }

  /** Front index of line 0 (single-line levels). */
  get qi(): number {
    return this.lqi[0];
  }

  lineDone(l: number): boolean {
    return this.lqi[l] >= this.s.lineLen[l];
  }

  /** Lights mode: place in FastStatic's boarding order of the next passenger to board. */
  nextRank(): number {
    let t = -this.s.vbase;
    for (let l = 0; l < this.s.nlines; l++) t += this.lqi[l];
    return t;
  }

  /** Lock vehicle whose key is still on the lot or in a car park. */
  locked(i: number): boolean {
    const k = this.s.lockKey[i];
    if (k < 0) return false;
    const sk = this.state[k];
    return sk === ST_LOT || sk === ST_INSIDE;
  }

  /** GameModel.isMovable: on the lot, path clear, not clamped or locked. */
  movable(i: number): boolean {
    if (this.state[i] !== ST_LOT || this.blockCnt[i] !== 0 || this.s.blockedForever[i]) return false;
    if (this.s.clamp[i] > this.departed) return false;
    const k = this.s.lockKey[i];
    if (k >= 0) {
      const sk = this.state[k];
      if (sk === ST_LOT || sk === ST_INSIDE) return false;
    }
    return true;
  }

  /** Writes the vehicles a tap would dispatch into `out`; returns the count. */
  tappable(out: number[]): number {
    out.length = 0;
    if (this.status !== FG_PLAYING || this.nbay >= this.openBays) return 0;
    for (let i = 0; i < this.s.n; i++) if (this.movable(i)) out.push(i);
    return out.length;
  }

  /** Same contract as GameModel.tap; returns false (state unchanged) when illegal. */
  tap(id: number): boolean {
    if (this.status !== FG_PLAYING) return false;
    if (id < 0 || id >= this.s.n || this.nbay >= this.openBays || !this.movable(id)) return false;
    this.dispatch(id);
    return true;
  }

  /** Mirrors GameModel.lift (crane: any lot vehicle into a free bay; rescues a gridlock). */
  lift(id: number): boolean {
    const rescue = this.status === FG_LOST && this.lost === LOST_STUCK;
    if (this.status !== FG_PLAYING && !rescue) return false;
    if (id < 0 || id >= this.s.n || this.state[id] !== ST_LOT) return false;
    if (this.nbay >= this.openBays) return false;
    if (rescue) {
      this.status = FG_PLAYING;
      this.lost = LOST_NONE;
    }
    this.dispatch(id);
    return true;
  }

  /** Mirrors GameModel.unlockBay (one more open bay; revives a game lost on bays or gridlock). */
  unlock(): boolean {
    if (this.openBays >= this.s.totalBays) return false;
    this.openBays++;
    if (this.status === FG_LOST && (this.lost === LOST_BAYS || this.lost === LOST_STUCK)) {
      this.status = FG_PLAYING;
      this.lost = LOST_NONE;
    }
    this.checkEnd();
    return true;
  }

  private dispatch(id: number): void {
    const s = this.s;
    this.state[id] = ST_BAY;
    this.bay[this.nbay++] = id;
    this.inLot--;
    this.moves++;
    const bl = s.blocks[id];
    for (let k = 0; k < bl.length; k++) this.blockCnt[bl[k]]--;
    const p = s.parkOf[id];
    if (p >= 0) {
      // The next vehicle comes out of the car park and starts blocking paths.
      const slots = s.parks[p];
      for (let k = 0; k < slots.length; k++) {
        const v = slots[k];
        if (this.state[v] !== ST_INSIDE) continue;
        this.state[v] = ST_LOT;
        this.inLot++;
        const vb = s.blocks[v];
        for (let j = 0; j < vb.length; j++) this.blockCnt[vb[j]]++;
        break;
      }
    }
    this.board();
    this.updateSpecials();
    this.checkEnd();
  }

  /** Board the front passenger of line l if a bay vehicle can take them. */
  private boardFront(l: number): boolean {
    const s = this.s;
    const i = this.lqi[l];
    if (i >= s.lineLen[l]) return false;
    const c = s.lines[l][i];
    const bay = this.bay;
    const nb = this.nbay;
    const colors = s.colors;
    let k = 0;
    while (k < nb && colors[bay[k]] !== c) k++;
    if (k === nb) return false;
    const id = bay[k];
    this.lqi[l] = i + 1;
    this.paxLeft--;
    if (++this.boarded[id] >= s.seats[id]) {
      this.state[id] = ST_GONE;
      this.departed++;
      for (let j = k + 1; j < nb; j++) bay[j - 1] = bay[j];
      this.nbay = nb - 1;
    }
    return true;
  }

  /** Lights mode: move the green light to the next line (to the right, wrapping) with people. */
  private advanceLight(): void {
    const L = this.s.nlines;
    for (let k = 1; k <= L; k++) {
      const nl = (this.activeLine + k) % L;
      if (this.lqi[nl] < this.s.lineLen[nl]) {
        this.activeLine = nl;
        this.sinceSwitch = 0;
        return;
      }
    }
  }

  private board(): void {
    const s = this.s;
    if (s.mode === MODE_LIGHTS) {
      if (this.lineDone(this.activeLine)) this.advanceLight();
      for (;;) {
        if (this.lineDone(this.activeLine)) {
          this.advanceLight();
          if (this.lineDone(this.activeLine)) break;
        }
        if (!this.boardFront(this.activeLine)) break;
        this.sinceSwitch++;
        if (this.sinceSwitch >= s.switchEvery || this.lineDone(this.activeLine)) this.advanceLight();
      }
      return;
    }
    // Single line, or 'free' multi-line: the leftmost line that can board goes first, repeatedly.
    // No bus arrives during this cascade and seats only get used up, so a line that cannot
    // board stays unable: that is the same as boarding each line in turn until it stalls.
    const L = s.nlines;
    for (let l = 0; l < L; l++) while (this.boardFront(l));
  }

  /** Has group r's clock a move limit in this game? */
  hasLimit(r: number): boolean {
    return this.s.runKind[r] === RUN_MEDIC || this.fireByMoves;
  }

  /** Moves left on group r's running clock (move-limited groups only), else -1. */
  runMovesLeft(r: number): number {
    if (!this.runTrig[r] || this.runFreed[r] || !this.hasLimit(r)) return -1;
    return Math.max(0, this.s.runLimit[r] - (this.moves - this.runAt[r]));
  }

  /** GameModel.movesLeft: fewest moves left among running clocks of this kind, else -1. */
  movesLeft(kind: number): number {
    let best = -1;
    for (let r = 0; r < this.s.nruns; r++) {
      if (this.s.runKind[r] !== kind || !this.runTrig[r] || this.runFreed[r]) continue;
      const left = Math.max(0, this.s.runLimit[r] - (this.moves - this.runAt[r]));
      if (best < 0 || left < best) best = left;
    }
    return best;
  }

  /** GameModel.updateSpecials: start clocks, mark groups freed, enforce move budgets. */
  updateSpecials(): void {
    const s = this.s;
    for (let r = 0; r < s.nruns; r++) {
      if (this.runFreed[r]) continue;
      const front = this.lqi[s.runLine[r]];
      if (front > s.runEnd[r]) {
        this.runFreed[r] = 1;
        // (Mirrors GameModel: a group seen and boarded within one move counts as started.)
        if (!this.runTrig[r]) {
          this.runTrig[r] = 1;
          this.runAt[r] = this.moves;
        }
        continue;
      }
      if (!this.runTrig[r] && s.runStart[r] - front < s.window) {
        this.runTrig[r] = 1;
        this.runAt[r] = this.moves;
      }
      if (this.runTrig[r] && this.status === FG_PLAYING && this.hasLimit(r) && this.moves - this.runAt[r] >= s.runLimit[r]) {
        this.status = FG_LOST;
        this.lost = s.runKind[r] === RUN_MEDIC ? LOST_MEDIC : LOST_FIRE;
      }
    }
  }

  checkEnd(): void {
    if (this.status !== FG_PLAYING) return;
    if (this.paxLeft === 0 && this.departed === this.s.n) {
      this.status = FG_WON;
      return;
    }
    if (this.nbay >= this.openBays) {
      this.status = FG_LOST;
      this.lost = LOST_BAYS;
      return;
    }
    for (let i = 0; i < this.s.n; i++) if (this.movable(i)) return;
    this.status = FG_LOST;
    this.lost = LOST_STUCK;
  }

  /**
   * Exact key of the dynamic state, equivalent to GameModel.key() on the same static data:
   * line fronts, which vehicles have been dispatched (the rest of `state` follows), bay
   * contents in dispatch order with fill levels, open bays, the light, and each emergency
   * group's phase (waiting, freed, or running with the moves used when move-limited).
   */
  key(): string {
    const s = this.s;
    const buf = s.keyBuf;
    let p = 0;
    for (let l = 0; l < s.nlines; l++) buf[p++] = 48 + this.lqi[l];
    const st = this.state;
    for (let i = 0; i < s.n; i += 15) {
      let w = 0;
      const e = Math.min(s.n, i + 15);
      for (let j = i; j < e; j++) {
        const v = st[j];
        if (v === ST_BAY || v === ST_GONE) w |= 1 << (j - i);
      }
      buf[p++] = 0x100 + w;
    }
    for (let k = 0; k < this.nbay; k++) {
      const id = this.bay[k];
      buf[p++] = 0x100 + id * 16 + this.boarded[id];
    }
    buf[p++] = 124;
    buf[p++] = 48 + this.openBays;
    if (s.mode === MODE_LIGHTS) {
      buf[p++] = 48 + this.activeLine;
      buf[p++] = 48 + this.sinceSwitch;
    }
    for (let r = 0; r < s.nruns; r++) {
      buf[p++] = this.runFreed[r] ? 70 : !this.runTrig[r] ? 87 : this.hasLimit(r) ? 200 + this.moves - this.runAt[r] : 84;
    }
    return String.fromCharCode.apply(null, buf.subarray(0, p) as unknown as number[]);
  }
}

// ───────────────────────────── search helpers ─────────────────────────────

/** Scratch buffers for move ordering and pruning, sized per static. */
interface Scratch {
  s: FastStatic;
  need: Int32Array;
  first: Int32Array;
  count: Int32Array;
  dem: Int32Array;
  kc: Int32Array;
  forced: Uint8Array;
  want: Uint8Array;
  scores: Float64Array;
  urgent: Float64Array;
  mark: Int32Array;
  stamp: number;
  stack: Int32Array;
  twinRep: Int32Array;
  /** Twin-group size of each listed move. */
  mult: Int32Array;
  /** Seat-count histogram (index = seats). */
  hist: Int32Array;
}

function makeScratch(s: FastStatic): Scratch {
  return {
    s,
    need: new Int32Array(s.ncolors),
    first: new Int32Array(s.ncolors),
    count: new Int32Array(s.ncolors),
    dem: new Int32Array(s.ncolors),
    kc: new Int32Array(s.ncolors),
    forced: new Uint8Array(s.ncolors),
    want: new Uint8Array(s.ncolors),
    scores: new Float64Array(s.n),
    urgent: new Float64Array(s.n),
    mark: new Int32Array(s.n),
    stamp: 0,
    stack: new Int32Array(s.n + 1),
    twinRep: new Int32Array(s.ncolors * 16),
    mult: new Int32Array(s.n),
    hist: new Int32Array(17),
  };
}

const scratchCache = new WeakMap<FastStatic, Scratch>();
function scratchFor(s: FastStatic): Scratch {
  let sc = scratchCache.get(s);
  if (!sc) {
    sc = makeScratch(s);
    scratchCache.set(s, sc);
  }
  return sc;
}

/**
 * Lights mode: the order in which waiting passengers will board (it is fixed: only the
 * green line boards and the light moves on a schedule). Fills sc.vqLine / sc.vqIdx with up
 * to `max` places, stopping after (stopLine, stopIdx); with `window` > 0 it stops at the
 * first place beyond a line's visible window. Returns the count.
 */
export function lightsOrder(g: FastGame, sc: { ptr: Int32Array; vqLine: Int32Array; vqIdx: Int32Array }, max: number, stopLine = -1, stopIdx = -1, window = 0): number {
  const s = g.s;
  const L = s.nlines;
  const ptr = sc.ptr;
  const len = s.lineLen;
  for (let l = 0; l < L; l++) ptr[l] = g.lqi[l];
  let a = g.activeLine;
  let since = g.sinceSwitch;
  let n = 0;
  let mustAdvance = ptr[a] >= len[a];
  for (;;) {
    if (mustAdvance || ptr[a] >= len[a]) {
      mustAdvance = false;
      for (let k = 1; k <= L; k++) {
        const nl = (a + k) % L;
        if (ptr[nl] < len[nl]) {
          a = nl;
          since = 0;
          break;
        }
      }
      if (ptr[a] >= len[a]) break;
    }
    if (n >= max) break;
    if (window > 0 && ptr[a] - g.lqi[a] >= window) break;
    const idx = ptr[a]++;
    sc.vqLine[n] = a;
    sc.vqIdx[n] = idx;
    n++;
    if (a === stopLine && idx === stopIdx) break;
    since++;
    if (since >= s.switchEvery || ptr[a] >= len[a]) mustAdvance = true;
  }
  return n;
}

/**
 * Marks (with the current sc.stamp) v and every vehicle that must be dispatched before it:
 * lot vehicles in its path (transitively), its key if it is still locked, and the car park
 * vehicles ahead of it. Returns how many were newly marked, stopping once that exceeds `limit`.
 */
function closure(g: FastGame, v: number, sc: Scratch, limit: number): number {
  const s = g.s;
  const st = g.state;
  const mark = sc.mark;
  const stamp = sc.stamp;
  const stack = sc.stack;
  if (mark[v] === stamp) return 0;
  let sp = 0;
  let cnt = 0;
  mark[v] = stamp;
  stack[sp++] = v;
  while (sp > 0) {
    const u = stack[--sp];
    if (++cnt > limit) return cnt;
    const bl = s.blockers[u];
    for (let k = 0; k < bl.length; k++) {
      const w = bl[k];
      if (st[w] === ST_LOT && mark[w] !== stamp) {
        mark[w] = stamp;
        stack[sp++] = w;
      }
    }
    const key = s.lockKey[u];
    if (key >= 0 && mark[key] !== stamp) {
      const sk = st[key];
      if (sk === ST_LOT || sk === ST_INSIDE) {
        mark[key] = stamp;
        stack[sp++] = key;
      }
    }
    if (st[u] === ST_INSIDE) {
      const prev = s.parks[s.parkOf[u]][s.slotOf[u] - 1];
      if (prev !== undefined && mark[prev] !== stamp) {
        const sp2 = st[prev];
        if (sp2 === ST_LOT || sp2 === ST_INSIDE) {
          mark[prev] = stamp;
          stack[sp++] = prev;
        }
      }
    }
  }
  return cnt;
}

/**
 * No line can board, so no bay frees until a bus of a front colour arrives: one must be
 * reachable (itself plus everything ahead of it) within the free bays.
 */
function frozenDead(g: FastGame, sc: Scratch): boolean {
  const s = g.s;
  const free = g.openBays - g.nbay;
  if (free <= 0) return true;
  const want = sc.want;
  const st = g.state;
  let any = false;
  if (s.mode === MODE_LIGHTS) {
    const l = g.activeLine;
    if (g.lqi[l] >= s.lineLen[l]) return false;
    want[s.lines[l][g.lqi[l]]] = 1;
    any = true;
  } else {
    for (let l = 0; l < s.nlines; l++) {
      if (g.lqi[l] < s.lineLen[l]) {
        want[s.lines[l][g.lqi[l]]] = 1;
        any = true;
      }
    }
  }
  if (!any) return false;
  let dead = true;
  // Fast pass: a bus of a front colour that can leave now.
  for (let c = 0; c < s.ncolors && dead; c++) {
    if (!want[c]) continue;
    const vs = s.byColor[c];
    for (let k = 0; k < vs.length; k++) {
      if (g.movable(vs[k])) {
        dead = false;
        break;
      }
    }
  }
  if (dead && free > 1) {
    for (let c = 0; c < s.ncolors && dead; c++) {
      if (!want[c]) continue;
      const vs = s.byColor[c];
      for (let k = 0; k < vs.length; k++) {
        const v = vs[k];
        const sv = st[v];
        if ((sv !== ST_LOT && sv !== ST_INSIDE) || s.blockedForever[v]) continue;
        sc.stamp++;
        if (closure(g, v, sc, free) <= free) {
          dead = false;
          break;
        }
      }
    }
  }
  if (s.mode === MODE_LIGHTS) want[s.lines[g.activeLine][g.lqi[g.activeLine]]] = 0;
  else for (let l = 0; l < s.nlines; l++) if (g.lqi[l] < s.lineLen[l]) want[s.lines[l][g.lqi[l]]] = 0;
  return dead;
}

const INF = 1 << 30;

/**
 * Fewest buses that can cover `dem` (passengers per colour still to seat): bay buses offer
 * their free seats (only `withBays`), buses on the lot or in a car park their full capacity.
 * Leaves the per-colour counts in sc.kc; without `withBays`, colours that need every one of
 * their remaining buses are flagged in sc.forced. Returns INF when a colour lacks seats.
 */
function minBuses(g: FastGame, dem: Int32Array, sc: Scratch, withBays: boolean, limit = INF): number {
  const s = g.s;
  const st = g.state;
  const hist = sc.hist;
  let total = 0;
  for (let c = 0; c < s.ncolors; c++) {
    sc.forced[c] = 0;
    sc.kc[c] = 0;
    const need = dem[c];
    if (need <= 0) continue;
    hist.fill(0);
    let seats = 0;
    let lot = 0;
    const vs = s.byColor[c];
    for (let k = 0; k < vs.length; k++) {
      const v = vs[k];
      const sv = st[v];
      if (sv === ST_LOT || sv === ST_INSIDE) {
        hist[s.seats[v]]++;
        seats += s.seats[v];
        lot++;
      } else if (withBays && sv === ST_BAY) {
        const f = s.seats[v] - g.boarded[v];
        hist[f]++;
        seats += f;
      }
    }
    if (seats < need) return INF;
    // Largest seat counts first.
    let acc = 0;
    let k = 0;
    for (let size = hist.length - 1; size > 0 && acc < need; size--) {
      let h = hist[size];
      while (h > 0 && acc < need) {
        acc += size;
        k++;
        h--;
      }
    }
    sc.kc[c] = k;
    if (!withBays && k === lot) sc.forced[c] = 1;
    total += k;
    if (total > limit) return total;
  }
  return total;
}

/**
 * Lower bound on the dispatches still needed before emergency group r is freed: for every
 * colour, the fewest remaining buses that cover the passengers who board before its last
 * member (beyond seats already in the bays); colours that need all their buses also need
 * everything in the way of those buses.
 */
function runLowerBound(g: FastGame, r: number, sc: Scratch): number {
  const s = g.s;
  const nc = s.ncolors;
  const dem = sc.dem;
  const line = s.runLine[r];
  const end = s.runEnd[r];
  if (s.mode === MODE_LIGHTS) {
    const cur = g.nextRank();
    const b = s.vrank[line][end];
    for (let c = 0; c < nc; c++) dem[c] = s.vpre[(b + 1) * nc + c] - s.vpre[cur * nc + c];
  } else {
    const p = s.pre[line];
    const lo = g.lqi[line];
    for (let c = 0; c < nc; c++) dem[c] = p[(end + 1) * nc + c] - p[lo * nc + c];
  }
  for (let k = 0; k < g.nbay; k++) {
    const id = g.bay[k];
    dem[s.colors[id]] -= s.seats[id] - g.boarded[id];
  }
  if (minBuses(g, dem, sc, false) >= INF) return INF;
  const st = g.state;
  sc.stamp++;
  let msize = 0;
  for (let c = 0; c < nc; c++) {
    if (!sc.forced[c]) continue;
    const vs = s.byColor[c];
    for (let j = 0; j < vs.length; j++) {
      const v = vs[j];
      const sv = st[v];
      if (sv === ST_LOT || sv === ST_INSIDE) msize += closure(g, v, sc, INF);
    }
  }
  let lb = msize;
  const stamp = sc.stamp;
  for (let c = 0; c < nc; c++) {
    if (dem[c] <= 0 || sc.forced[c]) continue;
    let inM = 0;
    const vs = s.byColor[c];
    for (let k = 0; k < vs.length; k++) if (sc.mark[vs[k]] === stamp) inM++;
    if (sc.kc[c] > inM) lb += sc.kc[c] - inM;
  }
  return lb;
}

/**
 * A move-limited group whose clock has not started yet: its clock starts in the dispatch
 * that boards line place start - window, and from then on at most `limit` more dispatches
 * may pass until its last member boards. Every passenger from that place to the last
 * member is therefore seated by a bus already in a bay before that dispatch (at most
 * openBays - 1) or by one of at most limit + 1 dispatched buses.
 */
function triggerInfeasible(g: FastGame, r: number, sc: Scratch): boolean {
  const cap = g.openBays + g.s.runLimit[r];
  return minBuses(g, g.s.runWin[r], sc, true, cap) > cap;
}

/** A running move-limited emergency clock can no longer be met, or a future one cannot. */
function emergencyHopeless(g: FastGame, sc: Scratch): boolean {
  const s = g.s;
  for (let r = 0; r < s.nruns; r++) {
    if (g.runFreed[r] || !g.hasLimit(r)) continue;
    if (!g.runTrig[r]) {
      if (triggerInfeasible(g, r, sc)) return true;
      continue;
    }
    const left = g.runMovesLeft(r);
    if (runLowerBound(g, r, sc) > left) return true;
  }
  return false;
}

/** Sound dead-position test (see the file comment). Assumes g is still playing. */
function deadState(g: FastGame, sc: Scratch): boolean {
  return frozenDead(g, sc) || emergencyHopeless(g, sc);
}

/**
 * Movable and inert: free now and forever (nothing on the lot or in a car park is in its
 * way), and dispatching it changes nothing but itself (it blocks nothing still to come,
 * unlocks no waiting lock and releases no car park vehicle). Two inert buses of the same
 * colour and size are interchangeable: tapping either leads to isomorphic positions.
 */
export function isInert(g: FastGame, i: number): boolean {
  const s = g.s;
  const st = g.state;
  if (!g.movable(i)) return false;
  const bl = s.blocks[i];
  for (let k = 0; k < bl.length; k++) {
    const w = st[bl[k]];
    if (w === ST_LOT || w === ST_INSIDE) return false;
  }
  const br = s.blockers[i];
  for (let k = 0; k < br.length; k++) if (st[br[k]] === ST_INSIDE) return false;
  const lk = s.keyLock[i];
  if (lk >= 0) {
    const w = st[lk];
    if (w === ST_LOT || w === ST_INSIDE) return false;
  }
  const p = s.parkOf[i];
  if (p >= 0 && s.slotOf[i] < s.parks[p].length - 1) return false;
  return true;
}

/** How far ahead in the line(s) the move-ordering heuristic looks. */
const LOOK = 40;

/**
 * Legal taps with twins merged (sc.mult[rep] = group size). With `score`, best first:
 * front-colour matches first (preferring a capacity the upcoming passengers can fill), then
 * by how soon a NEW bus of that colour would get its first passenger (passengers already
 * claimed by bay seats are skipped), then by how much it releases. While a move-limited
 * emergency clock runs, its buses and whatever is ahead of them come first.
 */
function orderedMoves(g: FastGame, sc: Scratch, out: number[], score = true): number {
  out.length = 0;
  if (g.status !== FG_PLAYING || g.nbay >= g.openBays) return 0;
  const s = g.s;
  const { need, first, count, scores, urgent, twinRep, mult } = sc;
  twinRep.fill(-1);
  if (score) {
    need.fill(0);
    first.fill(-1);
    count.fill(0);
    urgent.fill(0);
    for (let k = 0; k < g.nbay; k++) {
      const id = g.bay[k];
      need[s.colors[id]] += s.seats[id] - g.boarded[id];
    }
    if (s.mode === MODE_LIGHTS) {
      const cur = g.nextRank();
      const e = Math.min(s.vLine.length, cur + LOOK);
      for (let k = cur; k < e; k++) {
        const c = s.lines[s.vLine[k]][s.vIdx[k]];
        if (need[c] > 0) need[c]--;
        else {
          if (first[c] < 0) first[c] = k - cur;
          count[c]++;
        }
      }
    } else {
      const depth = Math.ceil(LOOK / s.nlines);
      for (let d = 0; d < depth; d++) {
        for (let l = 0; l < s.nlines; l++) {
          const idx = g.lqi[l] + d;
          if (idx >= s.lineLen[l]) continue;
          const c = s.lines[l][idx];
          if (need[c] > 0) need[c]--;
          else {
            if (first[c] < 0) first[c] = d;
            count[c]++;
          }
        }
      }
    }
    for (let r = 0; r < s.nruns; r++) {
      const left = g.runMovesLeft(r);
      if (left < 0) continue;
      sc.stamp++;
      const vs = s.byColor[s.runColor[r]];
      for (let k = 0; k < vs.length; k++) {
        const v = vs[k];
        if (g.state[v] === ST_LOT || g.state[v] === ST_INSIDE) closure(g, v, sc, INF);
      }
      const stamp = sc.stamp;
      const bonus = 400 + 100 / (1 + left);
      for (let i = 0; i < s.n; i++) if (sc.mark[i] === stamp) urgent[i] += bonus;
    }
  }
  for (let i = 0; i < s.n; i++) {
    if (!g.movable(i)) continue;
    const c = s.colors[i];
    const seats = s.seats[i];
    if (isInert(g, i)) {
      const tk = c * 16 + (seats & 15);
      const rep = twinRep[tk];
      if (rep >= 0 && s.seats[rep] === seats) {
        mult[rep]++;
        continue;
      }
      twinRep[tk] = i;
    }
    mult[i] = 1;
    if (score) {
      const pos = first[c] < 0 ? LOOK : first[c];
      const avail = count[c];
      const fit = avail >= seats ? seats : avail - seats;
      let unblocks = 0;
      const bl = s.blocks[i];
      for (let k = 0; k < bl.length; k++) if (g.state[bl[k]] === ST_LOT && g.blockCnt[bl[k]] === 1) unblocks++;
      if (s.keyLock[i] >= 0 && g.state[s.keyLock[i]] === ST_LOT) unblocks++;
      if (s.parkOf[i] >= 0 && s.slotOf[i] < s.parks[s.parkOf[i]].length - 1) unblocks++;
      scores[i] = (pos === 0 ? 1000 : 0) - pos * 10 + fit * 1.5 + unblocks * 2 + urgent[i];
    }
    out.push(i);
  }
  if (score) {
    // Insertion sort (short lists): best score first, ties by id.
    for (let i = 1; i < out.length; i++) {
      const v = out[i];
      const sv = scores[v];
      let j = i - 1;
      while (j >= 0 && (scores[out[j]] < sv || (scores[out[j]] === sv && out[j] > v))) {
        out[j + 1] = out[j];
        j--;
      }
      out[j + 1] = v;
    }
  }
  return out.length;
}

const now: () => number =
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? () => performance.now() : () => Date.now();

/**
 * Search memo shared between searches on the same static data, open bays and fire rule:
 * dead positions, and one winning tap for each position known to be winnable.
 */
export interface SolverMemo {
  s: FastStatic | null;
  fireByMoves: boolean;
  dead: Set<string>;
  win: Map<string, number>;
}

export function newSolverMemo(): SolverMemo {
  return { s: null, fireByMoves: true, dead: new Set(), win: new Map() };
}

function memoFor(g: FastGame, memo: SolverMemo | undefined): SolverMemo {
  const m = memo ?? newSolverMemo();
  if (m.s !== g.s || m.fireByMoves !== g.fireByMoves) {
    m.s = g.s;
    m.fireByMoves = g.fireByMoves;
    m.dead.clear();
    m.win.clear();
  }
  return m;
}

export interface FastSolveOptions {
  maxNodes?: number;
  timeMs?: number;
  /** Reuse dead / winning positions across searches (see SolverMemo). */
  memo?: SolverMemo;
}

/** Follow recorded winning taps from g to a win; returns the taps or null if the chain breaks. */
function followWin(g: FastGame, win: Map<string, number>): number[] | null {
  const probe = g.clone();
  const taps: number[] = [];
  for (let guard = 0; guard <= probe.s.n; guard++) {
    if (probe.status === FG_WON) return taps;
    if (probe.status !== FG_PLAYING) return null;
    const m = win.get(probe.key());
    if (m === undefined || !probe.tap(m)) return null;
    taps.push(m);
  }
  return null;
}

/** Record a winning line from g in the memo. */
function recordWin(g: FastGame, taps: readonly number[], win: Map<string, number>): void {
  const probe = g.clone();
  for (const m of taps) {
    if (probe.status !== FG_PLAYING) return;
    win.set(probe.key(), m);
    probe.tap(m);
  }
}

/** Depth-first search on a FastGame (not modified). Honours its emergency budgets. */
export function solveFast(start: FastGame, opts: FastSolveOptions = {}): SolveResult {
  const maxNodes = opts.maxNodes ?? 300_000;
  const deadline = now() + (opts.timeMs ?? 3000);
  if (start.status === FG_WON) return { status: 'solved', taps: [], nodes: 0 };
  if (start.status === FG_LOST) return { status: 'unsolvable', taps: [], nodes: 0 };
  const memo = memoFor(start, opts.memo);
  const { dead, win } = memo;
  const sc = scratchFor(start.s);
  const rootKey = start.key();
  if (dead.has(rootKey)) return { status: 'unsolvable', taps: [], nodes: 0 };
  if (win.has(rootKey)) {
    const t = followWin(start, win);
    if (t) return { status: 'solved', taps: t, nodes: 0 };
  }
  if (deadState(start, sc)) {
    dead.add(rootKey);
    return { status: 'unsolvable', taps: [], nodes: 0 };
  }
  const path: number[] = [];
  const frames: FastGame[] = [start.clone()];
  const moveLists: number[][] = [];
  let nodes = 0;
  let aborted = false;
  let tail: number[] | null = null;

  const dfs = (depth: number): boolean => {
    const g = frames[depth];
    if (++nodes > maxNodes || ((nodes & 255) === 0 && now() > deadline)) {
      aborted = true;
      return false;
    }
    if (!moveLists[depth]) moveLists[depth] = [];
    const moves = moveLists[depth];
    orderedMoves(g, sc, moves);
    if (!frames[depth + 1]) frames[depth + 1] = g.clone();
    const child = frames[depth + 1];
    for (let mi = 0; mi < moves.length; mi++) {
      const m = moves[mi];
      child.copyFrom(g);
      child.tap(m);
      if (child.status === FG_WON) {
        path.push(m);
        return true;
      }
      if (child.status !== FG_PLAYING) continue;
      const key = child.key();
      if (dead.has(key)) continue;
      if (win.has(key)) {
        const t = followWin(child, win);
        if (t) {
          path.push(m);
          tail = t;
          return true;
        }
      }
      if (deadState(child, sc)) {
        dead.add(key);
        continue;
      }
      path.push(m);
      if (dfs(depth + 1)) return true;
      path.pop();
      if (aborted) return false;
      dead.add(key);
    }
    return false;
  };

  if (dfs(0)) {
    const taps = tail ? path.concat(tail) : path;
    recordWin(start, taps, win);
    return { status: 'solved', taps, nodes };
  }
  if (!aborted) dead.add(rootKey);
  return { status: aborted ? 'unknown' : 'unsolvable', taps: [], nodes };
}

/** Firefighters still waiting (their deadline can still matter). */
function fireOpen(m: GameModel): boolean {
  return m.runs.some((r) => r.kind === 'fire' && !r.freed);
}

/** A live fire clock (real time) that the move budget may not reflect. */
function liveFire(m: GameModel): boolean {
  return !m.fireByMoves && fireOpen(m);
}

/**
 * Search for a winning tap sequence from `start` (which is not modified). See
 * SolveOptions.fireByMoves for how the fire deadline is treated.
 */
export function solve(start: GameModel, opts: SolveOptions = {}): SolveResult {
  const strict = opts.fireByMoves ?? start.fireByMoves;
  if (strict || !fireOpen(start)) return solveFast(FastGame.fromModel(start, true), opts);
  if (opts.fireByMoves === false) return solveFast(FastGame.fromModel(start, false), opts);
  // Live play: prefer a line that also meets the fire move budget, else any line.
  const t0 = now();
  const total = opts.timeMs ?? 3000;
  const maxNodes = opts.maxNodes ?? 300_000;
  const r = solveFast(FastGame.fromModel(start, true), { maxNodes, timeMs: total / 2 });
  if (r.status === 'solved') return r;
  const r2 = solveFast(FastGame.fromModel(start, false), {
    maxNodes: Math.max(1, maxNodes - r.nodes),
    timeMs: Math.max(1, total - (now() - t0)),
  });
  return { ...r2, nodes: r.nodes + r2.nodes };
}

/** The heuristic's favourite legal tap (no search); -1 when nothing is tappable. */
export function heuristicMove(g: FastGame): number {
  const out: number[] = [];
  return orderedMoves(g, scratchFor(g.s), out) ? out[0] : -1;
}

// ───────────────────────────── counting ─────────────────────────────

export interface CountOptions {
  /** Stop once this many winning sequences are found (default 1000). */
  cap?: number;
  timeMs?: number;
  maxNodes?: number;
  /**
   * Count sequences that differ only by swapping interchangeable buses (same colour and
   * size, free for good, no side effects) once. Default false: every distinct tap
   * sequence counts, which is the number of paths in the state DAG.
   */
  collapseTwins?: boolean;
  /** As SolveOptions.fireByMoves (default true for counting). */
  fireByMoves?: boolean;
}

export interface CountResult {
  /** Winning tap sequences from the position (at most cap; a lower bound unless exact). */
  count: number;
  /** True when the search finished within budget and count < cap. */
  exact: boolean;
  nodes: number;
}

/** countSolutions on a FastGame (not modified). */
export function countSolutionsFast(start: FastGame, opts: CountOptions = {}): CountResult {
  const cap = Math.max(1, opts.cap ?? 1000);
  const maxNodes = opts.maxNodes ?? 2_000_000;
  const deadline = now() + (opts.timeMs ?? 3000);
  const collapse = !!opts.collapseTwins;
  if (start.status === FG_WON) return { count: 1, exact: cap > 1, nodes: 0 };
  if (start.status !== FG_PLAYING) return { count: 0, exact: true, nodes: 0 };
  const sc = scratchFor(start.s);
  if (deadState(start, sc)) return { count: 0, exact: true, nodes: 0 };
  const memo = new Map<string, number>();
  const frames: FastGame[] = [start.clone()];
  const moveLists: number[][] = [];
  const multLists: number[][] = [];
  let nodes = 0;
  let aborted = false;
  let capped = false;

  // Returns the number of winning continuations of frames[depth] (saturated at cap).
  const rec = (depth: number): number => {
    const g = frames[depth];
    if (++nodes > maxNodes || ((nodes & 255) === 0 && now() > deadline)) {
      aborted = true;
      return 0;
    }
    if (!moveLists[depth]) {
      moveLists[depth] = [];
      multLists[depth] = [];
    }
    const moves = moveLists[depth];
    const mults = multLists[depth];
    orderedMoves(g, sc, moves, false);
    mults.length = moves.length;
    for (let k = 0; k < moves.length; k++) mults[k] = collapse ? 1 : sc.mult[moves[k]];
    if (!frames[depth + 1]) frames[depth + 1] = g.clone();
    const child = frames[depth + 1];
    let total = 0;
    for (let mi = 0; mi < moves.length; mi++) {
      child.copyFrom(g);
      child.tap(moves[mi]);
      let c: number;
      if (child.status === FG_WON) c = 1;
      else if (child.status !== FG_PLAYING) c = 0;
      else {
        const key = child.key();
        const hit = memo.get(key);
        if (hit !== undefined) c = hit;
        else if (deadState(child, sc)) {
          memo.set(key, 0);
          c = 0;
        } else {
          c = rec(depth + 1);
          if (aborted || capped) return total + c * mults[mi];
          memo.set(key, c);
        }
      }
      total += c * mults[mi];
      if (total >= cap) {
        capped = true;
        return cap;
      }
    }
    return total;
  };

  const count = rec(0);
  if (capped) return { count: cap, exact: false, nodes };
  return { count: Math.min(count, cap), exact: !aborted && count < cap, nodes };
}

/**
 * Number of distinct winning tap sequences from the model's position (paths in the state
 * DAG, memoised by state key), capped at `cap`. Emergency deadlines count as move budgets.
 */
export function countSolutions(model: GameModel, opts: CountOptions = {}): CountResult {
  return countSolutionsFast(FastGame.fromModel(model, opts.fireByMoves ?? true), opts);
}

// ───────────────────────────── move analysis / hints ─────────────────────────────

export interface MoveClasses {
  /** Taps that keep the position winnable (best first). */
  winning: number[];
  /** Taps after which the position cannot be won. */
  losing: number[];
  /** Taps the budget could not decide. */
  unknown: number[];
}

/**
 * Classify every legal tap of g (not modified). Twins share their representative's verdict.
 * The budget is shared between the moves; a memo is reused across them.
 */
export function classifyMovesFast(g: FastGame, opts: FastSolveOptions = {}): MoveClasses {
  const out: MoveClasses = { winning: [], losing: [], unknown: [] };
  if (g.status !== FG_PLAYING) return out;
  const t0 = now();
  const total = opts.timeMs ?? 300;
  const maxNodes = opts.maxNodes ?? 1_000_000;
  const memo = memoFor(g, opts.memo);
  const sc = scratchFor(g.s);
  const reps: number[] = [];
  orderedMoves(g, sc, reps);
  // Twin groups: every legal tap with its representative.
  const legal: number[] = [];
  g.tappable(legal);
  const repOf = new Map<number, number>();
  for (const r of reps) repOf.set(r, r);
  for (const id of legal) {
    if (repOf.has(id)) continue;
    for (const r of reps) {
      if (g.s.colors[r] === g.s.colors[id] && g.s.seats[r] === g.s.seats[id] && isInert(g, r) && isInert(g, id)) {
        repOf.set(id, r);
        break;
      }
    }
  }
  const verdict = new Map<number, 0 | 1 | 2>();
  const child = g.clone();
  let used = 0;
  for (let k = 0; k < reps.length; k++) {
    const m = reps[k];
    child.copyFrom(g);
    child.tap(m);
    let v: 0 | 1 | 2;
    if (child.status === FG_WON) v = 1;
    else if (child.status !== FG_PLAYING) v = 0;
    else {
      const left = total - (now() - t0);
      const share = Math.max(1, left / (reps.length - k));
      const r = solveFast(child, { timeMs: share, maxNodes: Math.max(1000, (maxNodes - used) / (reps.length - k)), memo });
      used += r.nodes;
      v = r.status === 'solved' ? 1 : r.status === 'unsolvable' ? 0 : 2;
    }
    verdict.set(m, v);
  }
  for (const r of reps) {
    const v = verdict.get(r)!;
    (v === 1 ? out.winning : v === 0 ? out.losing : out.unknown).push(r);
  }
  for (const id of legal) {
    const r = repOf.get(id)!;
    if (r === id) continue;
    const v = verdict.get(r)!;
    (v === 1 ? out.winning : v === 0 ? out.losing : out.unknown).push(id);
  }
  return out;
}

/** classifyMovesFast from a model's position (emergency deadlines as move budgets). */
export function classifyMoves(model: GameModel, opts: FastSolveOptions & { fireByMoves?: boolean } = {}): MoveClasses {
  return classifyMovesFast(FastGame.fromModel(model, opts.fireByMoves ?? true), opts);
}

/**
 * Taps that keep the model's position winnable (confirmed by search within `timeMs`), best
 * first. Emergency deadlines count as move budgets. Empty when lost or nothing is confirmed.
 */
export function winningMoves(model: GameModel, timeMs = 300): number[] {
  return classifyMoves(model, { timeMs }).winning;
}

/** One hint search on a FastGame: a winning first tap, or -1 (with the search status). */
function hintOn(g: FastGame, model: GameModel, deadline: number): { id: number; status: SolveResult['status'] } {
  // Fast path: the level's known solution still wins from here.
  const sol = model.level.meta?.solution;
  const taps: number[] = [];
  for (const a of model.actions) if (a.t === 'tap') taps.push(a.id);
  if (sol && taps.length < sol.length && taps.every((id, i) => sol[i] === id)) {
    const probe = g.clone();
    let k = taps.length;
    while (k < sol.length && probe.tap(sol[k])) k++;
    if (probe.status === FG_WON) return { id: sol[taps.length], status: 'solved' };
  }
  const r = solveFast(g, { timeMs: Math.max(1, deadline - now()), maxNodes: 2_000_000 });
  if (r.status === 'solved' && r.taps.length) return { id: r.taps[0], status: 'solved' };
  return { id: -1, status: r.status };
}

/**
 * Best vehicle to tap next, or -1 if none can move. Returns a tap that keeps the game
 * winnable (emergency budgets included) when one is found within `timeMs`. In live play a
 * fire clock is real time: a line that also meets the fire move budget is preferred, any
 * winning line is accepted. If the position is lost with the open bays but a locked bay
 * remains, returns the first tap of a line that wins once one more bay is opened.
 * Otherwise the heuristic pick.
 */
export function hint(model: GameModel, timeMs = 150): number {
  if (model.status !== 'playing' || model.freeBay() < 0) return -1;
  const t0 = now();
  const g = FastGame.fromModel(model, true);
  const loose = liveFire(model);
  const first = hintOn(g, model, t0 + (loose ? timeMs / 2 : timeMs));
  if (first.id >= 0) return first.id;
  let status = first.status;
  let base = g;
  if (loose) {
    base = FastGame.fromModel(model, false);
    const second = hintOn(base, model, t0 + timeMs);
    if (second.id >= 0) return second.id;
    status = second.status;
  }
  // Lost without help: point at the line that works once the player opens a locked bay.
  if (status === 'unsolvable' && base.openBays < base.s.totalBays) {
    const more = base.clone();
    more.unlock();
    const left = timeMs - (now() - t0);
    if (left > 1) {
      const r2 = solveFast(more, { timeMs: left, maxNodes: 2_000_000 });
      if (r2.status === 'solved' && r2.taps.length && base.movable(r2.taps[0])) return r2.taps[0];
    }
  }
  return heuristicMove(base);
}

/**
 * How many genuinely different winning moves a level offers, on average, along a winning
 * line: at each step, the legal taps (twins count once) that keep the level winnable,
 * checked by a budget-limited search (an inconclusive search counts as winnable).
 * 1.0 means the line is forced at every step (a unique solution up to twin swaps).
 * `forced` is the share of steps with exactly one winning move.
 */
export function solutionFreedom(
  level: LevelDef,
  solution: readonly number[],
  probe: { timeMs?: number; maxNodes?: number } = {},
): { mean: number; forced: number } {
  const g = FastGame.fromLevel(level);
  const memo = newSolverMemo();
  const sc = scratchFor(g.s);
  const reps: number[] = [];
  const child = g.clone();
  let sum = 0;
  let forced = 0;
  let steps = 0;
  for (const id of solution) {
    if (g.status !== FG_PLAYING) break;
    orderedMoves(g, sc, reps, false);
    const list = reps.slice();
    let wins = 0;
    for (const m of list) {
      child.copyFrom(g);
      child.tap(m);
      if (child.status === FG_WON) wins++;
      else if (child.status === FG_PLAYING) {
        const r = solveFast(child, { timeMs: probe.timeMs ?? 30, maxNodes: probe.maxNodes ?? 20_000, memo });
        if (r.status !== 'unsolvable') wins++;
      }
    }
    sum += wins;
    if (wins === 1) forced++;
    steps++;
    if (!g.tap(id)) break;
  }
  return steps ? { mean: sum / steps, forced: forced / steps } : { mean: 0, forced: 0 };
}

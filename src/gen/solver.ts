/**
 * Search over tap sequences, plus a fast rules engine shared by the generator's
 * difficulty estimator.
 *
 * FastGame re-implements GameModel's INSTANT rules on flat typed arrays so the
 * solver can copy whole states cheaply, including the emergency rules (paramedic /
 * firefighter clocks, see GameModel.updateSpecials). tests/solver.test.ts replays
 * thousands of random action sequences through both and asserts they stay identical.
 *
 * Fire deadlines: in live play the fire clock is real time (GameModel.fireTimeout).
 * FastGame enforces it as the move budget specials.fire.moves when `fireByMoves` is
 * set (the default here, matching GameModel with ModelOptions.fireByMoves), which is
 * what the generator and checkSolution guarantee.
 *
 * Unlocking bays is never part of the search: the solver works with the bays
 * that are open in the state it is given.
 */
import { GameModel, ST_BAY, ST_GONE, ST_LOT, TRIGGER_WINDOW, levelStatic, type LevelStatic, type LostReason } from '../core/model';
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

/** Emergency groups, in GameModel.updateSpecials order. */
export const SP_MEDIC = 0;
export const SP_FIRE = 1;
export const SP_KINDS = ['medic', 'fire'] as const;

/** Immutable per-level data for FastGame, derived from LevelStatic. */
export interface FastStatic {
  n: number;
  seats: Uint8Array;
  colors: Uint8Array;
  clamp: Uint16Array;
  mystery: Uint8Array;
  blockedForever: Uint8Array;
  blockers: Int16Array[];
  blocks: Int16Array[];
  queue: Uint8Array;
  qlen: number;
  ncolors: number;
  totalBays: number;
  /** Emergency colour per group (SP_MEDIC, SP_FIRE), -1 when the level has none. */
  spColor: Int16Array;
  /** Move budget per group (fire: the design-time budget specials.fire.moves). */
  spLimit: Int32Array;
  /** Line positions of each group's passengers, ascending. */
  spPos: Int32Array[];
  /** Vehicles that carry each group's colour. */
  spVehicles: Int16Array[];
}

const fastCache = new WeakMap<LevelStatic, FastStatic>();

function specialData(level: LevelDef, queue: ArrayLike<number>, colors: ArrayLike<number>) {
  const spColor = new Int16Array(2).fill(-1);
  const spLimit = new Int32Array(2);
  const sp = level.specials;
  if (sp?.medic) {
    spColor[SP_MEDIC] = sp.medic.color;
    spLimit[SP_MEDIC] = sp.medic.moves;
  }
  if (sp?.fire) {
    spColor[SP_FIRE] = sp.fire.color;
    spLimit[SP_FIRE] = sp.fire.moves;
  }
  const spPos: Int32Array[] = [];
  const spVehicles: Int16Array[] = [];
  for (let k = 0; k < 2; k++) {
    const c = spColor[k];
    const pos: number[] = [];
    const veh: number[] = [];
    if (c >= 0) {
      for (let i = 0; i < queue.length; i++) if (queue[i] === c) pos.push(i);
      for (let i = 0; i < colors.length; i++) if (colors[i] === c) veh.push(i);
    }
    spPos.push(Int32Array.from(pos));
    spVehicles.push(Int16Array.from(veh));
  }
  return { spColor, spLimit, spPos, spVehicles };
}

export function fastStatic(level: LevelDef): FastStatic {
  const st = levelStatic(level);
  const hit = fastCache.get(st);
  if (hit) return hit;
  let ncolors = 0;
  for (let i = 0; i < st.n; i++) ncolors = Math.max(ncolors, st.colors[i] + 1);
  for (const c of level.queue) ncolors = Math.max(ncolors, c + 1);
  const fs: FastStatic = {
    n: st.n,
    seats: st.seats,
    colors: st.colors,
    clamp: st.clamp,
    mystery: st.mystery,
    blockedForever: st.blockedForever,
    blockers: st.blockers.map((b) => Int16Array.from(b)),
    blocks: st.blocks.map((b) => Int16Array.from(b)),
    queue: Uint8Array.from(level.queue),
    qlen: level.queue.length,
    ncolors: Math.max(1, ncolors, level.colors),
    totalBays: st.totalBays,
    ...specialData(level, level.queue, st.colors),
  };
  fastCache.set(st, fs);
  return fs;
}

/**
 * Boosters (shuffle / sort) can change vehicle colours and the order of the line
 * during play; the search then runs on a copy of the static data with the live values.
 */
function withLiveColors(s: FastStatic, m: GameModel): FastStatic {
  const colors: ArrayLike<number> = m.colors ?? s.colors;
  const queue: ArrayLike<number> = m.queue ?? s.queue;
  let differs = queue.length !== s.qlen;
  for (let i = 0; !differs && i < s.n; i++) if (colors[i] !== s.colors[i]) differs = true;
  for (let k = m.qi; !differs && k < queue.length; k++) if (queue[k] !== s.queue[k]) differs = true;
  if (!differs) return s;
  let ncolors = s.ncolors;
  for (let i = 0; i < colors.length; i++) ncolors = Math.max(ncolors, colors[i] + 1);
  for (let k = 0; k < queue.length; k++) ncolors = Math.max(ncolors, queue[k] + 1);
  return {
    ...s,
    colors: Uint8Array.from(colors),
    queue: Uint8Array.from(queue),
    qlen: queue.length,
    ncolors,
    ...specialData(m.level, queue, colors),
  };
}

const LOST_CODE: Record<LostReason, number> = { bays: LOST_BAYS, stuck: LOST_STUCK, fire: LOST_FIRE, medic: LOST_MEDIC };

/**
 * GameModel's rules on compact state. `bay` holds the ids of vehicles waiting in
 * bays in dispatch order (= boarding priority); bay indices themselves never
 * matter for the rules.
 */
export class FastGame {
  readonly s: FastStatic;
  /** Fire deadline enforced as a move budget (see the file comment). */
  readonly fireByMoves: boolean;
  state: Uint8Array;
  /** Number of this vehicle's blockers still in the lot. */
  blockCnt: Uint8Array;
  boarded: Uint8Array;
  bay: Int16Array;
  nbay = 0;
  openBays: number;
  qi = 0;
  departed = 0;
  inLot: number;
  status = FG_PLAYING;
  /** LOST_* code while status is FG_LOST. */
  lost = LOST_NONE;
  /** Successful dispatches (taps and lifts): the unit of the emergency budgets. */
  moves = 0;
  /** Per emergency group: clock started, value of `moves` when it started, all aboard. */
  spTrig: Uint8Array;
  spAt: Int32Array;
  spFreed: Uint8Array;

  constructor(s: FastStatic, openBays: number, fireByMoves = true) {
    this.s = s;
    this.fireByMoves = fireByMoves;
    this.state = new Uint8Array(s.n);
    this.blockCnt = new Uint8Array(s.n);
    this.boarded = new Uint8Array(s.n);
    this.bay = new Int16Array(Math.max(1, s.totalBays));
    this.openBays = openBays;
    this.inLot = s.n;
    this.spTrig = new Uint8Array(2);
    this.spAt = new Int32Array(2);
    this.spFreed = new Uint8Array(2);
    for (let i = 0; i < s.n; i++) this.blockCnt[i] = s.blockers[i].length;
  }

  /** Start of `level`, as `new GameModel(level, { fireByMoves })`. */
  static fromLevel(level: LevelDef, fireByMoves = true): FastGame {
    const g = new FastGame(fastStatic(level), level.bays, fireByMoves);
    g.updateSpecials();
    g.checkEnd();
    return g;
  }

  /** The model's current state (live colours / line included). */
  static fromModel(m: GameModel, fireByMoves = true): FastGame {
    const s = withLiveColors(fastStatic(m.level), m);
    const g = new FastGame(s, m.openBayCount(), fireByMoves);
    g.state.set(m.state);
    g.boarded.set(m.boarded);
    g.qi = m.qi;
    g.departed = m.departed;
    g.moves = m.moves;
    g.inLot = 0;
    const inBay: number[] = [];
    for (let i = 0; i < s.n; i++) {
      if (m.state[i] === ST_LOT) g.inLot++;
      else if (m.state[i] === ST_BAY) inBay.push(i);
    }
    inBay.sort((a, b) => m.seq[a] - m.seq[b]);
    for (const id of inBay) g.bay[g.nbay++] = id;
    for (let i = 0; i < s.n; i++) {
      let c = 0;
      for (const j of s.blockers[i]) if (m.state[j] === ST_LOT) c++;
      g.blockCnt[i] = c;
    }
    for (let k = 0; k < 2; k++) {
      const sp = m.special[SP_KINDS[k]];
      if (!sp) continue;
      g.spTrig[k] = sp.triggered ? 1 : 0;
      g.spAt[k] = sp.at;
      g.spFreed[k] = sp.freed ? 1 : 0;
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
    this.state.set(o.state);
    this.blockCnt.set(o.blockCnt);
    this.boarded.set(o.boarded);
    this.bay.set(o.bay);
    this.nbay = o.nbay;
    this.openBays = o.openBays;
    this.qi = o.qi;
    this.departed = o.departed;
    this.inLot = o.inLot;
    this.status = o.status;
    this.lost = o.lost;
    this.moves = o.moves;
    this.spTrig.set(o.spTrig);
    this.spAt.set(o.spAt);
    this.spFreed.set(o.spFreed);
  }

  movable(i: number): boolean {
    return (
      this.state[i] === ST_LOT && this.blockCnt[i] === 0 && this.s.clamp[i] <= this.departed && !this.s.blockedForever[i]
    );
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
    if (id < 0 || id >= this.s.n || !this.movable(id) || this.nbay >= this.openBays) return false;
    this.dispatch(id);
    return true;
  }

  /** Mirrors GameModel.lift (crane: any lot vehicle into a free bay; rescues a clamp gridlock). */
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

  /** Mirrors GameModel.unlockBay (one more open bay; revives a game lost on bays or clamps). */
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
    this.state[id] = ST_BAY;
    this.bay[this.nbay++] = id;
    this.inLot--;
    const bl = this.s.blocks[id];
    for (let k = 0; k < bl.length; k++) this.blockCnt[bl[k]]--;
    this.moves++;
    this.board();
    this.updateSpecials();
    this.checkEnd();
  }

  private board(): void {
    const q = this.s.queue;
    const colors = this.s.colors;
    const seats = this.s.seats;
    const bay = this.bay;
    while (this.qi < this.s.qlen) {
      const c = q[this.qi];
      let k = 0;
      while (k < this.nbay && colors[bay[k]] !== c) k++;
      if (k === this.nbay) break;
      const id = bay[k];
      this.qi++;
      if (++this.boarded[id] >= seats[id]) {
        this.state[id] = ST_GONE;
        this.departed++;
        for (let j = k + 1; j < this.nbay; j++) bay[j - 1] = bay[j];
        this.nbay--;
      }
    }
  }

  /** Has this group's clock a move limit in this game? */
  hasMoveLimit(k: number): boolean {
    return k === SP_MEDIC || this.fireByMoves;
  }

  /** Moves left on a running emergency clock (move-limited groups only), else -1. */
  movesLeft(k: number): number {
    if (this.s.spColor[k] < 0 || !this.spTrig[k] || this.spFreed[k] || !this.hasMoveLimit(k)) return -1;
    return Math.max(0, this.s.spLimit[k] - (this.moves - this.spAt[k]));
  }

  /** GameModel.updateSpecials: start clocks, mark groups freed, enforce move budgets. */
  updateSpecials(): void {
    const s = this.s;
    for (let k = 0; k < 2; k++) {
      if (s.spColor[k] < 0 || this.spFreed[k]) continue;
      const pos = s.spPos[k];
      let first = -1;
      for (let j = 0; j < pos.length; j++) {
        if (pos[j] >= this.qi) {
          first = pos[j];
          break;
        }
      }
      if (first < 0) {
        this.spFreed[k] = 1;
        continue;
      }
      if (!this.spTrig[k] && first - this.qi < TRIGGER_WINDOW) {
        this.spTrig[k] = 1;
        this.spAt[k] = this.moves;
      }
      if (
        this.hasMoveLimit(k) &&
        this.spTrig[k] &&
        this.status === FG_PLAYING &&
        this.moves - this.spAt[k] >= s.spLimit[k]
      ) {
        this.status = FG_LOST;
        this.lost = k === SP_MEDIC ? LOST_MEDIC : LOST_FIRE;
      }
    }
  }

  checkEnd(): void {
    if (this.status !== FG_PLAYING) return;
    if (this.qi >= this.s.qlen && this.inLot === 0 && this.nbay === 0) {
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
   * Exact key of the dynamic state (open bay count is constant during a search).
   * Emergency groups add their phase: waiting, running (with moves used when the
   * clock has a move limit) or freed.
   */
  key(): string {
    let s = String.fromCharCode(this.qi + 48);
    const st = this.state;
    // Pack two vehicles per char (state is 0..2).
    for (let i = 0; i < st.length; i += 2) s += String.fromCharCode(65 + st[i] * 3 + (i + 1 < st.length ? st[i + 1] : 0));
    for (let k = 0; k < this.nbay; k++) {
      const id = this.bay[k];
      s += String.fromCharCode(200 + id, 48 + this.boarded[id]);
    }
    for (let k = 0; k < 2; k++) {
      if (this.s.spColor[k] < 0) continue;
      if (this.spFreed[k]) s += 'F';
      else if (!this.spTrig[k]) s += 'W';
      else s += this.hasMoveLimit(k) ? String.fromCharCode(97 + this.moves - this.spAt[k]) : 'T';
    }
    return s;
  }
}

/** Scratch buffers for move ordering and pruning, sized per static. */
interface Scratch {
  need: Int32Array;
  first: Int32Array;
  count: Int32Array;
  scores: Float64Array;
  /** Bonus per vehicle while an emergency clock runs (group vehicles and what blocks them). */
  urgent: Float64Array;
  mark: Int32Array;
  stack: number[];
  stamp: number;
  moves: number[];
}

function makeScratch(s: FastStatic): Scratch {
  return {
    need: new Int32Array(s.ncolors),
    first: new Int32Array(s.ncolors),
    count: new Int32Array(s.ncolors),
    scores: new Float64Array(s.n),
    urgent: new Float64Array(s.n),
    mark: new Int32Array(s.n),
    stack: [],
    stamp: 0,
    moves: [],
  };
}

/**
 * Lot vehicles that must still be dispatched before emergency group k can be freed:
 * its own vehicles in the lot plus everything (transitively) in their way. Marks them
 * in sc.mark with a fresh stamp and returns the count.
 */
function emergencyNeed(g: FastGame, k: number, sc: Scratch): number {
  const s = g.s;
  const st = ++sc.stamp;
  const stack = sc.stack;
  stack.length = 0;
  let cnt = 0;
  const vs = s.spVehicles[k];
  for (let i = 0; i < vs.length; i++) {
    const v = vs[i];
    if (g.state[v] !== ST_LOT || sc.mark[v] === st) continue;
    sc.mark[v] = st;
    stack.push(v);
  }
  while (stack.length) {
    const v = stack.pop()!;
    cnt++;
    const bl = s.blockers[v];
    for (let j = 0; j < bl.length; j++) {
      const w = bl[j];
      if (g.state[w] !== ST_LOT || sc.mark[w] === st) continue;
      sc.mark[w] = st;
      stack.push(w);
    }
  }
  return cnt;
}

/**
 * True when a running emergency clock can no longer be met: every vehicle of the
 * group still in the lot, and everything in its way, needs a move of its own.
 */
function emergencyHopeless(g: FastGame, sc: Scratch): boolean {
  for (let k = 0; k < 2; k++) {
    const left = g.movesLeft(k);
    if (left < 0) continue;
    if (emergencyNeed(g, k, sc) > left) return true;
  }
  return false;
}

/** How far ahead in the line the move-ordering heuristic looks. */
const LOOK = 40;

/**
 * Legal taps, best first. Front-colour matches first (preferring a capacity the
 * upcoming run of that colour can fill), then by how soon a NEW bus of that colour
 * would receive its first passenger (passengers already claimed by buses in the
 * bays are skipped), then by how many waiting vehicles it unblocks. While an
 * emergency clock runs, its vehicles and whatever blocks them come first.
 * Duplicate moves (interchangeable free vehicles) are dropped.
 */
function orderedMoves(g: FastGame, sc: Scratch, out: number[]): number {
  out.length = 0;
  if (g.status !== FG_PLAYING || g.nbay >= g.openBays) return 0;
  const s = g.s;
  const { need, first, count, scores, urgent } = sc;
  need.fill(0);
  first.fill(-1);
  count.fill(0);
  urgent.fill(0);
  for (let k = 0; k < 2; k++) {
    if (s.spColor[k] < 0 || !g.spTrig[k] || g.spFreed[k]) continue;
    if (emergencyNeed(g, k, sc) === 0) continue;
    const st = sc.stamp;
    for (let i = 0; i < s.n; i++) if (sc.mark[i] === st) urgent[i] += 400;
  }
  for (let k = 0; k < g.nbay; k++) {
    const id = g.bay[k];
    need[s.colors[id]] += s.seats[id] - g.boarded[id];
  }
  const end = Math.min(s.qlen, g.qi + LOOK);
  for (let k = g.qi; k < end; k++) {
    const c = s.queue[k];
    if (need[c] > 0) {
      need[c]--;
      continue;
    }
    if (first[c] < 0) first[c] = k - g.qi;
    count[c]++;
  }
  for (let i = 0; i < s.n; i++) {
    if (!g.movable(i)) continue;
    const c = s.colors[i];
    const seats = s.seats[i];
    // Skip a vehicle interchangeable with one already listed: same colour and
    // capacity, and neither holds anything up.
    let dup = false;
    if (!blocksAny(g, i)) {
      for (const j of out) {
        if (s.colors[j] === c && s.seats[j] === seats && !blocksAny(g, j)) {
          dup = true;
          break;
        }
      }
    }
    if (dup) continue;
    const pos = first[c] < 0 ? LOOK : first[c];
    const avail = count[c];
    // fit: positive when the visible demand can fill this bus.
    const fit = avail >= seats ? seats : avail - seats;
    let unblocks = 0;
    const bl = s.blocks[i];
    for (let k = 0; k < bl.length; k++) if (g.state[bl[k]] === ST_LOT && g.blockCnt[bl[k]] === 1) unblocks++;
    scores[i] = (pos === 0 ? 1000 : 0) - pos * 10 + fit * 1.5 + unblocks * 2 + urgent[i];
    out.push(i);
  }
  out.sort((a, b) => scores[b] - scores[a] || a - b);
  return out.length;
}

function blocksAny(g: FastGame, i: number): boolean {
  const bl = g.s.blocks[i];
  for (let k = 0; k < bl.length; k++) if (g.state[bl[k]] === ST_LOT) return true;
  return false;
}

const now: () => number =
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? () => performance.now() : () => Date.now();

/** Depth-first search on a FastGame (not modified). Honours its emergency budgets. */
export function solveFast(start: FastGame, opts: { maxNodes?: number; timeMs?: number } = {}): SolveResult {
  const maxNodes = opts.maxNodes ?? 300_000;
  const deadline = now() + (opts.timeMs ?? 3000);
  if (start.status === FG_WON) return { status: 'solved', taps: [], nodes: 0 };
  if (start.status === FG_LOST) return { status: 'unsolvable', taps: [], nodes: 0 };
  const s = start.s;
  const sc = makeScratch(s);
  if (emergencyHopeless(start, sc)) return { status: 'unsolvable', taps: [], nodes: 0 };
  const dead = new Set<string>();
  const path: number[] = [];
  const frames: FastGame[] = [start.clone()];
  const moveLists: number[][] = [];
  let nodes = 0;
  let aborted = false;

  const dfs = (depth: number): boolean => {
    const g = frames[depth];
    if (++nodes > maxNodes || ((nodes & 127) === 0 && now() > deadline)) {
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
      if (child.status === FG_LOST) continue;
      const key = child.key();
      if (dead.has(key)) continue;
      if (emergencyHopeless(child, sc)) {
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

  const ok = dfs(0);
  if (ok) return { status: 'solved', taps: path, nodes };
  return { status: aborted ? 'unknown' : 'unsolvable', taps: [], nodes };
}

/** Firefighters still waiting (their deadline can still matter). */
function fireOpen(m: GameModel): boolean {
  const f = m.special.fire;
  return !!f && !f.freed;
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
  return orderedMoves(g, makeScratch(g.s), out) ? out[0] : -1;
}

/** One hint search on a FastGame: a winning first tap, or -1 (with the search status). */
function hintOn(g: FastGame, model: GameModel, deadline: number): { id: number; status: SolveResult['status'] } {
  // Fast path: the player has followed the level's known solution so far.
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
 * Best vehicle to tap next, or -1 if none can move. Returns a tap that keeps the
 * game winnable (emergency budgets included) when one is found within `timeMs`.
 * In live play a fire clock is real time: a line that also meets the fire move
 * budget is preferred, any winning line is accepted. If the position is lost with
 * the open bays but a locked bay remains, returns the first tap of a line that wins
 * once one more bay is opened. Otherwise the heuristic pick.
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

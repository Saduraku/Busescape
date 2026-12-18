/**
 * Search over tap sequences, plus a fast rules engine shared by the generator's
 * difficulty estimator.
 *
 * FastGame re-implements GameModel's INSTANT rules on flat typed arrays so the
 * solver can copy whole states cheaply. tests/solver.test.ts replays thousands of
 * random action sequences through both and asserts they stay identical.
 *
 * Unlocking bays is never part of the search: the solver works with the bays
 * that are open in the state it is given.
 */
import { GameModel, ST_BAY, ST_GONE, ST_LOT, levelStatic, type LevelStatic } from '../core/model';
import type { LevelDef } from '../core/types';

export interface SolveResult {
  status: 'solved' | 'unsolvable' | 'unknown';
  /** Winning tap sequence from the given state (when solved). */
  taps: number[];
  nodes: number;
}

export const FG_PLAYING = 0;
export const FG_WON = 1;
export const FG_LOST = 2;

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
}

const fastCache = new WeakMap<LevelStatic, FastStatic>();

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
  return { ...s, colors: Uint8Array.from(colors), queue: Uint8Array.from(queue), qlen: queue.length, ncolors };
}

/**
 * GameModel's rules on compact state. `bay` holds the ids of vehicles waiting in
 * bays in dispatch order (= boarding priority); bay indices themselves never
 * matter for the rules.
 */
export class FastGame {
  readonly s: FastStatic;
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

  constructor(s: FastStatic, openBays: number) {
    this.s = s;
    this.state = new Uint8Array(s.n);
    this.blockCnt = new Uint8Array(s.n);
    this.boarded = new Uint8Array(s.n);
    this.bay = new Int16Array(Math.max(1, s.totalBays));
    this.openBays = openBays;
    this.inLot = s.n;
    for (let i = 0; i < s.n; i++) this.blockCnt[i] = s.blockers[i].length;
  }

  static fromLevel(level: LevelDef): FastGame {
    const g = new FastGame(fastStatic(level), level.bays);
    g.checkEnd();
    return g;
  }

  static fromModel(m: GameModel): FastGame {
    const s = withLiveColors(fastStatic(m.level), m);
    const g = new FastGame(s, m.openBayCount());
    g.state.set(m.state);
    g.boarded.set(m.boarded);
    g.qi = m.qi;
    g.departed = m.departed;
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
    g.status = m.status === 'won' ? FG_WON : m.status === 'lost' ? FG_LOST : FG_PLAYING;
    return g;
  }

  clone(): FastGame {
    const g = new FastGame(this.s, this.openBays);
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
    this.state[id] = ST_BAY;
    this.bay[this.nbay++] = id;
    this.inLot--;
    const bl = this.s.blocks[id];
    for (let k = 0; k < bl.length; k++) this.blockCnt[bl[k]]--;
    this.board();
    this.checkEnd();
    return true;
  }

  /** Mirrors GameModel.unlockBay (one more open bay, revives a 'lost' game). */
  unlock(): boolean {
    if (this.openBays >= this.s.totalBays) return false;
    this.openBays++;
    if (this.status === FG_LOST) this.status = FG_PLAYING;
    this.checkEnd();
    return true;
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

  checkEnd(): void {
    if (this.status !== FG_PLAYING) return;
    if (this.qi >= this.s.qlen && this.inLot === 0 && this.nbay === 0) {
      this.status = FG_WON;
      return;
    }
    if (this.nbay >= this.openBays) {
      this.status = FG_LOST;
      return;
    }
    for (let i = 0; i < this.s.n; i++) if (this.movable(i)) return;
    this.status = FG_LOST;
  }

  /** Exact key of the dynamic state (open bay count is constant during a search). */
  key(): string {
    let s = String.fromCharCode(this.qi + 48);
    const st = this.state;
    // Pack two vehicles per char (state is 0..2).
    for (let i = 0; i < st.length; i += 2) s += String.fromCharCode(65 + st[i] * 3 + (i + 1 < st.length ? st[i + 1] : 0));
    for (let k = 0; k < this.nbay; k++) {
      const id = this.bay[k];
      s += String.fromCharCode(200 + id, 48 + this.boarded[id]);
    }
    return s;
  }
}

/** Scratch buffers for move ordering, sized per static. */
interface Scratch {
  need: Int32Array;
  first: Int32Array;
  count: Int32Array;
  scores: Float64Array;
  moves: number[];
}

function makeScratch(s: FastStatic): Scratch {
  return {
    need: new Int32Array(s.ncolors),
    first: new Int32Array(s.ncolors),
    count: new Int32Array(s.ncolors),
    scores: new Float64Array(s.n),
    moves: [],
  };
}

/** How far ahead in the line the move-ordering heuristic looks. */
const LOOK = 40;

/**
 * Legal taps, best first. Front-colour matches first (preferring a capacity the
 * upcoming run of that colour can fill), then by how soon a NEW bus of that colour
 * would receive its first passenger (passengers already claimed by buses in the
 * bays are skipped), then by how many waiting vehicles it unblocks.
 * Duplicate moves (interchangeable free vehicles) are dropped.
 */
function orderedMoves(g: FastGame, sc: Scratch, out: number[]): number {
  out.length = 0;
  if (g.status !== FG_PLAYING || g.nbay >= g.openBays) return 0;
  const s = g.s;
  const { need, first, count, scores } = sc;
  need.fill(0);
  first.fill(-1);
  count.fill(0);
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
    scores[i] = (pos === 0 ? 1000 : 0) - pos * 10 + fit * 1.5 + unblocks * 2;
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

/** Depth-first search on a FastGame (not modified). */
export function solveFast(start: FastGame, opts: { maxNodes?: number; timeMs?: number } = {}): SolveResult {
  const maxNodes = opts.maxNodes ?? 300_000;
  const deadline = now() + (opts.timeMs ?? 3000);
  if (start.status === FG_WON) return { status: 'solved', taps: [], nodes: 0 };
  if (start.status === FG_LOST) return { status: 'unsolvable', taps: [], nodes: 0 };
  const s = start.s;
  const sc = makeScratch(s);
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

/** Search for a winning tap sequence from `start` (which is not modified). */
export function solve(start: GameModel, opts: { maxNodes?: number; timeMs?: number } = {}): SolveResult {
  return solveFast(FastGame.fromModel(start), opts);
}

/** The heuristic's favourite legal tap (no search); -1 when nothing is tappable. */
export function heuristicMove(g: FastGame): number {
  const out: number[] = [];
  return orderedMoves(g, makeScratch(g.s), out) ? out[0] : -1;
}

/**
 * Best vehicle to tap next, or -1 if none can move. Returns a tap that keeps the
 * game winnable when one is found within `timeMs`. If the position is already
 * lost with the open bays but a locked bay remains, returns the first tap of a
 * line that wins once one more bay is opened. Otherwise the heuristic pick.
 */
export function hint(model: GameModel, timeMs = 150): number {
  if (model.status !== 'playing' || model.freeBay() < 0) return -1;
  const g = FastGame.fromModel(model);
  const t0 = now();

  // Fast path: the player has followed the level's known solution so far.
  const sol = model.level.meta?.solution;
  const taps: number[] = [];
  for (const a of model.actions) if (a.t === 'tap') taps.push(a.id);
  if (sol && taps.length < sol.length && taps.every((id, i) => sol[i] === id)) {
    const probe = g.clone();
    let k = taps.length;
    while (k < sol.length && probe.tap(sol[k])) k++;
    if (probe.status === FG_WON) return sol[taps.length];
  }

  const r = solveFast(g, { timeMs: Math.max(1, timeMs - (now() - t0)), maxNodes: 2_000_000 });
  if (r.status === 'solved' && r.taps.length) return r.taps[0];
  // Lost without help: point at the line that works once the player opens a locked bay.
  if (r.status === 'unsolvable' && g.openBays < g.s.totalBays) {
    const more = g.clone();
    more.unlock();
    const left = timeMs - (now() - t0);
    if (left > 1) {
      const r2 = solveFast(more, { timeMs: left, maxNodes: 2_000_000 });
      if (r2.status === 'solved' && r2.taps.length && g.movable(r2.taps[0])) return r2.taps[0];
    }
  }
  return heuristicMove(g);
}


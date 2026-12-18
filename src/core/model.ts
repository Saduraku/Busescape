/**
 * Authoritative game rules.
 *
 * The model uses INSTANT semantics: a successful tap moves the vehicle straight
 * into a free bay, boards every passenger that can board, and immediately frees
 * the bay of any vehicle that fills up. Rendering replays those consequences on
 * a timeline (see render/scene.ts), so the model never waits on animation. This
 * keeps the live game, the solver, the generator and undo (which is a replay of
 * the action log) on exactly the same rules.
 *
 * Boarding rule: the passenger at the front of the line boards the bay vehicle of
 * the same colour that was dispatched EARLIEST and still has a free seat. Boarding
 * repeats until the front passenger has no matching vehicle.
 */
import { aabbOBB, forwardSweep, makeOBB, obbOverlap, sweepInterval, type OBB } from './geometry';
import { KIND_SPECS } from './vehicles';
import type { ColorId, LevelDef } from './types';

export const ST_LOT = 0;
export const ST_BAY = 1;
export const ST_GONE = 2;

export type GameEvent =
  /** Vehicle left the lot and is headed to `bay`. */
  | { t: 'dispatch'; id: number; bay: number }
  /** Passenger at line index `q` boards vehicle `id`, taking seat number `seat` (0-based). */
  | { t: 'board'; id: number; bay: number; q: number; seat: number; color: ColorId }
  /** Vehicle is full and leaves; its bay is free again. */
  | { t: 'depart'; id: number; bay: number }
  /** A mystery vehicle's colour became visible. */
  | { t: 'reveal'; id: number }
  /** A clamped vehicle's clamp counter reached zero. */
  | { t: 'unclamp'; id: number }
  | { t: 'bayUnlocked'; bay: number }
  | { t: 'won' }
  | { t: 'lost'; reason: LostReason };

export type LostReason = 'bays' | 'stuck';

export type TapResult =
  | { ok: true; bay: number }
  | { ok: false; reason: 'blocked'; blocker: number; dist: number }
  | { ok: false; reason: 'obstacle'; dist: number }
  | { ok: false; reason: 'clamped'; left: number }
  | { ok: false; reason: 'nobay' }
  | { ok: false; reason: 'over' }
  | { ok: false; reason: 'gone' };

export type Action = { t: 'tap'; id: number } | { t: 'unlock' };

/** Per-level data that never changes during play. Cached per LevelDef object. */
export interface LevelStatic {
  level: LevelDef;
  n: number;
  seats: Uint8Array;
  colors: Uint8Array;
  obbs: OBB[];
  /** blockers[i] = ids of vehicles whose bodies intersect vehicle i's forward exit path. */
  blockers: number[][];
  /** Inverse of blockers: blocks[j] = vehicles that vehicle j is blocking. */
  blocks: number[][];
  /** Vehicle path crosses a static obstacle (level is broken if any is set). */
  blockedForever: Uint8Array;
  clamp: Uint16Array;
  mystery: Uint8Array;
  totalBays: number;
  obstacleOBBs: OBB[];
}

const staticCache = new WeakMap<LevelDef, LevelStatic>();

export function vehicleOBB(level: LevelDef, id: number): OBB {
  const v = level.vehicles[id];
  const k = KIND_SPECS[v.kind];
  return makeOBB(v.x, v.y, v.dir, k.length, k.width);
}

export function levelStatic(level: LevelDef): LevelStatic {
  const cached = staticCache.get(level);
  if (cached) return cached;
  const n = level.vehicles.length;
  const seats = new Uint8Array(n);
  const colors = new Uint8Array(n);
  const clamp = new Uint16Array(n);
  const mystery = new Uint8Array(n);
  const obbs: OBB[] = [];
  for (let i = 0; i < n; i++) {
    const v = level.vehicles[i];
    if (v.id !== i) throw new Error(`vehicle id ${v.id} at index ${i}`);
    seats[i] = KIND_SPECS[v.kind].seats;
    colors[i] = v.color;
    clamp[i] = v.clamp ?? 0;
    mystery[i] = v.mystery ? 1 : 0;
    obbs.push(vehicleOBB(level, i));
  }
  const obstacleOBBs = (level.obstacles ?? []).map((o) => aabbOBB(o.x, o.y, o.w, o.h));
  const reach = level.lotW + level.lotH + 8;
  const blockers: number[][] = [];
  const blocks: number[][] = Array.from({ length: n }, () => []);
  const blockedForever = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const path = forwardSweep(obbs[i], reach);
    const list: number[] = [];
    for (let j = 0; j < n; j++) {
      if (j !== i && obbOverlap(path, obbs[j])) {
        list.push(j);
        blocks[j].push(i);
      }
    }
    blockers.push(list);
    for (const o of obstacleOBBs) if (obbOverlap(path, o)) blockedForever[i] = 1;
  }
  const st: LevelStatic = {
    level,
    n,
    seats,
    colors,
    obbs,
    blockers,
    blocks,
    blockedForever,
    clamp,
    mystery,
    totalBays: level.bays + level.lockedBays,
    obstacleOBBs,
  };
  staticCache.set(level, st);
  return st;
}

export interface ModelOptions {
  /** Record GameEvents for the renderer (default true). Solvers turn this off. */
  events?: boolean;
}

export class GameModel {
  readonly st: LevelStatic;
  readonly level: LevelDef;
  /** ST_LOT | ST_BAY | ST_GONE per vehicle. */
  state: Uint8Array;
  /** Bay index per vehicle while in a bay, else -1. */
  vbay: Int8Array;
  boarded: Uint8Array;
  revealed: Uint8Array;
  /** Dispatch order stamp (boarding priority), 0 while in the lot. */
  seq: Int32Array;
  /** Vehicle id per bay, -1 when empty. */
  bays: Int16Array;
  bayOpen: Uint8Array;
  /** Index of the passenger at the front of the line. */
  qi = 0;
  departed = 0;
  inLot: number;
  status: 'playing' | 'won' | 'lost' = 'playing';
  lostReason: LostReason | null = null;
  actions: Action[] = [];
  private seqCounter = 0;
  private events: GameEvent[] | null;

  constructor(level: LevelDef, opts: ModelOptions = {}) {
    this.level = level;
    this.st = levelStatic(level);
    const n = this.st.n;
    this.state = new Uint8Array(n);
    this.vbay = new Int8Array(n).fill(-1);
    this.boarded = new Uint8Array(n);
    this.revealed = new Uint8Array(n);
    this.seq = new Int32Array(n);
    this.bays = new Int16Array(this.st.totalBays).fill(-1);
    this.bayOpen = new Uint8Array(this.st.totalBays);
    for (let b = 0; b < level.bays; b++) this.bayOpen[b] = 1;
    this.inLot = n;
    this.events = opts.events === false ? null : [];
    for (let i = 0; i < n; i++) {
      this.revealed[i] = !this.st.mystery[i] || this.isPathFree(i) ? 1 : 0;
    }
    this.checkEnd();
  }

  /** Deep copy. Event recording is off in the copy unless requested. */
  clone(events = false): GameModel {
    const m = Object.create(GameModel.prototype) as GameModel;
    Object.assign(m, {
      st: this.st,
      level: this.level,
      state: this.state.slice(),
      vbay: this.vbay.slice(),
      boarded: this.boarded.slice(),
      revealed: this.revealed.slice(),
      seq: this.seq.slice(),
      bays: this.bays.slice(),
      bayOpen: this.bayOpen.slice(),
      qi: this.qi,
      departed: this.departed,
      inLot: this.inLot,
      status: this.status,
      lostReason: this.lostReason,
      actions: this.actions.slice(),
      seqCounter: this.seqCounter,
      events: events ? [] : null,
    });
    return m;
  }

  /** Rebuild a model by replaying an action log from the start (used by undo). */
  static replay(level: LevelDef, actions: readonly Action[], opts: ModelOptions = {}): GameModel {
    const m = new GameModel(level, { events: false });
    for (const a of actions) {
      if (a.t === 'tap') m.tap(a.id);
      else m.unlockBay();
    }
    if (opts.events !== false) m.events = [];
    return m;
  }

  get queueLength(): number {
    return this.level.queue.length;
  }

  get remainingPassengers(): number {
    return this.level.queue.length - this.qi;
  }

  frontColor(): ColorId {
    return this.qi < this.level.queue.length ? this.level.queue[this.qi] : -1;
  }

  isPathFree(id: number): boolean {
    if (this.st.blockedForever[id]) return false;
    for (const j of this.st.blockers[id]) if (this.state[j] === ST_LOT) return false;
    return true;
  }

  clampLeft(id: number): number {
    const c = this.st.clamp[id];
    return c > this.departed ? c - this.departed : 0;
  }

  /** In the lot, path clear and not clamped. Ignores bay availability. */
  isMovable(id: number): boolean {
    return this.state[id] === ST_LOT && this.clampLeft(id) === 0 && this.isPathFree(id);
  }

  freeBay(): number {
    for (let b = 0; b < this.bays.length; b++) if (this.bayOpen[b] && this.bays[b] < 0) return b;
    return -1;
  }

  openBayCount(): number {
    let c = 0;
    for (let b = 0; b < this.bayOpen.length; b++) c += this.bayOpen[b];
    return c;
  }

  lockedBayCount(): number {
    return this.bayOpen.length - this.openBayCount();
  }

  /** Vehicles that a tap would dispatch right now. */
  tappable(): number[] {
    if (this.status !== 'playing' || this.freeBay() < 0) return [];
    const out: number[] = [];
    for (let i = 0; i < this.st.n; i++) if (this.isMovable(i)) out.push(i);
    return out;
  }

  /** Nearest thing in the vehicle's way, measured as how far it can roll before contact. */
  firstHit(id: number): { blocker: number; dist: number } | null {
    const o = this.st.obbs[id];
    let best: { blocker: number; dist: number } | null = null;
    for (const j of this.st.blockers[id]) {
      if (this.state[j] !== ST_LOT) continue;
      const iv = sweepInterval(o, o.ux, o.uy, this.st.obbs[j]);
      if (iv && (!best || iv[0] < best.dist)) best = { blocker: j, dist: iv[0] };
    }
    if (this.st.blockedForever[id]) {
      for (const ob of this.st.obstacleOBBs) {
        const iv = sweepInterval(o, o.ux, o.uy, ob);
        if (iv && (!best || iv[0] < best.dist)) best = { blocker: -1, dist: iv[0] };
      }
    }
    return best;
  }

  tap(id: number): TapResult {
    if (this.status !== 'playing') return { ok: false, reason: 'over' };
    if (id < 0 || id >= this.st.n || this.state[id] !== ST_LOT) return { ok: false, reason: 'gone' };
    const left = this.clampLeft(id);
    if (left > 0) return { ok: false, reason: 'clamped', left };
    if (!this.isPathFree(id)) {
      const hit = this.firstHit(id);
      if (hit && hit.blocker >= 0) return { ok: false, reason: 'blocked', blocker: hit.blocker, dist: hit.dist };
      return { ok: false, reason: 'obstacle', dist: hit ? hit.dist : 0 };
    }
    const bay = this.freeBay();
    if (bay < 0) return { ok: false, reason: 'nobay' };

    this.state[id] = ST_BAY;
    this.vbay[id] = bay;
    this.bays[bay] = id;
    this.seq[id] = ++this.seqCounter;
    this.inLot--;
    this.actions.push({ t: 'tap', id });
    this.events?.push({ t: 'dispatch', id, bay });
    this.updateReveals(id);
    this.board();
    this.checkEnd();
    return { ok: true, bay };
  }

  /** Open one locked bay. Returns its index, or -1 if none are locked. */
  unlockBay(): number {
    for (let b = 0; b < this.bayOpen.length; b++) {
      if (!this.bayOpen[b]) {
        this.bayOpen[b] = 1;
        this.actions.push({ t: 'unlock' });
        this.events?.push({ t: 'bayUnlocked', bay: b });
        if (this.status === 'lost') {
          this.status = 'playing';
          this.lostReason = null;
        }
        this.checkEnd();
        return b;
      }
    }
    return -1;
  }

  /** Pull and clear pending events. */
  drain(): GameEvent[] {
    if (!this.events) return [];
    const e = this.events;
    this.events = [];
    return e;
  }

  private updateReveals(movedId: number): void {
    for (const j of this.st.blocks[movedId]) {
      if (!this.revealed[j] && this.state[j] === ST_LOT && this.isPathFree(j)) {
        this.revealed[j] = 1;
        this.events?.push({ t: 'reveal', id: j });
      }
    }
  }

  private board(): void {
    const q = this.level.queue;
    const n = this.st.n;
    while (this.qi < q.length) {
      const c = q[this.qi];
      let pick = -1;
      for (let b = 0; b < this.bays.length; b++) {
        const id = this.bays[b];
        if (id < 0 || this.st.colors[id] !== c || this.boarded[id] >= this.st.seats[id]) continue;
        if (pick < 0 || this.seq[id] < this.seq[pick]) pick = id;
      }
      if (pick < 0) break;
      const seat = this.boarded[pick]++;
      const bay = this.vbay[pick];
      this.events?.push({ t: 'board', id: pick, bay, q: this.qi, seat, color: c });
      this.qi++;
      if (this.boarded[pick] >= this.st.seats[pick]) {
        this.state[pick] = ST_GONE;
        this.bays[bay] = -1;
        this.vbay[pick] = -1;
        this.departed++;
        this.events?.push({ t: 'depart', id: pick, bay });
        if (this.events) {
          for (let i = 0; i < n; i++) {
            if (this.state[i] === ST_LOT && this.st.clamp[i] === this.departed) this.events.push({ t: 'unclamp', id: i });
          }
        }
      }
    }
  }

  private checkEnd(): void {
    if (this.status !== 'playing') return;
    if (this.qi >= this.level.queue.length) {
      let allGone = true;
      for (let i = 0; i < this.st.n; i++) if (this.state[i] !== ST_GONE) allGone = false;
      if (allGone) {
        this.status = 'won';
        this.events?.push({ t: 'won' });
        return;
      }
    }
    if (this.freeBay() < 0) {
      this.lose('bays');
      return;
    }
    for (let i = 0; i < this.st.n; i++) if (this.isMovable(i)) return;
    // A free bay but nothing can move: only clamps (or a broken level) cause this.
    this.lose('stuck');
  }

  private lose(reason: LostReason): void {
    this.status = 'lost';
    this.lostReason = reason;
    this.events?.push({ t: 'lost', reason });
  }

  /** Compact key of the dynamic state, for solver memoisation. */
  key(): string {
    let s = this.qi + '|';
    for (let i = 0; i < this.st.n; i++) s += this.state[i];
    // Bay contents in dispatch order with fill levels (bay index itself is irrelevant).
    const inBay: number[] = [];
    for (let b = 0; b < this.bays.length; b++) if (this.bays[b] >= 0) inBay.push(this.bays[b]);
    inBay.sort((a, b) => this.seq[a] - this.seq[b]);
    s += '|';
    for (const id of inBay) s += id + ':' + this.boarded[id] + ',';
    s += '|' + this.openBayCount();
    return s;
  }
}

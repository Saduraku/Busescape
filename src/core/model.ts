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
import { Rng } from './rng';
import { isSpecialColor } from './palette';
import type { ColorId, LevelDef } from './types';

export const ST_LOT = 0;
export const ST_BAY = 1;
export const ST_GONE = 2;

export type GameEvent =
  /** Vehicle left the lot and is headed to `bay` (lift = carried by the crane booster). */
  | { t: 'dispatch'; id: number; bay: number; lift?: boolean }
  /** Shuffle booster changed the colours of these lot vehicles. */
  | { t: 'recolor'; ids: number[] }
  /** Sort booster reordered the waiting line from index `from`; perm[k] = old offset of the passenger now at offset k. */
  | { t: 'sorted'; from: number; perm: number[] }
  /** Passenger at line index `q` boards vehicle `id`, taking seat number `seat` (0-based). */
  | { t: 'board'; id: number; bay: number; q: number; seat: number; color: ColorId }
  /** Vehicle is full and leaves; its bay is free again. */
  | { t: 'depart'; id: number; bay: number }
  /** A mystery vehicle's colour became visible. */
  | { t: 'reveal'; id: number }
  /** A clamped vehicle's clamp counter reached zero. */
  | { t: 'unclamp'; id: number }
  | { t: 'bayUnlocked'; bay: number }
  /** Emergency passengers' clock started / they were all freed. */
  | { t: 'special'; kind: SpecialKind; state: 'start' | 'done' }
  | { t: 'won' }
  | { t: 'lost'; reason: LostReason };

export type LostReason = 'bays' | 'stuck' | 'fire' | 'medic';

/** Emergency passengers start their clock once the first is this close to the front. */
export const TRIGGER_WINDOW = 20;

export type SpecialKind = 'fire' | 'medic';

export interface SpecialState {
  color: number;
  /** Move budget (medic always; fire only when ModelOptions.fireByMoves). */
  limit: number;
  triggered: boolean;
  /** Value of `moves` when the clock started. */
  at: number;
  freed: boolean;
}

export type TapResult =
  | { ok: true; bay: number }
  | { ok: false; reason: 'blocked'; blocker: number; dist: number }
  | { ok: false; reason: 'obstacle'; dist: number }
  | { ok: false; reason: 'clamped'; left: number }
  | { ok: false; reason: 'nobay' }
  | { ok: false; reason: 'over' }
  | { ok: false; reason: 'gone' };

export type Action =
  | { t: 'tap'; id: number }
  | { t: 'unlock' }
  /** Booster: re-deal colours among same-capacity buses still in the lot. */
  | { t: 'shuffle'; seed: number }
  /** Booster (shuffle, solver-guided): swap colours between pairs of same-capacity lot buses. */
  | { t: 'swap'; pairs: [number, number][] }
  /** Booster: passengers whose colour has a free seat in a bay move to the front. */
  | { t: 'sort' }
  /** Booster: crane lifts a bus from the lot straight into a bay. */
  | { t: 'lift'; id: number };

export type LiftResult = { ok: true; bay: number } | { ok: false; reason: 'nobay' | 'over' | 'gone' };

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
  /**
   * Enforce the fire engine deadline as a move budget (specials.fire.moves) instead of
   * waiting for fireTimeout(). Solvers, the generator and solution checks use this.
   */
  fireByMoves?: boolean;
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
  /** Current colour of each vehicle (the Shuffle booster can change these). */
  colors: Uint8Array;
  /** The passenger line (the Sort booster can reorder the not-yet-boarded part). */
  queue: number[];
  /** Index of the passenger at the front of the line. */
  qi = 0;
  departed = 0;
  inLot: number;
  status: 'playing' | 'won' | 'lost' = 'playing';
  lostReason: LostReason | null = null;
  actions: Action[] = [];
  /** Successful dispatches (taps that sent a bus, crane lifts): the unit of the medic budget. */
  moves = 0;
  special: Partial<Record<SpecialKind, SpecialState>> = {};
  fireByMoves = false;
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
    this.colors = this.st.colors.slice();
    this.queue = level.queue.slice();
    this.inLot = n;
    this.events = opts.events === false ? null : [];
    this.fireByMoves = !!opts.fireByMoves;
    for (let i = 0; i < n; i++) {
      this.revealed[i] = !this.st.mystery[i] || this.isPathFree(i) ? 1 : 0;
    }
    const sp = level.specials;
    if (sp?.fire) this.special.fire = { color: sp.fire.color, limit: sp.fire.moves, triggered: false, at: 0, freed: false };
    if (sp?.medic) this.special.medic = { color: sp.medic.color, limit: sp.medic.moves, triggered: false, at: 0, freed: false };
    this.updateSpecials();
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
      colors: this.colors.slice(),
      queue: this.queue.slice(),
      qi: this.qi,
      departed: this.departed,
      inLot: this.inLot,
      status: this.status,
      lostReason: this.lostReason,
      actions: this.actions.slice(),
      moves: this.moves,
      special: {
        fire: this.special.fire ? { ...this.special.fire } : undefined,
        medic: this.special.medic ? { ...this.special.medic } : undefined,
      },
      fireByMoves: this.fireByMoves,
      seqCounter: this.seqCounter,
      events: events ? [] : null,
    });
    return m;
  }

  /** Rebuild a model by replaying an action log from the start (used by undo). */
  static replay(level: LevelDef, actions: readonly Action[], opts: ModelOptions = {}): GameModel {
    const m = new GameModel(level, { events: false, fireByMoves: opts.fireByMoves });
    for (const a of actions) m.apply(a);
    if (opts.events !== false) m.events = [];
    return m;
  }

  /** Apply any logged action (used by replay). */
  apply(a: Action): void {
    switch (a.t) {
      case 'tap':
        this.tap(a.id);
        break;
      case 'unlock':
        this.unlockBay();
        break;
      case 'shuffle':
        this.shuffle(a.seed);
        break;
      case 'swap':
        this.swapColors(a.pairs);
        break;
      case 'sort':
        this.sortLine();
        break;
      case 'lift':
        this.lift(a.id);
        break;
    }
  }

  get queueLength(): number {
    return this.queue.length;
  }

  get remainingPassengers(): number {
    return this.queue.length - this.qi;
  }

  frontColor(): ColorId {
    return this.qi < this.queue.length ? this.queue[this.qi] : -1;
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
    this.actions.push({ t: 'tap', id });
    this.dispatch(id, bay, false);
    return { ok: true, bay };
  }

  /** Crane booster: move any lot bus (blocked or clamped) straight into a free bay. */
  lift(id: number): LiftResult {
    // The crane can also rescue a clamp gridlock (lost: 'stuck' always has a free bay).
    const rescue = this.status === 'lost' && this.lostReason === 'stuck';
    if (this.status !== 'playing' && !rescue) return { ok: false, reason: 'over' };
    if (id < 0 || id >= this.st.n || this.state[id] !== ST_LOT) return { ok: false, reason: 'gone' };
    const bay = this.freeBay();
    if (bay < 0) return { ok: false, reason: 'nobay' };
    if (rescue) {
      this.status = 'playing';
      this.lostReason = null;
    }
    this.actions.push({ t: 'lift', id });
    this.dispatch(id, bay, true);
    return { ok: true, bay };
  }

  private dispatch(id: number, bay: number, lift: boolean): void {
    this.state[id] = ST_BAY;
    this.vbay[id] = bay;
    this.bays[bay] = id;
    this.seq[id] = ++this.seqCounter;
    this.inLot--;
    this.revealed[id] = 1;
    this.events?.push(lift ? { t: 'dispatch', id, bay, lift: true } : { t: 'dispatch', id, bay });
    this.moves++;
    this.updateReveals(id);
    this.board();
    this.updateSpecials();
    this.checkEnd();
  }

  /** Track emergency passengers: start their clock, mark them freed, enforce move budgets. */
  private updateSpecials(): void {
    for (const kind of ['medic', 'fire'] as const) {
      const s = this.special[kind];
      if (!s || s.freed) continue;
      let first = -1;
      for (let i = this.qi; i < this.queue.length; i++) {
        if (this.queue[i] === s.color) {
          first = i;
          break;
        }
      }
      if (first < 0) {
        s.freed = true;
        this.events?.push({ t: 'special', kind, state: 'done' });
        continue;
      }
      if (!s.triggered && first - this.qi < TRIGGER_WINDOW) {
        s.triggered = true;
        s.at = this.moves;
        this.events?.push({ t: 'special', kind, state: 'start' });
      }
      const byMoves = kind === 'medic' || this.fireByMoves;
      if (byMoves && s.triggered && this.status === 'playing' && this.moves - s.at >= s.limit) this.lose(kind);
    }
  }

  /** Moves left for an emergency group whose clock is running, else -1. */
  movesLeft(kind: SpecialKind): number {
    const s = this.special[kind];
    if (!s || !s.triggered || s.freed) return -1;
    return Math.max(0, s.limit - (this.moves - s.at));
  }

  /** The real-time fire deadline passed (called by the app). */
  fireTimeout(): void {
    const s = this.special.fire;
    if (this.status !== 'playing' || !s || !s.triggered || s.freed) return;
    this.lose('fire');
  }

  /**
   * Shuffle booster: randomly re-deal colours among buses still in the lot that have the
   * same capacity, so every colour keeps exactly the seats its passengers need.
   * Returns the ids whose colour changed (empty = nothing could change, action not logged).
   */
  shuffle(seed: number): number[] {
    if (this.status !== 'playing') return [];
    const rng = new Rng(seed);
    const groups = new Map<number, number[]>();
    for (let i = 0; i < this.st.n; i++) {
      // Emergency vehicles keep their crews: never part of a colour re-deal.
      if (this.state[i] !== ST_LOT || isSpecialColor(this.colors[i])) continue;
      const g = groups.get(this.st.seats[i]);
      if (g) g.push(i);
      else groups.set(this.st.seats[i], [i]);
    }
    const changed: number[] = [];
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      const cols = ids.map((i) => this.colors[i]);
      if (cols.every((c) => c === cols[0])) continue;
      // Try a few times to get an arrangement that actually differs.
      let perm = cols;
      for (let attempt = 0; attempt < 6; attempt++) {
        perm = rng.shuffle(cols.slice());
        if (perm.some((c, k) => c !== cols[k])) break;
      }
      ids.forEach((id, k) => {
        if (this.colors[id] !== perm[k]) {
          this.colors[id] = perm[k];
          changed.push(id);
        }
      });
    }
    if (!changed.length) return [];
    this.actions.push({ t: 'shuffle', seed });
    this.events?.push({ t: 'recolor', ids: changed });
    return changed;
  }

  /**
   * Swap the colours of each pair of buses. Both must still be in the lot and have the
   * same capacity, so per-colour seat totals are unchanged. Invalid pairs are skipped.
   * Returns the ids whose colour changed (empty = nothing logged).
   */
  swapColors(pairs: readonly (readonly [number, number])[]): number[] {
    if (this.status !== 'playing') return [];
    const done: [number, number][] = [];
    const changed = new Set<number>();
    for (const [i, j] of pairs) {
      if (i === j || i < 0 || j < 0 || i >= this.st.n || j >= this.st.n) continue;
      if (this.state[i] !== ST_LOT || this.state[j] !== ST_LOT) continue;
      if (this.st.seats[i] !== this.st.seats[j] || this.colors[i] === this.colors[j]) continue;
      if (isSpecialColor(this.colors[i]) || isSpecialColor(this.colors[j])) continue;
      const c = this.colors[i];
      this.colors[i] = this.colors[j];
      this.colors[j] = c;
      done.push([i, j]);
      changed.add(i);
      changed.add(j);
    }
    if (!done.length) return [];
    const ids = [...changed];
    this.actions.push({ t: 'swap', pairs: done });
    this.events?.push({ t: 'recolor', ids });
    return ids;
  }

  /**
   * Sort booster: stable-partition the waiting line so passengers who have a free seat on a
   * bus already in a bay come first, then boards them. Returns false when nobody could move.
   */
  sortLine(): boolean {
    if (this.status !== 'playing' && !(this.status === 'lost' && this.lostReason === 'bays')) return false;
    const free = new Map<number, number>();
    for (let b = 0; b < this.bays.length; b++) {
      const id = this.bays[b];
      if (id < 0) continue;
      const c = this.colors[id];
      free.set(c, (free.get(c) ?? 0) + this.st.seats[id] - this.boarded[id]);
    }
    const front: number[] = [];
    const rest: number[] = [];
    for (let k = this.qi; k < this.queue.length; k++) {
      const c = this.queue[k];
      const f = free.get(c) ?? 0;
      if (f > 0) {
        free.set(c, f - 1);
        front.push(k - this.qi);
      } else rest.push(k - this.qi);
    }
    if (!front.length) return false;
    const perm = front.concat(rest);
    const old = this.queue.slice(this.qi);
    for (let k = 0; k < perm.length; k++) this.queue[this.qi + k] = old[perm[k]];
    if (this.status === 'lost') {
      this.status = 'playing';
      this.lostReason = null;
    }
    this.actions.push({ t: 'sort' });
    this.events?.push({ t: 'sorted', from: this.qi, perm });
    this.board();
    this.updateSpecials();
    this.checkEnd();
    return true;
  }

  /** Open one locked bay. Returns its index, or -1 if none are locked. */
  unlockBay(): number {
    for (let b = 0; b < this.bayOpen.length; b++) {
      if (!this.bayOpen[b]) {
        this.bayOpen[b] = 1;
        this.actions.push({ t: 'unlock' });
        this.events?.push({ t: 'bayUnlocked', bay: b });
        if (this.status === 'lost' && (this.lostReason === 'bays' || this.lostReason === 'stuck')) {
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
    const q = this.queue;
    const n = this.st.n;
    while (this.qi < q.length) {
      const c = q[this.qi];
      let pick = -1;
      for (let b = 0; b < this.bays.length; b++) {
        const id = this.bays[b];
        if (id < 0 || this.colors[id] !== c || this.boarded[id] >= this.st.seats[id]) continue;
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
    if (this.qi >= this.queue.length) {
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
    // Boosters can change colours / line order; include them only when they differ from the level.
    for (const kind of ['fire', 'medic'] as const) {
      const sp = this.special[kind];
      if (sp) s += '|' + (sp.freed ? 'F' : sp.triggered ? 'T' + (this.moves - sp.at) : 'W');
    }
    if (this.actions.some((a) => a.t === 'shuffle' || a.t === 'sort' || a.t === 'swap')) {
      s += '|' + Array.from(this.colors).join('') + '|' + this.queue.slice(this.qi).join('');
    }
    return s;
  }
}

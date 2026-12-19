/**
 * Authoritative game rules.
 *
 * The model uses INSTANT semantics: a successful tap moves the vehicle straight
 * into a free bay, boards every passenger that can board, and immediately frees
 * the bay of any vehicle that fills up. Rendering replays those consequences on
 * a timeline (see render/scene.ts), so the model never waits on animation. This
 * keeps the live game, the solver and the generator on exactly the same rules.
 *
 * Boarding rule: a passenger at the front of a line boards the bay vehicle of the same
 * colour that was dispatched EARLIEST and still has a free seat. Single-line levels have
 * one line. Multi-line levels have three: in 'free' mode the front of any line may board
 * (leftmost line first), in 'lights' mode only the green line boards and the light moves
 * one line to the right (wrapping) after every `switchEvery` boardings from it.
 *
 * Emergency passengers come in contiguous groups (one or more vehicle-loads each). A
 * group's clock starts once its first member is within the visible window of its line
 * (20 on single-line levels, 10 per line on multi-line levels); it is freed once all of
 * its members have boarded (their vehicles fill and leave). Paramedics have a move
 * budget; firefighters have a real-time limit (or a move budget for solvers).
 *
 * Key/lock pairs: a lock bus is hidden and cannot move until its key bus has left the
 * lot. Car parks hold hidden vehicles that emerge one at a time at the exit ramp.
 */
import { aabbOBB, forwardSweep, makeOBB, obbOverlap, sweepInterval, type OBB } from './geometry';
import { KIND_SPECS } from './vehicles';
import { Rng } from './rng';
import { FIRE_COLOR, MEDIC_COLOR, isSpecialColor } from './palette';
import type { ColorId, LevelDef } from './types';

export const ST_LOT = 0;
export const ST_BAY = 1;
export const ST_GONE = 2;
/** Still inside a car park (not on the lot surface, blocks nothing). */
export const ST_INSIDE = 3;

export type SpecialKind = 'fire' | 'medic';

export type GameEvent =
  /** Vehicle left the lot and is headed to `bay` (lift = carried by the crane booster). */
  | { t: 'dispatch'; id: number; bay: number; lift?: boolean }
  /** Shuffle booster changed the colours of these lot vehicles. */
  | { t: 'recolor'; ids: number[] }
  /** Sort booster reordered `line` from index `from`; perm[k] = old offset of the passenger now at offset k. */
  | { t: 'sorted'; line: number; from: number; perm: number[] }
  /** Passenger at index `q` of `line` boards vehicle `id`, taking seat number `seat` (0-based). */
  | { t: 'board'; id: number; bay: number; line: number; q: number; seat: number; color: ColorId }
  /** Vehicle is full and leaves; its bay is free again. */
  | { t: 'depart'; id: number; bay: number }
  /** A hidden vehicle's colour became visible. */
  | { t: 'reveal'; id: number }
  /** A clamped vehicle's clamp counter reached zero (retired mechanic). */
  | { t: 'unclamp'; id: number }
  /** A key bus left the lot: its lock bus is unlocked (both icons go). */
  | { t: 'unlockPair'; pair: number; key: number; lock: number }
  /** The next vehicle came out of car park `park`. */
  | { t: 'emerge'; park: number; id: number }
  | { t: 'bayUnlocked'; bay: number }
  /** Lights mode: the green light moved to `line`. */
  | { t: 'light'; line: number }
  /** Emergency group `run` (index into model.runs) started its clock / was freed. */
  | { t: 'special'; kind: SpecialKind; run: number; state: 'start' | 'done' }
  | { t: 'won' }
  | { t: 'lost'; reason: LostReason };

export type LostReason = 'bays' | 'stuck' | 'fire' | 'medic';

/** Visible window that starts emergency clocks: single-line levels. */
export const TRIGGER_WINDOW = 20;
/** Visible window per line on multi-line levels. */
export const MULTI_WINDOW = 10;

/** One contiguous group of emergency passengers in one line. */
export interface SpecialRun {
  kind: SpecialKind;
  color: number;
  line: number;
  /** Index range in its line (inclusive). */
  start: number;
  end: number;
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
  | { ok: false; reason: 'locked'; key: number }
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

/** Lines of a level (one for ordinary levels, three for multi-line levels). */
export function levelLines(level: LevelDef): number[][] {
  return level.lines ? level.lines.queues : [level.queue];
}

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
  /** Vehicle path crosses a static obstacle or car park (level is broken if any is set). */
  blockedForever: Uint8Array;
  clamp: Uint16Array;
  mystery: Uint8Array;
  /** Key pair carried (-1 none) / lock pair (-1 none) / car park (-1 none) per vehicle. */
  keyPair: Int16Array;
  lockPair: Int16Array;
  parkOf: Int16Array;
  /** keyOf[pair] = vehicle id of that pair's key; lockOf[pair] = lock vehicle id. */
  keyOf: number[];
  lockOf: number[];
  /** Car park slots (vehicle ids in emergence order). */
  parks: number[][];
  totalBays: number;
  obstacleOBBs: OBB[];
  lineCount: number;
  mode: 'single' | 'free' | 'lights';
  switchEvery: number;
  window: number;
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
  const keyPair = new Int16Array(n).fill(-1);
  const lockPair = new Int16Array(n).fill(-1);
  const parkOf = new Int16Array(n).fill(-1);
  const keyOf: number[] = [];
  const lockOf: number[] = [];
  const obbs: OBB[] = [];
  for (let i = 0; i < n; i++) {
    const v = level.vehicles[i];
    if (v.id !== i) throw new Error(`vehicle id ${v.id} at index ${i}`);
    seats[i] = KIND_SPECS[v.kind].seats;
    colors[i] = v.color;
    clamp[i] = v.clamp ?? 0;
    // Car-park occupants follow the mystery rule: hidden until their way out is clear.
    mystery[i] = v.mystery || (v.park !== undefined && v.park >= 0) ? 1 : 0;
    if (v.key !== undefined && v.key >= 0) {
      keyPair[i] = v.key;
      keyOf[v.key] = i;
    }
    if (v.lock !== undefined && v.lock >= 0) {
      lockPair[i] = v.lock;
      lockOf[v.lock] = i;
    }
    if (v.park !== undefined && v.park >= 0) parkOf[i] = v.park;
    obbs.push(vehicleOBB(level, i));
  }
  const parks = (level.carParks ?? []).map((cp) => cp.slots.slice());
  const obstacleOBBs = (level.obstacles ?? []).map((o) => aabbOBB(o.x, o.y, o.w, o.h));
  for (const cp of level.carParks ?? []) obstacleOBBs.push(aabbOBB(cp.x, cp.y, cp.w, cp.h));
  const reach = level.lotW + level.lotH + 8;
  const blockers: number[][] = [];
  const blocks: number[][] = Array.from({ length: n }, () => []);
  const blockedForever = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const path = forwardSweep(obbs[i], reach);
    const list: number[] = [];
    for (let j = 0; j < n; j++) {
      // Vehicles in the same car park share the exit spot and never coexist on the lot.
      if (j === i || (parkOf[i] >= 0 && parkOf[i] === parkOf[j])) continue;
      if (obbOverlap(path, obbs[j])) {
        list.push(j);
        blocks[j].push(i);
      }
    }
    blockers.push(list);
    for (const o of obstacleOBBs) if (obbOverlap(path, o)) blockedForever[i] = 1;
  }
  const multi = !!level.lines;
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
    keyPair,
    lockPair,
    parkOf,
    keyOf,
    lockOf,
    parks,
    totalBays: level.bays + level.lockedBays,
    obstacleOBBs,
    lineCount: multi ? level.lines!.queues.length : 1,
    mode: multi ? level.lines!.mode : 'single',
    switchEvery: multi ? Math.max(1, level.lines!.switchEvery) : 0,
    window: multi ? MULTI_WINDOW : TRIGGER_WINDOW,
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
  /** ST_LOT | ST_BAY | ST_GONE | ST_INSIDE per vehicle. */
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
  /** The passenger lines (Sort can reorder the not-yet-boarded parts). */
  lines: number[][];
  /** Index of the passenger at the front of each line. */
  lqi: number[];
  /** Lights mode: line with the green light, and boardings from it since it turned green. */
  activeLine = 0;
  sinceSwitch = 0;
  departed = 0;
  inLot: number;
  status: 'playing' | 'won' | 'lost' = 'playing';
  lostReason: LostReason | null = null;
  actions: Action[] = [];
  /** Successful dispatches (taps that sent a bus, crane lifts): the unit of the medic budget. */
  moves = 0;
  /** Emergency passenger groups, in line order. */
  runs: SpecialRun[] = [];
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
    this.lines = levelLines(level).map((l) => l.slice());
    this.lqi = this.lines.map(() => 0);
    this.events = opts.events === false ? null : [];
    this.fireByMoves = !!opts.fireByMoves;
    // Car parks: only the first vehicle of each is out on the lot.
    for (const slots of this.st.parks) for (let k = 1; k < slots.length; k++) this.state[slots[k]] = ST_INSIDE;
    let lot = 0;
    for (let i = 0; i < n; i++) if (this.state[i] === ST_LOT) lot++;
    this.inLot = lot;
    for (let i = 0; i < n; i++) this.revealed[i] = this.computeRevealed(i) ? 1 : 0;
    this.runs = this.findRuns();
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
      lines: this.lines.map((l) => l.slice()),
      lqi: this.lqi.slice(),
      activeLine: this.activeLine,
      sinceSwitch: this.sinceSwitch,
      departed: this.departed,
      inLot: this.inLot,
      status: this.status,
      lostReason: this.lostReason,
      actions: this.actions.slice(),
      moves: this.moves,
      runs: this.runs.map((r) => ({ ...r })),
      fireByMoves: this.fireByMoves,
      seqCounter: this.seqCounter,
      events: events ? [] : null,
    });
    return m;
  }

  /** Rebuild a model by replaying an action log from the start. */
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

  // ───────────────────────────── line helpers ─────────────────────────────

  /** Single-line view (line 0); multi-line code should use `lines` / `lqi`. */
  get queue(): number[] {
    return this.lines[0];
  }

  get qi(): number {
    return this.lqi[0];
  }

  get lineCount(): number {
    return this.lines.length;
  }

  get queueLength(): number {
    let t = 0;
    for (const l of this.lines) t += l.length;
    return t;
  }

  get remainingPassengers(): number {
    let t = 0;
    for (let l = 0; l < this.lines.length; l++) t += this.lines[l].length - this.lqi[l];
    return t;
  }

  /** Waiting passengers of one line, front first. */
  waiting(line: number): number[] {
    return this.lines[line].slice(this.lqi[line]);
  }

  /** The front passenger that matters most right now (green line in lights mode). */
  frontColor(): ColorId {
    if (this.st.mode === 'lights') {
      const l = this.lines[this.activeLine];
      return this.lqi[this.activeLine] < l.length ? l[this.lqi[this.activeLine]] : -1;
    }
    for (let l = 0; l < this.lines.length; l++) if (this.lqi[l] < this.lines[l].length) return this.lines[l][this.lqi[l]];
    return -1;
  }

  // ───────────────────────────── vehicles ─────────────────────────────

  private computeRevealed(i: number): boolean {
    if (this.state[i] === ST_INSIDE) return false;
    const lp = this.st.lockPair[i];
    // A padlocked bus is hidden while locked (its key is still on the lot or inside a car
    // park) and shows its colour the moment it unlocks, whatever is in front of it.
    if (lp >= 0) return this.lockedBy(i) < 0;
    return !this.st.mystery[i] || this.isPathFree(i);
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

  /** Lock bus still waiting for its key (returns the key's vehicle id, else -1). */
  lockedBy(id: number): number {
    const lp = this.st.lockPair[id];
    if (lp < 0) return -1;
    const k = this.st.keyOf[lp];
    return this.state[k] === ST_LOT || this.state[k] === ST_INSIDE ? k : -1;
  }

  /** On the lot, path clear, not clamped or locked. Ignores bay availability. */
  isMovable(id: number): boolean {
    return this.state[id] === ST_LOT && this.clampLeft(id) === 0 && this.lockedBy(id) < 0 && this.isPathFree(id);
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
    const key = this.lockedBy(id);
    if (key >= 0) return { ok: false, reason: 'locked', key };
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

  /** Crane booster: move any lot bus (blocked, clamped or locked) straight into a free bay. */
  lift(id: number): LiftResult {
    // The crane can also rescue a gridlock (lost: 'stuck' always has a free bay).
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
    // A key leaving unlocks (and reveals) its lock bus.
    const kp = this.st.keyPair[id];
    if (kp >= 0) {
      const lock = this.st.lockOf[kp];
      // (The crane may already have taken the padlocked bus: then there's nothing to unlock.)
      if (lock !== undefined && this.state[lock] === ST_LOT) {
        this.events?.push({ t: 'unlockPair', pair: kp, key: id, lock });
        if (this.state[lock] === ST_LOT && !this.revealed[lock] && this.computeRevealed(lock)) {
          this.revealed[lock] = 1;
          this.events?.push({ t: 'reveal', id: lock });
        }
      }
    }
    // The next vehicle comes out of its car park.
    const park = this.st.parkOf[id];
    if (park >= 0) {
      const next = this.st.parks[park].find((v) => this.state[v] === ST_INSIDE);
      if (next !== undefined) {
        this.state[next] = ST_LOT;
        this.inLot++;
        this.events?.push({ t: 'emerge', park, id: next });
        if (this.computeRevealed(next)) {
          this.revealed[next] = 1;
          this.events?.push({ t: 'reveal', id: next });
        }
      }
    }
    this.updateReveals(id);
    this.board();
    this.updateSpecials();
    this.checkEnd();
  }

  // ───────────────────────────── emergencies ─────────────────────────────

  private findRuns(): SpecialRun[] {
    const out: SpecialRun[] = [];
    const sp = this.level.specials;
    for (let l = 0; l < this.lines.length; l++) {
      const q = this.lines[l];
      let i = 0;
      while (i < q.length) {
        const c = q[i];
        const kind: SpecialKind | null = c === FIRE_COLOR && sp?.fire ? 'fire' : c === MEDIC_COLOR && sp?.medic ? 'medic' : null;
        if (!kind) {
          i++;
          continue;
        }
        let j = i;
        while (j + 1 < q.length && q[j + 1] === c) j++;
        const limit = kind === 'fire' ? sp!.fire!.moves : sp!.medic!.moves;
        out.push({ kind, color: c, line: l, start: i, end: j, limit, triggered: false, at: 0, freed: false });
        i = j + 1;
      }
    }
    return out;
  }

  /** Start clocks for groups entering the visible window, mark freed groups, enforce budgets. */
  private updateSpecials(): void {
    for (let r = 0; r < this.runs.length; r++) {
      const run = this.runs[r];
      if (run.freed) continue;
      const front = this.lqi[run.line];
      if (front > run.end) {
        run.freed = true;
        if (!run.triggered) {
          // Seen and boarded within one move: it started and finished at once (no clock to show).
          run.triggered = true;
          run.at = this.moves;
        } else this.events?.push({ t: 'special', kind: run.kind, run: r, state: 'done' });
        continue;
      }
      if (!run.triggered && run.start - front < this.st.window) {
        run.triggered = true;
        run.at = this.moves;
        this.events?.push({ t: 'special', kind: run.kind, run: r, state: 'start' });
      }
      const byMoves = run.kind === 'medic' || this.fireByMoves;
      if (byMoves && run.triggered && this.status === 'playing' && this.moves - run.at >= run.limit) this.lose(run.kind);
    }
  }

  /** Fewest moves left among running clocks of this kind, else -1. */
  movesLeft(kind: SpecialKind): number {
    let best = -1;
    for (const r of this.runs) {
      if (r.kind !== kind || !r.triggered || r.freed) continue;
      const left = Math.max(0, r.limit - (this.moves - r.at));
      if (best < 0 || left < best) best = left;
    }
    return best;
  }

  /** A real-time fire deadline passed for group `run` (called by the app). */
  fireTimeout(run = -1): void {
    if (this.status !== 'playing') return;
    const hit = this.runs.some((r, i) => r.kind === 'fire' && r.triggered && !r.freed && (run < 0 || i === run));
    if (hit) this.lose('fire');
  }

  // ───────────────────────────── boosters ─────────────────────────────

  /** Vehicles whose colour may take part in a re-deal: on the lot, visible, ordinary. */
  private dealable(i: number): boolean {
    return this.state[i] === ST_LOT && !!this.revealed[i] && this.lockedBy(i) < 0 && !isSpecialColor(this.colors[i]);
  }

  /**
   * Shuffle booster: randomly re-deal colours among visible ordinary buses on the lot that
   * have the same capacity, so every colour keeps exactly the seats its passengers need.
   * Returns the ids whose colour changed (empty = nothing could change, action not logged).
   */
  shuffle(seed: number): number[] {
    if (this.status !== 'playing') return [];
    const rng = new Rng(seed);
    const groups = new Map<number, number[]>();
    for (let i = 0; i < this.st.n; i++) {
      if (!this.dealable(i)) continue;
      const g = groups.get(this.st.seats[i]);
      if (g) g.push(i);
      else groups.set(this.st.seats[i], [i]);
    }
    const changed: number[] = [];
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      const cols = ids.map((i) => this.colors[i]);
      if (cols.every((c) => c === cols[0])) continue;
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
   * Swap the colours of each pair of buses: both visible ordinary buses on the lot with the
   * same capacity, so per-colour seat totals are unchanged. Invalid pairs are skipped.
   */
  swapColors(pairs: readonly (readonly [number, number])[]): number[] {
    if (this.status !== 'playing') return [];
    const done: [number, number][] = [];
    const changed = new Set<number>();
    for (const [i, j] of pairs) {
      if (i === j || i < 0 || j < 0 || i >= this.st.n || j >= this.st.n) continue;
      if (!this.dealable(i) || !this.dealable(j)) continue;
      if (this.st.seats[i] !== this.st.seats[j] || this.colors[i] === this.colors[j]) continue;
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
   * Sort booster: in each line, stable-partition the waiting passengers so ordinary
   * passengers who have a free seat on a bus already in a bay come first, then board them.
   * Emergency passengers are never pulled forward. Returns false when nobody could move.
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
    let any = false;
    const sorted: { line: number; from: number; perm: number[] }[] = [];
    // Seats go to passengers in the order they could board: in lights mode the green line
    // first, then the lines the light will reach next; otherwise left to right.
    const n = this.lines.length;
    const order = this.st.mode === 'lights' ? Array.from({ length: n }, (_, k) => (this.activeLine + k) % n) : Array.from({ length: n }, (_, k) => k);
    for (const l of order) {
      const q = this.lines[l];
      const from = this.lqi[l];
      const front: number[] = [];
      const rest: number[] = [];
      for (let k = from; k < q.length; k++) {
        const c = q[k];
        const f = isSpecialColor(c) ? 0 : free.get(c) ?? 0;
        if (f > 0) {
          free.set(c, f - 1);
          front.push(k - from);
        } else rest.push(k - from);
      }
      if (!front.length) continue;
      // Already in order? Then nothing actually moves in this line.
      const perm = front.concat(rest);
      if (perm.every((p, k) => p === k)) continue;
      const old = q.slice(from);
      for (let k = 0; k < perm.length; k++) q[from + k] = old[perm[k]];
      sorted.push({ line: l, from, perm });
      any = true;
    }
    if (!any) return false;
    if (this.status === 'lost') {
      this.status = 'playing';
      this.lostReason = null;
    }
    this.actions.push({ t: 'sort' });
    for (const s of sorted) this.events?.push({ t: 'sorted', ...s });
    this.remapRuns(sorted);
    this.board();
    this.updateSpecials();
    this.checkEnd();
    return true;
  }

  /** After a Sort: groups keep their identity (k-th group of a kind in a line) but move. */
  /**
   * After a Sort, follow each emergency group's members to their new places. Groups keep
   * their identity and index (the app keys fire clocks by index): a group is never split
   * or merged by a Sort, it may just become non-contiguous around boarded passengers.
   */
  private remapRuns(sorted: { line: number; from: number; perm: number[] }[]): void {
    for (const s of sorted) {
      const newPos = new Map<number, number>();
      s.perm.forEach((old, k) => newPos.set(s.from + old, s.from + k));
      for (const r of this.runs) {
        if (r.line !== s.line) continue;
        let lo = Infinity;
        let hi = -Infinity;
        for (let p = r.start; p <= r.end; p++) {
          const np = newPos.get(p) ?? p;
          lo = Math.min(lo, np);
          hi = Math.max(hi, np);
        }
        r.start = lo;
        r.end = hi;
      }
    }
    for (const r of this.runs) r.freed = r.freed || this.lqi[r.line] > r.end;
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
      if (!this.revealed[j] && this.state[j] === ST_LOT && this.computeRevealed(j)) {
        this.revealed[j] = 1;
        this.events?.push({ t: 'reveal', id: j });
      }
    }
  }

  // ───────────────────────────── boarding ─────────────────────────────

  /** Board the front passenger of line `l` if a bay vehicle can take them. */
  private boardFront(l: number): boolean {
    const q = this.lines[l];
    const i = this.lqi[l];
    if (i >= q.length) return false;
    const c = q[i];
    let pick = -1;
    for (let b = 0; b < this.bays.length; b++) {
      const id = this.bays[b];
      if (id < 0 || this.colors[id] !== c || this.boarded[id] >= this.st.seats[id]) continue;
      if (pick < 0 || this.seq[id] < this.seq[pick]) pick = id;
    }
    if (pick < 0) return false;
    const seat = this.boarded[pick]++;
    const bay = this.vbay[pick];
    this.events?.push({ t: 'board', id: pick, bay, line: l, q: i, seat, color: c });
    this.lqi[l] = i + 1;
    if (this.boarded[pick] >= this.st.seats[pick]) {
      this.state[pick] = ST_GONE;
      this.bays[bay] = -1;
      this.vbay[pick] = -1;
      this.departed++;
      this.events?.push({ t: 'depart', id: pick, bay });
      if (this.events) {
        for (let v = 0; v < this.st.n; v++) {
          if (this.state[v] === ST_LOT && this.st.clamp[v] === this.departed) this.events.push({ t: 'unclamp', id: v });
        }
      }
    }
    return true;
  }

  private lineDone(l: number): boolean {
    return this.lqi[l] >= this.lines[l].length;
  }

  /** Lights mode: move the green light to the next line that still has people. */
  private advanceLight(): void {
    const L = this.lines.length;
    for (let k = 1; k <= L; k++) {
      const nl = (this.activeLine + k) % L;
      if (!this.lineDone(nl)) {
        // (Also when the light stays on the same line: the scene restarts its countdown.)
        this.events?.push({ t: 'light', line: nl });
        this.activeLine = nl;
        this.sinceSwitch = 0;
        return;
      }
    }
  }

  private board(): void {
    if (this.st.mode === 'lights') {
      if (this.lineDone(this.activeLine)) this.advanceLight();
      for (;;) {
        if (this.lineDone(this.activeLine)) {
          this.advanceLight();
          if (this.lineDone(this.activeLine)) break;
        }
        if (!this.boardFront(this.activeLine)) break;
        this.sinceSwitch++;
        if (this.sinceSwitch >= this.st.switchEvery || this.lineDone(this.activeLine)) this.advanceLight();
      }
      return;
    }
    // Single line, or 'free' multi-line: leftmost line that can board goes first, repeatedly.
    for (;;) {
      let progressed = false;
      for (let l = 0; l < this.lines.length; l++) {
        if (this.boardFront(l)) {
          progressed = true;
          break;
        }
      }
      if (!progressed) break;
    }
  }

  private allLinesDone(): boolean {
    for (let l = 0; l < this.lines.length; l++) if (!this.lineDone(l)) return false;
    return true;
  }

  private checkEnd(): void {
    if (this.status !== 'playing') return;
    if (this.allLinesDone()) {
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
    // A free bay but nothing can move: only clamps/locks (or a broken level) cause this.
    this.lose('stuck');
  }

  private lose(reason: LostReason): void {
    this.status = 'lost';
    this.lostReason = reason;
    this.events?.push({ t: 'lost', reason });
  }

  /** Compact key of the dynamic state, for solver memoisation. */
  key(): string {
    let s = this.lqi.join(',') + '|';
    for (let i = 0; i < this.st.n; i++) s += this.state[i];
    // Bay contents in dispatch order with fill levels (bay index itself is irrelevant).
    const inBay: number[] = [];
    for (let b = 0; b < this.bays.length; b++) if (this.bays[b] >= 0) inBay.push(this.bays[b]);
    inBay.sort((a, b) => this.seq[a] - this.seq[b]);
    s += '|';
    for (const id of inBay) s += id + ':' + this.boarded[id] + ',';
    s += '|' + this.openBayCount();
    if (this.st.mode === 'lights') s += '|L' + this.activeLine + ':' + this.sinceSwitch;
    for (const r of this.runs) s += r.freed ? 'F' : r.triggered ? 'T' + (this.moves - r.at) : 'W';
    if (this.actions.some((a) => a.t === 'shuffle' || a.t === 'sort' || a.t === 'swap')) {
      s += '|' + Array.from(this.colors).join('.') + '|' + this.lines.map((q, l) => q.slice(this.lqi[l]).join('.')).join('/');
    }
    return s;
  }
}

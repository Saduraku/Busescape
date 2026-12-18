/**
 * GameScene: renders a GameModel and plays its (instant) rule consequences back as
 * animation. The model is always ahead of the visuals; the scene keeps a few small
 * queues so the playback stays physically consistent:
 *
 *  - A dispatched bus waits in its spot until the buses blocking its path have
 *    actually driven away, then follows a path to its bay.
 *  - Bays are entered in assignment order (bayQueue). A bus that arrives early waits on
 *    the road until the previous occupant has pulled out.
 *  - Passengers leave the line strictly in order, and only once their bus is parked.
 *  - A bus departs once its last passenger has walked aboard.
 */
import { GameModel, ST_BAY, ST_LOT, type GameEvent, type TapResult } from '../core/model';
import { DIR_VECS, dirAngle, makeOBB, obbFromAngle, pointInOBB, type OBB } from '../core/geometry';
import { satDepth } from '../core/validate';
import { KIND_SPECS } from '../core/vehicles';
import { PALETTE } from '../core/palette';
import type { VehicleKind } from '../core/types';
import { computeLayout, doorPoint, parkY, slotPos, type WorldLayout } from './layout';
import { Path, bodyPose, departPath, dispatchPath } from './path';
import { SpriteCache, drawPassenger, drawVehicleOverlay, drawVehicleShadow, unitText } from './sprites';
import { THEMES, drawBayOverlay, renderEnvironment, type EnvironmentImage, type ThemeId } from './environment';

type Phase = 'lot' | 'wait' | 'drive' | 'liftwait' | 'lift' | 'parked' | 'depart' | 'gone';

interface VVis {
  id: number;
  kind: VehicleKind;
  color: number;
  seats: number;
  length: number;
  clamp: number;
  phase: Phase;
  homeX: number;
  homeY: number;
  homeAngle: number;
  x: number;
  y: number;
  angle: number;
  path: Path | null;
  s: number;
  v: number;
  bay: number;
  /** Seats shown as taken. */
  filled: number;
  /** Logically full: depart once `filled` reaches `seats`. */
  full: boolean;
  departDelay: number;
  bayCleared: boolean;
  revealed: boolean;
  pendingReveal: boolean;
  /** Reveal flip animation progress 0..1 (or -1 when idle). */
  flip: number;
  /** Bump animation time (-1 idle) and distance. */
  bumpT: number;
  bumpDist: number;
  /** Current forward offset from the bump animation (lot units). */
  bumpOff: number;
  shakeT: number;
  /** Red "I'm in the way" outline timer after a blocked tap. */
  blameT: number;
  wiggleT: number;
  clampShown: number;
  popT: number;
  waitT: number;
  /** Crane lift: progress 0..1, start pose, current altitude 0..1. */
  liftT: number;
  liftFrom: { x: number; y: number; angle: number };
  alt: number;
  /** Seconds spent stopped behind another bus (following distance), and ghost-through timer. */
  followWait: number;
  ghostT: number;
}

interface PendingBoard {
  q: number;
  color: number;
  vid: number;
}

interface Walker {
  q: number;
  color: number;
  vid: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  t: number;
  dur: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  kind: 'spark' | 'puff' | 'confetti' | 'star';
  rot: number;
  vr: number;
}

interface FloatText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  max: number;
}

export interface SceneSettings {
  symbols: boolean;
  reducedMotion: boolean;
}

export interface SceneHooks {
  /** Something audible/tactile happened. */
  sfx(name: SfxName, arg?: number): void;
  haptic(ms: number): void;
  toast(text: string): void;
  /** Model reached won/lost and every animation has finished. */
  settled(status: 'won' | 'lost'): void;
  /** Called after each processed tap (for autosave / HUD refresh). */
  changed(): void;
}

export type SfxName = 'go' | 'bump' | 'board' | 'depart' | 'nobay' | 'clamp' | 'park' | 'reveal' | 'unlock' | 'win' | 'lose' | 'tap' | 'shuffle' | 'sort' | 'crane';

const VMAX = 15;
const ACCEL = 45;
const DECEL = 26;
const WALK_SPEED = 8.5;
const RELEASE_GAP = 0.075;
const SHADOW_DX = 0.07;
const SHADOW_DY = 0.11;

export class GameScene {
  model: GameModel;
  layout: WorldLayout;
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private sprites = new SpriteCache();
  private env: EnvironmentImage | null = null;
  private envKey = '';
  /** CSS px per lot unit and offset of lot origin in CSS px. */
  scale = 30;
  ox = 0;
  oy = 0;
  private dpr = 1;
  private cssW = 0;
  private cssH = 0;
  insets = { top: 64, bottom: 90, left: 0, right: 0 };

  private vis: VVis[] = [];
  private bayQueue: number[][] = [];
  private boardQueue: PendingBoard[] = [];
  private walkers: Walker[] = [];
  private particles: Particle[] = [];
  private texts: FloatText[] = [];
  private disp = new Float32Array(0);
  /** Index of the first passenger still standing in the visible line. */
  visualQi = 0;
  private releaseTimer = 0;
  private departedVisual = 0;
  private bayFlash: number[] = [];
  private bayUnlockAnim: number[] = [];
  private time = 0;
  private hintId = -1;
  private hintT = 0;
  /** Vehicle under the player's finger (drawn slightly pressed), or -1. */
  private pressedId = -1;
  /** Vehicle whose exit path is being previewed (press-and-hold), or -1. */
  private previewId = -1;
  private previewT = 0;
  private settledFired = false;
  private shakeScreen = 0;
  paused = false;
  /** Depot look (environment palette). */
  private theme: ThemeId = 'park';
  settings: SceneSettings = { symbols: false, reducedMotion: false };

  constructor(canvas: HTMLCanvasElement, model: GameModel, private hooks: SceneHooks) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D not available');
    this.ctx = ctx;
    this.model = model;
    this.layout = computeLayout(model.level.lotW, model.level.lotH, model.st.totalBays, maxLength(model));
    this.resetFromModel(model);
  }

  // ───────────────────────────── setup ─────────────────────────────

  /** Rebuild every visual from a model state (new level, restart, undo). */
  resetFromModel(model: GameModel, keepBays = false): void {
    // Undo/Rewind: parked buses stay in the bay they visibly occupy (bay index is cosmetic).
    const prevBay = new Map<number, number>();
    if (keepBays && this.model.level === model.level) {
      for (const v of this.vis) if (v.phase === 'parked' || v.phase === 'drive' || v.phase === 'liftwait' || v.phase === 'lift') prevBay.set(v.id, v.bay);
    }
    this.model = model;
    const lvl = model.level;
    const layout = computeLayout(lvl.lotW, lvl.lotH, model.st.totalBays, maxLength(model));
    const layoutChanged =
      layout.lotW !== this.layout.lotW ||
      layout.lotH !== this.layout.lotH ||
      layout.totalBays !== this.layout.totalBays ||
      layout.bayTop !== this.layout.bayTop;
    this.layout = layout;
    if (layoutChanged || this.envKey.indexOf(lvl.id + '|') !== 0) this.envKey = '';
    const takenBays = new Set<number>();
    // Buses keeping their visible bay claim it first; the rest take their model bay or any free one.
    this.vis = lvl.vehicles.map((d) => {
      const spec = KIND_SPECS[d.kind];
      const v: VVis = {
        id: d.id,
        kind: d.kind,
        color: model.colors[d.id],
        seats: spec.seats,
        length: spec.length,
        clamp: d.clamp ?? 0,
        phase: 'lot',
        homeX: d.x,
        homeY: d.y,
        homeAngle: dirAngle(d.dir),
        x: d.x,
        y: d.y,
        angle: dirAngle(d.dir),
        path: null,
        s: 0,
        v: 0,
        bay: -1,
        filled: 0,
        full: false,
        departDelay: 0,
        bayCleared: false,
        revealed: model.revealed[d.id] === 1,
        pendingReveal: false,
        flip: -1,
        bumpT: -1,
        bumpDist: 0,
        bumpOff: 0,
        shakeT: 0,
        blameT: 0,
        wiggleT: 0,
        clampShown: Math.max(0, (d.clamp ?? 0) - model.departed),
        popT: 0,
        waitT: 0,
        liftT: 0,
        liftFrom: { x: d.x, y: d.y, angle: dirAngle(d.dir) },
        alt: 0,
        followWait: 0,
        ghostT: 0,
      };
      const st = model.state[d.id];
      if (st === ST_BAY) {
        v.phase = 'parked';
        v.bay = model.vbay[d.id];
        const pb = prevBay.get(d.id);
        if (pb !== undefined && model.bayOpen[pb] && !takenBays.has(pb)) v.bay = pb;
        takenBays.add(v.bay);
        v.x = layout.bayX[v.bay];
        v.y = parkY(layout, spec.length);
        v.angle = 0;
        v.filled = model.boarded[d.id];
        v.revealed = true;
      } else if (st !== ST_LOT) {
        v.phase = 'gone';
      }
      return v;
    });
    // Resolve clashes (a kept bay may equal another bus's model bay): move later ones to a free open bay.
    const used = new Set<number>();
    for (const v of this.vis) {
      if (v.phase !== 'parked') continue;
      if (used.has(v.bay) || !model.bayOpen[v.bay]) {
        for (let b = 0; b < model.st.totalBays; b++) {
          if (model.bayOpen[b] && !used.has(b)) {
            v.bay = b;
            break;
          }
        }
      }
      used.add(v.bay);
      v.x = layout.bayX[v.bay];
    }
    this.bayQueue = Array.from({ length: model.st.totalBays }, () => [] as number[]);
    for (const v of this.vis) if (v.phase === 'parked') this.bayQueue[v.bay].push(v.id);
    this.boardQueue = [];
    this.walkers = [];
    this.particles = [];
    this.texts = [];
    this.visualQi = model.qi;
    this.disp = new Float32Array(model.queue.length);
    for (let i = 0; i < this.disp.length; i++) this.disp[i] = i - model.qi;
    this.releaseTimer = 0;
    this.departedVisual = model.departed;
    this.bayFlash = new Array(model.st.totalBays).fill(0);
    this.bayUnlockAnim = new Array(model.st.totalBays).fill(0);
    this.hintId = -1;
    this.hintT = 0;
    this.previewId = -1;
    this.pressedId = -1;
    this.settledFired = false;
    this.shakeScreen = 0;
    model.drain();
    this.resize(true);
  }

  // ───────────────────────────── geometry ─────────────────────────────

  resize(force = false): void {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    if (!force && w === this.cssW && h === this.cssH && dpr === this.dpr) return;
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    const L = this.layout;
    const ww = L.maxX - L.minX;
    const wh = L.maxY - L.minY;
    const availW = w - this.insets.left - this.insets.right - 8;
    const availH = h - this.insets.top - this.insets.bottom;
    this.scale = Math.max(8, Math.min(availW / ww, availH / wh));
    this.ox = this.insets.left + 4 + (availW - ww * this.scale) / 2 - L.minX * this.scale;
    this.oy = this.insets.top + (availH - wh * this.scale) / 2 - L.minY * this.scale;
    const ppu = this.scale * this.dpr;
    const key = `${this.model.level.id}|${ppu.toFixed(3)}|${L.totalBays}|${L.bayTop}|${w}x${h}|${this.theme}`;
    if (key !== this.envKey) {
      this.envKey = key;
      this.sprites.clear();
      // Margin just big enough to fill the letterboxing around the world bounds.
      const a = this.toWorld(0, 0);
      const z = this.toWorld(w, h);
      const margin = Math.max(0.5, L.minX - a.x, z.x - L.maxX, L.minY - a.y, z.y - L.maxY) + 0.5;
      this.env = renderEnvironment(L, ppu, this.model.level.obstacles ?? [], margin, this.theme);
    }
  }

  /** Takes effect at the next resize/reset (no immediate re-render). */
  setTheme(t: ThemeId): void {
    if (t === this.theme) return;
    this.theme = t;
    this.envKey = '';
  }

  /** Convert a CSS-pixel point on the canvas to world (lot) units. */
  toWorld(px: number, py: number): { x: number; y: number } {
    return { x: (px - this.ox) / this.scale, y: (py - this.oy) / this.scale };
  }

  /** CSS-pixel rectangle of the lot (for placing DOM overlays). */
  lotRectCss(): { x: number; y: number; w: number; h: number } {
    return { x: this.ox, y: this.oy, w: this.layout.lotW * this.scale, h: this.layout.lotH * this.scale };
  }

  /** CSS y of the top of the bays row. */
  baysTopCss(): number {
    return this.oy + this.layout.bayTop * this.scale;
  }

  // ───────────────────────────── input ─────────────────────────────

  /** Find the lot vehicle under a CSS-pixel point. */
  pick(px: number, py: number): number {
    const p = this.toWorld(px, py);
    let best = -1;
    let bestD = Infinity;
    const pad = Math.max(0.12, 10 / this.scale);
    for (const v of this.vis) {
      if (v.phase !== 'lot') continue;
      const spec = KIND_SPECS[v.kind];
      const o = makeOBB(v.homeX, v.homeY, this.model.level.vehicles[v.id].dir, spec.length, spec.width);
      if (!pointInOBB(o, p.x, p.y, pad)) continue;
      const d = Math.hypot(p.x - v.homeX, p.y - v.homeY) - (pointInOBB(o, p.x, p.y, 0) ? 10 : 0);
      if (d < bestD) {
        bestD = d;
        best = v.id;
      }
    }
    return best;
  }

  /** Player tapped vehicle `id`. */
  tapVehicle(id: number): TapResult {
    const v = this.vis[id];
    const r = this.model.tap(id);
    if (r.ok) {
      this.hooks.sfx('go');
      this.hooks.haptic(12);
      if (this.hintId === id) this.hintT = 0;
    } else if (r.reason === 'blocked' || r.reason === 'obstacle') {
      v.bumpT = 0;
      v.bumpDist = Math.max(0.06, r.dist - 0.03);
      if (r.reason === 'blocked') {
        const b = this.vis[r.blocker];
        b.shakeT = 0.32;
        b.blameT = 0.9;
      }
      this.hooks.sfx('bump');
      this.hooks.haptic(35);
    } else if (r.reason === 'clamped') {
      v.wiggleT = 0.45;
      this.hooks.sfx('clamp');
      this.hooks.haptic(30);
      this.hooks.toast(`Clamped: ${r.left} more bus${r.left === 1 ? '' : 'es'} must leave first`);
    } else if (r.reason === 'nobay') {
      for (let b = 0; b < this.bayFlash.length; b++) if (this.model.bayOpen[b]) this.bayFlash[b] = 0.7;
      v.wiggleT = 0.3;
      this.hooks.sfx('nobay');
      this.hooks.haptic(40);
      this.hooks.toast('No free bay');
    }
    this.processEvents();
    this.hooks.changed();
    return r;
  }

  unlockBay(): boolean {
    const b = this.model.unlockBay();
    if (b < 0) return false;
    this.processEvents();
    this.hooks.changed();
    return true;
  }

  /** Crane booster on vehicle `id`. */
  liftVehicle(id: number): boolean {
    const r = this.model.lift(id);
    if (!r.ok) {
      if (r.reason === 'nobay') {
        for (let b = 0; b < this.bayFlash.length; b++) if (this.model.bayOpen[b]) this.bayFlash[b] = 0.7;
        this.hooks.sfx('nobay');
        this.hooks.toast('No free bay for the crane');
      }
      return false;
    }
    this.hooks.sfx('crane');
    this.hooks.haptic(25);
    this.processEvents();
    this.hooks.changed();
    return true;
  }

  swapColors(pairs: [number, number][]): boolean {
    const changed = this.model.swapColors(pairs);
    if (!changed.length) return false;
    this.hooks.sfx('shuffle');
    this.processEvents();
    this.hooks.changed();
    return true;
  }

  shuffle(seed: number): boolean {
    const changed = this.model.shuffle(seed);
    if (!changed.length) return false;
    this.hooks.sfx('shuffle');
    this.processEvents();
    this.hooks.changed();
    return true;
  }

  sortLine(): boolean {
    if (!this.model.sortLine()) return false;
    this.hooks.sfx('sort');
    this.processEvents();
    this.hooks.changed();
    return true;
  }

  setPressed(id: number): void {
    this.pressedId = id;
  }

  /** Press-and-hold preview of a lot vehicle's way out (-1 clears). */
  setPreview(id: number): void {
    if (id >= 0 && this.vis[id]?.phase !== 'lot') id = -1;
    if (id !== this.previewId) this.previewT = 0;
    this.previewId = id;
  }

  showHint(id: number): void {
    this.hintId = id;
    this.hintT = 4;
  }

  // ───────────────────────────── events ─────────────────────────────

  private processEvents(): void {
    for (const e of this.model.drain()) this.onEvent(e);
  }

  private onEvent(e: GameEvent): void {
    switch (e.t) {
      case 'dispatch': {
        const v = this.vis[e.id];
        // The model frees a bay the instant its bus fills, but that bus is still visibly
        // boarding. Send the new bus to a bay that is actually free on screen instead.
        const bay = this.pickVisualBay(e.bay);
        v.bay = bay;
        v.waitT = 0;
        v.revealed = true;
        v.color = this.model.colors[e.id];
        v.flip = -1;
        v.pendingReveal = false;
        if (e.lift) {
          v.phase = 'liftwait';
          v.bumpT = -1;
          v.bumpOff = 0;
          v.wiggleT = 0;
          v.liftT = 0;
          v.liftFrom = { x: v.x, y: v.y, angle: v.angle };
          this.bayQueue[bay].push(e.id);
          break;
        }
        v.phase = 'wait';
        v.path = this.choosePath(v, bay);
        // Continue smoothly from wherever a bump animation had rolled it.
        v.s = Math.max(0, v.bumpOff);
        v.v = 0;
        v.bumpT = -1;
        v.bumpOff = 0;
        v.wiggleT = 0;
        v.followWait = 0;
        v.ghostT = 0;
        this.bayQueue[bay].push(e.id);
        break;
      }
      case 'board':
        this.boardQueue.push({ q: e.q, color: e.color, vid: e.id });
        break;
      case 'depart':
        this.vis[e.id].full = true;
        break;
      case 'reveal':
        this.vis[e.id].pendingReveal = true;
        break;
      case 'recolor':
        for (const id of e.ids) {
          const v = this.vis[id];
          if (v.phase !== 'lot') continue;
          // Hidden buses stay hidden; visible ones flip to their new colour.
          if (v.revealed) v.flip = 0;
          else v.color = this.model.colors[id];
        }
        break;
      case 'sorted': {
        const cap = this.layout.slots.length + 1;
        const old = this.disp.slice(e.from, e.from + e.perm.length);
        for (let k = 0; k < e.perm.length; k++) this.disp[e.from + k] = Math.min(cap, old[e.perm[k]]);
        break;
      }
      case 'unclamp':
        break;
      case 'bayUnlocked':
        this.bayUnlockAnim[e.bay] = 1;
        this.hooks.sfx('unlock');
        this.burst(this.layout.bayX[e.bay], (this.layout.bayTop + this.layout.bayBottom) / 2, '#ffd34d', 16, 'star');
        break;
      case 'won':
      case 'lost':
        this.settledFired = false;
        break;
    }
  }

  // ───────────────────────────── simulation ─────────────────────────────

  /** A blocker has moved far enough that vehicle `id` can roll out behind it. */
  /**
   * Choose the on-screen bay for a newly dispatched bus: an open bay whose queue holds
   * only buses that are already logically full (they will leave without needing anyone
   * still behind this bus in the line, so queueing behind them can never deadlock).
   * Least-loaded first, then lowest index so bays fill left to right.
   */
  private pickVisualBay(modelBay: number): number {
    let best = -1;
    let bestScore = Infinity;
    for (let b = 0; b < this.bayQueue.length; b++) {
      if (!this.model.bayOpen[b]) continue;
      const q = this.bayQueue[b];
      if (!q.every((id) => this.vis[id].full)) continue;
      const score = q.length * 100 + b;
      if (score < bestScore) {
        bestScore = score;
        best = b;
      }
    }
    return best >= 0 ? best : modelBay;
  }

  /**
   * Build the route both ways round the ring and take the one whose pull-out sweeps
   * least over buses still parked in the lot (ties go to the shorter route).
   */
  private choosePath(v: VVis, bay: number): Path {
    const def = this.model.level.vehicles[v.id];
    const fwd = DIR_VECS[def.dir];
    const spec = KIND_SPECS[v.kind];
    const start = { x: v.homeX, y: v.homeY };
    const a = dispatchPath(this.layout, start, fwd, bay, v.length, spec.width, 'cw');
    const b = dispatchPath(this.layout, start, fwd, bay, v.length, spec.width, 'ccw');
    if (a.length === b.length && a.pts.length === b.pts.length) return a;
    const others: OBB[] = [];
    for (const o of this.vis) {
      if (o.id === v.id || o.phase !== 'lot') continue;
      others.push(this.model.st.obbs[o.id]);
    }
    const score = (p: Path): number => {
      let sum = 0;
      const end = Math.min(p.length, (p.marks.exit ?? 0) + v.length + 0.5);
      for (let s = 0; s <= end; s += 0.1) {
        const pose = p.at(s);
        const box = obbFromAngle(pose.x, pose.y, pose.angle, spec.length, spec.width);
        let worst = 0;
        for (const o of others) worst = Math.max(worst, satDepth(box, o));
        sum += worst;
      }
      return sum;
    };
    const sa = score(a);
    const sb = score(b);
    if (Math.abs(sa - sb) < 0.05) return a.length <= b.length ? a : b;
    return sa < sb ? a : b;
  }

  private blockerClear(j: number): boolean {
    const b = this.vis[j];
    if (b.phase === 'lot' || b.phase === 'wait') return false;
    if (b.phase === 'liftwait') return b.alt >= 0.5;
    if (b.phase !== 'drive' || !b.path) return true;
    return b.s >= Math.min(b.path.marks.exit ?? 0, b.length + 1.1);
  }

  private pathVisuallyClear(id: number): boolean {
    for (const j of this.model.st.blockers[id]) if (!this.blockerClear(j)) return false;
    return true;
  }

  /** Animation catch-up: speeds up when a backlog builds, and once nothing is left to decide. */
  private catchUp(): number {
    let moving = 0;
    for (const v of this.vis) if (v.phase === 'wait' || v.phase === 'drive' || v.phase === 'liftwait') moving++;
    let k = Math.min(2, 1 + 0.15 * Math.max(0, moving - 1) + this.boardQueue.length / 60);
    if (this.model.status !== 'playing') k = Math.max(k, 1.6);
    return k;
  }

  update(dt: number): void {
    if (this.paused) return;
    this.time += dt;
    const L = this.layout;
    const k = this.catchUp();

    for (const v of this.vis) {
      if (v.shakeT > 0) v.shakeT = Math.max(0, v.shakeT - dt);
      if (v.blameT > 0) v.blameT = Math.max(0, v.blameT - dt);
      if (v.wiggleT > 0) v.wiggleT = Math.max(0, v.wiggleT - dt);
      if (v.popT > 0) v.popT = Math.max(0, v.popT - dt);
      if (v.flip >= 0) {
        v.flip += dt / 0.38;
        if (v.flip >= 0.5 && (!v.revealed || v.color !== this.model.colors[v.id])) {
          if (!v.revealed) this.hooks.sfx('reveal');
          v.revealed = true;
          v.color = this.model.colors[v.id];
        }
        if (v.flip >= 1) v.flip = -1;
      }
      if (v.pendingReveal && v.phase === 'lot' && this.pathVisuallyClear(v.id)) {
        v.pendingReveal = false;
        v.flip = 0;
      }
      const clampNow = Math.max(0, v.clamp - this.departedVisual);
      if (clampNow !== v.clampShown) {
        if (clampNow === 0 && v.phase === 'lot') {
          this.burst(v.homeX, v.homeY, '#ffd400', 10, 'spark');
          v.popT = 0.3;
        }
        v.clampShown = clampNow;
      }

      switch (v.phase) {
        case 'lot': {
          let off = 0;
          if (v.bumpT >= 0) {
            v.bumpT += dt;
            const tOut = 0.11;
            const tBack = 0.26;
            if (v.bumpT < tOut) off = v.bumpDist * easeInQuad(v.bumpT / tOut);
            else if (v.bumpT < tOut + tBack) off = v.bumpDist * (1 - easeOutCubic((v.bumpT - tOut) / tBack));
            else v.bumpT = -1;
            if (v.bumpT >= tOut && v.bumpT - dt < tOut) {
              const f = DIR_VECS[this.model.level.vehicles[v.id].dir];
              const nx = v.homeX + f.x * (v.bumpDist + v.length / 2);
              const ny = v.homeY + f.y * (v.bumpDist + v.length / 2);
              this.burst(nx, ny, '#ffffff', 6, 'star');
            }
          }
          const f = DIR_VECS[this.model.level.vehicles[v.id].dir];
          let jx = 0;
          let jy = 0;
          if (v.shakeT > 0) {
            const a = v.shakeT * 0.16;
            jx = Math.sin(this.time * 70) * a;
            jy = Math.cos(this.time * 61) * a;
          }
          let wig = 0;
          if (v.wiggleT > 0) wig = Math.sin(this.time * 48) * 0.06 * (v.wiggleT / 0.45);
          v.bumpOff = off;
          v.x = v.homeX + f.x * off + jx;
          v.y = v.homeY + f.y * off + jy;
          v.angle = v.homeAngle + wig;
          break;
        }
        case 'wait': {
          v.waitT += dt;
          if (this.pathVisuallyClear(v.id)) v.phase = 'drive';
          break;
        }
        case 'drive': {
          const p = v.path!;
          const canEnter = this.bayQueue[v.bay][0] === v.id;
          let limit = canEnter ? p.length : Math.max(v.s, p.marks.hold ?? p.length);
          limit = this.followLimit(v, limit, dt);
          this.advance(v, p, limit, dt, false, k);
          if (v.s >= p.length - 1e-4) {
            v.phase = 'parked';
            v.x = L.bayX[v.bay];
            v.y = parkY(L, v.length);
            v.angle = 0;
            v.popT = 0.18;
            this.hooks.sfx('park');
            this.burst(v.x, v.y + v.length / 2, 'rgba(255,255,255,0.7)', 5, 'puff');
          }
          break;
        }
        case 'liftwait': {
          // Hoist straight away so the booster responds instantly, then hover until the bay is free.
          v.alt = Math.min(1, v.alt + (dt * k) / 0.32);
          v.x = v.liftFrom.x;
          v.y = v.liftFrom.y + Math.sin(this.time * 3) * 0.03 * v.alt;
          if (v.alt >= 1 && this.bayQueue[v.bay][0] === v.id) {
            v.phase = 'lift';
            v.liftT = 0;
            v.liftFrom = { x: v.x, y: v.y, angle: v.angle };
          }
          break;
        }
        case 'lift': {
          v.liftT = Math.min(1, v.liftT + (dt * k) / 0.95);
          const t = v.liftT;
          const m = easeInOutCubic(Math.min(1, t / 0.68));
          const tx = L.bayX[v.bay];
          const ty = parkY(L, v.length);
          v.x = v.liftFrom.x + (tx - v.liftFrom.x) * m;
          v.y = v.liftFrom.y + (ty - v.liftFrom.y) * m;
          v.angle = v.liftFrom.angle + angleDiff(v.liftFrom.angle, 0) * m;
          v.alt = t < 0.68 ? 1 : Math.max(0, 1 - (t - 0.68) / 0.32);
          if (t >= 1) {
            v.phase = 'parked';
            v.alt = 0;
            v.x = tx;
            v.y = ty;
            v.angle = 0;
            v.popT = 0.18;
            this.hooks.sfx('park');
            this.burst(v.x, v.y, 'rgba(255,255,255,0.7)', 8, 'puff');
          }
          break;
        }
        case 'parked': {
          if (v.full && v.filled >= v.seats) {
            v.departDelay += dt * k;
            if (v.departDelay > 0.28 && this.laneClear(v)) this.startDepart(v);
          }
          break;
        }
        case 'depart': {
          const p = v.path!;
          this.advance(v, p, this.followLimit(v, p.length + 100, dt), dt, true, k);
          if (!v.bayCleared && v.s >= (p.marks.clear ?? p.length)) {
            v.bayCleared = true;
            const q = this.bayQueue[v.bay];
            if (q[0] === v.id) q.shift();
          }
          if (v.s >= p.length) {
            v.phase = 'gone';
            if (!v.bayCleared) {
              v.bayCleared = true;
              const q = this.bayQueue[v.bay];
              if (q[0] === v.id) q.shift();
            }
          }
          if (Math.random() < dt * 14) this.puff(v);
          break;
        }
        case 'gone':
          break;
      }
    }

    // Release walkers from the front of the line, in order.
    this.releaseTimer -= dt;
    while (this.boardQueue.length && this.releaseTimer <= 0) {
      const head = this.boardQueue[0];
      const v = this.vis[head.vid];
      if (v.phase !== 'parked') break;
      this.boardQueue.shift();
      const from = slotPos(L, Math.min(1, Math.max(0, this.disp[head.q] ?? 0)));
      const door = doorPoint(L, v.bay);
      const dist = Math.hypot(door.x - from.x, door.y - from.y);
      this.walkers.push({
        q: head.q,
        color: head.color,
        vid: head.vid,
        x0: from.x,
        y0: from.y,
        x1: door.x + (Math.random() - 0.5) * 0.12,
        y1: door.y,
        t: 0,
        dur: Math.max(0.14, dist / (WALK_SPEED * k * Math.min(1.8, 1 + this.boardQueue.length / 20))),
      });
      this.visualQi = head.q + 1;
      // Long backlogs speed up so big buses don't drag.
      this.releaseTimer += RELEASE_GAP / (k * Math.min(3, 1 + this.boardQueue.length / 12));
    }
    if (this.releaseTimer < 0) this.releaseTimer = 0;

    // Walkers
    for (let i = this.walkers.length - 1; i >= 0; i--) {
      const w = this.walkers[i];
      w.t += dt;
      if (w.t >= w.dur) {
        this.walkers.splice(i, 1);
        const v = this.vis[w.vid];
        v.filled = Math.min(v.seats, v.filled + 1);
        v.popT = 0.12;
        this.hooks.sfx('board', v.filled / v.seats);
        this.burst(w.x1, w.y1 + 0.15, PALETTE[w.color].light, 3, 'spark');
      }
    }

    // The visible line shuffles forward (and re-flows after a Sort).
    const q = this.model.queue;
    const end = Math.min(q.length, this.visualQi + L.slots.length + 2);
    // Shuffle at least as fast as people are released so the front never empties.
    const releaseRate = (k * Math.min(3, 1 + this.boardQueue.length / 12)) / RELEASE_GAP;
    for (let i = this.visualQi; i < end; i++) {
      const target = i - this.visualQi;
      const d = this.disp[i] - target;
      const step = dt * Math.max(9, Math.abs(d) * 3, releaseRate * 1.25);
      if (d > 0) this.disp[i] = Math.min(target + 1.5, Math.max(target, this.disp[i] - step));
      else if (d < 0) this.disp[i] = Math.min(target, this.disp[i] + step);
    }
    for (let i = end; i < q.length && i < end + 4; i++) this.disp[i] = i - this.visualQi;

    // Effects
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      if (p.kind === 'confetti') {
        p.vy += 6 * dt;
        p.vx *= 1 - 1.2 * dt;
      } else if (p.kind === 'puff') {
        p.vx *= 1 - 3 * dt;
        p.vy *= 1 - 3 * dt;
        p.size += dt * 0.5;
      } else {
        p.vx *= 1 - 4 * dt;
        p.vy *= 1 - 4 * dt;
      }
    }
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      t.life -= dt;
      t.y -= dt * 0.8;
      if (t.life <= 0) this.texts.splice(i, 1);
    }
    for (let b = 0; b < this.bayFlash.length; b++) {
      if (this.bayFlash[b] > 0) this.bayFlash[b] = Math.max(0, this.bayFlash[b] - dt);
      if (this.bayUnlockAnim[b] > 0) this.bayUnlockAnim[b] = Math.max(0, this.bayUnlockAnim[b] - dt * 1.6);
    }
    if (this.hintT > 0) this.hintT = Math.max(0, this.hintT - dt);
    if (this.previewId >= 0) this.previewT = Math.min(1, this.previewT + dt * 6);
    if (this.shakeScreen > 0) this.shakeScreen = Math.max(0, this.shakeScreen - dt);

    // Settled?
    const st = this.model.status;
    if (st !== 'playing' && !this.settledFired && this.isIdle()) {
      this.settledFired = true;
      if (st === 'won') {
        this.confetti();
        this.hooks.sfx('win');
        this.hooks.haptic(60);
      } else {
        this.shakeScreen = 0.35;
        this.hooks.sfx('lose');
        this.hooks.haptic(120);
      }
      this.hooks.settled(st);
    }
  }

  /** True when nothing is moving (dialogs wait for this). */
  isIdle(): boolean {
    if (this.walkers.length || this.boardQueue.length) return false;
    for (const v of this.vis) {
      if (v.phase === 'wait' || v.phase === 'drive' || v.phase === 'depart' || v.phase === 'liftwait' || v.phase === 'lift') return false;
      if (v.phase === 'parked' && v.full) return false;
      if (v.phase === 'lot' && (v.flip >= 0 || v.bumpT >= 0)) return false;
    }
    return true;
  }

  private advance(v: VVis, p: Path, limit: number, dt: number, noBrake = false, k = 1): void {
    const remaining = limit - v.s;
    const vmax = VMAX * k;
    let target = vmax;
    // Braking applies to the bay stop and to following distance (limit < path end).
    if (!noBrake || limit < p.length) target = Math.min(vmax, Math.sqrt(2 * DECEL * k * k * Math.max(0, remaining)) + 0.6);
    if (v.v < target) v.v = Math.min(target, v.v + ACCEL * k * dt);
    else v.v = target;
    v.s = Math.min(limit, v.s + v.v * dt);
    if (remaining <= 1e-4) v.v = 0;
    // Leaving the lot the body pivots on its centre (clips parked buses least, measured);
    // out on the road it cross-fades to riding the path with both ends (cleaner bay turns).
    const centre = p.at(v.s);
    const body = bodyPose(p, v.s, v.length);
    const from = v.phase === 'drive' ? (p.marks.exit ?? 0) + v.length * 0.5 : -1;
    const w = Math.min(1, Math.max(0, (v.s - from) / 1.2));
    v.x = centre.x + (body.x - centre.x) * w;
    v.y = centre.y + (body.y - centre.y) * w;
    v.angle = centre.angle + angleDiff(centre.angle, body.angle) * w;
    const pose = { x: v.x, y: v.y, angle: v.angle };
    // Arriving: ease into the exact bay pose (bodies riding a curve end a hair off-centre).
    if (v.phase === 'drive' && p.length - v.s < 0.4) {
      const t = 1 - (p.length - v.s) / 0.4;
      const L = this.layout;
      const tx = L.bayX[v.bay];
      const ty = parkY(L, v.length);
      v.x += (tx - v.x) * t;
      v.y += (ty - v.y) * t;
      v.angle += angleDiff(v.angle, 0) * t;
    }
    // Leaving the lot: ease out of the exact parked pose so there is never a snap.
    if (v.phase === 'drive' && v.s < 0.4) {
      const t = v.s / 0.4;
      v.x = v.homeX + (pose.x - v.homeX) * t;
      v.y = v.homeY + (pose.y - v.homeY) * t;
      v.angle = v.homeAngle + angleDiff(v.homeAngle, pose.angle) * t;
    }
  }

  /**
   * Following distance: don't drive into a same-direction bus ahead. After waiting ~0.7 s
   * a bus may ghost through for a moment, which rules out any gridlock between animations.
   */
  private followLimit(v: VVis, limit: number, dt: number): number {
    if (v.ghostT > 0) {
      v.ghostT = Math.max(0, v.ghostT - dt);
      return limit;
    }
    const hx = Math.sin(v.angle);
    const hy = -Math.cos(v.angle);
    let cap = limit;
    let hard = false;
    const myQueue = v.phase === 'drive' ? this.bayQueue[v.bay] : null;
    for (const o of this.vis) {
      if (o === v || (o.phase !== 'drive' && o.phase !== 'depart')) continue;
      const ox = Math.sin(o.angle);
      const oy = -Math.cos(o.angle);
      if (hx * ox + hy * oy < 0.5) continue; // only same-direction traffic
      const dx = o.x - v.x;
      const dy = o.y - v.y;
      const along = dx * hx + dy * hy;
      const lateral = Math.abs(dx * hy - dy * hx);
      if (along <= 0 || lateral > 0.7) continue;
      const gap = along - (v.length / 2 + o.length / 2 + 0.3);
      if (gap < 3) {
        const c = v.s + Math.max(0, gap);
        if (c < cap) {
          cap = c;
          // Queued for the same bay behind this bus: it will always enter first, so wait for real.
          hard = !!myQueue && o.phase === 'drive' && o.bay === v.bay && myQueue.indexOf(o.id) < myQueue.indexOf(v.id);
        }
      }
    }
    if (cap < limit && cap - v.s < 0.02 && !hard) {
      v.followWait += dt;
      if (v.followWait > 0.7) {
        v.followWait = 0;
        v.ghostT = 1;
        return limit;
      }
    } else v.followWait = 0;
    return cap;
  }

  /** A full bus waits to pull out while a departing bus is about to pass its bay. */
  private laneClear(v: VVis): boolean {
    const L = this.layout;
    const bx = L.bayX[v.bay];
    const goRight = bx >= (L.ring.x0 + L.ring.x1) / 2;
    const dirSign = goRight ? 1 : -1;
    for (const o of this.vis) {
      if (o === v || o.phase !== 'depart') continue;
      const oRight = L.bayX[o.bay] >= (L.ring.x0 + L.ring.x1) / 2;
      if (oRight !== goRight) continue;
      const dx = (o.x - bx) * dirSign; // > 0 = already downstream of this bay
      if (dx > -(o.length / 2 + v.length / 2 + 1.2) && dx < o.length / 2 + 0.6) return false;
    }
    return true;
  }

  private startDepart(v: VVis): void {
    v.phase = 'depart';
    v.path = departPath(this.layout, v.bay, v.length);
    v.s = 0;
    v.v = 0;
    v.bayCleared = false;
    this.departedVisual++;
    this.hooks.sfx('depart');
    this.hooks.haptic(18);
    this.burst(v.x, v.y - v.length / 2, PALETTE[v.color].light, 12, 'confetti');
    this.texts.push({ x: v.x, y: v.y - v.length / 2 - 0.2, text: 'FULL!', color: '#ffffff', life: 0.9, max: 0.9 });
  }

  private puff(v: VVis): void {
    const back = { x: -Math.sin(v.angle), y: Math.cos(v.angle) };
    this.particles.push({
      x: v.x + back.x * (v.length / 2 + 0.05),
      y: v.y + back.y * (v.length / 2 + 0.05),
      vx: back.x * 0.6 + (Math.random() - 0.5) * 0.4,
      vy: back.y * 0.6 + (Math.random() - 0.5) * 0.4,
      life: 0.5,
      max: 0.5,
      size: 0.12,
      color: 'rgba(230,236,245,0.55)',
      kind: 'puff',
      rot: 0,
      vr: 0,
    });
  }

  private burst(x: number, y: number, color: string, n: number, kind: Particle['kind']): void {
    if (this.settings.reducedMotion && kind !== 'spark') n = Math.ceil(n / 3);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = kind === 'puff' ? 0.6 + Math.random() : kind === 'confetti' ? 2 + Math.random() * 3 : 1.5 + Math.random() * 2.5;
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - (kind === 'confetti' ? 2.5 : 0),
        life: kind === 'puff' ? 0.45 : 0.5 + Math.random() * 0.4,
        max: 0.9,
        size: kind === 'puff' ? 0.16 : kind === 'confetti' ? 0.09 + Math.random() * 0.05 : 0.06 + Math.random() * 0.05,
        color,
        kind,
        rot: Math.random() * 6,
        vr: (Math.random() - 0.5) * 12,
      });
    }
  }

  private confetti(): void {
    const L = this.layout;
    const n = this.settings.reducedMotion ? 40 : 140;
    for (let i = 0; i < n; i++) {
      const pal = PALETTE[i % PALETTE.length];
      this.particles.push({
        x: L.minX + Math.random() * (L.maxX - L.minX),
        y: L.minY - Math.random() * 3,
        vx: (Math.random() - 0.5) * 2,
        vy: 2 + Math.random() * 4,
        life: 2.5 + Math.random() * 1.5,
        max: 4,
        size: 0.1 + Math.random() * 0.08,
        color: pal.base,
        kind: 'confetti',
        rot: Math.random() * 6,
        vr: (Math.random() - 0.5) * 14,
      });
    }
  }

  // ───────────────────────────── drawing ─────────────────────────────

  render(): void {
    this.resize();
    const ctx = this.ctx;
    const L = this.layout;
    const k = this.scale * this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = THEMES[this.theme].letterbox;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    let sx = 0;
    let sy = 0;
    if (this.shakeScreen > 0) {
      const a = this.shakeScreen * 0.35;
      sx = Math.sin(this.time * 80) * a;
      sy = Math.cos(this.time * 67) * a;
    }
    ctx.setTransform(k, 0, 0, k, this.ox * this.dpr + sx * k, this.oy * this.dpr + sy * k);

    if (this.env) ctx.drawImage(this.env.canvas, this.env.x0, this.env.y0, this.env.w, this.env.h);

    for (let b = 0; b < L.totalBays; b++) {
      const open = this.model.bayOpen[b] === 1;
      const unlocking = this.bayUnlockAnim[b];
      drawBayOverlay(ctx, L, b, open && unlocking <= 0 ? 'open' : 'locked', this.bayFlash[b] > 0 ? 0.4 + 0.6 * Math.abs(Math.sin(this.bayFlash[b] * 14)) : 0, this.time, this.theme);
      if (open && unlocking > 0) {
        // Fading lock cover while unlocking.
        ctx.save();
        ctx.globalAlpha = unlocking;
        drawBayOverlay(ctx, L, b, 'locked', 0, this.time, this.theme);
        ctx.restore();
      }
    }

    this.drawLastBayWarning();

    // Draw order: lot vehicles, then moving ones, then parked/departing (in front of the bays).
    const order = this.vis.filter((v) => v.phase !== 'gone');
    order.sort((a, b) => layer(a) - layer(b));

    for (const v of order) this.drawShadow(v);
    for (const v of order) this.drawVehicle(v);

    this.drawLine();
    for (const w of this.walkers) {
      const t = Math.min(1, w.t / w.dur);
      const x = w.x0 + (w.x1 - w.x0) * t;
      const y = w.y0 + (w.y1 - w.y0) * t - Math.sin(t * Math.PI) * 0.12;
      const s = t > 0.85 ? 1 - (t - 0.85) / 0.15 * 0.5 : 1;
      drawPassenger(ctx, x, y, w.color, { walk: (w.t * 3.2) % 1, t: this.time, scale: s, symbols: this.settings.symbols });
    }

    this.drawPreview();
    this.drawHint();
    this.drawParticles();
    this.drawTexts();
  }

  private drawShadow(v: VVis): void {
    const ctx = this.ctx;
    const spec = KIND_SPECS[v.kind];
    const lift = spec.height + v.alt * 5;
    ctx.save();
    if (v.alt > 0) ctx.globalAlpha = 1 - v.alt * 0.45;
    ctx.translate(v.x + SHADOW_DX * lift, v.y + SHADOW_DY * lift);
    ctx.rotate(v.angle);
    drawVehicleShadow(ctx, v.kind);
    ctx.restore();
  }

  /** Crane cable and hook above a lifted bus. */
  private drawCable(v: VVis): void {
    const ctx = this.ctx;
    const top = this.layout.minY - 6;
    const k = 1 + v.alt * 0.22;
    ctx.save();
    ctx.strokeStyle = 'rgba(30,34,40,0.9)';
    ctx.lineWidth = 0.06;
    ctx.beginPath();
    ctx.moveTo(v.x - 0.06, top);
    ctx.lineTo(v.x - 0.06, v.y - 0.35 * k);
    ctx.moveTo(v.x + 0.06, top);
    ctx.lineTo(v.x + 0.06, v.y - 0.35 * k);
    ctx.stroke();
    ctx.fillStyle = '#ffc928';
    ctx.strokeStyle = '#7a5a00';
    ctx.lineWidth = 0.04;
    roundRect(ctx, v.x - 0.32 * k, v.y - 0.5 * k, 0.64 * k, 0.26 * k, 0.07);
    ctx.fill();
    ctx.stroke();
    // straps down the sides
    ctx.strokeStyle = 'rgba(30,34,40,0.75)';
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    ctx.moveTo(v.x - 0.28 * k, v.y - 0.3 * k);
    ctx.lineTo(v.x - 0.42 * k, v.y);
    ctx.moveTo(v.x + 0.28 * k, v.y - 0.3 * k);
    ctx.lineTo(v.x + 0.42 * k, v.y);
    ctx.stroke();
    ctx.restore();
  }

  private drawVehicle(v: VVis): void {
    const ctx = this.ctx;
    const ppu = this.scale * this.dpr;
    const showReal = v.revealed;
    const sprite = this.sprites.vehicle(v.kind, showReal ? v.color : 'mystery', ppu);
    ctx.save();
    ctx.translate(v.x, v.y);
    ctx.rotate(v.angle);
    let sx = 1;
    let sy = 1;
    if (v.flip >= 0) sx = Math.max(0.04, Math.abs(Math.cos(v.flip * Math.PI)));
    if (v.popT > 0) {
      const p = 1 + Math.sin((v.popT / 0.18) * Math.PI) * 0.05;
      sx *= p;
      sy *= p;
    }
    if (v.alt > 0) {
      const p = 1 + v.alt * 0.22;
      sx *= p;
      sy *= p;
    }
    if (v.id === this.pressedId && v.phase === 'lot') {
      sx *= 0.95;
      sy *= 0.95;
    }
    if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
    ctx.drawImage(sprite.canvas, -sprite.w / 2, -sprite.h / 2, sprite.w, sprite.h);
    if (v.blameT > 0 && v.phase === 'lot') {
      const spec = KIND_SPECS[v.kind];
      ctx.save();
      ctx.strokeStyle = `rgba(255,80,70,${Math.min(1, v.blameT * 2) * (0.65 + 0.35 * Math.sin(this.time * 18))})`;
      ctx.lineWidth = 0.1;
      roundRect(ctx, -spec.width / 2 - 0.09, -spec.length / 2 - 0.09, spec.width + 0.18, spec.length + 0.18, 0.2);
      ctx.stroke();
      ctx.restore();
    }
    drawVehicleOverlay(ctx, v.kind, {
      color: showReal ? v.color : 'mystery',
      filled: v.filled,
      showPips: showReal,
      clampLeft: v.phase === 'lot' ? v.clampShown : 0,
      symbols: this.settings.symbols && showReal,
      time: this.time,
    });
    ctx.restore();
    if (v.phase === 'lift' || (v.phase === 'liftwait' && v.alt > 0)) this.drawCable(v);
  }

  private drawLine(): void {
    const ctx = this.ctx;
    const L = this.layout;
    const q = this.model.queue;
    const remaining = q.length - this.visualQi;
    // When the line overflows, the last slot shows a "+N" badge instead of a passenger.
    const cap = remaining > L.slots.length ? L.slots.length - 1 : L.slots.length;
    const end = Math.min(q.length, this.visualQi + cap);
    this.drawLineMarkers();
    // Back to front so the front of the line draws on top. Passengers who already hold a
    // seat (boarded in the rules, waiting for their bus to park) are drawn "ticketed".
    const committed = this.model.qi;
    for (let i = end - 1; i >= this.visualQi; i--) {
      const f = this.disp[i];
      const p = slotPos(L, f);
      const moving = Math.abs(f - (i - this.visualQi)) > 0.01;
      const ticketed = i < committed;
      drawPassenger(ctx, p.x, p.y, q[i], {
        walk: moving ? (this.time * 3.2 + i * 0.13) % 1 : -1,
        t: this.time + i * 0.37,
        symbols: this.settings.symbols,
        alpha: ticketed ? 0.5 : 1,
      });
      if (ticketed) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 0.05;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x - 0.08, p.y - 0.3);
        ctx.lineTo(p.x - 0.02, p.y - 0.24);
        ctx.lineTo(p.x + 0.09, p.y - 0.37);
        ctx.stroke();
      }
    }
    // The true front of the line: a small chevron over the first passenger still waiting for a bus.
    if (committed < end && committed >= this.visualQi) {
      const p = slotPos(L, this.disp[committed]);
      const bob = Math.sin(this.time * 6) * 0.04;
      ctx.fillStyle = '#ffcf3f';
      ctx.strokeStyle = 'rgba(40,30,0,0.8)';
      ctx.lineWidth = 0.03;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 0.3 + bob);
      ctx.lineTo(p.x - 0.11, p.y - 0.45 + bob);
      ctx.lineTo(p.x + 0.11, p.y - 0.45 + bob);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    const more = q.length - end;
    if (more > 0) {
      const last = L.slots[L.slots.length - 1];
      const x = last.x - 0.12;
      const y = last.y;
      ctx.fillStyle = 'rgba(20,28,38,0.85)';
      roundRect(ctx, x - 0.4, y - 0.19, 0.8, 0.38, 0.19);
      ctx.fill();
      unitText(ctx, `+${more}`, x, y, 0.24, '#fff', { weight: 800 });
    }
  }

  private drawPreview(): void {
    const id = this.previewId;
    if (id < 0) return;
    const v = this.vis[id];
    if (v.phase !== 'lot') return;
    const ctx = this.ctx;
    const m = this.model;
    const spec = KIND_SPECS[v.kind];
    const def = m.level.vehicles[id];
    const f = DIR_VECS[def.dir];
    const hit = m.isPathFree(id) ? null : m.firstHit(id);
    const L = this.layout;
    // Distance from the nose to where the path leaves the lot.
    const nose = { x: v.homeX + f.x * spec.length / 2, y: v.homeY + f.y * spec.length / 2 };
    let tEdge = Infinity;
    if (f.x > 1e-6) tEdge = Math.min(tEdge, (L.lotW + 0.6 - nose.x) / f.x);
    if (f.x < -1e-6) tEdge = Math.min(tEdge, (-0.6 - nose.x) / f.x);
    if (f.y > 1e-6) tEdge = Math.min(tEdge, (L.lotH + 0.6 - nose.y) / f.y);
    if (f.y < -1e-6) tEdge = Math.min(tEdge, (-0.6 - nose.y) / f.y);
    const len = (hit ? hit.dist : tEdge) * this.previewT;
    const clamped = m.clampLeft(id) > 0;
    const ok = !hit && !clamped;
    const col = ok ? '80,220,120' : '255,90,80';
    ctx.save();
    ctx.translate(v.homeX, v.homeY);
    ctx.rotate(v.homeAngle);
    const y0 = -spec.length / 2;
    const g = ctx.createLinearGradient(0, y0, 0, y0 - Math.max(0.01, len));
    g.addColorStop(0, `rgba(${col},0.55)`);
    g.addColorStop(1, `rgba(${col},0.15)`);
    ctx.fillStyle = g;
    ctx.fillRect(-spec.width / 2, y0 - len, spec.width, len);
    ctx.strokeStyle = `rgba(${col},0.9)`;
    ctx.lineWidth = 0.05;
    ctx.setLineDash([0.18, 0.12]);
    ctx.strokeRect(-spec.width / 2, y0 - len, spec.width, len);
    ctx.setLineDash([]);
    ctx.lineWidth = 0.09;
    roundRect(ctx, -spec.width / 2 - 0.08, -spec.length / 2 - 0.08, spec.width + 0.16, spec.length + 0.16, 0.18);
    ctx.stroke();
    if (ok) {
      ctx.fillStyle = `rgba(${col},0.95)`;
      ctx.beginPath();
      ctx.moveTo(0, y0 - len - 0.35);
      ctx.lineTo(-0.3, y0 - len + 0.05);
      ctx.lineTo(0.3, y0 - len + 0.05);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    // Caption under the bus: what releasing will do.
    if (this.previewT >= 1) {
      const cap = ok ? (m.freeBay() >= 0 ? 'release = go · slide off = cancel' : 'no free bay') : clamped ? 'clamped' : 'blocked';
      // Constant ~11 CSS px regardless of how far the board is zoomed.
      const fs = Math.max(0.2, 11 / this.scale);
      const cy = v.homeY + Math.max(Math.abs(Math.cos(v.homeAngle)), 0.5) * (spec.length / 2) + fs * 2;
      const w = 0.25 + cap.length * fs * 0.56;
      const cx = Math.min(this.layout.lotW + 0.6 - w / 2, Math.max(-0.6 + w / 2, v.homeX));
      ctx.fillStyle = 'rgba(14,22,31,0.88)';
      roundRect(ctx, cx - w / 2, cy - fs, w, fs * 2, fs);
      ctx.fill();
      unitText(ctx, cap, cx, cy, fs, ok && m.freeBay() >= 0 ? '#9df0b5' : '#ffb0a8', { weight: 800 });
    }
    if (hit && hit.blocker >= 0) {
      const b = this.vis[hit.blocker];
      const bs = KIND_SPECS[b.kind];
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.angle);
      ctx.strokeStyle = `rgba(255,90,80,${0.6 + 0.4 * Math.sin(this.time * 10)})`;
      ctx.lineWidth = 0.09;
      roundRect(ctx, -bs.width / 2 - 0.08, -bs.length / 2 - 0.08, bs.width + 0.16, bs.length + 0.16, 0.18);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** U-turn arrows at the ends of the snaking rows so the line reads in order. */
  private drawLineMarkers(): void {
    const L = this.layout;
    const ctx = this.ctx;
    const perRow = L.slots.length / 3;
    if (!Number.isInteger(perRow)) return;
    const waiting = this.model.queue.length - this.visualQi;
    ctx.save();
    ctx.strokeStyle = 'rgba(70,80,95,0.35)';
    ctx.fillStyle = 'rgba(70,80,95,0.35)';
    ctx.lineWidth = 0.06;
    ctx.lineCap = 'round';
    for (let r = 0; r < 2; r++) {
      if (waiting <= (r + 1) * perRow) break; // only where the line actually turns
      const a = L.slots[(r + 1) * perRow - 1];
      const b = L.slots[(r + 1) * perRow];
      const right = r % 2 === 0;
      const x = a.x + (right ? 0.24 : -0.24);
      const r0 = Math.abs(a.y - b.y) / 2;
      const cy = (a.y + b.y) / 2;
      ctx.beginPath();
      ctx.arc(x - (right ? 0.05 : -0.05), cy, r0 * 0.8, right ? Math.PI / 2 : Math.PI / 2, right ? -Math.PI / 2 : (Math.PI * 3) / 2, right);
      ctx.stroke();
      // arrow head pointing back along the next row
      const hx = x - (right ? 0.05 : -0.05);
      const hy = cy - r0 * 0.8;
      const d = right ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(hx + d * 0.14, hy);
      ctx.lineTo(hx, hy - 0.09);
      ctx.lineTo(hx, hy + 0.09);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  /** Pulsing amber outline and label on the last free bay: filling it wrongly loses the level. */
  private drawLastBayWarning(): void {
    const m = this.model;
    if (m.status !== 'playing') return;
    let free = -1;
    let count = 0;
    for (let b = 0; b < m.bays.length; b++) {
      if (m.bayOpen[b] && m.bays[b] < 0) {
        count++;
        // Show it on a bay that is visually free.
        if (free < 0 || this.bayQueue[b].length === 0) free = b;
      }
    }
    if (count !== 1 || free < 0) return;
    const L = this.layout;
    const pulse = 0.55 + 0.45 * Math.sin(this.time * 5);
    drawBayOverlay(this.ctx, L, free, 'open', pulse, this.time, this.theme);
    if (this.bayQueue[free].length === 0) {
      unitText(this.ctx, 'LAST BAY', L.bayX[free], (L.bayTop + L.bayBottom) / 2 + 0.2, 0.2, `rgba(255,214,90,${0.6 + 0.4 * pulse})`, {
        weight: 900,
        stroke: 'rgba(0,0,0,0.55)',
        strokeW: 0.05,
      });
    }
  }

  private drawHint(): void {
    if (this.hintT <= 0 || this.hintId < 0) return;
    const v = this.vis[this.hintId];
    if (v.phase !== 'lot') return;
    const ctx = this.ctx;
    const spec = KIND_SPECS[v.kind];
    const a = Math.min(1, this.hintT) * (0.55 + 0.45 * Math.sin(this.time * 9));
    ctx.save();
    ctx.translate(v.x, v.y);
    ctx.rotate(v.angle);
    ctx.strokeStyle = `rgba(255,224,64,${a})`;
    ctx.lineWidth = 0.1;
    roundRect(ctx, -spec.width / 2 - 0.12, -spec.length / 2 - 0.12, spec.width + 0.24, spec.length + 0.24, 0.22);
    ctx.stroke();
    // Arrow showing the way out.
    const bob = Math.sin(this.time * 7) * 0.08;
    ctx.fillStyle = `rgba(255,224,64,${a})`;
    ctx.beginPath();
    ctx.moveTo(0, -spec.length / 2 - 0.62 - bob);
    ctx.lineTo(-0.24, -spec.length / 2 - 0.3 - bob);
    ctx.lineTo(0.24, -spec.length / 2 - 0.3 - bob);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawParticles(): void {
    const ctx = this.ctx;
    for (const p of this.particles) {
      const a = Math.min(1, p.life / (p.max * 0.4));
      ctx.globalAlpha = Math.max(0, a);
      ctx.fillStyle = p.color;
      if (p.kind === 'confetti') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillRect(-p.size, -p.size * 0.5, p.size * 2, p.size);
        ctx.restore();
      } else if (p.kind === 'star') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        star(ctx, p.size * 1.4);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawTexts(): void {
    const ctx = this.ctx;
    for (const t of this.texts) {
      ctx.globalAlpha = Math.min(1, t.life / (t.max * 0.5));
      unitText(ctx, t.text, t.x, t.y, 0.36, t.color, { weight: 900, stroke: 'rgba(0,0,0,0.6)', strokeW: 0.08 });
    }
    ctx.globalAlpha = 1;
  }
}

function maxLength(m: GameModel): number {
  let L = 0;
  for (const v of m.level.vehicles) L = Math.max(L, KIND_SPECS[v.kind].length);
  return L || 1;
}

function layer(v: VVis): number {
  switch (v.phase) {
    case 'lot':
      return 0;
    case 'wait':
      return 1;
    case 'parked':
      return 2;
    case 'drive':
      return 3;
    case 'depart':
      return 4;
    case 'liftwait':
      return v.alt > 0 ? 6 : 1;
    case 'lift':
      return 6;
    default:
      return 5;
  }
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function angleDiff(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function easeInQuad(t: number): number {
  return t * t;
}

function easeOutCubic(t: number): number {
  const u = 1 - t;
  return 1 - u * u * u;
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function star(ctx: CanvasRenderingContext2D, r: number): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
    if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
    else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
  }
  ctx.closePath();
}

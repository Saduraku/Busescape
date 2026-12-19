import { h, icon, clearChildren, type ICON } from './dom';
import type { Settings } from '../storage';
import { drawVehicle25D, drawVehicleShadow25D, type Vehicle25DOptions } from '../render/sprites';
import { drawCarPark } from '../render/carpark';
import { PY } from '../render/projection';
import { KIND_SPECS } from '../core/vehicles';
import type { VehicleKind } from '../core/types';
import { UNLOCK, unlocked } from '../unlocks';

export interface HomeActions {
  play(): void;
  levels(): void;
  endless(): void;
  settings(): void;
  fleet(): void;
  daily(): void;
}

/** Animated title screen: buses parade along a road behind the logo. */
export class HomeScreen {
  readonly el: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private playLabel: HTMLSpanElement;
  private playSub: HTMLSpanElement;
  private endlessSub: HTMLSpanElement;
  private dailySub: HTMLSpanElement;
  private tagline: HTMLElement | null = null;
  private buttons: HTMLElement | null = null;
  private foot: HTMLElement | null = null;
  private buses: { kind: VehicleKind; color: number; x: number; lane: number; speed: number }[] = [];
  private t = 0;

  constructor(root: HTMLElement, a: HomeActions) {
    this.canvas = h('canvas', { class: 'home-canvas' });
    this.playLabel = h('span', {}, 'Play');
    this.playSub = h('small', {}, 'Level 1');
    this.endlessSub = h('small', {}, '');
    this.dailySub = h('small', {}, '');
    const big = (ic: keyof typeof ICON, main: HTMLElement | string, sub: HTMLElement | null, cls: string, fn: () => void) =>
      h('button', { class: `btn ${cls}`, onclick: fn }, icon(ic), h('span', { class: 'lbl' }, main, sub));
    this.el = h(
      'div',
      { class: 'screen home' },
      this.canvas,
      h(
        'div',
        { class: 'home-inner' },
        h('div', { class: 'logo' }, h('span', { class: 'l1' }, 'GRIDLOCK'), h('span', { class: 'l2' }, 'DEPOT')),
        h('p', { class: 'tagline' }, 'Clear the jam. Fill the buses.'),
        h(
          'div',
          { class: 'home-buttons' },
          big('play', this.playLabel, this.playSub, 'btn-primary btn-xl', () => a.play()),
          big('grid', 'Levels', null, 'btn-secondary', () => a.levels()),
          h(
            'div',
            { class: 'btn-row' },
            big('infinity', 'Endless', this.endlessSub, 'btn-secondary', () => a.endless()),
            big('star', 'Daily', this.dailySub, 'btn-secondary', () => a.daily()),
          ),
          h(
            'div',
            { class: 'btn-row' },
            big('bus', 'Fleet', null, 'btn-ghost', () => a.fleet()),
            big('gear', 'Settings', null, 'btn-ghost', () => a.settings()),
          ),
        ),
        // Room for the bus parade (drawn on the canvas); shrinks first on short screens.
        h('div', { class: 'home-parade', 'aria-hidden': 'true' }),
        h('p', { class: 'foot' }, 'Offline · no ads · no tracking'),
      ),
    );
    root.append(this.el);
    this.tagline = this.el.querySelector('.tagline');
    this.buttons = this.el.querySelector('.home-buttons');
    this.foot = this.el.querySelector('.foot');
    // Two convoys, one per lane, each moving at a single speed so nobody overlaps.
    for (let lane = 0; lane < 2; lane++) {
      let x = lane ? 1.3 : 0;
      for (let i = 0; i < 6; i++) {
        // Only the starting fleet: later vehicle types stay a surprise until they unlock.
        const kind = BASE_FLEET[(i * 2 + lane) % BASE_FLEET.length];
        const len = KIND_SPECS[kind].length;
        x += len / 2;
        this.buses.push({ kind, color: (i * 4 + lane * 5) % 6, x, lane, speed: lane ? 1.25 : 1.6 });
        x += len / 2 + 1.1 + ((i * 7 + lane) % 3) * 0.6;
      }
    }
  }

  private drawJam(ctx: CanvasRenderingContext2D, ppu: number, W: number, H: number): void {
    // Fit the vignette into the gap between the tagline and the buttons (measured from the DOM).
    const unitPx = ppu / (window.devicePixelRatio > 0 ? Math.min(3, window.devicePixelRatio) : 1);
    const top = (this.tagline?.getBoundingClientRect().bottom ?? H * unitPx * 0.3) / unitPx;
    const bottom = (this.buttons?.getBoundingClientRect().top ?? H * unitPx * 0.45) / unitPx;
    const gap = bottom - top;
    if (gap < 1.2) return;
    const box = { w: 7.4, h: 2.6 };
    const scale = Math.min(1.1, (W - 0.8) / box.w, (gap * 0.82) / box.h);
    const cx = W / 2;
    const cy = top + gap / 2 + 0.05;
    const R = Math.PI / 2;
    const jam: { kind: VehicleKind; color: number; x: number; y: number; a: number }[] = [
      { kind: 'city', color: 1, x: -2.2, y: -0.55, a: R },
      { kind: 'mini', color: 0, x: -0.1, y: -0.62, a: Math.PI / 4 },
      { kind: 'midi', color: 2, x: 1.65, y: -0.55, a: -R },
      { kind: 'city', color: 4, x: -2.0, y: 0.6, a: -R },
      { kind: 'city', color: 3, x: 1.0, y: 0.6, a: R },
      { kind: 'mini', color: 7, x: 3.3, y: 0.05, a: 0 },
    ];
    const t = this.t;
    const order = jam.map((j, i) => ({ j, i })).sort((p, q) => p.j.y - q.j.y);
    for (const { j, i } of order) {
      const wob = Math.sin(t * 1.7 + i * 1.3) * 0.015;
      vehicleAt(ctx, j.kind, j.color, cx + j.x * scale, cy + j.y * scale, j.a + wob, scale, t);
    }
  }

  setInfo(level: number, resume: boolean, endlessBest: number, dailyStars: number | null): void {
    this.playLabel.textContent = resume ? 'Continue' : 'Play';
    this.playSub.textContent = `Level ${level}`;
    this.endlessSub.textContent = endlessBest > 0 ? `Cleared ${endlessBest}` : 'Random depots';
    this.dailySub.textContent = dailyStars === null ? "Today's depot" : `Done ${'★'.repeat(dailyStars)}`;
  }

  show(on: boolean): void {
    this.el.classList.toggle('hidden', !on);
  }

  get visible(): boolean {
    return !this.el.classList.contains('hidden');
  }

  /** Animate the background parade. */
  frame(dt: number): void {
    if (!this.visible) return;
    this.t += dt;
    const c = this.canvas;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = c.clientWidth;
    const hh = c.clientHeight;
    if (!w || !hh) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hh * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(hh * dpr);
    }
    const ctx = c.getContext('2d')!;
    const unit = Math.max(26, Math.min(48, w / 9));
    const ppu = unit * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(ppu, 0, 0, ppu, 0, 0);
    // Jammed-depot vignette between the logo and the buttons.
    this.drawJam(ctx, ppu, w / unit, hh / unit);

    // The parade road goes in the gap between the buttons and the footer (measured from the
    // DOM, so it never overlaps them). On short screens it is drawn a bit smaller, and not at
    // all when even that does not fit.
    const top = c.getBoundingClientRect().top;
    const gapTop = (this.buttons?.getBoundingClientRect().bottom ?? hh * 0.75) - top;
    const gapBottom = (this.foot?.getBoundingClientRect().top ?? hh - 30) - top;
    const ROAD_BAND = 2.4; // road incl. kerbs, in units
    const MARGIN_PX = 8;
    const fitUnit = Math.floor(((gapBottom - gapTop - 2 * MARGIN_PX) / ROAD_BAND) * 2) / 2;
    const roadUnit = Math.min(unit, fitUnit);
    if (roadUnit < Math.max(22, unit * 0.7)) return;
    this.drawParade(ctx, dt, roadUnit * dpr, w / roadUnit, (gapTop + gapBottom) / 2 / roadUnit);
  }

  private drawParade(ctx: CanvasRenderingContext2D, dt: number, ppu: number, W: number, roadY: number): void {
    ctx.setTransform(ppu, 0, 0, ppu, 0, 0);
    // road
    ctx.fillStyle = '#2c3744';
    ctx.fillRect(0, roadY - 1.1, W, 2.2);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    for (let x = -((this.t * 1.5) % 1.2); x < W; x += 1.2) ctx.fillRect(x, roadY - 0.03, 0.6, 0.06);
    ctx.fillStyle = '#3f4c5b';
    ctx.fillRect(0, roadY - 1.2, W, 0.1);
    ctx.fillRect(0, roadY + 1.1, W, 0.1);
    let maxX = 0;
    for (const b of this.buses) maxX = Math.max(maxX, b.x + KIND_SPECS[b.kind].length);
    const span = Math.max(W + 8, maxX + 2);
    for (const b of this.buses) {
      b.x += b.speed * dt * (b.lane ? -1 : 1);
      if (b.x > span) b.x -= span;
      if (b.x < 0) b.x += span;
      const x = b.x - 4;
      const y = roadY + (b.lane ? -0.55 : 0.55);
      const angle = b.lane ? -Math.PI / 2 : Math.PI / 2;
      vehicleAt(ctx, b.kind, b.color, x, y, angle, 1, this.t);
    }
  }
}

export interface LevelInfo {
  n: number;
  /** 0..3 (cleared, no boosters, no extra bay). */
  stars: number;
  locked: boolean;
  tag?: string;
  current: boolean;
  beaten?: boolean;
}

export class LevelsScreen {
  readonly el: HTMLDivElement;
  private grid: HTMLDivElement;
  private totalStars: HTMLSpanElement;

  constructor(
    root: HTMLElement,
    private onBack: () => void,
    private onPick: (n: number) => void,
  ) {
    this.grid = h('div', { class: 'level-grid' });
    this.totalStars = h('span', { class: 'total-stars' });
    this.el = h(
      'div',
      { class: 'screen levels hidden' },
      h(
        'div',
        { class: 'screen-head' },
        h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: () => this.onBack() }, icon('back')),
        h('h1', {}, 'Levels'),
        this.totalStars,
      ),
      h('div', { class: 'screen-scroll' }, this.grid),
    );
    root.append(this.el);
  }

  render(levels: LevelInfo[]): void {
    clearChildren(this.grid);
    let stars = 0;
    let cur: HTMLElement | null = null;
    for (const l of levels) {
      // A section per block of 10 levels. The backgrounds are a surprise: no names or hints here.
      if ((l.n - 1) % 10 === 0) {
        const first = l.n;
        const last = Math.min(levels.length, l.n + 9);
        const inSec = levels.filter((x) => x.n >= first && x.n <= last);
        const got = inSec.reduce((a, x) => a + x.stars, 0);
        const head = h(
          'div',
          { class: `world-head ${inSec[0]?.locked ? 'locked' : ''}` },
          h('span', { class: 'world-dot' }),
          h('span', { class: 'world-name' }, `Levels ${first}–${last}`),
          h('span', { class: 'world-range' }, ''),
          h('span', { class: 'world-stars' }, `★ ${got}/${inSec.length * 3}`),
        );
        this.grid.append(head);
      }
      stars += l.stars;
      const starRow = h('span', { class: 'lv-stars' });
      for (let i = 0; i < 3; i++) {
        const s = icon('star');
        s.classList.add(i < l.stars ? 'on' : 'off');
        starRow.append(s);
      }
      const b = h(
        'button',
        {
          class: `lv ${l.locked ? 'locked' : ''} ${l.current ? 'current' : ''} ${l.beaten ? 'beaten' : ''} ${l.tag ? 'tag-' + l.tag : ''}`,
          disabled: l.locked,
          'aria-label': `Level ${l.n}`,
        },
        l.locked ? icon('lock') : h('span', { class: 'lv-n' }, String(l.n)),
        l.tag === 'boss' && !l.locked ? h('span', { class: 'lv-crown' }, icon('crown')) : null,
        l.locked ? null : starRow,
      );
      if (!l.locked) b.addEventListener('click', () => this.onPick(l.n));
      if (l.current) cur = b;
      this.grid.append(b);
    }
    this.totalStars.textContent = `★ ${stars} / ${levels.length * 3}`;
    if (cur) requestAnimationFrame(() => cur!.scrollIntoView({ block: 'center' }));
  }

  show(on: boolean): void {
    this.el.classList.toggle('hidden', !on);
  }
}

export class SettingsScreen {
  readonly el: HTMLDivElement;
  private list: HTMLDivElement;

  constructor(
    root: HTMLElement,
    private onBack: () => void,
    private onChange: (s: Settings) => void,
    private onReset: () => void,
  ) {
    this.list = h('div', { class: 'settings-list' });
    this.el = h(
      'div',
      { class: 'screen settings hidden' },
      h(
        'div',
        { class: 'screen-head' },
        h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: () => this.onBack() }, icon('back')),
        h('h1', {}, 'Settings'),
        h('span', {}),
      ),
      h('div', { class: 'screen-scroll' }, this.list),
    );
    root.append(this.el);
  }

  render(s: Settings, stats: { label: string; value: string }[] = [], reached = 1): void {
    const has = (f: keyof typeof UNLOCK) => unlocked(f, reached);
    const seatList = ['Car 4', 'Midibus 6', 'City Bus 8'];
    if (has('double')) seatList.push('Double-Decker 12');
    if (has('ambulance')) seatList.push('Ambulance 6');
    if (has('fire')) seatList.push('Fire Engine 8');
    clearChildren(this.list);
    const row = (key: keyof Settings, ic: keyof typeof ICON, title: string, desc: string) => {
      const input = h('input', { type: 'checkbox', class: 'switch' }) as HTMLInputElement;
      input.checked = s[key];
      input.addEventListener('change', () => this.onChange({ ...s, [key]: input.checked }));
      return h('label', { class: 'set-row' }, icon(ic), h('span', { class: 'set-text' }, h('b', {}, title), h('small', {}, desc)), input);
    };
    this.list.append(
      row('sound', 'sound', 'Sound', 'Synthesised effects'),
      row('haptics', 'vibrate', 'Vibration', 'Short buzz on bumps and moves'),
      row('reducedMotion', 'motion', 'Reduce effects', 'Fewer particles and screen shake'),
      stats.length
        ? h(
            'div',
            { class: 'stats' },
            h('b', {}, 'Your depot'),
            ...stats.map((r) => h('div', { class: 'stat-row' }, h('span', {}, r.label), h('strong', {}, r.value))),
          )
        : '',
      h('button', { class: 'btn btn-danger', onclick: () => this.onReset() }, icon('restart'), h('span', { class: 'lbl' }, 'Reset progress')),
      h(
        'div',
        { class: 'about' },
        h('b', {}, 'How to play'),
        h('p', {}, 'Tap a bus to drive it out of the lot. If something is in its way it bumps and rolls back. A bus that gets out parks in a free bay and passengers of its colour board in line order. Full buses leave. If every bay is taken and the next passenger has no bus, the depot jams.'),
        h('p', {}, 'Tap the eye button, or the line itself, to see everyone waiting, including people off-screen.'),
        has('fire') ? h('p', {}, `Firefighters ride fire engines: once one is in the first 20 places of the line${has('multiFree') ? ' (the 10 you can see, on three-line depots)' : ''} you have 20 seconds to get the whole crew away.`) : '',
        has('ambulance') ? h('p', {}, 'Paramedics ride ambulances: once one is that close to the front they must all be away within the moves shown.') : '',
        has('mystery') ? h('p', {}, 'Mystery buses hide their colour (and you cannot tell their size from the paint) until nothing blocks their way out.') : '',
        has('carPark') ? h('p', {}, 'Multi-storey car parks hold buses you cannot see. Each time the exit is clear the next one drives out and waits just outside.') : '',
        has('keys') ? h('p', {}, 'A bus with a key unlocks the padlocked mystery bus with the same mark once the key bus reaches a bay. Until then the padlocked bus stays put.') : '',
        has('multiFree') ? h('p', {}, 'Some depots have three lines of passengers, 10 visible in each. Anyone at the front of any line may board.') : '',
        has('multiLights') ? h('p', {}, 'With traffic lights, only the green line boards. The light moves one line to the right after 10 passengers board (from the last line back to the first), or sooner if the green line empties.') : '',
        h('p', {}, 'Three stars per level: one for clearing it, one for using no boosters (Shuffle, Sort, Crane, Hint), one for not needing the extra bus bay (offered after every 20 failed attempts).'),
        h('p', {}, '"misclick!" takes back your last move, once per attempt, even the move that lost the level. It costs no stars.'),
        h('p', {}, `Seats: ${seatList.join(' · ')}.`),
      ),
    );
  }

  show(on: boolean): void {
    this.el.classList.toggle('hidden', !on);
  }
}

interface FleetEntry {
  kind: VehicleKind;
  color: number | 'mystery';
  title: string;
  desc: string;
  key?: boolean;
  park?: boolean;
}

/** Gallery of the bus types and special variants, drawn with the in-game sprites. */
export class FleetScreen {
  readonly el: HTMLDivElement;
  private list: HTMLDivElement;
  constructor(
    root: HTMLElement,
    private onBack: () => void,
  ) {
    this.list = h('div', { class: 'fleet-list' });
    this.el = h(
      'div',
      { class: 'screen fleet hidden' },
      h(
        'div',
        { class: 'screen-head' },
        h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: () => this.onBack() }, icon('back')),
        h('h1', {}, 'The Fleet'),
        h('span', {}),
      ),
      h('div', { class: 'screen-scroll' }, this.list),
    );
    root.append(this.el);
  }

  render(reached = 1): void {
    clearChildren(this.list);
    const all: (FleetEntry & { unlock?: keyof typeof UNLOCK })[] = [
      { kind: 'mini', color: 0, title: KIND_SPECS.mini.name, desc: 'A boxy little hatchback. Squeezes out of tight gaps.' },
      { kind: 'midi', color: 1, title: KIND_SPECS.midi.name, desc: 'The all-rounder of the depot.' },
      { kind: 'city', color: 2, title: KIND_SPECS.city.name, desc: 'Long single-decker. Takes a big bite of the line.' },
      { kind: 'fire', color: 12, unlock: 'fire', title: KIND_SPECS.fire.name, desc: 'Carries 8 firefighters. Once one is near the front of the line you have 20 seconds to get them all away.' },
      { kind: 'ambulance', color: 13, unlock: 'ambulance', title: KIND_SPECS.ambulance.name, desc: 'Carries 6 paramedics. Once one is near the front they must all be away within a few moves.' },
      { kind: 'city', color: 'mystery', unlock: 'mystery', title: 'Mystery bus', desc: 'Car, midibus or city bus: colour stays hidden until nothing blocks its way out.' },
      { kind: 'midi', color: 5, unlock: 'carPark', park: true, title: 'Car park', desc: 'A multi-storey exit full of hidden buses. They drive out one at a time when the way is clear.' },
      { kind: 'midi', color: 'mystery', unlock: 'keys', key: true, title: 'Key & padlock', desc: 'Get the key bus into a bay and its padlocked partner unlocks and shows its colour.' },
      { kind: 'double', color: 4, unlock: 'double', title: KIND_SPECS.double.name, desc: 'Same footprint as a city bus, half as tall again, 12 seats.' },
    ];
    const entries = all.filter((e) => !e.unlock || unlocked(e.unlock, reached));
    for (const e of entries) {
      const spec = KIND_SPECS[e.kind];
      const cv = h('canvas', { class: 'fleet-canvas' });
      const card = h(
        'div',
        { class: 'fleet-card' },
        cv,
        h(
          'div',
          { class: 'fleet-text' },
          h('b', {}, e.title),
          h('span', { class: 'fleet-seats' }, e.park ? 'hidden buses' : e.key ? 'a pair' : e.color === 'mystery' ? '4, 6 or 8 seats' : `${spec.seats} seats`),
          h('small', {}, e.desc),
        ),
      );
      this.list.append(card);
      requestAnimationFrame(() => this.draw(cv, e));
    }
  }

  private draw(cv: HTMLCanvasElement, e: FleetEntry): void {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = cv.clientWidth || 150;
    const hh = cv.clientHeight || 66;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(hh * dpr);
    const ctx = cv.getContext('2d')!;
    const unit = Math.min((w - 10) / 3.3, (hh - 4) / 1.75);
    const ppu = unit * dpr;
    ctx.setTransform(ppu, 0, 0, ppu, (w / 2) * dpr, (hh / 2) * dpr);
    const A = 0.62 * Math.PI; // three-quarter view: nose to the right, towards the camera
    if (e.park) {
      ctx.save();
      ctx.scale(1, PY);
      drawCarPark(ctx, { x: -0.75, y: 0.05 / PY, w: 1.5, h: 1.5, dir: 2, slots: [] }, 3, 0);
      ctx.restore();
      vehicleAt(ctx, 'midi', 'mystery', 0.95, 0.2, Math.PI / 2, 0.8, 0);
      return;
    }
    if (e.key) {
      vehicleAt(ctx, 'mini', 0, -0.85, 0.15, A, 0.95, 0, { keyPair: 0 });
      vehicleAt(ctx, 'midi', 'mystery', 0.85, 0.15, A, 0.95, 0, { lockPair: 0 });
      return;
    }
    const spec = KIND_SPECS[e.kind];
    vehicleAt(ctx, e.kind, e.color, 0, 0.18, A, 1, 0, { filled: e.color === 'mystery' ? 0 : Math.floor(spec.seats / 2), showPips: false });
  }


  show(on: boolean): void {
    this.el.classList.toggle('hidden', !on);
  }
}

/** The starting fleet (later vehicle types are only shown once unlocked). */
const BASE_FLEET: VehicleKind[] = ['mini', 'midi', 'city'];

/**
 * Draws one 2.5D vehicle (with its shadow) centred at (x, y) in the current, untilted
 * transform: the ground squash is applied locally so menus match the in-game camera.
 */
function vehicleAt(
  ctx: CanvasRenderingContext2D,
  kind: VehicleKind,
  color: number | 'mystery',
  x: number,
  y: number,
  angle: number,
  k: number,
  time: number,
  extra: Partial<Vehicle25DOptions> = {},
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, k * PY);
  drawVehicleShadow25D(ctx, kind, 0, 0, angle);
  drawVehicle25D(ctx, kind, 0, 0, angle, { color, filled: 0, showPips: false, time, arrow: true, ...extra });
  ctx.restore();
}

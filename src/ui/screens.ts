import { h, icon, clearChildren, type ICON } from './dom';
import type { Settings } from '../storage';
import { SpriteCache, drawVehicleOverlay, drawVehicleShadow } from '../render/sprites';
import { KIND_SPECS } from '../core/vehicles';
import { VEHICLE_KINDS, type VehicleKind } from '../core/types';
import { PALETTE } from '../core/palette';
import { sectionForLevel, themeForLevel } from '../themes';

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
  private sprites = new SpriteCache();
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
        const kind = VEHICLE_KINDS[(i * 2 + lane * 3) % VEHICLE_KINDS.length];
        const len = KIND_SPECS[kind].length;
        x += len / 2;
        this.buses.push({ kind, color: (i * 4 + lane * 5) % PALETTE.length, x, lane, speed: lane ? 1.25 : 1.6 });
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
      { kind: 'double', color: 4, x: -2.0, y: 0.6, a: -R },
      { kind: 'city', color: 3, x: 1.0, y: 0.6, a: R },
      { kind: 'mini', color: 7, x: 3.3, y: 0.05, a: 0 },
    ];
    const t = this.t;
    for (const pass of [0, 1]) {
      for (let i = 0; i < jam.length; i++) {
        const j = jam[i];
        const spec = KIND_SPECS[j.kind];
        const wob = Math.sin(t * 1.7 + i * 1.3) * 0.015;
        const x = cx + j.x * scale;
        const y = cy + j.y * scale;
        ctx.save();
        if (pass === 0) {
          ctx.translate(x + 0.08 * spec.height * scale, y + 0.12 * spec.height * scale);
          ctx.rotate(j.a + wob);
          ctx.scale(scale, scale);
          drawVehicleShadow(ctx, j.kind);
        } else {
          const spr = this.sprites.vehicle(j.kind, j.color, ppu * scale);
          ctx.translate(x, y);
          ctx.rotate(j.a + wob);
          ctx.scale(scale, scale);
          ctx.drawImage(spr.canvas, -spr.w / 2, -spr.h / 2, spr.w, spr.h);
        }
        ctx.restore();
      }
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
      const spr = this.sprites.vehicle(b.kind, b.color, ppu);
      ctx.save();
      ctx.translate(x + 0.08 * KIND_SPECS[b.kind].height, y + 0.12 * KIND_SPECS[b.kind].height);
      ctx.rotate(angle);
      drawVehicleShadow(ctx, b.kind);
      ctx.restore();
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.drawImage(spr.canvas, -spr.w / 2, -spr.h / 2, spr.w, spr.h);
      ctx.restore();
    }
  }
}

export interface LevelInfo {
  n: number;
  /** 0..2 (no boosters, no extra bay). */
  stars: number;
  locked: boolean;
  tag?: string;
  current: boolean;
  beaten?: boolean;
  /** Beaten with the extra bus bay. */
  asterisk?: boolean;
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
      // A section per block of 10 levels: the depot background changes with each block.
      if ((l.n - 1) % 10 === 0) {
        const sec = sectionForLevel(l.n);
        const inSec = levels.filter((x) => x.n >= sec.first && x.n <= sec.last);
        const got = inSec.reduce((a, x) => a + x.stars, 0);
        const head = h(
          'div',
          { class: `world-head ${inSec[0]?.locked ? 'locked' : ''}` },
          h('span', { class: 'world-dot' }),
          h('span', { class: 'world-name' }, sec.theme.name),
          h('span', { class: 'world-range' }, `${sec.first}–${sec.last}`),
          h('span', { class: 'world-stars' }, `★ ${got}/${inSec.length * 2}`),
        );
        head.style.setProperty('--world', sec.theme.accent);
        this.grid.append(head);
      }
      stars += l.stars;
      const starRow = h('span', { class: 'lv-stars' });
      for (let i = 0; i < 2; i++) {
        const s = icon('star');
        s.classList.add(i < l.stars ? 'on' : 'off');
        starRow.append(s);
      }
      const b = h(
        'button',
        {
          class: `lv ${l.locked ? 'locked' : ''} ${l.current ? 'current' : ''} ${l.beaten ? 'beaten' : ''} ${l.tag ? 'tag-' + l.tag : ''}`,
          disabled: l.locked,
          style: `--world:${themeForLevel(l.n).accent}`,
          'aria-label': `Level ${l.n}${l.asterisk ? ' (beaten with an extra bay)' : ''}`,
        },
        l.locked ? icon('lock') : h('span', { class: 'lv-n' }, String(l.n), l.asterisk ? h('sup', { class: 'lv-ast' }, '*') : null),
        l.tag === 'boss' && !l.locked ? h('span', { class: 'lv-crown' }, icon('crown')) : null,
        l.locked ? null : starRow,
      );
      if (!l.locked) b.addEventListener('click', () => this.onPick(l.n));
      if (l.current) cur = b;
      this.grid.append(b);
    }
    this.totalStars.textContent = `★ ${stars} / ${levels.length * 2}`;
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

  render(s: Settings, stats: { label: string; value: string }[] = []): void {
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
        h('p', {}, 'Paramedics ride ambulances: once one is in the first 20 places they must all be away within the moves shown. Firefighters ride fire engines: once one is in the first 20 places you have 20 seconds.'),
        h('p', {}, 'Two stars per level: one for using no boosters, one for not needing the extra bus bay (offered after every 20 failed attempts; levels beaten with it get a *).'),
        h('p', {}, 'Seats: Minibus 4 · Midibus 6 · City Bus 8 · Double-Decker 12 · Ambulance 6 · Fire Engine 8.'),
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
  clamp?: number;
}

/** Gallery of the bus types and special variants, drawn with the in-game sprites. */
export class FleetScreen {
  readonly el: HTMLDivElement;
  private list: HTMLDivElement;
  private sprites = new SpriteCache();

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

  render(): void {
    clearChildren(this.list);
    const entries: FleetEntry[] = [
      { kind: 'mini', color: 0, title: KIND_SPECS.mini.name, desc: 'Nippy and short. Squeezes out of tight gaps.' },
      { kind: 'midi', color: 1, title: KIND_SPECS.midi.name, desc: 'The all-rounder of the depot.' },
      { kind: 'city', color: 2, title: KIND_SPECS.city.name, desc: 'Long single-decker. Takes a big bite of the line.' },
      { kind: 'double', color: 4, title: KIND_SPECS.double.name, desc: 'Same footprint as a city bus, two decks of seats.' },
      { kind: 'fire', color: 10, title: KIND_SPECS.fire.name, desc: 'Carries 8 firefighters. Once one is near the front of the line you have 20 seconds to get them all away.' },
      { kind: 'ambulance', color: 11, title: KIND_SPECS.ambulance.name, desc: 'Carries 6 paramedics. Once one is near the front they must all be away within a few moves.' },
      { kind: 'city', color: 'mystery', title: 'Mystery bus', desc: 'Colour stays hidden until nothing blocks its way out.' },
      { kind: 'midi', color: 3, clamp: 3, title: 'Clamped bus', desc: 'Wheel-clamped. Unlocks after the shown number of buses leave.' },
    ];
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
          h('span', { class: 'fleet-seats' }, e.color === 'mystery' ? '? seats' : `${spec.seats} seats`),
          h('small', {}, e.desc),
        ),
      );
      this.list.append(card);
      requestAnimationFrame(() => this.draw(cv, e));
    }
  }

  private draw(cv: HTMLCanvasElement, e: FleetEntry): void {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = cv.clientWidth || 140;
    const hh = cv.clientHeight || 64;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(hh * dpr);
    const ctx = cv.getContext('2d')!;
    const spec = KIND_SPECS[e.kind];
    const unit = Math.min((w - 12) / 3.4, (hh - 10) / 1.1);
    const ppu = unit * dpr;
    ctx.setTransform(ppu, 0, 0, ppu, (w / 2) * dpr, (hh / 2) * dpr);
    const spr = this.sprites.vehicle(e.kind, e.color, ppu);
    ctx.save();
    ctx.translate(0.08 * spec.height, 0.12 * spec.height);
    ctx.rotate(Math.PI / 2);
    drawVehicleShadow(ctx, e.kind);
    ctx.restore();
    ctx.save();
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(spr.canvas, -spr.w / 2, -spr.h / 2, spr.w, spr.h);
    drawVehicleOverlay(ctx, e.kind, {
      color: e.color,
      filled: e.color === 'mystery' ? 0 : Math.floor(spec.seats / 2),
      showPips: e.color !== 'mystery',
      clampLeft: e.clamp ?? 0,
      symbols: false,
      time: 0,
    });
    ctx.restore();
  }

  show(on: boolean): void {
    this.el.classList.toggle('hidden', !on);
  }
}

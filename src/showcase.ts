/**
 * Visual test page for the artwork (web/showcase.html). Not part of the game bundle.
 *
 * Query parameters:
 *   ?view=all     (default) every panel
 *   ?view=phone   only the depot scene, fitted to the viewport width like the game
 *   ?view=scene   only the depot scene at ?ppu= CSS px per unit (default 56)
 *   ?view=themes  the depot scene in every environment theme, side by side
 *   ?view=fleet   only the vehicle and passenger panels
 *   ?demo=dense   phone / scene views use a late-game 13x13 lot packed with diagonal buses
 *   ?lot=12x14x6  phone / scene views use an empty lot of that size (W x H x bays)
 *   ?theme=night  environment theme for the phone / scene views (any ThemeId)
 *   ?bench        time renderEnvironment per theme at phone and desktop sizes (DPR 3)
 *   ?t=1.5        freeze animation time (for deterministic screenshots)
 */
import { KIND_SPECS } from './core/vehicles';
import { PALETTE, NORMAL_COLORS, FIRE_COLOR, MEDIC_COLOR, colorsForLevel } from './core/palette';
import { VEHICLE_KINDS, type Dir, type ObstacleDef, type VehicleKind } from './core/types';
import { Rng } from './core/rng';
import { dirAngle, makeOBB, inflate, obbOverlap, aabbOBB, obbInsideRect } from './core/geometry';
import { computeLayout, parkY, doorPoint, slotPos, type WorldLayout } from './render/layout';
import { SpriteCache, drawVehicleShadow, drawVehicleOverlay, drawPassenger, unitText, shadowOffset, type ColorKey, type OverlayOptions } from './render/sprites';
import { renderEnvironment, drawBayOverlay, THEMES, THEME_IDS, type EnvironmentImage, type ThemeId } from './render/environment';

const params = new URLSearchParams(location.search);
const frozen = params.has('t') ? Number(params.get('t')) : null;
const view = params.get('view') ?? 'all';
const themeParam: ThemeId = (THEME_IDS as readonly string[]).includes(params.get('theme') ?? '') ? (params.get('theme') as ThemeId) : 'park';
const dense = params.get('demo') === 'dense';
const dpr = window.devicePixelRatio || 1;
const sprites = new SpriteCache();
const root = document.getElementById('root')!;

type Ctx = CanvasRenderingContext2D;
interface Panel {
  canvas: HTMLCanvasElement;
  ctx: Ctx;
  ppu: number;
  draw: (ctx: Ctx, t: number) => void;
  heading: HTMLElement | null;
}
const panels: Panel[] = [];

function addPanel(title: string, wUnits: number, hUnits: number, ppu: number, draw: (ctx: Ctx, t: number) => void, bare = false): Panel {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(wUnits * ppu * dpr);
  canvas.height = Math.round(hUnits * ppu * dpr);
  canvas.style.width = `${Math.round(wUnits * ppu)}px`;
  canvas.style.height = `${Math.round(hUnits * ppu)}px`;
  let heading: HTMLElement | null = null;
  if (bare) {
    root.appendChild(canvas);
  } else {
    const sec = document.createElement('section');
    heading = document.createElement('h2');
    heading.textContent = title;
    sec.appendChild(heading);
    sec.appendChild(canvas);
    root.appendChild(sec);
  }
  const p: Panel = { canvas, ctx: canvas.getContext('2d')!, ppu, draw, heading };
  panels.push(p);
  return p;
}

function beginUnits(p: Panel): void {
  p.ctx.setTransform(p.ppu * dpr, 0, 0, p.ppu * dpr, 0, 0);
}

const LOT_BG = '#6e7785';

function bg(ctx: Ctx, w: number, h: number, color = LOT_BG, grid = true): void {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  if (!grid) return;
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 0.02;
  ctx.beginPath();
  for (let x = 1; x < w; x++) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (let y = 1; y < h; y++) {
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
}

function label(ctx: Ctx, text: string, x: number, y: number, size = 0.2, color = 'rgba(255,255,255,0.9)', align: CanvasTextAlign = 'center'): void {
  unitText(ctx, text, x, y, size, color, { weight: 700, align });
}

interface Placed {
  kind: VehicleKind;
  color: ColorKey;
  x: number;
  y: number;
  angle: number;
  ov?: Partial<OverlayOptions>;
}

function overlay(p: Placed, t: number): OverlayOptions {
  return { color: p.color, filled: 0, showPips: true, clampLeft: 0, time: t, ...p.ov };
}

/** Draw all shadows first, then bodies, then overlays (as the game scene should). */
function drawVehicles(ctx: Ctx, list: Placed[], ppu: number, t: number): void {
  for (const v of list) {
    // Same convention as the game scene: offset down-right in screen space, then rotate.
    const off = shadowOffset(v.kind);
    ctx.save();
    ctx.translate(v.x + off.dx, v.y + off.dy);
    ctx.rotate(v.angle);
    drawVehicleShadow(ctx, v.kind);
    ctx.restore();
  }
  for (const v of list) {
    const spr = sprites.vehicle(v.kind, v.color, ppu * dpr);
    ctx.save();
    ctx.translate(v.x, v.y);
    ctx.rotate(v.angle);
    ctx.drawImage(spr.canvas, -spr.w / 2, -spr.h / 2, spr.w, spr.h);
    drawVehicleOverlay(ctx, v.kind, overlay(v, t));
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------------------
// Fleet panels
// ---------------------------------------------------------------------------------------

/** Every kind in the v2 fleet (the bendy bus is retired). */
const FLEET: readonly VehicleKind[] = [...VEHICLE_KINDS, 'fire', 'ambulance'];

/** The colour a vehicle is drawn with in single-colour panels. */
function fleetColor(k: VehicleKind, fallback: number): number {
  return k === 'fire' ? FIRE_COLOR : k === 'ambulance' ? MEDIC_COLOR : fallback;
}

function panelKindsByColour(): void {
  const ppu = 44;
  const colW = 1.22;
  const labelW = 1.9;
  const cols: ColorKey[] = [...Array.from({ length: NORMAL_COLORS }, (_, i) => i), 'mystery'];
  const rowH = VEHICLE_KINDS.map((k) => KIND_SPECS[k].length + 0.55);
  const W = labelW + cols.length * colW + 0.2;
  const H = rowH.reduce((a, b) => a + b, 0) + 0.5;
  addPanel('Bus types x colours (incl. mystery)', W, H, ppu, (ctx, t) => {
    bg(ctx, W, H);
    const list: Placed[] = [];
    let y = 0.45;
    cols.forEach((c, i) => label(ctx, c === 'mystery' ? '?' : PALETTE[c].name, labelW + colW * (i + 0.5), 0.22, 0.17));
    VEHICLE_KINDS.forEach((k, r) => {
      const len = KIND_SPECS[k].length;
      label(ctx, KIND_SPECS[k].name, 0.12, y + len / 2 - 0.12, 0.2, '#fff', 'left');
      label(ctx, `${KIND_SPECS[k].seats} seats \u00b7 ${len}`, 0.12, y + len / 2 + 0.16, 0.16, 'rgba(255,255,255,0.6)', 'left');
      cols.forEach((c, i) => list.push({ kind: k, color: c, x: labelW + colW * (i + 0.5), y: y + 0.15 + len / 2, angle: 0, ov: { showPips: true, filled: 0 } }));
      y += rowH[r];
    });
    drawVehicles(ctx, list, ppu, t);
  });
}

function panelCloseUp(ppu: number, title: string): void {
  const colW = 1.3;
  const W = colW * FLEET.length + 0.3;
  const H = 3.55;
  addPanel(title, W, H, ppu, (ctx, t) => {
    bg(ctx, W, H);
    const list: Placed[] = [];
    FLEET.forEach((k, i) => {
      const len = KIND_SPECS[k].length;
      label(ctx, KIND_SPECS[k].name, 0.15 + colW * (i + 0.5), 0.2, 0.13);
      label(ctx, `${KIND_SPECS[k].seats} seats`, 0.15 + colW * (i + 0.5), 3.4, 0.11, 'rgba(255,255,255,0.6)');
      list.push({ kind: k, color: fleetColor(k, [0, 1, 6, 4][i]), x: 0.15 + colW * (i + 0.5), y: 0.4 + len / 2, angle: 0, ov: { filled: Math.ceil(KIND_SPECS[k].seats / 2) } });
    });
    drawVehicles(ctx, list, ppu, t);
  });
}

function panelOverlays(): void {
  const ppu = 44;
  const colW = 1.3;
  const labelW = 1.9;
  const cols: { name: string; ov: (seats: number) => Partial<OverlayOptions> }[] = [
    { name: 'empty', ov: () => ({ filled: 0 }) },
    { name: '1 seat', ov: () => ({ filled: 1 }) },
    { name: 'half', ov: (s) => ({ filled: s / 2 }) },
    { name: 'full', ov: (s) => ({ filled: s }) },
    { name: 'no pips', ov: (s) => ({ filled: s, showPips: false }) },
    { name: 'clamp 2', ov: () => ({ clampLeft: 2 }) },
    { name: 'clamp 12', ov: () => ({ clampLeft: 12 }) },
  ];
  const rowH = FLEET.map((k) => KIND_SPECS[k].length + 0.5);
  const W = labelW + cols.length * colW + 0.2;
  const H = rowH.reduce((a, b) => a + b, 0) + 0.5;
  addPanel('Overlays: seat pips empty / 1 / half / full, clamp badge', W, H, ppu, (ctx, t) => {
    bg(ctx, W, H);
    const list: Placed[] = [];
    let y = 0.45;
    cols.forEach((c, i) => label(ctx, c.name, labelW + colW * (i + 0.5), 0.22, 0.17));
    FLEET.forEach((k, r) => {
      const len = KIND_SPECS[k].length;
      label(ctx, KIND_SPECS[k].name, 0.12, y + len / 2, 0.2, '#fff', 'left');
      cols.forEach((c, i) => {
        const color = fleetColor(k, (r * 2 + i) % NORMAL_COLORS);
        list.push({ kind: k, color, x: labelW + colW * (i + 0.5), y: y + 0.1 + len / 2, angle: 0, ov: c.ov(KIND_SPECS[k].seats) });
      });
      y += rowH[r];
    });
    drawVehicles(ctx, list, ppu, t);
  });
}

function panelRotations(): void {
  const ppu = 40;
  const cell = 3.0;
  const labelW = 1.9;
  const angles = [0, 45, 90, 135, 225];
  const W = labelW + angles.length * cell;
  const rowH = FLEET.map((k) => Math.max(2.0, KIND_SPECS[k].length + 0.4));
  const H = rowH.reduce((a, b) => a + b, 0) + 0.6;
  addPanel('Rotations 0 / 45 / 90 / 135 / 225 deg (shadow stays down-right)', W, H, ppu, (ctx, t) => {
    bg(ctx, W, H);
    const list: Placed[] = [];
    angles.forEach((a, i) => label(ctx, `${a}\u00b0`, labelW + cell * (i + 0.5), 0.25, 0.2));
    let yy = 0.55;
    FLEET.forEach((k, r) => {
      const cy = yy + rowH[r] / 2;
      yy += rowH[r];
      label(ctx, KIND_SPECS[k].name, 0.12, cy, 0.2, '#fff', 'left');
      angles.forEach((a, i) => {
        list.push({
          kind: k,
          color: fleetColor(k, (r + i * 2) % NORMAL_COLORS),
          x: labelW + cell * (i + 0.5),
          y: cy,
          angle: (a * Math.PI) / 180,
          ov: { filled: Math.ceil(KIND_SPECS[k].seats / 3), clampLeft: i === 3 ? 3 : 0 },
        });
      });
    });
    drawVehicles(ctx, list, ppu, t);
  });
}

function panelPassengers(ppu: number, title: string, colors: number[] = PALETTE.map((_, i) => i)): void {
  const sp = 0.46;
  const labelW = 1.5;
  const rows: { name: string; walk: (i: number) => number }[] = [
    { name: 'idle', walk: () => -1 },
    { name: 'walk 0', walk: () => 0 },
    { name: 'walk .25', walk: () => 0.25 },
    { name: 'walk .5', walk: () => 0.5 },
    { name: 'walk .75', walk: () => 0.75 },
    { name: 'walking', walk: (i) => (i * 0.13) % 1 },
  ];
  const W = labelW + colors.length * sp + 0.2;
  const H = rows.length * 0.5 + 0.55;
  addPanel(title, W, H, ppu, (ctx, t) => {
    bg(ctx, W, H, '#eee6d6', false);
    colors.forEach((c, i) => label(ctx, PALETTE[c].name.slice(0, 5), labelW + sp * (i + 0.5), 0.16, 0.1, '#5a5245'));
    rows.forEach((r, j) => {
      const y = 0.62 + j * 0.5;
      label(ctx, r.name, 0.1, y, 0.16, '#5a5245', 'left');
      colors.forEach((c, i) => {
        const walk = r.name === 'walking' ? (t * 1.6 + i * 0.13) % 1 : r.walk(i);
        drawPassenger(ctx, labelW + sp * (i + 0.5), y, c, { walk, t });
      });
    });
  });
}

/** Emergency crews next to the ordinary colours they could be confused with, at game scale. */
function panelCrews(ppu: number): void {
  const W = 8.4;
  const H = 2.3;
  addPanel(`Emergency crews at game scale (${ppu} px/unit): firefighters and paramedics in a line`, W, H, ppu, (ctx, t) => {
    bg(ctx, W, H, '#eee6d6', false);
    const line = [1, 4, FIRE_COLOR, FIRE_COLOR, FIRE_COLOR, 0, 2, 2, MEDIC_COLOR, MEDIC_COLOR, MEDIC_COLOR, 9, 6, 3, FIRE_COLOR, FIRE_COLOR, 2, MEDIC_COLOR, 7];
    line.forEach((c, i) => drawPassenger(ctx, 0.4 + i * 0.42, 0.55, c, { walk: -1, t }));
    const walkers = [FIRE_COLOR, MEDIC_COLOR, 2, 1, FIRE_COLOR, MEDIC_COLOR];
    walkers.forEach((c, i) => drawPassenger(ctx, 0.4 + i * 0.6, 1.25, c, { walk: (t * 1.6 + i * 0.21) % 1, t }));
    label(ctx, 'neighbours: blue, purple, red, green, lime, cyan, yellow, pink', 0.2, 1.95, 0.18, '#5a5245', 'left');
  });
}

// ---------------------------------------------------------------------------------------
// Depot scene
// ---------------------------------------------------------------------------------------

interface LotCar {
  kind: VehicleKind;
  color: number;
  x: number;
  y: number;
  dir: Dir;
  mystery?: boolean;
  clamp?: number;
}

interface Demo {
  lotW: number;
  lotH: number;
  bays: number;
  locked: number[];
  lot: LotCar[];
  obstacles: ObstacleDef[];
  parked: { bay: number; kind: VehicleKind; color: number; filled: number }[];
  queue: number[];
}

const F = FIRE_COLOR;
const M = MEDIC_COLOR;

const DEMO: Demo = {
  lotW: 9,
  lotH: 10,
  bays: 7,
  locked: [5, 6],
  obstacles: [
    { kind: 'planter', x: 8.0, y: 0.6, w: 1.5, h: 0.75 },
    { kind: 'bollard', x: 3.0, y: 9.6, w: 1.5, h: 0.25 },
    { kind: 'barrier', x: 7.55, y: 4.4, w: 0.3, h: 1.2 },
    { kind: 'planter', x: 4.0, y: 4.85, w: 0.75, h: 0.75 },
    { kind: 'bollard', x: 7.0, y: 3.2, w: 0.25, h: 0.25 },
  ],
  lot: [
    { kind: 'city', color: 0, x: 0.6, y: 1.5, dir: 0 },
    { kind: 'mini', color: 1, x: 2.2, y: 0.6, dir: 2 },
    { kind: 'midi', color: 2, x: 1.6, y: 3.7, dir: 4 },
    { kind: 'double', color: 3, x: 4.6, y: 0.6, dir: 6 },
    { kind: 'fire', color: F, x: 8.4, y: 5.6, dir: 0 },
    { kind: 'mini', color: 5, x: 3.3, y: 2.75, dir: 1 },
    { kind: 'city', color: 6, x: 6.2, y: 1.9, dir: 2 },
    { kind: 'midi', color: 7, x: 5.8, y: 4.15, dir: 3 },
    { kind: 'double', color: 8, x: 0.6, y: 6.2, dir: 4 },
    { kind: 'city', color: 0, x: 3.0, y: 6.1, dir: 6, mystery: true },
    { kind: 'mini', color: 2, x: 2.0, y: 8.55, dir: 0, clamp: 2 },
    { kind: 'ambulance', color: M, x: 5.3, y: 8.95, dir: 2 },
    { kind: 'city', color: 4, x: 6.6, y: 6.9, dir: 0 },
    { kind: 'mini', color: 9, x: 8.2, y: 9.0, dir: 5 },
    { kind: 'midi', color: 0, x: 4.85, y: 7.3, dir: 4 },
  ],
  parked: [
    { bay: 0, kind: 'city', color: 0, filled: 5 },
    { bay: 1, kind: 'double', color: 1, filled: 9 },
    { bay: 3, kind: 'fire', color: F, filled: 3 },
    { bay: 4, kind: 'ambulance', color: M, filled: 2 },
  ],
  queue: [0, 0, 0, F, F, F, 1, 2, 2, F, F, 1, 3, 3, M, M, M, M, 0, 4, 4, 1, 5, 6, 6, 2, 7, 8, 0, 1, 3, 4, 5, 2, 2, 6, 0, 7, 7, 1, 8, 8, 3, 0, 2, 4, 4, 5, 6, 1, 1, 0, 2, 3, 7, 8, 5, 5, 4, 0, 1, 2, 4, 5, 6, 0, 3, 2, 1, 8, 7, 6, 5, 4],
};

/**
 * Late-game density: a 13x13 lot packed with buses on the diagonal (the owner's "13 buses
 * at 45 degrees side by side"), so the art can be judged at the small scale it will get.
 */
function denseDemo(): Demo {
  const W = 13;
  const H = 13;
  const rng = new Rng(20261218);
  const colors = colorsForLevel(300);
  const lot: LotCar[] = [];
  const r2 = Math.SQRT1_2;
  // Lanes run NE-SW; buses in a lane point NE (dir 1) or SW (dir 5).
  const ax = { x: r2, y: -r2 };
  const px = { x: r2, y: r2 };
  const kinds: VehicleKind[] = ['mini', 'mini', 'midi', 'midi', 'city', 'double'];
  let specials = 0;
  for (let k = -9; k <= 9; k++) {
    const off = k * 0.92;
    let s = -10 + rng.range(0, 1);
    while (s < 10) {
      let kind = kinds[rng.int(0, kinds.length - 1)];
      if (specials < 4 && rng.chance(0.04)) kind = specials % 2 ? 'ambulance' : 'fire';
      const len = KIND_SPECS[kind].length;
      const cx = W / 2 + px.x * off + ax.x * (s + len / 2);
      const cy = H / 2 + px.y * off + ax.y * (s + len / 2);
      const dir: Dir = rng.chance(0.5) ? 1 : 5;
      const o = makeOBB(cx, cy, dir, len, KIND_SPECS[kind].width);
      if (obbInsideRect(o, 0.08, 0.08, W - 0.08, H - 0.08)) {
        if (kind === 'fire' || kind === 'ambulance') specials++;
        const color = kind === 'fire' ? F : kind === 'ambulance' ? M : colors[rng.int(0, colors.length - 1)];
        lot.push({ kind, color, x: cx, y: cy, dir, mystery: kind !== 'fire' && kind !== 'ambulance' && rng.chance(0.05) });
      }
      s += len + 0.14;
    }
  }
  const queue: number[] = [];
  for (let i = 0; i < 90; i++) queue.push(i > 6 && i < 12 ? F : i > 20 && i < 26 ? M : colors[rng.int(0, colors.length - 1)]);
  return {
    lotW: W,
    lotH: H,
    bays: 5,
    locked: [4],
    lot,
    obstacles: [],
    parked: [
      { bay: 0, kind: 'midi', color: queue[0], filled: 2 },
      { bay: 1, kind: 'fire', color: F, filled: 6 },
      { bay: 3, kind: 'double', color: 2, filled: 7 },
    ],
    queue,
  };
}

/** An empty lot of the given size (for checking the scenery around unusual layouts). */
function emptyDemo(): Demo | null {
  const m = /^(\d+)x(\d+)x(\d+)$/.exec(params.get('lot') ?? '');
  if (!m) return null;
  const bays = Number(m[3]);
  return { lotW: Number(m[1]), lotH: Number(m[2]), bays, locked: bays > 1 ? [bays - 1] : [], lot: [], obstacles: [], parked: [], queue: DEMO.queue };
}

const ACTIVE: Demo = emptyDemo() ?? (dense ? denseDemo() : DEMO);

function checkDemoLayout(d: Demo): void {
  const obbs = d.lot.map((v) => makeOBB(v.x, v.y, v.dir, KIND_SPECS[v.kind].length, KIND_SPECS[v.kind].width));
  const obs = d.obstacles.map((o) => aabbOBB(o.x, o.y, o.w, o.h));
  for (let i = 0; i < obbs.length; i++) {
    for (let j = i + 1; j < obbs.length; j++) if (obbOverlap(inflate(obbs[i], 0.04), inflate(obbs[j], 0.04))) console.warn('demo overlap', i, j);
    for (const o of obs) if (obbOverlap(obbs[i], o)) console.warn('demo obstacle overlap', i);
    if (!obbInsideRect(obbs[i], 0, 0, d.lotW, d.lotH)) console.warn('demo outside lot', i);
  }
}

const envCache = new Map<string, EnvironmentImage>();
/** Last renderEnvironment time per cache key (ms). */
const envTimes = new Map<string, number>();

function demoLayout(d: Demo): WorldLayout {
  const lens = [...d.lot.map((v) => KIND_SPECS[v.kind].length), ...d.parked.map((p) => KIND_SPECS[p.kind].length)];
  const maxLen = lens.length ? Math.max(...lens) : KIND_SPECS.city.length;
  return computeLayout(d.lotW, d.lotH, d.bays, maxLen);
}

function drawScene(ctx: Ctx, d: Demo, L: WorldLayout, ppu: number, margin: number, t: number, theme: ThemeId = themeParam): string {
  const key = `${ppu}|${margin}|${L.lotW}x${L.lotH}x${L.totalBays}|${theme}`;
  let env = envCache.get(key);
  if (!env) {
    const t0 = performance.now();
    env = renderEnvironment(L, ppu * dpr, d.obstacles, margin, theme);
    const ms = performance.now() - t0;
    console.log(`renderEnvironment[${theme}] ${env.canvas.width}x${env.canvas.height} in ${ms.toFixed(1)} ms`);
    envCache.set(key, env);
    envTimes.set(key, ms);
  }
  ctx.drawImage(env.canvas, env.x0, env.y0, env.w, env.h);
  for (let b = 0; b < L.totalBays; b++) {
    const locked = d.locked.includes(b);
    const hl = b === 2 ? 1 : 0;
    if (locked || hl) drawBayOverlay(ctx, L, b, locked ? 'locked' : 'open', hl, t, theme);
  }
  const list: Placed[] = [];
  for (const v of d.lot) {
    list.push({ kind: v.kind, color: v.mystery ? 'mystery' : v.color, x: v.x, y: v.y, angle: dirAngle(v.dir), ov: { filled: 0, clampLeft: v.clamp ?? 0 } });
  }
  for (const b of d.parked) {
    if (b.bay >= L.totalBays) continue;
    const len = KIND_SPECS[b.kind].length;
    list.push({ kind: b.kind, color: b.color, x: L.bayX[b.bay], y: parkY(L, len), angle: 0, ov: { filled: b.filled } });
  }
  // One bus on the ring road heading for bay 2, one on the top road, one full bus leaving.
  list.push({ kind: 'midi', color: 6, x: L.ring.x0, y: 4.2, angle: 0 });
  list.push({ kind: 'ambulance', color: M, x: L.bayX[2] - 1.6, y: L.ring.y0, angle: Math.PI / 2 });
  list.push({ kind: 'mini', color: 4, x: L.maxX - 0.4, y: L.laneY, angle: Math.PI / 2, ov: { filled: 4 } });
  drawVehicles(ctx, list, ppu, t);
  // Passenger line; the front passenger walks toward bay 0's door.
  const door = doorPoint(L, 0);
  const walkT = (t * 0.5) % 1;
  const p0 = slotPos(L, 0);
  drawPassenger(ctx, p0.x + (door.x - p0.x) * walkT, p0.y + (door.y - p0.y) * walkT, d.queue[0], { walk: (t * 2) % 1, t });
  for (let i = 1; i < Math.min(d.queue.length, L.slots.length); i++) {
    const p = L.slots[i];
    drawPassenger(ctx, p.x, p.y, d.queue[i], { walk: -1, t });
  }
  return key;
}

function panelScene(ppu: number, title: string, theme: ThemeId = themeParam, margin = 0.6, d: Demo = ACTIVE): Panel {
  const L = demoLayout(d);
  const W = L.maxX - L.minX + margin * 2;
  const H = L.maxY - L.minY + margin * 2;
  return addPanel(title, W, H, ppu, (ctx, t) => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = THEMES[theme].letterbox;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.restore();
    ctx.translate(-(L.minX - margin), -(L.minY - margin));
    drawScene(ctx, d, L, ppu, margin, t, theme);
  });
}

/** The same depot in every theme (wider margin so the scenery shows). */
function panelThemes(ppu: number, margin: number): void {
  for (const id of THEME_IDS) {
    const info = THEMES[id];
    const title = `${info.name} \u00b7 '${id}'`;
    const p = panelScene(ppu, title, id, margin);
    const h = p.heading!;
    h.style.color = info.accent;
    h.parentElement!.style.boxShadow = `0 4px 14px rgba(0,0,0,0.35), inset 0 3px 0 ${info.accent}`;
    const draw = p.draw;
    let shown = false;
    p.draw = (ctx, t) => {
      draw(ctx, t);
      if (shown) return;
      shown = true;
      const key = [...envTimes.keys()].find((k) => k.startsWith(`${ppu}|${margin}|`) && k.endsWith(`|${id}`));
      const ms = key ? envTimes.get(key) : undefined;
      const sw = `<span class="swatch" style="background:${info.letterbox}" title="letterbox ${info.letterbox}"></span><span class="swatch" style="background:${info.accent}" title="accent ${info.accent}"></span>`;
      h.innerHTML = `${title}${sw}<small>${ms !== undefined ? ` renderEnvironment ${ms.toFixed(1)} ms` : ''}</small>`;
    };
  }
}

/** Time renderEnvironment per theme for a phone and a desktop viewport at DPR 3. */
function bench(): void {
  const lines: string[] = [];
  for (const d of [DEMO, denseDemo()]) {
    const L = demoLayout(d);
    const ww = L.maxX - L.minX;
    const wh = L.maxY - L.minY;
    const cases = [
      { name: `phone 390x844 @3x ${d.lotW}x${d.lotH}`, vw: 390, vh: 844 },
      { name: `desktop 1440x900 @3x ${d.lotW}x${d.lotH}`, vw: 1440, vh: 900 },
    ];
    for (const c of cases) {
      const scale = Math.min((c.vw - 8) / ww, c.vh / wh);
      const margin = Math.max(0.5, (c.vw / scale - ww) / 2, (c.vh / scale - wh) / 2) + 0.5;
      for (const id of THEME_IDS) {
        const rec: number[] = [];
        const tot: number[] = [];
        let size = '';
        for (let i = 0; i < 5; i++) {
          const t0 = performance.now();
          const env = renderEnvironment(L, scale * 3, d.obstacles, margin, id);
          rec.push(performance.now() - t0);
          env.canvas.getContext('2d')!.getImageData(0, 0, 1, 1); // force the raster to finish
          tot.push(performance.now() - t0);
          size = `${env.canvas.width}x${env.canvas.height}`;
        }
        rec.sort((a, b) => a - b);
        tot.sort((a, b) => a - b);
        lines.push(`${c.name.padEnd(30)} ${id.padEnd(8)} ${size.padEnd(10)} call ${rec[2].toFixed(1).padStart(6)} ms   incl. raster ${tot[2].toFixed(1).padStart(6)} ms (median of 5)`);
      }
    }
  }
  console.log(lines.join('\n'));
  const pre = document.createElement('pre');
  pre.id = 'bench';
  pre.textContent = lines.join('\n');
  root.appendChild(pre);
}

function phoneView(): void {
  document.body.classList.add('phone');
  const L = demoLayout(ACTIVE);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const ppu = vw / (L.maxX - L.minX);
  const Wu = vw / ppu;
  const Hu = vh / ppu;
  const margin = Math.max(1, (Hu - (L.maxY - L.minY)) / 2 + 0.5);
  addPanel('', Wu, Hu, ppu, (ctx, t) => {
    ctx.fillStyle = THEMES[themeParam].letterbox;
    ctx.fillRect(0, 0, Wu, Hu);
    const oy = (Hu - (L.maxY - L.minY)) / 2;
    ctx.translate(-L.minX, -L.minY + oy);
    drawScene(ctx, ACTIVE, L, ppu, margin, t);
  }, true);
}

function fleetPanels(): void {
  panelCloseUp(120, 'Fleet close-up (120 px/unit), half full');
  panelCloseUp(30, 'Fleet at game scale (30 px/unit)');
  panelKindsByColour();
  panelOverlays();
  panelRotations();
  panelPassengers(44, 'Passengers at game scale (44 px/unit), incl. firefighters and paramedics');
  panelPassengers(130, 'Passengers enlarged', [0, 1, 2, 4, 9, FIRE_COLOR, MEDIC_COLOR]);
  panelCrews(30);
}

// ---------------------------------------------------------------------------------------

checkDemoLayout(DEMO);
checkDemoLayout(denseDemo());
if (params.has('bench')) {
  bench();
} else if (view === 'phone') {
  phoneView();
} else if (view === 'scene') {
  panelScene(Number(params.get('ppu') ?? 56), `Depot scene \u2013 ${THEMES[themeParam].name}`);
} else if (view === 'themes') {
  panelThemes(Number(params.get('ppu') ?? 30), Number(params.get('margin') ?? 1.4));
} else if (view === 'fleet') {
  fleetPanels();
} else {
  const header = document.createElement('header');
  const themeLinks = THEME_IDS.map((id) => `<a href="?view=phone&theme=${id}">${id}</a>`).join(' \u00b7 ');
  header.innerHTML =
    '<h1>Gridlock Depot \u2013 art showcase</h1><p>Original artwork, Canvas 2D only. Views: <a href="?view=phone">phone</a> \u00b7 <a href="?view=phone&demo=dense">phone (late-game density)</a> \u00b7 <a href="?view=scene">scene</a> \u00b7 <a href="?view=fleet">fleet</a> \u00b7 <a href="?view=themes">themes</a> \u00b7 <a href="?bench">bench</a> \u00b7 phone per theme: ' +
    themeLinks +
    '</p>';
  document.body.insertBefore(header, root);
  fleetPanels();
  panelScene(34, 'Depot scene at phone scale (computeLayout(9, 10, 7), 2 locked bays, bay 3 highlighted)');
  panelScene(22, 'Late-game density: 13x13 lot at 22 px/unit', themeParam, 0.6, denseDemo());
  panelThemes(30, 1.4);
}

function frame(now: number): void {
  const t = frozen ?? now / 1000;
  for (const p of panels) {
    beginUnits(p);
    p.ctx.clearRect(0, 0, p.canvas.width, p.canvas.height);
    p.ctx.save();
    p.draw(p.ctx, t);
    p.ctx.restore();
  }
  if (frozen === null) requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

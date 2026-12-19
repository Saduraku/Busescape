/**
 * Visual test page for the artwork (web/showcase.html). Not part of the game bundle.
 *
 * Everything vehicle-related is drawn in 2.5D: panels use the scene's GROUND transform
 * (horizontal scale k, vertical k * PY, see render/projection.ts).
 *
 * Query parameters:
 *   ?view=all     (default) every panel
 *   ?view=fleet25 the 2.5D fleet: headings, colours, badges, car parks, legacy sprites
 *   ?view=depot   only the dense 15x15 depot at phone scale (?ppu=22 CSS px per unit)
 *   ?view=themes  the dense depot in every environment theme
 *   ?view=perf    time drawing the dense depot's vehicles (median of many frames)
 *   ?theme=night  environment theme for the depot views (any ThemeId)
 *   ?bench        time renderEnvironment per theme at phone and desktop sizes (DPR 3)
 *   ?t=1.5        freeze animation time (for deterministic screenshots)
 */
import { KIND_SPECS } from './core/vehicles';
import { PALETTE, NORMAL_COLORS, FIRE_COLOR, MEDIC_COLOR, colorsForLevel } from './core/palette';
import { VEHICLE_KINDS, type CarParkDef, type Dir, type VehicleKind } from './core/types';
import { Rng } from './core/rng';
import { dirAngle, makeOBB, aabbOBB, inflate, obbOverlap, obbInsideRect, type OBB } from './core/geometry';
import { computeLayout, parkY, slotPos, type WorldLayout } from './render/layout';
import { PY, Z_TO_GROUND_Y } from './render/projection';
import {
  SpriteCache,
  drawVehicleShadow,
  drawVehicleOverlay,
  drawPassenger,
  unitText,
  shadowOffset,
  drawVehicle25D,
  drawVehicleShadow25D,
  vehicleHull25D,
  type ColorKey,
  type Vehicle25DOptions,
} from './render/sprites';
import { drawCarPark } from './render/carpark';
import { renderEnvironment, drawBayOverlay, THEMES, THEME_IDS, type EnvironmentImage, type ThemeId } from './render/environment';

const params = new URLSearchParams(location.search);
const frozen = params.has('t') ? Number(params.get('t')) : null;
const view = params.get('view') ?? 'all';
const themeParam: ThemeId = (THEME_IDS as readonly string[]).includes(params.get('theme') ?? '') ? (params.get('theme') as ThemeId) : 'park';
const dpr = window.devicePixelRatio || 1;
const sprites = new SpriteCache();
const root = document.getElementById('root')!;

type Ctx = CanvasRenderingContext2D;
interface Panel {
  canvas: HTMLCanvasElement;
  ctx: Ctx;
  ppu: number;
  /** Ground-space height of the panel (lot units before the PY squash). */
  hg: number;
  draw: (ctx: Ctx, t: number) => void;
  heading: HTMLElement | null;
}
const panels: Panel[] = [];

/** A panel `w` x `hg` ground units (displayed hg * PY tall). */
function addPanel(title: string, w: number, hg: number, ppu: number, draw: (ctx: Ctx, t: number) => void, bare = false): Panel {
  const canvas = document.createElement('canvas');
  const cssW = Math.round(w * ppu);
  const cssH = Math.round(hg * PY * ppu);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  let heading: HTMLElement | null = null;
  if (bare) root.appendChild(canvas);
  else {
    const sec = document.createElement('section');
    heading = document.createElement('h2');
    heading.textContent = title;
    sec.appendChild(heading);
    sec.appendChild(canvas);
    root.appendChild(sec);
  }
  const p: Panel = { canvas, ctx: canvas.getContext('2d')!, ppu, hg, draw, heading };
  panels.push(p);
  return p;
}

/** Ground transform for a panel: 1 unit = ppu CSS px across, ppu * PY down. */
function groundTransform(p: Panel): void {
  const k = p.ppu * dpr;
  p.ctx.setTransform(k, 0, 0, k * PY, 0, 0);
}

/** Upright (unsquashed) text at a ground point. */
function label(ctx: Ctx, text: string, gx: number, gy: number, size = 0.2, color = 'rgba(255,255,255,0.9)', align: CanvasTextAlign = 'center'): void {
  const m = ctx.getTransform();
  ctx.save();
  ctx.setTransform(m.a, 0, 0, m.a, m.e + gx * m.a, m.f + gy * m.d);
  unitText(ctx, text, 0, 0, size, color, { weight: 700, align });
  ctx.restore();
}

const LOT_BG = '#6b7482';

function lotBg(ctx: Ctx, w: number, h: number, color = LOT_BG): void {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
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

interface Placed {
  kind: VehicleKind;
  color: ColorKey;
  x: number;
  y: number;
  angle: number;
  o?: Partial<Vehicle25DOptions>;
}

/** Shadows first, then vehicles back to front (as the game scene does). */
function drawVehicles(ctx: Ctx, list: readonly Placed[], t: number, hulls = false): void {
  const sorted = [...list].sort((a, b) => a.y - b.y);
  for (const v of sorted) drawVehicleShadow25D(ctx, v.kind, v.x, v.y, v.angle, v.o?.alt ?? 0);
  for (const v of sorted) drawVehicle25D(ctx, v.kind, v.x, v.y, v.angle, { color: v.color, filled: 0, showPips: true, time: t, ...v.o });
  if (hulls) {
    ctx.strokeStyle = 'rgba(255,255,0,0.8)';
    ctx.lineWidth = 0.015;
    for (const v of sorted) {
      const h = vehicleHull25D(v.kind, v.x, v.y, v.angle, v.o?.alt ?? 0);
      ctx.beginPath();
      h.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
    }
  }
}

const FLEET: readonly VehicleKind[] = [...VEHICLE_KINDS, 'fire', 'ambulance'];

function fleetColor(k: VehicleKind, fallback: number): number {
  return k === 'fire' ? FIRE_COLOR : k === 'ambulance' ? MEDIC_COLOR : fallback;
}

// ---------------------------------------------------------------------------------------
// Fleet panels
// ---------------------------------------------------------------------------------------

function panelHeadings(ppu: number): void {
  const cell = 3.05;
  const labelW = 1.7;
  const W = labelW + cell * 8 + 0.2;
  const rowH = FLEET.map((k) => (k === 'mini' ? 2.0 : 3.25));
  const top = 0.75;
  const H = top + rowH.reduce((a, b) => a + b, 0) + 0.2;
  addPanel('2.5D fleet: every kind at headings 0..315 (step 45), shadows, roof seat pips (half full)', W, H, ppu, (ctx, t) => {
    lotBg(ctx, W, H);
    const list: Placed[] = [];
    for (let i = 0; i < 8; i++) label(ctx, `${i * 45}\u00b0`, labelW + cell * (i + 0.5), 0.3, 0.2);
    let y = top;
    FLEET.forEach((k, r) => {
      const cy = y + rowH[r] / 2 + 0.15;
      label(ctx, KIND_SPECS[k].name, 0.12, cy - 0.12, 0.2, '#fff', 'left');
      label(ctx, `${KIND_SPECS[k].seats} seats`, 0.12, cy + 0.2, 0.15, 'rgba(255,255,255,0.6)', 'left');
      for (let i = 0; i < 8; i++) {
        list.push({ kind: k, color: fleetColor(k, (r * 3 + i) % NORMAL_COLORS), x: labelW + cell * (i + 0.5), y: cy, angle: dirAngle(i as Dir), o: { filled: Math.floor(KIND_SPECS[k].seats / 2) } });
      }
      y += rowH[r];
    });
    drawVehicles(ctx, list, t);
  });
}

function panelColours(ppu: number): void {
  const colW = 1.25;
  const labelW = 1.9;
  const cols: ColorKey[] = [...Array.from({ length: NORMAL_COLORS }, (_, i) => i), 'mystery'];
  const rows: { kind: VehicleKind; dir: Dir; h: number }[] = [
    { kind: 'mini', dir: 4, h: 1.85 },
    { kind: 'mini', dir: 1, h: 1.85 },
    { kind: 'midi', dir: 4, h: 2.65 },
    { kind: 'city', dir: 4, h: 3.35 },
    { kind: 'double', dir: 4, h: 3.6 },
    { kind: 'double', dir: 0, h: 3.6 },
  ];
  const top = 0.55;
  const W = labelW + cols.length * colW + 0.2;
  const H = top + rows.reduce((a, r) => a + r.h, 0) + 0.1;
  addPanel('All 12 palette colours + mystery, front view (heading 180) and rear/diagonal', W, H, ppu, (ctx, t) => {
    lotBg(ctx, W, H);
    cols.forEach((c, i) => label(ctx, c === 'mystery' ? '?' : PALETTE[c].name, labelW + colW * (i + 0.5), 0.25, 0.16));
    const list: Placed[] = [];
    let y = top;
    for (const r of rows) {
      const cy = y + r.h / 2 + (KIND_SPECS[r.kind].height * Z_TO_GROUND_Y) / 2;
      label(ctx, `${KIND_SPECS[r.kind].name} ${r.dir * 45}\u00b0`, 0.12, cy, 0.17, '#fff', 'left');
      cols.forEach((c, i) => list.push({ kind: r.kind, color: c, x: labelW + colW * (i + 0.5), y: cy, angle: dirAngle(r.dir) }));
      y += r.h;
    }
    drawVehicles(ctx, list, t);
  });
}

function panelBadges(ppu: number): void {
  const W = 21.6;
  const H = 12.6;
  addPanel('Badges and overlays: mystery "?", key / padlock pairs, seat pips, crane lift, beacons, alpha / scale, tap hulls', W, H, ppu, (ctx, t) => {
    lotBg(ctx, W, H);
    const list: Placed[] = [];
    const y1 = 2.35;
    label(ctx, 'mystery', 2.1, 0.3, 0.18);
    list.push({ kind: 'mini', color: 'mystery', x: 0.8, y: y1, angle: dirAngle(4) });
    list.push({ kind: 'midi', color: 'mystery', x: 2.25, y: y1, angle: dirAngle(1) });
    list.push({ kind: 'city', color: 'mystery', x: 3.75, y: y1, angle: dirAngle(0) });
    label(ctx, 'key pairs 1-4', 7.5, 0.3, 0.18);
    [0, 1, 2, 3].forEach((p, i) => list.push({ kind: (['mini', 'midi', 'city', 'mini'] as VehicleKind[])[i], color: [1, 4, 2, 9][i], x: 5.4 + i * 1.4, y: y1, angle: dirAngle(i === 3 ? 2 : 4), o: { keyPair: p } }));
    label(ctx, 'locked: padlock pairs 1-4', 13.6, 0.3, 0.18);
    [0, 1, 2, 3].forEach((p, i) => list.push({ kind: (['city', 'mini', 'midi', 'double'] as VehicleKind[])[i], color: 'mystery', x: 11.5 + i * 1.45, y: y1, angle: dirAngle(([0, 4, 7, 0] as Dir[])[i]), o: { lockPair: p } }));
    label(ctx, 'mystery + key, pair 5', 19.1, 0.3, 0.18);
    list.push({ kind: 'city', color: 'mystery', x: 17.6, y: y1, angle: dirAngle(4), o: { keyPair: 1 } });
    list.push({ kind: 'mini', color: 5, x: 19.6, y: 1.5, angle: dirAngle(6), o: { keyPair: 4 } });
    list.push({ kind: 'mini', color: 'mystery', x: 19.6, y: 3.0, angle: dirAngle(2), o: { lockPair: 4 } });
    label(ctx, 'seat pips: empty / 1 / half / full (parked nose up)', 0.2, 4.35, 0.18, '#fff', 'left');
    FLEET.forEach((k, i) => {
      const seats = KIND_SPECS[k].seats;
      [0, 1, seats / 2, seats].forEach((f, j) => list.push({ kind: k, color: fleetColor(k, (i * 2 + j) % NORMAL_COLORS), x: 0.6 + (i * 4 + j) * 0.88, y: 6.5, angle: 0, o: { filled: f } }));
    });
    label(ctx, 'crane lift alt 0 / 0.4 / 0.8 / 1.2', 0.2, 8.3, 0.18, '#fff', 'left');
    [0, 0.4, 0.8, 1.2].forEach((alt, i) => list.push({ kind: 'city', color: 3, x: 0.8 + i * 1.3, y: 10.9, angle: 0, o: { alt, filled: 3 } }));
    label(ctx, 'beacons (animated)', 7.9, 8.3, 0.18);
    list.push({ kind: 'fire', color: FIRE_COLOR, x: 7.0, y: 10.8, angle: dirAngle(4), o: { filled: 3 } });
    list.push({ kind: 'ambulance', color: MEDIC_COLOR, x: 8.6, y: 10.8, angle: dirAngle(4), o: { filled: 2 } });
    label(ctx, 'alpha 0.5 / scale 1.1 / scale 0.92', 13.0, 8.3, 0.18);
    list.push({ kind: 'double', color: 0, x: 11.4, y: 10.8, angle: dirAngle(1), o: { alpha: 0.5 } });
    list.push({ kind: 'midi', color: 6, x: 13.2, y: 10.8, angle: dirAngle(4), o: { scale: 1.1 } });
    list.push({ kind: 'midi', color: 6, x: 14.6, y: 10.8, angle: dirAngle(4), o: { scale: 0.92 } });
    label(ctx, 'tap hulls', 18.4, 8.3, 0.18);
    drawVehicles(ctx, list, t);
    drawVehicles(ctx, [
      { kind: 'double', color: 7, x: 17.6, y: 10.9, angle: dirAngle(3) },
      { kind: 'mini', color: 10, x: 19.9, y: 10.8, angle: dirAngle(6), o: { alt: 0.3 } },
    ], t, true);
  });
}

/** Close-ups: heading 135 shows the front and the door side, 315 the rear and the other side. */
function panelCloseUp(ppu: number): void {
  const cell = 2.75;
  const W = cell * FLEET.length + 0.3;
  const H = 6.6;
  addPanel(`Close-up (${ppu} px per unit): heading 135 (front + door side) and 315 (rear + left side)`, W, H, ppu, (ctx, t) => {
    lotBg(ctx, W, H);
    const list: Placed[] = [];
    FLEET.forEach((k, i) => {
      const x = 0.15 + cell * (i + 0.5);
      label(ctx, KIND_SPECS[k].name, x, 0.3, 0.16);
      list.push({ kind: k, color: fleetColor(k, [0, 1, 6, 4][i % 4]), x, y: 1.95, angle: dirAngle(3), o: { filled: Math.ceil(KIND_SPECS[k].seats / 2) } });
      list.push({ kind: k, color: fleetColor(k, [10, 11, 3, 7][i % 4]), x, y: 5.0, angle: dirAngle(7) });
    });
    drawVehicles(ctx, list, t);
  });
}

/** A car park with the first vehicle that emerged waiting just outside its exit. */
function carParkDemo(cx: number, cy: number, dir: Dir, kind: VehicleKind, color: number, remaining: number): { cp: CarParkDef; v: Placed; remaining: number } {
  const vertical = dir === 0 || dir === 4;
  const w = vertical ? 2.2 : 2.6;
  const h = vertical ? 2.6 : 2.1;
  const cp: CarParkDef = { x: cx, y: cy, w, h, dir, slots: [] };
  const len = KIND_SPECS[kind].length;
  const gap = 0.06;
  const vx = dir === 2 ? cx + w / 2 + len / 2 + gap : dir === 6 ? cx - w / 2 - len / 2 - gap : cx;
  const vy = dir === 4 ? cy + h / 2 + len / 2 + gap : dir === 0 ? cy - h / 2 - len / 2 - gap : cy;
  return { cp, v: { kind, color, x: vx, y: vy, angle: dirAngle(dir) }, remaining };
}

function panelCarParks(ppu: number): void {
  const W = 20.5;
  const H = 8.6;
  addPanel('Car parks: exit up / right / down / left with the first vehicle out, vehicles still inside on the badge', W, H, ppu, (ctx, t) => {
    lotBg(ctx, W, H);
    const demos = [carParkDemo(2.2, 4.9, 0, 'mini', 1, 3), carParkDemo(6.0, 4.4, 2, 'midi', 2, 1), carParkDemo(12.3, 2.9, 4, 'city', 0, 7), carParkDemo(17.6, 4.4, 6, 'mini', 3, 0)];
    ['exit up', 'exit right', 'exit down', 'exit left (empty)'].forEach((s, i) => label(ctx, s, [2.2, 6.6, 12.3, 18.0][i], 0.35, 0.18));
    // Depth order: car parks by their front edge, vehicles by centre.
    const items: { key: number; draw: () => void }[] = [];
    for (const d of demos) {
      items.push({ key: d.cp.y + d.cp.h / 2, draw: () => drawCarPark(ctx, d.cp, d.remaining, t) });
      items.push({ key: d.v.y, draw: () => drawVehicle25D(ctx, d.v.kind, d.v.x, d.v.y, d.v.angle, { color: d.v.color, filled: 0, showPips: true, time: t }) });
    }
    for (const d of demos) drawVehicleShadow25D(ctx, d.v.kind, d.v.x, d.v.y, d.v.angle);
    items.sort((a, b) => a.key - b.key);
    for (const it of items) it.draw();
  });
}

function panelLegacy(ppu: number): void {
  const W = FLEET.length * 1.3 + 0.4 + FLEET.length * 2.9;
  const H = 3.6 / PY;
  addPanel('Legacy top-down API (SpriteCache + drawVehicleShadow + drawVehicleOverlay), still used by menus', W, H, ppu, (ctx, t) => {
    // Plain (unsquashed) transform, like the menus.
    const k = ppu * dpr;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    lotBg(ctx, W, 3.6);
    FLEET.forEach((kind, i) => {
      for (const [x, y, a] of [
        [0.75 + i * 1.3, 1.8, 0],
        [FLEET.length * 1.3 + 1.7 + i * 2.9, 1.8, Math.PI / 2],
      ] as const) {
        const off = shadowOffset(kind);
        ctx.save();
        ctx.translate(x + off.dx, y + off.dy);
        ctx.rotate(a);
        drawVehicleShadow(ctx, kind);
        ctx.restore();
        const color = fleetColor(kind, [0, 1, 6, 4][i % 4]);
        const spr = sprites.vehicle(kind, color, k);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a);
        ctx.drawImage(spr.canvas, -spr.w / 2, -spr.h / 2, spr.w, spr.h);
        drawVehicleOverlay(ctx, kind, { color, filled: Math.floor(KIND_SPECS[kind].seats / 2), showPips: true, clampLeft: 0, time: t });
        ctx.restore();
      }
    });
  });
}

// ---------------------------------------------------------------------------------------
// Dense depot
// ---------------------------------------------------------------------------------------

interface LotCar {
  kind: VehicleKind;
  color: number;
  x: number;
  y: number;
  dir: Dir;
  mystery?: boolean;
  keyPair?: number;
  lockPair?: number;
}

interface Depot {
  lotW: number;
  lotH: number;
  bays: number;
  locked: number[];
  lot: LotCar[];
  carParks: { cp: CarParkDef; remaining: number; out: LotCar }[];
  parked: { bay: number; kind: VehicleKind; color: number; filled: number }[];
  queue: number[];
}

const F = FIRE_COLOR;
const M = MEDIC_COLOR;

function denseDepot(): Depot {
  const W = 15;
  const H = 15;
  const rng = new Rng(20261219);
  const colors = colorsForLevel(400);
  const lot: LotCar[] = [];
  const obbs: OBB[] = [];
  const blocked: OBB[] = [];
  const carParks: Depot['carParks'] = [];
  // Two car parks with their first vehicle out.
  const cpA: CarParkDef = { x: 11.6, y: 10.4, w: 2.2, h: 2.5, dir: 6, slots: [] };
  const cpB: CarParkDef = { x: 3.4, y: 7.4, w: 2.0, h: 2.4, dir: 4, slots: [] };
  for (const [cp, kind, col, rem] of [
    [cpA, 'mini', colors[3], 4],
    [cpB, 'midi', colors[5], 2],
  ] as const) {
    const len = KIND_SPECS[kind].length;
    const out: LotCar = cp.dir === 6 ? { kind, color: col, x: cp.x - cp.w / 2 - len / 2 - 0.05, y: cp.y, dir: 6 } : { kind, color: col, x: cp.x, y: cp.y + cp.h / 2 + len / 2 + 0.05, dir: 4 };
    carParks.push({ cp, remaining: rem, out });
    blocked.push(inflate(aabbOBB(cp.x, cp.y, cp.w, cp.h), 0.08));
    blocked.push(inflate(makeOBB(out.x, out.y, out.dir, len, KIND_SPECS[kind].width), 0.06));
  }
  const pickKind = (): VehicleKind => {
    const r = rng.next();
    return r < 0.46 ? 'mini' : r < 0.74 ? 'midi' : r < 0.9 ? 'city' : r < 0.97 ? 'double' : r < 0.985 ? 'fire' : 'ambulance';
  };
  let pairs = 0;
  const tryPlace = (kind: VehicleKind, x: number, y: number, dir: Dir): boolean => {
    const spec = KIND_SPECS[kind];
    const o = makeOBB(x, y, dir, spec.length, spec.width);
    if (!obbInsideRect(o, 0.06, 0.06, W - 0.06, H - 0.06)) return false;
    const big = inflate(o, 0.05);
    if (obbs.some((b) => obbOverlap(big, b)) || blocked.some((b) => obbOverlap(o, b))) return false;
    obbs.push(o);
    const special = kind === 'fire' || kind === 'ambulance';
    const car: LotCar = { kind, color: kind === 'fire' ? F : kind === 'ambulance' ? M : colors[rng.int(0, colors.length - 1)], x, y, dir };
    if (!special) {
      const r = rng.next();
      if (r < 0.07) car.mystery = true;
      else if (r < 0.1 && pairs < 3) car.keyPair = pairs++;
    }
    lot.push(car);
    return true;
  };
  // Lane families per region: vertical (top-left), horizontal (top-right), diagonals below.
  const regions: { x0: number; y0: number; x1: number; y1: number; dirs: [Dir, Dir] }[] = [
    { x0: 0, y0: 0, x1: 7.4, y1: 6.0, dirs: [0, 4] },
    { x0: 7.4, y0: 0, x1: 15, y1: 7.6, dirs: [2, 6] },
    { x0: 0, y0: 6.0, x1: 8.6, y1: 15, dirs: [1, 5] },
    { x0: 8.6, y0: 7.6, x1: 15, y1: 15, dirs: [3, 7] },
  ];
  for (const reg of regions) {
    const [da, db] = reg.dirs;
    const fwd = { x: Math.sin(dirAngle(da)), y: -Math.cos(dirAngle(da)) };
    const perp = { x: -fwd.y, y: fwd.x };
    const cx = (reg.x0 + reg.x1) / 2;
    const cy = (reg.y0 + reg.y1) / 2;
    const span = Math.hypot(reg.x1 - reg.x0, reg.y1 - reg.y0) / 2 + 1;
    for (let off = -span; off <= span; off += 0.92) {
      let s = -span + rng.range(0, 0.8);
      while (s < span) {
        const kind = pickKind();
        const len = KIND_SPECS[kind].length;
        const x = cx + perp.x * off + fwd.x * (s + len / 2);
        const y = cy + perp.y * off + fwd.y * (s + len / 2);
        const inReg = x > reg.x0 && x < reg.x1 && y > reg.y0 && y < reg.y1;
        if (inReg && tryPlace(kind, x, y, rng.chance(0.5) ? da : db)) s += len + 0.1;
        else s += 0.35;
      }
    }
  }
  // Locks: the hidden partner of each key, somewhere in the lot.
  let lockN = 0;
  for (const c of lot) {
    if (lockN >= pairs) break;
    if (!c.keyPair && c.keyPair !== 0 && !c.mystery && c.kind !== 'fire' && c.kind !== 'ambulance' && rng.chance(0.08)) c.lockPair = lockN++;
  }
  const queue: number[] = [];
  for (let i = 0; i < 120; i++) queue.push(i > 6 && i < 12 ? F : i > 40 && i < 47 ? M : colors[rng.int(0, colors.length - 1)]);
  return {
    lotW: W,
    lotH: H,
    bays: 5,
    locked: [4],
    lot,
    carParks,
    parked: [
      { bay: 0, kind: 'midi', color: queue[0], filled: 2 },
      { bay: 1, kind: 'fire', color: F, filled: 6 },
      { bay: 2, kind: 'mini', color: colors[2], filled: 3 },
      { bay: 3, kind: 'double', color: colors[1], filled: 7 },
    ],
    queue,
  };
}

const DEPOT = denseDepot();
const envCache = new Map<string, EnvironmentImage>();

function depotLayout(d: Depot): WorldLayout {
  return computeLayout(d.lotW, d.lotH, d.bays, KIND_SPECS.double.length);
}

interface DepotTiming {
  vehiclesMs: number;
  count: number;
}

/** Draws the depot in the ground transform already set on ctx (origin = world origin). */
function drawDepot(ctx: Ctx, d: Depot, L: WorldLayout, ppu: number, margin: number, t: number, theme: ThemeId): DepotTiming {
  const key = `${ppu}|${margin}|${theme}`;
  let env = envCache.get(key);
  if (!env) {
    env = renderEnvironment(L, ppu * dpr, [], margin, theme);
    envCache.set(key, env);
  }
  ctx.drawImage(env.canvas, env.x0, env.y0, env.w, env.h);
  for (let b = 0; b < L.totalBays; b++) {
    const locked = d.locked.includes(b);
    if (locked) drawBayOverlay(ctx, L, b, 'locked', 0, t, theme);
  }
  const t0 = performance.now();
  const items: { key: number; draw: () => void }[] = [];
  const shadows: (() => void)[] = [];
  let count = 0;
  const addCar = (c: LotCar) => {
    const angle = dirAngle(c.dir);
    count++;
    shadows.push(() => drawVehicleShadow25D(ctx, c.kind, c.x, c.y, angle));
    items.push({
      key: c.y,
      draw: () =>
        drawVehicle25D(ctx, c.kind, c.x, c.y, angle, {
          color: c.mystery || c.lockPair !== undefined ? 'mystery' : c.color,
          filled: 0,
          showPips: true,
          time: t,
          keyPair: c.keyPair,
          lockPair: c.lockPair,
        }),
    });
  };
  for (const c of d.lot) addCar(c);
  for (const cp of d.carParks) {
    addCar(cp.out);
    items.push({ key: cp.cp.y + cp.cp.h / 2, draw: () => drawCarPark(ctx, cp.cp, cp.remaining, t) });
  }
  for (const b of d.parked) {
    const len = KIND_SPECS[b.kind].length;
    const x = L.bayX[b.bay];
    const y = parkY(L, len);
    count++;
    shadows.push(() => drawVehicleShadow25D(ctx, b.kind, x, y, 0));
    items.push({ key: y, draw: () => drawVehicle25D(ctx, b.kind, x, y, 0, { color: b.color, filled: b.filled, showPips: true, time: t }) });
  }
  for (const s of shadows) s();
  items.sort((a, b) => a.key - b.key);
  for (const it of items) it.draw();
  const vehiclesMs = performance.now() - t0;
  for (let i = 0; i < Math.min(d.queue.length, L.slots.length); i++) {
    const p = slotPos(L, i);
    drawPassenger(ctx, p.x, p.y, d.queue[i], { walk: -1, t });
  }
  return { vehiclesMs, count };
}

function panelDepot(ppu: number, title: string, theme: ThemeId = themeParam, margin = 0.5, bare = false): Panel {
  const L = depotLayout(DEPOT);
  const W = L.maxX - L.minX + margin * 2;
  const top = 0.4;
  const Hg = L.maxY - L.minY + margin * 2 + top;
  const p = addPanel(title, W, Hg, ppu, (ctx, t) => {
    ctx.fillStyle = THEMES[theme].letterbox;
    ctx.fillRect(0, 0, W, Hg);
    ctx.translate(-(L.minX - margin), -(L.minY - margin - top));
    const r = drawDepot(ctx, DEPOT, L, ppu, margin + 0.6, t, theme);
    if (p.heading && !p.heading.dataset.done) {
      p.heading.dataset.done = '1';
      p.heading.innerHTML = `${title} <small>${r.count} vehicles, first frame ${r.vehiclesMs.toFixed(1)} ms (incl. baking)</small>`;
    }
  }, bare);
  return p;
}

function perfView(): void {
  const p = panelDepot(22, 'Perf: dense depot');
  const L = depotLayout(DEPOT);
  const out = document.createElement('pre');
  out.id = 'bench';
  root.appendChild(out);
  const empty: Depot = { ...DEPOT, lot: [], carParks: [], parked: [] };
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
  const measure = (d: Depot, n: number) => {
    const calls: number[] = [];
    const frames: number[] = [];
    let count = 0;
    for (let i = 0; i < n; i++) {
      groundTransform(p);
      p.ctx.save();
      p.ctx.translate(-(L.minX - 0.5), -(L.minY - 0.5 - 0.4));
      const t0 = performance.now();
      const r = drawDepot(p.ctx, d, L, 22, 1.1, i * 0.016, themeParam);
      p.ctx.getImageData(0, 0, 1, 1);
      frames.push(performance.now() - t0);
      p.ctx.restore();
      calls.push(r.vehiclesMs);
      count = r.count;
    }
    return { calls: med(calls), frame: med(frames), count };
  };
  const run = () => {
    measure(DEPOT, 5);
    const full = measure(DEPOT, 100);
    const bare = measure(empty, 100);
    const msg =
      `${full.count} vehicles (+2 car parks) at 22 CSS px/unit, DPR ${dpr}: vehicle draw calls median ${full.calls.toFixed(2)} ms ` +
      `(${((full.calls / full.count) * 60).toFixed(2)} ms per 60 vehicles); ` +
      `frame incl. raster flush ${full.frame.toFixed(2)} ms vs ${bare.frame.toFixed(2)} ms without vehicles ` +
      `(vehicle raster+calls ~${(full.frame - bare.frame).toFixed(2)} ms)`;
    out.textContent = msg;
    console.log(msg);
  };
  setTimeout(run, 300);
}

function bench(): void {
  const lines: string[] = [];
  const L = depotLayout(DEPOT);
  const ww = L.maxX - L.minX;
  const wh = (L.maxY - L.minY) * PY;
  for (const c of [
    { name: 'phone 390x844 @3x', vw: 390, vh: 844 },
    { name: 'desktop 1440x900 @3x', vw: 1440, vh: 900 },
  ]) {
    const scale = Math.min((c.vw - 8) / ww, c.vh / wh);
    const margin = Math.max(0.5, (c.vw / scale - ww) / 2, (c.vh / scale - wh) / 2) + 0.5;
    for (const id of THEME_IDS) {
      const rec: number[] = [];
      let size = '';
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        const env = renderEnvironment(L, scale * 3, [], margin, id);
        env.canvas.getContext('2d')!.getImageData(0, 0, 1, 1);
        rec.push(performance.now() - t0);
        size = `${env.canvas.width}x${env.canvas.height}`;
      }
      rec.sort((a, b) => a - b);
      lines.push(`${c.name.padEnd(22)} ${id.padEnd(8)} ${size.padEnd(10)} ${rec[1].toFixed(1).padStart(6)} ms (median of 3)`);
    }
  }
  const pre = document.createElement('pre');
  pre.id = 'bench';
  pre.textContent = lines.join('\n');
  root.appendChild(pre);
}

function fleetPanels(): void {
  panelCloseUp(84);
  panelHeadings(40);
  panelColours(44);
  panelBadges(44);
  panelCarParks(44);
  panelLegacy(40);
}

// ---------------------------------------------------------------------------------------

if (params.has('bench')) bench();
else if (view === 'perf') perfView();
else if (view === 'fleet25' || view === 'fleet') fleetPanels();
else if (view === 'depot') panelDepot(Number(params.get('ppu') ?? 22), `Dense 15x15 depot at phone scale (${params.get('ppu') ?? 22} CSS px per unit)`);
else if (view === 'themes') for (const id of THEME_IDS) panelDepot(Number(params.get('ppu') ?? 16), `${THEMES[id].name} (${id})`, id, 1.2);
else {
  const header = document.createElement('header');
  header.innerHTML =
    '<h1>Gridlock Depot \u2013 art showcase (2.5D)</h1><p>Original artwork, Canvas 2D only. Views: <a href="?view=fleet25">fleet25</a> \u00b7 <a href="?view=depot">depot</a> \u00b7 <a href="?view=themes">themes</a> \u00b7 <a href="?view=perf">perf</a> \u00b7 <a href="?bench">bench</a></p>';
  document.body.insertBefore(header, root);
  fleetPanels();
  panelDepot(22, 'Dense 15x15 depot at phone scale (22 CSS px per unit)');
}

function frame(now: number): void {
  const t = frozen ?? now / 1000;
  for (const p of panels) {
    p.ctx.setTransform(1, 0, 0, 1, 0, 0);
    p.ctx.clearRect(0, 0, p.canvas.width, p.canvas.height);
    groundTransform(p);
    p.ctx.save();
    p.draw(p.ctx, t);
    p.ctx.restore();
  }
  if (frozen === null) requestAnimationFrame(frame);
}
if (view !== 'perf') requestAnimationFrame(frame);
else requestAnimationFrame((n) => frame(n));

/**
 * Visual test page for the artwork (web/showcase.html). Not part of the game bundle.
 *
 * Query parameters:
 *   ?view=all     (default) every panel
 *   ?view=phone   only the depot scene, fitted to the viewport width like the game
 *   ?view=scene   only the depot scene at ?ppu= CSS px per unit (default 56)
 *   ?view=themes  the depot scene in every environment theme, side by side
 *   ?theme=night  environment theme for the phone / scene views (park | autumn | winter | night)
 *   ?bench        time renderEnvironment per theme at phone and desktop sizes (DPR 3)
 *   ?t=1.5        freeze animation time (for deterministic screenshots)
 */
import { KIND_SPECS } from './core/vehicles';
import { PALETTE } from './core/palette';
import { VEHICLE_KINDS, type Dir, type ObstacleDef, type VehicleKind } from './core/types';
import { dirAngle, makeOBB, inflate, obbOverlap, aabbOBB } from './core/geometry';
import { computeLayout, parkY, doorPoint, slotPos, type WorldLayout } from './render/layout';
import { SpriteCache, drawVehicleShadow, drawVehicleOverlay, drawPassenger, unitText, shadowOffset, type ColorKey, type OverlayOptions } from './render/sprites';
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
  return { color: p.color, filled: 0, showPips: true, clampLeft: 0, symbols: false, time: t, ...p.ov };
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
// Panels
// ---------------------------------------------------------------------------------------

const KIND_LABEL: Record<VehicleKind, string> = {
  mini: 'Minibus',
  midi: 'Midibus',
  city: 'City Bus',
  double: 'Double-Decker',
  bendy: 'Bendy Bus',
};

function panelKindsByColour(): void {
  const ppu = 44;
  const colW = 1.22;
  const labelW = 1.9;
  const cols: ColorKey[] = [...PALETTE.map((_, i) => i), 'mystery'];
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
      label(ctx, KIND_LABEL[k], 0.12, y + len / 2 - 0.12, 0.2, '#fff', 'left');
      label(ctx, `${KIND_SPECS[k].seats} seats`, 0.12, y + len / 2 + 0.16, 0.16, 'rgba(255,255,255,0.6)', 'left');
      cols.forEach((c, i) => list.push({ kind: k, color: c, x: labelW + colW * (i + 0.5), y: y + 0.15 + len / 2, angle: 0, ov: { showPips: true, filled: 0 } }));
      y += rowH[r];
    });
    drawVehicles(ctx, list, ppu, t);
  });
}

function panelCloseUp(): void {
  const ppu = 120;
  const colW = 1.35;
  const W = colW * VEHICLE_KINDS.length + 0.3;
  const H = 3.9;
  addPanel('Close-up (120 px/unit)', W, H, ppu, (ctx, t) => {
    bg(ctx, W, H);
    const list: Placed[] = [];
    VEHICLE_KINDS.forEach((k, i) => {
      const len = KIND_SPECS[k].length;
      label(ctx, KIND_LABEL[k], 0.15 + colW * (i + 0.5), 0.2, 0.13);
      list.push({ kind: k, color: [0, 1, 6, 4, 3][i], x: 0.15 + colW * (i + 0.5), y: 0.42 + len / 2, angle: 0, ov: { filled: Math.ceil(KIND_SPECS[k].seats / 2) } });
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
    { name: 'half', ov: (s) => ({ filled: s / 2 }) },
    { name: 'full', ov: (s) => ({ filled: s }) },
    { name: 'symbols', ov: (s) => ({ filled: Math.floor(s / 4), symbols: true }) },
    { name: 'no pips', ov: (s) => ({ filled: s, showPips: false, symbols: true }) },
    { name: 'clamp 2', ov: () => ({ clampLeft: 2 }) },
    { name: 'clamp 12', ov: () => ({ clampLeft: 12, symbols: true }) },
  ];
  const rowH = VEHICLE_KINDS.map((k) => KIND_SPECS[k].length + 0.5);
  const W = labelW + cols.length * colW + 0.2;
  const H = rowH.reduce((a, b) => a + b, 0) + 0.5;
  addPanel('Overlays: pips 0 / half / full, symbols, clamp badge', W, H, ppu, (ctx, t) => {
    bg(ctx, W, H);
    const list: Placed[] = [];
    let y = 0.45;
    cols.forEach((c, i) => label(ctx, c.name, labelW + colW * (i + 0.5), 0.22, 0.17));
    VEHICLE_KINDS.forEach((k, r) => {
      const len = KIND_SPECS[k].length;
      label(ctx, KIND_LABEL[k], 0.12, y + len / 2, 0.2, '#fff', 'left');
      cols.forEach((c, i) => {
        const color = (r * 2 + i) % PALETTE.length;
        list.push({ kind: k, color, x: labelW + colW * (i + 0.5), y: y + 0.1 + len / 2, angle: 0, ov: c.ov(KIND_SPECS[k].seats) });
      });
      y += rowH[r];
    });
    drawVehicles(ctx, list, ppu, t);
  });
}

function panelRotations(): void {
  const ppu = 40;
  const cell = 3.2;
  const labelW = 1.9;
  const angles = [0, 45, 90, 135];
  const W = labelW + angles.length * cell;
  const rowH = VEHICLE_KINDS.map((k) => Math.max(2.1, KIND_SPECS[k].length + 0.5));
  const H = rowH.reduce((a, b) => a + b, 0) + 0.6;
  addPanel('Rotations 0 / 45 / 90 / 135 deg (shadow stays down-right)', W, H, ppu, (ctx, t) => {
    bg(ctx, W, H);
    const list: Placed[] = [];
    angles.forEach((a, i) => label(ctx, `${a}\u00b0`, labelW + cell * (i + 0.5), 0.25, 0.2));
    let yy = 0.55;
    VEHICLE_KINDS.forEach((k, r) => {
      const cy = yy + rowH[r] / 2;
      yy += rowH[r];
      label(ctx, KIND_LABEL[k], 0.12, cy, 0.2, '#fff', 'left');
      angles.forEach((a, i) => {
        list.push({
          kind: k,
          color: (r + i * 2) % PALETTE.length,
          x: labelW + cell * (i + 0.5),
          y: cy,
          angle: (a * Math.PI) / 180,
          ov: { filled: Math.ceil(KIND_SPECS[k].seats / 3), clampLeft: i === 3 ? 3 : 0, symbols: i === 2 },
        });
      });
    });
    drawVehicles(ctx, list, ppu, t);
  });
}

function panelPassengers(ppu: number, title: string): void {
  const sp = 0.46;
  const labelW = 1.5;
  const rows: { name: string; walk: (i: number) => number; sym?: boolean }[] = [
    { name: 'idle', walk: () => -1 },
    { name: 'walk 0', walk: () => 0 },
    { name: 'walk .25', walk: () => 0.25 },
    { name: 'walk .5', walk: () => 0.5 },
    { name: 'walk .75', walk: () => 0.75 },
    { name: 'symbols', walk: () => -1, sym: true },
    { name: 'walking', walk: (i) => (i * 0.13) % 1, sym: false },
  ];
  const W = labelW + PALETTE.length * sp + 0.2;
  const H = rows.length * 0.5 + 0.3;
  addPanel(title, W, H, ppu, (ctx, t) => {
    bg(ctx, W, H, '#eee6d6', false);
    rows.forEach((r, j) => {
      const y = 0.4 + j * 0.5;
      label(ctx, r.name, 0.1, y, 0.16, '#5a5245', 'left');
      PALETTE.forEach((_, i) => {
        const walk = r.name === 'walking' ? (t * 1.6 + i * 0.13) % 1 : r.walk(i);
        drawPassenger(ctx, labelW + sp * (i + 0.5), y, i, { walk, t, symbols: r.sym });
      });
    });
  });
}

// ---------------------------------------------------------------------------------------
// Depot scene
// ---------------------------------------------------------------------------------------

const DEMO_OBSTACLES: ObstacleDef[] = [
  { kind: 'planter', x: 8.0, y: 0.6, w: 1.5, h: 0.75 },
  { kind: 'bollard', x: 3.0, y: 9.6, w: 1.5, h: 0.25 },
  { kind: 'barrier', x: 7.55, y: 4.4, w: 0.3, h: 1.2 },
  { kind: 'planter', x: 4.4, y: 4.75, w: 0.75, h: 0.75 },
  { kind: 'bollard', x: 7.0, y: 3.2, w: 0.25, h: 0.25 },
];

interface LotCar {
  kind: VehicleKind;
  color: number;
  x: number;
  y: number;
  dir: Dir;
  mystery?: boolean;
  clamp?: number;
}

const DEMO_LOT: LotCar[] = [
  { kind: 'city', color: 0, x: 0.6, y: 2.0, dir: 0 },
  { kind: 'mini', color: 1, x: 2.2, y: 0.6, dir: 2 },
  { kind: 'midi', color: 2, x: 1.6, y: 3.4, dir: 4 },
  { kind: 'double', color: 3, x: 4.3, y: 0.6, dir: 6 },
  { kind: 'bendy', color: 4, x: 8.4, y: 5.6, dir: 0 },
  { kind: 'mini', color: 5, x: 3.3, y: 2.9, dir: 1 },
  { kind: 'city', color: 6, x: 6.0, y: 1.8, dir: 2 },
  { kind: 'midi', color: 7, x: 5.8, y: 4.15, dir: 3 },
  { kind: 'double', color: 8, x: 0.6, y: 6.2, dir: 4 },
  { kind: 'city', color: 0, x: 3.0, y: 6.0, dir: 6, mystery: true },
  { kind: 'mini', color: 2, x: 2.0, y: 8.6, dir: 0, clamp: 2 },
  { kind: 'bendy', color: 1, x: 5.2, y: 8.9, dir: 2 },
  { kind: 'city', color: 5, x: 6.6, y: 6.9, dir: 0 },
  { kind: 'mini', color: 6, x: 8.2, y: 9.0, dir: 5 },
  { kind: 'midi', color: 0, x: 4.75, y: 7.4, dir: 4 },
];

function checkDemoLayout(): void {
  const obbs = DEMO_LOT.map((v) => makeOBB(v.x, v.y, v.dir, KIND_SPECS[v.kind].length, KIND_SPECS[v.kind].width));
  const obs = DEMO_OBSTACLES.map((o) => aabbOBB(o.x, o.y, o.w, o.h));
  for (let i = 0; i < obbs.length; i++) {
    for (let j = i + 1; j < obbs.length; j++) if (obbOverlap(inflate(obbs[i], 0.04), inflate(obbs[j], 0.04))) console.warn('demo overlap', i, j);
    for (const o of obs) if (obbOverlap(obbs[i], o)) console.warn('demo obstacle overlap', i);
  }
}

const BAY_CARS: { bay: number; kind: VehicleKind; color: number; filled: number }[] = [
  { bay: 0, kind: 'city', color: 0, filled: 5 },
  { bay: 1, kind: 'double', color: 1, filled: 9 },
  { bay: 3, kind: 'bendy', color: 2, filled: 3 },
  { bay: 4, kind: 'mini', color: 3, filled: 1 },
];
const LOCKED = [5, 6];
const QUEUE = [0, 0, 0, 1, 2, 2, 3, 3, 3, 0, 4, 4, 1, 5, 6, 6, 2, 7, 8, 0, 1, 3, 4, 5, 2, 2, 6, 0, 7, 7, 1, 8, 8, 3, 0, 2, 4, 4, 5, 6, 1, 1, 0, 2, 3, 7, 8, 5, 5, 4, 0, 1, 2, 6, 6, 3, 3, 8, 7, 0, 1, 2, 4, 5, 6, 0, 3, 2, 1, 8, 7, 6, 5, 4];

const envCache = new Map<string, EnvironmentImage>();
/** Last renderEnvironment time per cache key (ms). */
const envTimes = new Map<string, number>();

function drawScene(ctx: Ctx, L: WorldLayout, ppu: number, margin: number, t: number, symbols: boolean, theme: ThemeId = themeParam): string {
  const demo = L.lotW === 9 && L.lotH === 10 && L.totalBays === 7;
  const key = `${ppu}|${margin}|${L.lotW}x${L.lotH}x${L.totalBays}|${theme}`;
  let env = envCache.get(key);
  if (!env) {
    const t0 = performance.now();
    env = renderEnvironment(L, ppu * dpr, demo ? DEMO_OBSTACLES : [], margin, theme);
    const ms = performance.now() - t0;
    console.log(`renderEnvironment[${theme}] ${env.canvas.width}x${env.canvas.height} in ${ms.toFixed(1)} ms`);
    envCache.set(key, env);
    envTimes.set(key, ms);
  }
  ctx.drawImage(env.canvas, env.x0, env.y0, env.w, env.h);
  for (let b = 0; b < L.totalBays; b++) {
    const locked = demo ? LOCKED.includes(b) : b >= L.totalBays - 2;
    const hl = b === 2 ? 1 : 0;
    if (locked || hl) drawBayOverlay(ctx, L, b, locked ? 'locked' : 'open', hl, t, theme);
  }
  const list: Placed[] = [];
  for (const v of demo ? DEMO_LOT : []) {
    list.push({
      kind: v.kind,
      color: v.mystery ? 'mystery' : v.color,
      x: v.x,
      y: v.y,
      angle: dirAngle(v.dir),
      ov: { filled: 0, clampLeft: v.clamp ?? 0, symbols },
    });
  }
  for (const b of BAY_CARS) {
    if (b.bay >= L.totalBays) continue;
    const len = KIND_SPECS[b.kind].length;
    list.push({ kind: b.kind, color: b.color, x: L.bayX[b.bay], y: parkY(L, len), angle: 0, ov: { filled: b.filled, symbols } });
  }
  // One bus on the ring road heading for bay 2, one full bus leaving along the lane.
  list.push({ kind: 'midi', color: 6, x: L.ring.x0, y: 4.2, angle: 0, ov: { symbols } });
  list.push({ kind: 'city', color: 7, x: L.bayX[2] - 1.6, y: L.ring.y0, angle: Math.PI / 2, ov: { symbols } });
  list.push({ kind: 'mini', color: 4, x: L.maxX - 0.4, y: L.laneY, angle: Math.PI / 2, ov: { filled: 4, symbols } });
  drawVehicles(ctx, list, ppu, t);
  // Passenger line; the front passenger walks toward bay 0's door.
  const door = doorPoint(L, 0);
  const walkT = (t * 0.5) % 1;
  const p0 = slotPos(L, 0);
  drawPassenger(ctx, p0.x + (door.x - p0.x) * walkT, p0.y + (door.y - p0.y) * walkT, 0, { walk: (t * 2) % 1, t, symbols });
  for (let i = 1; i < Math.min(QUEUE.length, L.slots.length); i++) {
    const p = L.slots[i];
    drawPassenger(ctx, p.x, p.y, QUEUE[i], { walk: -1, t, symbols });
  }
  return key;
}

function panelScene(ppu: number, title: string, symbols: boolean, theme: ThemeId = themeParam, margin = 0.6): Panel {
  const L = computeLayout(9, 10, 7);
  const W = L.maxX - L.minX + margin * 2;
  const H = L.maxY - L.minY + margin * 2;
  return addPanel(title, W, H, ppu, (ctx, t) => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = THEMES[theme].letterbox;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.restore();
    ctx.translate(-(L.minX - margin), -(L.minY - margin));
    drawScene(ctx, L, ppu, margin, t, symbols, theme);
  });
}

/** The same depot in every theme (wider margin so the scenery shows). */
function panelThemes(ppu: number, margin: number): void {
  for (const id of THEME_IDS) {
    const info = THEMES[id];
    const title = `${info.name} \u00b7 '${id}'`;
    const p = panelScene(ppu, title, false, id, margin);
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
  const L = computeLayout(9, 10, 7);
  const ww = L.maxX - L.minX;
  const wh = L.maxY - L.minY;
  const cases = [
    { name: 'phone 390x844 @3x', vw: 390, vh: 844 },
    { name: 'desktop 1440x900 @3x', vw: 1440, vh: 900 },
    { name: 'desktop 1920x1080 @3x', vw: 1920, vh: 1080 },
  ];
  const lines: string[] = [];
  for (const c of cases) {
    const scale = Math.min((c.vw - 8) / ww, c.vh / wh);
    const margin = Math.max(0.5, (c.vw / scale - ww) / 2, (c.vh / scale - wh) / 2) + 0.5;
    for (const id of THEME_IDS) {
      const rec: number[] = [];
      const tot: number[] = [];
      let size = '';
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const env = renderEnvironment(L, scale * 3, DEMO_OBSTACLES, margin, id);
        rec.push(performance.now() - t0);
        env.canvas.getContext('2d')!.getImageData(0, 0, 1, 1); // force the raster to finish
        tot.push(performance.now() - t0);
        size = `${env.canvas.width}x${env.canvas.height}`;
      }
      rec.sort((a, b) => a - b);
      tot.sort((a, b) => a - b);
      lines.push(`${c.name.padEnd(22)} ${id.padEnd(7)} ${size.padEnd(10)} call ${rec[2].toFixed(1).padStart(6)} ms   incl. raster ${tot[2].toFixed(1).padStart(6)} ms (median of 5)`);
    }
  }
  console.log(lines.join('\n'));
  const pre = document.createElement('pre');
  pre.id = 'bench';
  pre.textContent = lines.join('\n');
  root.appendChild(pre);
}

function lotParam(): [number, number, number] | null {
  const m = /^(\d+)x(\d+)x(\d+)$/.exec(params.get('lot') ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function phoneView(): void {
  document.body.classList.add('phone');
  const lp = lotParam();
  const L = lp ? computeLayout(lp[0], lp[1], lp[2]) : computeLayout(9, 10, 7);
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
    drawScene(ctx, L, ppu, margin, t, params.has('symbols'));
  }, true);
}

// ---------------------------------------------------------------------------------------

checkDemoLayout();
if (params.has('bench')) {
  bench();
} else if (view === 'phone') {
  phoneView();
} else if (view === 'scene') {
  panelScene(Number(params.get('ppu') ?? 56), `Depot scene \u2013 ${THEMES[themeParam].name}`, params.has('symbols'));
} else if (view === 'themes') {
  panelThemes(Number(params.get('ppu') ?? 30), Number(params.get('margin') ?? 1.4));
} else {
  const header = document.createElement('header');
  const themeLinks = THEME_IDS.map((id) => `<a href="?view=phone&theme=${id}">${id}</a>`).join(' \u00b7 ');
  header.innerHTML =
    '<h1>Gridlock Depot \u2013 art showcase</h1><p>Original artwork, Canvas 2D only. Views: <a href="?view=phone">phone</a> \u00b7 <a href="?view=scene">scene</a> \u00b7 <a href="?view=scene&symbols">scene + symbols</a> \u00b7 <a href="?view=themes">themes</a> \u00b7 <a href="?bench">bench</a> \u00b7 phone per theme: ' +
    themeLinks +
    '</p>';
  document.body.insertBefore(header, root);
  panelKindsByColour();
  panelCloseUp();
  panelOverlays();
  panelRotations();
  panelPassengers(44, 'Passengers at game scale (44 px/unit)');
  panelPassengers(130, 'Passengers enlarged');
  panelScene(34, 'Depot scene at phone scale (computeLayout(9, 10, 7), 2 locked bays, bay 3 highlighted)', false);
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

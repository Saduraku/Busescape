/**
 * Static world artwork (pre-rendered once per layout) and the per-frame bay overlay.
 *
 * Original "toy diorama" look, seen from directly above, light from the top-left
 * (shadows fall down-right). Drawn with Canvas 2D paths only.
 */
import type { ObstacleDef } from '../core/types';
import { Rng, hashSeed } from '../core/rng';
import { ROAD, type WorldLayout } from './layout';
import { roundRectPath, unitText, shadeColor, withAlpha } from './sprites';

export interface EnvironmentImage {
  canvas: HTMLCanvasElement;
  /** World-space rectangle (lot units) the canvas covers. */
  x0: number;
  y0: number;
  w: number;
  h: number;
}

type Ctx = CanvasRenderingContext2D;

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const COL = {
  grass: '#8dcf66',
  grassStripe: '#97d670',
  road: '#5b6372',
  lane: '#5b6372',
  lot: '#6e7785',
  bay: '#646c7b',
  bayBox: '#6a7381',
  kerb: '#e2e4e8',
  kerbEdge: '#9da3ad',
  paving: '#eee6d6',
  tactile: '#f6c12b',
  paint: 'rgba(255,255,255,0.88)',
  yellowPaint: '#ffd23f',
};

/** Hard cap for the pre-rendered canvas (device pixels) to stay inside mobile limits. */
const MAX_ENV_PIXELS = 14e6;

// ---------------------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------------------

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

let noiseTile: HTMLCanvasElement | null = null;
/** 160x160 tile of fine speckles (device pixels) used to texture asphalt and grass. */
function getNoise(): HTMLCanvasElement {
  if (noiseTile) return noiseTile;
  const n = 160;
  const c = makeCanvas(n, n);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(n, n);
  const rng = new Rng(0x5eed);
  for (let i = 0; i < n * n; i++) {
    const r = rng.next();
    const o = i * 4;
    if (r < 0.06) {
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 255;
      img.data[o + 3] = 30 + Math.floor(rng.next() * 40);
    } else if (r < 0.14) {
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 0;
      img.data[o + 3] = 25 + Math.floor(rng.next() * 40);
    }
  }
  ctx.putImageData(img, 0, 0);
  noiseTile = c;
  return c;
}

/** Fill the current clip (or whole canvas) with the speckle pattern at device resolution. */
function speckle(ctx: Ctx, alpha: number): void {
  const pat = ctx.createPattern(getNoise(), 'repeat');
  if (!pat) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pat;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

function circleClear(cx: number, cy: number, r: number, rects: readonly Rect[]): boolean {
  for (const q of rects) {
    const dx = Math.max(q.x0 - cx, 0, cx - q.x1);
    const dy = Math.max(q.y0 - cy, 0, cy - q.y1);
    if (dx * dx + dy * dy < r * r) return false;
  }
  return true;
}

function rectClear(r: Rect, rects: readonly Rect[]): boolean {
  for (const q of rects) if (r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0) return false;
  return true;
}

// ---------------------------------------------------------------------------------------
// Greenery & props
// ---------------------------------------------------------------------------------------

type TreeKind = 'round' | 'pine' | 'blossom';
interface Tree {
  x: number;
  y: number;
  r: number;
  kind: TreeKind;
  seed: number;
}

const TREE_SHADOW = { dx: 0.2, dy: 0.26 };

function lobes(ctx: Ctx, x: number, y: number, r: number, n: number, rng: Rng): void {
  ctx.beginPath();
  ctx.moveTo(x + r * 0.62, y);
  ctx.arc(x, y, r * 0.62, 0, Math.PI * 2);
  const off = rng.next() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const a = off + (i / n) * Math.PI * 2;
    const rr = r * (0.4 + rng.next() * 0.08);
    const d = r - rr;
    const lx = x + Math.cos(a) * d;
    const ly = y + Math.sin(a) * d;
    ctx.moveTo(lx + rr, ly);
    ctx.arc(lx, ly, rr, 0, Math.PI * 2);
  }
}

function treeShadow(ctx: Ctx, t: Tree): void {
  const rng = new Rng(t.seed);
  ctx.fillStyle = 'rgba(30,60,20,0.28)';
  if (t.kind === 'pine') {
    ctx.beginPath();
    ctx.arc(t.x + TREE_SHADOW.dx * t.r * 1.6, t.y + TREE_SHADOW.dy * t.r * 1.6, t.r * 0.95, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  lobes(ctx, t.x + TREE_SHADOW.dx * t.r * 1.6, t.y + TREE_SHADOW.dy * t.r * 1.6, t.r, 7, rng);
  ctx.fill();
}

function drawTree(ctx: Ctx, t: Tree): void {
  const rng = new Rng(t.seed);
  const { x, y, r } = t;
  if (t.kind === 'pine') {
    // Conifer: layered spiky stars, darker green.
    const layers = [
      { s: 1, c: '#2f7d47' },
      { s: 0.72, c: '#3c9455' },
      { s: 0.45, c: '#52ad69' },
    ];
    const spikes = 9 + Math.floor(rng.next() * 3);
    for (const L of layers) {
      ctx.beginPath();
      for (let i = 0; i < spikes * 2; i++) {
        const a = (i / (spikes * 2)) * Math.PI * 2 + L.s;
        const rad = (i % 2 === 0 ? r : r * 0.68) * L.s;
        const px = x - (1 - L.s) * r * 0.12 + Math.cos(a) * rad;
        const py = y - (1 - L.s) * r * 0.16 + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = L.c;
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(x - r * 0.12, y - r * 0.15, r * 0.12, 0, Math.PI * 2);
    ctx.fillStyle = '#7cc98d';
    ctx.fill();
    return;
  }
  const dark = t.kind === 'blossom' ? '#4f9e45' : '#3f9a3f';
  const mid = t.kind === 'blossom' ? '#66b957' : '#55b24c';
  const light = t.kind === 'blossom' ? '#8fd47a' : '#7fcf63';
  lobes(ctx, x, y, r, 7, new Rng(t.seed));
  ctx.fillStyle = dark;
  ctx.fill();
  lobes(ctx, x - r * 0.08, y - r * 0.1, r * 0.82, 6, new Rng(t.seed + 1));
  ctx.fillStyle = mid;
  ctx.fill();
  lobes(ctx, x - r * 0.2, y - r * 0.24, r * 0.45, 5, new Rng(t.seed + 2));
  ctx.fillStyle = light;
  ctx.fill();
  // Leaf highlights.
  ctx.fillStyle = 'rgba(255,255,230,0.25)';
  for (let i = 0; i < 5; i++) {
    const a = rng.next() * Math.PI * 2;
    const d = rng.next() * r * 0.6;
    ctx.beginPath();
    ctx.arc(x - r * 0.15 + Math.cos(a) * d, y - r * 0.15 + Math.sin(a) * d, r * 0.07, 0, Math.PI * 2);
    ctx.fill();
  }
  if (t.kind === 'blossom') {
    const cols = ['#ffd1e6', '#ff9cc6', '#ffffff'];
    for (let i = 0; i < 16; i++) {
      const a = rng.next() * Math.PI * 2;
      const d = Math.sqrt(rng.next()) * r * 0.85;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * 0.06, 0, Math.PI * 2);
      ctx.fillStyle = cols[i % 3];
      ctx.fill();
    }
  }
}

function drawShrub(ctx: Ctx, x: number, y: number, r: number, seed: number, flowers: boolean): void {
  const rng = new Rng(seed);
  ctx.fillStyle = 'rgba(30,60,20,0.25)';
  lobes(ctx, x + r * 0.3, y + r * 0.38, r, 5, new Rng(seed));
  ctx.fill();
  lobes(ctx, x, y, r, 5, new Rng(seed));
  ctx.fillStyle = '#3f9a3f';
  ctx.fill();
  lobes(ctx, x - r * 0.12, y - r * 0.14, r * 0.7, 4, new Rng(seed + 3));
  ctx.fillStyle = '#62bb52';
  ctx.fill();
  if (flowers) {
    const cols = ['#ffffff', '#ffe066', '#ff8fb8', '#c7a6ff'];
    const c = cols[Math.floor(rng.next() * cols.length)];
    for (let i = 0; i < 7; i++) {
      const a = rng.next() * Math.PI * 2;
      const d = Math.sqrt(rng.next()) * r * 0.75;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * 0.1, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    }
  }
}

/** Park bench seen from above. Horizontal when vertical=false (seat faces down). */
function drawBench(ctx: Ctx, x: number, y: number, vertical: boolean): void {
  ctx.save();
  ctx.translate(x, y);
  if (vertical) ctx.rotate(Math.PI / 2);
  const w = 0.78;
  const h = 0.28;
  ctx.fillStyle = 'rgba(30,50,20,0.28)';
  ctx.beginPath();
  roundRectPath(ctx, -w / 2 + 0.06, -h / 2 + 0.08, w, h, 0.04);
  ctx.fill();
  // Frame ends.
  ctx.fillStyle = '#3b3f47';
  ctx.fillRect(-w / 2, -h / 2 - 0.01, 0.06, h + 0.02);
  ctx.fillRect(w / 2 - 0.06, -h / 2 - 0.01, 0.06, h + 0.02);
  // Slats.
  const slats = 3;
  for (let i = 0; i < slats; i++) {
    const sy = -h / 2 + 0.02 + i * ((h - 0.04) / slats);
    ctx.beginPath();
    roundRectPath(ctx, -w / 2 + 0.03, sy, w - 0.06, (h - 0.04) / slats - 0.022, 0.015);
    ctx.fillStyle = i === 0 ? '#b97a45' : '#cf8f55';
    ctx.fill();
  }
  ctx.restore();
}

function drawLamp(ctx: Ctx, x: number, y: number): void {
  // Pole shadow falls down-right.
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + 0.24, y + 0.3);
  ctx.stroke();
  const g = ctx.createRadialGradient(x, y, 0.02, x, y, 0.32);
  g.addColorStop(0, 'rgba(255,245,200,0.45)');
  g.addColorStop(1, 'rgba(255,245,200,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, 0.32, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 0.085, 0, Math.PI * 2);
  ctx.fillStyle = '#41464f';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x - 0.015, y - 0.015, 0.05, 0, Math.PI * 2);
  ctx.fillStyle = '#fff6cf';
  ctx.fill();
}

function drawBin(ctx: Ctx, x: number, y: number): void {
  ctx.beginPath();
  ctx.arc(x + 0.05, y + 0.06, 0.11, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.2)';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 0.11, 0, Math.PI * 2);
  ctx.fillStyle = '#2f7a55';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 0.075, 0, Math.PI * 2);
  ctx.fillStyle = '#1e5039';
  ctx.fill();
}

// ---------------------------------------------------------------------------------------
// Obstacles
// ---------------------------------------------------------------------------------------

function drawObstacle(ctx: Ctx, o: ObstacleDef, seed: number): void {
  const x0 = o.x - o.w / 2;
  const y0 = o.y - o.h / 2;
  switch (o.kind) {
    case 'planter': {
      const r = Math.min(0.14, Math.min(o.w, o.h) * 0.3);
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.09, y0 + 0.12, o.w, o.h, r);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0, y0, o.w, o.h, r);
      ctx.fillStyle = '#8f949c';
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.025, y0 + 0.025, o.w - 0.05, o.h - 0.05, r * 0.85);
      ctx.fillStyle = '#dfe2e6';
      ctx.fill();
      const ins = Math.min(0.09, Math.min(o.w, o.h) * 0.2);
      ctx.beginPath();
      roundRectPath(ctx, x0 + ins, y0 + ins, o.w - ins * 2, o.h - ins * 2, r * 0.6);
      ctx.fillStyle = '#7b5a3f';
      ctx.fill();
      ctx.save();
      ctx.clip();
      // Inner rim shadow (soil sits lower than the rim).
      ctx.strokeStyle = 'rgba(0,0,0,0.25)';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.moveTo(x0, y0 + ins + 0.02);
      ctx.lineTo(x0 + o.w, y0 + ins + 0.02);
      ctx.moveTo(x0 + ins + 0.02, y0);
      ctx.lineTo(x0 + ins + 0.02, y0 + o.h);
      ctx.stroke();
      ctx.restore();
      // Shrubs packed inside.
      const iw = o.w - ins * 2;
      const ih = o.h - ins * 2;
      const sr = Math.min(0.3, Math.max(0.12, Math.min(iw, ih) * 0.45));
      const nx = Math.max(1, Math.round(iw / (sr * 1.7)));
      const ny = Math.max(1, Math.round(ih / (sr * 1.7)));
      const rng = new Rng(seed);
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const cx = x0 + ins + (iw * (i + 0.5)) / nx + (rng.next() - 0.5) * 0.04;
          const cy = y0 + ins + (ih * (j + 0.5)) / ny + (rng.next() - 0.5) * 0.04;
          const rr = Math.min(iw / nx, ih / ny) * 0.55;
          drawShrubInPlanter(ctx, cx, cy, rr, seed * 31 + i * 7 + j * 13);
        }
      }
      break;
    }
    case 'bollard': {
      const long = Math.max(o.w, o.h);
      const short = Math.min(o.w, o.h);
      const horiz = o.w >= o.h;
      const n = long <= Math.max(0.6, short * 1.6) ? 1 : Math.max(2, Math.round(long / 0.42));
      const rad = Math.min(0.14, short * 0.42, (long / n) * 0.36);
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0.5 : (i + 0.5) / n;
        pts.push(horiz ? { x: x0 + o.w * t, y: o.y } : { x: o.x, y: y0 + o.h * t });
      }
      // Chain between posts.
      if (n > 1) {
        ctx.strokeStyle = 'rgba(0,0,0,0.2)';
        ctx.lineWidth = 0.03;
        ctx.beginPath();
        ctx.moveTo(pts[0].x + 0.06, pts[0].y + 0.08);
        for (const p of pts) ctx.lineTo(p.x + 0.06, p.y + 0.08);
        ctx.stroke();
        ctx.setLineDash([0.035, 0.025]);
        ctx.strokeStyle = '#3a3f47';
        ctx.lineWidth = 0.025;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (const p of pts) ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x + rad * 0.55, p.y + rad * 0.75, rad, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,0.3)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fillStyle = '#2d3139';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad * 0.8, 0, Math.PI * 2);
        ctx.fillStyle = '#ffc928';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad * 0.55, 0, Math.PI * 2);
        const g = ctx.createRadialGradient(p.x - rad * 0.2, p.y - rad * 0.2, rad * 0.05, p.x, p.y, rad * 0.55);
        g.addColorStop(0, '#7d848f');
        g.addColorStop(1, '#3c424b');
        ctx.fillStyle = g;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x - rad * 0.18, p.y - rad * 0.2, rad * 0.14, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.6)';
        ctx.fill();
      }
      break;
    }
    case 'barrier': {
      const r = Math.min(o.w, o.h) * 0.3;
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.08, y0 + 0.1, o.w, o.h, r);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0, y0, o.w, o.h, r);
      ctx.fillStyle = '#7d1e1a';
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.03, y0 + 0.03, o.w - 0.06, o.h - 0.06, r * 0.8);
      ctx.clip();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x0, y0, o.w, o.h);
      ctx.fillStyle = '#e53b2f';
      const step = 0.26;
      const span = o.w + o.h;
      ctx.beginPath();
      for (let s = -span; s < span; s += step * 2) {
        ctx.moveTo(x0 + s, y0);
        ctx.lineTo(x0 + s + step, y0);
        ctx.lineTo(x0 + s + step + o.h, y0 + o.h);
        ctx.lineTo(x0 + s + o.h, y0 + o.h);
        ctx.closePath();
      }
      ctx.fill();
      // Rounded top highlight (symmetric ridge along the long axis).
      const horiz = o.w >= o.h;
      const g = horiz ? ctx.createLinearGradient(0, y0, 0, y0 + o.h) : ctx.createLinearGradient(x0, 0, x0 + o.w, 0);
      g.addColorStop(0, 'rgba(0,0,0,0.18)');
      g.addColorStop(0.35, 'rgba(255,255,255,0.18)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.3)');
      g.addColorStop(1, 'rgba(0,0,0,0.22)');
      ctx.fillStyle = g;
      ctx.fillRect(x0, y0, o.w, o.h);
      ctx.restore();
      // Reflector studs at the ends.
      const horizB = o.w >= o.h;
      for (const t of [0.12, 0.88]) {
        const px = horizB ? x0 + o.w * t : o.x;
        const py = horizB ? o.y : y0 + o.h * t;
        ctx.beginPath();
        ctx.arc(px, py, Math.min(o.w, o.h) * 0.13, 0, Math.PI * 2);
        ctx.fillStyle = '#ffb000';
        ctx.fill();
      }
      break;
    }
  }
}

function drawShrubInPlanter(ctx: Ctx, x: number, y: number, r: number, seed: number): void {
  const rng = new Rng(seed);
  lobes(ctx, x + r * 0.12, y + r * 0.16, r, 5, new Rng(seed));
  ctx.fillStyle = 'rgba(20,50,15,0.35)';
  ctx.fill();
  lobes(ctx, x, y, r, 5, new Rng(seed));
  ctx.fillStyle = '#3e9a42';
  ctx.fill();
  lobes(ctx, x - r * 0.12, y - r * 0.14, r * 0.68, 4, new Rng(seed + 5));
  ctx.fillStyle = '#69c158';
  ctx.fill();
  const cols = ['#ff7eb0', '#ffffff', '#ffd84a'];
  const c = cols[Math.floor(rng.next() * 3)];
  for (let i = 0; i < 5; i++) {
    const a = rng.next() * Math.PI * 2;
    const d = Math.sqrt(rng.next()) * r * 0.7;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * 0.11, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------------------
// Road paint helpers
// ---------------------------------------------------------------------------------------

function laneArrow(ctx: Ctx, x: number, y: number, dir: 1 | -1, len: number): void {
  const shaftW = 0.075;
  const headL = 0.26;
  const headW = 0.3;
  const tip = x + (dir * len) / 2;
  const tail = x - (dir * len) / 2;
  const neck = tip - dir * headL;
  ctx.beginPath();
  ctx.moveTo(tail, y - shaftW / 2);
  ctx.lineTo(neck, y - shaftW / 2);
  ctx.lineTo(neck, y - headW / 2);
  ctx.lineTo(tip, y);
  ctx.lineTo(neck, y + headW / 2);
  ctx.lineTo(neck, y + shaftW / 2);
  ctx.lineTo(tail, y + shaftW / 2);
  ctx.closePath();
  ctx.fill();
}

// ---------------------------------------------------------------------------------------
// Main pre-render
// ---------------------------------------------------------------------------------------

/**
 * Pre-render everything static: grass/margins, platform, departure lane, bays (painted,
 * numbered, WITHOUT lock state), ring road, lot surface, obstacles.
 * Covers the world bounds plus `margin` units on every side.
 */
export function renderEnvironment(L: WorldLayout, pxPerUnit: number, obstacles: readonly ObstacleDef[], margin: number): EnvironmentImage {
  const x0 = L.minX - margin;
  const y0 = L.minY - margin;
  const w = L.maxX - L.minX + margin * 2;
  const h = L.maxY - L.minY + margin * 2;
  let px = Math.max(1, pxPerUnit);
  if (w * h * px * px > MAX_ENV_PIXELS) px = Math.sqrt(MAX_ENV_PIXELS / (w * h));
  const canvas = makeCanvas(Math.ceil(w * px), Math.ceil(h * px));
  const ctx = canvas.getContext('2d')!;
  const sx = canvas.width / w;
  const sy = canvas.height / h;
  ctx.setTransform(sx, 0, 0, sy, -x0 * sx, -y0 * sy);
  const X1 = x0 + w;
  const Y1 = y0 + h;
  const rng = new Rng(hashSeed(`env:${L.lotW}x${L.lotH}:${L.totalBays}`));

  // Regions.
  const road: Rect = { x0: L.ring.x0 - ROAD / 2, y0: L.ring.y0 - ROAD / 2, x1: L.ring.x1 + ROAD / 2, y1: L.ring.y1 + ROAD / 2 };
  const nb = L.totalBays;
  const bayL = nb > 0 ? L.bayX[0] - L.bayW / 2 : 0;
  const bayR = nb > 0 ? L.bayX[nb - 1] + L.bayW / 2 : 0;
  const bays: Rect = { x0: bayL, y0: L.bayTop, x1: bayR, y1: L.bayBottom };
  const lane: Rect = { x0: x0 - 1, y0: L.laneTop, x1: X1 + 1, y1: L.laneBottom };
  const plat: Rect = { x0: x0 - 1, y0: L.platformTop, x1: X1 + 1, y1: L.platformBottom };
  const roadR = 0.85;

  // 1. Grass with mowing stripes and speckle.
  ctx.fillStyle = COL.grass;
  ctx.fillRect(x0, y0, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, w, h);
  ctx.clip();
  ctx.fillStyle = COL.grassStripe;
  const stripe = 0.9;
  for (let s = Math.floor((x0 - h) / stripe) * stripe; s < X1; s += stripe * 2) {
    ctx.beginPath();
    ctx.moveTo(s, y0);
    ctx.lineTo(s + stripe, y0);
    ctx.lineTo(s + stripe + h * 0.5, Y1);
    ctx.lineTo(s + h * 0.5, Y1);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  speckle(ctx, 0.45);
  // Grass tufts and tiny flowers.
  const tuftCount = Math.floor(w * h * 1.2);
  ctx.lineCap = 'round';
  for (let i = 0; i < tuftCount; i++) {
    const tx = x0 + rng.next() * w;
    const ty = y0 + rng.next() * h;
    const v = rng.next();
    if (v < 0.07) {
      ctx.fillStyle = rng.pick(['#ffffff', '#fff3a0', '#ffd0e4']);
      ctx.beginPath();
      ctx.arc(tx, ty, 0.03, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = v < 0.5 ? 'rgba(60,130,40,0.45)' : 'rgba(190,240,150,0.5)';
      ctx.lineWidth = 0.022;
      ctx.beginPath();
      ctx.moveTo(tx - 0.04, ty + 0.03);
      ctx.lineTo(tx - 0.025, ty - 0.03);
      ctx.moveTo(tx, ty + 0.03);
      ctx.lineTo(tx + 0.005, ty - 0.045);
      ctx.moveTo(tx + 0.04, ty + 0.03);
      ctx.lineTo(tx + 0.03, ty - 0.025);
      ctx.stroke();
    }
  }

  // 2. Kerbs: stroke every paved shape; asphalt fills then hide the inner halves so only
  //    the union's outer boundary keeps a kerb.
  const roadPath = () => {
    ctx.beginPath();
    roundRectPath(ctx, road.x0, road.y0, road.x1 - road.x0, road.y1 - road.y0, roadR);
  };
  const bayPath = () => {
    ctx.beginPath();
    ctx.rect(bays.x0, bays.y0 - 0.05, bays.x1 - bays.x0, bays.y1 - bays.y0 + 0.3);
  };
  const lanePath = () => {
    ctx.beginPath();
    ctx.rect(lane.x0, lane.y0, lane.x1 - lane.x0, lane.y1 - lane.y0);
  };
  const shapes = nb > 0 ? [roadPath, bayPath, lanePath] : [roadPath, lanePath];
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  // Kerb drop shadow onto the grass (down-right).
  ctx.save();
  ctx.translate(0.04, 0.05);
  for (const p of shapes) {
    p();
    ctx.lineWidth = 0.3;
    ctx.strokeStyle = 'rgba(30,60,20,0.22)';
    ctx.stroke();
  }
  ctx.restore();
  for (const p of shapes) {
    p();
    ctx.lineWidth = 0.27;
    ctx.strokeStyle = COL.kerbEdge;
    ctx.stroke();
  }
  for (const p of shapes) {
    p();
    ctx.lineWidth = 0.23;
    ctx.strokeStyle = COL.kerb;
    ctx.stroke();
  }
  // Kerb-stone joints.
  ctx.setLineDash([0.014, 0.46]);
  for (const p of shapes) {
    p();
    ctx.lineWidth = 0.23;
    ctx.strokeStyle = 'rgba(140,146,156,0.45)';
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // 3. Asphalt.
  roadPath();
  ctx.fillStyle = COL.road;
  ctx.fill();
  if (nb > 0) {
    bayPath();
    ctx.fillStyle = COL.bay;
    ctx.fill();
  }
  lanePath();
  ctx.fillStyle = COL.lane;
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  roundRectPath(ctx, road.x0, road.y0, road.x1 - road.x0, road.y1 - road.y0, roadR);
  if (nb > 0) ctx.rect(bays.x0, bays.y0, bays.x1 - bays.x0, bays.y1 - bays.y0 + 0.3);
  ctx.rect(lane.x0, lane.y0, lane.x1 - lane.x0, lane.y1 - lane.y0);
  ctx.clip();
  speckle(ctx, 0.5);
  // Subtle wear in the wheel tracks of the ring road (lighter bands).
  ctx.strokeStyle = 'rgba(255,255,255,0.035)';
  ctx.lineWidth = 0.22;
  for (const off of [-0.27, 0.27]) {
    ctx.beginPath();
    roundRectPath(ctx, L.ring.x0 - off, L.ring.y0 - off, L.ring.x1 - L.ring.x0 + off * 2, L.ring.y1 - L.ring.y0 + off * 2, Math.max(0.1, 0.6 + off));
    ctx.stroke();
  }
  ctx.restore();

  // 4. Lot surface.
  ctx.fillStyle = COL.lot;
  ctx.fillRect(0, 0, L.lotW, L.lotH);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, L.lotW, L.lotH);
  ctx.clip();
  speckle(ctx, 0.4);
  // Faint painted lane grid on integer coordinates.
  ctx.strokeStyle = 'rgba(255,255,255,0.1)';
  ctx.lineWidth = 0.03;
  ctx.setLineDash([0.22, 0.12]);
  ctx.beginPath();
  for (let gx = 1; gx < L.lotW; gx++) {
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, L.lotH);
  }
  for (let gy = 1; gy < L.lotH; gy++) {
    ctx.moveTo(0, gy);
    ctx.lineTo(L.lotW, gy);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  for (let gx = 1; gx < L.lotW; gx++) {
    for (let gy = 1; gy < L.lotH; gy++) {
      ctx.moveTo(gx - 0.08, gy);
      ctx.lineTo(gx + 0.08, gy);
      ctx.moveTo(gx, gy - 0.08);
      ctx.lineTo(gx, gy + 0.08);
    }
  }
  ctx.stroke();
  // A few oil stains for character.
  for (let i = 0; i < Math.round(L.lotW * L.lotH * 0.04); i++) {
    const ox = rng.range(0.5, L.lotW - 0.5);
    const oy = rng.range(0.5, L.lotH - 0.5);
    const or = rng.range(0.12, 0.28);
    const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, or);
    g.addColorStop(0, 'rgba(30,34,42,0.16)');
    g.addColorStop(1, 'rgba(30,34,42,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(ox, oy, or, or * 0.7, rng.next() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  // Lot boundary line.
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.lineWidth = 0.045;
  ctx.strokeRect(0.03, 0.03, L.lotW - 0.06, L.lotH - 0.06);

  // 5. Ring road centre line (follows L.ring, corner radius matches the dispatch path).
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 0.05;
  ctx.setLineDash([0.3, 0.24]);
  ctx.beginPath();
  roundRectPath(ctx, L.ring.x0, L.ring.y0, L.ring.x1 - L.ring.x0, L.ring.y1 - L.ring.y0, 0.6);
  ctx.stroke();
  ctx.setLineDash([]);
  // Edge lines along the outer kerb (not across the bay openings).
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = 0.035;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, w, h);
  if (nb > 0) {
    // Cut out the bay openings (counter-clockwise rect = hole with nonzero rule).
    ctx.moveTo(bays.x0, bays.y1 - 0.3);
    ctx.lineTo(bays.x0, bays.y1 + 0.3);
    ctx.lineTo(bays.x1, bays.y1 + 0.3);
    ctx.lineTo(bays.x1, bays.y1 - 0.3);
    ctx.closePath();
  }
  ctx.clip('evenodd');
  ctx.beginPath();
  roundRectPath(ctx, road.x0 + 0.12, road.y0 + 0.12, road.x1 - road.x0 - 0.24, road.y1 - road.y0 - 0.24, roadR - 0.12);
  ctx.stroke();
  ctx.restore();

  // 6. Bays.
  if (nb > 0) {
    for (let b = 0; b < nb; b++) {
      const bx = L.bayX[b];
      ctx.fillStyle = COL.bayBox;
      ctx.fillRect(bx - L.bayW / 2 + 0.06, L.bayTop + 0.02, L.bayW - 0.12, L.bayBottom - L.bayTop - 0.02);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(bays.x0, bays.y0, bays.x1 - bays.x0, bays.y1 - bays.y0);
    ctx.clip();
    speckle(ctx, 0.3);
    ctx.restore();
    // Separator lines.
    ctx.fillStyle = COL.paint;
    for (let i = 0; i <= nb; i++) {
      const lx = bayL + i * L.bayW;
      ctx.fillRect(lx - 0.028, L.bayTop + 0.02, 0.056, L.bayBottom - L.bayTop - 0.1);
    }
    for (let b = 0; b < nb; b++) {
      const bx = L.bayX[b];
      const half = L.bayW / 2;
      // Yellow stop bar with a "T" at the nose position.
      ctx.fillStyle = COL.yellowPaint;
      ctx.fillRect(bx - half + 0.1, L.bayTop + 0.05, L.bayW - 0.2, 0.06);
      // Short yellow kerb-side ticks either side of the stop bar.
      ctx.fillRect(bx - half + 0.1, L.bayTop + 0.05, 0.05, 0.26);
      ctx.fillRect(bx + half - 0.15, L.bayTop + 0.05, 0.05, 0.26);
      unitText(ctx, 'BUS', bx, L.bayTop + 0.48, 0.2, 'rgba(255,255,255,0.42)', { weight: 800, spacing: 0.04 });
      // Bay number at the entrance (visible below most parked buses).
      const ny = L.bayBottom - 0.52;
      ctx.beginPath();
      ctx.arc(bx, ny, 0.3, 0, Math.PI * 2);
      ctx.lineWidth = 0.04;
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.stroke();
      unitText(ctx, String(b + 1), bx, ny, 0.36, 'rgba(255,255,255,0.9)', { weight: 800 });
    }
  }

  // 7. Departure lane markings.
  if (nb > 0) {
    // Give-way dashes across the bay exits.
    ctx.fillStyle = COL.paint;
    for (let gx = bays.x0 + 0.05; gx < bays.x1 - 0.05; gx += 0.24) {
      ctx.fillRect(gx, L.laneBottom - 0.075, 0.14, 0.05);
    }
  }
  // Double yellow "no stopping" line along the platform edge.
  ctx.fillStyle = COL.yellowPaint;
  ctx.fillRect(x0, L.laneTop + 0.2, w, 0.035);
  ctx.fillRect(x0, L.laneTop + 0.27, w, 0.035);
  // Arrows point toward the nearer side (matches departPath).
  const mid = (L.ring.x0 + L.ring.x1) / 2;
  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  const ay = L.laneY + 0.12;
  const spacing = 1.8;
  for (let k = 0; ; k++) {
    const d = 0.95 + k * spacing;
    if (mid - d < x0 - 1 && mid + d > X1 + 1) break;
    laneArrow(ctx, mid - d, ay, -1, 0.7);
    laneArrow(ctx, mid + d, ay, 1, 0.7);
  }
  // Centre divider dot where the flows split.
  ctx.beginPath();
  ctx.arc(mid, ay, 0.06, 0, Math.PI * 2);
  ctx.fill();

  // 8. Platform (raised paving) with its drop shadow onto the lane.
  {
    const g = ctx.createLinearGradient(0, plat.y1, 0, plat.y1 + 0.18);
    g.addColorStop(0, 'rgba(0,0,0,0.32)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x0, plat.y1, w, 0.18);
    ctx.fillStyle = COL.paving;
    ctx.fillRect(x0, plat.y0, w, plat.y1 - plat.y0);
    // Paving slabs with gentle tone variation.
    const tile = 0.5;
    const top = plat.y0 + 0.12;
    const bot = plat.y1 - 0.26;
    const rows = Math.ceil((bot - top) / tile);
    const startX = Math.floor((x0 - L.minX) / tile) * tile + L.minX - tile;
    for (let r = 0; r < rows; r++) {
      const yy = top + r * tile;
      const hh = Math.min(tile, bot - yy);
      const shift = r % 2 ? tile / 2 : 0;
      for (let xx = startX + shift; xx < X1; xx += tile) {
        const v = rng.next();
        ctx.fillStyle = v < 0.33 ? '#f3ecde' : v < 0.66 ? '#e9e0cf' : '#efe7d8';
        ctx.fillRect(xx + 0.012, yy + 0.012, tile - 0.024, hh - 0.024);
      }
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, plat.y0, w, plat.y1 - plat.y0);
    ctx.clip();
    speckle(ctx, 0.18);
    ctx.restore();
    // Tactile warning strip along the platform edge.
    const ty0 = plat.y1 - 0.25;
    const ty1 = plat.y1 - 0.085;
    ctx.fillStyle = COL.tactile;
    ctx.fillRect(x0, ty0, w, ty1 - ty0);
    const dot = 0.062;
    for (let yy = ty0 + dot / 2 + 0.01; yy < ty1 - 0.01; yy += dot) {
      const off = Math.round((yy - ty0) / dot) % 2 ? dot / 2 : 0;
      for (let xx = x0 + off; xx < X1; xx += dot) {
        ctx.beginPath();
        ctx.arc(xx + 0.006, yy + 0.008, 0.017, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(150,100,0,0.35)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(xx, yy, 0.016, 0, Math.PI * 2);
        ctx.fillStyle = '#ffd95c';
        ctx.fill();
      }
    }
    // Edge stones.
    ctx.fillStyle = '#f8f6f1';
    ctx.fillRect(x0, ty1, w, plat.y1 - ty1);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(x0, plat.y1 - 0.018, w, 0.018);
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    for (let xx = Math.floor(x0); xx < X1; xx += 0.6) ctx.fillRect(xx, ty1, 0.012, plat.y1 - ty1);
    // Back edge: low wall with a hedge behind it.
    ctx.fillStyle = '#c9c2b4';
    ctx.fillRect(x0, plat.y0, w, 0.09);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillRect(x0, plat.y0, w, 0.02);
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(x0, plat.y0 + 0.09, w, 0.04);
  }

  // Hedge just behind the platform.
  {
    const hy = plat.y0 - 0.22;
    ctx.fillStyle = 'rgba(30,60,20,0.25)';
    ctx.fillRect(x0, hy - 0.12, w, 0.34);
    for (let xx = x0 - 0.2; xx < X1 + 0.2; xx += 0.26) {
      const rr = 0.2 + rng.next() * 0.05;
      ctx.beginPath();
      ctx.arc(xx, hy + rng.next() * 0.03, rr, 0, Math.PI * 2);
      ctx.fillStyle = '#3f963f';
      ctx.fill();
    }
    for (let xx = x0 - 0.2; xx < X1 + 0.2; xx += 0.26) {
      ctx.beginPath();
      ctx.arc(xx - 0.04, hy - 0.06 + rng.next() * 0.03, 0.12, 0, Math.PI * 2);
      ctx.fillStyle = '#5db452';
      ctx.fill();
    }
  }

  // 9. Decorations in free space (never over platform, lane, bays, road or lot).
  const forbid: Rect[] = [
    { x0: plat.x0, y0: plat.y0 - 0.45, x1: plat.x1, y1: plat.y1 },
    lane,
    road,
  ];
  if (nb > 0) forbid.push({ x0: bays.x0, y0: bays.y0, x1: bays.x1, y1: bays.y1 });
  const pad = 0.14;
  const forbidPad = forbid.map((q) => ({ x0: q.x0 - pad, y0: q.y0 - pad, x1: q.x1 + pad, y1: q.y1 + pad }));

  // Side areas beside the bays: benches, a lamp, a bin, shrubs.
  const sideAreas: Rect[] = [];
  if (nb > 0) {
    sideAreas.push({ x0: x0, y0: L.bayTop, x1: bays.x0 - 0.15, y1: road.y0 - 0.15 });
    sideAreas.push({ x0: bays.x1 + 0.15, y0: L.bayTop, x1: X1, y1: road.y0 - 0.15 });
  }
  const props: Rect[] = [];
  for (const a of sideAreas) {
    const aw = a.x1 - a.x0;
    const ah = a.y1 - a.y0;
    if (aw < 0.5 || ah < 1) continue;
    const nearX = a.x0 < bays.x0 ? a.x1 - 0.32 : a.x0 + 0.32;
    // Bench facing the bays.
    const benchR: Rect = { x0: nearX - 0.18, y0: a.y0 + 1.05, x1: nearX + 0.18, y1: a.y0 + 1.9 };
    if (rectClear(benchR, forbidPad)) {
      drawBench(ctx, nearX, (benchR.y0 + benchR.y1) / 2, true);
      props.push(benchR);
    }
    const lampY = a.y0 + 0.62;
    if (circleClear(nearX, lampY, 0.2, forbidPad)) {
      drawLamp(ctx, nearX, lampY);
      props.push({ x0: nearX - 0.15, y0: lampY - 0.15, x1: nearX + 0.15, y1: lampY + 0.15 });
    }
    const binY = a.y0 + 2.25;
    if (circleClear(nearX, binY, 0.16, forbidPad)) {
      drawBin(ctx, nearX, binY);
      props.push({ x0: nearX - 0.15, y0: binY - 0.15, x1: nearX + 0.15, y1: binY + 0.15 });
    }
  }
  // Benches on the grass behind the platform hedge.
  for (let bx = L.minX + 1.4; bx < L.maxX - 0.8; bx += 3.6) {
    const by = plat.y0 - 0.9;
    const r: Rect = { x0: bx - 0.42, y0: by - 0.16, x1: bx + 0.42, y1: by + 0.2 };
    if (r.y0 > y0 && rectClear(r, forbidPad)) {
      drawBench(ctx, bx, by, false);
      props.push(r);
    }
  }
  const blocked = [...forbidPad, ...props.map((q) => ({ x0: q.x0 - 0.1, y0: q.y0 - 0.1, x1: q.x1 + 0.1, y1: q.y1 + 0.1 }))];

  // Trees (rejection sampled), then shrubs to fill gaps.
  const trees: Tree[] = [];
  const attempts = Math.ceil(w * h * 3);
  for (let i = 0; i < attempts; i++) {
    const r = rng.range(0.42, 0.78);
    const tx = rng.range(x0 - r * 0.4, X1 + r * 0.4);
    const ty = rng.range(y0 - r * 0.4, Y1 + r * 0.4);
    // The cast shadow must stay off the play area too.
    const sx2 = tx + TREE_SHADOW.dx * r * 0.8;
    const sy2 = ty + TREE_SHADOW.dy * r * 0.8;
    if (!circleClear(sx2, sy2, r * 1.25, blocked)) continue;
    let ok = true;
    for (const t of trees) {
      if (Math.hypot(t.x - tx, t.y - ty) < (t.r + r) * 0.92) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const k = rng.next();
    trees.push({ x: tx, y: ty, r, kind: k < 0.2 ? 'pine' : k < 0.33 ? 'blossom' : 'round', seed: rng.u32() });
    if (trees.length > w * h * 0.08) break;
  }
  const shrubs: { x: number; y: number; r: number; seed: number; fl: boolean }[] = [];
  for (let i = 0; i < attempts; i++) {
    const r = rng.range(0.16, 0.3);
    const tx = rng.range(x0, X1);
    const ty = rng.range(y0, Y1);
    if (!circleClear(tx + r * 0.2, ty + r * 0.25, r * 1.35, blocked)) continue;
    let ok = true;
    for (const t of trees) if (Math.hypot(t.x - tx, t.y - ty) < t.r + r * 0.6) ok = false;
    for (const s of shrubs) if (Math.hypot(s.x - tx, s.y - ty) < (s.r + r) * 1.1) ok = false;
    if (!ok) continue;
    shrubs.push({ x: tx, y: ty, r, seed: rng.u32(), fl: rng.chance(0.45) });
    if (shrubs.length > w * h * 0.06) break;
  }
  for (const s of shrubs) drawShrub(ctx, s.x, s.y, s.r, s.seed, s.fl);
  trees.sort((a, b) => a.y - b.y);
  for (const t of trees) treeShadow(ctx, t);
  for (const t of trees) drawTree(ctx, t);

  // 10. Obstacles in the lot.
  obstacles.forEach((o, i) => drawObstacle(ctx, o, 1000 + i * 17));

  return { canvas, x0, y0, w, h };
}

export type BayState = 'locked' | 'open';

function drawPadlock(ctx: Ctx, cx: number, cy: number, s: number): void {
  // Shadow.
  ctx.beginPath();
  roundRectPath(ctx, cx - s * 0.36 + s * 0.06, cy - s * 0.08 + s * 0.08, s * 0.72, s * 0.56, s * 0.12);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fill();
  // Shackle.
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.22, cy - 0.0);
  ctx.lineTo(cx - s * 0.22, cy - s * 0.2);
  ctx.arc(cx, cy - s * 0.2, s * 0.22, Math.PI, 0);
  ctx.lineTo(cx + s * 0.22, cy);
  ctx.lineWidth = s * 0.14;
  ctx.strokeStyle = '#59606b';
  ctx.stroke();
  ctx.lineWidth = s * 0.08;
  ctx.strokeStyle = '#d7dde5';
  ctx.stroke();
  // Body.
  ctx.beginPath();
  roundRectPath(ctx, cx - s * 0.36, cy - s * 0.08, s * 0.72, s * 0.56, s * 0.12);
  ctx.fillStyle = '#8a5a00';
  ctx.fill();
  ctx.beginPath();
  roundRectPath(ctx, cx - s * 0.33, cy - s * 0.05, s * 0.66, s * 0.5, s * 0.1);
  const g = ctx.createLinearGradient(0, cy - s * 0.05, 0, cy + s * 0.45);
  g.addColorStop(0, '#ffe27a');
  g.addColorStop(1, '#f0a400');
  ctx.fillStyle = g;
  ctx.fill();
  // Keyhole.
  ctx.fillStyle = '#5c3b00';
  ctx.beginPath();
  ctx.arc(cx, cy + s * 0.14, s * 0.07, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.04, cy + s * 0.16);
  ctx.lineTo(cx + s * 0.04, cy + s * 0.16);
  ctx.lineTo(cx + s * 0.055, cy + s * 0.32);
  ctx.lineTo(cx - s * 0.055, cy + s * 0.32);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillRect(cx - s * 0.27, cy - s * 0.01, s * 0.08, s * 0.36);
}

/** Dynamic per-bay overlay drawn every frame in world space (lot units). */
export function drawBayOverlay(ctx: CanvasRenderingContext2D, L: WorldLayout, bay: number, state: BayState, highlight: number, time: number): void {
  const bx = L.bayX[bay];
  if (bx === undefined) return;
  const x = bx - L.bayW / 2 + 0.07;
  const y = L.bayTop + 0.03;
  const w = L.bayW - 0.14;
  const h = L.bayBottom - L.bayTop - 0.1;
  if (state === 'locked') {
    ctx.save();
    ctx.beginPath();
    roundRectPath(ctx, x, y, w, h, 0.1);
    ctx.fillStyle = 'rgba(18,22,32,0.62)';
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 0.09;
    ctx.beginPath();
    for (let s = -w; s < h + w; s += 0.3) {
      ctx.moveTo(x - 0.1, y + s);
      ctx.lineTo(x + w + 0.1, y + s - w - 0.2);
    }
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    roundRectPath(ctx, x, y, w, h, 0.1);
    ctx.setLineDash([0.12, 0.09]);
    ctx.lineWidth = 0.035;
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.stroke();
    ctx.setLineDash([]);
    const s = Math.min(0.78, w * 0.75);
    drawPadlock(ctx, bx, (L.bayTop + L.bayBottom) / 2 - s * 0.12, s);
  }
  if (highlight > 0) {
    const a = Math.min(1, highlight);
    const pulse = 0.65 + 0.35 * Math.sin(time * 6.5);
    ctx.save();
    ctx.lineJoin = 'round';
    for (const [lw, al] of [
      [0.26, 0.12],
      [0.16, 0.25],
    ] as const) {
      ctx.beginPath();
      roundRectPath(ctx, x, y, w, h, 0.1);
      ctx.lineWidth = lw;
      ctx.strokeStyle = withAlpha('#ffd400', al * a * pulse);
      ctx.stroke();
    }
    ctx.beginPath();
    roundRectPath(ctx, x, y, w, h, 0.1);
    ctx.lineWidth = 0.07;
    ctx.strokeStyle = withAlpha(shadeColor('#ffd400', 0.2 * pulse), a);
    ctx.stroke();
    ctx.restore();
  }
}

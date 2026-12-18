/**
 * STUB - to be replaced by the real artwork implementation. Signatures are the contract.
 */
import type { ObstacleDef } from '../core/types';
import type { WorldLayout } from './layout';

export interface EnvironmentImage {
  canvas: HTMLCanvasElement;
  /** World-space rectangle (lot units) the canvas covers. */
  x0: number;
  y0: number;
  w: number;
  h: number;
}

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
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * pxPerUnit);
  canvas.height = Math.ceil(h * pxPerUnit);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(pxPerUnit, pxPerUnit);
  ctx.translate(-x0, -y0);
  ctx.fillStyle = '#5a9e4b';
  ctx.fillRect(x0, y0, w, h);
  ctx.fillStyle = '#555c66';
  ctx.fillRect(L.ring.x0 - 0.6, L.ring.y0 - 0.6, L.ring.x1 - L.ring.x0 + 1.2, L.ring.y1 - L.ring.y0 + 1.2);
  ctx.fillStyle = '#3d434c';
  ctx.fillRect(0, 0, L.lotW, L.lotH);
  ctx.fillStyle = '#d9d2c3';
  ctx.fillRect(L.minX, L.platformTop, L.maxX - L.minX, L.platformBottom - L.platformTop);
  for (const o of obstacles) {
    ctx.fillStyle = '#2d6a2d';
    ctx.fillRect(o.x - o.w / 2, o.y - o.h / 2, o.w, o.h);
  }
  for (let b = 0; b < L.totalBays; b++) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 0.05;
    ctx.strokeRect(L.bayX[b] - L.bayW / 2, L.bayTop, L.bayW, L.bayBottom - L.bayTop);
  }
  return { canvas, x0, y0, w, h };
}

export type BayState = 'locked' | 'open';

/** Dynamic per-bay overlay drawn every frame in world space (lot units). */
export function drawBayOverlay(ctx: CanvasRenderingContext2D, L: WorldLayout, bay: number, state: BayState, highlight: number, time: number): void {
  void time;
  if (state === 'locked') {
    ctx.fillStyle = 'rgba(20,20,30,0.55)';
    ctx.fillRect(L.bayX[bay] - L.bayW / 2, L.bayTop, L.bayW, L.bayBottom - L.bayTop);
  }
  if (highlight > 0) {
    ctx.strokeStyle = `rgba(255,220,0,${highlight})`;
    ctx.lineWidth = 0.08;
    ctx.strokeRect(L.bayX[bay] - L.bayW / 2, L.bayTop, L.bayW, L.bayBottom - L.bayTop);
  }
}

/**
 * STUB - to be replaced by the real artwork implementation. Signatures are the contract.
 *
 * All drawing functions work in LOT UNITS: the caller sets the context transform so that
 * 1 unit = one lot unit, origin wherever appropriate. Vehicle-local functions draw centred
 * on the origin with the nose pointing UP (-y).
 */
import { KIND_SPECS } from '../core/vehicles';
import { PALETTE, MYSTERY_COLORS } from '../core/palette';
import type { ColorId, VehicleKind } from '../core/types';

export type ColorKey = ColorId | 'mystery';

export interface VehicleSprite {
  canvas: HTMLCanvasElement;
  /** Size of the canvas in lot units (draw it at -w/2, -h/2, w, h in vehicle-local space). */
  w: number;
  h: number;
}

export interface OverlayOptions {
  color: ColorKey;
  /** Seats already taken (0..seats). */
  filled: number;
  /** Draw roof seat pips. */
  showPips: boolean;
  /** Remaining clamp count (0 = no clamp drawn). */
  clampLeft: number;
  /** Draw the colour-blind glyph on the roof. */
  symbols: boolean;
  /** Seconds, for subtle animation. */
  time: number;
}

export interface PassengerOptions {
  /** Walk cycle phase in [0,1), or -1 when standing still. */
  walk: number;
  /** Seconds, for idle animation. */
  t: number;
  /** Size multiplier (1 = normal). */
  scale?: number;
  alpha?: number;
  symbols?: boolean;
}

export class SpriteCache {
  private cache = new Map<string, VehicleSprite>();

  /** pxPerUnit = DEVICE pixels per lot unit. */
  vehicle(kind: VehicleKind, color: ColorKey, pxPerUnit: number): VehicleSprite {
    const key = `${kind}|${color}|${pxPerUnit.toFixed(2)}`;
    let s = this.cache.get(key);
    if (!s) {
      const spec = KIND_SPECS[kind];
      const w = spec.width + 0.2;
      const h = spec.length + 0.2;
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(w * pxPerUnit);
      canvas.height = Math.ceil(h * pxPerUnit);
      const ctx = canvas.getContext('2d')!;
      ctx.scale(canvas.width / w, canvas.height / h);
      ctx.translate(w / 2, h / 2);
      const pal = color === 'mystery' ? MYSTERY_COLORS : PALETTE[color];
      ctx.fillStyle = pal.base;
      ctx.fillRect(-spec.width / 2, -spec.length / 2, spec.width, spec.length);
      ctx.fillStyle = '#223';
      ctx.fillRect(-spec.width / 2 + 0.08, -spec.length / 2 + 0.05, spec.width - 0.16, 0.2);
      s = { canvas, w, h };
      this.cache.set(key, s);
    }
    return s;
  }

  clear(): void {
    this.cache.clear();
  }
}

export function drawVehicleShadow(ctx: CanvasRenderingContext2D, kind: VehicleKind): void {
  const spec = KIND_SPECS[kind];
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.fillRect(-spec.width / 2, -spec.length / 2, spec.width, spec.length);
}

export function drawVehicleOverlay(ctx: CanvasRenderingContext2D, kind: VehicleKind, o: OverlayOptions): void {
  const spec = KIND_SPECS[kind];
  if (o.showPips) {
    for (let i = 0; i < spec.seats; i++) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      ctx.fillStyle = i < o.filled ? '#fff' : 'rgba(0,0,0,0.25)';
      ctx.beginPath();
      ctx.arc((col - 0.5) * 0.3, -spec.length / 2 + 0.45 + row * 0.25, 0.08, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (o.clampLeft > 0) {
    ctx.fillStyle = '#ffd400';
    ctx.fillRect(-0.3, -0.3, 0.6, 0.6);
  }
}

export function drawPassenger(ctx: CanvasRenderingContext2D, x: number, y: number, color: ColorId, o: PassengerOptions): void {
  const s = o.scale ?? 1;
  ctx.globalAlpha = o.alpha ?? 1;
  ctx.fillStyle = PALETTE[color].base;
  ctx.beginPath();
  ctx.arc(x, y, 0.15 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

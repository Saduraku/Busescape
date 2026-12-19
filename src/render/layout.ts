/**
 * World layout. Everything is in lot units with the lot at (0,0)-(lotW,lotH), y down.
 *
 *   platformTop ┌──────────────────────────────┐
 *               │  passenger line (snake)      │  platform
 *   laneTop     ├──────────────────────────────┤
 *               │  departure lane  →→→         │
 *   bayTop      ├──┬──┬──┬──┬──┬──┬────────────┤
 *               │B0│B1│B2│B3│B4│L5│ ...        │  bays (nose up)
 *   -road       ├──┴──┴──┴──┴──┴──┴────────────┤
 *               │          top road            │
 *   0           │  ┌────────────────────────┐  │
 *               │r │        LOT             │ r│
 *   lotH        │  └────────────────────────┘  │
 *               │         bottom road          │
 *   lotH+road   └──────────────────────────────┘
 */
import { MAX_VEHICLE_LENGTH } from '../core/vehicles';
import type { Vec } from '../core/geometry';

export const ROAD = 1.15;
export const LANE = 1.0;
export const BAY_DEPTH = MAX_VEHICLE_LENGTH + 0.35;
/** Gap from the top of a bay to the nose of a parked vehicle. */
export const BAY_NOSE_GAP = 0.14;
/** Passenger figures are drawn this much larger than the sprite's base size (reference proportions). */
export const PAX_SCALE = 1.25;
export const PAX_SPACING = 0.52;
export const PAX_ROW_GAP = 0.7;
export const PAX_ROWS = 3;
export const PLATFORM_H = PAX_ROWS * PAX_ROW_GAP + 0.55;

export interface WorldLayout {
  lotW: number;
  lotH: number;
  /** World bounds to fit on screen. */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** Road centreline ring. */
  ring: { x0: number; y0: number; x1: number; y1: number };
  totalBays: number;
  bayW: number;
  /** Centre x of each bay. */
  bayX: number[];
  bayTop: number;
  bayBottom: number;
  laneTop: number;
  laneY: number;
  laneBottom: number;
  platformTop: number;
  platformBottom: number;
  /** Passenger slot positions along the snaking line, front first. */
  slots: Vec[];
  /**
   * Multi-line levels: slots for each of the three lines (left, centre, right), front first.
   * 10 visible per line: a front row of 5 nearest the lane and a back row of 5 behind it.
   */
  lineSlots: Vec[][] | null;
  /** Multi-line: x centre of each line's zone (for the traffic lights / labels). */
  lineX: number[];
}

/** `maxLen` = longest vehicle in the level; bays are only as deep as they need to be. */
export function computeLayout(lotW: number, lotH: number, totalBays: number, maxLen = MAX_VEHICLE_LENGTH, lineCount = 1): WorldLayout {
  const ring = { x0: -ROAD / 2, y0: -ROAD / 2, x1: lotW + ROAD / 2, y1: lotH + ROAD / 2 };
  const usable = ring.x1 - ring.x0 - 0.3;
  const bayW = Math.min(1.3, usable / Math.max(1, totalBays));
  const stripW = bayW * totalBays;
  const startX = (ring.x0 + ring.x1) / 2 - stripW / 2 + bayW / 2;
  const bayX = Array.from({ length: totalBays }, (_, i) => startX + i * bayW);
  const bayBottom = -ROAD;
  const bayTop = bayBottom - Math.min(BAY_DEPTH, maxLen + 0.35);
  const laneBottom = bayTop;
  const laneTop = laneBottom - LANE;
  const platformBottom = laneTop;
  const platformTop = platformBottom - PLATFORM_H;
  const minX = -ROAD - 0.15;
  const maxX = lotW + ROAD + 0.15;

  // Snake: row 0 (nearest the lane) runs left->right starting at the front of the line.
  const slots: Vec[] = [];
  const left = minX + 0.45;
  const right = maxX - 0.45;
  const perRow = Math.max(4, Math.floor((right - left) / PAX_SPACING) + 1);
  for (let r = 0; r < PAX_ROWS; r++) {
    const y = platformBottom - 0.5 - r * PAX_ROW_GAP;
    for (let k = 0; k < perRow; k++) {
      const x = r % 2 === 0 ? left + k * PAX_SPACING : left + (perRow - 1 - k) * PAX_SPACING;
      slots.push({ x, y });
    }
  }

  // Multi-line: three zones side by side, each a little snake of 10 (5 front, 5 back).
  let lineSlots: Vec[][] | null = null;
  const lineX: number[] = [];
  if (lineCount > 1) {
    lineSlots = [];
    const zoneW = (right - left + PAX_SPACING) / lineCount;
    const sp = Math.min(PAX_SPACING, (zoneW - 0.5) / 5);
    for (let l = 0; l < lineCount; l++) {
      const zx0 = left + l * zoneW + (zoneW - sp * 4) / 2 - PAX_SPACING / 2 + 0.2;
      lineX.push(zx0 + sp * 2);
      const pts: Vec[] = [];
      for (let k = 0; k < 10; k++) {
        const r = Math.floor(k / 5);
        const c = k % 5;
        const x = r === 0 ? zx0 + c * sp : zx0 + (4 - c) * sp;
        pts.push({ x, y: platformBottom - 0.5 - r * PAX_ROW_GAP });
      }
      lineSlots.push(pts);
    }
  }
  return {
    lineSlots,
    lineX,
    lotW,
    lotH,
    minX,
    maxX,
    minY: platformTop - 0.1,
    maxY: lotH + ROAD + 0.15,
    ring,
    totalBays,
    bayW,
    bayX,
    bayTop,
    bayBottom,
    laneTop,
    laneY: (laneTop + laneBottom) / 2,
    laneBottom,
    platformTop,
    platformBottom,
    slots,
  };
}

/** Y of a parked vehicle's centre in a bay (nose up, nose near the lane). */
export function parkY(L: WorldLayout, length: number): number {
  return L.bayTop + BAY_NOSE_GAP + length / 2;
}

/** Point where boarding passengers meet the bus (just in front of its nose). */
export function doorPoint(L: WorldLayout, bay: number): Vec {
  return { x: L.bayX[bay] + 0.18, y: L.bayTop + 0.05 };
}

/** Position along the line for a (possibly fractional) slot index. */
export function slotPos(L: WorldLayout, f: number): Vec {
  const s = L.slots;
  if (f <= 0) return s[0];
  const last = s.length - 1;
  if (f >= last) {
    // Beyond the visible line: continue off the end of the top row.
    const a = s[last - 1];
    const b = s[last];
    return { x: b.x + (b.x - a.x) * (f - last), y: b.y };
  }
  const i = Math.floor(f);
  const t = f - i;
  const a = s[i];
  const b = s[i + 1];
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Position for fractional slot f of line l (multi-line) or the single snaking line. */
export function lineSlotPos(L: WorldLayout, line: number, f: number): Vec {
  if (!L.lineSlots) return slotPos(L, f);
  const s = L.lineSlots[line];
  if (f <= 0) return s[0];
  const last = s.length - 1;
  if (f >= last) {
    // Beyond the visible ten: tuck in behind the back row.
    return { x: s[last].x - (f - last) * 0.05, y: s[last].y - Math.min(0.5, (f - last) * 0.05) };
  }
  const i = Math.floor(f);
  const t = f - i;
  return { x: s[i].x + (s[i + 1].x - s[i].x) * t, y: s[i].y + (s[i + 1].y - s[i].y) * t };
}

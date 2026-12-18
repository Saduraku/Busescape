/**
 * Shared data types for Gridlock Depot.
 *
 * Coordinate system ("lot space"): the parking lot spans (0,0) at its top-left
 * corner to (lotW, lotH) at its bottom-right. +x is right, +y is DOWN.
 * One unit is roughly one traffic lane (a bus is ~0.8 units wide).
 *
 * Directions are 8-way compass headings in 45 degree steps, clockwise from north:
 *   0 = N (up), 1 = NE, 2 = E, 3 = SE, 4 = S, 5 = SW, 6 = W, 7 = NW.
 */

/** Index into the colour palette (0..PALETTE.length-1). */
export type ColorId = number;

export type Dir = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** The five bus types. Footprint and capacity live in core/vehicles.ts. */
export type VehicleKind = 'mini' | 'midi' | 'city' | 'double' | 'bendy';

export const VEHICLE_KINDS: readonly VehicleKind[] = ['mini', 'midi', 'city', 'double', 'bendy'];

export interface VehicleDef {
  /** Unique within a level; equals the index into LevelDef.vehicles. */
  id: number;
  kind: VehicleKind;
  color: ColorId;
  /** Centre of the vehicle in lot space. */
  x: number;
  y: number;
  dir: Dir;
  /** Colour is hidden (grey with "?") until nothing blocks the vehicle. */
  mystery?: boolean;
  /** Wheel-clamped: cannot move until this many vehicles have departed the depot. */
  clamp?: number;
}

/** Static, axis-aligned scenery that permanently blocks paths (planters, bollards). */
export interface ObstacleDef {
  kind: 'planter' | 'bollard' | 'barrier';
  /** Centre in lot space. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LevelMeta {
  seed?: number;
  /** 0..1 estimated difficulty (fraction of heuristic playouts that fail). */
  difficulty?: number;
  /** A known-winning tap order (vehicle ids) under instant semantics. */
  solution?: number[];
  /** Short instructional text shown on tutorial levels. */
  tutorial?: string;
  /** Human readable tag such as "hard". */
  tag?: string;
}

export interface LevelDef {
  /** Stable id such as "L001" or "E-12345". */
  id: string;
  lotW: number;
  lotH: number;
  /** Number of boarding bays open at the start. */
  bays: number;
  /** Extra bays that start locked and can be opened with the "+Bay" booster. */
  lockedBays: number;
  /** Number of distinct colours used (palette indices 0..colors-1). */
  colors: number;
  vehicles: VehicleDef[];
  /** Passenger line, front of the line first. */
  queue: ColorId[];
  obstacles?: ObstacleDef[];
  meta?: LevelMeta;
}

/** Compact on-disk form used by the level pack JSON. */
export interface PackedLevel {
  id: string;
  w: number;
  h: number;
  b: number;
  lb: number;
  c: number;
  /** [kindIndex, color, x*4, y*4, dir, flags, clamp]; flags bit0 = mystery. Positions are quarter-unit integers. */
  v: number[][];
  /** Queue as a string of base-36 digits, one per passenger. */
  q: string;
  /** Obstacles: [kindIndex, x*4, y*4, w*4, h*4] */
  o?: number[][];
  m?: LevelMeta;
}

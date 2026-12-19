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

/**
 * Vehicle types. Footprint and capacity live in core/vehicles.ts.
 * 'fire' (fire truck) and 'ambulance' only carry the special firefighter / paramedic
 * passengers. 'bendy' is retired (kept so old data still parses).
 */
export type VehicleKind = 'mini' | 'midi' | 'city' | 'double' | 'bendy' | 'fire' | 'ambulance';

/** Ordinary bus kinds used by generated levels. */
export const VEHICLE_KINDS: readonly VehicleKind[] = ['mini', 'midi', 'city', 'double'];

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
  /** Wheel-clamped: cannot move until this many vehicles have departed the depot. (Retired.) */
  clamp?: number;
  /** This bus carries key `key`: sending it to a bay unlocks the lock bus of the same pair. */
  key?: number;
  /** This bus is locked (and hidden) until the key bus of pair `lock` has left the lot. */
  lock?: number;
  /**
   * Starts inside car park `park` (hidden). x/y/dir give its spot just outside the car park's
   * exit, where it emerges once the vehicles ahead of it in that car park have left.
   */
  park?: number;
}

/** A multi-storey car park: an obstacle holding a stack of hidden vehicles. */
export interface CarParkDef {
  /** Centre and size (axis-aligned footprint) in lot space. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Direction the exit ramp faces (0/2/4/6). */
  dir: Dir;
  /** Vehicle ids inside, in the order they emerge. */
  slots: number[];
}

/**
 * Multi-line levels: three separate lines. 'free': the front of any line may board.
 * 'lights': only the line with the green light boards; after `switchEvery` people the light
 * moves to the next line to the right (wrapping from the rightmost to the leftmost).
 */
export interface LineSetup {
  mode: 'free' | 'lights';
  queues: ColorId[][];
  switchEvery: number;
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

/**
 * Emergency passengers. Once the first of them is within the first TRIGGER_WINDOW places
 * of the line they must all be "freed" (boarded, so their full vehicles leave):
 * firefighters within `seconds` of real time, paramedics within `moves` dispatches.
 * `moves` on fire is the design-time budget the generator/solver guarantee.
 */
export interface SpecialRules {
  fire?: { color: ColorId; seconds: number; moves: number };
  medic?: { color: ColorId; moves: number };
}
// Each contiguous group of emergency passengers (one or more vehicle-loads) has its own
// clock, started when its first member is within the visible window of its line.

/** One of a level's alternative line orderings, with the bus colours that match it. */
export interface LevelVariant {
  /** Logical colour per vehicle id. */
  colors: ColorId[];
  queue: ColorId[];
  /** Multi-line levels: this variant's three lines (queue is then unused/empty). */
  lines?: ColorId[][];
  /** A known winning tap order for this variant. */
  solution: number[];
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
  carParks?: CarParkDef[];
  /** Multi-line setup; when present, `queue` is empty and the lines live here. */
  lines?: LineSetup;
  specials?: SpecialRules;
  /**
   * Alternative (colours, line) pairs for the same lot. Each attempt picks one at random
   * (see levels/play.ts). When present, `vehicles[].color` / `queue` hold variant 0.
   */
  variants?: LevelVariant[];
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
  /**
   * [kindIndex, color, x*4, y*4, dir, flags, clamp, key, lock, park]; flags bit0 = mystery.
   * key/lock/park are -1 when absent (trailing -1s may be omitted). Positions are quarter units.
   */
  v: number[][];
  /** Car parks: [x*4, y*4, w*4, h*4, dir, ...slots]. */
  cp?: number[][];
  /** Multi-line: [mode (0 free, 1 lights), switchEvery, line0, line1, line2] (lines as base-36 strings). */
  ln?: [number, number, string, string, string];
  /** Queue as a string of base-36 digits, one per passenger. */
  q: string;
  /** Obstacles: [kindIndex, x*4, y*4, w*4, h*4] */
  o?: number[][];
  sp?: SpecialRules;
  /** Variants: [colours as base-36 string (one char per vehicle), queue string, solution, lines?]. */
  va?: ([string, string, number[]] | [string, string, number[], string[]])[];
  m?: LevelMeta;
}

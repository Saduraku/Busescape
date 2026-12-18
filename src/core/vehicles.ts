import type { VehicleKind } from './types';

export interface KindSpec {
  kind: VehicleKind;
  /** Display name. */
  name: string;
  /** Passenger capacity. Always even: seats are drawn as 2 columns of roof pips. */
  seats: number;
  /** Footprint in lot units. */
  length: number;
  width: number;
  /** Visual height (drives shadow offset). */
  height: number;
}

export const KIND_SPECS: Record<VehicleKind, KindSpec> = {
  mini: { kind: 'mini', name: 'Minibus', seats: 4, length: 1.45, width: 0.78, height: 0.7 },
  midi: { kind: 'midi', name: 'Midibus', seats: 6, length: 1.9, width: 0.8, height: 0.8 },
  city: { kind: 'city', name: 'City Bus', seats: 8, length: 2.45, width: 0.82, height: 0.85 },
  double: { kind: 'double', name: 'Double-Decker', seats: 10, length: 2.45, width: 0.82, height: 1.35 },
  bendy: { kind: 'bendy', name: 'Bendy Bus', seats: 12, length: 3.2, width: 0.82, height: 0.85 },
};

export const KIND_INDEX: Record<VehicleKind, number> = { mini: 0, midi: 1, city: 2, double: 3, bendy: 4 };
export const KIND_BY_INDEX: VehicleKind[] = ['mini', 'midi', 'city', 'double', 'bendy'];

/** Longest footprint of any kind: bays must be at least this deep. */
export const MAX_VEHICLE_LENGTH = Math.max(...Object.values(KIND_SPECS).map((k) => k.length));

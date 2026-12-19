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
  // Proportions follow the owner's reference screenshot: the car is about 0.6 of a city bus's
  // length and nearly as wide, the 6-seat van/midibus about 0.7. 'mini' is the 4-seat 1980s
  // car (low body, cabin in the middle at about half bus height). The double-decker is 1.5x
  // as tall as the city bus; the midibus about as tall as the city bus.
  mini: { kind: 'mini', name: 'Car', seats: 4, length: 1.6, width: 0.76, height: 0.6 },
  midi: { kind: 'midi', name: 'Midibus', seats: 6, length: 1.85, width: 0.84, height: 0.95 },
  city: { kind: 'city', name: 'City Bus', seats: 8, length: 2.6, width: 0.88, height: 1.0 },
  double: { kind: 'double', name: 'Double-Decker', seats: 12, length: 2.6, width: 0.88, height: 1.5 },
  bendy: { kind: 'bendy', name: 'Bendy Bus', seats: 12, length: 3.2, width: 0.82, height: 1.0 },
  fire: { kind: 'fire', name: 'Fire Engine', seats: 8, length: 2.6, width: 0.9, height: 1.1 },
  ambulance: { kind: 'ambulance', name: 'Ambulance', seats: 6, length: 1.85, width: 0.86, height: 1.05 },
};

export const KIND_INDEX: Record<VehicleKind, number> = { mini: 0, midi: 1, city: 2, double: 3, bendy: 4, fire: 5, ambulance: 6 };
export const KIND_BY_INDEX: VehicleKind[] = ['mini', 'midi', 'city', 'double', 'bendy', 'fire', 'ambulance'];

/** Longest footprint of any kind in use: bays must be at least this deep. */
export const MAX_VEHICLE_LENGTH = Math.max(...Object.values(KIND_SPECS).filter((k) => k.kind !== 'bendy').map((k) => k.length));

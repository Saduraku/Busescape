/** STUB - replaced by the generator/level-pack implementation. Signatures are the contract. */
import type { LevelDef } from '../core/types';

export const LEVEL_COUNT = 1;

const DEMO: LevelDef = {
  id: 'L001',
  lotW: 6,
  lotH: 6,
  bays: 3,
  lockedBays: 2,
  colors: 2,
  vehicles: [
    { id: 0, kind: 'mini', color: 0, x: 1, y: 4, dir: 0 },
    { id: 1, kind: 'mini', color: 1, x: 1.5, y: 1, dir: 2 },
    { id: 2, kind: 'midi', color: 0, x: 5, y: 4, dir: 4 },
  ],
  queue: [1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0],
  meta: { tutorial: 'Tap a bus to send it to a bay.' },
};

/** 1-based level number. */
export function getLevel(n: number): LevelDef {
  void n;
  return DEMO;
}

/** Endless mode level k (0-based count of endless levels cleared) from a random seed. */
export function makeEndlessLevel(k: number, seed: number): LevelDef {
  void k;
  void seed;
  return DEMO;
}

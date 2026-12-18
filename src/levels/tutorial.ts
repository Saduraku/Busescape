/**
 * Hand-made tutorial levels L001-L005. Each teaches one idea (meta.tutorial, one
 * or two short sentences; L1 also explains the roof seat dots and L2 the
 * press-and-hold path preview) and carries a known solution (meta.solution).
 * All lots are 6x7 so the buses are big.
 *
 * Colours: 0 red, 1 blue, 2 green, 3 yellow (palette indices).
 */
import type { LevelDef } from '../core/types';

const R = 0;
const B = 1;
const G = 2;
const Y = 3;
const run = (c: number, k: number): number[] => new Array(k).fill(c);

export const TUTORIAL_LEVELS: readonly LevelDef[] = [
  {
    id: 'L001',
    lotW: 6,
    lotH: 7,
    bays: 3,
    lockedBays: 2,
    colors: 2,
    vehicles: [
      { id: 0, kind: 'mini', color: R, x: 1.5, y: 3.5, dir: 0 },
      { id: 1, kind: 'mini', color: B, x: 3.5, y: 3.5, dir: 0 },
      { id: 2, kind: 'midi', color: R, x: 4.5, y: 4.5, dir: 4 },
    ],
    queue: [...run(R, 4), ...run(B, 4), ...run(R, 6)],
    meta: {
      tutorial: 'Tap a bus to send it to a bay, where passengers of its colour climb aboard. The dots on its roof are its seats.',
      solution: [0, 1, 2],
      difficulty: 0,
    },
  },
  {
    id: 'L002',
    lotW: 6,
    lotH: 7,
    bays: 3,
    lockedBays: 2,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'mini', color: G, x: 4.5, y: 0.5, dir: 6 },
      { id: 1, kind: 'mini', color: B, x: 2.5, y: 2.5, dir: 2 },
      { id: 2, kind: 'midi', color: B, x: 4.5, y: 4.5, dir: 4 },
      { id: 3, kind: 'midi', color: R, x: 2.5, y: 5, dir: 0 },
    ],
    queue: [...run(R, 6), ...run(B, 4), ...run(G, 4), ...run(B, 6)],
    meta: {
      tutorial: 'Buses drive straight ahead, so clear their path first. Press and hold to preview: release sends it, slide off cancels.',
      solution: [1, 3, 0, 2],
      difficulty: 0,
    },
  },
  {
    id: 'L003',
    lotW: 6,
    lotH: 7,
    bays: 2,
    lockedBays: 2,
    colors: 4,
    vehicles: [
      { id: 0, kind: 'midi', color: B, x: 2.5, y: 2.5, dir: 2 },
      { id: 1, kind: 'mini', color: Y, x: 4.5, y: 4.5, dir: 4 },
      { id: 2, kind: 'mini', color: G, x: 2.5, y: 4.75, dir: 0 },
      { id: 3, kind: 'mini', color: R, x: 0.5, y: 5, dir: 0 },
    ],
    queue: [...run(R, 4), ...run(G, 4), ...run(B, 6), ...run(Y, 4)],
    meta: {
      tutorial: 'Bays are limited, so only send a bus out when the line is about to need it.',
      solution: [3, 0, 2, 1],
      difficulty: 0,
    },
  },
  {
    id: 'L004',
    lotW: 6,
    lotH: 7,
    bays: 3,
    lockedBays: 2,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'mini', color: B, x: 2.5, y: 2.5, dir: 2 },
      { id: 1, kind: 'double', color: R, x: 0.5, y: 4.5, dir: 0 },
      { id: 2, kind: 'midi', color: B, x: 4.5, y: 4.5, dir: 4 },
      { id: 3, kind: 'midi', color: G, x: 2.5, y: 5, dir: 0, mystery: true },
    ],
    queue: [...run(R, 10), ...run(B, 4), ...run(G, 6), ...run(B, 6)],
    meta: {
      tutorial: 'Grey mystery buses show their colour once nothing blocks them, and double-deckers seat ten.',
      solution: [1, 0, 3, 2],
      difficulty: 0,
    },
  },
  {
    id: 'L005',
    lotW: 6,
    lotH: 7,
    bays: 3,
    lockedBays: 2,
    colors: 4,
    vehicles: [
      { id: 0, kind: 'midi', color: B, x: 2.5, y: 0.5, dir: 6, clamp: 1 },
      { id: 1, kind: 'city', color: G, x: 3.5, y: 4, dir: 4, clamp: 3 },
      { id: 2, kind: 'midi', color: Y, x: 5.5, y: 5, dir: 0 },
      { id: 3, kind: 'mini', color: R, x: 0.5, y: 5.25, dir: 0 },
    ],
    queue: [...run(R, 4), ...run(B, 6), ...run(Y, 6), ...run(G, 8)],
    meta: {
      tutorial: 'A clamped bus cannot move until the number of buses shown on its clamp have left.',
      solution: [3, 0, 2, 1],
      difficulty: 0,
    },
  },
];

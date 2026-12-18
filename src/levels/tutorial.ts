/**
 * Hand-made tutorial levels L001-L005. Each teaches one idea (meta.tutorial, one
 * or two short sentences; L1 also explains the roof seat dots and L2 how a blocked
 * bus bumps and backs up) and carries a known solution (meta.solution).
 * All lots are 6x6 so the buses are big. L3 (bays are limited) is the campaign's
 * first 3-bay level; the others have the usual 4 (see schedule.baysForLevel).
 *
 * Colours are logical (0, 1, 2: at most the three unlocked on these levels); the game
 * deals them onto the palette at random. Each level has two variants: the same lot
 * with a different colour assignment and line, each with its own solution.
 */
import type { LevelDef, LevelVariant } from '../core/types';

const A = 0;
const B = 1;
const C = 2;

/** Line from [colour, count] runs. */
const line = (...runs: [number, number][]): number[] => runs.flatMap(([c, k]) => new Array<number>(k).fill(c));

const variant = (colors: number[], queue: number[], solution: number[]): LevelVariant => ({ colors, queue, solution });

/** Fills vehicles[].color / queue / meta.solution from variant 0. */
function tutorial(level: Omit<LevelDef, 'queue'> & { variants: LevelVariant[] }): LevelDef {
  const v0 = level.variants[0];
  return {
    ...level,
    vehicles: level.vehicles.map((v, i) => ({ ...v, color: v0.colors[i] })),
    queue: v0.queue.slice(),
    meta: { ...level.meta, solution: v0.solution.slice() },
  };
}

export const TUTORIAL_LEVELS: readonly LevelDef[] = [
  tutorial({
    id: 'L001',
    lotW: 6,
    lotH: 6,
    bays: 4,
    lockedBays: 1,
    colors: 2,
    vehicles: [
      { id: 0, kind: 'mini', color: A, x: 1.5, y: 3, dir: 0 },
      { id: 1, kind: 'mini', color: B, x: 3.5, y: 3, dir: 0 },
      { id: 2, kind: 'midi', color: A, x: 4.5, y: 3.75, dir: 4 },
    ],
    variants: [
      variant([A, B, A], line([A, 4], [B, 4], [A, 6]), [0, 1, 2]),
      variant([B, A, A], line([B, 4], [A, 6], [A, 4]), [0, 2, 1]),
    ],
    meta: {
      tutorial: 'Tap a bus to send it to a bay, where passengers of its colour climb aboard. The dots on its roof are its seats.',
      difficulty: 0,
    },
  }),
  tutorial({
    id: 'L002',
    lotW: 6,
    lotH: 6,
    bays: 4,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'mini', color: C, x: 4.5, y: 0.5, dir: 6 },
      { id: 1, kind: 'mini', color: B, x: 2.5, y: 2, dir: 2 },
      { id: 2, kind: 'midi', color: B, x: 4.5, y: 3.5, dir: 4 },
      { id: 3, kind: 'midi', color: A, x: 2.5, y: 4.5, dir: 0 },
    ],
    variants: [
      variant([C, B, B, A], line([A, 6], [B, 4], [C, 4], [B, 6]), [1, 3, 0, 2]),
      variant([A, C, B, A], line([A, 6], [C, 4], [A, 4], [B, 6]), [1, 3, 0, 2]),
    ],
    meta: {
      tutorial: 'Buses drive straight ahead. A bus with something in its way bumps it and backs up, so clear its path first.',
      difficulty: 0,
    },
  }),
  tutorial({
    id: 'L003',
    lotW: 6,
    lotH: 6,
    bays: 3,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'midi', color: B, x: 2.5, y: 1.5, dir: 2 },
      { id: 1, kind: 'mini', color: A, x: 0.5, y: 4.5, dir: 0 },
      { id: 2, kind: 'mini', color: C, x: 2.5, y: 4.5, dir: 0 },
      { id: 3, kind: 'midi', color: A, x: 4.5, y: 4.25, dir: 4 },
    ],
    variants: [
      variant([B, A, C, A], line([A, 4], [B, 6], [C, 4], [A, 6]), [1, 0, 2, 3]),
      variant([C, B, A, C], line([C, 6], [A, 4], [C, 2], [B, 4], [C, 4]), [3, 0, 2, 1]),
    ],
    meta: {
      tutorial: 'Bays are limited, so only send a bus out when the line is about to need it.',
      difficulty: 0,
    },
  }),
  tutorial({
    id: 'L004',
    lotW: 6,
    lotH: 6,
    bays: 4,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'mini', color: B, x: 2.5, y: 1.5, dir: 2 },
      { id: 1, kind: 'city', color: A, x: 0.5, y: 3.5, dir: 0 },
      { id: 2, kind: 'midi', color: B, x: 4.5, y: 4, dir: 4 },
      { id: 3, kind: 'midi', color: C, x: 2.5, y: 4.5, dir: 0, mystery: true },
    ],
    variants: [
      variant([B, A, B, C], line([A, 8], [B, 4], [C, 6], [B, 6]), [1, 0, 3, 2]),
      variant([C, B, A, A], line([A, 6], [B, 4], [B, 4], [C, 4], [A, 6]), [2, 0, 1, 3]),
    ],
    meta: {
      tutorial: 'Grey mystery buses show their colour once nothing blocks them.',
      difficulty: 0,
    },
  }),
  tutorial({
    id: 'L005',
    lotW: 6,
    lotH: 6,
    bays: 4,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'midi', color: B, x: 2.5, y: 0.5, dir: 6, clamp: 1 },
      { id: 1, kind: 'city', color: C, x: 3.5, y: 3.5, dir: 4, clamp: 3 },
      { id: 2, kind: 'midi', color: C, x: 5.5, y: 4.5, dir: 0 },
      { id: 3, kind: 'mini', color: A, x: 0.5, y: 4.5, dir: 0 },
    ],
    variants: [
      variant([B, C, C, A], line([A, 4], [B, 6], [C, 14]), [3, 0, 2, 1]),
      variant([A, B, C, A], line([C, 6], [A, 4], [A, 6], [B, 8]), [2, 3, 0, 1]),
    ],
    meta: {
      tutorial: 'A clamped bus cannot move until the number of buses shown on its clamp have left.',
      difficulty: 0,
    },
  }),
];

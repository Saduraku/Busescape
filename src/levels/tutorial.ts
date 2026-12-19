/**
 * Hand-made tutorial levels L001-L005 (v3 rules). Each teaches one idea with a one-line
 * meta.tutorial and carries a known solution (meta.solution). Only cars, midibuses and city
 * buses appear; no mechanic shows up before its unlock level (src/unlocks.ts).
 *
 *   L1 tap a bus · L2 a blocked bus bumps and rolls back · L3 only three bays ·
 *   L4 read ahead in the line · L5 a slightly bigger depot.
 *
 * Lots follow lotSizeFor (6x6 for L1-2, 7x7 for L3-5); bays follow baysFor (L3 has 3).
 * Colours are logical (0, 1, 2: the three unlocked on these levels); the game deals them
 * onto the palette at random. Each level has two variants: the same lot with a different
 * colour assignment and line, each with its own solution.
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
  // L1: three free vehicles facing out of the lot.
  tutorial({
    id: 'L001',
    lotW: 6,
    lotH: 6,
    bays: 4,
    lockedBays: 1,
    colors: 2,
    vehicles: [
      { id: 0, kind: 'mini', color: A, x: 1.5, y: 3, dir: 0 },
      { id: 1, kind: 'mini', color: B, x: 3, y: 3, dir: 0 },
      { id: 2, kind: 'midi', color: A, x: 4.5, y: 3.5, dir: 4 },
    ],
    variants: [
      variant([A, B, A], line([A, 4], [B, 4], [A, 6]), [0, 1, 2]),
      variant([B, A, A], line([B, 4], [A, 6], [A, 4]), [0, 2, 1]),
    ],
    meta: { tutorial: 'Tap a bus to send it to a bay, where passengers of its colour climb aboard.', difficulty: 0 },
  }),
  // L2: the city bus is boxed in by the car across its nose.
  tutorial({
    id: 'L002',
    lotW: 6,
    lotH: 6,
    bays: 4,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'city', color: A, x: 3, y: 4, dir: 0 },
      { id: 1, kind: 'mini', color: B, x: 3, y: 1.5, dir: 2 },
      { id: 2, kind: 'midi', color: C, x: 1, y: 3, dir: 4 },
      { id: 3, kind: 'mini', color: C, x: 5, y: 4, dir: 0 },
    ],
    variants: [
      variant([A, B, C, C], line([A, 8], [B, 4], [C, 6], [C, 4]), [1, 0, 2, 3]),
      variant([B, A, A, C], line([C, 4], [B, 4], [A, 2], [B, 4], [A, 8]), [3, 1, 0, 2]),
    ],
    meta: { tutorial: 'Buses only drive forwards. If something is in the way, the bus bumps it and rolls back.', difficulty: 0 },
  }),
  // L3: three bays. The car in the middle is blocked; wasting a bay first loses.
  tutorial({
    id: 'L003',
    lotW: 7,
    lotH: 7,
    bays: 3,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'city', color: A, x: 1, y: 3.5, dir: 0 },
      { id: 1, kind: 'midi', color: B, x: 3.5, y: 1, dir: 2 },
      { id: 2, kind: 'mini', color: C, x: 3.5, y: 3.5, dir: 0 },
      { id: 3, kind: 'midi', color: A, x: 6, y: 4, dir: 4 },
      { id: 4, kind: 'mini', color: B, x: 3.5, y: 6, dir: 6 },
    ],
    variants: [
      variant([A, B, C, A, B], line([C, 4], [B, 6], [A, 8], [A, 6], [B, 4]), [1, 2, 0, 3, 4]),
      variant([B, A, A, C, C], line([C, 6], [A, 4], [A, 6], [B, 8], [C, 4]), [3, 1, 2, 0, 4]),
    ],
    meta: { tutorial: 'Only three bays here, so every bus you send must be one the line needs soon.', difficulty: 0 },
  }),
  // L4: two colours take turns in the line, so both buses need a bay at once.
  tutorial({
    id: 'L004',
    lotW: 7,
    lotH: 7,
    bays: 4,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'mini', color: A, x: 1, y: 1.5, dir: 0 },
      { id: 1, kind: 'city', color: B, x: 1, y: 5, dir: 0 },
      { id: 2, kind: 'midi', color: C, x: 3, y: 3.5, dir: 4 },
      { id: 3, kind: 'city', color: A, x: 5.75, y: 3.25, dir: 0 },
      { id: 4, kind: 'mini', color: B, x: 3, y: 6.25, dir: 2 },
      { id: 5, kind: 'midi', color: C, x: 3, y: 0.75, dir: 2 },
    ],
    variants: [
      variant([A, B, C, A, B, C], line([A, 4], [C, 3], [B, 2], [C, 3], [B, 2], [A, 8], [B, 8], [C, 6]), [0, 5, 4, 3, 1, 2]),
      variant(
        [B, A, A, C, C, B],
        line([B, 4], [C, 8], [A, 3], [C, 2], [A, 3], [C, 2], [A, 2], [A, 6], [B, 6]),
        [0, 3, 1, 4, 2, 5],
      ),
    ],
    meta: { tutorial: 'Read ahead in the line: when two colours take turns, both buses need a bay at once.', difficulty: 0 },
  }),
  // L5: a slightly bigger depot with two buses to dig out.
  tutorial({
    id: 'L005',
    lotW: 7,
    lotH: 7,
    bays: 4,
    lockedBays: 1,
    colors: 3,
    vehicles: [
      { id: 0, kind: 'city', color: B, x: 2.5, y: 0.75, dir: 6 },
      { id: 1, kind: 'midi', color: C, x: 5.5, y: 0.75, dir: 2 },
      { id: 2, kind: 'mini', color: A, x: 1.5, y: 3, dir: 0 },
      { id: 3, kind: 'city', color: A, x: 3.5, y: 3.5, dir: 0 },
      { id: 4, kind: 'midi', color: B, x: 5.5, y: 3, dir: 0 },
      { id: 5, kind: 'city', color: C, x: 2, y: 6.25, dir: 2 },
      { id: 6, kind: 'mini', color: A, x: 5.5, y: 5.75, dir: 4 },
      { id: 7, kind: 'midi', color: C, x: 6.5, y: 3.5, dir: 4 },
    ],
    variants: [
      variant(
        [B, C, A, A, B, C, A, C],
        line([A, 8], [B, 8], [C, 6], [B, 6], [A, 4], [C, 3], [A, 2], [C, 3], [A, 2], [C, 8]),
        [0, 3, 1, 4, 2, 7, 6, 5],
      ),
      variant(
        [A, B, C, B, C, A, B, A],
        line([C, 4], [A, 3], [B, 2], [A, 3], [B, 2], [A, 2], [B, 6], [C, 6], [B, 8], [A, 8], [A, 6]),
        [0, 2, 6, 1, 4, 3, 5, 7],
      ),
    ],
    meta: { tutorial: 'A bigger depot: clear the way to the buses the line wants, and keep a bay spare.', difficulty: 0 },
  }),
];

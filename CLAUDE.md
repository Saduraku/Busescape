# Gridlock Depot: working notes

An original bus-jam puzzle game (TypeScript + Canvas 2D, Android WebView wrapper). The owner's
design log is `docs/DECISIONS.md`. Read its newest entries before changing gameplay.

## Owner's latest overrides

These replace any older numbers you may have been given in a task prompt.

- **Vehicle sizes** live in `src/core/vehicles.ts` (`KIND_SPECS`). Always read them from there and never hard-code them. Current values:

  | Vehicle | Length | Width |
  |---|---|---|
  | car (`mini`) | 1.6 | 0.76 |
  | midibus | 1.85 | 0.84 |
  | city bus | 2.6 | 0.88 |
  | double-decker | 2.6 | 0.88 |
  | fire engine | 2.6 | 0.9 |
  | ambulance | 1.85 | 0.86 |

  The car is about 0.6 of a bus's length and nearly as wide. It is NOT half the bus any more.
- **Unlock levels** live in `src/unlocks.ts` (`UNLOCK`). The progression is gradual:

  | Mechanic | Level |
  |---|---|
  | fire | 12 |
  | ambulance | 24 |
  | mystery | 40 |
  | car parks | 60 |
  | key/lock pairs | 85 |
  | double-deckers (the last mechanic) | 110 |
  | multi-line (free) | 18 |
  | multi-line (traffic lights) | 48 |

  Always use the `UNLOCK` constants.
- **Colours** are sampled from the owner's gallery photos: 14 bus colours, with look-alikes merged and black never dealt. At most 12 are used per level. They unlock gradually (`COLOR_UNLOCK` in `src/core/palette.ts`), from 3 at level 1 to all 14 by level 437.
- **The 4-seat car** is a boxy late-80s five-door hatchback, after the owner's photo:
  - short bonnet and black scuttle panel;
  - tall glasshouse with black frames and B/C pillars;
  - flat roof and a near-vertical hatch;
  - black plastic bumpers, rubbing strips and arch trims;
  - rectangular headlamps with a slatted grille;
  - no badges.

  Its model is built from `KIND_SPECS.mini`.
- **Layout reference:** the owner's reference screenshot is a level-125 board.
  - About 75 vehicles densely packed on a square lot about 5.5 bus-lengths wide, which matches our 15×15 maximum.
  - A mix of axis-aligned and 45° vehicles.
  - Rows and columns of parallel vehicles along the edges, mostly facing OUTWARD, so many first moves are possible, often 15–20 on a big board.
  - Tangled diagonal clusters in the middle.
  - Small gaps between vehicles. Cars, vans and buses are mixed throughout.
- Every vehicle has a white direction arrow on its roof.
- There is no skip-level option and no asterisk marker.
- "misclick!" is a free single-move undo, usable once per attempt.
- Key/lock pairs are numbered 1, 2, … when a level has several.
- Don't commit the owner's reference screenshot (it is someone else's artwork).

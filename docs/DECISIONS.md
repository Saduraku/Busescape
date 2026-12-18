# Decision log

Decisions made while building Gridlock Depot, newest at the bottom.

1. **Originality line.** The target is the gameplay of the Play Store game "Bus Escape: Traffic Jam" (com.abi.busjam.sortpuzzle). Buses move one way along their heading, boarding slots are limited, colour-matched passengers board in line order, and there are shuffle, sort and extra-slot helpers. Mechanics aren't protected, so they're matched. The name ("Gridlock Depot"), all artwork, sounds, UI and every level are original. Its visual identity isn't cloned.
2. **Tech stack.** TypeScript plus Canvas 2D, bundled by esbuild into a classic script, with a tiny Java WebView wrapper for Android. One codebase, testable in Node and Playwright, and the APK is a few hundred KB. It needs no network, ads or AndroidX dependencies.
3. **Instant-semantics rules model.** A tap resolves dispatch, boarding and departures immediately and deterministically. The renderer replays consequences as animation: buses wait until their path is physically clear and enter bays in order; passengers leave the line in order, only once their bus has parked. The solver, generator, undo (replay of the action log) and live game therefore share one rule implementation.
4. **Boarding rule.** The front passenger boards the earliest-dispatched bus of their colour with a free seat. Lose when every open bay is taken and the front passenger matches none, or when nothing left can move (clamps).
5. **Fleet.** Five bus types, all even capacities so seats render as two columns of roof pips: Minibus 4, Midibus 6, City Bus 8, Double-Decker 10 (same footprint as a city bus but taller, with a bigger shadow and upper-deck glazing), Bendy Bus 12 (two sections plus a concertina joint). Special variants: Mystery (colour hidden until unblocked) and Clamped (needs N departures first). This is a superset of the usual 4/6/10 genre sizes.
6. **Eight headings.** Buses face 8 compass directions: diagonals appear from about level 7. Movement uses exact oriented-box sweeps (SAT), not a grid, so diagonal jams look and behave right.
7. **Full line visibility.** The eye button opens a sheet listing every waiting passenger, numbered, with an "Everyone" view and a "Groups" (run-length) view. It also gives per-colour totals with seats available in bays and still in the lot. The button shows the next five colours and the waiting count, and the on-screen line shows about 70 people with a "+N" overflow badge.
8. **Boosters.** Undo, +Bay, Shuffle, Sort, Crane and Hint:
   - Shuffle re-deals colours only among same-capacity lot buses, so seat totals per colour stay valid.
   - Sort moves passengers who have a free seat on a parked bus to the front, and can rescue a jam from the lose screen.
   - Crane is the genre's "VIP": it lifts any bus straight into a bay.
   - Hint is backed by the solver.

   All are free (no ads, no currency); using any of them costs stars (3 stars = none used, 2 = one or two used, 1 = more).
9. **Levels.** 200 campaign levels. 1-5 are hand-made tutorials; 6-200 are generated, filtered to a rising difficulty band measured by heuristic playouts, and each ships with a verified winning solution. There's a harder level every 10th. Endless mode generates fresh depots at runtime with a streak counter.
10. **Generator approach.** Place buses densely (lane-snapped plus diagonals) while keeping the blocker graph acyclic. Pick a removal order, then derive the passenger line by simulating that order with at most `concurrency` bays in use. Solvability is guaranteed by construction and re-verified by replay plus solver.
11. **APK distribution.** GitHub Actions builds on every push and publishes to a rolling `latest-apk` pre-release (the repo is public, so the phone can download it without logging in). Signing uses a deliberately public, committed sideload keystore, so new builds install over old ones. It isn't suitable for a store upload.
12. **"Better than the original" extras.**
   - Press-and-hold a bus to preview its exit path, green if clear and red with the blocker outlined if not. Taps therefore fire on release.
   - Boarding speeds up when a long queue backs up.
   - A date-seeded Daily Depot.
   - Moves and time on the win screen, and one-line tips on the level where each mechanic debuts.
   - A Fleet gallery showing every bus type with its real sprite.
   - Colour-blind symbols, reduced-motion setting, unlimited undo.
13. **No roof arrows.** The windscreen and nose already make heading clear, roofs carry seat pips, and hold-to-preview covers ambiguity.
14. **Bays sized per level.** Bay depth follows the longest bus actually in the level, which buys screen space for the lot on small phones.
15. **CI actions stay on v4 majors.** They work (Node 20 deprecation is only a warning); newer tags couldn't be verified from the sandbox.

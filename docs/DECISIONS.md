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
16. **Endless progress persists.** Endless counts depots cleared and never resets: retries are free, so a breakable streak would be meaningless.
17. **Shuffle is solver-guided.** A blind full re-deal almost always made a winnable level unwinnable (0 of 40 on level 100), so Shuffle now searches colour *swaps* between same-size lot buses. It prefers swaps that hand the front passenger a bus that can leave now, and accepts each swap only if the solver confirms the depot is still winnable (up to 3 swaps, a few ms). If no swap works, it refuses and costs nothing.
18. **Visual bay remap.** The rules free a bay the instant its bus fills, but that bus is still visibly boarding. New buses are sent to a bay that is free *on screen*: least loaded, holding only already-full buses so it can't deadlock. They no longer pile up on bay 1.
19. **Traffic manners.**
   - Buses keep a following distance on the ring road and lane, and wait behind a bus queued for the same bay. They may ghost through any other stall after 0.7 s, which makes animation gridlock impossible.
   - Full buses yield to departing traffic before pulling out.
   - Long buses wait with their nose out of an occupied bay.
   - Buses leaving through the top near their bay change lanes diagonally instead of pirouetting.
   - Animations speed up (up to 2x) when a backlog builds or the outcome is already decided.
20. **Rewind instead of blind undo on a loss.** Losses are usually sealed a few moves earlier. The lose screen offers "Rewind N moves" to the newest position the solver can still win. Hint detects dead positions and offers the same rewind instead of pointing at a bus.
21. **Line truth.** The HUD count and next-five dots follow the rules state. Passengers already holding a seat but still waiting for their bus to park are drawn dimmed with a tick, and a chevron marks the real front of the line. U-turn markers show how the snake reads.
22. **Daily is mid-difficulty and ungated.** About campaign level 80, so you can try every mode at once.
23. **One save slot per mode.** Campaign, Endless and Daily each keep their own in-progress level. Wins are banked the moment the rules say "won", not when the celebration ends.
24. **Long press.** Preview appears after 450 ms. Releasing in place on a green (clear) preview still sends the bus; sliding off cancels.
25. **Tips sit at the top**, over the back of the passenger line, never over the lot. Mechanic tips auto-hide after 9 s.
26. **Every mechanic debuts on a level that actually contains it.** Bendy buses moved off the first boss (L10) to L11. Generated levels reject "hair-thin" blocks, where a path that visibly clears a bus would count as blocked or the reverse.
27. **Vehicle body model (measured).** Exiting the lot, a bus pivots on its centre: across all 200 levels' solutions this clipped still-parked buses in 791 dispatches, against 914 for a front-and-rear "trailing axle" model. Out on the road it cross-fades to the trailing model, which keeps tails inside their own bay on entry and departure. Start and end poses are eased so there is never a snap.
28. **Second review round.** A second full review with adversarial verification runs on the post-fix code ("loop until dry").
29. **Exit overshoot 0.25.** Buses roll 0.25 units past the ring-road centre line before turning. Measured over every solution dispatch, this cut clipping of parked buses by about 23% (total depth 234 to 179), while keeping the body essentially inside the kerbs. 0.35 clipped less but overran the kerb.
30. **Four depot worlds.** Parkside (1-50, spring), Harvest (51-100, autumn leaves), Frostgate (101-150, snow) and Midnight (151-200, lit lamps). Endless rotates through them per depot and Daily picks one by date. Each world has its own level-select section with a per-world star count. The HUD title sits on a translucent pill so it reads on snow.
31. **Round-2 review fixes.**
   - Two-thumb input tracks each finger separately.
   - Tip banners persist all level, in reserved space.
   - Campaign progress is saved per level (up to the 6 most recent).
   - Saves carry a level fingerprint and are dropped if their moves no longer replay.
   - The Crane rescues clamp gridlocks.
   - The Android build mirrors the save into SharedPreferences (newest revision wins).
   - The passenger line re-flows at least as fast as people board.
   - Undo/Rewind keeps parked buses in their visible bays.
   - Hold-preview shows a "release = go · slide off = cancel" caption.
   - Tapping the passenger platform opens the full line.
   - The HUD dots honour colour symbols; chips say "seats".
   - The Daily tag reads like "18 Dec".
32. **Smarter pull-outs (measured).** Each dispatch builds the route both ways round the ring and takes the one whose pull-out sweeps least over still-parked buses, with distance only as a tie-break. Over every solution dispatch in the campaign this cut pull-out clipping by about 68% (total depth 186 to 60, incidents 677 to 274). Waiting buses keep both front corners out of an occupied bay, and the trailing-axle wheelbase is 65% of the body.

## v2 redesign (owner's brief)

33. **Bays per level.** 4 on most levels; about 2% (spread evenly) start with 5; about 2% start with 3 (my reading of "some less"; never on x0/x5 levels). Every level shows one locked spare bay.
34. **Extra bay offer.** After every 20th failed attempt (a loss, or a restart/exit after at least one move) the game offers the spare bay for that level. Once accepted it stays for every later attempt and is never offered again; beating the level that way marks it with * in level select and costs its "no extra bay" star.
35. **Two stars.** ★ no boosters, ★ no extra bay. The +Bay booster is gone. The remaining boosters are Shuffle, Sort, Crane and Hint.
36. **No undo, rewind or save states.** Leaving a level abandons the attempt; Retry starts a fresh attempt.
37. **No hold-to-preview, no blocker outline.** Whether a bus can leave is part of the puzzle: it drives until it hits something, then rolls back (the bus it hit still shakes).
38. **Colour-blind symbols removed.**
39. **Fleet v2.** 4 / 6 / 8 seaters, with the 8 twice the length of the 4. The Double-Decker carries 12 on the 8's footprint and appears from L120. The bendy bus is retired.
40. **Emergency vehicles.** Ambulances (6 paramedics, from about L40) and fire engines (8 firefighters, from about L60), each in roughly a third of later levels. Their passengers sit in at most 3 runs, separated by a run of a single ordinary colour. The clock starts when the first of them is within the first 20 waiting places. Paramedics must all be away within a move budget (5–6 dispatches; bumps don't count, crane lifts do). Firefighters have 20 real seconds, counted from when one visibly reaches the first 20 places and paused with the game. The generator guarantees a move budget for both, so they're always solvable.
41. **Two line variants per level + random colour deal.** Each attempt picks one of the level's two (colours, line, solution) variants at random. It then deals the logical colours onto the palette unlocked at that level, also at random. This is visual only, and the rules see the same puzzle. Palette: red/blue/green from L1, yellow L8, orange L15, cyan L20, then purple/pink/brown/lime at seeded-random levels (48/74/123/182).
42. **Backgrounds change every 10 levels**, cycling through the unlocked themes. New themes join the rotation: Seaside at L101, Downtown at L201, Blossom at L301. Level select groups levels in blocks of 10 under the background's name.
43. **Deferred to the level-gen phase:** 600+ static, pattern-shaped levels on square lots that grow so late buses are tiny; 5-mod-10 levels with a deliberately narrow set of solutions; 0-mod-10 levels with a unique or near-unique solution.
44. **Flush taps shudder.** If a tapped bus is already within 0.15 units of whatever blocks it, it doesn't roll at all. It gives a short in-place shudder (tiny back-off plus twist, about 0.34 s), the blocker shakes slightly, and there's a lighter buzz. Buses with room still roll up to the obstacle and back.

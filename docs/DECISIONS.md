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

## v3 (owner's third brief)

45. **Three stars.** ★ for clearing, ★ for no boosters, ★ for not needing the extra bay. A level beaten with the extra bay is marked * and caps at 2 stars. This supersedes #35.
46. **Skip after 50 fails.** Once a campaign level that hasn't been beaten has 50 failed attempts, the lose screen and pause menu offer "Skip this level". It records 1 star and unlocks the next level. Beating it properly later replaces the score.
47. **Emergency spacing.** Every emergency group (one or more full vehicle-loads: 8 firefighters or 6 paramedics) is separated from every other emergency group, of either kind, by at least 20 ordinary passengers. The validator enforces this. Each group has its own clock: fire is 20 s from when its first member is visibly within the front 20 (or within the visible 10 on multi-line levels), and paramedic groups count moves. This supersedes the "at most 3 runs, one colour apart" part of #40.
48. **Unlock order.**

    | Mechanic | Level |
    |---|---|
    | Firefighters | 12 |
    | Paramedics | 24 |
    | Mystery buses | 40 |
    | Car parks | 60 |
    | Key/padlock pairs | 85 |
    | Double-deckers | 120 (now 110, see #63) |
    | Multi-line (free) | 18 |
    | Multi-line (traffic lights) | 48 |

    The Fleet screen and the how-to text only list what you've reached.
49. **Mystery buses** are cars, midibuses or city buses (4/6/8), never specials or double-deckers.
50. **Key/padlock pairs.**
    - A key bus carries a gold key badge.
    - Its partner is a mystery bus with a padlock badge with the same pair mark. It can't be driven while locked: a tap wiggles it and pulses the key bus.
    - When the key bus reaches a bay, both badges vanish and the padlocked bus reveals its colour at once, whatever is in front of it.
51. **Car parks.**
    - A multi-storey exit ramp rises out of the lot surface and holds an ordered stack of buses.
    - Their colours (and sizes) are hidden.
    - Whenever the space just outside the exit is free, the next bus drives out and waits there as a normal bus, revealed by the usual mystery rule.
    - The ramp shows how many are left.
52. **Palette up to 12.**
    - Colours and unlock levels: red/green/blue L1, yellow L8, orange L15, cyan L20, purple L36, pink L63, brown L95, lime L149, white L218, black L292.
    - On high-colour levels the late colours are rare, one or two buses each, and the generator buries those buses in the middle of the pack.
53. **2.5D camera.**
    - The ground is tilted 24° away from the viewer. A bus facing down the screen shows its front bumper and windscreen; side-on buses show a side; diagonals sit between top-down and isometric.
    - Heights: the double-decker is 1.5× the city bus, the midibus about the same as the city bus, and the car is a low 80s-style hatchback with a separate cabin.
    - Everything with height is drawn back to front.
    - Taps hit-test the projected hull.
54. **Fire engine is blood red** (#8a0000-ish body) so it never reads as an ordinary red bus.
55. **Level sizes.** The square lot grows quickly:

    | Levels | Lot size |
    |---|---|
    | 1–2 | 6×6 |
    | 3–5 | 7×7 |
    | 6 | 8×8 |
    | 30+ | 15×15 (maximum) |

    Layouts come from a library of patterns (spiral, flower, rings, chevrons, lattices, mirrored and rotated forms…). Most levels open with many legal first moves rather than a single gate.
56. **Multi-line levels (about 1 in 10, from L18).** Three lines with 10 people visible in each.
    - **Free:** anyone at the front of any line may board. Lines are served left to right when several can board.
    - **Traffic lights (from L48):** only the green line boards. The light moves one line right after every 10 passengers boarded from it, or when that line empties, wrapping from rightmost to leftmost.
    - The HUD preview shows the green line's next five (lights) or each line's front (free). The full-line sheet lists the lines separately.
57. **Backgrounds are a surprise.** Level select shows "Levels 1–10" etc. with no theme names or accent colours, and the pause menu no longer names the place.
58. **Difficulty.** Levels keep getting harder to the end (tight bays, rare colours buried, long dependency chains, emergencies close together in solution order) but every level is solver-verified winnable in both of its variants.
59. **"misclick!" (single-move undo, owner's request).**
    - It's the first tool in the bottom bar, with the undo icon. It takes back the last move (a tap or crane lift, plus anything after it) by replaying the attempt up to just before that move.
    - It can be used **once per attempt**, and that includes the move that lost the level (it's offered on the lose screen, except after a fire time-out, and then the failed attempt isn't counted).
    - It's a feature, not a booster: it costs no star.
    - Fire clocks that were already running keep their elapsed time.
60. **No skip, no asterisk (owner's correction).** Boosters exist, so there is no skip-after-50-fails option (#46 withdrawn). Level select shows no * marker: needing the extra bay already costs a star (3 → max 2), which is the marker. Stars stay at 3: clearing, no boosters, no extra bay.
61. **Numbered key/lock pairs.** When a level has more than one key/padlock pair, the key badge and the padlock badge of each pair carry the same number (1, 2, …). With a single pair the badges are unnumbered.
62. **Proportions from the owner's reference screenshot** (a level-125 board from the genre). This supersedes "the 8 is twice the length of the 4" (#39).

    | Vehicle | Length | Width |
    |---|---|---|
    | Car | 1.6 | 0.76 |
    | Midibus / ambulance | 1.85 | 0.84–0.86 |
    | City bus / double-decker / fire engine | 2.6 | 0.88–0.9 |

    - The car is about 0.6 of a bus's length and nearly as wide.
    - The camera tilt stays at 24°, which matches the reference (fronts visible on down-facing vehicles).
    - Big boards look like the reference: about 75 vehicles, outward-facing rows along the edges (many legal first moves), tangled diagonals in the middle.
    - The screenshot is only a reference. Nothing from it is copied into the game.
63. **Double-decker at level 110 (owner's correction).** The gradual unlock scale stays as in #48 and #52: firefighters 12, multi-line free 18, paramedics 24, mystery 40, multi-line lights 48, car parks 60, key pairs 85. Colours still unlock gradually to about L300. Only the double-decker moves, to level 110, where it is the last mechanic to appear.
64. **Roof arrows.** Every vehicle carries a white arrow on its roof pointing the way it drives, as in the reference. Seat pips only show once a vehicle is in a bay and boarding.
65. **Review-driven rule clarifications (v3 rounds 1–2).**
    - A bus that comes out of a car park follows the mystery rule: hidden until its way out is clear.
    - A padlocked bus always shows its colour the moment it unlocks.
    - Sort hands out seats in boarding order (in traffic-light mode the green line first) and never splits or merges emergency groups, so each group keeps its own clock.
    - The firefighters' 20 s is real time, paused with the game.
    - On three-line depots all 10 visible passengers of a line are drawn, with "+N" beside the zone.
66. **Extra-bay offer timing.** The offer comes when you start your next attempt on a level after every 20 failed attempts: losses, plus restarts or exits after a move, each attempt counted once. Declining waits another 20. A loss revived with Sort or the Crane still counts. Undoing the losing move with misclick! un-counts it.
67. **Endless and Daily respect your progress.** They never show a vehicle type, mechanic or colour you haven't reached in the campaign.
68. **Gallery palette (owner's photos).** Each panel colour is a median patch sampled from the owner's nine photos of painted glass panels, from well-lit areas.
    - Panels that look alike are merged into one bus colour (CIEDE2000 ≤ 12):
      - the two pinks;
      - cyan and teal;
      - lemon and golden yellow;
      - orange and red-orange;
      - brown and burgundy;
      - gold and amber;
      - navy and black.
    - Black is never used. That leaves 14 bus colours: red, orange, amber, yellow, light green, green, turquoise, blue, indigo, purple, pink, brown, copper and white. Every pair is at least 12.7 apart (closest: orange and copper).
    - A level uses at most 12. The pool they are dealt from grows:

      | Pool size | Level |
      |---|---|
      | 3 | 1 |
      | 6 | 20 |
      | 11 | 218 |
      | 12 | 267 |
      | 13 | 332 |
      | All 14 | 437 |

    - Each attempt deals at random from the pool, preferring the most distinct shades. Colours stay purely visual.
69. **How the 600-level pack was built.**
    - Each level is the first candidate that passes all of these:
      - validates with both variants;
      - contains its debut mechanic and nothing early;
      - its colours are unlocked;
      - its difficulty is inside a band rising from 0.13 (L6–50) to about 0.8 (L551–600);
      - the solver confirms both variants.
    - Tight (x5) and boss (x0) levels get extra headroom (+0.14 / +0.18). Their lines are hill-climbed to leave fewer spare bays before each tap. That cut the freedom per vehicle from 0.23 (ordinary) to about 0.09, and about a quarter of their steps are forced (3% on ordinary levels).
    - A strictly unique tap order wasn't reachable on 15×15 lots with four bays: winning orders are still counted in the thousands, because many vehicles are interchangeable. So "unique or semi-unique" is met as "most constrained candidate found".
    - Ten three-line "free" levels sit slightly above their band.
70. **The car follows the owner's photo.** The 4-seater is a generic boxy late-80s five-door hatchback, with no make, badge or lettering copied.
    - **Body and glass:** a short sloping bonnet with a black scuttle panel; a tall glasshouse with black window frames and B and C pillars; a flat roof running almost to the back; a near-vertical hatch with a wiper and tall corner tail lamps.
    - **Trim:** black plastic wrap-round bumpers (number plate set into the front one), a wide black rubbing strip, black arch trims and sill, silver wheels, amber side repeaters and a roof aerial stub.
    - **Front:** big rectangular headlamps with a body-coloured slatted grille between them.
    - **Size fix:** its 3D model now takes its size from `KIND_SPECS.mini` (1.6 × 0.76). It had kept the old 1.3 length after the resize.

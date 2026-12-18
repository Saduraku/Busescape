# Gridlock Depot

An original, offline puzzle game about a jammed bus depot, built as a web game (TypeScript + Canvas 2D) and packaged as an Android APK. No ads, no accounts, no network, no tracking.

<p align="center">
  <img src="docs/screenshots/05-midgame-L60.jpg" width="200" alt="Mid-game">
  <img src="docs/screenshots/07-full-line-everyone.jpg" width="200" alt="Full line view">
  <img src="docs/screenshots/03-fleet.jpg" width="200" alt="The fleet">
  <img src="docs/screenshots/01-home.jpg" width="200" alt="Home">
</p>

More in [docs/screenshots](docs/screenshots).

## How it plays

- The lot is packed with buses facing in eight directions. **Tap a bus** and it drives straight ahead. It only gets out if nothing is in its way; otherwise it bumps and rolls back.
- A bus that gets out drives round the ring road into a free **boarding bay**.
- **The line** of passengers boards in order. The person at the front gets on the earliest-arrived bus of their colour that still has a seat. Full buses leave and free their bay.
- If every bay is taken and the next passenger has no bus to board, the depot jams and you lose.
- **Full line view:** the eye button (top right) opens a sheet with *every* waiting passenger, including those off-screen. It has two modes: *Everyone* (one figure per passenger, numbered) and *Groups* (runs of the same colour with counts). It also shows a per-colour total with the seats available in bays and still in the lot. The button shows a preview of the next five colours.

### The fleet

| Type | Seats | Footprint |
|---|---|---|
| Minibus | 4 | 1.45 units |
| Midibus | 6 | 1.9 |
| City Bus | 8 | 2.45 |
| Double-Decker | 10 | 2.45 (taller, bigger shadow, upper-deck glazing) |
| Bendy Bus | 12 | 3.2 (two sections, concertina joint) |

Special variants:
- **Mystery bus:** grey with a "?". Its colour is revealed once nothing blocks its exit.
- **Clamped bus:** wheel clamp with a counter. It can't move until that many buses have left the depot.

Boosters are free but cost stars (clearing a level with no boosters gives 3 stars):

- **Undo**, unlimited.
- **+Bay** opens one of the locked bays.
- **Shuffle** swaps colours between same-size lot buses, only in ways the solver confirms still win.
- **Sort** pulls passengers who have a seat on a parked bus to the front of the line.
- **Crane** lifts any bus straight into a bay.
- **Hint** is solver-backed and offers a rewind when the position is already lost.

When you lose, **Rewind** takes you back to the newest position that can still be won.

Press and hold a bus to preview its way out: green if clear, red with the blocking bus outlined if not.

### Modes

- **Campaign:** 200 levels. Levels 1-5 are hand-made tutorials; 6-200 come from the generator and are filtered to a rising difficulty band, with a harder "boss" level every 10th.
- **Endless:** freshly generated depots with a persistent "cleared" counter.
- **Daily depot:** one date-seeded puzzle per day.

## Development

```bash
npm install
npm run dev        # http://localhost:8080 with live rebuild
npm test           # vitest: rules, solver, generator, level pack
npm run typecheck
npm run build      # dist/ (classic IIFE bundle, loadable from file://)
npm run levels     # regenerate src/levels/pack.json
```

### Architecture

- `src/core/` holds the rules. `model.ts` is the authoritative `GameModel`. It uses **instant semantics**: a tap resolves dispatch, boarding and departures at once, deterministically. The solver, generator, undo (a replay of the action log) and the live game all run on the same code.
- `src/render/scene.ts` plays the model's events back as animation. Buses wait until their path is physically clear and enter bays in assignment order. Passengers leave the line in order, and only once their bus has parked.
- `src/render/sprites.ts` and `environment.ts` hold the original vector artwork, pre-rendered to offscreen canvases.
- `src/gen/` has the level generator (it builds a solution first, then derives the line from it), the DFS solver with memoisation, the difficulty estimator (heuristic playouts) and the difficulty schedule.
- `src/ui/` is the DOM UI: HUD, full-line sheet, dialogs and screens.
- `android/` is a minimal Java WebView wrapper (no AndroidX). See [docs/ANDROID.md](docs/ANDROID.md).

## Android APK

GitHub Actions (`.github/workflows/android.yml`) runs the tests, builds the web bundle and assembles a signed APK on every push. Each successful push build is published to the rolling **`latest-apk`** pre-release on the repository's Releases page. Download it on your phone and install it, allowing installs from your browser if Android asks. Details are in [docs/ANDROID.md](docs/ANDROID.md).

## Originality

All code, artwork (Canvas vector drawing), sounds (WebAudio synthesis), names and levels are original to this project. The game uses common genre mechanics (sliding-vehicle escape plus colour matching). It doesn't reproduce any commercial game's name, art, characters, audio or levels.

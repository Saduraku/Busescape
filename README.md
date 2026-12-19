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

- The lot is a square packed with vehicles in eight directions, laid out in patterns (spirals, flowers, rings, lattices…). **Tap a vehicle** and it drives straight ahead. If nothing is in its way it gets out; otherwise it rolls up to whatever it hits and reverses back. A vehicle already flush against another just shudders. You can't preview whether a tap will work.
- A vehicle that gets out drives round the ring road into a free **boarding bay**. Most levels have 4 bays, a few have 3 or 5.
- **The line** boards in order: the person at the front gets on the earliest-arrived vehicle of their colour that still has a seat. Full vehicles leave and free their bay.
- If every bay is taken and the next passenger has nothing to board, the depot jams and you lose.
- **Full line view:** the eye button (top right), or tapping the platform, opens a sheet with *every* waiting passenger, including those off-screen. It has two modes: *Everyone* (numbered figures) and *Groups* (runs with counts). It also shows per-colour totals against the seats in bays and in the lot. The button previews the next five colours.
- **Multi-line depots** (about 1 in 10 levels) have three lines with 10 visible in each:
  - *Free:* anyone at the front of any line may board.
  - *Traffic lights:* only the green line boards, and the light steps one line right every 10 passengers.

### Stars and help

- ★ for clearing, ★ for using no boosters, ★ for not needing the extra bay.
- After every 20 failed attempts the game offers one extra bay for that level; clearing it that way caps it at 2 stars.
- There is no rewind or save state. **misclick!** takes back your last move once per attempt (even the move that lost), at no star cost. Leaving a level abandons the attempt.
- Boosters: **Shuffle** (solver-checked colour swaps), **Sort** (seated passengers to the front), **Crane** (lift any vehicle into a bay) and **Hint**.

### The fleet and mechanics (in unlock order)

| Vehicle / mechanic | Seats | From level |
|---|---|---|
| Car (boxy 80s hatchback) | 4 | 1 |
| Midibus | 6 | 1 |
| City Bus (twice the car's length) | 8 | 1 |
| Fire Engine (blood red): firefighters must all be away within 20 s of reaching the first 20 places | 8 | 12 |
| Ambulance: paramedics must all be away within a few moves of reaching the first 20 | 6 | 24 |
| Mystery vehicles (car, midi or city): colour hidden until the way out is clear | 4/6/8 | 40 |
| Multi-storey car parks: hidden vehicles drive out one at a time | – | 60 |
| Key & padlock pairs (numbered 1, 2… when a level has several): the padlocked mystery bus unlocks when its key bus reaches a bay | – | 85 |
| Double-Decker (city footprint, 1.5× tall) | 12 | 110 |

Emergency groups are always at least 20 ordinary passengers apart. The bus colours are sampled from a gallery of painted glass panels: 14 distinct shades with look-alikes merged and no black. A level uses at most 12, dealt at random per attempt from a pool that grows from 3 colours at level 1 to all 14 by level 437. On 12-colour levels the rare colours are one or two vehicles buried mid-pack.

### Modes

- **Campaign:** 600 static levels. Every one is solver-verified winnable in both of its line variants. Each attempt picks one variant at random and deals the colours randomly (visual only). Levels ending in 5 have a narrow range of solutions, and levels ending in 0 a unique or near-unique one. The background changes every 10 levels (a surprise: level select doesn't name it).
- **Endless:** freshly generated depots with a persistent "cleared" counter.
- **Daily depot:** one date-seeded puzzle per day.

The camera looks down at a tilt (about 24° off vertical). A vehicle facing down the screen shows its front bumper, and taller vehicles stand taller.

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

- `src/core/` holds the rules. `model.ts` is the authoritative `GameModel`. It uses **instant semantics**: a tap resolves dispatch, boarding and departures at once, deterministically. The solver, generator and the live game all run on the same code.
- `src/render/scene.ts` plays the model's events back as animation. Buses wait until their path is physically clear and enter bays in assignment order. Passengers leave the line in order, and only once their bus has parked.
- `src/render/sprites.ts` and `environment.ts` hold the original vector artwork, pre-rendered to offscreen canvases.
- `src/gen/` has the level generator (it builds a solution first, then derives the line from it), the DFS solver with memoisation, the difficulty estimator (heuristic playouts) and the difficulty schedule.
- `src/ui/` is the DOM UI: HUD, full-line sheet, dialogs and screens.
- `android/` is a minimal Java WebView wrapper (no AndroidX). See [docs/ANDROID.md](docs/ANDROID.md).

## Android APK

GitHub Actions (`.github/workflows/android.yml`) runs the tests, builds the web bundle and assembles a signed APK on every push. Each successful push build is published to the rolling **`latest-apk`** pre-release on the repository's Releases page. Download it on your phone and install it, allowing installs from your browser if Android asks. Details are in [docs/ANDROID.md](docs/ANDROID.md).

## Originality

All code, artwork (Canvas vector drawing), sounds (WebAudio synthesis), names and levels are original to this project. The game uses common genre mechanics (sliding-vehicle escape plus colour matching). It doesn't reproduce any commercial game's name, art, characters, audio or levels.

import { GameModel, ST_BAY, ST_LOT, type LostReason } from './core/model';
import type { LevelDef } from './core/types';
import { FIRE_COLOR, MEDIC_COLOR, NORMAL_COLORS, PALETTE } from './core/palette';
import { GameScene, type SceneHooks, type SfxName } from './render/scene';
import type { ThemeId } from './render/environment';
import { getLevel, LEVEL_COUNT, makeEndlessLevel } from './levels/index';
import { preparePlay } from './levels/play';
import { hint, solve } from './gen/solver';
import { mechanicIntro } from './gen/schedule';
import { Sfx, vibrate } from './audio/sfx';
import { loadSave, writeSave, defaultSave, type SaveData, type Settings } from './storage';
import { h } from './ui/dom';
import { hashSeed } from './core/rng';
import { themeForLevel, themeForProgress } from './themes';
import { Dialog, Hud, LineSheet, Toast, type LineState } from './ui/components';
import { FleetScreen, HomeScreen, LevelsScreen, SettingsScreen, type LevelInfo } from './ui/screens';

type Screen = 'home' | 'levels' | 'settings' | 'fleet' | 'game';
type Mode = 'campaign' | 'endless' | 'daily';

interface Boosters {
  hint: number;
  shuffle: number;
  sort: number;
  crane: number;
  misclick: number;
}

const NO_BOOSTERS = (): Boosters => ({ hint: 0, shuffle: 0, sort: 0, crane: 0, misclick: 0 });

/** An extra bus bay is offered after every this-many failed attempts (until accepted once). */
const FAILS_PER_OFFER = 20;

declare global {
  interface Window {
    gdBack?: () => boolean;
    gdPause?: () => void;
    gdResume?: () => void;
    gd?: App;
  }
}

class App {
  private save: SaveData = loadSave();
  private sfx = new Sfx();
  private canvas: HTMLCanvasElement;
  private ui: HTMLElement;
  private scene: GameScene | null = null;
  private screen: Screen = 'home';
  private prevScreen: Screen = 'home';
  private mode: Mode = 'campaign';
  private dailyKey = '';
  private levelNum = 1;
  private endlessK = 0;
  private endlessSeed = 0;
  /** The level as stored (all variants). */
  private source: LevelDef | null = null;
  /** This attempt's presentation: chosen variant + colour deal. */
  private level: LevelDef | null = null;
  private boosters: Boosters = NO_BOOSTERS();
  private craneMode = false;
  /** Seconds of active play on this attempt (excludes pauses and time in the background). */
  private elapsed = 0;
  /** Game-clock second when the firefighters' 20 s started (null = not started). */
  private fireStarts: (number | undefined)[] = [];
  /** "misclick!" (single-move undo) has been used this attempt. */
  private misclickUsed = false;
  /** misclick! can't reach back past this action index (a crane rescue from a gridlock). */
  private misclickFloor = 0;
  /** This attempt has already been counted as a failed attempt. */
  private failCounted = false;
  /** A loss in this attempt was revived (Sort / Crane): its fail stays counted for good. */
  private failFinal = false;
  /** Fire clocks of groups that were freed: seconds they had used (restored by misclick!). */
  private fireUsed: (number | undefined)[] = [];
  private lastVisLight = -1;
  /** Re-shows the lose screen (after the crane is cancelled from it). */
  private reshowLose: (() => void) | null = null;
  private winRecorded = false;
  private winStars = 0;
  private newBest: 'first' | 'better' | null = null;
  private bestMovesShown = 0;
  private dialogKind: 'win' | 'lose' | 'other' = 'other';
  private lastT = 0;
  private hidden = false;
  private shownStars = -1;
  private tipReserve = 0;
  /** Fingers currently pressing a bus. A tap fires on release; sliding off cancels. */
  private presses = new Map<number, { id: number; x: number; y: number }>();

  private toast: Toast;
  private dialog: Dialog;
  private hud: Hud;
  private sheet: LineSheet;
  private home: HomeScreen;
  private levels: LevelsScreen;
  private settingsScreen: SettingsScreen;
  private fleet: FleetScreen;

  constructor() {
    this.canvas = document.getElementById('game') as HTMLCanvasElement;
    this.ui = document.getElementById('ui') as HTMLElement;
    this.hud = new Hud(this.ui, {
      menu: () => this.pauseMenu(),
      line: () => this.toggleLine(),
      hint: () => this.useHint(),
      shuffle: () => this.useShuffle(),
      sort: () => this.useSort(),
      crane: () => this.toggleCrane(),
      misclick: () => this.useMisclick(),
    });
    this.sheet = new LineSheet(this.ui, () => this.lineState(), () => {});
    this.home = new HomeScreen(this.ui, {
      play: () => this.playCampaign(),
      levels: () => this.go('levels'),
      endless: () => this.startEndless(),
      settings: () => this.go('settings'),
      fleet: () => this.go('fleet'),
      daily: () => this.startDaily(),
    });
    this.fleet = new FleetScreen(this.ui, () => this.go('home'));
    this.levels = new LevelsScreen(
      this.ui,
      () => this.go('home'),
      (n) => this.startLevel(n),
    );
    this.settingsScreen = new SettingsScreen(
      this.ui,
      () => this.go(this.prevScreen === 'game' ? 'game' : 'home'),
      (s) => this.applySettings(s),
      () => this.confirmReset(),
    );
    this.dialog = new Dialog(this.ui);
    this.toast = new Toast(this.ui);

    this.save.settings.symbols = false;
    this.applySettings(this.save.settings, false);
    this.bindInput();
    window.addEventListener('resize', () => this.layout());
    document.addEventListener('visibilitychange', () => (document.hidden ? this.onPause() : this.onResume()));
    window.gdBack = () => this.back();
    window.gdPause = () => this.onPause();
    window.gdResume = () => this.onResume();
    window.gd = this;

    this.go('home');
    requestAnimationFrame((t) => this.frame(t));
  }

  // ───────────────────────────── navigation ─────────────────────────────

  private go(s: Screen): void {
    if (s !== this.screen) this.prevScreen = this.screen;
    this.screen = s;
    this.home.show(s === 'home');
    this.levels.show(s === 'levels');
    this.settingsScreen.show(s === 'settings');
    this.fleet.show(s === 'fleet');
    this.hud.show(s === 'game');
    this.canvas.classList.toggle('hidden', s !== 'game');
    if (s !== 'game') this.sheet.close();
    if (s === 'home') {
      const dk = todayKey();
      this.home.setInfo(this.nextCampaignLevel(), false, this.save.endlessBest, dk in this.save.daily ? this.save.daily[dk] : null);
    }
    if (s === 'levels') this.levels.render(this.levelInfos());
    if (s === 'settings') this.settingsScreen.render(this.save.settings, this.lifetime(), this.save.unlocked);
    if (s === 'fleet') this.fleet.render(this.save.unlocked);
    if (s === 'game') this.layout();
  }

  /** The frontier: the next level not yet beaten (levels unlock one at a time). */
  private nextCampaignLevel(): number {
    return Math.min(this.save.unlocked, LEVEL_COUNT);
  }

  private levelInfos(): LevelInfo[] {
    const out: LevelInfo[] = [];
    const current = this.nextCampaignLevel();
    for (let n = 1; n <= LEVEL_COUNT; n++) {
      const id = levelId(n);
      out.push({
        n,
        stars: this.save.stars[id] ?? 0,
        locked: n > this.save.unlocked,
        tag: n % 10 === 0 ? 'boss' : undefined,
        current: n === current,
        beaten: n < this.save.unlocked || id in this.save.stars,
      });
    }
    return out;
  }

  /** Android back button / Escape. Returns true when handled (false lets the app exit). */
  private back(): boolean {
    if (this.dialog.isOpen) {
      if (this.dialogKind === 'win' || this.dialogKind === 'lose') {
        this.dialog.hide();
        this.dialogKind = 'other';
        this.leaveLevel();
      } else this.dialog.dismiss();
      return true;
    }
    if (this.craneMode) {
      this.setCrane(false);
      return true;
    }
    if (this.sheet.isOpen) {
      this.sheet.close();
      return true;
    }
    switch (this.screen) {
      case 'game':
        this.pauseMenu();
        return true;
      case 'levels':
      case 'fleet':
        this.go('home');
        return true;
      case 'settings':
        this.go(this.prevScreen === 'game' ? 'game' : 'home');
        return true;
      default:
        return false;
    }
  }

  private onPause(): void {
    this.hidden = true;
    this.sfx.suspend();
    writeSave(this.save);
  }

  private onResume(): void {
    this.hidden = false;
    this.lastT = 0;
    this.sfx.resume();
  }

  // ───────────────────────────── level lifecycle ─────────────────────────────

  private playCampaign(): void {
    this.startLevel(this.nextCampaignLevel());
  }

  private startLevel(n: number): void {
    this.mode = 'campaign';
    this.levelNum = Math.max(1, Math.min(LEVEL_COUNT, n, this.save.unlocked));
    this.begin(getLevel(this.levelNum));
  }

  private startEndless(): void {
    this.mode = 'endless';
    this.endlessK = this.save.endlessBest;
    this.endlessSeed = (Math.random() * 0x7fffffff) | 0;
    // Built from campaign levels the player has reached: nothing new is spoiled.
    this.begin(makeEndlessLevel(this.endlessK, this.endlessSeed, this.save.unlocked));
  }

  private startDaily(): void {
    this.mode = 'daily';
    this.dailyKey = todayKey();
    const base = makeEndlessLevel(3, hashSeed('daily:' + this.dailyKey), this.save.unlocked);
    this.begin({ ...base, id: 'D-' + this.dailyKey });
  }

  /** Start a fresh attempt: random variant and colour deal, extra bay if granted. */
  private begin(source: LevelDef): void {
    this.source = source;
    if (this.shouldOfferBay()) {
      this.offerExtraBay(() => this.begin(source));
      return;
    }
    // Endless and Daily deal only colours the campaign has already introduced.
    const paletteLevel = this.mode === 'campaign' ? this.levelNum : this.save.unlocked;
    const setup = preparePlay(source, paletteLevel, (Math.random() * 0x7fffffff) | 0);
    const level = setup.level;
    this.level = level;
    const model = new GameModel(level);
    if (this.save.extraBay[source.id]) model.unlockBay();
    model.drain();
    this.boosters = NO_BOOSTERS();
    this.elapsed = 0;
    this.fireStarts = [];
    this.fireUsed = [];
    this.misclickUsed = false;
    this.misclickFloor = 0;
    this.failCounted = false;
    this.failFinal = false;
    this.reshowLose = null;
    this.winRecorded = false;
    this.shownStars = -1;
    this.setCrane(false);
    const theme = (
      this.mode === 'campaign' ? themeForLevel(this.levelNum).theme : themeForProgress(this.mode === 'endless' ? this.endlessK : hashSeed(this.dailyKey), this.save.unlocked)
    ) as ThemeId;
    if (!this.scene) {
      this.scene = new GameScene(this.canvas, model, this.sceneHooks());
      this.scene.setTheme(theme);
      this.scene.resize(true);
    } else {
      this.scene.setTheme(theme);
      this.scene.resetFromModel(model);
    }
    this.scene.settings = { symbols: false, reducedMotion: this.save.settings.reducedMotion };
    if (this.mode === 'campaign') {
      this.hud.setLevel(`Level ${this.levelNum}`, this.levelNum % 10 === 0 ? 'Hard' : undefined);
    } else if (this.mode === 'endless') {
      this.hud.setLevel(`Endless ${this.endlessK + 1}`, 'Endless');
    } else {
      this.hud.setLevel('Daily depot', prettyDate(this.dailyKey), 'daily');
    }
    this.go('game');
    this.refreshHud();
    if (!this.save.seenLineTip && model.queueLength > 60) {
      this.save.seenLineTip = true;
      this.toast.show('Tip: tap the eye (or the line itself) to see everyone waiting', 2600);
    }
  }

  private sceneHooks(): SceneHooks {
    return {
      sfx: (name: SfxName, arg?: number) => this.sfx.play(name, arg),
      haptic: (ms: number) => {
        if (this.save.settings.haptics) vibrate(ms);
      },
      toast: (t: string) => this.toast.show(t),
      settled: (status) => (status === 'won' ? this.onWin() : this.onLose()),
      changed: () => {
        if (this.scene?.model.status === 'won') this.recordWin();
        this.refreshHud();
        this.sheet.refresh();
      },
    };
  }

  private boostersUsed(): number {
    const b = this.boosters;
    // "misclick!" is a once-per-attempt feature, not a booster: it doesn't cost a star.
    return b.hint + b.shuffle + b.sort + b.crane;
  }

  /** Three stars: one for clearing, one for no boosters, one for not needing the extra bay (*). */
  private stars(): number {
    return 1 + (this.boostersUsed() === 0 ? 1 : 0) + (this.usingExtraBay() ? 0 : 1);
  }

  private usingExtraBay(): boolean {
    return !!(this.source && this.save.extraBay[this.source.id]);
  }

  private statsLine(): string {
    const m = this.scene!.model;
    const secs = Math.round(this.elapsed);
    const used = this.boostersUsed();
    const best = this.winRecorded ? (this.newBest === 'better' ? ' · new best!' : this.newBest === 'first' ? '' : ` · best ${this.bestMovesShown}`) : '';
    const parts = [
      `${m.moves} moves${best}`,
      `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`,
      used ? `${used} booster${used === 1 ? '' : 's'}` : 'no boosters',
    ];
    if (this.usingExtraBay()) parts.push('extra bay');
    return parts.join(' · ');
  }

  /** Bank the result the moment the rules say "won" (the celebration may still be playing). */
  private recordWin(): void {
    if (this.winRecorded || !this.source) return;
    this.winRecorded = true;
    const stars = this.stars();
    this.winStars = stars;
    const m = this.scene!.model;
    const id = this.source.id;
    const prev = this.save.bestMoves[id];
    this.newBest = prev === undefined || m.moves < prev ? (prev === undefined ? 'first' : 'better') : null;
    // (Endless depots are one-offs: no per-depot record.)
    if (this.newBest && this.mode !== 'endless') this.save.bestMoves[id] = m.moves;
    this.bestMovesShown = this.save.bestMoves[id] ?? m.moves;
    const st = this.save.stats;
    st.cleared++;
    st.dispatched += m.moves;
    st.boarded += m.queueLength;
    st.boosters += this.boostersUsed();
    if (this.mode === 'campaign') {
      this.save.stars[id] = Math.max(this.save.stars[id] ?? 0, stars);
      this.save.unlocked = Math.max(this.save.unlocked, Math.min(LEVEL_COUNT, this.levelNum + 1));
    } else if (this.mode === 'daily') {
      this.save.daily[this.dailyKey] = Math.max(this.save.daily[this.dailyKey] ?? 0, stars);
    } else {
      this.save.endlessBest = Math.max(this.save.endlessBest, this.endlessK + 1);
    }
    writeSave(this.save);
  }

  private onWin(): void {
    this.sheet.close();
    this.recordWin();
    const stars = this.winStars;
    const starNote = ['★ cleared', this.boostersUsed() === 0 ? '★ no boosters' : '☆ boosters used', this.usingExtraBay() ? '☆ extra bay used' : '★ no extra bay'].join('   ');
    const body = h('p', { class: 'sub star-notes' }, starNote);
    if (this.mode === 'campaign') {
      const last = this.levelNum >= LEVEL_COUNT;
      this.showDialog('win', {
        tone: 'win',
        stars,
        maxStars: 3,
        title: last ? 'Every depot cleared!' : 'Depot cleared!',
        subtitle: this.statsLine(),
        body,
        buttons: [
          last
            ? { label: 'Endless mode', icon: 'infinity', kind: 'primary', onClick: () => this.startEndless() }
            : { label: `Level ${this.levelNum + 1}`, icon: 'play', kind: 'primary', onClick: () => this.startLevel(this.levelNum + 1) },
          { label: 'Replay', icon: 'restart', kind: 'secondary', onClick: () => this.startLevel(this.levelNum) },
          { label: 'Levels', icon: 'grid', kind: 'ghost', onClick: () => this.go('levels') },
        ],
      });
    } else if (this.mode === 'daily') {
      const done = Object.keys(this.save.daily).length;
      this.showDialog('win', {
        tone: 'win',
        stars,
        maxStars: 3,
        title: 'Daily depot cleared!',
        subtitle: `${this.statsLine()} · ${done} daily depot${done === 1 ? '' : 's'} cleared`,
        body,
        buttons: [
          { label: 'Replay', icon: 'restart', kind: 'secondary', onClick: () => this.startDaily() },
          { label: 'Home', icon: 'home', kind: 'primary', onClick: () => this.go('home') },
        ],
      });
    } else {
      this.showDialog('win', {
        tone: 'win',
        stars,
        maxStars: 3,
        title: `Depot ${this.endlessK + 1} cleared!`,
        subtitle: `${this.statsLine()} · ${this.save.endlessBest} endless depot${this.save.endlessBest === 1 ? '' : 's'} cleared`,
        body,
        buttons: [
          { label: 'Next depot', icon: 'play', kind: 'primary', onClick: () => this.startEndless() },
          { label: 'Home', icon: 'home', kind: 'ghost', onClick: () => this.go('home') },
        ],
      });
    }
  }

  /** A failed attempt (a loss, or a restart/exit after at least one move): counted once. */
  private countFail(): number {
    if (!this.source || this.mode === 'endless') return 0;
    const id = this.source.id;
    if (this.failCounted) return this.save.fails[id] ?? 0;
    this.failCounted = true;
    const n = (this.save.fails[id] ?? 0) + 1;
    this.save.fails[id] = n;
    writeSave(this.save);
    return n;
  }

  /** The current attempt has failed in a way that counts (lost, or abandoned after a move). */
  private attemptFailed(): boolean {
    const m = this.scene?.model;
    return !!m && (m.status === 'lost' || (m.status === 'playing' && m.moves > 0));
  }

  /**
   * Offer the one extra bus bay after every FAILS_PER_OFFER failed attempts (until accepted).
   * Checked when an attempt starts, so failures from exits and restarts count too.
   */
  private shouldOfferBay(): boolean {
    if (!this.source || this.mode !== 'campaign' || this.save.extraBay[this.source.id]) return false;
    if (this.source.lockedBays < 1) return false;
    const id = this.source.id;
    const fails = this.save.fails[id] ?? 0;
    return fails >= (this.save.bayOffered[id] ?? 0) + FAILS_PER_OFFER;
  }

  private offerExtraBay(after: () => void): void {
    const fails = this.save.fails[this.source!.id] ?? 0;
    this.save.bayOffered[this.source!.id] = fails;
    writeSave(this.save);
    this.showDialog('other', {
      title: 'Want an extra bus bay?',
      subtitle: `That's ${fails} tries on this depot. Take one extra bay for every future attempt here? Clearing it that way earns at most 2 stars.`,
      buttons: [
        {
          label: 'Yes, add a bay',
          icon: 'bay',
          kind: 'primary',
          onClick: () => {
            this.save.extraBay[this.source!.id] = true;
            writeSave(this.save);
            this.begin(this.source!);
          },
        },
        { label: 'No thanks', kind: 'ghost', onClick: after },
      ],
    });
  }

  private loseText(reason: LostReason | null, front: number): { title: string; subtitle: string } {
    switch (reason) {
      case 'stuck':
        return { title: 'Gridlocked!', subtitle: 'Nothing left can move.' };
      case 'fire':
        return { title: 'Too late for the fire!', subtitle: 'The firefighters had to be away within 20 seconds of reaching the front.' };
      case 'medic':
        return { title: 'The ambulance was delayed!', subtitle: 'The paramedics had to be away within their move limit.' };
      default:
        return { title: 'Bays are full!', subtitle: `The next passenger needs ${withArticle(colorName(front))} bus and no bay is free.` };
    }
  }

  private onLose(): void {
    const m = this.scene!.model;
    const stuck = m.lostReason === 'stuck';
    const sorted = m.clone();
    const canSort = m.lostReason === 'bays' && sorted.sortLine() && sorted.status === 'playing';
    this.sheet.close();
    this.setCrane(false);
    const fails = this.countFail();
    const showLose = () => {
      const t = this.loseText(m.lostReason, m.frontColor());
      this.showDialog('lose', {
        tone: 'lose',
        title: t.title,
        subtitle: `${t.subtitle} · attempt ${fails}`,
        buttons: [
          { label: 'Try again', icon: 'restart', kind: 'primary', onClick: () => this.retry() },
          ...(m.lostReason !== 'fire' && this.misclickIndex(true) >= 0
            ? [{ label: 'misclick!', note: 'take back the losing move (once per attempt)', icon: 'undo' as const, kind: 'secondary' as const, onClick: () => this.useMisclick() }]
            : []),
          ...(stuck ? [{ label: 'Use the crane', note: 'lift a clamped bus out (booster)', icon: 'crane' as const, kind: 'secondary' as const, onClick: () => this.toggleCrane() }] : []),
          ...(canSort ? [{ label: 'Sort the line', note: 'booster', icon: 'sort' as const, kind: 'secondary' as const, onClick: () => this.useSort() }] : []),
          { label: this.mode === 'campaign' ? 'Levels' : 'Home', icon: this.mode === 'campaign' ? 'grid' : 'home', kind: 'ghost', onClick: () => this.go(this.mode === 'campaign' ? 'levels' : 'home') },
        ],
      });
    };
    this.reshowLose = showLose;
    showLose();
  }

  // ───────────────────────────── boosters ─────────────────────────────

  /** Index of the move "misclick!" would take back, or -1 (none yet, or already used this attempt). */
  private misclickIndex(onLoseScreen = false): number {
    const m = this.scene?.model;
    if (!m || m.status === 'won' || this.misclickUsed) return -1;
    // While the losing move is still playing out, wait for the lose screen.
    if (m.status === 'lost' && !onLoseScreen && this.dialogKind !== 'lose') return -1;
    for (let k = m.actions.length - 1; k >= this.misclickFloor; k--) {
      const a = m.actions[k];
      if (a.t === 'tap' || a.t === 'lift') return k;
    }
    return -1;
  }

  /**
   * "misclick!": take back the last move (and anything after it) by replaying the attempt
   * up to just before it. Once per attempt, including the move that lost the level. Free
   * (no star cost). Fire clocks that were already running keep their elapsed time.
   */
  private useMisclick(): void {
    const sc = this.scene;
    if (!sc) return;
    const k = this.misclickIndex();
    if (k < 0) {
      this.toast.show(this.misclickUsed ? 'misclick! is used up for this attempt' : 'No move to take back yet');
      return;
    }
    const wasLost = sc.model.status === 'lost';
    if (wasLost && sc.model.lostReason === 'fire') return;
    this.setCrane(false);
    const prev = GameModel.replay(sc.model.level, sc.model.actions.slice(0, k));
    this.boosters.misclick++;
    this.misclickUsed = true;
    if (wasLost) {
      // The loss is taken back too: it doesn't count as a failed attempt.
      if (this.failCounted && !this.failFinal && this.source && (this.save.fails[this.source.id] ?? 0) > 0) {
        this.save.fails[this.source.id]--;
        this.failCounted = false;
      }
      this.reshowLose = null;
      writeSave(this.save);
      this.dialog.hide();
      this.dialogKind = 'other';
    }
    sc.resetFromModel(prev, true);
    prev.runs.forEach((r, i) => {
      if (!r.triggered) {
        this.fireStarts[i] = undefined;
        this.fireUsed[i] = undefined;
      } else if (!r.freed && this.fireUsed[i] !== undefined) {
        // A group that the undone move had freed: its clock resumes where it stopped.
        this.fireStarts[i] = this.elapsed - this.fireUsed[i]!;
        this.fireUsed[i] = undefined;
      }
    });
    this.sfx.play('bump');
    this.toast.show('Misclick taken back', 1200);
    this.refreshHud();
    this.sheet.refresh();
  }

  private useHint(): void {
    const sc = this.scene;
    if (!sc || sc.model.status !== 'playing') return;
    this.setCrane(false);
    const r = solve(sc.model, { timeMs: 150 });
    if (r.status === 'unsolvable') {
      this.toast.show("This depot can't be cleared from here. Try again from the start.");
      return;
    }
    const id = r.status === 'solved' && r.taps.length ? r.taps[0] : hint(sc.model, 100);
    if (id < 0) {
      this.toast.show(sc.model.freeBay() < 0 ? 'No free bay: wait for a bus to fill' : 'Nothing can move');
      return;
    }
    this.boosters.hint++;
    sc.showHint(id);
    this.refreshHud();
  }

  private useShuffle(): void {
    const sc = this.scene;
    if (!sc || sc.model.status !== 'playing') return;
    this.setCrane(false);
    const pairs = this.planShuffle();
    if (pairs === null) {
      this.toast.show('Nothing to shuffle: no two same-size lot buses differ in colour');
      return;
    }
    if (!pairs.length) {
      this.toast.show('No shuffle keeps this depot winnable. Try Sort or start again.');
      return;
    }
    if (!sc.swapColors(pairs)) return;
    this.boosters.shuffle++;
    this.refreshHud();
    this.toast.show('Colours swapped between same-size buses');
  }

  /**
   * Solver-guided shuffle: up to three colour swaps between same-size lot buses (never
   * emergency vehicles), each accepted only if the depot is still winnable afterwards.
   * Returns null when no swap is possible, [] when none keeps the level winnable.
   */
  private planShuffle(): [number, number][] | null {
    const m = this.scene!.model;
    const n = m.st.n;
    const front = m.frontColor();
    const cands: { i: number; j: number; score: number }[] = [];
    const ordinary = (i: number) => m.colors[i] < NORMAL_COLORS;
    for (let i = 0; i < n; i++) {
      if (m.state[i] !== ST_LOT || !ordinary(i)) continue;
      for (let j = i + 1; j < n; j++) {
        if (m.state[j] !== ST_LOT || !ordinary(j) || m.st.seats[i] !== m.st.seats[j] || m.colors[i] === m.colors[j]) continue;
        let score = Math.random();
        if ((m.isMovable(i) && m.colors[j] === front) || (m.isMovable(j) && m.colors[i] === front)) score += 10;
        if (m.isMovable(i) || m.isMovable(j)) score += 2;
        cands.push({ i, j, score });
      }
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score);
    const t0 = performance.now();
    const picked: [number, number][] = [];
    let cur = m.clone();
    const used = new Set<number>();
    for (const c of cands) {
      if (picked.length >= 3 || performance.now() - t0 > 320) break;
      if (used.has(c.i) || used.has(c.j)) continue;
      const trial = cur.clone();
      if (!trial.swapColors([[c.i, c.j]]).length) continue;
      if (trial.status === 'won' || solve(trial, { timeMs: 60 }).status === 'solved') {
        picked.push([c.i, c.j]);
        used.add(c.i);
        used.add(c.j);
        cur = trial;
      }
    }
    return picked;
  }

  private useSort(): void {
    const sc = this.scene;
    if (!sc) return;
    this.setCrane(false);
    const rescue = sc.model.status === 'lost';
    // Count it first: sorting can finish the level, and the win is banked at once.
    this.boosters.sort++;
    if (!sc.sortLine()) {
      this.boosters.sort--;
      this.toast.show('Nobody in the line has a seat on a parked bus');
      return;
    }
    if (rescue) {
      this.failFinal = true;
      this.reshowLose = null;
    }
    this.refreshHud();
  }

  private toggleCrane(): void {
    const sc = this.scene;
    if (!sc) return;
    const m = sc.model;
    if (m.status !== 'playing' && !(m.status === 'lost' && m.lostReason === 'stuck')) return;
    if (this.craneMode) {
      this.setCrane(false);
      return;
    }
    if (m.freeBay() < 0) {
      this.toast.show('The crane needs a free bay');
      return;
    }
    this.setCrane(true);
    this.toast.show('Crane ready: tap any bus to lift it out', 2400);
  }

  private setCrane(on: boolean): void {
    const wasOn = this.craneMode;
    if (wasOn && !on) this.toast.hide();
    this.craneMode = on;
    this.hud.setCraneMode(on);
    // Cancelled the crane offered by the Gridlocked screen: bring that screen back.
    if (wasOn && !on && this.scene?.model.status === 'lost' && !this.dialog.isOpen && this.reshowLose) {
      const show = this.reshowLose;
      setTimeout(() => {
        if (this.scene?.model.status === 'lost' && !this.dialog.isOpen && !this.craneMode) show();
      }, 0);
    }
  }

  /** New attempt at the same level (fresh variant and colours). */
  private retry(): void {
    if (!this.source || !this.scene) return;
    if (this.attemptFailed()) this.countFail();
    this.begin(this.source);
  }

  /** Leaving mid-level abandons the attempt (no save states). */
  private leaveLevel(): void {
    if (this.attemptFailed()) this.countFail();
    this.go(this.mode === 'campaign' ? 'levels' : 'home');
  }

  private pauseMenu(): void {
    this.sheet.close();
    if (this.scene) this.scene.paused = true;
    const resume = () => {
      if (this.scene) this.scene.paused = false;
    };
    this.showDialog('other', {
      title: 'Paused',
      subtitle:
        this.mode === 'campaign'
          ? `Level ${this.levelNum}`
          : this.mode === 'endless'
            ? `Endless · depot ${this.endlessK + 1}`
            : `Daily depot · ${prettyDate(this.dailyKey)}`,
      dismissible: true,
      onDismiss: resume,
      buttons: [
        { label: 'Resume', icon: 'play', kind: 'primary', onClick: resume },
        { label: 'Restart', note: 'counts as an attempt', icon: 'restart', kind: 'secondary', onClick: () => { resume(); this.retry(); } },
        { label: 'Settings', icon: 'gear', kind: 'secondary', onClick: () => { resume(); this.go('settings'); } },
        { label: this.mode === 'campaign' ? 'Levels' : 'Home', note: 'progress on this attempt is lost', icon: this.mode === 'campaign' ? 'grid' : 'home', kind: 'ghost', onClick: () => { resume(); this.leaveLevel(); } },
      ],
    });
  }

  private confirmReset(): void {
    this.showDialog('other', {
      title: 'Reset all progress?',
      subtitle: 'Stars, unlocked levels, attempts and your endless best will be erased.',
      dismissible: true,
      buttons: [
        {
          label: 'Erase everything',
          kind: 'danger',
          onClick: () => {
            const settings = this.save.settings;
            this.save = defaultSave();
            this.save.settings = settings;
            writeSave(this.save);
            this.toast.show('Progress reset');
            this.go('home');
          },
        },
        { label: 'Cancel', kind: 'ghost', onClick: () => {} },
      ],
    });
  }

  private lifetime(): { label: string; value: string }[] {
    const st = this.save.stats;
    const stars = Object.values(this.save.stars).reduce((a, b) => a + b, 0);
    return [
      { label: 'Depots cleared', value: String(st.cleared) },
      { label: 'Campaign stars', value: `${stars} / ${LEVEL_COUNT * 3}` },
      { label: 'Buses sent out', value: String(st.dispatched) },
      { label: 'Passengers boarded', value: String(st.boarded) },
      { label: 'Endless depots', value: String(this.save.endlessBest) },
      { label: 'Daily depots', value: String(Object.keys(this.save.daily).length) },
      { label: 'Boosters used', value: String(st.boosters) },
    ];
  }

  private applySettings(s: Settings, persist = true): void {
    s.symbols = false;
    this.save.settings = s;
    this.sfx.enabled = s.sound;
    if (this.scene) this.scene.settings = { symbols: false, reducedMotion: s.reducedMotion };
    document.documentElement.classList.toggle('reduced-motion', s.reducedMotion);
    if (persist) {
      writeSave(this.save);
      this.settingsScreen.render(s, this.lifetime(), this.save.unlocked);
      this.sheet.refresh();
    }
  }

  private showDialog(kind: 'win' | 'lose' | 'other', spec: Parameters<Dialog['show']>[0]): void {
    this.dialogKind = kind;
    this.dialog.show(spec);
  }

  // ───────────────────────────── line view ─────────────────────────────

  private toggleLine(): void {
    this.sfx.unlock();
    this.sheet.toggle();
  }

  private lineState(): LineState | null {
    const sc = this.scene;
    if (!sc) return null;
    const m = sc.model;
    const baySeats = new Map<number, number>();
    const lotSeats = new Map<number, number>();
    let mysterySeats = 0;
    for (let i = 0; i < m.st.n; i++) {
      const c = m.colors[i];
      if (m.state[i] === ST_BAY) baySeats.set(c, (baySeats.get(c) ?? 0) + m.st.seats[i] - m.boarded[i]);
      else if (m.state[i] === ST_LOT) {
        if (m.revealed[i]) lotSeats.set(c, (lotSeats.get(c) ?? 0) + m.st.seats[i]);
        else mysterySeats += m.st.seats[i];
      }
    }
    const mode = m.lineCount === 1 ? 'single' : m.st.mode === 'lights' ? 'lights' : 'free';
    const lines = m.lines.map((queue, l) => ({ queue, qi: m.lqi[l], active: mode === 'lights' && sc.visLight === l }));
    return { lines, mode, baySeats, lotSeats, mysterySeats, symbols: false };
  }

  // ───────────────────────────── per-frame ─────────────────────────────

  private refreshHud(): void {
    const sc = this.scene;
    if (!sc) return;
    const st = this.stars();
    const dropped = this.shownStars > st;
    this.shownStars = st;
    this.hud.setStars(st as 0 | 1 | 2 | 3, 3);
    if (dropped) this.hud.flashStars();
    this.hud.setBoosters();
    this.hud.setMisclick(this.misclickIndex() >= 0);
  }

  /** Grow/shrink the space above the depot for a tip banner (only re-lays out on change). */
  private reserveTip(px: number): void {
    if (Math.abs(px - this.tipReserve) < 1) return;
    this.tipReserve = px;
    this.layout();
  }

  private layout(): void {
    if (!this.scene) return;
    const top = this.hud.topHeight() + 6 + this.tipReserve;
    const bottom = this.hud.bottomHeight() + 6;
    this.scene.insets = { top, bottom, left: 0, right: 0 };
    this.scene.resize(true);
  }

  private bindInput(): void {
    const endPress = (pointer: number) => {
      if (!this.presses.delete(pointer)) return;
      let pressed = -1;
      for (const p of this.presses.values()) pressed = p.id;
      this.scene?.setPressed(pressed);
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      this.sfx.unlock();
      if (this.screen !== 'game' || !this.scene || this.dialog.isOpen) return;
      if (this.sheet.isOpen) {
        this.sheet.close();
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const id = this.scene.pick(px, py);
      if (id < 0) {
        // Tapping the passenger platform opens the full line.
        const w = this.scene.toWorld(px, py);
        const L = this.scene.layout;
        if (w.y >= L.platformTop && w.y <= L.platformBottom && w.x >= L.minX && w.x <= L.maxX && !this.presses.size) this.toggleLine();
        return;
      }
      this.presses.set(e.pointerId, { id, x: e.clientX, y: e.clientY });
      this.scene.setPressed(id);
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const p = this.presses.get(e.pointerId);
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 22) endPress(e.pointerId);
    });
    this.canvas.addEventListener('pointercancel', (e) => endPress(e.pointerId));
    this.canvas.addEventListener('pointerup', (e) => {
      const p = this.presses.get(e.pointerId);
      if (!p) return;
      endPress(e.pointerId);
      if (!this.scene || this.screen !== 'game' || this.dialog.isOpen) return;
      this.activate(p.id);
    });
    window.addEventListener('pointerdown', () => this.sfx.unlock(), { once: true });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.back();
    });
  }

  /** A completed tap on lot vehicle `id`. */
  private activate(id: number): void {
    if (!this.scene) return;
    if (this.craneMode) {
      // Count the booster first: a lift can win the level, and the win is banked at once.
      const rescue = this.scene.model.status === 'lost';
      this.boosters.crane++;
      if (this.scene.liftVehicle(id)) {
        // A rescue from a gridlock can't be taken back with misclick! (that would undo the rescue).
        if (rescue) {
          this.misclickFloor = this.scene.model.actions.length;
          this.reshowLose = null;
          this.failFinal = true;
        }
      } else this.boosters.crane--;
      this.refreshHud();
      this.setCrane(false);
      return;
    }
    this.scene.tapVehicle(id);
  }

  /** Tutorial text, or the one-line intro on the level where a mechanic debuts. */
  private tipText(): string | undefined {
    if (!this.level) return undefined;
    if (this.level.meta?.tutorial) return this.level.meta.tutorial;
    return this.mode === 'campaign' ? mechanicIntro(this.levelNum) : undefined;
  }

  /**
   * Emergency clocks. Each group of firefighters gets 20 real seconds from the moment its first
   * member is visibly within the front window of its line (20, or 10 per line on multi-line
   * levels). Paramedic groups count moves (the rules handle those).
   */
  private updateEmergencies(): void {
    const sc = this.scene!;
    const m = sc.model;
    const seconds = this.level?.specials?.fire?.seconds ?? 20;
    let fireLeft: number | null = null;
    if (m.status === 'playing') {
      m.runs.forEach((run, r) => {
        if (run.kind !== 'fire') return;
        if (run.freed) {
          if (this.fireStarts[r] !== undefined && this.fireUsed[r] === undefined) this.fireUsed[r] = this.elapsed - this.fireStarts[r]!;
          return;
        }
        if (this.fireStarts[r] === undefined) {
          if (!run.triggered || run.start - (sc.vqi[run.line] ?? 0) >= m.st.window) return;
          this.fireStarts[r] = this.elapsed;
          this.sfx.play('nobay');
          this.toast.show(`Firefighters! Get them all away in ${seconds} seconds`, 2200);
        }
        const left = Math.max(0, seconds - (this.elapsed - this.fireStarts[r]!));
        fireLeft = fireLeft === null ? left : Math.min(fireLeft, left);
        if (left <= 0) sc.fireTimeout(r);
      });
    }
    const medicLeft = m.status === 'playing' ? m.movesLeft('medic') : -1;
    const pending = (kind: 'fire' | 'medic') => m.runs.some((r) => r.kind === kind && !r.freed);
    this.hud.setEmergency(fireLeft, medicLeft >= 0 ? medicLeft : null, pending('fire'), pending('medic'));
  }

  /** The HUD preview: next five of the single line, the green line, or each line's front. */
  private previewLine(): void {
    const m = this.scene!.model;
    if (m.lineCount === 1) {
      this.hud.setLine(m.queue.length - m.qi, m.queue.slice(m.qi, m.qi + 5), false);
    } else if (m.st.mode === 'lights') {
      const l = this.scene!.visLight;
      this.hud.setLine(m.remainingPassengers, m.waiting(l).slice(0, 5), false);
    } else {
      const fronts: number[] = [];
      for (let l = 0; l < m.lineCount; l++) if (m.lqi[l] < m.lines[l].length) fronts.push(m.lines[l][m.lqi[l]]);
      this.hud.setLine(m.remainingPassengers, fronts, false);
    }
  }

  private frame(t: number): void {
    const raw = this.lastT ? (t - this.lastT) / 1000 : 0.016;
    const dt = Math.min(0.05, raw);
    this.lastT = t;
    if (!this.hidden) {
      if (this.screen === 'game' && this.scene) {
        this.scene.update(dt);
        this.scene.render();
        const m = this.scene.model;
        // The fire clock is real time (a slow frame doesn't slow it); long gaps (app switched
        // away, debugger) are capped.
        if (m.status === 'playing' && !this.scene.paused && !this.dialog.isOpen) this.elapsed += Math.min(0.5, raw);
        this.updateEmergencies();
        this.previewLine();
        if (this.scene.visLight !== this.lastVisLight) {
          this.lastVisLight = this.scene.visLight;
          this.sheet.refresh();
        }
        const tip = this.tipText();
        if (tip) {
          this.hud.setTutorial(tip, 0);
          const el = this.hud.tutorial;
          el.style.bottom = '';
          el.style.top = `${Math.round(this.hud.topHeight() + 4)}px`;
          this.reserveTip(el.offsetHeight + 8);
        } else {
          this.hud.setTutorial(null);
          this.reserveTip(0);
        }
      } else if (this.screen === 'home') {
        this.home.frame(dt);
      }
    }
    requestAnimationFrame((tt) => this.frame(tt));
  }
}

function levelId(n: number): string {
  return `L${String(n).padStart(3, '0')}`;
}

function prettyDate(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return y && m && d ? `${d} ${months[m - 1]}` : key;
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function withArticle(word: string): string {
  return (/^[aeiou]/i.test(word) ? 'an ' : 'a ') + word;
}

function colorName(c: number): string {
  if (c === FIRE_COLOR) return 'fire';
  if (c === MEDIC_COLOR) return 'ambulance';
  return PALETTE[c]?.name.toLowerCase() ?? 'matching';
}

function boot(): void {
  try {
    new App();
  } catch (err) {
    document.body.append(h('pre', { class: 'fatal' }, String(err instanceof Error ? err.stack || err.message : err)));
    throw err;
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

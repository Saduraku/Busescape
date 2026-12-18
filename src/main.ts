import { GameModel, ST_BAY, ST_LOT, type Action } from './core/model';
import type { LevelDef } from './core/types';
import { GameScene, type SceneHooks, type SfxName } from './render/scene';
import { getLevel, LEVEL_COUNT, makeEndlessLevel } from './levels/index';
import { hint, solve } from './gen/solver';
import { mechanicIntro } from './gen/schedule';
import { Sfx, vibrate } from './audio/sfx';
import { loadSave, writeSave, defaultSave, type InProgress, type PlayMode, type SaveData, type Settings } from './storage';
import { h } from './ui/dom';
import { hashSeed } from './core/rng';
import { packLevel } from './core/codec';
import { themeForIndex, worldForLevel } from './themes';
import { Dialog, Hud, LineSheet, Toast, type LineState } from './ui/components';
import { FleetScreen, HomeScreen, LevelsScreen, SettingsScreen, type LevelInfo } from './ui/screens';

type Screen = 'home' | 'levels' | 'settings' | 'fleet' | 'game';

interface Boosters {
  undo: number;
  bay: number;
  hint: number;
  shuffle?: number;
  sort?: number;
  crane?: number;
}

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
  private mode: 'campaign' | 'endless' | 'daily' = 'campaign';
  private dailyKey = '';
  private levelNum = 1;
  private endlessK = 0;
  private endlessSeed = 0;
  private level: LevelDef | null = null;
  private boosters: Boosters = { undo: 0, bay: 0, hint: 0 };
  private craneMode = false;
  /** Seconds of active play on this level (excludes pauses and time in the background). */
  private elapsed = 0;
  private winRecorded = false;
  private winStars = 0;
  private newBest: 'first' | 'better' | null = null;
  private bestMovesShown = 0;
  private dialogKind: 'win' | 'lose' | 'other' = 'other';
  private lastT = 0;
  private hidden = false;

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
      undo: () => this.undo(),
      bay: () => this.addBay(),
      hint: () => this.useHint(),
      shuffle: () => this.useShuffle(),
      sort: () => this.useSort(),
      crane: () => this.toggleCrane(),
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
      const next = this.nextCampaignLevel();
      const resumeCampaign = (this.save.campaign[next]?.actions.length ?? 0) > 0;
      const dk = todayKey();
      this.home.setInfo(this.nextCampaignLevel(), resumeCampaign, this.save.endlessBest, dk in this.save.daily ? this.save.daily[dk] : null);
    }
    if (s === 'levels') this.levels.render(this.levelInfos());
    if (s === 'settings') this.settingsScreen.render(this.save.settings, this.lifetime());
    if (s === 'fleet') this.fleet.render();
    if (s === 'game') this.layout();
  }

  private slot(mode: PlayMode): InProgress | undefined {
    return this.save.slots[mode];
  }

  /** The frontier: the newest level the player has unlocked. */
  private nextCampaignLevel(): number {
    return Math.min(this.save.unlocked, LEVEL_COUNT);
  }

  /** Saved progress for a level, unless it was recorded on a different version of the level. */
  private resumable(cur: InProgress | undefined, level: LevelDef): InProgress | undefined {
    if (!cur || !cur.actions.length) return undefined;
    if (cur.fp !== undefined && cur.fp !== levelFingerprint(level)) return undefined;
    return cur;
  }

  private levelInfos(): LevelInfo[] {
    const out: LevelInfo[] = [];
    const current = this.nextCampaignLevel();
    for (let n = 1; n <= LEVEL_COUNT; n++) {
      const id = `L${String(n).padStart(3, '0')}`;
      let tag: string | undefined;
      if (n % 10 === 0) tag = 'boss';
      out.push({ n, stars: this.save.stars[id] ?? 0, locked: n > this.save.unlocked, tag, current: n === current });
    }
    return out;
  }

  private showDialog(kind: 'win' | 'lose' | 'other', spec: Parameters<Dialog['show']>[0]): void {
    this.dialogKind = kind;
    this.dialog.show(spec);
  }

  /** Android back button / Escape. Returns true when handled (false lets the app exit). */
  private back(): boolean {
    if (this.dialog.isOpen) {
      if (this.dialogKind === 'win' || this.dialogKind === 'lose') {
        // Result dialogs aren't dismissible; Back leaves to the level list / home.
        this.dialog.hide();
        this.dialogKind = 'other';
        this.go(this.mode === 'campaign' ? 'levels' : 'home');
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
    this.persist();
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
    this.levelNum = Math.max(1, Math.min(LEVEL_COUNT, n));
    const level = getLevel(this.levelNum);
    const cur = this.resumable(this.save.campaign[this.levelNum], level);
    let actions: Action[] = [];
    if (cur) {
      actions = cur.actions;
      this.boosters = { ...cur.boosters };
    } else {
      this.boosters = { undo: 0, bay: 0, hint: 0 };
    }
    this.begin(level, actions);
  }

  /** Endless progress is a persistent "depots cleared" counter; depot k uses fresh random seeds. */
  private startEndless(): void {
    this.mode = 'endless';
    const saved = this.slot('endless');
    const cur = saved && saved.seed !== undefined ? this.resumable(saved, makeEndlessLevel(saved.k ?? this.save.endlessBest, saved.seed)) : undefined;
    if (cur && cur.seed !== undefined) {
      this.endlessSeed = cur.seed;
      this.endlessK = cur.k ?? this.save.endlessBest;
      this.boosters = { ...cur.boosters };
      this.begin(makeEndlessLevel(this.endlessK, this.endlessSeed), cur.actions);
      return;
    }
    this.endlessK = this.save.endlessBest;
    this.endlessSeed = (Math.random() * 0x7fffffff) | 0;
    this.boosters = { undo: 0, bay: 0, hint: 0 };
    this.begin(makeEndlessLevel(this.endlessK, this.endlessSeed), []);
  }

  private startDaily(): void {
    this.mode = 'daily';
    this.dailyKey = todayKey();
    const seed = hashSeed('daily:' + this.dailyKey);
    // Mid difficulty (about campaign level 80) so it is fair for most players.
    const base = makeEndlessLevel(3, seed);
    const level: LevelDef = { ...base, id: 'D-' + this.dailyKey };
    const saved = this.slot('daily');
    const cur = saved && saved.seed === seed ? this.resumable(saved, level) : undefined;
    if (cur) {
      this.boosters = { ...cur.boosters };
      this.begin(level, cur.actions);
    } else {
      this.boosters = { undo: 0, bay: 0, hint: 0 };
      this.begin(level, []);
    }
  }

  private begin(level: LevelDef, actions: Action[]): void {
    this.level = level;
    let model: GameModel;
    try {
      model = actions.length ? GameModel.replay(level, actions) : new GameModel(level);
      // A save whose moves no longer apply was recorded on a different level: start fresh.
      if (model.actions.length !== actions.length || model.status !== 'playing') {
        model = new GameModel(level);
        actions = [];
        this.boosters = { undo: 0, bay: 0, hint: 0 };
      }
    } catch {
      model = new GameModel(level);
      actions = [];
    }
    this.shownStars = -1;
    this.elapsed = 0;
    this.winRecorded = false;
    this.setCrane(false);
    const theme =
      this.mode === 'campaign'
        ? worldForLevel(this.levelNum).theme
        : this.mode === 'endless'
          ? themeForIndex(this.endlessK)
          : themeForIndex(hashSeed('daily-theme:' + this.dailyKey));
    if (!this.scene) {
      this.scene = new GameScene(this.canvas, model, this.sceneHooks());
      this.scene.setTheme(theme);
      this.scene.resize(true);
    } else {
      this.scene.setTheme(theme);
      this.scene.resetFromModel(model);
    }
    this.scene.settings = { symbols: this.save.settings.symbols, reducedMotion: this.save.settings.reducedMotion };
    if (this.mode === 'campaign') {
      const tag = level.meta?.tag === 'boss' || this.levelNum % 10 === 0 ? 'Hard' : undefined;
      this.hud.setLevel(`Level ${this.levelNum}`, tag);
    } else if (this.mode === 'endless') {
      this.hud.setLevel(`Endless ${this.endlessK + 1}`, 'Endless');
    } else {
      this.hud.setLevel('Daily depot', prettyDate(this.dailyKey), 'daily');
    }
    this.go('game');
    this.persist();
    this.refreshHud();
    if (!this.save.seenLineTip && level.queue.length > 60) {
      this.save.seenLineTip = true;
      this.toast.show('Tip: tap the eye to see the whole line', 2600);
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
        this.persist();
        this.refreshHud();
        this.sheet.refresh();
      },
    };
  }

  private persist(): void {
    const sc = this.scene;
    if (this.screen === 'game' && sc && sc.model.status === 'playing' && this.level) {
      const entry: InProgress = {
        level: this.mode === 'campaign' ? this.levelNum : this.mode === 'endless' ? -1 : -2,
        seed: this.mode === 'endless' ? this.endlessSeed : this.mode === 'daily' ? hashSeed('daily:' + this.dailyKey) : undefined,
        k: this.mode === 'endless' ? this.endlessK : undefined,
        actions: sc.model.actions.slice(),
        boosters: { ...this.boosters },
        fp: levelFingerprint(this.level),
        at: this.save.rev,
      };
      if (this.mode === 'campaign') {
        if (entry.actions.length) {
          this.save.campaign[this.levelNum] = entry;
          // Keep only the few most recently played levels.
          const keys = Object.keys(this.save.campaign).map(Number);
          if (keys.length > 6) {
            keys.sort((a, b) => (this.save.campaign[a].at ?? 0) - (this.save.campaign[b].at ?? 0));
            for (const k of keys.slice(0, keys.length - 6)) delete this.save.campaign[k];
          }
        } else delete this.save.campaign[this.levelNum];
      } else this.save.slots[this.mode] = entry;
    }
    writeSave(this.save);
  }

  private boostersUsed(): number {
    const b = this.boosters;
    return b.undo + b.bay + b.hint + (b.shuffle ?? 0) + (b.sort ?? 0) + (b.crane ?? 0);
  }

  private stars(): number {
    const used = this.boostersUsed();
    return used === 0 ? 3 : used <= 2 ? 2 : 1;
  }

  private statsLine(): string {
    const m = this.scene!.model;
    const moves = m.actions.filter((a) => a.t === 'tap' || a.t === 'lift').length;
    const secs = Math.round(this.elapsed);
    const used = this.boostersUsed();
    const best = this.winRecorded ? (this.newBest === 'better' ? ' · new best!' : this.newBest === 'first' ? '' : ` · best ${this.bestMovesShown}`) : '';
    return `${moves} moves${best} · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} · ${used ? `${used} booster${used === 1 ? '' : 's'}` : 'no boosters'}`;
  }

  /** Bank the result the moment the rules say "won" (the celebration may still be playing). */
  private recordWin(): void {
    if (this.winRecorded) return;
    this.winRecorded = true;
    const stars = this.stars();
    this.winStars = stars;
    const m = this.scene!.model;
    const moves = m.actions.filter((a) => a.t === 'tap' || a.t === 'lift').length;
    const id = this.level!.id;
    const prev = this.save.bestMoves[id];
    this.newBest = prev === undefined || moves < prev ? (prev === undefined ? 'first' : 'better') : null;
    if (this.newBest) this.save.bestMoves[id] = moves;
    this.bestMovesShown = this.save.bestMoves[id];
    const st = this.save.stats;
    st.cleared++;
    st.dispatched += moves;
    st.boarded += m.queue.length;
    st.boosters += this.boostersUsed();
    if (this.mode === 'campaign') delete this.save.campaign[this.levelNum];
    else delete this.save.slots[this.mode];
    if (this.mode === 'campaign') {
      const id = this.level!.id;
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
    if (this.mode === 'campaign') {
      const last = this.levelNum >= LEVEL_COUNT;
      this.showDialog('win', {
        tone: 'win',
        stars,
        title: last ? 'Every depot cleared!' : 'Depot cleared!',
        subtitle: this.statsLine(),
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
        title: 'Daily depot cleared!',
        subtitle: `${this.statsLine()} · ${done} daily depot${done === 1 ? '' : 's'} cleared`,
        buttons: [
          { label: 'Replay', icon: 'restart', kind: 'secondary', onClick: () => this.startDaily() },
          { label: 'Home', icon: 'home', kind: 'primary', onClick: () => this.go('home') },
        ],
      });
    } else {
      const cleared = this.endlessK + 1;
      this.showDialog('win', {
        tone: 'win',
        stars,
        title: `Depot ${cleared} cleared!`,
        subtitle: `${this.statsLine()} · ${this.save.endlessBest} endless depot${this.save.endlessBest === 1 ? '' : 's'} cleared`,
        buttons: [
          { label: 'Next depot', icon: 'play', kind: 'primary', onClick: () => this.startEndless() },
          { label: 'Home', icon: 'home', kind: 'ghost', onClick: () => this.go('home') },
        ],
      });
    }
  }

  /**
   * How many moves to take back to reach a position the solver can still win
   * (bays as currently open). -1 when none is found within the budget.
   */
  private findRewind(maxSteps = 15, budgetMs = 900): number {
    const sc = this.scene;
    if (!sc || !this.level) return -1;
    const acts = sc.model.actions;
    const t0 = performance.now();
    const unlocks: Action[] = acts.filter((a) => a.t === 'unlock');
    const moves: Action[] = acts.filter((a) => a.t !== 'unlock');
    for (let k = 1; k <= Math.min(maxSteps, moves.length); k++) {
      if (performance.now() - t0 > budgetMs) break;
      // Keep bay unlocks (they were paid for); drop the last k moves.
      const prefix = unlocks.concat(moves.slice(0, moves.length - k));
      const m = GameModel.replay(this.level, prefix);
      if (m.status === 'won') return k;
      if (m.status !== 'playing') continue;
      const r = solve(m, { timeMs: Math.max(30, Math.min(120, budgetMs - (performance.now() - t0))) });
      if (r.status === 'solved') return k;
    }
    return -1;
  }

  /** Take back `k` moves (bay unlocks are kept). Counts as one Undo booster. */
  private rewind(k: number): void {
    const sc = this.scene;
    if (!sc || !this.level || k <= 0) return;
    const acts = sc.model.actions;
    const unlocks: Action[] = acts.filter((a) => a.t === 'unlock');
    const moves: Action[] = acts.filter((a) => a.t !== 'unlock');
    const prefix = unlocks.concat(moves.slice(0, Math.max(0, moves.length - k)));
    this.boosters.undo++; this.refreshHud();
    this.setCrane(false);
    sc.resetFromModel(GameModel.replay(this.level, prefix), true);
    this.sfx.play('tap');
    this.persist();
    this.refreshHud();
    this.sheet.refresh();
    this.toast.show(`Rewound ${k} move${k === 1 ? '' : 's'}: this position can still be cleared`);
  }

  private onLose(): void {
    const m = this.scene!.model;
    const canBay = m.lockedBayCount() > 0;
    const stuck = m.lostReason === 'stuck';
    const canSort = !stuck && m.clone().sortLine();
    this.setCrane(false);
    // Losses are usually decided a few moves earlier: offer a solver-checked rewind.
    const k = this.findRewind();
    this.showDialog('lose', {
      tone: 'lose',
      title: stuck ? 'Gridlocked!' : 'Bays are full!',
      subtitle: stuck
        ? 'Nothing left can move.'
        : `The next passenger needs ${withArticle(colorName(m.frontColor()))} bus and no bay is free.`,
      buttons: [
        k > 0
          ? { label: `Rewind ${k} move${k === 1 ? '' : 's'}`, note: 'back to a position that can still be won', icon: 'undo', kind: 'primary', onClick: () => this.rewind(k) }
          : { label: 'Undo last move', icon: 'undo', kind: 'primary', onClick: () => this.undo() },
        ...(stuck ? [{ label: 'Use the crane', note: 'lift a clamped bus out', icon: 'crane' as const, kind: 'secondary' as const, onClick: () => this.toggleCrane() }] : []),
        ...(canSort ? [{ label: 'Sort the line', icon: 'sort' as const, kind: 'secondary' as const, onClick: () => this.useSort() }] : []),
        ...(canBay && !stuck ? [{ label: 'Open a bay', icon: 'bay' as const, kind: 'secondary' as const, onClick: () => this.addBay() }] : []),
        { label: 'Retry', icon: 'restart', kind: 'secondary', onClick: () => this.restart() },
        { label: this.mode === 'campaign' ? 'Levels' : 'Home', icon: this.mode === 'campaign' ? 'grid' : 'home', kind: 'ghost', onClick: () => this.go(this.mode === 'campaign' ? 'levels' : 'home') },
      ],
    });
  }

  // ───────────────────────────── boosters ─────────────────────────────

  private undo(): void {
    const sc = this.scene;
    if (!sc || !this.level) return;
    const acts = sc.model.actions;
    let last = -1;
    for (let i = acts.length - 1; i >= 0; i--) {
      if (acts[i].t !== 'unlock') {
        last = i;
        break;
      }
    }
    if (last < 0) {
      this.toast.show('Nothing to undo');
      return;
    }
    const next = acts.slice(0, last).concat(acts.slice(last + 1));
    this.boosters.undo++; this.refreshHud();
    sc.resetFromModel(GameModel.replay(this.level, next), true);
    this.sfx.play('tap');
    this.persist();
    this.refreshHud();
    this.sheet.refresh();
  }

  private addBay(): void {
    const sc = this.scene;
    if (!sc) return;
    if (sc.model.lockedBayCount() <= 0) {
      this.toast.show('All bays are already open');
      return;
    }
    if (sc.unlockBay()) this.boosters.bay++; this.refreshHud();
    this.persist();
    this.refreshHud();
  }

  private useHint(): void {
    const sc = this.scene;
    if (!sc || sc.model.status !== 'playing') return;
    this.setCrane(false);
    const r = solve(sc.model, { timeMs: 150 });
    if (r.status === 'unsolvable') {
      const k = this.findRewind();
      const canBay = sc.model.lockedBayCount() > 0;
      this.showDialog('other', {
        title: "This depot can't be cleared from here",
        subtitle: k > 0 ? `Taking back ${k} move${k === 1 ? '' : 's'} gets you to a position that still works.` : 'Try opening a bay, sorting the line, or restarting.',
        dismissible: true,
        buttons: [
          ...(k > 0 ? [{ label: `Rewind ${k} move${k === 1 ? '' : 's'}`, icon: 'undo' as const, kind: 'primary' as const, onClick: () => this.rewind(k) }] : []),
          ...(canBay ? [{ label: 'Open a bay', icon: 'bay' as const, kind: 'secondary' as const, onClick: () => this.addBay() }] : []),
          { label: 'Keep playing', kind: 'ghost', onClick: () => {} },
        ],
      });
      return;
    }
    const id = r.status === 'solved' && r.taps.length ? r.taps[0] : hint(sc.model, 100);
    if (id < 0) {
      this.toast.show(sc.model.freeBay() < 0 ? 'No free bay: wait for a bus to fill' : 'Nothing can move: try Undo');
      return;
    }
    this.boosters.hint++; this.refreshHud();
    sc.showHint(id);
    this.persist();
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
      this.toast.show('No shuffle keeps this depot winnable. Try Rewind, Sort or +Bay.');
      return;
    }
    if (!sc.swapColors(pairs)) return;
    this.boosters.shuffle = (this.boosters.shuffle ?? 0) + 1; this.refreshHud();
    this.toast.show('Colours re-dealt between same-size buses');
    this.persist();
  }

  /**
   * Solver-guided shuffle: up to three colour swaps between same-size lot buses, each
   * accepted only if the depot is still winnable afterwards. Swaps that hand the front
   * passenger a bus that can drive out right now are tried first.
   * Returns null when no swap is even possible, [] when none keeps the level winnable.
   */
  private planShuffle(): [number, number][] | null {
    const m = this.scene!.model;
    const n = m.st.n;
    const front = m.frontColor();
    const cands: { i: number; j: number; score: number }[] = [];
    for (let i = 0; i < n; i++) {
      if (m.state[i] !== ST_LOT) continue;
      for (let j = i + 1; j < n; j++) {
        if (m.state[j] !== ST_LOT || m.st.seats[i] !== m.st.seats[j] || m.colors[i] === m.colors[j]) continue;
        let score = Math.random();
        // Helpful: a movable bus would take the front passenger's colour.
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
    if (!sc.sortLine()) {
      this.toast.show('Nobody in the line has a seat on a parked bus');
      return;
    }
    this.boosters.sort = (this.boosters.sort ?? 0) + 1; this.refreshHud();
    this.persist();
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
    if (sc.model.freeBay() < 0) {
      this.toast.show('The crane needs a free bay');
      return;
    }
    this.setCrane(true);
    this.toast.show('Crane ready: tap any bus to lift it out', 2400);
  }

  private setCrane(on: boolean): void {
    if (this.craneMode && !on) this.toast.hide();
    this.craneMode = on;
    this.hud.setCraneMode(on);
  }

  private restart(): void {
    if (!this.level || !this.scene) return;
    this.boosters = { undo: 0, bay: 0, hint: 0 };
    this.elapsed = 0;
    this.winRecorded = false;
    this.setCrane(false);
    this.scene.resetFromModel(new GameModel(this.level));
    this.persist();
    this.refreshHud();
    this.sheet.refresh();
  }

  private pauseMenu(): void {
    this.sheet.close();
    if (this.scene) this.scene.paused = true;
    const resume = () => {
      if (this.scene) this.scene.paused = false;
    };
    this.showDialog('other', {
      title: 'Paused',
      subtitle: this.mode === 'campaign' ? `Level ${this.levelNum}` : this.mode === 'endless' ? `Endless · depot ${this.endlessK + 1}` : `Daily depot · ${prettyDate(this.dailyKey)}`,
      dismissible: true,
      onDismiss: resume,
      buttons: [
        { label: 'Resume', icon: 'play', kind: 'primary', onClick: resume },
        { label: 'Restart', icon: 'restart', kind: 'secondary', onClick: () => { resume(); this.restart(); } },
        { label: 'Settings', icon: 'gear', kind: 'secondary', onClick: () => { resume(); this.go('settings'); } },
        { label: this.mode === 'campaign' ? 'Levels' : 'Home', icon: this.mode === 'campaign' ? 'grid' : 'home', kind: 'ghost', onClick: () => { resume(); this.persist(); this.go(this.mode === 'campaign' ? 'levels' : 'home'); } },
      ],
    });
  }

  private confirmReset(): void {
    this.showDialog('other', {
      title: 'Reset all progress?',
      subtitle: 'Stars, unlocked levels and your endless best will be erased.',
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
    this.save.settings = s;
    this.sfx.enabled = s.sound;
    if (this.scene) this.scene.settings = { symbols: s.symbols, reducedMotion: s.reducedMotion };
    document.documentElement.classList.toggle('reduced-motion', s.reducedMotion);
    if (persist) {
      writeSave(this.save);
      this.settingsScreen.render(s, this.lifetime());
      this.sheet.refresh();
    }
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
    return { queue: m.queue, qi: m.qi, baySeats, lotSeats, mysterySeats, symbols: this.save.settings.symbols };
  }

  // ───────────────────────────── per-frame ─────────────────────────────

  private shownStars = -1;

  private refreshHud(): void {
    const sc = this.scene;
    if (!sc) return;
    const m = sc.model;
    const st = this.stars() as 1 | 2 | 3;
    if (this.shownStars > st) this.hud.flashStars();
    this.shownStars = st;
    this.hud.setStars(st);
    this.hud.setBoosters(m.lockedBayCount(), m.actions.some((a) => a.t !== 'unlock'));
  }

  private tipReserve = 0;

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

  /** One entry per finger currently pressing a bus (two-thumb play is common). */
  private presses = new Map<number, { id: number; x: number; y: number; timer: number; previewing: boolean }>();

  private bindInput(): void {
    const HOLD_MS = 450;
    const refreshPressVisuals = () => {
      let pressed = -1;
      let preview = -1;
      for (const p of this.presses.values()) {
        pressed = p.id;
        if (p.previewing) preview = p.id;
      }
      this.scene?.setPressed(pressed);
      this.scene?.setPreview(preview);
    };
    const endPress = (pointer: number) => {
      const p = this.presses.get(pointer);
      if (!p) return;
      window.clearTimeout(p.timer);
      this.presses.delete(pointer);
      refreshPressVisuals();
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
      endPress(e.pointerId);
      const press = { id, x: e.clientX, y: e.clientY, timer: 0, previewing: false };
      press.timer = window.setTimeout(() => {
        if (this.presses.get(e.pointerId) !== press || this.craneMode) return;
        press.previewing = true;
        refreshPressVisuals();
        if (this.save.settings.haptics) vibrate(8);
      }, HOLD_MS);
      this.presses.set(e.pointerId, press);
      refreshPressVisuals();
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const p = this.presses.get(e.pointerId);
      if (!p) return;
      // Sliding off cancels (the preview is a safe peek); a still finger keeps the press.
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 18) endPress(e.pointerId);
    });
    this.canvas.addEventListener('pointercancel', (e) => endPress(e.pointerId));
    this.canvas.addEventListener('pointerup', (e) => {
      const p = this.presses.get(e.pointerId);
      if (!p) return;
      const { id, previewing } = p;
      endPress(e.pointerId);
      if (!this.scene || this.screen !== 'game' || this.dialog.isOpen) return;
      // After a hold, releasing in place still sends the bus if its preview was green.
      if (previewing && !(this.scene.model.isMovable(id) && this.scene.model.freeBay() >= 0)) return;
      this.activate(id);
    });
    // Any first gesture unlocks audio.
    window.addEventListener('pointerdown', () => this.sfx.unlock(), { once: true });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.back();
    });
  }

  /** A completed tap on lot vehicle `id`. */
  private activate(id: number): void {
    if (!this.scene) return;
    if (this.craneMode) {
      if (this.scene.liftVehicle(id)) {
        this.boosters.crane = (this.boosters.crane ?? 0) + 1; this.refreshHud();
        this.persist();
      }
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

  private frame(t: number): void {
    const dt = this.lastT ? Math.min(0.05, (t - this.lastT) / 1000) : 0.016;
    this.lastT = t;
    if (!this.hidden) {
      if (this.screen === 'game' && this.scene) {
        this.scene.update(dt);
        this.scene.render();
        const m = this.scene.model;
        if (m.status === 'playing' && !this.scene.paused && !this.dialog.isOpen) this.elapsed += dt;
        // HUD shows the true line: passengers already holding a seat are not "waiting".
        this.hud.setLine(m.queue.length - m.qi, m.queue.slice(m.qi, m.qi + 5), this.save.settings.symbols);
        // Tutorial / mechanic tips stay for the whole level, in space reserved above the depot.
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

function prettyDate(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return y && m && d ? `${d} ${months[m - 1]}` : key;
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Stable fingerprint of a level's layout and line (ignores id/meta). */
function levelFingerprint(level: LevelDef): number {
  return hashSeed(JSON.stringify(packLevel({ ...level, id: '', meta: undefined })));
}

function withArticle(word: string): string {
  return (/^[aeiou]/i.test(word) ? 'an ' : 'a ') + word;
}

function colorName(c: number): string {
  const names = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'cyan', 'pink', 'brown'];
  return names[c] ?? 'matching';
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

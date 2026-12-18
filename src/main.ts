import { GameModel, ST_BAY, ST_LOT, type Action } from './core/model';
import type { LevelDef } from './core/types';
import { GameScene, type SceneHooks, type SfxName } from './render/scene';
import { getLevel, LEVEL_COUNT, makeEndlessLevel } from './levels/index';
import { hint } from './gen/solver';
import { mechanicIntro } from './gen/schedule';
import { Sfx, vibrate } from './audio/sfx';
import { loadSave, writeSave, defaultSave, type SaveData, type Settings } from './storage';
import { h } from './ui/dom';
import { hashSeed } from './core/rng';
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
  private tutorialDismissed = false;
  private craneMode = false;
  private levelStart = 0;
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
      const cur = this.save.current;
      const resumeCampaign = !!cur && cur.level > 0 && cur.actions.length > 0;
      const dk = todayKey();
      this.home.setInfo(this.nextCampaignLevel(), resumeCampaign, this.save.endlessBest, dk in this.save.daily ? this.save.daily[dk] : null);
    }
    if (s === 'levels') this.levels.render(this.levelInfos());
    if (s === 'settings') this.settingsScreen.render(this.save.settings);
    if (s === 'fleet') this.fleet.render();
    if (s === 'game') this.layout();
  }

  private nextCampaignLevel(): number {
    const cur = this.save.current;
    if (cur && cur.level > 0) return cur.level;
    return Math.min(this.save.unlocked, LEVEL_COUNT);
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

  /** Android back button / Escape. Returns true when handled (false lets the app exit). */
  private back(): boolean {
    if (this.dialog.isOpen) {
      this.dialog.dismiss();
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
    const cur = this.save.current;
    let actions: Action[] = [];
    if (cur && cur.level === this.levelNum) {
      actions = cur.actions;
      this.boosters = { ...cur.boosters };
    } else {
      this.boosters = { undo: 0, bay: 0, hint: 0 };
    }
    this.begin(level, actions);
  }

  private startEndless(fresh = false): void {
    this.mode = 'endless';
    const cur = this.save.current;
    if (!fresh && cur && cur.level === -1 && cur.seed !== undefined) {
      this.endlessSeed = cur.seed;
      this.endlessK = cur.k ?? 0;
      this.boosters = { ...cur.boosters };
      this.begin(makeEndlessLevel(this.endlessK, this.endlessSeed), cur.actions);
      return;
    }
    if (fresh || !cur || cur.level !== -1) {
      if (!fresh) this.endlessK = 0;
      this.endlessSeed = (Math.random() * 0x7fffffff) | 0;
    }
    this.boosters = { undo: 0, bay: 0, hint: 0 };
    this.begin(makeEndlessLevel(this.endlessK, this.endlessSeed), []);
  }

  private startDaily(): void {
    this.mode = 'daily';
    this.dailyKey = todayKey();
    const seed = hashSeed('daily:' + this.dailyKey);
    const base = makeEndlessLevel(18, seed);
    const level: LevelDef = { ...base, id: 'D-' + this.dailyKey };
    const cur = this.save.current;
    if (cur && cur.level === -2 && cur.seed === seed) {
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
    } catch {
      model = new GameModel(level);
    }
    this.tutorialDismissed = actions.length > 0;
    this.levelStart = performance.now();
    this.setCrane(false);
    if (!this.scene) {
      this.scene = new GameScene(this.canvas, model, this.sceneHooks());
    } else {
      this.scene.resetFromModel(model);
    }
    this.scene.settings = { symbols: this.save.settings.symbols, reducedMotion: this.save.settings.reducedMotion };
    if (this.mode === 'campaign') {
      const tag = level.meta?.tag === 'boss' || this.levelNum % 10 === 0 ? 'Hard' : undefined;
      this.hud.setLevel(`Level ${this.levelNum}`, tag);
    } else if (this.mode === 'endless') {
      this.hud.setLevel(`Endless ${this.endlessK + 1}`, 'Endless');
    } else {
      this.hud.setLevel('Daily depot', this.dailyKey);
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
        this.persist();
        this.refreshHud();
        this.sheet.refresh();
      },
    };
  }

  private persist(): void {
    const sc = this.scene;
    if (this.screen === 'game' && sc && sc.model.status === 'playing') {
      this.save.current = {
        level: this.mode === 'campaign' ? this.levelNum : this.mode === 'endless' ? -1 : -2,
        seed: this.mode === 'endless' ? this.endlessSeed : this.mode === 'daily' ? hashSeed('daily:' + this.dailyKey) : undefined,
        k: this.mode === 'endless' ? this.endlessK : undefined,
        actions: sc.model.actions.slice(),
        boosters: { ...this.boosters },
      };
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
    const secs = Math.round((performance.now() - this.levelStart) / 1000);
    const used = this.boostersUsed();
    return `${moves} moves · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} · ${used ? `${used} booster${used === 1 ? '' : 's'}` : 'no boosters'}`;
  }

  private onWin(): void {
    this.sheet.close();
    this.save.current = null;
    const stars = this.stars();
    if (this.mode === 'campaign') {
      const id = this.level!.id;
      this.save.stars[id] = Math.max(this.save.stars[id] ?? 0, stars);
      this.save.unlocked = Math.max(this.save.unlocked, Math.min(LEVEL_COUNT, this.levelNum + 1));
      writeSave(this.save);
      const last = this.levelNum >= LEVEL_COUNT;
      this.dialog.show({
        tone: 'win',
        stars,
        title: last ? 'Every depot cleared!' : 'Depot cleared!',
        subtitle: this.statsLine(),
        buttons: [
          last
            ? { label: 'Endless mode', icon: 'infinity', kind: 'primary', onClick: () => this.startEndless(true) }
            : { label: `Level ${this.levelNum + 1}`, icon: 'play', kind: 'primary', onClick: () => this.startLevel(this.levelNum + 1) },
          { label: 'Replay', icon: 'restart', kind: 'secondary', onClick: () => this.startLevel(this.levelNum) },
          { label: 'Levels', icon: 'grid', kind: 'ghost', onClick: () => this.go('levels') },
        ],
      });
    } else if (this.mode === 'daily') {
      this.save.daily[this.dailyKey] = Math.max(this.save.daily[this.dailyKey] ?? 0, stars);
      writeSave(this.save);
      const done = Object.keys(this.save.daily).length;
      this.dialog.show({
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
      const streak = this.endlessK + 1;
      this.save.endlessBest = Math.max(this.save.endlessBest, streak);
      writeSave(this.save);
      this.dialog.show({
        tone: 'win',
        stars,
        title: `Streak ${streak}!`,
        subtitle: `${this.statsLine()} · best streak ${this.save.endlessBest}`,
        buttons: [
          {
            label: 'Next depot',
            icon: 'play',
            kind: 'primary',
            onClick: () => {
              this.endlessK++;
              this.startEndless(true);
            },
          },
          { label: 'Home', icon: 'home', kind: 'ghost', onClick: () => this.go('home') },
        ],
      });
    }
  }

  private onLose(): void {
    const m = this.scene!.model;
    const canBay = m.lockedBayCount() > 0;
    const stuck = m.lostReason === 'stuck';
    const canSort = !stuck && m.clone().sortLine();
    this.setCrane(false);
    this.dialog.show({
      tone: 'lose',
      title: stuck ? 'Gridlocked!' : 'Bays are full!',
      subtitle: stuck
        ? 'Nothing left can move.'
        : `The next passenger needs a ${colorName(m.frontColor())} bus and no bay is free.`,
      buttons: [
        { label: 'Undo last move', icon: 'undo', kind: 'primary', onClick: () => this.undo() },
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
    this.boosters.undo++;
    sc.resetFromModel(GameModel.replay(this.level, next));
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
    if (sc.unlockBay()) this.boosters.bay++;
    this.persist();
    this.refreshHud();
  }

  private useHint(): void {
    const sc = this.scene;
    if (!sc || sc.model.status !== 'playing') return;
    const id = hint(sc.model, 160);
    if (id < 0) {
      this.toast.show(sc.model.freeBay() < 0 ? 'No free bay: wait for a bus to fill' : 'Nothing can move: try Undo');
      return;
    }
    this.boosters.hint++;
    sc.showHint(id);
    this.persist();
  }

  private useShuffle(): void {
    const sc = this.scene;
    if (!sc || sc.model.status !== 'playing') return;
    this.setCrane(false);
    if (!sc.shuffle((Math.random() * 0x7fffffff) | 0)) {
      this.toast.show('Nothing to shuffle: no two lot buses of the same size differ in colour');
      return;
    }
    this.boosters.shuffle = (this.boosters.shuffle ?? 0) + 1;
    this.toast.show('Colours re-dealt between same-size buses');
    this.persist();
  }

  private useSort(): void {
    const sc = this.scene;
    if (!sc) return;
    this.setCrane(false);
    if (!sc.sortLine()) {
      this.toast.show('Nobody in the line has a seat on a parked bus');
      return;
    }
    this.boosters.sort = (this.boosters.sort ?? 0) + 1;
    this.persist();
  }

  private toggleCrane(): void {
    const sc = this.scene;
    if (!sc || sc.model.status !== 'playing') return;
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
    this.craneMode = on;
    this.hud.setCraneMode(on);
  }

  private restart(): void {
    if (!this.level || !this.scene) return;
    this.boosters = { undo: 0, bay: 0, hint: 0 };
    this.tutorialDismissed = false;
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
    this.dialog.show({
      title: 'Paused',
      subtitle: this.mode === 'campaign' ? `Level ${this.levelNum}` : this.mode === 'endless' ? `Endless · streak ${this.endlessK}` : `Daily depot ${this.dailyKey}`,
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
    this.dialog.show({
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

  private applySettings(s: Settings, persist = true): void {
    this.save.settings = s;
    this.sfx.enabled = s.sound;
    if (this.scene) this.scene.settings = { symbols: s.symbols, reducedMotion: s.reducedMotion };
    document.documentElement.classList.toggle('reduced-motion', s.reducedMotion);
    if (persist) {
      writeSave(this.save);
      this.settingsScreen.render(s);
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

  private refreshHud(): void {
    const sc = this.scene;
    if (!sc) return;
    const m = sc.model;
    this.hud.setBoosters(m.lockedBayCount(), m.actions.some((a) => a.t !== 'unlock'));
  }

  private layout(): void {
    if (!this.scene) return;
    const top = this.hud.topHeight() + 6;
    const bottom = this.hud.bottomHeight() + 6;
    this.scene.insets = { top, bottom, left: 0, right: 0 };
    this.scene.resize(true);
  }

  private press: { id: number; x: number; y: number; timer: number; previewing: boolean; pointer: number } | null = null;

  private bindInput(): void {
    const HOLD_MS = 300;
    const endPress = () => {
      if (!this.press) return;
      window.clearTimeout(this.press.timer);
      this.scene?.setPreview(-1);
      this.press = null;
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      this.sfx.unlock();
      if (this.screen !== 'game' || !this.scene || this.dialog.isOpen) return;
      if (this.sheet.isOpen) {
        this.sheet.close();
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const id = this.scene.pick(e.clientX - rect.left, e.clientY - rect.top);
      endPress();
      if (id < 0) return;
      const press = { id, x: e.clientX, y: e.clientY, timer: 0, previewing: false, pointer: e.pointerId };
      press.timer = window.setTimeout(() => {
        if (this.press !== press || this.craneMode) return;
        press.previewing = true;
        this.scene?.setPreview(id);
        if (this.save.settings.haptics) vibrate(8);
      }, HOLD_MS);
      this.press = press;
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const p = this.press;
      if (!p || p.pointer !== e.pointerId || p.previewing) return;
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 18) endPress();
    });
    this.canvas.addEventListener('pointercancel', endPress);
    this.canvas.addEventListener('pointerup', (e) => {
      const p = this.press;
      if (!p || p.pointer !== e.pointerId) return;
      const { id, previewing } = p;
      endPress();
      if (previewing || !this.scene || this.screen !== 'game' || this.dialog.isOpen) return;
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
        this.boosters.crane = (this.boosters.crane ?? 0) + 1;
        this.persist();
      }
      this.setCrane(false);
      return;
    }
    const r = this.scene.tapVehicle(id);
    if (r.ok && !this.tutorialDismissed) {
      this.tutorialDismissed = true;
      this.hud.setTutorial(null);
    }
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
        this.hud.setLine(m.queue.length - this.scene.visualQi, m.queue.slice(this.scene.visualQi, this.scene.visualQi + 5));
        const tip = this.tipText();
        if (!this.tutorialDismissed && tip) {
          this.hud.setTutorial(tip, window.innerHeight - this.hud.bottomHeight() - 12);
        } else this.hud.setTutorial(null);
      } else if (this.screen === 'home') {
        this.home.frame(dt);
      }
    }
    requestAnimationFrame((tt) => this.frame(tt));
  }
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

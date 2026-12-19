import { PALETTE } from '../core/palette';
import { h, icon, clearChildren, type ICON } from './dom';

// ───────────────────────────── toast ─────────────────────────────

export class Toast {
  private el: HTMLDivElement;
  private timer = 0;

  constructor(root: HTMLElement) {
    this.el = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
    root.append(this.el);
  }

  show(text: string, ms = 1700): void {
    this.el.textContent = text;
    this.el.classList.add('show');
    window.clearTimeout(this.timer);
    // Long messages wrap onto up to three lines: give them time to be read (~22 chars/s).
    const readMs = Math.min(5000, 900 + text.length * 45);
    this.timer = window.setTimeout(() => this.el.classList.remove('show'), Math.max(ms, readMs));
  }

  hide(): void {
    window.clearTimeout(this.timer);
    this.el.classList.remove('show');
  }
}

// ───────────────────────────── dialog ─────────────────────────────

export interface DialogButton {
  label: string;
  icon?: keyof typeof ICON;
  kind?: 'primary' | 'secondary' | 'ghost' | 'danger';
  /** Small text under the label (e.g. "free"). */
  note?: string;
  onClick: () => void;
}

export interface DialogSpec {
  title: string;
  subtitle?: string;
  body?: Node;
  stars?: number;
  /** How many star slots to show (default 3). */
  maxStars?: number;
  buttons: DialogButton[];
  /** Back button / backdrop tap closes it (calls onDismiss). */
  dismissible?: boolean;
  onDismiss?: () => void;
  tone?: 'win' | 'lose' | 'neutral';
}

export class Dialog {
  private backdrop: HTMLDivElement;
  private card: HTMLDivElement;
  private spec: DialogSpec | null = null;

  constructor(root: HTMLElement) {
    this.card = h('div', { class: 'dialog-card', role: 'dialog', 'aria-modal': 'true' });
    this.backdrop = h('div', { class: 'dialog-backdrop hidden' }, this.card);
    this.backdrop.addEventListener('pointerdown', (e) => {
      if (e.target === this.backdrop && this.spec?.dismissible) this.dismiss();
    });
    root.append(this.backdrop);
  }

  get isOpen(): boolean {
    return this.spec !== null;
  }

  show(spec: DialogSpec): void {
    this.spec = spec;
    clearChildren(this.card);
    this.card.className = `dialog-card tone-${spec.tone ?? 'neutral'}`;
    if (spec.stars !== undefined) {
      const row = h('div', { class: 'stars' });
      for (let i = 0; i < (spec.maxStars ?? 3); i++) {
        const s = icon('star');
        s.classList.add('star', i < spec.stars ? 'on' : 'off');
        s.style.animationDelay = `${0.15 + i * 0.18}s`;
        row.append(s);
      }
      this.card.append(row);
    }
    this.card.append(h('h2', {}, spec.title));
    if (spec.subtitle) this.card.append(h('p', { class: 'sub' }, spec.subtitle));
    if (spec.body) this.card.append(spec.body);
    const btns = h('div', { class: 'dialog-buttons' });
    for (const b of spec.buttons) {
      const el = h(
        'button',
        { class: `btn btn-${b.kind ?? 'secondary'}` },
        b.icon ? icon(b.icon) : null,
        h('span', { class: 'lbl' }, b.label, b.note ? h('small', {}, b.note) : null),
      );
      el.addEventListener('click', () => {
        this.hide();
        b.onClick();
      });
      btns.append(el);
    }
    this.card.append(btns);
    this.backdrop.classList.remove('hidden');
    requestAnimationFrame(() => this.backdrop.classList.add('show'));
  }

  hide(): void {
    this.spec = null;
    this.backdrop.classList.remove('show');
    this.backdrop.classList.add('hidden');
  }

  /** Back-button behaviour. Returns true if handled. */
  dismiss(): boolean {
    if (!this.spec) return false;
    if (this.spec.dismissible) {
      const cb = this.spec.onDismiss;
      this.hide();
      cb?.();
    }
    return true;
  }
}

// ───────────────────────────── HUD ─────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface HudActions {
  menu(): void;
  line(): void;
  hint(): void;
  shuffle(): void;
  sort(): void;
  crane(): void;
  /** One-step undo of the last move ("misclick!"). */
  misclick(): void;
}

export class Hud {
  readonly top: HTMLDivElement;
  readonly bottom: HTMLDivElement;
  private title: HTMLSpanElement;
  private tag: HTMLSpanElement;
  private lineCount: HTMLSpanElement;
  private linePreview: HTMLSpanElement;
  private craneBtn: HTMLButtonElement;
  private misclickBtn: HTMLButtonElement;
  private emergency: HTMLDivElement;
  private fireChip: HTMLSpanElement;
  private medicChip: HTMLSpanElement;
  private emKey = '';
  private maxStars = 3;
  readonly tutorial: HTMLDivElement;
  private starsEl: HTMLSpanElement;
  private starIcons: HTMLSpanElement[] = [];
  private lastLine = -1;
  private lastPreview = '';
  /** Stars currently shown (-1 = indicator hidden) and, after a drop, the count before it. */
  private shownStars = -1;
  private lostFrom = -1;

  constructor(root: HTMLElement, a: HudActions) {
    this.title = h('span', { class: 'hud-title' }, 'Level 1');
    this.tag = h('span', { class: 'hud-tag hidden' });
    this.starsEl = h('span', { class: 'hud-stars hidden', role: 'img' });
    for (let i = 0; i < 3; i++) {
      const s = icon('star');
      this.starIcons.push(s);
      this.starsEl.append(s);
    }
    this.starsEl.addEventListener('animationend', (e) => {
      if (e.target === this.starsEl) this.starsEl.classList.remove('flash');
      else (e.target as Element).classList.remove('lost');
    });
    this.lineCount = h('span', { class: 'line-count' }, '0');
    this.linePreview = h('span', { class: 'line-preview' });
    const lineBtn = h(
      'button',
      { class: 'hud-line', 'aria-label': 'Show the full line', onclick: () => a.line() },
      icon('eye'),
      this.linePreview,
      this.lineCount,
    );
    this.top = h(
      'div',
      { class: 'hud-top hidden' },
      h('button', { class: 'icon-btn', 'aria-label': 'Pause', onclick: () => a.menu() }, icon('pause')),
      h('div', { class: 'hud-center' }, this.title, h('div', { class: 'hud-sub' }, this.tag, this.starsEl)),
      lineBtn,
    );
    const tool = (ic: keyof typeof ICON, label: string, fn: () => void) =>
      h('button', { class: 'tool', onclick: fn }, icon(ic), h('span', {}, label));
    this.craneBtn = tool('crane', 'Crane', () => a.crane());
    this.misclickBtn = tool('undo', 'misclick!', () => a.misclick());
    this.misclickBtn.classList.add('misclick');
    this.bottom = h(
      'div',
      { class: 'hud-bottom hidden' },
      this.misclickBtn,
      tool('shuffle', 'Shuffle', () => a.shuffle()),
      tool('sort', 'Sort', () => a.sort()),
      this.craneBtn,
      tool('hint', 'Hint', () => a.hint()),
    );
    this.tutorial = h('div', { class: 'tutorial hidden' });
    this.fireChip = h('span', { class: 'em-chip fire hidden' });
    this.medicChip = h('span', { class: 'em-chip medic hidden' });
    this.emergency = h('div', { class: 'hud-emergency' }, this.fireChip, this.medicChip);
    // Lives in the title pill's sub-row, so it never overlaps tip banners.
    this.top.querySelector('.hud-sub')?.append(this.emergency);
    root.append(this.top, this.bottom, this.tutorial);
  }

  /** Greys out "misclick!" when there is no fresh move to take back. */
  setMisclick(available: boolean): void {
    this.misclickBtn.classList.toggle('spent', !available);
    this.misclickBtn.setAttribute('aria-disabled', String(!available));
  }

  show(on: boolean): void {
    this.top.classList.toggle('hidden', !on);
    this.bottom.classList.toggle('hidden', !on);
    if (!on) this.tutorial.classList.add('hidden');
  }

  setLevel(title: string, tag?: string, kind?: string): void {
    this.title.textContent = title;
    // A date tag (daily depot, "2026-12-18") is shown as "Dec 18" to leave room for the stars.
    const date = tag ? /^\d{4}-(\d{2})-(\d{2})$/.exec(tag) : null;
    this.tag.textContent = date ? `${MONTHS[Number(date[1]) - 1] ?? date[1]} ${Number(date[2])}` : (tag ?? '');
    this.tag.title = tag ?? '';
    this.tag.classList.toggle('hidden', !tag);
    this.tag.dataset.kind = kind ?? (tag ? tag.toLowerCase() : '');
  }

  /**
   * Stars the player would earn if the level ended now (3 = no boosters used yet).
   * `null` hides the indicator. Use `flashStars()` to call attention to a lost star.
   */
  setStars(n: 0 | 1 | 2 | 3 | null, max = 3): void {
    if (n === null) {
      this.shownStars = this.lostFrom = -1;
      this.starsEl.classList.add('hidden');
      return;
    }
    if (n === this.shownStars && max === this.maxStars) return;
    this.maxStars = max;
    this.lostFrom = this.shownStars > n ? this.shownStars : -1;
    this.shownStars = n;
    this.starIcons.forEach((s, i) => {
      s.classList.toggle('on', i < n);
      s.classList.toggle('hidden', i >= max);
    });
    this.starsEl.setAttribute('aria-label', `${n} of ${max} stars`);
    this.starsEl.classList.remove('hidden');
  }

  /**
   * Emergency chips: firefighters' seconds left (null = clock not running) and
   * paramedics' moves left (null = not running). `*Pending` shows a calm chip while
   * that group is still further back in the line.
   */
  setEmergency(fireLeft: number | null, medicLeft: number | null, firePending: boolean, medicPending: boolean): void {
    const f = fireLeft !== null ? Math.ceil(fireLeft) : -1;
    const key = `${f}|${medicLeft ?? -1}|${firePending}|${medicPending}`;
    if (key === this.emKey) return;
    this.emKey = key;
    this.fireChip.classList.toggle('hidden', !(firePending || fireLeft !== null));
    this.fireChip.classList.toggle('active', fireLeft !== null);
    this.fireChip.classList.toggle('urgent', fireLeft !== null && fireLeft <= 6);
    this.fireChip.textContent = fireLeft !== null ? `🚒 ${Math.max(0, f)}s` : '🚒';
    this.fireChip.title = fireLeft !== null ? 'Seconds left to get the firefighters away' : 'Firefighters further back in the line';
    this.medicChip.classList.toggle('hidden', !(medicPending || medicLeft !== null));
    this.medicChip.classList.toggle('active', medicLeft !== null);
    this.medicChip.classList.toggle('urgent', medicLeft !== null && medicLeft <= 2);
    this.medicChip.textContent = medicLeft !== null ? `🚑 ${medicLeft}` : '🚑';
    this.medicChip.title = medicLeft !== null ? 'Moves left to get the paramedics away' : 'Paramedics further back in the line';
    // The row under the title is narrow: emergency chips take the level tag's place.
    const any = firePending || fireLeft !== null || medicPending || medicLeft !== null;
    this.tag.classList.toggle('em-hidden', any);
  }

  /** Brief pulse of the stars indicator, e.g. right after a booster cost a star. */
  flashStars(): void {
    if (this.shownStars < 0) return;
    const restart = (el: Element, cls: string) => {
      el.classList.remove(cls);
      void (el as HTMLElement).offsetWidth; // restart the CSS animation
      el.classList.add(cls);
    };
    restart(this.starsEl, 'flash');
    for (let i = this.shownStars; i < this.lostFrom && i < this.maxStars; i++) restart(this.starIcons[i], 'lost');
  }

  setLine(waiting: number, next: number[], symbols = false): void {
    if (waiting !== this.lastLine) {
      this.lastLine = waiting;
      this.lineCount.textContent = String(waiting);
    }
    const key = next.join(',') + (symbols ? '|s' : '');
    if (key !== this.lastPreview) {
      this.lastPreview = key;
      clearChildren(this.linePreview);
      for (const c of next) {
        const d = h('i', { class: 'dot' });
        d.style.background = PALETTE[c].base;
        if (symbols) {
          d.textContent = GLYPH_CHAR[PALETTE[c].glyph];
          d.classList.add('glyph');
        }
        this.linePreview.append(d);
      }
    }
  }

  setCraneMode(on: boolean): void {
    this.craneBtn.classList.toggle('armed', on);
  }

  setBoosters(): void {
    /* all boosters are always available (they cost the "no boosters" star) */
  }

  private tutKey = '';

  /** Show a tutorial banner whose BOTTOM edge sits at `bottomPx` (CSS px from the top). */
  setTutorial(text: string | null, bottomPx = 0): void {
    const key = text ? `${text}|${Math.round(bottomPx)}` : '';
    if (key === this.tutKey) return;
    this.tutKey = key;
    if (!text) {
      this.tutorial.classList.add('hidden');
      return;
    }
    this.tutorial.textContent = text;
    this.tutorial.style.top = '';
    this.tutorial.style.bottom = `${Math.max(0, window.innerHeight - bottomPx)}px`;
    this.tutorial.classList.remove('hidden');
  }

  /** Top bar height incl. safe area (CSS px). */
  topHeight(): number {
    return this.top.getBoundingClientRect().height;
  }

  bottomHeight(): number {
    return this.bottom.getBoundingClientRect().height;
  }
}

// ───────────────────────────── full line view ─────────────────────────────

export interface LineState {
  /** One entry per line (three on multi-line levels): the queue and its front index. */
  lines: { queue: readonly number[]; qi: number; active?: boolean }[];
  /** 'lights': only the active (green) line may board. */
  mode: 'single' | 'free' | 'lights';
  /** Free seats per colour on buses already sitting in bays. */
  baySeats: Map<number, number>;
  /** Seats per colour on buses still in the lot (mystery buses counted under "?"). */
  lotSeats: Map<number, number>;
  mysterySeats: number;
  symbols: boolean;
}

const GLYPH_CHAR: Record<string, string> = {
  circle: '●',
  square: '■',
  triangle: '▲',
  diamond: '◆',
  star: '★',
  plus: '✚',
  ring: '○',
  heart: '♥',
  bolt: 'ϟ',
};

/** Geometry of a `.pax-row` (keep in sync with style.css): label width, figure width, gap. */
const PAX_POS_W = 34;
const PAX_W = 22;
const PAX_GAP = 4;

export function paxEl(color: number, symbols: boolean): HTMLElement {
  const el = h('i', { class: 'pax' });
  el.style.setProperty('--c', PALETTE[color].base);
  el.style.setProperty('--cd', PALETTE[color].dark);
  if (symbols) el.dataset.g = GLYPH_CHAR[PALETTE[color].glyph];
  return el;
}

/**
 * Bottom sheet listing EVERY passenger still waiting, in order, with per-colour totals
 * and the seats available for each colour (in bays vs. still in the lot).
 */
export class LineSheet {
  private el: HTMLDivElement;
  /** The sheet's single scroll container: per-colour summary followed by the line itself. */
  private scroller: HTMLDivElement;
  private body: HTMLDivElement;
  private summary: HTMLDivElement;
  private countEl: HTMLSpanElement;
  private modeBtns: Record<'people' | 'runs', HTMLButtonElement>;
  private mode: 'people' | 'runs' = 'people';
  private open = false;
  private lastKey = '';

  constructor(
    root: HTMLElement,
    private getState: () => LineState | null,
    private onClose: () => void,
  ) {
    this.countEl = h('span', { class: 'sheet-count' });
    const seg = (m: 'people' | 'runs', label: string) =>
      h('button', { class: 'seg', onclick: () => this.setMode(m) }, label);
    this.modeBtns = { people: seg('people', 'Everyone'), runs: seg('runs', 'Groups') };
    this.summary = h('div', { class: 'sheet-summary' });
    this.body = h('div', { class: 'sheet-list' });
    this.scroller = h('div', { class: 'sheet-body' }, this.summary, this.body);
    this.el = h(
      'div',
      { class: 'sheet', 'aria-hidden': 'true' },
      h('div', { class: 'sheet-grip' }),
      h(
        'div',
        { class: 'sheet-head' },
        h('div', { class: 'sheet-title' }, h('strong', {}, 'Full line'), this.countEl),
        h('div', { class: 'segs' }, this.modeBtns.people, this.modeBtns.runs),
        h('button', { class: 'icon-btn small', 'aria-label': 'Close', onclick: () => this.close() }, icon('close')),
      ),
      this.scroller,
    );
    root.append(this.el);
    this.setMode('people');
    // People-per-row follows the sheet width (rotation, split screen, desktop resize).
    window.addEventListener('resize', () => this.refresh());
  }

  get isOpen(): boolean {
    return this.open;
  }

  setMode(m: 'people' | 'runs'): void {
    this.mode = m;
    this.modeBtns.people.classList.toggle('on', m === 'people');
    this.modeBtns.runs.classList.toggle('on', m === 'runs');
    this.lastKey = '';
    this.refresh();
    this.scrollToFront();
  }

  toggle(): void {
    if (this.open) this.close();
    else this.show();
  }

  show(): void {
    this.open = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.lastKey = '';
    this.refresh();
    this.scrollToFront();
  }

  /** Scroll back to the top: the summary and the front of the line. */
  scrollToFront(): void {
    this.scroller.scrollTop = 0;
  }

  /**
   * Passengers per row in the "Everyone" view: as many as fit the sheet's width, rounded
   * down to a multiple of 5 so the row labels stay easy to read (1, 11, 21... on phones).
   */
  private perRow(): number {
    const w = this.scroller.clientWidth;
    if (!w) return 10;
    const fit = Math.floor((w - PAX_POS_W) / (PAX_W + PAX_GAP));
    return Math.max(10, Math.min(50, Math.floor(fit / 5) * 5));
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.onClose();
  }

  refresh(): void {
    if (!this.open) return;
    const s = this.getState();
    if (!s) return;
    const perRow = this.mode === 'people' ? this.perRow() : 0;
    const key = `${this.mode}|${perRow}|${s.lines.map((l) => `${l.qi}${l.active ? '!' : ''}`).join(',')}|${s.symbols}|${[...s.baySeats].join(';')}|${[...s.lotSeats].join(';')}|${s.mysterySeats}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    const rests = s.lines.map((l) => l.queue.slice(l.qi));
    const total = rests.reduce((t, r) => t + r.length, 0);
    this.countEl.textContent = `${total} waiting`;

    // Per-colour totals (all lines) in order of first appearance.
    clearChildren(this.summary);
    const counts = new Map<number, number>();
    for (const rest of rests) for (const c of rest) counts.set(c, (counts.get(c) ?? 0) + 1);
    for (const [c, n] of counts) {
      const bay = s.baySeats.get(c) ?? 0;
      const lot = s.lotSeats.get(c) ?? 0;
      this.summary.append(
        h(
          'div',
          { class: 'sum-chip' },
          paxEl(c, s.symbols),
          h('b', {}, `×${n}`),
          h('span', { class: 'sum-seats' }, bay ? `${bay} seat${bay === 1 ? '' : 's'} in bays` : '', bay && lot ? ' · ' : '', lot ? `${lot} seat${lot === 1 ? '' : 's'} in lot` : ''),
        ),
      );
    }
    if (s.mysterySeats) this.summary.append(h('div', { class: 'sum-chip mystery' }, h('b', {}, '?'), h('span', { class: 'sum-seats' }, `${s.mysterySeats} hidden seats`)));
    if (!total) this.summary.append(h('div', { class: 'sum-empty' }, 'Everyone has boarded.'));

    clearChildren(this.body);
    const multi = rests.length > 1;
    rests.forEach((rest, li) => {
      if (multi) {
        const names = ['Left line', 'Middle line', 'Right line'];
        const label = `${names[li] ?? `Line ${li + 1}`} · ${rest.length} waiting`;
        const light = s.mode === 'lights' ? (s.lines[li].active ? ' · green light' : ' · red light') : '';
        this.body.append(h('div', { class: 'line-head' + (s.lines[li].active ? ' on' : '') }, label + light));
      }
      if (this.mode === 'people') {
        for (let r = 0; r * perRow < rest.length; r++) {
          const row = h('div', { class: 'pax-row' }, h('span', { class: 'pos' }, String(r * perRow + 1)));
          for (let k = r * perRow; k < Math.min(rest.length, (r + 1) * perRow); k++) {
            const p = paxEl(rest[k], s.symbols);
            if (k === 0) p.classList.add('front');
            row.append(p);
          }
          this.body.append(row);
        }
      } else {
        const wrap = h('div', { class: 'runs' });
        let i = 0;
        let pos = 1;
        while (i < rest.length) {
          let j = i;
          while (j < rest.length && rest[j] === rest[i]) j++;
          const chip = h('div', { class: 'run' }, h('span', { class: 'pos' }, String(pos)), paxEl(rest[i], s.symbols), h('b', {}, `×${j - i}`));
          chip.style.setProperty('--c', PALETTE[rest[i]].base);
          if (i === 0) chip.classList.add('front');
          wrap.append(chip);
          pos += j - i;
          i = j;
        }
        this.body.append(wrap);
      }
    });
  }
}

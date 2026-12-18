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
    this.timer = window.setTimeout(() => this.el.classList.remove('show'), ms);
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
      for (let i = 0; i < 3; i++) {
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

export interface HudActions {
  menu(): void;
  line(): void;
  undo(): void;
  bay(): void;
  hint(): void;
  shuffle(): void;
  sort(): void;
  crane(): void;
}

export class Hud {
  readonly top: HTMLDivElement;
  readonly bottom: HTMLDivElement;
  private title: HTMLSpanElement;
  private tag: HTMLSpanElement;
  private lineCount: HTMLSpanElement;
  private linePreview: HTMLSpanElement;
  private bayBtn: HTMLButtonElement;
  private bayBadge: HTMLSpanElement;
  private undoBtn: HTMLButtonElement;
  private craneBtn: HTMLButtonElement;
  readonly tutorial: HTMLDivElement;
  private lastLine = -1;
  private lastPreview = '';

  constructor(root: HTMLElement, a: HudActions) {
    this.title = h('span', { class: 'hud-title' }, 'Level 1');
    this.tag = h('span', { class: 'hud-tag hidden' });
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
      h('div', { class: 'hud-center' }, this.title, this.tag),
      lineBtn,
    );
    const tool = (ic: keyof typeof ICON, label: string, fn: () => void) =>
      h('button', { class: 'tool', onclick: fn }, icon(ic), h('span', {}, label));
    this.undoBtn = tool('undo', 'Undo', () => a.undo());
    this.bayBadge = h('span', { class: 'badge' }, '0');
    this.bayBtn = tool('bay', '+Bay', () => a.bay());
    this.bayBtn.append(this.bayBadge);
    this.craneBtn = tool('crane', 'Crane', () => a.crane());
    this.bottom = h(
      'div',
      { class: 'hud-bottom hidden' },
      this.undoBtn,
      this.bayBtn,
      tool('shuffle', 'Shuffle', () => a.shuffle()),
      tool('sort', 'Sort', () => a.sort()),
      this.craneBtn,
      tool('hint', 'Hint', () => a.hint()),
    );
    this.tutorial = h('div', { class: 'tutorial hidden' });
    root.append(this.top, this.bottom, this.tutorial);
  }

  show(on: boolean): void {
    this.top.classList.toggle('hidden', !on);
    this.bottom.classList.toggle('hidden', !on);
    if (!on) this.tutorial.classList.add('hidden');
  }

  setLevel(title: string, tag?: string): void {
    this.title.textContent = title;
    this.tag.textContent = tag ?? '';
    this.tag.classList.toggle('hidden', !tag);
    this.tag.dataset.kind = tag ? tag.toLowerCase() : '';
  }

  setLine(waiting: number, next: number[]): void {
    if (waiting !== this.lastLine) {
      this.lastLine = waiting;
      this.lineCount.textContent = String(waiting);
    }
    const key = next.join(',');
    if (key !== this.lastPreview) {
      this.lastPreview = key;
      clearChildren(this.linePreview);
      for (const c of next) {
        const d = h('i', { class: 'dot' });
        d.style.background = PALETTE[c].base;
        this.linePreview.append(d);
      }
    }
  }

  setCraneMode(on: boolean): void {
    this.craneBtn.classList.toggle('armed', on);
  }

  setBoosters(baysLeft: number, canUndo: boolean): void {
    this.bayBadge.textContent = String(baysLeft);
    this.bayBtn.disabled = baysLeft <= 0;
    this.undoBtn.disabled = !canUndo;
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
  queue: readonly number[];
  /** Index of the passenger at the front of the line. */
  qi: number;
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
    this.body = h('div', { class: 'sheet-body' });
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
      this.summary,
      this.body,
    );
    root.append(this.el);
    this.setMode('people');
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
    const key = `${this.mode}|${s.qi}|${s.symbols}|${[...s.baySeats].join(';')}|${[...s.lotSeats].join(';')}|${s.mysterySeats}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    const rest = s.queue.slice(s.qi);
    this.countEl.textContent = `${rest.length} waiting`;

    // Per-colour totals in order of first appearance.
    clearChildren(this.summary);
    const counts = new Map<number, number>();
    for (const c of rest) counts.set(c, (counts.get(c) ?? 0) + 1);
    for (const [c, n] of counts) {
      const bay = s.baySeats.get(c) ?? 0;
      const lot = s.lotSeats.get(c) ?? 0;
      this.summary.append(
        h(
          'div',
          { class: 'sum-chip' },
          paxEl(c, s.symbols),
          h('b', {}, `×${n}`),
          h('span', { class: 'sum-seats' }, bay ? `${bay} in bays` : '', bay && lot ? ' · ' : '', lot ? `${lot} in lot` : ''),
        ),
      );
    }
    if (s.mysterySeats) this.summary.append(h('div', { class: 'sum-chip mystery' }, h('b', {}, '?'), h('span', { class: 'sum-seats' }, `${s.mysterySeats} hidden seats`)));
    if (!rest.length) this.summary.append(h('div', { class: 'sum-empty' }, 'Everyone has boarded.'));

    clearChildren(this.body);
    if (this.mode === 'people') {
      const PER_ROW = 10;
      for (let r = 0; r * PER_ROW < rest.length; r++) {
        const row = h('div', { class: 'pax-row' }, h('span', { class: 'pos' }, String(r * PER_ROW + 1)));
        for (let k = r * PER_ROW; k < Math.min(rest.length, (r + 1) * PER_ROW); k++) {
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
  }
}

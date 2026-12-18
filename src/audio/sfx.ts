/**
 * Tiny synthesised sound effects (WebAudio, no asset files). The AudioContext is created
 * lazily on the first user gesture, as mobile browsers require.
 */
import type { SfxName } from '../render/scene';

type Wave = OscillatorType;

export class Sfx {
  enabled = true;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastBoard = 0;

  /** Call from a user gesture handler. */
  unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(this.ctx.destination);
      const len = Math.floor(this.ctx.sampleRate * 0.5);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  suspend(): void {
    if (this.ctx && this.ctx.state === 'running') void this.ctx.suspend();
  }

  resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
  }

  private tone(freq: number, dur: number, wave: Wave, vol: number, at = 0, slideTo?: number): void {
    const c = this.ctx!;
    const t = c.currentTime + at;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = wave;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private noise(dur: number, vol: number, f0: number, f1: number, at = 0): void {
    const c = this.ctx!;
    const t = c.currentTime + at;
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = c.createBiquadFilter();
    filt.type = 'bandpass';
    filt.Q.value = 1.2;
    filt.frequency.setValueAtTime(f0, t);
    filt.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filt).connect(g).connect(this.master!);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  play(name: SfxName, arg = 0): void {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    switch (name) {
      case 'tap':
        this.tone(900, 0.04, 'square', 0.08);
        break;
      case 'go':
        this.noise(0.35, 0.25, 300, 1400);
        this.tone(220, 0.25, 'sawtooth', 0.05, 0, 440);
        break;
      case 'bump':
        this.tone(110, 0.18, 'sine', 0.5, 0.1, 55);
        this.noise(0.08, 0.3, 800, 300, 0.1);
        break;
      case 'board': {
        const now = this.ctx.currentTime;
        if (now - this.lastBoard < 0.035) return;
        this.lastBoard = now;
        this.tone(520 + arg * 520, 0.07, 'triangle', 0.18);
        break;
      }
      case 'park':
        this.noise(0.12, 0.08, 500, 200);
        break;
      case 'depart':
        this.tone(392, 0.16, 'square', 0.07);
        this.tone(330, 0.22, 'square', 0.07, 0.17);
        this.noise(0.5, 0.15, 400, 1600, 0.05);
        break;
      case 'nobay':
        this.tone(160, 0.22, 'square', 0.1);
        this.tone(150, 0.22, 'square', 0.1, 0.12);
        break;
      case 'clamp':
        this.tone(240, 0.06, 'square', 0.12);
        this.tone(200, 0.08, 'square', 0.12, 0.07);
        break;
      case 'reveal':
        this.tone(660, 0.1, 'sine', 0.15, 0, 990);
        break;
      case 'unlock':
        [660, 880, 1320].forEach((f, i) => this.tone(f, 0.18, 'triangle', 0.16, i * 0.07));
        break;
      case 'shuffle':
        for (let i = 0; i < 6; i++) this.tone(300 + ((i * 7) % 5) * 120, 0.06, 'square', 0.06, i * 0.045);
        break;
      case 'sort':
        [440, 554, 659].forEach((f, i) => this.tone(f, 0.09, 'triangle', 0.14, i * 0.06));
        break;
      case 'crane':
        this.tone(140, 0.9, 'sawtooth', 0.04, 0, 90);
        this.noise(0.9, 0.08, 200, 500);
        break;
      case 'win':
        [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.28, 'triangle', 0.2, i * 0.09));
        break;
      case 'lose':
        [392, 349, 311, 262].forEach((f, i) => this.tone(f, 0.3, 'sine', 0.2, i * 0.16));
        break;
    }
  }
}

/** Vibrate via the Android bridge when present, else the web Vibration API. */
export function vibrate(ms: number): void {
  const w = window as unknown as { GDNative?: { vibrate?: (ms: number) => void } };
  try {
    if (w.GDNative?.vibrate) w.GDNative.vibrate(ms);
    else if (navigator.vibrate) navigator.vibrate(ms);
  } catch {
    /* ignore */
  }
}

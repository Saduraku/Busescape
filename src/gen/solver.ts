/** STUB - replaced by the real solver. Signatures are the contract. */
import type { GameModel } from '../core/model';

export interface SolveResult {
  status: 'solved' | 'unsolvable' | 'unknown';
  /** Winning tap sequence from the given state (when solved). */
  taps: number[];
  nodes: number;
}

export function solve(start: GameModel, opts: { maxNodes?: number; timeMs?: number } = {}): SolveResult {
  void opts;
  void start;
  return { status: 'unknown', taps: [], nodes: 0 };
}

/** Best vehicle to tap next, or -1 if none can move. */
export function hint(model: GameModel, timeMs = 150): number {
  void timeMs;
  const t = model.tappable();
  return t.length ? t[0] : -1;
}

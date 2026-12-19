/**
 * Campaign-wide schedule shared by the generator, the UI (fleet / how-to gating, tips)
 * and the tests. Mechanics unlock in this order: firefighters, paramedics, mystery buses,
 * car parks, key/lock pairs, double-deckers. Multi-line levels appear about 1 in 10 levels.
 */
export const CAMPAIGN_LEVELS = 600;

export const UNLOCK = {
  // Gradual progression; the double-decker is the last mechanic, at level 110.
  fire: 12,
  ambulance: 24,
  mystery: 40,
  carPark: 60,
  keys: 85,
  double: 110,
  /** Multi-line levels: 'free' type from here, 'lights' type from `multiLights`. */
  multiFree: 18,
  multiLights: 48,
} as const;

export type Feature = keyof typeof UNLOCK;

export function unlocked(feature: Feature, level: number): boolean {
  return level >= UNLOCK[feature];
}

/** Square lot side for campaign level n: grows fast, maximum (15) from level 30. */
export const MAX_LOT = 15;
export function lotSizeFor(n: number): number {
  if (n <= 2) return 6;
  if (n <= 5) return 7;
  // 8 at L6 rising to 15 by L30.
  return Math.min(MAX_LOT, 8 + Math.floor(((n - 6) * 7) / 24));
}

/** Multi-line type for level n (about one level in ten), else null. */
export function multiLineFor(n: number): 'free' | 'lights' | null {
  if (n < UNLOCK.multiFree) return null;
  if (n === UNLOCK.multiFree) return 'free';
  if (n === UNLOCK.multiLights) return 'lights';
  if (n % 10 !== 7) return null;
  if (n < UNLOCK.multiLights) return 'free';
  return Math.floor(n / 10) % 2 === 0 ? 'lights' : 'free';
}

/**
 * Bays at the start of level n: 4 normally; in every block of 50 levels one level starts
 * with 5 and one with 3 (never on x0 / x5 levels or tutorials). Spread deterministically.
 */
export function baysFor(n: number): number {
  if (n <= 5) return n === 3 ? 3 : 4;
  const block = Math.floor((n - 1) / 50);
  // Never on x0 / x5 levels (narrow-solution and boss levels): nudge to the next level.
  const nudge = (k: number) => (k % 5 === 0 ? k + 1 : k);
  const five = nudge(block * 50 + 11 + ((block * 17) % 27));
  let three = nudge(block * 50 + 13 + ((block * 23 + 11) % 29));
  if (three === five) three = nudge(three + 2);
  if (n === five) return 5;
  if (n === three) return 3;
  return 4;
}

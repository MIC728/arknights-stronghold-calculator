/**
 * Pure scheduling and gating helpers for report CV recognition.
 * Kept free of OpenCV/ORT/Worker/JSON imports so `node --test` can run them directly.
 */

/** Early-exit thresholds during fallback covenant icon sweep (stricter than ICON_PRIMARY_OK). */
export const ICON_SWEEP_OK = 0.85;
export const ICON_SWEEP_MARGIN = 0.20;
/** Vertical center offsets searched when the box is too tight (detector box drift). */
export const ICON_DY_SEARCH = 10;

export interface IconSweepStep {
  readonly radius: number;
  readonly dy: number;
  readonly trackDy: boolean;
}

/** Coarse-to-fine sweep steps evaluated when the primary box-center pass is weak. */
export function iconSweepCoarseSteps(radius: number, maxSide: number): IconSweepStep[] {
  const steps: IconSweepStep[] = [];
  for (const dy of [2, -2, 4, -4]) {
    if (dy <= ICON_DY_SEARCH && -dy <= ICON_DY_SEARCH) {
      steps.push({ radius, dy, trackDy: true });
    }
  }
  // Check wide center passes early so clipped wide emblems can exit before outer offsets.
  for (const frac of [0.43, 0.47]) {
    const wideRadius = maxSide * frac;
    if (wideRadius > radius + 1) steps.push({ radius: wideRadius, dy: 0, trackDy: false });
  }
  for (const dy of [6, -6, 8, -8, 10, -10]) {
    if (Math.abs(dy) <= ICON_DY_SEARCH) steps.push({ radius, dy, trackDy: true });
  }
  return steps;
}

/** Fine ±1 vertical steps around the best coarse offset, followed by shifted wide passes. */
export function iconSweepTailSteps(
  radius: number,
  maxSide: number,
  bestDy: number,
  visitedDy: ReadonlySet<number>,
): IconSweepStep[] {
  const steps: IconSweepStep[] = [];
  for (const dy of [bestDy - 1, bestDy + 1]) {
    if (Math.abs(dy) <= ICON_DY_SEARCH && !visitedDy.has(dy)) {
      steps.push({ radius, dy, trackDy: true });
    }
  }
  for (const frac of [0.43, 0.47]) {
    const wideRadius = maxSide * frac;
    if (wideRadius <= radius + 1) continue;
    for (const dy of [-4, 4]) {
      steps.push({ radius: wideRadius, dy, trackDy: false });
    }
  }
  return steps;
}

/** Return the top two scores seen across `scores` (`-Infinity` when fewer than two exist). */
export function topTwoScores(scores: Iterable<number>): readonly [number, number] {
  let first = -Infinity;
  let second = -Infinity;
  for (const value of scores) {
    if (value > first) {
      second = first;
      first = value;
    } else if (value > second) {
      second = value;
    }
  }
  return [first, second];
}

/** Stop the fallback sweep once one icon clearly leads every other icon. */
export function shouldStopIconSweep(scores: Iterable<number>): boolean {
  const [first, second] = topTwoScores(scores);
  return first >= ICON_SWEEP_OK && second > -Infinity && first - second >= ICON_SWEEP_MARGIN;
}

export interface PortraitMatchLike {
  readonly top: unknown | null;
  readonly candidates: readonly { readonly score: number }[];
}

/**
 * Accept a hint-shortlisted portrait match only when it clears the full score
 * and margin gates (no relaxed margin shortcut on an incomplete candidate set).
 */
export function shouldAcceptHintPortrait(
  result: PortraitMatchLike,
  minScore: number,
  minMargin: number,
): boolean {
  if (!result.top || result.candidates.length < 2) return false;
  const first = result.candidates[0]!.score;
  const second = result.candidates[1]!.score;
  return first >= minScore && first - second >= minMargin;
}

/** Decide whether to warm the identity worker pool while covenants run. */
export function shouldWarmIdentityPool(
  layout: string,
  cardCount: number,
  equipmentCount: number,
  minParallelTasks: number,
): boolean {
  if (layout === 'battle') return false;
  if (equipmentCount >= minParallelTasks) return true;
  return layout === 'web_report' && cardCount + equipmentCount >= minParallelTasks;
}

/** Split report cards into main-thread fast fields vs. pool/identity tasks. */
export function partitionReportCards<T extends { readonly operator_id: string | null }>(
  cards: readonly T[],
  fullArt: boolean,
  layout: string,
): { readonly localCards: T[]; readonly poolCards: T[] } {
  if (fullArt) return { localCards: [], poolCards: [] };
  if (layout === 'web_report') return { localCards: [], poolCards: [...cards] };
  const localCards: T[] = [];
  const poolCards: T[] = [];
  for (const card of cards) {
    if (card.operator_id) localCards.push(card);
    else poolCards.push(card);
  }
  return { localCards, poolCards };
}

/**
 * Only precompute the 503-row head descriptor bank when at least one unresolved
 * card lacks embedding shortlist hints (e.g. `portrait-v1` unavailable).
 */
export function shouldPreloadHeadDescriptors(
  layout: string,
  hasFeatures: boolean,
  portraitModel: boolean,
  unresolvedCards: readonly { readonly portraitHints?: readonly string[] }[],
): boolean {
  if (hasFeatures || layout === 'battle' || unresolvedCards.length === 0) return false;
  if (!portraitModel && layout !== 'game_report') return false;
  return unresolvedCards.some((card) => !card.portraitHints || card.portraitHints.length < 2);
}

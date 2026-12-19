/**
 * Pure spatial & semantic deduplication for covenant detections.
 *
 * `detector.ts` skips the same-kind `MERGE_IOU` pass whenever the portrait /
 * all-in-one model is active (leaving only `NMS_IOU = 0.70`). Overlapping or
 * nested covenant boxes (IoU 0.45–0.70, IoS >= 0.75) would otherwise slip
 * through, steal `covenant_level`/`covenant_stacks` marks in `linkCovenantText`,
 * and surface duplicate cards in the UI.
 */

export type BoxLike = readonly [number, number, number, number];

export const COVENANT_DEDUP_IOU = 0.45;
export const COVENANT_DEDUP_IOS = 0.75;

export interface CovenantBoxLike {
  readonly xyxy: BoxLike;
  readonly score: number;
}

export interface CovenantFieldLike {
  readonly id: string | null;
  readonly stacks_status: string;
  readonly level: number | null;
  readonly icon_candidates: readonly { readonly score: number }[];
  readonly detection_score: number;
}

export function covenantOverlap(a: BoxLike, b: BoxLike): boolean {
  const ix = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  if (inter <= 0) return false;
  const areaA = Math.max(1e-6, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1e-6, (b[2] - b[0]) * (b[3] - b[1]));
  if (inter / Math.max(1e-6, areaA + areaB - inter) >= COVENANT_DEDUP_IOU) return true;
  return inter / Math.min(areaA, areaB) >= COVENANT_DEDUP_IOS;
}

/** Suppresses overlapping/nested raw covenant boxes, keeping the highest-score box. */
export function dedupCovenantBoxes<T extends CovenantBoxLike>(boxes: readonly T[]): T[] {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const kept: T[] = [];
  for (const box of sorted) {
    if (!kept.some((seen) => covenantOverlap(seen.xyxy, box.xyxy))) {
      kept.push(box);
    }
  }
  return kept;
}

export function isBetterCovenantField(candidate: CovenantFieldLike, current: CovenantFieldLike): boolean {
  const candId = candidate.id !== null ? 1 : 0;
  const currId = current.id !== null ? 1 : 0;
  if (candId !== currId) return candId > currId;

  const candStacks = candidate.stacks_status === 'read' ? 1 : 0;
  const currStacks = current.stacks_status === 'read' ? 1 : 0;
  if (candStacks !== currStacks) return candStacks > currStacks;

  const candLevel = candidate.level !== null ? 1 : 0;
  const currLevel = current.level !== null ? 1 : 0;
  if (candLevel !== currLevel) return candLevel > currLevel;

  const candIcon = candidate.icon_candidates[0]?.score ?? -1;
  const currIcon = current.icon_candidates[0]?.score ?? -1;
  if (candIcon !== currIcon) return candIcon > currIcon;

  return candidate.detection_score > current.detection_score;
}

/**
 * Collapses matched covenant pairs that share a non-null `id` or overlap
 * spatially (e.g. after `refineCovenant`), keeping the richest/highest-scoring
 * entry at the earliest reading-order slot.
 */
export function dedupCovenantResults<D extends { readonly xyxy: BoxLike }, F extends CovenantFieldLike>(
  pairs: readonly [D, F][],
): [D, F][] {
  const kept: [D, F][] = [];
  for (const pair of pairs) {
    const [det, fields] = pair;
    const matched: number[] = [];
    for (let i = 0; i < kept.length; i++) {
      const [seenDet, seenFields] = kept[i]!;
      const sameId = fields.id !== null && seenFields.id === fields.id;
      if (sameId || covenantOverlap(seenDet.xyxy, det.xyxy)) {
        matched.push(i);
      }
    }
    if (matched.length === 0) {
      kept.push(pair);
      continue;
    }
    let winner = pair;
    for (const idx of matched) {
      const existing = kept[idx]!;
      if (isBetterCovenantField(existing[1], winner[1])) {
        winner = existing;
      }
    }
    const target = matched[0]!;
    kept[target] = winner;
    for (let k = matched.length - 1; k >= 1; k--) {
      kept.splice(matched[k]!, 1);
    }
  }
  return kept;
}

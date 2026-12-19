/**
 * Pure geometry helpers for reconstructing report card frames from portrait and
 * equipment detections.
 *
 * When a `game_report` row has no detected equipment tiles (e.g. all slots are
 * empty `NO INFO`), collapsing the frame bottom to `y0 + width` drops below the
 * `1.1 * width` tall-card threshold and skips the native face-matching path.
 * Across anchored native reports, `(slotTop - unanchoredY0) / unanchoredWidth`
 * clusters around 1.20–1.24 (median ~1.22).
 */
import type { CvScene } from '../api/cv.ts';

export const UNANCHORED_NATIVE_CARD_HEIGHT = 1.22;

export function cardFrameBottom(
  layout: CvScene,
  y0: number,
  width: number,
  slotTop: number | undefined,
  rowSlotCenterY: number | undefined,
): number {
  if (layout !== 'game_report') return y0 + width;
  if (slotTop !== undefined) return slotTop;
  if (rowSlotCenterY !== undefined) return rowSlotCenterY - width * 0.22;
  return y0 + width * UNANCHORED_NATIVE_CARD_HEIGHT;
}

export function tallNativeCard(box: readonly [number, number, number, number]): boolean {
  const [x0, y0, x1, y1] = box;
  return y1 - y0 > 1.1 * (x1 - x0);
}

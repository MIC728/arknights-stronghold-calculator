/** One owner's single-stack, positive-duration buffs with unmodified Q32 time.
 * The caller supplies the snapshot eligible for this Tick. Forced removals,
 * refreshes and mutations of the snapshot during callbacks are out of scope. */
export interface TimedBuff {
  readonly onEventPriority: number;
  readonly attachmentSequence: number;
  remainingQ32: number;
  onDisable(): void;
  onLateTick?(): void;
  onFinish(): void;
}

/** Ordinary expiry only. Each attachment has a unique sequence within its owner. */
export function tickTimedBuffs(snapshot: readonly TimedBuff[], stepQ32: number) {
  const ordered = [...snapshot].sort((a, b) =>
    b.onEventPriority - a.onEventPriority || a.attachmentSequence - b.attachmentSequence);
  for (const buff of ordered) {
    buff.remainingQ32 -= stepQ32;
    if (buff.remainingQ32 <= 0) buff.onDisable();
  }
  for (const buff of ordered) buff.onLateTick?.();
  for (let i = ordered.length - 1; i >= 0; i--) {
    const buff = ordered[i]!;
    if (buff.remainingQ32 <= 0) buff.onFinish();
  }
}

/** Single stack, positive lifetime, fixed unmodified step. Frame zero is the mount. */
export function expiryOffset(lifetimeQ32: number, stepQ32: number, firstTick: 'mount' | 'next') {
  return Math.ceil(lifetimeQ32 / stepQ32) - (firstTick === 'mount' ? 1 : 0);
}

export type TimeDisplay = 'frame' | 'real';

export const PLAYBACK_SPEED = 1.5;

export const displaySeconds = (seconds: number, mode: TimeDisplay): number =>
  mode === 'real' ? seconds / PLAYBACK_SPEED : seconds;

/**
 * DPS 始终按帧时间（模拟秒）显示。
 *
 * 「实际时间」只缩放时间轴（`displaySeconds`），不影响 DPS：切换模式时
 * 每秒伤害必须保持同一口径，不能乘 1.5。
 */
export const displayDps = (dps: number, _mode: TimeDisplay): number => dps;

/** Keep the original timestamps in the report and format them only at the point of display. */
export const timeNumber = (seconds: number, mode: TimeDisplay, digits = 2): string =>
  String(Number(displaySeconds(seconds, mode).toFixed(digits)));

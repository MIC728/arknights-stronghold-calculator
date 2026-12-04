export type TimeDisplay = 'frame' | 'real';

export const PLAYBACK_SPEED = 1.5;

export const displaySeconds = (seconds: number, mode: TimeDisplay): number =>
  mode === 'real' ? seconds / PLAYBACK_SPEED : seconds;

/** Convert damage per simulated second to damage per second in the selected time mode. */
export const displayDps = (dps: number, mode: TimeDisplay): number =>
  mode === 'real' ? dps * PLAYBACK_SPEED : dps;

/** Keep the original timestamps in the report and format them only at the point of display. */
export const timeNumber = (seconds: number, mode: TimeDisplay, digits = 2): string =>
  String(Number(displaySeconds(seconds, mode).toFixed(digits)));

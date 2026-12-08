/**
 * Lightweight CV timing instrumentation.
 *
 * Logs with the `[cv:perf]` prefix so worker/main-thread entries can be filtered
 * in DevTools. This module must stay dependency-free.
 */
export type TimingDetail = Readonly<Record<string, number | string | boolean>>;

export const now = (): number => performance.now();

export function logTiming(name: string, startedAt: number, detail?: TimingDetail): number {
  const ms = performance.now() - startedAt;
  if (detail) console.info(`[cv:perf] ${name} ${ms.toFixed(1)}ms`, detail);
  else console.info(`[cv:perf] ${name} ${ms.toFixed(1)}ms`);
  return ms;
}

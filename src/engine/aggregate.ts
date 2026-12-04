import type { DpsBucket, PhaseMetrics, SkillDamageSample } from '../domain/report.ts';

export interface TimedDamage {
  readonly t: number;
  readonly amount: number;
  readonly modelId: string;
  readonly hitWeight?: number;
  readonly primaryAttack?: boolean;
}

/** 单次命中最高伤害；同一事件的 amount 已按 hitWeight 汇总，因此要除回去。 */
export function maxHitDamage(events: readonly TimedDamage[]): number {
  let best = 0;
  for (const event of events) {
    const hits = event.hitWeight ?? 1;
    if (hits > 0) best = Math.max(best, event.amount / hits);
  }
  return best;
}

export function summarizeSkillDamage(events: readonly TimedDamage[],
  sample: Pick<SkillDamageSample, 'kind' | 'start' | 'end'>): SkillDamageSample {  const byModel = new Map<string, { hits: number; damage: number }>();
  let damage = 0;
  let attackDamage = 0;
  let attackHits = 0;
  for (const event of events) {
    const hits = event.hitWeight ?? 1;
    const row = byModel.get(event.modelId) ?? { hits: 0, damage: 0 };
    row.hits += hits;
    row.damage += event.amount;
    byModel.set(event.modelId, row);
    damage += event.amount;
    if (event.primaryAttack) {
      attackDamage += event.amount;
      attackHits += hits;
    }
  }
  return { ...sample, damage, dph: attackHits ? attackDamage / attackHits : null,
    byModel: [...byModel].map(([modelId, row]) => ({ modelId, ...row, share: damage > 0 ? row.damage / damage : 0 })) };
}

/** 命中与帧边界可能由不同浮点运算得到，在整数帧附近按同一边界归桶。 */
function snapBucketIndex(index: number): number {
  const nearest = Math.round(index);
  return Math.abs(index - nearest) <= 4 * Number.EPSILON * Math.max(1, Math.abs(index)) ? nearest : index;
}

export function damageBuckets(events: readonly TimedDamage[], duration: number, seconds: number): DpsBucket[] {
  if (!(seconds > 0) || !(duration > 0)) return [];
  const width = Math.min(seconds, duration);
  const damage = new Float64Array(Math.ceil(snapBucketIndex(duration / width)));
  for (const event of events) {
    if (event.t < 0 || event.t >= duration) continue;
    const index = Math.min(damage.length - 1, Math.floor(snapBucketIndex(event.t / width)));
    damage[index] = damage[index]! + event.amount;
  }
  return Array.from(damage, (amount, index) => {
    const start = index * width;
    const end = index === damage.length - 1 ? duration : (index + 1) * width;
    return { start, end, damage: amount, dps: amount / (end - start) };
  });
}

/**
 * 最大滑动窗口及其伤害。
 *
 * 命中时刻已排序；窗口起点取在某个命中上即为最优（金额非负）。
 */
export function peakDamageWindow<T extends TimedDamage>(
  events: readonly T[],
  window: number,
  start = 0,
  end = Number.POSITIVE_INFINITY,
  onPeakHit?: (event: T) => void,
): { start: number; end: number; damage: number; dps: number } {
  const width = Math.min(window, end - start);
  if (!(width > 0)) return { start, end: start, damage: 0, dps: 0 };
  const xs = events.filter((e) => e.t >= start && e.t < end);
  let best = 0;
  let bestStart = start;
  let bestLo = 0, bestHi = -1;
  let sum = 0;
  let lo = 0;
  for (let hi = 0; hi < xs.length; hi++) {
    const cur = xs[hi];
    if (!cur) continue;
    sum += cur.amount;
    while (lo <= hi) {
      const head = xs[lo];
      if (!head) break;
      // 同一逻辑帧的时间戳和窗口右边界可以由不同浮点运算得到。
      if (cur.t + 1e-9 < head.t + width) break;
      sum -= head.amount;
      lo++;
    }
    if (sum > best) {
      best = sum;
      bestStart = Math.max(start, Math.min(xs[lo]!.t, end - width));
      bestLo = lo;
      bestHi = hi;
    }
  }
  if (onPeakHit) {
    for (let i = bestLo; i <= bestHi; i++) onPeakHit(xs[i]!);
  }
  return { start: bestStart, end: Math.min(end, bestStart + width), damage: best, dps: best / width };
}

export function maxWindowDamage(
  events: readonly TimedDamage[],
  window: number,
  start = 0,
  end = Number.POSITIVE_INFINITY,
): number {
  return peakDamageWindow(events, window, start, end).damage;
}

export interface MetricsOptions {
  readonly start: number;
  readonly end: number;
  /** 峰值窗口长度（秒） */
  readonly window: number;
  readonly skillUptime?: number;
}

export function metricsOf(
  events: readonly TimedDamage[],
  opts: MetricsOptions,
): PhaseMetrics {
  const duration = Math.max(0, opts.end - opts.start);
  const inRange = events.filter((e) => e.t >= opts.start && e.t < opts.end);
  const totalDamage = inRange.reduce((a, e) => a + e.amount, 0);
  const peak = peakDamageWindow(events, opts.window, opts.start, opts.end);
  return {
    sustained: duration > 0 ? totalDamage / duration : 0,
    peakBurst: peak.dps,
    skillUptime: opts.skillUptime ?? 0,
    totalDamage,
    duration,
    hits: inRange.reduce((sum, e) => sum + (e.hitWeight ?? 1), 0),
  };
}

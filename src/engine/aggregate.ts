import type { DamageAtom, DamageType } from '../domain/damage.ts';
import type { DpsBucket, PeakHitSummary, PhaseMetrics, SkillDamageSample } from '../domain/report.ts';

export interface TimedDamage {
  readonly t: number;
  readonly amount: number;
  readonly modelId: string;
  readonly byType?: Readonly<Record<DamageType, number>>;
  readonly hitWeight?: number;
  readonly primaryAttack?: boolean;
  /** 保留离散概率分支时，直接用于单发极值与分布统计。 */
  readonly atoms?: readonly DamageAtom[];
  /** 共命运事件组标识：同组父/子事件共享同一随机判定，用于精确聚合协方差。 */
  readonly correlationId?: number;
  /** 同一关联组内，共用一次随机判定的互斥子段（如同一次溅射的备选目标）。 */
  readonly exclusiveRoll?: number;
}

export interface DamageDistributionStats {
  readonly mean: number;
  readonly variance: number;
  readonly stdDev: number;
  readonly maxHit: number;
}

/**
 * 基于事件中保留的离散 `atoms` 分布汇总整段时间的伤害均值、方差、标准差与单发极值。
 * - 单次事件内部各分支互斥（含 `1 - sum(prob)` 的未命中分支）；
 * - 带有相同 `correlationId` 的共命运父/子事件按全方差公式合并分支协方差；
 * - 不同独立事件组之间按独立累加方差。
 */
export function damageDistributionStats(events: readonly TimedDamage[]): DamageDistributionStats {
  let mean = 0;
  let variance = 0;
  const correlated = new Map<number, TimedDamage[]>();
  for (const event of events) {
    mean += event.amount;
    if (event.correlationId !== undefined) {
      const group = correlated.get(event.correlationId);
      if (group) group.push(event);
      else correlated.set(event.correlationId, [event]);
    } else {
      variance += independentDamageVariance(event);
    }
  }

  for (const group of correlated.values()) {
    if (group.length === 1) {
      variance += independentDamageVariance(group[0]!);
      continue;
    }
    variance += correlatedDamageVariance(group);
  }
  return { mean, variance, stdDev: Math.sqrt(variance), maxHit: maxHitDamage(events) };
}

function independentDamageVariance(event: TimedDamage): number {
  if (event.atoms?.length) {
    let mean = 0;
    let second = 0;
    for (const { prob, damage } of event.atoms) {
      if (!(prob > 0)) continue;
      mean += prob * damage;
      second += prob * damage * damage;
    }
    return Math.max(0, second - mean * mean);
  }
  const hits = event.hitWeight ?? 1;
  if (!(hits > 0 && hits < 1)) return 0;
  const single = event.amount / hits;
  return hits * (1 - hits) * single * single;
}

function correlatedDamageVariance(events: readonly TimedDamage[]): number {
  const root = events.find((event) => event.atoms?.length && event.atoms.every((atom) => atom.parentIndex === undefined));
  type Moments = { mean: number; second: number };
  type Branch = { prob: number; damage: number; rolls: Map<number | TimedDamage, Moments> };
  const branches = new Map<number, Branch>();
  root?.atoms?.forEach(({ prob, damage }, index) => branches.set(index, { prob, damage, rolls: new Map() }));
  let independentVariance = 0;
  for (const child of events) {
    if (child === root) continue;
    const atoms = child.atoms?.filter((atom) => atom.prob > 0);
    if (!atoms?.length || atoms.some(({ parentIndex, parentProb }) =>
      parentIndex === undefined || !((branches.get(parentIndex)?.prob ?? parentProb ?? 0) > 0))) {
      independentVariance += independentDamageVariance(child);
      continue;
    }
    for (const atom of atoms) {
      const index = atom.parentIndex!;
      let branch = branches.get(index);
      if (!branch) {
        branch = { prob: atom.parentProb!, damage: 0, rolls: new Map() };
        branches.set(index, branch);
      }
      // 同一个事件内的倍率分支，以及一次随机选敌的备选结果，均互斥。
      const roll = child.exclusiveRoll ?? child;
      const moments = branch.rolls.get(roll) ?? { mean: 0, second: 0 };
      const chance = atom.prob / branch.prob;
      moments.mean += chance * atom.damage;
      moments.second += chance * atom.damage * atom.damage;
      branch.rolls.set(roll, moments);
    }
  }
  let mean = 0;
  let second = 0;
  for (const branch of branches.values()) {
    if (!(branch.prob > 0)) continue;
    let conditionalMean = branch.damage;
    let conditionalVariance = 0;
    for (const roll of branch.rolls.values()) {
      conditionalMean += roll.mean;
      conditionalVariance += Math.max(0, roll.second - roll.mean * roll.mean);
    }
    mean += branch.prob * conditionalMean;
    second += branch.prob * (conditionalMean * conditionalMean + conditionalVariance);
  }
  return independentVariance + Math.max(0, second - mean * mean);
}

function dominantDamageType(byType?: Readonly<Record<DamageType, number>>): DamageType {
  if (!byType) return 'physical';
  let bestType: DamageType = 'physical';
  let bestVal = -1;
  for (const type of ['physical', 'arts', 'true', 'element'] as const) {
    const val = byType[type] ?? 0;
    if (val > bestVal) {
      bestVal = val;
      bestType = type;
    }
  }
  return bestType;
}

/** 单次命中最高伤害明细（含来源、伤害类型与时刻）：优先取离散分支中的真实单发极值，无分支时回退到均伤还原。 */
export function maxHitSummary(events: readonly TimedDamage[]): PeakHitSummary | undefined {
  let best: PeakHitSummary | undefined;
  for (const event of events) {
    if (event.atoms && event.atoms.length > 0) {
      for (const atom of event.atoms) {
        if (atom.prob > 0 && atom.damage > (best?.amount ?? 0)) {
          best = { amount: atom.damage, t: event.t, modelId: event.modelId, damageType: atom.type };
        }
      }
      continue;
    }
    const hits = event.hitWeight ?? 1;
    if (hits > 0) {
      const single = event.amount / hits;
      if (single > (best?.amount ?? 0)) {
        best = { amount: single, t: event.t, modelId: event.modelId, damageType: dominantDamageType(event.byType) };
      }
    }
  }
  return best;
}

/** 单次命中最高伤害：优先取离散分支中的真实单发极值，无分支时回退到均伤还原。 */
export function maxHitDamage(events: readonly TimedDamage[]): number {
  return maxHitSummary(events)?.amount ?? 0;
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

/**
 * 比较快照的构建：把一次引擎结算结果（逐帧曲线 + 指标 + 完整编队）冻结成
 * 可跨队对比、可 JSON 存储的快照。比较页只读快照，不重算。
 *
 * 契约见 ./types.ts（冻结，勿改）。
 */
import type { Draft, DraftMember } from '../state/draft.ts';
import { buildCurves } from '../api/engine.ts';
import type { EvaluateResult, MemberResult, ScenarioSettings } from '../api/engine.ts';
import type { DpsReport, SkillRoundSample, TeamPeak } from '../../../src/domain/report.ts';
import {
  COMPARE_CURVE_STEP,
  COMPARE_PEAK_SECONDS,
  COMPARE_SNAPSHOT_VERSION,
} from './types.ts';
import type {
  CompareCurve,
  CompareMetrics,
  CompareSnapshot,
  CompareTrend,
  FirstCycleKind,
  FirstCycleSample,
  PeakSample,
  TeamPeakSample,
} from './types.ts';

/** 降采样：按 COMPARE_CURVE_STEP 把逐帧伤害聚合到桶内，尾部空桶裁掉。 */
function downsampleSeries(series: readonly { start: number; damage: number }[], step: number): CompareCurve {
  if (!series.length) {
    return { step, damage: [], start: 0 };
  }
  const firstStart = series[0]!.start;
  // 用「写入标记」区分「有帧落入但伤害为 0」与「从未写入」的尾部空桶。
  const buckets: number[] = [];
  let lastWritten = -1;
  for (const bucket of series) {
    const index = Math.floor((bucket.start - firstStart) / step);
    if (index < 0) continue;
    while (buckets.length <= index) buckets.push(0);
    buckets[index] = (buckets[index] ?? 0) + bucket.damage;
    if (index > lastWritten) lastWritten = index;
  }
  const damage = buckets.slice(0, lastWritten + 1).map((value) => Math.round(value * 10) / 10);
  return { step, damage, start: firstStart };
}

/** 主C自身在给定窗口长度下的滑动峰值。 */
function ownPeak(curve: CompareCurve, seconds: number): PeakSample {
  const damageArr = curve.damage;
  const windowBuckets = Math.max(1, Math.round(seconds / curve.step));
  if (!damageArr.length) {
    return { seconds, dps: 0, damage: 0, start: curve.start, end: curve.start };
  }
  if (windowBuckets >= damageArr.length) {
    let total = 0;
    for (const value of damageArr) total += value;
    // 曲线比请求窗口短（战斗提前结束 / duration 很短）：实际不存在 `seconds` 长的窗口，
    // 因此分母用曲线真实跨度而非请求窗口，避免虚构窗口、系统性低估短战峰值。
    // `seconds` 字段保留请求值，供 UI 按窗口长度选取样本。
    const span = damageArr.length * curve.step;
    return {
      seconds,
      dps: span > 0 ? total / span : 0,
      damage: total,
      start: curve.start,
      end: curve.start + span,
    };
  }
  let sum = 0;
  for (let i = 0; i < windowBuckets; i++) sum += damageArr[i] ?? 0;
  let bestSum = sum;
  let bestIndex = 0;
  for (let i = windowBuckets; i < damageArr.length; i++) {
    sum += (damageArr[i] ?? 0) - (damageArr[i - windowBuckets] ?? 0);
    if (sum > bestSum) {
      bestSum = sum;
      bestIndex = i - windowBuckets + 1;
    }
  }
  const start = curve.start + bestIndex * curve.step;
  const end = Math.min(curve.start + (bestIndex + windowBuckets) * curve.step, curve.start + damageArr.length * curve.step);
  return { seconds, dps: bestSum / seconds, damage: bestSum, start, end };
}

function toPeaks(report: DpsReport, curve: CompareCurve): PeakSample[] {
  const bySeconds = new Map(report.peaks?.map((peak) => [peak.seconds, peak]));
  return COMPARE_PEAK_SECONDS.map((seconds) => {
    const exact = bySeconds.get(seconds);
    return exact ? { seconds, dps: exact.dps, damage: exact.damage, start: exact.start, end: exact.end } : ownPeak(curve, seconds);
  });
}

function fromRound(round: SkillRoundSample, fallback: boolean): FirstCycleSample {
  const kind: FirstCycleKind =
    round.kind === 'complete' || round.kind === 'partial' || round.kind === 'sustained' ? round.kind : 'window';
  const start = round.start;
  const end = round.end;
  const span = end - start;
  const damage = round.damage;
  return { kind, start, end, damage, dps: span > 0 ? damage / span : null, fallback };
}

/**
 * 第一周期：优先用耐久预演的首轮（不被击破截断，跨队一致），
 * 其次实战首轮，最后用固定窗口从曲线回退。
 */
function firstCycle(report: DpsReport, curve: CompareCurve): FirstCycleSample | null {
  const preview = report.skillRounds?.[0];
  if (preview) return fromRound(preview, false);
  const observed = report.observedSkillRounds?.[0];
  if (observed) return fromRound(observed, false);

  const curveEnd = curve.start + curve.damage.length * curve.step;
  if (!curve.damage.length) return null;
  const period = report.metrics.period;
  const rawLen = Number.isFinite(period) ? period : 10;
  const windowLen = Math.min(Math.max(rawLen, 1), 30);
  const start = curve.start;
  const end = Math.min(start + windowLen, curveEnd);
  // 从降采样曲线累加窗口内伤害。
  let damage = 0;
  for (let i = 0; i < curve.damage.length; i++) {
    const bucketStart = curve.start + i * curve.step;
    if (bucketStart >= end) break;
    damage += curve.damage[i] ?? 0;
  }
  damage = Math.round(damage * 10) / 10;
  const span = end - start;
  return { kind: 'window', start, end, damage, dps: span > 0 ? damage / span : null, fallback: true };
}

function normalizeWarnings(warnings: unknown): string[] {
  if (!Array.isArray(warnings)) return [];
  const out: string[] = [];
  for (const item of warnings) {
    if (item == null) continue;
    if (typeof item === 'string') {
      out.push(item);
    } else if (typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const text = obj.text ?? obj.message ?? obj.msg;
      if (typeof text === 'string') out.push(text);
      else {
        try {
          out.push(JSON.stringify(item));
        } catch {
          out.push(String(item));
        }
      }
    } else {
      out.push(String(item));
    }
  }
  return out;
}

function toTeamPeaks(peaks: readonly TeamPeak[], slotId: string): TeamPeakSample[] {
  return peaks.map((peak) => ({
    seconds: peak.seconds,
    dps: peak.dps,
    damage: peak.damage,
    start: peak.start,
    end: peak.end,
    subjectDamage: peak.damageBySlot[slotId] ?? 0,
  }));
}

function buildMetrics(report: DpsReport, curve: CompareCurve, subjectPeaks: PeakSample[], result: EvaluateResult, slotId: string): CompareMetrics {
  const period = report.metrics.period;
  const sampled = report.sampling?.member;
  return {
    steadyDps: sampled?.steadyDps ?? report.metrics.steadyDps,
    battleDamage: sampled?.battleDamage ?? report.metrics.battleDamage,
    activeDps: report.metrics.activeDps,
    cycleDps: report.metrics.cycleDps,
    cyclePeriod: Number.isFinite(period) ? period : null,
    coverage: report.metrics.coverage,
    firstCycle: firstCycle(report, curve),
    peaks: subjectPeaks,
    teamSteadyDps: result.totals.steadyDps,
    teamPeaks: toTeamPeaks(result.totals.peaks, slotId),
    maxHit: report.maxHit,
  };
}

/** 深度复制，带 JSON 回退。 */
function deepCopy<T>(value: T): T {
  try {
    if (typeof structuredClone === 'function') return structuredClone(value);
  } catch {
    /* fall through */
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 剥离 CV 专用痕迹，但保留 slotId 身份（与 detachScreenshot 不同）。 */
function stripCvArtifacts(draft: Draft): Draft {
  return {
    ...draft,
    scene: null,
    imageSize: null,
    capturedAt: null,
    members: draft.members.map((m: DraftMember) => ({ ...m, bbox: null })),
    covenants: draft.covenants.map((c) => ({ ...c, bbox: null })),
  };
}

function autoLabel(subject: MemberResult): string {
  return subject.name || subject.operatorId || '未命名';
}

/** 用引擎同一套余弦窗平滑（buildCurves 'trend'）生成展示趋势线，避免与编队页错位。 */
function buildTrend(member: MemberResult): CompareTrend {
  const points = buildCurves([member], 'trend', new Set<string>()).perMember[0]?.points ?? [];
  if (!points.length) return { step: 0.5, start: 0, end: 0, dps: [] };
  // dpsTrend 内部固定 step = 0.5；仅最后一点被夹到 end，其余应等距。
  const step = 0.5;
  const start = points[0]!.t;
  const end = points[points.length - 1]!.t;
  for (let i = 1; i < points.length - 1; i++) {
    const expected = Math.min(start + i * step, end);
    if (Math.abs(points[i]!.t - expected) > 1e-6) {
      throw new Error(`compare trend points 步长非均匀：第 ${i} 点 t=${points[i]!.t}，期望 ${expected}`);
    }
  }
  return {
    step,
    start,
    end,
    dps: points.map((point) => Math.round(point.v * 10) / 10),
  };
}

/**
 * 由 MemberResult + 结算结果计算单成员快照的「可重建字段」（不含 id/createdAt/label 等身份字段）。
 * buildSnapshots 与 rebuildSnapshot 共用，保证两条路径不会漂移。
 */
function buildSnapshotFields(member: MemberResult, result: EvaluateResult, slotId: string) {
  const report = member.report;
  const curve = downsampleSeries(report.series ?? [], COMPARE_CURVE_STEP);
  const peaks = toPeaks(report, curve);
  const metrics = buildMetrics(report, curve, peaks, result, slotId);
  return {
    operatorId: member.operatorId,
    operatorName: member.name,
    frameSeconds: result.frameSeconds,
    curve,
    trend: buildTrend(member),
    metrics,
    warnings: normalizeWarnings(report.warnings),
  };
}

/**
 * 把一次结算结果冻结成若干快照（每个 slotId 一份）。
 * 无匹配 MemberResult 的 slotId 会被跳过。
 */
export function buildSnapshots(args: {
  draft: Draft;
  settings: ScenarioSettings;
  result: EvaluateResult;
  slotIds: readonly string[];
  label?: string;
  now?: number;
}): CompareSnapshot[] {
  const { draft, settings, result, slotIds } = args;
  const createdAt = args.now ?? Date.now();
  const bySlot = new Map<string, MemberResult>();
  for (const member of result.members) bySlot.set(member.slotId, member);

  const baseDraft = stripCvArtifacts(deepCopy(draft));
  const baseSettings = deepCopy(settings);
  const snapshots: CompareSnapshot[] = [];

  for (const slotId of slotIds) {
    const member = bySlot.get(slotId);
    if (!member) continue;
    const fields = buildSnapshotFields(member, result, slotId);
    snapshots.push({
      version: COMPARE_SNAPSHOT_VERSION,
      id: globalThis.crypto.randomUUID(),
      createdAt,
      label: args.label ?? autoLabel(member),
      slotId,
      ...fields,
      draft: deepCopy(baseDraft),
      settings: deepCopy(baseSettings),
    });
  }
  return snapshots;
}

/**
 * 从当前工作区重建既有快照（返回编辑后再回比较页）。保留 id/createdAt/version/slotId，
 * 刷新数据与 updatedAt。slot 中已不存在该成员（被移除或换了干员）时返回 null。
 */
export function rebuildSnapshot(
  existing: CompareSnapshot,
  args: { draft: Draft; settings: ScenarioSettings; result: EvaluateResult; now?: number },
): CompareSnapshot | null {
  const { draft, settings, result } = args;
  const member = result.members.find((m) => m.slotId === existing.slotId);
  if (!member) return null;
  const fields = buildSnapshotFields(member, result, existing.slotId);

  // 标签：空或曾等于旧自动名 => 视为自动生成，跟随新干员名；否则保留用户自定义。
  const autoGenerated = !existing.label || existing.label === existing.operatorName;
  const label = autoGenerated ? autoLabel(member) : existing.label;

  return {
    ...existing,
    version: COMPARE_SNAPSHOT_VERSION,
    operatorId: fields.operatorId,
    operatorName: fields.operatorName,
    frameSeconds: fields.frameSeconds,
    curve: fields.curve,
    trend: fields.trend,
    metrics: fields.metrics,
    warnings: fields.warnings,
    draft: stripCvArtifacts(deepCopy(draft)),
    settings: deepCopy(settings),
    label,
    updatedAt: args.now ?? Date.now(),
  };
}

/** 把降采样曲线还原为 (t, v) 折线点。 */
export function curvePoints(curve: CompareCurve, mode: 'dps' | 'damage'): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  for (let i = 0; i < curve.damage.length; i++) {
    const damage = curve.damage[i] ?? 0;
    out.push({
      t: curve.start + i * curve.step,
      v: mode === 'dps' ? damage / curve.step : damage,
    });
  }
  return out;
}

/** 展示趋势线的 (t, v) 折线点；最后一点被夹到 trend.end。 */
export function trendPoints(snapshot: CompareSnapshot): { t: number; v: number }[] {
  const { step, start, end, dps } = snapshot.trend;
  return dps.map((v, i) => ({ t: Math.min(start + i * step, end), v }));
}

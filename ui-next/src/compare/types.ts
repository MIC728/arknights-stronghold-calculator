/**
 * 伤害比较（跨队伍 / 同队主C 对比）的数据契约。
 *
 * 比较页**不重算**：加入比较时把「曲线 + 指标 + 完整编队配置」一起冻结成快照，
 * 之后比较页只读快照。快照里的 draft / settings 是完整副本，用于「返回编辑」时
 * 原样恢复（潜能、干员、装备、Buff、Boss、假设参数全部保留）。
 */
import type { Draft } from '../state/draft';
import type { ScenarioSettings } from '../api/engine';

/** 快照结构版本。字段语义不兼容变更时递增，读取端按版本丢弃旧数据。 */
export const COMPARE_SNAPSHOT_VERSION = 2;

/** 峰值窗口（秒）。与引擎 PEAK_WINDOWS 对齐，跨队比较必须标注窗口长度。 */
export const COMPARE_PEAK_SECONDS = [1, 2, 3, 4, 5] as const;
export type ComparePeakSeconds = (typeof COMPARE_PEAK_SECONDS)[number];

/** 曲线采样步长（秒）。引擎逐帧（1/20~1/30s）输出，这里降采样后存储。 */
export const COMPARE_CURVE_STEP = 0.1;

/** 第一周期的来源类型。 */
export type FirstCycleKind =
  /** 技能完整释放一轮 */
  | 'complete'
  /** 技能被战斗时长截断 */
  | 'partial'
  /** 持续型技能，无明确轮次 */
  | 'sustained'
  /** 无技能轮次数据，用固定窗口从曲线回退计算 */
  | 'window';

/** 第一周期样本。窗口长度因主C而异，比较时必须同时展示 seconds。 */
export interface FirstCycleSample {
  kind: FirstCycleKind;
  /** 窗口起止（秒） */
  start: number;
  end: number;
  /** 窗口内该主C造成的伤害 */
  damage: number;
  /** damage / (end - start)；窗口长度为 0（瞬发）时为 null */
  dps: number | null;
  /** true 表示不是真实技能轮次，而是固定窗口回退 */
  fallback: boolean;
}

/** 某主C自身在某窗口长度下的峰值。 */
export interface PeakSample {
  seconds: number;
  dps: number;
  damage: number;
  start: number;
  end: number;
}

/** 降采样后的伤害曲线。dps[i] = damage[i] / step。 */
export interface CompareCurve {
  step: number;
  /** 每个 step 桶内的伤害合计，长度 = 桶数 */
  damage: number[];
  /** 第 0 个桶的起始秒 */
  start: number;
}

/**
 * 展示用 DPS 趋势线：与编队配置页的 DPS 趋势同一算法
 * （`buildCurves(members, 'trend', …)` 的余弦窗平滑，步长 0.5s），
 * 避免 0.1s 原始采样画成锯齿阶梯。峰值计算仍然只用 curve.damage。
 */
export interface CompareTrend {
  step: number;
  /** 第 0 个点的时间（秒） */
  start: number;
  /**
   * 曲线终点（秒）。第 i 个点的时间 = min(start + i * step, end)：
   * 最后一个点会被夹到 end，因此不能只用 start + i * step 推算。
   */
  end: number;
  /** 每个点的 DPS */
  dps: number[];
}

/** 全队层面在某个窗口长度下的峰值，附带该主C在全队最优窗口内的贡献。 */
export interface TeamPeakSample {
  seconds: number;
  dps: number;
  damage: number;
  start: number;
  end: number;
  /** 该主C在全队最优窗口内的伤害（不是该主C自己的最优窗口） */
  subjectDamage: number;
}

export interface CompareMetrics {
  /** 该主C自身稳态 DPS（battleDamage / combatDuration） */
  steadyDps: number;
  battleDamage: number;
  activeDps: number;
  cycleDps: number;
  /** 技能周期（秒）；持续型/无周期为 null（不可 JSON 序列化为 Infinity） */
  cyclePeriod: number | null;
  /** 技能覆盖率 0..1 */
  coverage: number;
  firstCycle: FirstCycleSample | null;
  /** 该主C自身的峰值，按 COMPARE_PEAK_SECONDS 各一项 */
  peaks: PeakSample[];
  /** 全队稳态 DPS */
  teamSteadyDps: number;
  teamPeaks: TeamPeakSample[];
  /** 该主C单次最大伤害 */
  maxHit: number;
}

export interface CompareSnapshot {
  version: number;
  id: string;
  createdAt: number;
  /**
   * 最近一次从工作区重建的时间（返回编辑后再回到比较页会自动回写）。
   * 缺省表示仍是「加入比较」时冻结的那份数据。
   */
  updatedAt?: number;
  /** 用户可读标签（队伍名 / 自动生成） */
  label: string;
  /** 主C 在 draft.members 中的 slotId */
  slotId: string;
  operatorId: string;
  operatorName: string;
  /** 完整编队配置副本，用于返回编辑 */
  draft: Draft;
  /** 完整假设参数副本（含 Boss） */
  settings: ScenarioSettings;
  /** 引擎帧长（秒），仅作诊断信息 */
  frameSeconds: number;
  curve: CompareCurve;
  /** 展示用平滑趋势线（峰值计算不使用） */
  trend: CompareTrend;
  metrics: CompareMetrics;
  /** 计算告警（引擎 warnings）。数据层保留，比较页不展示。 */
  warnings: string[];
}

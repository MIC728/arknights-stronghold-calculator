import type { DamageType } from './damage.ts';

export type PhaseKey = 'wave' | 'boss';

export interface TeamPeak {
  readonly seconds: number;
  readonly start: number;
  readonly end: number;
  readonly damage: number;
  readonly dps: number;
  /** 同一峰值窗口内各上阵位的伤害。 */
  readonly damageBySlot: Readonly<Record<string, number>>;
}

export interface PhaseMetrics {
  /**
   * 总伤害 / 时长。
   * @deprecated 整场平均由 `metrics.battleDps` 提供。
   */
  readonly sustained: number;
  /** 最大滑动窗口 DPS */
  readonly peakBurst: number;
  /** 技能覆盖比例 0..1 */
  readonly skillUptime: number;
  readonly totalDamage: number;
  readonly duration: number;
  /** 使用期望结算时，命中数可含小数。 */
  readonly hits: number;
}

export interface ModelBreakdown {
  /** 产出模型 id，例如 `attack.normal`、`sbell2.golden.s3.m1`、`covenant:arcaneShip` */
  readonly modelId: string;
  readonly hits: number;
  readonly damage: number;
  /** 该模型伤害占总伤害的比例 0..1；总伤害为 0 时为 0 */
  readonly share: number;
}

export interface SkillDamageSample {
  readonly kind: 'complete' | 'partial' | 'sustained';
  readonly start: number;
  readonly end: number;
  /** 技能内主攻击的每击期望伤害。没有主攻击时为空。 */
  readonly dph: number | null;
  readonly damage: number;
  readonly byModel: readonly ModelBreakdown[];
}

export interface SkillBuffCoverage {
  readonly src: string;
  readonly k: string;
  readonly coverage: number;
  readonly spans: readonly { readonly start: number; readonly end: number; readonly v: number }[];
}

export interface PeakHitSummary {
  readonly amount: number;
  readonly t: number;
  readonly modelId: string;
  readonly damageType: DamageType;
}

/** 一次施放的伤害、首帧面板、攻击方修饰覆盖和目标减益覆盖。 */
export interface SkillRoundSample extends SkillDamageSample {
  readonly castIndex: number;
  readonly endedByClear?: boolean;
  readonly dps: number | null;
  readonly tailDamage: number;
  readonly buffs: readonly SkillBuffCoverage[];
  /** 本轮技能窗口内目标生效的减益覆盖（减防、减法抗、脆弱、易伤等）。 */
  readonly targetDebuffs?: readonly SkillBuffCoverage[];
  readonly panel: PanelSnapshot | null;
}

/** 时间轴切片，用于画 DPS 曲线 */
export interface DpsBucket {
  readonly start: number;
  readonly end: number;
  readonly damage: number;
  readonly dps: number;
}

/**
 * 周期参考与实战指标。
 */
export interface CycleMetrics {
  /** 理论技能内 DPS。战斗模型按参考技能窗口的总伤害 ÷ 总时长。 */
  readonly activeDps: number;
  /** 实战稳态 DPS，整场伤害除以全队实际交战时长。 */
  readonly steadyDps: number;
  /** 理论完整周期 DPS，包含充能期伤害。 */
  readonly cycleDps: number;
  /** 稳态周期（秒）；`Infinity` 表示无限持续技能，没有周期 */
  readonly period: number;
  /** 技能覆盖比例 0..1；无限技能 = 1 */
  readonly coverage: number;
  /** 整场总伤害（只依赖回合表，不依赖分桶） */
  readonly battleDamage: number;
  /** 整场平均 = battleDamage ÷ 战斗时长（**会随窗口变化**，不要当理论值） */
  readonly battleDps: number;
}

/** 该成员在战斗中实际收到的支援/鼓舞（窗口型），用于 UI 展示覆盖率。 */
export interface SupportBuff {
  readonly src: string;
  readonly k: string;
  readonly v: number;
  readonly start: number;
  readonly end: number;
}

export interface SampleDamage {
  readonly battleDamage: number;
  readonly steadyDps: number;
  readonly battleDps: number;
}

export interface SamplingReport {
  readonly method: 'exact' | 'mc';
  readonly samples: number;
  readonly budget: number;
  readonly effectiveDraws: number;
  readonly representativeIndex: number;
  readonly representativeCleared: boolean;
  /** 代表战斗每轮的绝对时间。未击破则 clearedAt 缺省。 */
  readonly representativeRanges: readonly { start: number; end: number; clearedAt?: number }[];
  readonly combatDuration: number;
  /** 所有独立轮次都清场的概率。 */
  readonly clearProbability: number;
  /** 仅成功样本的平均交战时长。 */
  readonly meanClearDuration: number | null;
  readonly team: SampleDamage;
  readonly member: SampleDamage & {
    readonly byType: Record<DamageType, number>;
    readonly byModel: readonly ModelBreakdown[];
    readonly share: number;
  };
}

/** 单人精确峰值窗口（按逐帧伤害事件滑窗计算，非降采样曲线）。 */
export interface MemberPeak {
  readonly seconds: number;
  readonly start: number;
  readonly end: number;
  readonly damage: number;
  readonly dps: number;
}

export interface DpsReport {
  /** 仅概率统计。其余实战字段始终来自同一场战斗。 */
  readonly sampling?: SamplingReport;
  readonly operator: { readonly id: string; readonly name: string };
  readonly byType: Record<DamageType, number>;
  readonly byModel: readonly ModelBreakdown[];
  /** 本场单次命中的最高伤害（按 1 hit 计算，不含同一事件的多段合计） */
  readonly maxHit: number;
  /** 本场最高单次命中的来源、伤害类型与发生时刻。 */
  readonly maxHitDetail?: PeakHitSummary;
  /** 与全队峰值同口径的单人精确峰值窗口（仅在传入 peakWindows 时计算）。 */
  readonly peaks?: readonly MemberPeak[];
  /** 首次完整施放的伤害，或仅观察到的技能片段。 */
  readonly skillDamage?: SkillDamageSample;
  /** 耐久目标预演的逐轮技能。 */
  readonly skillRounds?: readonly SkillRoundSample[];
  /** 实战逐轮技能，击破时截断当轮，保留击破帧的伤害。 */
  readonly observedSkillRounds?: readonly SkillRoundSample[];
  readonly phases: Record<PhaseKey, PhaseMetrics>;
  readonly overall: PhaseMetrics;
  /** 周期参考及实战指标。 */
  readonly metrics: CycleMetrics;
  /** 结算所用的目标快照，便于核对减益是否生效 */
  readonly target?: {
    readonly def: number;
    readonly res: number;
    /** 分伤害类型的等效脆弱%，含通用与对应类型脆弱的乘算结果。 */
    readonly fragility: Readonly<Record<DamageType, number>>;
    readonly flags: readonly string[];
  };
  /** 公式假设、未实现的模型、数据缺失等，必须能显示给用户 */
  readonly warnings: readonly string[];
  /** 时间轴切片（DPS 曲线） */
  readonly series?: readonly DpsBucket[];
  /** 战斗引擎在对应时刻采集的面板。 */
  readonly panel: PanelDetail;
  readonly battle: {
    /** 全队共用的实际交战时长，击破后停止计时。多个独立相位分别计时后相加。 */
    readonly combatDuration: number;
    readonly skillWindows: readonly { readonly start: number; readonly end: number }[];
    readonly skillCasts: readonly number[];
    readonly covenantStacks: Readonly<Record<string, number>>;
    readonly ursusTemporaryStacks: number;
    readonly healing: number;
    readonly selfLifeLoss: number;
    /** 该成员实际收到的支援/鼓舞（含窗口） */
    readonly support: readonly SupportBuff[];
  };
}

/** 引擎实际使用的面板快照，供 UI 展示，避免前端重复推导管线。 */
export interface PanelSnapshot {
  readonly at: number;
  readonly atk: number;
  readonly def: number;
  readonly maxHp: number;
  readonly interval: number;
  /** 该相位帧率下，一次攻击实际隔多少帧。无常规攻击循环时为 null。 */
  readonly intervalFrames: number | null;
  readonly intervalSource: 'profile' | 'table' | 'formula' | null;
  readonly tickRate: number;
  readonly aspd: number;
  readonly atkPctTotal: number;
  readonly damageMult: number;
  readonly penPhys: number;
  readonly penArts: number;
  readonly ignoreDefPct: number;
  readonly critRate: number;
  readonly critDmg: number;
  /** 归并后的修饰符（同类取最高已处理） */
  readonly modifiers: readonly { readonly k: string; readonly v: number; readonly src: string }[];
}

export interface PanelDetail {
  /** 数据表面板（对首批干员已含模组固定属性） */
  readonly frame: {
    readonly atk: number;
    readonly def: number;
    readonly maxHp: number;
    readonly res: number;
    readonly interval: number;
  };
  readonly atStart: PanelSnapshot;
  /** 首个技能窗口中点；无技能窗口时为 null */
  readonly inSkill: PanelSnapshot | null;
}

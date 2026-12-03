import type { DamageType } from './damage.ts';

export type PhaseKey = 'wave' | 'boss';

export interface TeamPeak {
  readonly seconds: number;
  readonly start: number;
  readonly end: number;
  readonly damage: number;
  readonly dps: number;
}

export interface PhaseMetrics {
  /**
   * 总伤害 / 时长。
   * @deprecated 这是「整场平均」，会随观测窗口变化。用 `report.metrics.steadyDps`
   * 做干员间比较，用 `metrics.battleDps` 才是这个值的正确语义。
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

/** 耐久目标上一次施放的伤害、首帧面板和攻击方修饰覆盖。 */
export interface SkillRoundSample extends SkillDamageSample {
  readonly castIndex: number;
  readonly dps: number | null;
  readonly tailDamage: number;
  readonly buffs: readonly SkillBuffCoverage[];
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
 * 周期 / 稳态指标。
 *
 * 这三个数的区别是本引擎最容易误读的地方，务必按定义使用：
 *   activeDps  技能内速率   —— 与观测窗口无关（理论值）
 *   steadyDps  一个完整周期  —— 与观测窗口无关（可比较的主指标）
 *   battleDps  整场平均      —— **依赖战斗时长**，旧 `overall.sustained` 的语义
 */
export interface CycleMetrics {
  /** 理论技能内 DPS。战斗模型按参考技能窗口的总伤害 ÷ 总时长。 */
  readonly activeDps: number;
  /** 稳态 DPS。战斗模型按参考完整周期平均，包含充能期伤害。 */
  readonly steadyDps: number;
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

export interface DpsReport {
  readonly operator: { readonly id: string; readonly name: string };
  readonly byType: Record<DamageType, number>;
  readonly byModel: readonly ModelBreakdown[];
  /** 本场单次命中的最高伤害（按 1 hit 计算，不含同一事件的多段合计） */
  readonly maxHit: number;
  /** 首次完整施放的伤害，或仅观察到的技能片段。 */
  readonly skillDamage?: SkillDamageSample;
  readonly skillRounds?: readonly SkillRoundSample[];
  readonly phases: Record<PhaseKey, PhaseMetrics>;
  readonly overall: PhaseMetrics;
  /** 周期 / 稳态指标。**与观测窗口无关**，用于干员间比较。 */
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
  /** 该相位帧率下，一次攻击实际隔多少帧 */
  readonly intervalFrames: number;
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

/** 场景：分相位、分帧率、目标参数、公式假设 */

import type { TargetDefense, TargetImmunity } from './target.ts';

/**
 * 逻辑帧率。卫戍协议道中 30 帧、Boss 阶段 20 帧。
 * 帧率决定攻速/时长的量化网格，因此是场景参数而不是全局常量。
 */
export type TickRate = 30 | 20;

export type RoundingMode = 'ceil' | 'round' | 'floor';

export interface Phase {
  readonly kind: 'wave' | 'boss';
  readonly tickRate: TickRate;
  /** 秒 */
  readonly duration: number;
}

export interface TargetProfile {
  readonly def: number;
  readonly res: number;
  /** 元素抗性，缺省 0 */
  readonly elementRes?: number;
  /** 损伤抵抗 EP_RESISTANCE，降低元素条累积，缺省 0。 */
  readonly elementBuildupRes?: number;
  /**
   * 本地血量：自己客户端上显示与结算的那一份。
   * 单人模式即为唯一血量；多人 Boss 还有一份全队血量（见 hpPooled）。
   */
  readonly hp: number;
  /** 多人 Boss 的全队/服务器血量。缺省视为等于 hp（单人） */
  readonly hpPooled?: number;
  /**
   * 「按血量百分比」类效果以哪一份血量为基准。
   *
   * 默认 'local'：多人 Boss 的本地血量与全队血量不一致，而 PRTS 只记载了
   * 「领袖轮所有玩家剩余的目标生命值合并」，并未记载 Boss 血量的判定口径。
   * 因此这一项**只能是估算**，报告里必须带 warning。
   */
  readonly hpRatioBasis?: 'local' | 'pooled';
  /** 谢拉格对冻结目标额外加成 */
  readonly isFrozen?: boolean;
  readonly freezeImmune?: boolean;
  readonly immunities?: readonly TargetImmunity[];
  readonly defenses?: readonly TargetDefense[];
  readonly modelNotes?: readonly string[];
  /**
   * 目标的**固定弱点**类型（客户端 `common_weak_damage_flag` + `weak_damage_type`：
   * 1 = PHYSICAL，2 = MAGICAL）。
   *
   * 弱点伤害的选型顺序是「先看目标有没有固定弱点，有就直接用；否则比较理论物理/法术」。
   * 木桩通常没有固定弱点，留空即可。
   */
  readonly weakness?: 'physical' | 'arts';
  readonly size?: 'normal' | 'elite' | 'boss';
  /** 来自哪个预设（targets.json），便于 UI 回显 */
  readonly presetId?: string;
}

/** 百分比类效果应当使用的血量 */
export const hpForRatio = (t: TargetProfile): number =>
  t.hpRatioBasis === 'pooled' ? (t.hpPooled ?? t.hp) : t.hp;

/** 在给定血量基准下，剩余血量对应的百分比（0..100） */
export const hpRatioPercent = (t: TargetProfile, remaining: number): number => {
  const base = hpForRatio(t);
  return base > 0 ? (remaining / base) * 100 : 0;
};

/** 是否为「本地血量 ≠ 全队血量」的估算场景 */
export const hasHpAmbiguity = (t: TargetProfile): boolean =>
  t.hpPooled !== undefined && t.hpPooled !== t.hp;

/**
 * 取整策略。游戏不同字段的取整方式未文档化，
 * 因此做成可配置，实测后改配置而不改代码。
 */
export interface RoundingPolicy {
  readonly interval: RoundingMode;
  readonly duration: RoundingMode;
  readonly dot: RoundingMode;
}

/**
 * 未文档化的乘区关系。
 * PRTS 只说「攻击力 × 攻击力倍率」，没有逐项声明加算/乘算，
 * 所以放进数据层，便于校准。
 */
export interface FormulaProfile {
  readonly atkBucket: 'additive' | 'multiplicative';
  readonly damageBucket: 'additive' | 'multiplicative';
  readonly minDamageFloor: number;
  readonly aspdClamp: readonly [number, number];
}

export interface ScenarioProfile {
  readonly phases: readonly Phase[];
  readonly target: TargetProfile;
  readonly rounding: RoundingPolicy;
  readonly formula: FormulaProfile;
  /** 木桩数量及依赖走位、受击或治疗的显式事件。目标从 0 编号。 */
  readonly battle?: BattleSetup;
}

/**
 * 条件型加伤的覆盖率估计（0..1），默认 1 = 全程生效。
 * 把「对元素爆发/异常状态敌人增伤」这类无法逐帧模拟的效果折成静态乘数，
 * 方便拉不同覆盖率的 DPS 对照表。
 */
export interface CoverageSettings {
  /** 目标处于元素爆发状态的时间占比 */
  readonly elementBurst?: number;
  /** 目标处于晕眩/冻结/恐惧等异常状态的时间占比 */
  readonly abnormal?: number;
  /** 目标处于麻痹状态的时间占比；电流锤穿防/穿抗按此线性折算 */
  readonly paralysis?: number;
}

/** 终极维式重锤的场上锤组合：auto = 读取实际装备，manual = 只吃勾选的特殊锤。 */
export type TerminalHammerMode = 'auto' | 'manual';

export interface TerminalHammerSetup {
  readonly mode: TerminalHammerMode;
  /** manual 模式勾选的特殊维式重锤 itemId；auto 模式忽略。 */
  readonly hammers: readonly string[];
}

export interface BattleSetup {
  readonly targetCount?: number;
  readonly events?: readonly BattleEvent[];
  /** 无坚守受击事件时，对目标脆弱覆盖率的估计，范围 0..1。 */
  readonly steadfastUptime?: number;
  /** 条件型加伤的覆盖率估计；缺省视为全程生效。 */
  readonly coverage?: CoverageSettings;
  /**
   * 莱塔尼亚 6 人：乐部在场时给莱塔尼亚干员的常驻攻速估计。
   * 原文每个乐部 +20，按最理想情况（多个乐部）默认 +100。
   */
  readonly lethania6Aspd?: number;
  /** 手动指定卡西米尔的开战部署次数，缺省按开场上场人数。 */
  readonly kazimierzExtraDeployments?: number;
  /**
   * 不屈 3 人档「地面干员被击倒时全队回复 5 技力」的周期性近似（秒）。
   *
   * 木桩场景没有真实阵亡，按该周期把「场上近战炮灰周期性倒地」折算成一次全队 +5 SP。
   * 0 / 缺省 = 关闭；场景已配置显式 `knockout` 事件时以事件为准，本参数不生效。
   */
  readonly indomKnockoutInterval?: number;
  /** 终极维式重锤：自动读取场上其他锤，或使用固定的特殊锤组合。 */
  readonly terminalHammer?: TerminalHammerSetup;
  /** @deprecated 首批干员已改用期望结算，随机种子不影响结果。 */
  readonly seed?: number;
  /** 回合边界重新部署、重置技能和目标，复用同一份盟约层数快照。 */
  readonly resetEachPhase?: boolean;
  /** 同质木桩的可选地面坐标，供溅射判定。 */
  readonly targetPositions?: readonly { readonly row: number; readonly col: number }[];
  /**
   * 临时模式「限伤清0」：单发伤害超过 30 万时整段清 0。
   * 判定基于**加权前的单发伤害**，所以 10% 概率造成 100 万会清成 0，
   * 而不是保留期望 10 万。
   */
  readonly damageCapZero?: boolean;
}

export type BattleEvent =
  | { readonly at: number; readonly slotId: string; readonly kind: 'heal'; readonly recipients: readonly string[]; readonly reconstruction?: boolean }
  | { readonly at: number; readonly slotId: string; readonly kind: 'snow-enter' | 'snow-exit' | 'dust-hit' | 'lethal-hit'; readonly target: number }
  | { readonly at: number; readonly slotId: string; readonly kind: 'hit-by'; readonly target: number;
      readonly damageType?: import('./damage.ts').DamageType;
      /** 已过通常减伤、尚未经过本技能伤害转移的伤害。 */
      readonly damage?: number;
      /** 接收者为该干员的召唤物，target 仍指攻击来源。 */
      readonly summon?: true }
  | { readonly at: number; readonly kind: 'cold' | 'freeze'; readonly target: number; readonly duration: number }
  | { readonly at: number; readonly slotId: string; readonly kind: 'block'; readonly targets: readonly number[] }
  | { readonly at: number; readonly slotId: string; readonly kind: 'vortex'; readonly targets: readonly number[] }
  | { readonly at: number; readonly slotId: string; readonly kind: 'knockout' };


export const totalDuration = (s: ScenarioProfile): number =>
  s.phases.reduce((acc, p) => acc + p.duration, 0);

export const DEFAULT_ROUNDING: RoundingPolicy = {
  // 实测校准：满攻速干员（基础间隔 1.6s，攻速 600）
  //   30fps → 1.6/6×30 = 8.000 帧，实测 8
  //   20fps → 1.6/6×20 = 5.333 帧，实测 5  ← 只有四舍五入才会得到 5
  // 因此攻击间隔的帧对齐是 round，不是 ceil。
  interval: 'round',
  duration: 'ceil',
  dot: 'ceil',
};

export const DEFAULT_FORMULA: FormulaProfile = {
  atkBucket: 'additive',
  damageBucket: 'multiplicative',
  minDamageFloor: 0.05,
  aspdClamp: [20, 600],
};

export const phaseAt = (s: ScenarioProfile, t: number): Phase => {
  let acc = 0;
  for (const p of s.phases) {
    acc += p.duration;
    if (t < acc) return p;
  }
  const last = s.phases[s.phases.length - 1];
  if (!last) throw new Error('ScenarioProfile.phases 不能为空');
  return last;
};

/**
 * 各回合作战时长上限（PRTS《卫戍协议/帮助v2 · 作战时长》）
 *
 *   回合 1~2: 45s   3~5: 55s   6: 70s   7~8: 85s
 *   9~10: 95s       11~13: 115s          领袖轮: 120s
 *
 * 标准模拟共 9 回合，第 9 回合即领袖轮。
 * ※ 局内倒计时包含开局部署，显示值比上表多约 4~5 秒。
 * ※ 领袖轮计时结束后战斗仍继续，每超时 1 秒扣 1 目标生命值 —— boss 时长是软上限。
 */
export const ROUND_DURATIONS: readonly number[] = [45, 45, 55, 55, 55, 70, 85, 85, 120];

export interface PhaseOptions {
  readonly waveTickRate?: TickRate;
  readonly bossTickRate?: TickRate;
  /** 领袖轮超时追加秒数（超时每秒扣 1 目标生命值） */
  readonly bossExtraSeconds?: number;
}

/** 按回合表构造相位；最后一回合作为领袖轮（默认 20 帧） */
export function phasesFromRounds(
  rounds: number = ROUND_DURATIONS.length,
  opts: PhaseOptions = {},
): Phase[] {
  const waveTick = opts.waveTickRate ?? 30;
  const bossTick = opts.bossTickRate ?? 20;
  const n = Math.max(1, Math.min(rounds, ROUND_DURATIONS.length));
  const out: Phase[] = [];
  for (let i = 0; i < n - 1; i++) {
    out.push({ kind: 'wave', tickRate: waveTick, duration: ROUND_DURATIONS[i]! });
  }
  out.push({
    kind: 'boss',
    tickRate: bossTick,
    duration: ROUND_DURATIONS[n - 1]! + (opts.bossExtraSeconds ?? 0),
  });
  return out;
}

/** 按战斗相位量化攻击间隔和事件时刻。 */
export interface Clock {
  readonly totalDuration: number;
  tickRateAt(t: number): number;
  snapInterval(seconds: number, atT: number): number;
  snapTime(t: number): number;
}

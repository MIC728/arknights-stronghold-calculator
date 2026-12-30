/**
 * 伤害的最小单位。
 *
 * 一次 `Hit` 是「某一时刻、某种伤害类型、以攻击力为基准的一次结算」。
 * 所有攻击模型、中间件、盟约最终都归结为 Hit 的产出与修改。
 */

export type DamageType = 'physical' | 'arts' | 'true' | 'element';

export type HitTag = 'attack' | 'skill' | 'dot' | 'proc' | 'env' | 'crit-able';

/** 单次命中结果中的一个离散概率分支（damage 为该分支的真实单发伤害，未乘 prob）。 */
export interface DamageAtom {
  readonly prob: number;
  readonly damage: number;
  readonly type: DamageType;
  /** 该分支的攻击力暴击/增幅倍率（如 1.0、1.5），供共命运子段沿用。 */
  readonly atkMultiplier?: number;
  /** 单独保留干员暴击，附伤可以继承它并独立结算装备触发。 */
  readonly criticalMultiplier?: number;
  /** 共命运子段对应的父分支索引，用于关联方差聚合。 */
  readonly parentIndex?: number;
  /** 父分支的无条件概率，供只对部分伤害来源做统计时重建条件分布。 */
  readonly parentProb?: number;
}

/** 调用方显式传入的互斥攻击分支（可选，向下兼容 HitExpectation）。 */
export interface HitBranch {
  readonly prob: number;
  readonly atkScale?: number;
  readonly damageScale?: number;
  readonly flat?: number;
  readonly type?: DamageType;
}

export interface Hit {
  /** 相对战斗开始的秒数（已是帧量化后的值） */
  readonly t: number;
  readonly type: DamageType;
  /** 攻击力倍率，1.0 = 100% ATK */
  readonly atkScale: number;
  /** 本段独立的最终伤害倍率。 */
  readonly damageScale?: number;
  /** Bounds for damage transferred from a temporary target, before probability weighting. */
  readonly damageBounds?: { readonly min: number; readonly max: number };
  /** 固定值附加（不受倍率影响） */
  readonly flat?: number;
  /** 伤害已预计算时，按次改变攻击力倍率的装备无法生效。 */
  readonly precomputed?: boolean;
  /**
   * 是否为「附加伤害」。
   * PRTS 明确：附加伤害无法触发盟约的附伤效果，因此必须可判定。
   */
  readonly isAdditional: boolean;
  /** 客户端伤害节点跳过修饰器事件，周期伤害仍参与法抗等基础结算。 */
  readonly skipModifierEvents?: boolean;
  /** 固定值伤害保留来源与穿透属性，跳过攻击方伤害事件。 */
  readonly skipSourceEvents?: boolean;
  readonly normalAttack?: boolean;
  readonly tags: readonly HitTag[];
  /** 产出该 Hit 的攻击模型 id，用于拆账 */
  readonly modelId: string;
  /**
   * 该次攻击自带的固定穿透（直接减目标防御/法抗）。
   * 例如 S3「攻击无视目标 10 点法术抗性」——这是单次攻击的效果，
   * 不是干员属性，所以挂在 Hit 上而不是 ResolvedStats 上。
   */
  readonly penFlat?: { readonly phys?: number; readonly arts?: number };
  /**
   * 本段额外的**百分比**穿透（0-100），按物/法分别给。
   *
   * 客户端 `DEF_PENETRATE` / `MAGIC_RESIST_PENETRATE` 是百分比穿透，而本项目
   * `ResolvedStats.pen` 走的是固定点数、`ignoreDefPct` 是单一数值（物法共用）。
   * 需要物法不同百分比时用这个字段，落点在 `damageForType` / `weaknessType`。
   */
  readonly penPct?: { readonly phys?: number; readonly arts?: number };
  /**
   * 双模机械臂：按「弱点伤害」规则在物理/法术之间选择伤害类型。
   * 只影响结算时的类型选择，不改变 Hit 原本的产出类型。
   */
  readonly weakness?: boolean;
  /**
   * 攻击力基准覆盖。
   *
   * 用于需要固定攻击力基数的伤害段（如弹道发射瞬间缓存攻击力、召唤物自身面板、
   * 或 `applyModifiers: false` 时显式传入实时攻击力）。设置该字段后，结算基数改用
   * `atkBase × atkScale`。注意：客户端 `AdvancedApplyDamage._baseOnHostAtk: false` 在来源存活时
   * 走 `CalculateDamageBySource` 读取实时 `Entity::get_atk()`，不要用卡面白值覆盖。
   */
  readonly atkBase?: number;
}

export const DAMAGE_TYPES: readonly DamageType[] = ['physical', 'arts', 'true', 'element'];

export const zeroByType = (): Record<DamageType, number> => ({
  physical: 0,
  arts: 0,
  true: 0,
  element: 0,
});

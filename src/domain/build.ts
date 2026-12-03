/**
 * 用户输入：干员实例。
 *
 * 关键约束：`equipment` 是数组且**不设长度上限**。
 * 2 槽是当前赛季的 UI 规则，不是领域规则（影子装备、策略追加都不占槽）。
 */

export type OperatorState = 'normal' | 'golden';

/** Single-target approximation derived from the operator's attack branch and skill data. */
export interface BasicAttackProfile {
  readonly damageType: import('./damage.ts').DamageType;
  readonly activeDamageType?: import('./damage.ts').DamageType;
  readonly attacksWhenInactive: boolean;
  readonly attacksWhenActive: boolean;
}

export interface BasicSkillProfile {
  readonly mode: 'window' | 'nextAttack' | 'unsupported';
  readonly damageType?: import('./damage.ts').DamageType;
  readonly atkScale?: number;
  readonly atkPct?: number;
  readonly aspd?: number;
  readonly intervalAdd?: number;
  readonly attacksWhenInactive?: boolean;
  readonly attacksWhenActive?: boolean;
  readonly chargeCount?: number;
  readonly sustained?: boolean;
}

export type EquipmentSource =
  /** 占用干员装备位 */
  | 'slot'
  /** 影子装备：由盟约/策略生成，不占槽 */
  | 'shadow'
  /** 盟约直接附带的装备（维多利亚每 25 层给维式重锤） */
  | 'covenant'
  /** 策略提供 */
  | 'strategy';

export interface EquipmentInstance {
  readonly source: EquipmentSource;
  readonly itemId: string;
  /** 1 = 基础，2 = 进阶 */
  readonly grade: 1 | 2;
  /** 影子装备可能需要溯源到来源干员 */
  readonly ownerId?: string;
}

export type SkillTrigger = 'sp-full' | 'enemy-count' | 'time' | 'manual';

export interface SkillRule {
  readonly skillIndex: number;
  readonly trigger: SkillTrigger;
  readonly value?: number;
}

/** 技能方案：卫戍协议禁止手动开技能，技能由规则自动释放 */
export interface SkillScheme {
  readonly mode: 'auto';
  readonly rules: readonly SkillRule[];
}

export interface OperatorBuild {
  readonly operatorId: string;
  readonly state: OperatorState;
  /** 模式内 1 / 55 / 60 */
  readonly level: number;
  readonly elite: 0 | 1 | 2;
  readonly modules: readonly string[];
  /** 指定本次生效的模组；null 表示精锐但不装备模组。 */
  readonly moduleId?: string | null;
  /** 每名干员独立选择技能，编号从 1 开始。 */
  readonly skillIndex?: 1 | 2 | 3;
  /**
   * 模组等级。卫戍「模拟配置」规定：
   *   初始（普通）状态 = 无模组（0）
   *   精锐状态 = Ⅰ~Ⅴ 阶 Stg.1，Ⅵ 阶 Stg.3
   * 模组会改面板 / 天赋 / 攻击模型，因此它是绑定的第一维。
   */
  readonly moduleStage?: 0 | 1 | 2 | 3;
  /** 潜力 0–5：累计白值 + 天赋数值覆盖。 */
  readonly potential: number;
  /**
   * 自持有养成开关：`none` = 不吃战前养成乘算，`level60` = 吃。
   * 原型干员不可获得，写 `none`；其余默认 `level60`。
   */
  readonly ownCultivation?: 'none' | 'level60';
  /**
   * 自持有养成档位的 `cultivateNum`（见 `mode-constants.json` 的 `cultivationTiers`）。
   *
   * 该档定义战前符文 `char_attribute_mul` 的 `atkPer/defPer/hpPer` 百分比，结算为
   * `1 + per/100`。缺省（`undefined`）取最高档，与旧 `simBonus` 的 +10% 等价。
   * `ownCultivation: 'none'` / 原型干员始终忽略此字段。
   */
  readonly cultivationTier?: number;
  /**
   * 干员的可调建模参数覆盖（UI 可编辑）。
   *
   * 这些不是技能黑板值，而是「客户端读不出来、但显著影响 DPS」的口径，
   * 例如维什戴尔的余震段数与每段覆盖目标数。`battle` 会把它们合入
   * `OperatorConfig.effects`，模型按同名 key 读取。
   */
  readonly params?: Readonly<Record<string, number | string>>;
  readonly equipment: readonly EquipmentInstance[];
  readonly skillScheme: SkillScheme;
}

export type CovenantMode = 'auto' | 'manual';

export interface CovenantState {
  readonly id: string;
  /** 层数：逐盟约独立计数器 */
  readonly stacks: number;
  readonly active: boolean;
  /** 该盟约的在场人数，用于判断进阶效果。调和额外提供的激活人数单独处理。 */
  readonly contributors: number;
  /** 激活判定用人数：核心盟约在调和存在时 = contributors + 1。 */
  readonly activationCount?: number;
}

/** 乌萨斯临时层数的场景估计。只计符合乌萨斯盟约条件的击倒。 */
export interface UrsusEstimate {
  readonly kills: number;
  /** 可按队伍特质覆盖。缺省按 3 人每次 2 层、6 人每次 4 层。 */
  readonly stacksPerKill?: number;
}

export const emptySkillScheme = (): SkillScheme => ({ mode: 'auto', rules: [] });

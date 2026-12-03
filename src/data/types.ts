import type { DamageType } from '../domain/damage.ts';
import type { EquipmentEffect } from '../domain/equipment.ts';
import type { CoverageKey, ModifierCondition, ModifierKey } from '../domain/modifier.ts';
import type { TargetModifierKey } from '../domain/target.ts';

/** 数据里描述修饰符的形式：值 = value 或 c + per × 层数 */
export interface ModDef {
  readonly k: ModifierKey;
  /** 常数项 */
  readonly c?: number;
  /** 每层系数 */
  readonly per?: number;
  /** 绝对值（无层数概念时使用） */
  readonly value?: number;
  readonly scope?: 'self' | 'team' | 'ranged' | 'melee';
  readonly damageType?: DamageType;
  readonly window?: { readonly start: number; readonly end: number };
  /** 同类取最高分组 */
  readonly group?: string;
  /** 条件：仅当目标处于该状态时生效（如电流锤） */
  readonly condition?: ModifierCondition;
  /** 条件型加伤的覆盖率键；结算时乘以对应的覆盖率假设 */
  readonly coverage?: CoverageKey;
  /**
   * 装备单调叠层：按秒 / 攻击次数 / 施法次数 / 激活盟约种类数累加，
   * 最多 cap 层，生效值 = per × min(cap, 层数)。用于「每次攻击攻速+2」这类装备。
   */
  readonly ramp?: {
    readonly source: 'second' | 'attack' | 'skillCast' | 'activeCovenant' | 'attackOrHeal';
    readonly per: number;
    readonly cap: number;
  };
  /** 技能窗口内该修饰符翻倍（汲取者之镰） */
  readonly skillDouble?: boolean;
  /** 随时间衰减（卡西米尔竞技旗）：start 秒后每 step 秒加 perStep，最低 floor */
  readonly decay?: {
    readonly start: number;
    readonly step: number;
    readonly perStep: number;
    readonly floor: number;
  };
}

/** 目标侧减益（脆弱 / 减防 / 减抗） */
export interface DebuffDef {
  readonly k: TargetModifierKey;
  readonly v?: number;
  readonly c?: number;
  readonly per?: number;
  readonly uptime?: {
    readonly mode: 'always' | 'never' | 'fixed';
    readonly fraction?: number;
  };
  /** 生效窗口（秒）。灼燃 10s 这类必须能表达 */
  readonly start?: number;
  readonly end?: number;
}

export interface CovenantHookDef {
  readonly when: 'resolve' | 'perDamage' | 'targetDebuff';
  /** 激活条件 */
  readonly if?: { readonly contributors?: number; readonly goldenCount?: number };
  readonly mods?: readonly ModDef[];
  /** perDamage：追加一次伤害 */
  readonly additional?: {
    readonly type: DamageType;
    readonly atkScale: { readonly c: number; readonly per: number };
  };
  /** targetDebuff：作用在目标身上 */
  readonly debuff?: DebuffDef;
  readonly note?: string;
}

export interface CovenantDef {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  readonly category: 'core' | 'extra';
  readonly activateCount: number;
  readonly hooks: readonly CovenantHookDef[];
  readonly needsModel?: boolean;
  readonly verified?: boolean;
}

export interface EquipmentTier {
  readonly grade: 1 | 2;
  readonly mods: readonly ModDef[];
  readonly effects?: readonly EquipmentEffect[];
}

export interface EquipmentDef {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  readonly category: 'generic';
  readonly tiers: readonly EquipmentTier[];
  readonly needsModel?: boolean;
  readonly unmodeledEffects?: readonly string[];
  /**
   * 游戏内描述原文（保留 `<@ba.vup>` 等富文本标记），按基础/金色分档。
   * 取自客户端 `activity.AUTOCHESS.act3autochess.V3_1.effectInfoDataDict`
   * 的 `eff_acarmXXX`（基础）/ `eff_acgarmXXX`（金色）的 `effectDesc`。
   */
  readonly desc?: {
    readonly basic: string | null;
    readonly gold: string | null;
  };
  /** 该装备在游戏内提供的户口（giveBondId），供变形同构体继承 */
  readonly bondId?: string;
}

export interface OperatorDef {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  /** 暂离本赛季预设池。按 ID 保留面板和配装，供已有编队读取。 */
  readonly rotatedOut?: true;
  readonly profession: string | null;
  readonly rarity: string | null;
  readonly subProfessionId: string | null;
  /** 'RANGED' | 'MELEE' | null —— 用于支援作用域判定 */
  readonly position: string | null;
}

export interface StatFrame {
  readonly id: string;
  readonly elite: number;
  readonly level: number;
  readonly hp: number;
  readonly atk: number;
  readonly def: number;
  readonly res: number;
  readonly cost: number;
  readonly blockCnt: number;
  readonly baseAttackTime: number;
}

export interface ModeConstants {
  readonly schemaVersion: number;
  readonly season: string | null;
  readonly tickRate: { readonly wave: number; readonly boss: number };
  readonly enemyScaling: {
    readonly atkFactor: number | null;
    readonly defFactor: number | null;
    readonly resFactor: number | null;
    readonly hpFactor: number;
  };
  readonly maxLevelCnt: number;
  readonly trust: number;
  /**
   * 旧版自持有养成「最高档」乘算，仅作为 `cultivationTier` 缺失时的兜底。
   * 新版按 `cultivationTiers` 选择具体档位的 `atkPer/defPer/hpPer`。
   */
  readonly simBonus: {
    readonly atkBaseMult: number;
    readonly defBaseMult: number;
    readonly hpBaseMult: number;
  };
  /** 自持有养成可选档位（来自 `autoChessData.cultivateEffectList`）。 */
  readonly cultivationTiers: readonly CultivationTier[];
  readonly goldenRule: { readonly copies: number; readonly consumes: number };
}

/**
 * 自持有养成档：战前符文 `char_attribute_mul` 的百分比加成。
 *
 * `cultivateNum` 是客户端档位 id（最高 2060 = E2 Lv60 → +10%/+10%/+10%）；
 * `atkPer/defPer/hpPer` 是百分点，结算时乘算为 `1 + per/100`。
 */
export interface CultivationTier {
  readonly cultivateNum: number;
  readonly atkPer: number;
  readonly defPer: number;
  readonly hpPer: number;
}

/** 潜力档的累计白值加成（相对 0 潜）。 */
export interface PotentialStats {
  readonly atk: number;
  readonly hp: number;
  readonly def: number;
  readonly res: number;
  readonly aspd: number;
}

/** 某潜力档下、某养成状态对应的天赋数值覆盖（与 kits 基线合并，不是替换）。 */
export interface PotentialTalentState {
  readonly values: Readonly<Record<string, number>>;
}

export interface PotentialEntry {
  /** 0–5：该干员可达到的最高潜力（原始表无 potentialRanks 时为 0）。 */
  readonly max: number;
  /** 长度 = max + 1，索引 = 潜力 0..max 的累计白值。 */
  readonly stats: readonly PotentialStats[];
  /** 仅当算子配有数值天赋（operator-kits 有 `talents`）且原始表有天赋时存在。 */
  readonly talents?: {
    readonly normal: readonly PotentialTalentState[];
    readonly golden: readonly PotentialTalentState[];
  };
}

export interface PotentialTable {
  readonly schemaVersion: number;
  readonly operators: Readonly<Record<string, PotentialEntry>>;
}

/** 木桩预设：统一的靶子建模入口 */
export interface TargetPresetDef {
  readonly id: string;
  readonly name: string;
  readonly def: number;
  readonly res: number;
  readonly elementRes?: number;
  /** 本地血量 */
  readonly hp: number;
  /** 多人 Boss 的全队血量；缺省 = 单人 */
  readonly hpPooled?: number;
  readonly hpRatioBasis?: 'local' | 'pooled';
  readonly size?: 'normal' | 'elite' | 'boss';
  /** 数据出处或口径说明 */
  readonly source?: string;
  readonly note?: string;
}

export interface TargetTable {
  readonly schemaVersion: number;
  readonly targets: readonly TargetPresetDef[];
}

export interface SkillProfileDef {
  readonly id: string;
  readonly operatorId: string;
  readonly skillId: string;
  readonly name: string;
  /**
   * 技能等级（Rank）。卫戍协议里只存在 4 = 普通 与 7 = 精锐，
   * 没有专精（M1/M2/M3）。专精数值不得用于本模式。
   */
  readonly rank: number;
  /** 秒；-1 表示持续无限 */
  readonly duration: number;
  readonly spCost: number;
  readonly initSp: number;
  /** 每秒自然回复的技力 */
  readonly spRate: number;
  /** 每击的攻击力倍率 */
  readonly atkScale: number;
  readonly damageType: string;
  /** 技能期间的攻击力加成（百分点，100 = +100%） */
  readonly atkPct: number;
  /** 技能期间的攻速加成 */
  readonly aspd: number;
  /** 技能内攻击无视的固定法抗 */
  readonly resPenFlat?: number;
  /** 常态是否攻击（阵法术师为 false） */
  readonly attacksWhenInactive: boolean;
}

export interface SkillTable {
  readonly schemaVersion: number;
  readonly skills: readonly SkillProfileDef[];
}

export interface CovenantTable { readonly schemaVersion: number; readonly covenants: readonly CovenantDef[] }
export interface EquipmentTable { readonly schemaVersion: number; readonly equipment: readonly EquipmentDef[] }
export interface OperatorTable { readonly schemaVersion: number; readonly operators: readonly OperatorDef[] }
export interface StatTable { readonly schemaVersion: number; readonly frames: readonly StatFrame[] }

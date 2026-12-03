import type { DamageType } from './damage.ts';

/**
 * 属性修饰符。
 *
 * 干员天赋、技能、装备、盟约、策略、支援，全部只产出 Modifier，
 * resolve 管线不区分来源。
 *
 * 与游戏内部的阶段对应：
 *   最终 = F_t[ (A + D_p)(1 + D_t) + F_p ]
 *   A   面板基础值
 *   A×  战前属性乘算 → `atkBaseMult` / `defBaseMult` / `hpBaseMult`（先于 D_t，结果就近取整）
 *   D_p 直接加算  → `atkAdd`
 *   D_t 直接乘算  → `atkPct`
 *   F_p 最终加算  → `atkFinalAdd`   ← 鼓舞（鼓舞/偷取用这一个）
 *   F_t 最终乘算  → 目前未使用
 */

export type ModifierKey =
  /** 战斗开始时的攻击力属性乘算（符文/作战能力）。先于 atkPct，结果就近取整 */
  | 'atkBaseMult'
  /** 攻击力百分比（直接乘算 D_t，进 ATK 桶） */
  | 'atkPct'
  /** 攻击力直接加算（D_p，在乘区之前） */
  | 'atkAdd'
  /** 攻击力最终加算（F_p，在乘区之后）—— 鼓舞落在这里 */
  | 'atkFinalAdd'
  /** 防御力最终加算（鼓舞常同时给 DEF） */
  | 'defFinalAdd'
  /** 战斗开始时的防御力属性乘算，结果就近取整 */
  | 'defBaseMult'
  /** 攻击速度（加到 100 基准上） */
  | 'aspd'
  /** 攻击间隔乘数 */
  | 'intervalMult'
  | 'intervalAdd'
  /** 「伤害提升至 x%」独立乘区（谢拉格、维多利亚、协防干员…） */
  | 'damageMult'
  /** 每项单独相乘，不受通用伤害乘区的合并策略影响。 */
  | 'damageMultIndependent'
  /** 穿透百分比（攻击方） */
  | 'penPct'
  /** 无视目标防御/法抗百分比（攻击方，精准 30%）——物法共用，沿用旧行为 */
  | 'ignoreDefPct'
  /** 无视目标法抗百分比（攻击方，仅法术；与 ignoreDefPct 叠加） */
  | 'ignoreResPct'
  /** 无视目标防御固定点数（攻击方） */
  | 'ignoreDefFlat'
  /** 无视目标法术抗性固定点数（攻击方） */
  | 'ignoreResFlat'
  | 'critRate'
  | 'critDmg'
  /** 不影响 DPS，但属于同一套数据 */
  | 'hpPct'
  | 'hpAdd'
  /** 战斗开始时的生命上限属性乘算，结果就近取整 */
  | 'hpBaseMult'
  | 'hpFinalAdd'
  | 'defPct'
  | 'healPct';

/** 时间窗。叙拉古「部署后 (32+0.4×层数) 秒」这类限时加成必须有。 */
export interface TimeWindow {
  readonly start: number;
  readonly end: number;
}

/** 条件型加伤的覆盖率键，对应 ScenarioProfile.battle.coverage */
export type CoverageKey = 'elementBurst' | 'abnormal' | 'paralysis';

/**
 * 条件型攻击方加成。
 *
 * 有些效果不是无条件生效，而是取决于目标状态，例如
 * 电流维式重锤「对麻痹的敌人造成伤害时无视其 30% 防御和法术抗性」。
 * 这类不能用静态数值表达，因此挂在 Modifier 上由 resolve 阶段按时刻过滤。
 */
export type ModifierCondition =
  | 'target-paralyzed'
  | 'target-frozen'
  | 'target-cold-or-frozen'
  | 'target-slowed'
  | 'target-stunned';

export interface Modifier {
  readonly k: ModifierKey;
  readonly v: number;
  /** 来源标识，形如 `covenant:yanShip`、`equip:band_takecare`、`support:xxx` */
  readonly src: string;
  /** penPct / ignoreDefPct 等需要区分物理/法术时使用 */
  readonly damageType?: DamageType;
  readonly window?: TimeWindow;
  /**
   * 同类取最高分组。同组同 key 的条目只保留 `ratio` 最大的一条。
   * 用于「鼓舞/激励」这类 PRTS 明写「同类属性取最高」的机制。
   */
  readonly group?: string;
  /** 分组比较用的倍率。缺省时用 v 比较。 */
  readonly ratio?: number;
  /** 条件：仅当目标在时刻 t 处于该状态时生效 */
  readonly condition?: ModifierCondition;
  /** 条件型加伤的覆盖率键：值会按 ScenarioProfile.battle.coverage 缩放 */
  readonly coverage?: CoverageKey;
}

export const sumOf = (mods: readonly Modifier[], k: ModifierKey): number => {
  let acc = 0;
  for (const m of mods) if (m.k === k) acc += m.v;
  return acc;
};

export const productOf = (mods: readonly Modifier[], k: ModifierKey): number => {
  let acc = 1;
  for (const m of mods) if (m.k === k) acc *= m.v;
  return acc;
};

/** 某个 Modifier 在时刻 t 是否生效（无 window 视为常驻） */
export const activeAt = (m: Modifier, t: number): boolean =>
  m.window ? t >= m.window.start && t < m.window.end : true;

export const sumAt = (mods: readonly Modifier[], k: ModifierKey, t: number): number => {
  let acc = 0;
  for (const m of mods) if (m.k === k && activeAt(m, t)) acc += m.v;
  return acc;
};

/**
 * 处理「同类取最高」分组。
 *
 * PRTS《术语释义》：鼓舞「同类属性取最高」「同类效果取倍率最高（非最终数值）」。
 * 因此同组同 key 只保留 ratio 最大的一条，**不是相加**。
 */
export const mergeModifiers = (mods: readonly Modifier[]): Modifier[] => {
  const winners = new Map<string, Modifier>();
  const out: Modifier[] = [];
  for (const m of mods) {
    if (!m.group) {
      out.push(m);
      continue;
    }
    const key = `${m.group}|${m.k}`;
    const cur = winners.get(key);
    if (!cur || (m.ratio ?? m.v) > (cur.ratio ?? cur.v)) winners.set(key, m);
  }
  out.push(...winners.values());
  return out;
};

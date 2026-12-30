import type { DamageType } from './damage.ts';

/**
 * 用户自定义增益的中性输入。
 *
 * UI 只负责把「预定义模板」翻译成这个结构；引擎不区分模板名称。
 * 所有数值都保持「玩家看到的单位」：
 *   - atkPct / targetShred(percent)：百分点（20 = +20%）
 *   - atkAdd / atkFinalAdd / targetShred(flat)：固定点数（atkAdd 加在白值，atkFinalAdd 最终加算）
 *   - aspd：攻速点数（30 = 攻速 130）
 *   - spPerSecond：点/秒
 *   - initialSp：一次性初始技力点数（战斗开始时加一次，实际不超过技力槽）
 *   - fragility：目标侧脆弱百分点（20 = 该类型受到伤害 +20%）；damageType 选通用/物理/法术/元素
 *   - damageMult / damageMultIndependent：百分点（20 = ×1.2）
 *   - ignoreDef / ignoreRes：百分点（20 = 无视 20% 防御/法抗）或固定点数（targetMode: 'flat'）
 *   - extraDamage：攻击倍率百分点（20 = 原命中加 0.2 倍攻击力，或额外一击 20% 攻击力）
 *   - weakness：开关，value 忽略
 */
export type CustomBuffKind =
  | 'atkPct'
  | 'atkAdd'
  | 'atkFinalAdd'
  | 'aspd'
  | 'targetShred'
  | 'damageMult'
  | 'damageMultIndependent'
  | 'fragility'
  | 'spPerSecond'
  | 'initialSp'
  | 'ignoreDef'
  | 'ignoreRes'
  | 'extraDamage'
  | 'weakness';

export type CustomBuffScope =
  | { readonly mode: 'all' }
  | { readonly mode: 'operators'; readonly operatorIds: readonly string[] }
  /** 按上阵位区分同名干员；slotId 由 UI 用稳定的 memberKey 映射而来。 */
  | { readonly mode: 'slots'; readonly slotIds: readonly string[] };

export interface CustomBuffInput {
  readonly id: string;
  readonly kind: CustomBuffKind;
  readonly value: number;
  /** damageMult 可选物理/法术/真实/元素，fragility 可选物理/法术/元素。缺省为通用。 */
  readonly damageType?: DamageType;
  /** targetShred 的目标属性；def = 减防御，res = 减法术抗性。 */
  readonly targetStat?: 'def' | 'res';
  /** targetShred / ignoreDef / ignoreRes 的数值形态；percent = 百分比，flat = 固定点数。 */
  readonly targetMode?: 'percent' | 'flat';
  /**
   * extraDamage 的额外伤害形态：
   * - direct：给最终类型匹配的非附加 Hit 增加 value/100 倍实时攻击力，与原伤害合并结算减伤；
   * - hit：非附加 Hit 仅在造成正伤害的分支触发一次附伤，以该时刻的最终攻击力 × value/100 为基数，按所选类型独立结算。
   */
  readonly extraMode?: 'direct' | 'hit';
  /**
   * 同名取最高的分组键。
   * - 有 group 的 damageMult 同组只保留最高值；
   * - damageMultIndependent 不带 group，每条各自相乘。
   */
  readonly group?: string;
  readonly scope: CustomBuffScope;
  readonly enabled?: boolean;
}

export const customBuffActive = (buff: CustomBuffInput): boolean => buff.enabled !== false;

export const customBuffAppliesTo = (
  buff: CustomBuffInput,
  operatorId: string,
  slotId?: string,
): boolean => {
  if (!customBuffActive(buff)) return false;
  if (buff.scope.mode === 'all') return true;
  if (buff.scope.mode === 'operators') return buff.scope.operatorIds.includes(operatorId);
  return slotId !== undefined && buff.scope.slotIds.includes(slotId);
};

/** 目标侧减益天然对全队生效，不按 operatorId / slotId 过滤。 */
export const isTargetSideBuff = (buff: CustomBuffInput): boolean =>
  buff.kind === 'targetShred' || buff.kind === 'fragility';

import type { Modifier } from './modifier.ts';

/** 结算后的属性快照。攻击模型只读这个，不碰原始数据。 */
export interface ResolvedStats {
  /** 最终攻击力 = (面板 + atkAdd) × (1 + atkPct) + atkFinalAdd */
  readonly atk: number;
  /** 最终防御力（含鼓舞的 F_p），DPS 不直接用，保留给 UI/后续模型 */
  readonly def: number;
  readonly maxHp: number;
  /** 攻速折算的间隔（秒）。战斗中按当前相位与攻击形态应用下限，再量化为帧。 */
  readonly interval: number;
  /** 「伤害提升至」乘区，最终伤害再乘一次 */
  readonly damageMult: number;
  /**
   * 按伤害类型区分的额外伤害乘区（如塔露拉怒火只加法术/元素）。
   * 未列出的类型按 1 处理；与通用 `damageMult` 相乘。
   */
  readonly damageMultByType?: Readonly<Partial<Record<import('./damage.ts').DamageType, number>>>;
  readonly pen: { readonly phys: number; readonly arts: number };
  /** 无视防御/法抗百分比（物法共用，精准等旧合同）。 */
  readonly ignoreDefPct: number;
  /** 仅法术：无视法抗百分比（叠加在 ignoreDefPct 之上）。 */
  readonly ignoreResPct: number;
  /** 无视防御固定点数。 */
  readonly ignoreDefFlat: number;
  /** 无视法术抗性固定点数。 */
  readonly ignoreResFlat: number;
  readonly critRate: number;
  readonly critDmg: number;
  /** 折算后的攻击速度值（100 = 基准） */
  readonly aspd: number;
  /** 攻击力百分比总量，便于 UI 拆账 */
  readonly atkPctTotal: number;
  /** 已归并的修饰符（同类取最高已处理），UI 可展示「这个数是怎么来的」 */
  readonly live: readonly Modifier[];
}

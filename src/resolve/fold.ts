import type { ResolvedStats } from '../domain/stats.ts';
import type { Modifier } from '../domain/modifier.ts';
import { roundHalfToEven } from '../time/quantize.ts';

const runeValue = (base: number, multiplier: number) => roundHalfToEven(Math.fround(base * multiplier));

/** 吞噬读取战前符文已写回的攻击力，不继承战斗中的攻防修正。 */
export function baseAttack(atk: number, multiplier: number): number {
  const panel = Math.round(atk);
  return multiplier === 1 ? panel : runeValue(panel, multiplier);
}

/** 防御/生命在 DPS 里不参与计算，但鼓舞会同时给 DEF，保留以便 UI 与后续模型 */
export interface FrameLike {
  readonly atk: number;
  readonly baseAttackTime: number;
  readonly def?: number;
  readonly hp?: number;
}

/**
 * 属性管线核心：把 Modifier[] 折算成 ResolvedStats。
 *
 * 与游戏一致：最终 = F_t[ (A + D_p)(1 + D_t) + F_p ]
 *   atkBaseMult  → A×（战前符文/自持有养成，先于 D_t，结果就近取整）
 *   atkAdd       → D_p（乘区之前）
 *   atkPct       → D_t（乘区）
 *   atkFinalAdd  → F_p（乘区之后，鼓舞在这里）
 */
export function fold(
  frame: FrameLike,
  mods: readonly Modifier[],
  formula: import('../domain/scenario.ts').FormulaProfile,
): ResolvedStats {
  const sum = (k: Modifier['k']): number => {
    let acc = 0;
    for (const m of mods) if (m.k === k) acc += m.v;
    return acc;
  };
  const product = (k: Modifier['k']): number => {
    let acc = 1;
    for (const m of mods) if (m.k === k) acc *= m.v;
    return acc;
  };

  const atkPctTotal = sum('atkPct');
  const directAdd = sum('atkAdd');
  const finalAdd = sum('atkFinalAdd');

  // 面板基础属性是整数（PRTS 属性计算器用 Math.round 插值）。
  // 战前符文（卫戍「作战能力」/ 自持有养成）是局外乘区，经 FP.AsFloat 后按五成双写回；
  // 只有局内伤害/属性链保持不取整。
  const atkBaseMult = product('atkBaseMult');
  const baseAtk = baseAttack(frame.atk, atkBaseMult);

  let atk: number;
  if (formula.atkBucket === 'additive') {
    atk = (baseAtk + directAdd) * (1 + atkPctTotal / 100) + finalAdd;
  } else {
    let acc = baseAtk + directAdd;
    for (const m of mods) if (m.k === 'atkPct') acc *= 1 + m.v / 100;
    atk = acc + finalAdd;
  }

  const [lo, hi] = formula.aspdClamp;
  const aspd = Math.min(hi, Math.max(lo, 100 + sum('aspd')));
  const interval = ((frame.baseAttackTime + sum('intervalAdd')) * 100 / aspd) * product('intervalMult');

  let damageMult: number;
  if (formula.damageBucket === 'multiplicative') {
    damageMult = 1;
    for (const m of mods) if (m.k === 'damageMult' && !m.damageType) damageMult *= m.v;
  } else {
    damageMult = 1;
    for (const m of mods) if (m.k === 'damageMult' && !m.damageType) damageMult += m.v - 1;
  }
  for (const m of mods) if (m.k === 'damageMultIndependent' && !m.damageType) damageMult *= m.v;

  // 按伤害类型区分的伤害乘区（塔露拉「怒火」只加法术/元素）。
  const typedDamageMult = (t: import('../domain/damage.ts').DamageType): number => {
    let acc = 1;
    let independent = 1;
    for (const m of mods) {
      if (m.damageType !== t) continue;
      if (m.k === 'damageMult') acc = formula.damageBucket === 'multiplicative' ? acc * m.v : acc + (m.v - 1);
      if (m.k === 'damageMultIndependent') independent *= m.v;
    }
    return acc * independent;
  };
  const damageMultByType = {
    physical: typedDamageMult('physical'),
    arts: typedDamageMult('arts'),
    element: typedDamageMult('element'),
    true: typedDamageMult('true'),
  };

  const penOf = (t: 'physical' | 'arts'): number => {
    let acc = 0;
    for (const m of mods) {
      if (m.k !== 'penPct') continue;
      if (m.damageType && m.damageType !== t) continue;
      acc += m.v;
    }
    return acc;
  };

  const hpBaseMult = product('hpBaseMult');
  const baseHp = frame.hp ?? 0;
  const effectiveHp = hpBaseMult === 1 ? baseHp : runeValue(baseHp, hpBaseMult);
  const defBaseMult = product('defBaseMult');
  const baseDef = frame.def ?? 0;
  const effectiveDef = defBaseMult === 1 ? baseDef : runeValue(baseDef, defBaseMult);

  return {
    atk,
    def: effectiveDef * (1 + sum('defPct') / 100) + sum('defFinalAdd'),
    maxHp: (effectiveHp + sum('hpAdd')) * (1 + sum('hpPct') / 100) + sum('hpFinalAdd'),
    interval: Math.max(1 / 1200, interval),
    damageMult,
    damageMultByType,
    pen: { phys: penOf('physical'), arts: penOf('arts') },
    ignoreDefPct: sum('ignoreDefPct'),
    ignoreResPct: sum('ignoreResPct'),
    ignoreDefFlat: sum('ignoreDefFlat'),
    ignoreResFlat: sum('ignoreResFlat'),
    critRate: sum('critRate'),
    critDmg: sum('critDmg'),
    aspd,
    atkPctTotal,
    live: mods,
  };
}

import type { DamageAtom, DamageType, Hit, HitBranch } from '../domain/damage.ts';
import { zeroByType } from '../domain/damage.ts';
import type { AttackPowerProc } from '../domain/equipment.ts';
import type { TargetProfile } from '../domain/scenario.ts';
import { hpForRatio } from '../domain/scenario.ts';
import type {
  TargetFlag, TargetFlagDraft, TargetModifierDraft, TargetModifierKey, TargetState, TargetTimeline,
} from '../domain/target.ts';
import { effectiveUptime, emptyDamageScale, targetImmune } from '../domain/target.ts';
import { trackTargetDefense } from './target-defense.ts';

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

const activeAt = (d: { start?: number; end?: number }, t: number): boolean => {
  const s = d.start ?? 0;
  const e = d.end ?? Number.POSITIVE_INFINITY;
  return t >= s && t < e;
};

/** 乘法型倍率键：部分覆盖率按 `1 + (v - 1) × uptime` 折算；数值本身就是倍率（如 1.3）。 */
const SCALE_KEYS = new Set<string>([
  'defScale', 'resScale', 'damageScale', 'physicalDamageScale', 'artsDamageScale',
  'elementDamageScale', 'trueDamageScale',
]);

export interface TargetTimelineOptions {
  /** 额外告警通道 */
  readonly warn?: (msg: string) => void;
  readonly defense?: Pick<TargetState, 'def' | 'res' | 'defense'>;
}

export function activeTargetFlags(base: TargetProfile, flags: Iterable<TargetFlagDraft>, t: number) {
  const flagSet = new Set<TargetFlag>();
  if (base.isFrozen && !targetImmune(base, 'frozen')) flagSet.add('frozen');
  for (const f of flags) if (!targetImmune(base, f.flag) && activeAt(f, t)) flagSet.add(f.flag);
  return flagSet;
}

/** 同名效果仲裁：减防/减抗/附伤取更大；降属性倍率取更小（1 以下越低越强）；增伤倍率取更大。 */
const preferredDraft = (next: TargetModifierDraft, current: TargetModifierDraft): boolean =>
  next.k === 'defScale' || next.k === 'resScale' ? next.v < current.v : next.v > current.v;

/**
 * 构造目标时间轴。
 *
 * 为什么需要时间轴：目标属性不是常量。
 *   灼燃损伤爆发 → 10 秒内法抗 -20（窗口）
 *   侵蚀损伤爆发 → 敌方永久防御 -120（可无限叠加）
 *   冻结         → 敌方被冻结时法抗 -15
 *   电流维式重锤 → 对麻痹目标无视 30% 防御/法抗（条件型攻击方效果）
 */
export function buildTargetTimeline(
  base: TargetProfile,
  numeric: readonly TargetModifierDraft[],
  flags: readonly TargetFlagDraft[] = [],
  opts: TargetTimelineOptions = {},
): TargetTimeline {
  const defense = opts.defense ?? (base.defenses?.length ? trackTargetDefense(base).at(hpForRatio(base), 0) : undefined);

  return {
    base,
    at(t: number): TargetState {
      const notes: string[] = [];
      // 1) 取当前生效的数值修饰符
      const live: TargetModifierDraft[] = [];
      let defShredPct = 0, resShredPct = 0, defShredFlat = 0, resShredFlat = 0, artsFlatDamage = 0;
      let defScale = 1, resScale = 1;
      const dmgScale = emptyDamageScale();
      const grouped = new Map<TargetModifierKey, { full?: number; partial: { value: number; uptime: number }[] }>();

      // 先算当前生效的状态标记，供 `requires` 条件过滤（铃兰脆弱只对被停顿目标生效）。
      const flagSet = activeTargetFlags(base, flags, t);

      for (const d of numeric) {
        if (!activeAt(d, t)) continue;
        if (d.requires && d.requires.some((f) => !flagSet.has(f))) continue;
        if (d.uptime.mode === 'from-timeline') {
          notes.push(`${d.src} 的覆盖率按 100% 处理（from-timeline 尚未实现）`);
        }
        const up = effectiveUptime(d.uptime);
        if (up <= 0) continue;
        const v = SCALE_KEYS.has(d.k) ? 1 + (d.v - 1) * up : d.v * up;
        live.push({ ...d, v });
      }

      // 2) 同名取最高：同一 (k, name) 先仲裁，再跨来源累加/连乘。
      //    脆弱按 k 归并（见下），明确可叠层的效果用 stackable 跳过仲裁。
      const chosen = new Map<string, TargetModifierDraft>();
      const effective: TargetModifierDraft[] = [];
      for (const d of live) {
        const isFragility = d.k.endsWith('Fragility') || d.k === 'fragility';
        if (isFragility || d.stackable === true) {
          effective.push(d);
          continue;
        }
        const key = `${d.k}|${d.name}`;
        const current = chosen.get(key);
        if (!current || preferredDraft(d, current)) chosen.set(key, d);
      }
      effective.push(...chosen.values());

      for (const d of effective) {
        const v = d.v;
        if (d.k.endsWith('Fragility') || d.k === 'fragility') {
          // 通用、物理、法术、元素脆弱各自跨来源取最高。
          const group = grouped.get(d.k) ?? { partial: [] };
          const up = effectiveUptime(d.uptime);
          if (up === 1) group.full = Math.max(group.full ?? -Infinity, v);
          else group.partial.push({ value: v / up, uptime: up });
          grouped.set(d.k, group);
          continue;
        }
        // 客户端 `DamageScale` 节点：目标侧伤害倍率，**乘法**叠加，与 fragility 独立。
        if (d.k === 'damageScale' || d.k === 'physicalDamageScale' || d.k === 'artsDamageScale' ||
          d.k === 'elementDamageScale' || d.k === 'trueDamageScale') {
          if (d.k === 'damageScale') {
            dmgScale.physical *= v; dmgScale.arts *= v; dmgScale.true *= v; dmgScale.element *= v;
          } else if (d.k === 'physicalDamageScale') dmgScale.physical *= v;
          else if (d.k === 'artsDamageScale') dmgScale.arts *= v;
          else if (d.k === 'elementDamageScale') dmgScale.element *= v;
          else dmgScale.true *= v;
          continue;
        }
        if (d.k === 'defShred') defShredPct += v;
        else if (d.k === 'resShred') resShredPct += v;
        else if (d.k === 'defShredFlat') defShredFlat += v;
        else if (d.k === 'resShredFlat') resShredFlat += v;
        else if (d.k === 'defScale') defScale *= v;
        else if (d.k === 'resScale') resScale *= v;
        else if (d.k === 'artsFlatDamage') artsFlatDamage += v;
      }

      const fragilityFor = (key: TargetModifierKey): number => {
        const group = grouped.get(key);
        if (!group) return 0;
        // 同类脆弱取最高：多源部分覆盖按数值降序独立计算联合覆盖期望（0/1 项时与旧公式恒等）。
        const full = group.full ?? 0;
        const partials = group.partial.filter((item) => item.value > full).sort((a, b) => b.value - a.value);
        let expected = 0;
        let uncovered = 1;
        for (const { value, uptime } of partials) {
          const p = clamp01(uptime);
          expected += uncovered * p * value;
          uncovered *= 1 - p;
        }
        return expected + uncovered * full;
      };
      const general = fragilityFor('fragility');
      const physical = fragilityFor('physicalFragility');
      const arts = fragilityFor('artsFragility');
      // 展开 (1 + 通用%) × (1 + 类型%)，快照仍以等效百分点表示。
      const fragility = {
        physical: general + physical + general * physical / 100,
        arts: general + arts + general * arts / 100,
        true: general,
        element: fragilityFor('elementFragility'),
      };

      const pooled = base.hpPooled ?? base.hp;
      const basis = base.hpRatioBasis ?? 'local';

      return {
        base,
        t,
        ...(defense ? { defense: defense.defense } : {}),
        def: Math.max(0, ((defense?.def ?? base.def) * (1 - clamp01(defShredPct / 100)) - defShredFlat) * defScale),
        res: Math.max(0, (((defense?.res ?? base.res) - resShredFlat) * (1 - clamp01(resShredPct / 100)) -
          (flagSet.has('frozen') ? 15 : 0)) * resScale),
        artsFlatDamage,
        fragility,
        damageScale: dmgScale,
        flags: flagSet,
        hp: {
          local: base.hp,
          pooled,
          ratioBasis: basis,
          ratioBase: hpForRatio(base),
          ambiguous: pooled !== base.hp,
        },
        live: effective,
        notes: [...new Set(notes)],
      };
    },
  };
}

/** 只有基础值、无任何 debuff 的目标快照（resolve 阶段 / 木桩） */
export const staticTargetTimeline = (base: TargetProfile): TargetTimeline =>
  buildTargetTimeline(base, [], []);

export const baseTargetState = (base: TargetProfile): TargetState =>
  staticTargetTimeline(base).at(0);

/**
 * 单次伤害结算。
 *
 * 基础伤害 = 攻击力 × 攻击力倍率 + 附加攻击力
 * 物理：max(5%, 基础 - 有效防御)
 * 法术：max(5%, 基础 × (100 - 有效法抗) / 100)
 * 最终：× 攻击方伤害乘区 × (1 + 该伤害类型的等效脆弱%) × 目标伤害倍率
 *
 * PRTS：脆弱「时点为受到伤害时，其后于防御力计算、法术抗性计算处理」——即减伤之后再乘。
 */
type DamageInput = Pick<Hit, 'type' | 'atkScale' | 'damageScale' | 'damageBounds' | 'flat' | 'penFlat' | 'penPct' | 'weakness' | 'atkBase'>;
type DamageStats = { atk: number; damageMult: number;
  damageMultByType?: Partial<Record<DamageType, number>>;
  ignoreDefPct: number; pen: { phys: number; arts: number };
  ignoreResPct?: number; ignoreDefFlat?: number; ignoreResFlat?: number };

/** 攻击方无视防御%（物法共用 + 命中自带）。 */
const physicalIgnorePct = (stats: DamageStats, hit: DamageInput): number =>
  stats.ignoreDefPct + (hit.penPct?.phys ?? 0);
/** 法术无视抗性%：物法共用的 ignoreDefPct + 仅法术的 ignoreResPct + 命中自带。 */
const artsIgnorePct = (stats: DamageStats, hit: DamageInput): number =>
  stats.ignoreDefPct + (stats.ignoreResPct ?? 0) + (hit.penPct?.arts ?? 0);
const physPen = (stats: DamageStats, hit: DamageInput): number =>
  stats.pen.phys + (stats.ignoreDefFlat ?? 0) + (hit.penFlat?.phys ?? 0);
const artsPen = (stats: DamageStats, hit: DamageInput): number =>
  stats.pen.arts + (stats.ignoreResFlat ?? 0) + (hit.penFlat?.arts ?? 0);
type DamageFormula = { minDamageFloor: number };
type DirectAttackBonus = {
  readonly scales: Readonly<Partial<Record<DamageType, number>>>;
  /** 原命中走预计算路径时，使用实际来源的攻击力。 */
  readonly atk?: number;
};

function damageTypeOf(hit: DamageInput, stats: DamageStats, target: TargetState, formula: DamageFormula): DamageType {
  return hit.weakness ? weaknessType(hit, stats, target, formula) : hit.type;
}

export function mitigate(hit: DamageInput, stats: DamageStats, target: TargetState, formula: DamageFormula): number {
  const type = damageTypeOf(hit, stats, target, formula);
  return damageForType(hit, stats, target, formula, type) * (target.defense?.hitChance[type] ?? 1);
}

function damageBase(hit: DamageInput, stats: DamageStats, target: TargetState, type: DamageType,
  direct?: DirectAttackBonus): number {
  const attackScale = direct?.scales[type] ?? 0;
  const extra = attackScale * (direct?.atk ?? stats.atk);
  return (hit.atkBase ?? stats.atk) * hit.atkScale + (hit.flat ?? 0) + extra
    + (type === 'arts' ? target.artsFlatDamage ?? 0 : 0);
}

function damageForType(hit: DamageInput, stats: DamageStats, target: TargetState, formula: DamageFormula,
  type: DamageType, direct?: DirectAttackBonus): number {
  const base = damageBase(hit, stats, target, type, direct);
  if (!(base > 0)) return 0;
  const floor = formula.minDamageFloor * base;

  let dealt: number;
  switch (type) {
    case 'true':
      dealt = base;
      break;
    case 'physical': {
      const def = applyPierce(target.def, physicalIgnorePct(stats, hit), physPen(stats, hit));
      dealt = Math.max(floor, base - def);
      break;
    }
    case 'arts': {
      const res = applyPierce(target.res, artsIgnorePct(stats, hit), artsPen(stats, hit));
      dealt = Math.max(floor, base * (1 - res / 100));
      break;
    }
    case 'element':
      dealt = Math.max(floor, base * (1 - (target.base.elementRes ?? 0) / 100));
      break;
    default:
      dealt = base;
  }

  const amount = dealt * (hit.damageScale ?? 1) * stats.damageMult * (stats.damageMultByType?.[type] ?? 1) *
    (1 + (target.fragility[type] ?? 0) / 100) *
    (target.damageScale[type] ?? 1) *
    (target.defense?.damageScale[type] ?? 1);
  return hit.damageBounds ? Math.min(hit.damageBounds.max, Math.max(hit.damageBounds.min, amount)) : amount;
}

/**
 * PRTS 弱点伤害：先看目标有没有**固定弱点**（客户端 `common_weak_damage_flag` 携带
 * `weak_damage_type`，1 = 物理、2 = 法术），有就直接用该类型。
 *
 * 没有固定弱点时，分别临时计算「理论物理」与「理论法术」（只含攻击力、倍率、
 * 攻击力附加值、物/法穿透、目标防御/法抗；不含脆弱等伤判效果），
 * 近似相等则不转换，否则取**更高**一方的类型。
 */
export function weaknessType(
  hit: { type: DamageType; atkScale: number; flat?: number; atkBase?: number;
    penFlat?: { phys?: number; arts?: number }; penPct?: { phys?: number; arts?: number } },
  stats: DamageStats,
  target: TargetState,
  formula: { minDamageFloor: number },
): DamageType {
  if (hit.type !== 'physical' && hit.type !== 'arts') return hit.type;
  // 目标自带固定弱点：不比较理论值，直接采用。
  const fixed = target.base.weakness;
  if (fixed) return fixed;
  const base = (hit.atkBase ?? stats.atk) * hit.atkScale + (hit.flat ?? 0);
  const floor = formula.minDamageFloor * base;
  const phys = Math.max(floor, base - applyPierce(target.def,
    physicalIgnorePct(stats, hit), physPen(stats, hit)));
  const arts = Math.max(floor, (base + (target.artsFlatDamage ?? 0)) *
    (1 - applyPierce(target.res, artsIgnorePct(stats, hit), artsPen(stats, hit)) / 100));
  if (Math.abs(phys - arts) <= 1e-9) return hit.type;
  return phys > arts ? 'physical' : 'arts';
}

export const unattributedDamageStats: DamageStats = {
  atk: 0, damageMult: 1, ignoreDefPct: 0, ignoreResPct: 0, ignoreDefFlat: 0, ignoreResFlat: 0,
  pen: { phys: 0, arts: 0 },
};

export interface SettledDamage {
  readonly amount: number;
  readonly byType: Readonly<Record<DamageType, number>>;
  readonly hitChance?: number;
  /** 离散概率分支（每条记录真实单发伤害与实际发生概率）；sum(prob * damage) === amount。 */
  readonly atoms?: readonly DamageAtom[];
}

/** 「限伤清0」临时模式阈值：单发伤害 >= 30 万时该分支清 0。 */
export const DAMAGE_CAP_ZERO_LIMIT = 300_000;

/**
 * 临时模式「限伤清0」。
 *
 * 优先按 `damage.atoms` 逐分支判定：单发 >= 30 万的分支清 0，未超限分支保留。
 * 若输入未携带 `atoms`（兼容手工构造的测试输入），回退为按 `weight * hitChance` 还原均伤判定。
 */
export const zeroCappedDamage = (damage: SettledDamage, weight: number, enabled: boolean): SettledDamage => {
  if (!enabled || !(weight > 0)) return damage;
  if (damage.atoms) {
    let anyCapped = false;
    let amount = 0;
    let survivingProb = 0;
    const byType = zeroByType();
    const atoms: DamageAtom[] = [];
    for (const atom of damage.atoms) {
      if (atom.damage >= DAMAGE_CAP_ZERO_LIMIT) {
        anyCapped = true;
        atoms.push({ ...atom, damage: 0 });
      } else {
        atoms.push(atom);
        const weighted = atom.prob * atom.damage;
        amount += weighted;
        byType[atom.type] += weighted;
        if (atom.damage > 0 && atom.prob > 0) survivingProb += atom.prob;
      }
    }
    if (!anyCapped) return damage;
    const effectiveHitChance = clamp01(survivingProb / weight);
    return {
      amount,
      byType,
      atoms,
      ...(effectiveHitChance < 1 - 1e-12 ? { hitChance: effectiveHitChance } : {}),
    };
  }
  const perHit = damage.amount / (weight * (damage.hitChance ?? 1));
  if (!(perHit >= DAMAGE_CAP_ZERO_LIMIT)) return damage;
  return {
    amount: 0,
    byType: zeroByType(),
    hitChance: 0,
  };
};

const noAttackPowerProc = new Map([[1, 1]]);

function attackPowerBranches(procs: readonly AttackPowerProc[]): ReadonlyMap<number, number> {
  let branches = noAttackPowerProc;
  for (const proc of procs) {
    const next = new Map<number, number>();
    for (const [multiplier, probability] of branches) {
      next.set(multiplier, (next.get(multiplier) ?? 0) + probability * (1 - proc.probability));
      const boosted = multiplier * proc.multiplier;
      next.set(boosted, (next.get(boosted) ?? 0) + probability * proc.probability);
    }
    branches = next;
  }
  return branches;
}

/** 保留每个概率分支的实际伤害与类型，供非线性算子与分布统计下游传播。 */
export function settleDamage(
  hit: Hit,
  stats: DamageStats,
  target: TargetState,
  formula: DamageFormula,
  procs: readonly AttackPowerProc[],
  weight: number,
  direct?: DirectAttackBonus,
  hitBranches?: readonly HitBranch[],
  critical?: AttackPowerProc,
): SettledDamage {
  const byType = zeroByType();
  const baseBranches: readonly { readonly prob: number; readonly hit: Hit }[] = hitBranches?.length
    ? hitBranches.map((branch) => ({
        prob: branch.prob,
        hit: {
          ...hit,
          ...(branch.type !== undefined ? { type: branch.type } : {}),
          ...(branch.atkScale !== undefined ? { atkScale: branch.atkScale } : {}),
          ...(branch.damageScale !== undefined ? { damageScale: branch.damageScale } : {}),
          ...(branch.flat !== undefined ? { flat: branch.flat } : {}),
        },
      }))
    : [{ prob: 1, hit }];

  if (procs.length === 0 && !critical && baseBranches.length === 1) {
    const branch = baseBranches[0]!;
    const type = damageTypeOf(branch.hit, stats, target, formula);
    const typeHitChance = target.defense?.hitChance[type] ?? 1;
    const hitChance = branch.prob > 0 ? branch.prob * typeHitChance : 0;
    const singleDamage = damageForType(branch.hit, stats, target, formula, type, direct);
    const landedProb = weight * hitChance;
    const amount = singleDamage * landedProb;
    byType[type] = amount;
    const atoms: DamageAtom[] = landedProb > 0 ? [{ prob: landedProb, damage: singleDamage, type }] : [];
    return { amount, byType, atoms, ...(hitChance < 1 - 1e-12 ? { hitChance } : {}) };
  }

  const procBranches = attackPowerBranches(procs);
  // 相同总倍率可能来自不同的干员暴击和装备触发组合，附伤必须能区分它们。
  const criticalBranches = critical ? attackPowerBranches([critical]) : noAttackPowerProc;

  let total = 0;
  let hitChance = 0;
  const atoms: DamageAtom[] = [];
  for (const branch of baseBranches) {
    if (!(branch.prob > 0)) continue;
    for (const [procMultiplier, procProb] of procBranches) {
      for (const [criticalMultiplier, criticalProb] of criticalBranches) {
        const probability = branch.prob * procProb * criticalProb;
        if (!(probability > 0)) continue;
        const multiplier = procMultiplier * criticalMultiplier;
        const branchStats = multiplier === 1 ? stats : { ...stats, atk: stats.atk * multiplier };
        const type = damageTypeOf(branch.hit, branchStats, target, formula);
        const landed = probability * (target.defense?.hitChance[type] ?? 1);
        const singleDamage = damageForType(branch.hit, branchStats, target, formula, type, direct);
        hitChance += landed;
        const landedProb = landed * weight;
        const weighted = landedProb * singleDamage;
        total += weighted;
        byType[type] += weighted;
        if (landedProb > 0) {
          atoms.push({
            prob: landedProb,
            damage: singleDamage,
            type,
            ...(multiplier !== 1 ? { atkMultiplier: multiplier } : {}),
            ...(criticalMultiplier !== 1 ? { criticalMultiplier } : {}),
          });
        }
      }
    }
  }
  return { amount: total, byType, atoms, ...(hitChance < 1 - 1e-12 ? { hitChance } : {}) };
}

/** 从有伤害的父分支派生子段，保留原始索引，再独立结算子段装备触发、抗性和闪避。 */
export function settleDamageFromAtoms(
  hit: Hit,
  stats: DamageStats,
  target: TargetState,
  formula: DamageFormula,
  parentAtoms: readonly DamageAtom[],
  { scaleProb = 1, inherit = 'attack', direct, procs = [] }: {
    scaleProb?: number;
    inherit?: 'attack' | 'critical' | 'none';
    direct?: DirectAttackBonus;
    procs?: readonly AttackPowerProc[];
  } = {},
): SettledDamage {
  const byType = zeroByType();
  const atoms: DamageAtom[] = [];
  let total = 0;
  let parentProbSum = 0;
  let landedProbSum = 0;
  const procBranches = attackPowerBranches(procs);
  for (let parentIndex = 0; parentIndex < parentAtoms.length; parentIndex++) {
    const parent = parentAtoms[parentIndex]!;
    const baseProb = parent.prob * scaleProb;
    if (!(baseProb > 0 && parent.damage > 0)) continue;
    parentProbSum += baseProb;
    const inheritedMultiplier = inherit === 'attack' ? parent.atkMultiplier ?? 1 :
      inherit === 'critical' ? parent.criticalMultiplier ?? 1 : 1;
    for (const [procMultiplier, procProb] of procBranches) {
      const mult = inheritedMultiplier * procMultiplier;
      const branchStats = mult === 1 ? stats : { ...stats, atk: stats.atk * mult };
      const type = damageTypeOf(hit, branchStats, target, formula);
      const landedProb = baseProb * procProb * (target.defense?.hitChance[type] ?? 1);
      if (!(landedProb > 0)) continue;
      const singleDamage = damageForType(hit, branchStats, target, formula, type, direct);
      landedProbSum += landedProb;
      const weighted = landedProb * singleDamage;
      total += weighted;
      byType[type] += weighted;
      atoms.push({
        prob: landedProb,
        damage: singleDamage,
        type,
        parentIndex,
        parentProb: parent.prob,
        ...(mult !== 1 ? { atkMultiplier: mult } : {}),
        ...(inherit !== 'none' && parent.criticalMultiplier !== undefined ? { criticalMultiplier: parent.criticalMultiplier } : {}),
      });
    }
  }
  const hitChance = parentProbSum > 0 ? landedProbSum / parentProbSum : 0;
  return {
    amount: total,
    byType,
    atoms,
    ...(hitChance < 1 - 1e-12 ? { hitChance } : {}),
  };
}

const applyPierce = (value: number, ignorePct: number, pen: number): number => {
  const afterIgnore = value * (1 - clamp01(ignorePct / 100));
  return Math.max(0, afterIgnore - pen);
};

/**
 * 该次伤害在应用最低伤害保底前是否已经被压到保底线以下。
 * 仅用于「覆盖率线性折算」时的 warning，不改变结算。
 */
export function isFloored(
  hit: DamageInput,
  stats: DamageStats,
  target: TargetState,
  formula: DamageFormula,
  direct?: DirectAttackBonus,
): boolean {
  const type = damageTypeOf(hit, stats, target, formula);
  const base = damageBase(hit, stats, target, type, direct);
  if (!(base > 0)) return false;
  const floor = formula.minDamageFloor * base;
  switch (type) {
    case 'physical': {
      const def = applyPierce(target.def, physicalIgnorePct(stats, hit), physPen(stats, hit));
      return base - def < floor;
    }
    case 'arts': {
      const res = applyPierce(target.res, artsIgnorePct(stats, hit), artsPen(stats, hit));
      return base * (1 - res / 100) < floor;
    }
    case 'element':
      return base * (1 - (target.base.elementRes ?? 0) / 100) < floor;
    default:
      return false;
  }
}

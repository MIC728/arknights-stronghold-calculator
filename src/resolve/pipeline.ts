import type { OperatorBuild, CovenantState, EquipmentInstance } from '../domain/build.ts';
import type { EquipmentState } from '../domain/equipment.ts';
import { TERMINAL_HAMMER, terminalHammerSources } from '../domain/equipment.ts';
import type { Modifier, ModifierCondition } from '../domain/modifier.ts';
import type { ScenarioProfile, TerminalHammerSetup } from '../domain/scenario.ts';
import type { ResolvedStats } from '../domain/stats.ts';
import type { TargetFlag, TargetState } from '../domain/target.ts';
import { targetImmune } from '../domain/target.ts';
import { mergeModifiers } from '../domain/modifier.ts';
import {
  cultivationTier, defaultCultivationTier, getEquipment, getEquipmentTier,
  getPotentialStats, getStatFrameLoosely, modeConstants,
} from '../data/store.ts';
import { getOperatorKit, kitModuleAttributes } from '../data/kits.ts';
import type { ModDef } from '../data/types.ts';
import { covenantModifiers } from './covenant-hooks.ts';
import { deploymentCovenantMods, effectiveContributors } from './covenant-state.ts';
import { fold } from './fold.ts';

export type { FrameLike } from './fold.ts';
export { fold } from './fold.ts';

export interface ResolveRequest {
  readonly operatorId: string;
  readonly build: OperatorBuild;
  readonly scenario: ScenarioProfile;
  readonly covenants: readonly CovenantState[];
  readonly at: number;
  readonly goldenCount?: number;
  /** 开场上场人数，单独结算面板时默认仅部署自己。 */
  readonly deployedCount?: number;
  /** 支援/钩子额外产出的修饰符 */
  readonly extraModifiers?: readonly Modifier[];
  /** 时刻 at 的目标快照，用于条件型修饰符；缺省则不应用条件型效果 */
  readonly target?: Pick<TargetState, 'flags'>;
  /** 装备叠层所需的引擎状态（攻击次数/施法次数）；缺省视为 0。 */
  readonly equipmentState?: EquipmentState;
  /** 全队装备，用于「终极维式重锤」读取场上所有维式重锤。 */
  readonly fieldEquipment?: readonly EquipmentInstance[];
}

const defValue = (m: ModDef, stacks: number): number =>
  m.value ?? (m.c ?? 0) + (m.per ?? 0) * stacks;

function simBonusModifiers(req: ModifierSource): Modifier[] {
  // 自持有养成是战前符文 `char_attribute_mul`：按所选档位的 atkPer/defPer/hpPer
  // 乘算基础属性，先乘白值并取整，再由战中百分比（技能/装备/盟约）乘上去。
  // `ownCultivation: 'none'` 是统一开关：原型干员不可获得，写 none 关闭。
  if (req.build.ownCultivation === 'none') return [];
  // 即使调用方手工构造 build 没写 ownCultivation，也从数据层兜底。
  if (getOperatorKit(req.operatorId)?.ownCultivation === 'none') return [];
  const out: Modifier[] = [];
  // 有档位数据时用所选档位；否则回退到旧 simBonus（数据缺 cultivationTiers 的场景）。
  if (modeConstants.cultivationTiers?.length) {
    const tier = req.build.cultivationTier === undefined
      ? defaultCultivationTier()
      : cultivationTier(req.build.cultivationTier);
    const atkMult = 1 + (tier.atkPer ?? 0) / 100;
    const defMult = 1 + (tier.defPer ?? 0) / 100;
    const hpMult = 1 + (tier.hpPer ?? 0) / 100;
    if (atkMult !== 1) out.push({ k: 'atkBaseMult', v: atkMult, src: 'mode:simBonus' });
    if (defMult !== 1) out.push({ k: 'defBaseMult', v: defMult, src: 'mode:simBonus' });
    if (hpMult !== 1) out.push({ k: 'hpBaseMult', v: hpMult, src: 'mode:simBonus' });
    return out;
  }
  const bonus = modeConstants.simBonus;
  if (bonus.atkBaseMult !== 1) out.push({ k: 'atkBaseMult', v: bonus.atkBaseMult, src: 'mode:simBonus' });
  if (bonus.defBaseMult !== 1) out.push({ k: 'defBaseMult', v: bonus.defBaseMult, src: 'mode:simBonus' });
  if (bonus.hpBaseMult !== 1) out.push({ k: 'hpBaseMult', v: bonus.hpBaseMult, src: 'mode:simBonus' });
  return out;
}

/**
 * 潜力的白值加成（相对 0 潜的累计加算）。
 *
 * 攻击/生命/防御/法抗是面板白值，在 `resolveStats` / battle frame 中与模组一起
 * 加入，再经过局外养成；攻速是局内属性，作为 modifier 注入。
 * `MAGIC_RESISTANCE` 不参与伤害计算，`COST`/`RESPAWN_TIME` 已被脚本忽略
 * （它们影响部署/再部署节奏，不进入 DPS 面板）。
 */
function potentialModifiers(req: ModifierSource): Modifier[] {
  // 攻击/生命/防御/法抗是潜力面板白值，已经在 resolveStats / battle frame 中加入；
  // 只有攻速是局内属性，继续作为 modifier 注入。
  const stats = getPotentialStats(req.operatorId, req.build.potential);
  return stats?.aspd ? [{ k: 'aspd', v: stats.aspd, src: 'potential' }] : [];
}

interface EquipmentContext {
  readonly at: number;
  readonly activeCovenants: number;
  readonly state: EquipmentState;
  readonly field: readonly EquipmentInstance[];
  readonly terminalHammer?: TerminalHammerSetup;
}

const rampValue = (ramp: NonNullable<ModDef['ramp']>, ctx: EquipmentContext): number => {
  const count =
    ramp.source === 'second' ? Math.floor(ctx.at) :
    ramp.source === 'attack' ? ctx.state.attacks :
    ramp.source === 'skillCast' ? ctx.state.skillCasts :
    ramp.source === 'attackOrHeal' ? ctx.state.attacks + (ctx.state.heals ?? 0) :
    ctx.activeCovenants;
  return ramp.per * Math.min(ramp.cap, Math.max(0, count));
};

const MULTIPLICATIVE = new Set<Modifier['k']>(['damageMult', 'damageMultIndependent', 'intervalMult']);

function equipmentModifiers(equipment: readonly EquipmentInstance[], ctx: EquipmentContext): Modifier[] {
  const out: Modifier[] = [];
  for (const inst of equipment) {
    const def = getEquipment(inst.itemId);
    if (!def) continue;
    const tier = getEquipmentTier(def, inst.grade);
    if (!tier) continue;
    for (const m of tier.mods) {
      let v = m.ramp ? rampValue(m.ramp, ctx) : defValue(m, 1);
      if (m.decay && ctx.at >= m.decay.start) {
        const ticks = Math.floor((ctx.at - m.decay.start) / m.decay.step);
        v = Math.max(m.decay.floor, v + m.decay.perStep * ticks);
      }
      if (m.skillDouble && ctx.state.inSkill) v *= 2;
      out.push({
        k: m.k,
        v,
        src: `equip:${inst.itemId}`,
        ...(m.damageType ? { damageType: m.damageType } : {}),
        ...(m.window ? { window: { start: m.window.start, end: m.window.end } } : {}),
        ...(m.group ? { group: m.group } : {}),
        ...(m.condition ? { condition: m.condition } : {}),
        ...(m.coverage ? { coverage: m.coverage } : {}),
      });
    }
  }
  // 终极维式重锤：继承每种特殊锤的「特殊效果」，每种额外 +20% 攻击。
  // 普通锤只有 atkPct，不算特殊效果；坚固/战栗这类效果即使未进入 DPS，也仍然算一种。
  const hammerCount = equipment.reduce((n, item) => n + Number(item.itemId === TERMINAL_HAMMER), 0);
  if (hammerCount) {
    const sources = terminalHammerSources(equipment, ctx.field, ctx.terminalHammer);
    for (const source of sources) {
      if (ctx.terminalHammer?.mode !== 'manual' && equipment.some(item => item.itemId === source.itemId)) continue;
      const def = getEquipment(source.itemId);
      const tier = def ? getEquipmentTier(def, source.grade) : undefined;
      for (const m of tier?.mods ?? []) {
        // 特殊锤自身的攻击力不是「继承的特殊效果」；终极锤只按每种 +20%。
        if (m.k === 'atkPct') continue;
        let v = m.ramp ? rampValue(m.ramp, ctx) : defValue(m, 1);
        if (m.decay && ctx.at >= m.decay.start) {
          const ticks = Math.floor((ctx.at - m.decay.start) / m.decay.step);
          v = Math.max(m.decay.floor, v + m.decay.perStep * ticks);
        }
        if (m.skillDouble && ctx.state.inSkill) v *= 2;
        out.push({
          k: m.k,
          v,
          src: `equip:${TERMINAL_HAMMER}`,
          ...(m.damageType ? { damageType: m.damageType } : {}),
          ...(m.window ? { window: { start: m.window.start, end: m.window.end } } : {}),
          ...(m.group ? { group: m.group } : {}),
          ...(m.condition ? { condition: m.condition } : {}),
          ...(m.coverage ? { coverage: m.coverage } : {}),
        });
      }
    }
    out.push({ k: 'atkPct', v: 20 * sources.length * hammerCount, src: `equip:${TERMINAL_HAMMER}` });
  }
  return out;
}

const flagsFor = (c: ModifierCondition): readonly TargetFlag[] => {
  switch (c) {
    case 'target-paralyzed': return ['paralyzed'];
    case 'target-frozen': return ['frozen'];
    case 'target-cold-or-frozen': return ['cold', 'frozen'];
    case 'target-slowed': return ['slowed'];
    case 'target-stunned': return ['stunned'];
  }
};

const conditionMet = (c: ModifierCondition, t: Pick<TargetState, 'flags'>): boolean =>
  flagsFor(c).some((f) => t.flags.has(f));

/**
 * 汇总所有来源的修饰符，做「同类取最高」归并，并按目标状态过滤条件型条目。
 *
 * 归并放在这里而不是 fold 里，是为了让 fold 保持纯加法、可单测。
 */
export function collectModifiers(req: ResolveRequest): Modifier[] {
  return prepareModifiers(req)(req);
}

type ModifierSample = Pick<ResolveRequest, 'at' | 'target' | 'extraModifiers' | 'equipmentState'>;
type ModifierSource = Omit<ResolveRequest, keyof ModifierSample>;

/** Per-loadout constants only. Keep dynamic inputs and merge order identical to a one-off resolve. */
export function prepareModifiers(req: ModifierSource) {
  const activeCovenants = new Set(req.covenants.filter((c) => c.active).map((c) => c.id)).size;
  const stackAttack = getOperatorKit(req.operatorId)?.stackAttack?.[req.build.state];
  const stackAttackPct = stackAttack ? Math.floor(req.covenants.reduce((total, state) =>
    state.active && stackAttack.bonds.includes(state.id) ? total + state.stacks : total, 0) / stackAttack.divisor)
    * stackAttack.attackPct : 0;
  const coverage = req.scenario.battle?.coverage;
  const ratio = (key: Modifier['coverage']): number => {
    if (key === 'paralysis' && targetImmune(req.scenario.target, 'paralyzed')) return 0;
    const raw = key ? coverage?.[key] : undefined;
    return raw === undefined ? 1 : Math.min(1, Math.max(0, raw));
  };
  // 乘区按「超出 1 的部分」缩放：覆盖率 50% 时，×1.3 应变成 ×1.15，而不是 ×0.65。
  const scaleCoverage = (m: Modifier): Modifier => {
    if (!m.coverage) return m;
    const r = ratio(m.coverage);
    return { ...m, v: MULTIPLICATIVE.has(m.k) ? 1 + (m.v - 1) * r : m.v * r };
  };
  const base = [...simBonusModifiers(req), ...potentialModifiers(req)];
  const bonds = covenantModifiers(req.covenants, undefined, req.goldenCount ?? 0);
  const deployments = req.scenario.battle?.kazimierzExtraDeployments ?? req.deployedCount ?? 1;
  const stackBonus: Modifier[] = stackAttackPct > 0
    ? [{ k: 'atkPct', v: stackAttackPct, src: `trait:${req.operatorId.split('_').at(-1)}` }] : [];
  const suffix: Modifier[] = [];
  /**
   * 维多利亚 6 人：每携带 1 件装备攻击力 +40%，进阶（grade 2）装备改为 +80%。
   * 加成取决于装备件数/品质，静态 hook 表达不了，和上面的一级门控放在一起。
   */
  const victoria = req.covenants.find((c) => c.id === 'victoriaShip' && c.active);
  if (victoria && effectiveContributors(victoria) >= 6) {
    const basic = req.build.equipment.filter((item) => item.grade === 1).length;
    const advanced = req.build.equipment.filter((item) => item.grade === 2).length;
    const bonus = 40 * basic + 80 * advanced;
    if (bonus > 0) {
      suffix.push({ k: 'atkPct', v: bonus, src: 'covenant:victoriaShip' });
    }
  }

  /**
   * 莱塔尼亚 6 人：乐部在场给莱塔尼亚干员攻速。乐部数量不可逐帧模拟，
   * 按常驻估计（默认 +100，可配置）。
   */
  const lethania = req.covenants.find((c) => c.id === 'lethaniaShip' && c.active);
  if (lethania && effectiveContributors(lethania) >= 6) {
    const aspd = req.scenario.battle?.lethania6Aspd ?? 100;
    if (aspd !== 0) suffix.push({ k: 'aspd', v: aspd, src: 'covenant:lethaniaShip' });
  }

  /**
   * 独行：在场仅 1 名【独行】时，攻击力和生命值 +60%。
   * 攻击力来自 covenants.json 的 hook，生命上限这条没有 hook，补在这里。
   */
  if (req.covenants.some((c) => c.id === 'soloShip' && c.active && c.contributors === 1)) {
    suffix.push({ k: 'hpPct', v: 60, src: 'covenant:soloShip' });
  }

  const equipped = req.build.equipment.length > 0;
  const golden = req.build.state === 'golden';
  return ({ at, target, extraModifiers, equipmentState }: ModifierSample): Modifier[] => {
    const raw = [...base];
    if (equipped) raw.push(...equipmentModifiers(req.build.equipment, {
      at, activeCovenants, state: equipmentState ?? { attacks: 0, skillCasts: 0 },
      field: req.fieldEquipment ?? req.build.equipment, terminalHammer: req.scenario.battle?.terminalHammer,
    }));
    raw.push(...bonds, ...deploymentCovenantMods(req.covenants, at, deployments), ...stackBonus);
    if (extraModifiers) raw.push(...extraModifiers);
    raw.push(...suffix);
    const live: Modifier[] = [];
    let grouped = false;
    for (const m of raw) {
      if (!equipped && m.src === 'covenant:victoriaShip') continue;
      if (m.window && !(at >= m.window.start && at < m.window.end)) continue;
      if (m.condition && (!target || !conditionMet(m.condition, target))) continue;
      if (m.group) grouped = true;
      // 精锐协防干员的伤害倍率覆盖基础档。
      live.push(scaleCoverage(golden && m.k === 'damageMult' && m.src === 'covenant:emptyShip'
        ? { ...m, v: 1.4 } : m));
    }
    return grouped ? mergeModifiers(live) : live;
  };
}

/** 单时刻属性结算（数据 → Modifier → Stats） */
export function resolveStats(req: ResolveRequest): ResolvedStats {
  const raw = getStatFrameLoosely(req.operatorId, req.build.elite, req.build.level);
  if (!raw) {
    throw new Error(
      `缺少干员面板: ${req.operatorId} elite=${req.build.elite} lv=${req.build.level}`,
    );
  }
  // 模组固定属性和潜能白值都是面板属性，在局外养成乘法之前加入 frame。
  const module = kitModuleAttributes(req.build);
  const potential = getPotentialStats(req.operatorId, req.build.potential);
  const frame = {
    ...raw,
    atk: raw.atk + (module?.atk ?? 0) + (potential?.atk ?? 0),
    hp: raw.hp + (module?.max_hp ?? 0) + (potential?.hp ?? 0),
    def: raw.def + (module?.def ?? 0) + (potential?.def ?? 0),
    res: raw.res + (module?.magic_resistance ?? 0) + (potential?.res ?? 0),
  };
  return fold(frame, collectModifiers(req), req.scenario.formula);
}

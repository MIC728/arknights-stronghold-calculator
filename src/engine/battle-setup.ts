import { genericKitMechanics } from '../attack/builtin/operators/generic.ts';
import { hasKitMechanics, kitMechanicsFor } from '../attack/builtin/operators/registry.ts';
import type { Element, OperatorMechanics } from '../attack/builtin/operators/types.ts';
import { getOperatorKit, kitLoadout, kitSkillType } from '../data/kits.ts';
import { getOperator, getPotentialStats, getStatFrameLoosely } from '../data/store.ts';
import type { CovenantState } from '../domain/build.ts';
import type { Modifier, TimeWindow } from '../domain/modifier.ts';
import type { ScenarioProfile } from '../domain/scenario.ts';
import type { TargetFlagDraft, TargetModifierDraft } from '../domain/target.ts';
import type { TeamMember } from '../domain/team.ts';
import type { EquipmentHooks } from '../resolve/equipment-hooks.ts';
import { covenantSkillCost, receivesCovenant } from '../resolve/covenant-state.ts';
import { resolveEquipment } from '../resolve/equipment.ts';
import type { AttackFrameSchedule } from '../timing/attack-frame-schedule.ts';
import { burningMeter } from './burning.ts';
import type { IberiaDot } from './covenant-runtime.ts';
import { customExtrasFor, customInitialSpFor, customModifiersFor, customSpPerSecondFor, customWeaknessFor } from './custom-buff.ts';
import type { CalculateInput } from '../domain/calculate-input.ts';
import { createElementState } from './element-system.ts';
import type { ElementState } from './element-system.ts';
import { trackTargetDefense } from './target-defense.ts';

export type Loadout = ReturnType<typeof kitLoadout>;

export interface Actor {
  readonly member: TeamMember;
  readonly short: string;
  readonly loadout: Loadout;
  readonly kit: OperatorMechanics;
  readonly frame: NonNullable<ReturnType<typeof getStatFrameLoosely>>;
  readonly buffs: Modifier[];
  readonly timedBuffs: Map<string, { mod: Modifier; start: number; end: number; decay: number }>;
  readonly markers: Map<string, Map<Actor, number>>;
  readonly inspiration: Modifier[];
  readonly casts: number[];
  readonly windows: (TimeWindow & { castIndex: number; complete: boolean })[];
  readonly swiftSkillEnds: number[];
  readonly cost: number;
  readonly maxSp: number;
  readonly skillType: ReturnType<typeof kitSkillType>;
  readonly equipment: EquipmentHooks;
  /** 自定义 buff 注入的弱点伤害开关。 */
  readonly customWeakness: boolean;
  readonly customModifiers: readonly Modifier[];
  readonly customExtras: ReturnType<typeof customExtrasFor>;
  readonly customSpPerSecond: number;
  /** 累计攻击次数，用于「每次攻击攻速+N」类装备叠层 */
  attacks: number;
  /** 累计治疗次数（动能加速器：攻击或治疗都叠层） */
  heals: number;
  sp: number;
  /** 阻回（SP_RECOVER_STOPPED）截止时刻；自然回技在 `now` 早于它时暂停。 */
  spBlockedUntil: number;
  pendingCast: number;
  nextManualSchemeCast: number;
  nextAttack: number;
  earliestAttackFrame: number;
  attackFrames?: AttackFrameSchedule;
  /** Set only for an audited switch that mounted after this owner's Ability tick. */
  lateModeMount?: number;
  since: number;
  end: number;
  ammo: number;
  alive: boolean;
  deadAt: number;
  blocks: readonly number[];
  vortex: readonly number[] | undefined;
  healing: number;
  selfLifeLoss: number;
  /** 该干员自身的警告（不含全局）；最终报告 = 全局警告 + 本集合。 */
  readonly ownWarnings: Set<string>;
}

export interface Enemy {
  hp: number;
  /** 耐久预演时，血线按实际领袖生命推进。 */
  defenseHp?: number;
  readonly defense?: ReturnType<typeof trackTargetDefense>;
  readonly modifiers: Map<string, TargetModifierDraft>;
  readonly flags: Map<string, TargetFlagDraft>;
  readonly element: Record<Element, ElementState<Actor>>;
  readonly iberiaDots: Map<Actor, IberiaDot>;
  readonly burning: ReturnType<typeof burningMeter>;
  arcaneShred: number;
  erosionShred: number;
}

export function buildBattleEnemies(
  scenario: ScenarioProfile,
  count: number,
  targetMaxHp: number,
  previewDefenseHp?: number,
): Enemy[] {
  return Array.from({ length: count }, () => ({
    hp: targetMaxHp,
    modifiers: new Map(),
    flags: new Map(),
    iberiaDots: new Map(),
    defenseHp: previewDefenseHp,
    defense: scenario.target.defenses?.length ? trackTargetDefense(scenario.target, previewDefenseHp) : undefined,
    element: createElementState<Actor>(),
    burning: burningMeter(),
    arcaneShred: 0,
    erosionShred: 0,
  }));
}

export function buildBattleActors(params: {
  activeMembers: readonly TeamMember[];
  activeSkill?: CalculateInput['activeSkill'];
  skillSubjectSlotId?: string;
  scenario: ScenarioProfile;
  covenants: ReadonlyMap<string, CovenantState>;
  customBuffs: CalculateInput['customBuffs'];
  hasEliteTarget: boolean;
  covenantStacks: (id: string) => number;
  activeCovenantStacks: (id: string) => number;
}): { actors: Actor[]; firstSkillBuffs: Map<Actor, Modifier> } {
  const {
    activeMembers, activeSkill, skillSubjectSlotId, scenario, covenants,
    customBuffs = [], hasEliteTarget, covenantStacks, activeCovenantStacks,
  } = params;
  const solo = covenants.get('soloShip');
  const sunt = covenants.get('suntShip');
  const activeSlotIds = new Set(activeMembers.map((member) => member.slotId));

  const actors: Actor[] = activeMembers.flatMap((member): Actor[] => {
    const operator = getOperatorKit(member.build.operatorId);
    const definition = getOperator(member.build.operatorId);
    if (!definition && !operator) return [];
    const short = member.build.operatorId.split('_').at(-1)!;
    const loadout: Loadout = operator
      ? kitLoadout(member.build, operator, member.slotId === skillSubjectSlotId ? activeSkill : undefined)
      : {
          index: 1, stage: 0, module: undefined, attributes: undefined, talents: {}, id: 'attack.normal',
          skill: {
            skillId: '', name: '', rank: member.build.state === 'golden' ? 7 : 4, duration: 0,
            spCost: 0, initSp: 0, spType: '', effects: {}, basic: { mode: 'unsupported' },
          },
        };
    // 干员可调建模参数（UI 编辑）覆盖技能黑板同名 key，模型按 key 读取。
    const rawParams = member.build.params ?? {};
    const numericParams = Object.fromEntries(
      Object.entries(rawParams).filter(([, v]) => typeof v === 'number')) as Record<string, number>;
    // 成员型参数（如帕拉斯 S3 精力充沛目标）只接受 `self` 或当前在场槽位。
    // 队伍变动后残留的旧槽位必须回退为自己，否则模型会走「队友分支」：自身峰值不加，
    // buff 又推给不存在的槽位，表现为单编位时精力充沛静默失效。
    const paramChoices = Object.fromEntries(
      Object.entries(rawParams).filter(([, v]) =>
        typeof v === 'string' && (v === 'self' || activeSlotIds.has(v))),
    ) as Record<string, string>;
    const effects = { ...loadout.skill.effects, ...numericParams };
    const name = definition?.name ?? member.build.operatorId;
    const ownWarnings = new Set<string>();
    if (!operator) {
      ownWarnings.add(`${name} 缺少棋子技能数据，按单体普攻估算`);
    } else if (!hasKitMechanics(short)) {
      const skillNote = loadout.skill.basic?.mode === 'unsupported' ? '；所选技能待建模，按常态估算' : '';
      ownWarnings.add(`${name} 使用粗模（单目标单段；天赋、模组特效、卫戍特质和复杂技能效果待补）${skillNote}`);
    }
    const factory = operator ? kitMechanicsFor(short) : genericKitMechanics;
    const kit = factory({
      index: loadout.index, stage: loadout.stage, effects,
      elite: member.build.elite, level: member.build.level,
      golden: member.build.state === 'golden',
      talents: loadout.talents,
      ...(operator?.teamTalentTargets && { teamTalentTargets: operator.teamTalentTargets }),
      ...(loadout.attributes ? { moduleAttributes: loadout.attributes } : {}),
      ...(operator?.basicAttack ? { basicAttack: operator.basicAttack } : !operator ? {
        basicAttack: {
          damageType: definition?.profession === 'CASTER' ? 'arts' : 'physical',
          attacksWhenInactive: true,
          attacksWhenActive: true,
        },
      } : {}),
      ...(loadout.skill.basic && { basicSkill: loadout.skill.basic }),
      ...(loadout.module ? { moduleType: loadout.module.type } : {}),
      slotId: member.slotId,
      ...(Object.keys(paramChoices).length ? { paramChoices } : {}),
    });
    const stats = getStatFrameLoosely(member.build.operatorId, member.build.elite, member.build.level);
    if (!stats) throw new Error(`缺少干员面板：${member.build.operatorId}`);
    const module = loadout.attributes;
    const potential = getPotentialStats(member.build.operatorId, member.build.potential);
    const frame = {
      ...stats,
      atk: stats.atk + (module?.atk ?? 0) + (potential?.atk ?? 0),
      hp: stats.hp + (module?.max_hp ?? 0) + (potential?.hp ?? 0),
      def: stats.def + (module?.def ?? 0) + (potential?.def ?? 0),
      res: stats.res + (module?.magic_resistance ?? 0) + (potential?.res ?? 0),
    };
    const equipment = resolveEquipment(member, activeMembers, scenario.battle?.terminalHammer);
    equipment.warnings.forEach((warning) => ownWarnings.add(warning));
    const baseCost = covenantSkillCost(member, sunt, loadout.skill.spCost);
    // 可靠怀表：技能开启所需技力 -20%。与绝技的 -30% 同类，按乘法后再向上取整。
    const cost = equipment.costPct > 0
      ? Math.max(1, Math.ceil(baseCost * (1 - Math.min(0.9, equipment.costPct))))
      : baseCost;
    const maxSp = cost * (kit.chargeCount ?? 1);
    const kitInitialSp = kit.initialSpOverride
      ? kit.initialSpOverride({ eliteTarget: hasEliteTarget })
      : (kit.initialSp ?? 0);
    const initial = loadout.skill.initSp + equipment.deploymentSp + kitInitialSp +
      (solo?.contributors === 1 && receivesCovenant(member, solo) ? 15 : 0) +
      customInitialSpFor(customBuffs, member.build.operatorId, member.slotId);
    const buffs = [...(kit.initialModifiers?.({ eliteTarget: hasEliteTarget, covenantStacks, activeCovenantStacks }) ?? [])];
    return [{
      member, short, loadout, kit, frame, buffs, timedBuffs: new Map(), markers: new Map(),
      inspiration: [], casts: [], windows: [], swiftSkillEnds: [],
      cost, maxSp, equipment, skillType: kitSkillType(loadout.skill.skillId),
      customWeakness: customWeaknessFor(customBuffs, member.build.operatorId, member.slotId),
      customModifiers: customModifiersFor(customBuffs, member.build.operatorId, member.slotId),
      customExtras: customExtrasFor(customBuffs, member.build.operatorId, member.slotId),
      customSpPerSecond: customSpPerSecondFor(customBuffs, member.build.operatorId, member.slotId),
      attacks: 0,
      heals: 0,
      // 初始技力 Buff 只在这里加一次；不管是基础还是自定义，都不能超过技力槽。
      sp: Math.min(maxSp, Math.max(0, initial)),
      spBlockedUntil: -Infinity, pendingCast: Infinity, nextManualSchemeCast: -Infinity,
      nextAttack: 0, earliestAttackFrame: 0,
      since: Infinity, end: Infinity, ammo: 0, alive: true, deadAt: Infinity, blocks: [], vortex: undefined,
      healing: 0, selfLifeLoss: 0, ownWarnings,
    }];
  });

  const firstSkillBuffs = new Map<Actor, Modifier>();
  const skillTalents = actors.flatMap((a) => a.kit.teamSkillTalent ?? []);
  for (const a of actors) {
    const talents = skillTalents.filter((talent) => talent.recipients.includes(a.member.build.operatorId));
    if (talents.length) {
      a.sp = Math.min(a.maxSp, a.sp + Math.max(...talents.map((talent) => talent.initialSp)));
      const best = talents.reduce((max, talent) => talent.firstSkillAspd > max.firstSkillAspd ? talent : max);
      if (best.firstSkillAspd > 0) firstSkillBuffs.set(a, { k: 'aspd', v: best.firstSkillAspd, src: best.source });
    }
  }

  return { actors, firstSkillBuffs };
}

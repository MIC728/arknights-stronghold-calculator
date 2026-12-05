import { genericKitMechanics } from '../attack/builtin/operators/generic.ts';
import { kitMechanicsFor, hasKitMechanics } from '../attack/builtin/operators/registry.ts';
import type { BattleActions, Element, ElementBurst, HitExpectation, OperatorMechanics, TeamActions } from '../attack/builtin/operators/types.ts';
import { covenantAdditionalDamage, covenantTargetDrafts, unimplementedCovenants } from '../covenants/interpreter.ts';
import { lookupAttackCadence } from '../data/attack-cadence.ts';
import { kitLoadout, getOperatorKit, kitRestartsShorterAttack, kitSkillType } from '../data/kits.ts';
import { getOperator, getPotentialStats, getStatFrameLoosely } from '../data/store.ts';
import type { CovenantState } from '../domain/build.ts';
import type { Hit } from '../domain/damage.ts';
import type { Modifier, TimeWindow } from '../domain/modifier.ts';
import type { PanelSnapshot } from '../domain/report.ts';
import type { EquipmentHooks } from '../middleware/equipment.ts';
import { hpForRatio, phaseAt, totalDuration } from '../domain/scenario.ts';
import type { BattleEvent } from '../domain/scenario.ts';
import type { GridPos, TeamMember } from '../domain/team.ts';
import { coversSupportRange } from '../domain/team.ts';
import { ALWAYS, targetImmune } from '../domain/target.ts';
import type { TargetFlagDraft, TargetModifierDraft } from '../domain/target.ts';
import {
  activeCovenants, additionalCovenantMods, arcaneShredCap, covenantSkillCost, effectiveContributors,
  estimateUrsusStacks, membership, receivesCovenant, siracusaDeploymentDuration, steadfastFragility, swiftExpectedRecovery,
} from '../resolve/covenant-state.ts';
import { resolveEquipment } from '../resolve/equipment.ts';
import { collectModifiers, fold } from '../resolve/pipeline.ts';
import { createClock, phaseSpans } from '../time/clock.ts';
import { clampAttackInterval, MIN_ATTACK_FRAMES } from '../time/quantize.ts';
import { attackFrameRow, AttackFrameSchedule } from '../timing/attack-frame-schedule.ts';
import type { EmitAttackFrame } from '../timing/attack-frame-schedule.ts';
import type { TimedDamage } from './aggregate.ts';
import type { CalculateInput } from './evaluate.ts';
import type { SettledDamage } from './target.ts';
import { buildTargetTimeline, isFloored, settleDamage, unattributedDamageStats } from './target.ts';
import { trackTargetDefense } from './target-defense.ts';
import { accumulateBurningSource, burningBurstShred, burningMeter } from './burning.ts';
import {
  customExtrasFor, customInitialSpFor, customModifiersFor, customSpPerSecondFor, customTargetDrafts,
  customWeaknessFor,
} from './custom-buff.ts';

const EPS = 1e-8;
const ready = (t: number, when: number) => t + EPS >= when;
const modifier = (k: Modifier['k'], v: number, src: string): Modifier => ({ k, v, src });
const relativePosition = (source: TeamMember, target?: GridPos) => {
  if (!source.pos || !target) return undefined;
  const [dr, dc] = source.facing ?? [0, 1];
  const row = target.row - source.pos.row;
  const col = target.col - source.pos.col;
  return { row: row * dc - col * dr, col: row * dr + col * dc };
};
type Loadout = ReturnType<typeof kitLoadout>;
type ActionFrame = Pick<BattleActions, 'time' | 'frameStep' | 'targets' | 'eliteTarget' | 'vortex' | 'sp'>;
interface TracedBuff {
  readonly src: string;
  readonly k: string;
  readonly v: number;
  readonly spans: { start: number; end: number }[];
}
export interface SkillTrace {
  readonly panel: PanelSnapshot;
  readonly buffs: Map<string, TracedBuff>;
}

interface ActorTrace {
  readonly events: (TimedDamage & SettledDamage & { castIndex?: number })[];
  readonly skillTraces: Map<number, SkillTrace>;
  readonly lastFrameBuffs: TracedBuff[];
  panelStart?: PanelSnapshot;
  panelSkill?: PanelSnapshot;
  panelMid?: number;
}

interface Actor {
  readonly member: TeamMember;
  readonly short: string;
  readonly loadout: Loadout;
  readonly kit: OperatorMechanics;
  readonly frame: NonNullable<ReturnType<typeof getStatFrameLoosely>>;
  readonly buffs: Modifier[];
  readonly timedBuffs: Map<Actor, { mod: Modifier; start: number; end: number; decay: number }>;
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
  nextAttack: number;
  earliestAttackFrame: number;
  attackFrames?: AttackFrameSchedule;
  since: number;
  end: number;
  ammo: number;
  alive: boolean;
  deadAt: number;
  blocks: readonly number[];
  vortex: readonly number[] | undefined;
  talentUsed: boolean;
  snow: Set<number>;
  nextSnowTick: number;
  dust: number;
  dustReturns: number[];
  healing: number;
  selfLifeLoss: number;
  nextLifeLoss: number;
  /** 该干员自身的警告（不含全局）；最终报告 = 全局警告 + 本集合。 */
  readonly ownWarnings: Set<string>;
}

type ElementState = { value: number; end: number; next: number; owner?: Actor };
interface IberiaDot {
  stacks: number;
  next: number;
  end: number;
  applications: { end: number; weight: number }[];
}
interface Enemy {
  hp: number;
  /** 耐久预演时，血线按实际领袖生命推进。 */
  defenseHp?: number;
  readonly defense?: ReturnType<typeof trackTargetDefense>;
  readonly modifiers: Map<string, TargetModifierDraft>;
  readonly flags: Map<string, TargetFlagDraft>;
  readonly element: Record<Element, ElementState>;
  readonly iberiaDots: Map<Actor, IberiaDot>;
  readonly burning: ReturnType<typeof burningMeter>;
  arcaneShred: number;
  erosionShred: number;
}

export function simulateBattle(input: CalculateInput, subject: TeamMember) {
  const { members, ...battle } = simulateTeamBattle(input, subject);
  const member = members.get(subject.slotId);
  if (!member) throw new Error(`未建立战斗模型：${subject.build.operatorId}`);
  return { ...battle, ...member };
}

export function simulateTeamBattle(input: CalculateInput, skillSubject?: TeamMember, skillTraceUntil = 0,
  previewDefenseHp?: number) {
  const { scenario } = input;
  if (!scenario.battle?.resetEachPhase || scenario.phases.length <= 1) {
    return simulateRound(input, skillSubject, skillTraceUntil, previewDefenseHp);
  }
  const rounds: (ReturnType<typeof simulateRound> & { start: number })[] = [];
  for (const [i, phase] of phaseSpans(scenario).entries()) {
    const events = scenario.battle.events?.filter((e) => e.at >= phase.start && e.at < phase.end)
      .map((e) => ({ ...e, at: e.at - phase.start })) ?? [];
    const result = simulateRound({ ...input, scenario: { ...scenario,
      phases: [scenario.phases[i]!], battle: { ...scenario.battle, events },
    } }, skillSubject, Math.max(0, skillTraceUntil - phase.start), previewDefenseHp);
    rounds.push({ ...result, start: phase.start });
  }
  const first = rounds[0]!, last = rounds.at(-1)!;
  const members = new Map([...first.members].map(([slotId, firstMember]) => {
    const events: ActorTrace['events'] = [];
    const casts: Actor['casts'] = [];
    const windows: Actor['windows'] = [];
    const skillTraces: ActorTrace['skillTraces'] = new Map();
    const support: typeof firstMember.support = [];
    const warnings = new Set<string>();
    let healing = 0, selfLifeLoss = 0;
    for (const round of rounds) {
      const member = round.members.get(slotId)!;
      const castOffset = casts.length;
      for (const event of member.events) events.push({ ...event, t: event.t + round.start,
        castIndex: event.castIndex === undefined ? undefined : event.castIndex + castOffset });
      for (const window of member.main.windows) windows.push({
        ...window, start: window.start + round.start, end: window.end + round.start, castIndex: window.castIndex + castOffset,
      });
      for (const [index, trace] of member.skillTraces) {
        const buffs = new Map([...trace.buffs].map(([key, buff]) => [key, {
          ...buff, spans: buff.spans.map(({ start, end }) => ({ start: start + round.start, end: end + round.start })),
        }]));
        skillTraces.set(index + castOffset, { panel: { ...trace.panel, at: trace.panel.at + round.start }, buffs });
      }
      for (const t of member.main.casts) casts.push(t + round.start);
      for (const buff of member.support) support.push({ ...buff, start: buff.start + round.start, end: buff.end + round.start });
      member.warnings.forEach((warning) => warnings.add(warning));
      healing += member.main.healing;
      selfLifeLoss += member.main.selfLifeLoss;
    }
    const skillWindow = windows.find((window) => window.complete) ?? windows[0];
    const panelRound = skillWindow && rounds.find((round) =>
      round.members.get(slotId)?.main.windows.some((window) => window.start + round.start === skillWindow.start));
    const localPanel = panelRound?.members.get(slotId)?.panel.inSkill;
    const skillAt = localPanel && panelRound ? localPanel.at + panelRound.start : undefined;
    const inSkill = localPanel && skillAt !== undefined && skillWindow &&
      skillAt >= skillWindow.start && skillAt < skillWindow.end ? { ...localPanel, at: skillAt } : null;
    return [slotId, { ...last.members.get(slotId)!, events, skillTraces, support, warnings: [...warnings],
      panel: { ...firstMember.panel, inSkill },
      main: { ...firstMember.main, casts, windows, healing, selfLifeLoss } }] as const;
  }));
  return { target0: first.target0, covenantStacks: last.covenantStacks,
    ursusTemporaryStacks: last.ursusTemporaryStacks,
    combatRanges: rounds.flatMap((round) => round.combatRanges.map(({ end, clearedAt }) => ({
      start: round.start,
      end: round.start + end,
      clearedAt: clearedAt === undefined ? undefined : round.start + clearedAt,
    }))),
    combatDuration: rounds.reduce((seconds, round) => seconds + round.combatDuration, 0), members };
}

/** 在同一场战斗里按时间顺序运行队伍，先应用状态，再结算该次命中。 */
function simulateRound(input: CalculateInput, skillSubject?: TeamMember, skillTraceUntil = 0, previewDefenseHp?: number) {
  const { scenario } = input;
  const duration = totalDuration(scenario);
  const clock = createClock(scenario, scenario.rounding);
  const members = input.team.members;
  // 离场成员不建 Actor（不参与战斗），但仍计入盟约人数/精锐/名册（下方 covenant 逻辑仍用 members）。
  const activeMembers = members.filter((m) => !m.away);
  const fieldEquipment = activeMembers.flatMap((member) => member.build.equipment);
  const teamGoldenCount = input.goldenCount ?? members.filter((m) => m.build.state === 'golden').length;
  const covenants = activeCovenants(members, input.covenants ?? [], teamGoldenCount, input.covenantMode);
  const goldenCount = covenants.get('suntShip')?.contributors ?? teamGoldenCount;
  const covenantStacks = Object.fromEntries([...covenants.values()].map((c) => [c.id, c.stacks]));
  const ursus = covenants.get('ursusShip');
  const ursusTemporaryStacks = estimateUrsusStacks(ursus, input.ursusEstimate, members);
  if (ursus && ursusTemporaryStacks) covenants.set(ursus.id, { ...ursus, stacks: ursus.stacks + ursusTemporaryStacks });
  const warnings = new Set<string>();
  const customBuffs = input.customBuffs ?? [];
  const customTargetModifiers = customTargetDrafts(customBuffs);
  let flooredHit = false;
  // 莱塔尼亚 6 人攻速是条件型设置：未满足时明确说明原因，避免 UI 看起来「填了没用」。
  const lethania = covenants.get('lethaniaShip');
  const lethaniaAspd = scenario.battle?.lethania6Aspd;
  if (lethaniaAspd != null && lethaniaAspd > 0) {
    if (!lethania?.active) warnings.add('莱塔尼亚 6 人攻速未生效：莱塔尼亚盟约未激活');
    else if (effectiveContributors(lethania) < 6) warnings.add(`莱塔尼亚 6 人攻速未生效：当前 ${effectiveContributors(lethania)} 名（需要 6，含调和 +1）`);
  }
  const restrictLethaniaAspd = lethaniaAspd != null && lethaniaAspd > 0 &&
    lethania?.active && effectiveContributors(lethania) >= 6;
  const steady = steadfastFragility(covenants.get('steadShip'), members, scenario);
  const arcane = covenants.get('arcaneShip');
  const arcaneCap = arcaneShredCap(arcane);
  const arcaneDamage = arcane && covenantAdditionalDamage(arcane, goldenCount);
  const teamCovenantMods = additionalCovenantMods(covenants);
  const iberia = covenants.get('iberiaShip');
  const iberiaPower = iberia?.active && effectiveContributors(iberia) >= 6;
  const iberiaTickScale = (0.11 + 0.0006 * (iberia?.stacks ?? 0)) * (iberiaPower ? 2 : 1);
  if (iberiaPower) warnings.add('伊比利亚六人只计持续法伤翻倍，减速和弹射未建模');
  const sargon = covenants.get('sargonShip');
  const sargonDuration = 5 + 0.22 * (sargon?.stacks ?? 0);
  const sargonExpirations: number[] = [];
  if (sargon?.active && effectiveContributors(sargon) >= 6) warnings.add('萨尔贡六人流沙未建模');
  const siracusa = covenants.get('siracusaShip');
  const siracusaPower = siracusa?.active && effectiveContributors(siracusa) >= 6 ? siracusa : undefined;
  const kazimierz = covenants.get('kazimierzShip');
  const kazimierzPower = kazimierz?.active && effectiveContributors(kazimierz) >= 6 ? kazimierz : undefined;
  const kazimierzDamageScale = 0.55;
  let castingActor: Actor | undefined;
  let attackingActor: Actor | undefined;
  let endingAttackActor: Actor | undefined;
  const requestedCasts = new Set<Actor>();
  const afterCasts: (() => void)[] = [];
  const skillStartNotifications: Actor[] = [];
  const scheduled = (scenario.battle?.events ?? []).map((ev) => ({ ...ev, at: clock.snapTime(ev.at) }))
    .sort((a, b) => a.at - b.at);
  // 显式给了 heal 事件就用事件，否则 Mon3tr 按攻回干员的攻击间隔自动回技。
  const healEventSlots = new Set(scheduled.filter((ev) => ev.kind === 'heal').map((ev) => ev.slotId));
  const hitEventSlots = new Set(scheduled.filter((ev) => ev.kind === 'hit-by').map((ev) => ev.slotId));
  let eventIndex = 0;
  const count = scenario.battle?.targetCount ?? scenario.battle?.targetPositions?.length ?? 1;
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('目标数量必须是非负整数');
  const targetMaxHp = hpForRatio(scenario.target);
  const enemies: Enemy[] = Array.from({ length: count }, () => ({
    hp: targetMaxHp, modifiers: new Map(), flags: new Map(), iberiaDots: new Map(),
    defenseHp: previewDefenseHp,
    defense: scenario.target.defenses?.length ? trackTargetDefense(scenario.target, previewDefenseHp) : undefined,
    element: { erosion: { value: 0, end: 0, next: Infinity }, necrosis: { value: 0, end: 0, next: Infinity } },
    burning: burningMeter(),
    arcaneShred: 0, erosionShred: 0,
  }));
  const allTargets = enemies.map((_, i) => i);
  let targetsClearedAt: number | undefined;
  let now = 0;
  let frameStep = 1 / (scenario.phases[0]?.tickRate ?? 30);
  const eliteTarget = () => scenario.target.size === 'elite' || scenario.target.size === 'boss' ||
    (scenario.target.size === undefined && phaseAt(scenario, now).kind === 'boss');
  const active = (actor: Actor) => now >= actor.since && (endingAttackActor === actor || !ready(now, actor.end));
  const targets = () => allTargets.filter((i) => enemies[i]!.hp > 0);
  const elementReady = (enemy: Enemy) =>
    ready(now, enemy.element.erosion.end) && ready(now, enemy.element.necrosis.end) && ready(now, enemy.burning.readyAt);
  const stack = (id: string) => Math.max(0, covenants.get(id)?.stacks ?? 0);
  const liveBonds = () => [...covenants.values()].filter((c) => c.active);
  const skillCost = (skill: Loadout['skill'], member: TeamMember) =>
    covenantSkillCost(member, covenants.get('suntShip'), skill.spCost);

  const actors = activeMembers.flatMap((member): Actor[] => {
    const operator = getOperatorKit(member.build.operatorId);
    const definition = getOperator(member.build.operatorId);
    if (!definition && !operator) return [];
    const short = member.build.operatorId.split('_').at(-1)!;
    const loadout: Loadout = operator
      ? kitLoadout(member.build, operator, member.slotId === skillSubject?.slotId ? input.activeSkill : undefined)
      : {
          index: 1, stage: 0, module: undefined, attributes: undefined, talents: {}, id: 'attack.normal',
          skill: { skillId: '', name: '', rank: member.build.state === 'golden' ? 7 : 4, duration: 0,
            spCost: 0, initSp: 0, spType: '', effects: {}, basic: { mode: 'unsupported' } },
        };
    // 干员可调建模参数（UI 编辑）覆盖技能黑板同名 key，模型按 key 读取。
    const rawParams = member.build.params ?? {};
    const numericParams = Object.fromEntries(
      Object.entries(rawParams).filter(([, v]) => typeof v === 'number')) as Record<string, number>;
    const paramChoices = Object.fromEntries(
      Object.entries(rawParams).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
    const effects = { ...loadout.skill.effects, ...numericParams };
    const name = definition?.name ?? member.build.operatorId;
    // 这个干员自己的警告；全局警告在 `warnings` 里，最终会拼到每个成员上。
    const ownWarnings = new Set<string>();
    if (!operator) {
      ownWarnings.add(`${name} 缺少棋子技能数据，按单体普攻估算`);
    } else if (!hasKitMechanics(short)) {
      const skillNote = loadout.skill.basic?.mode === 'unsupported' ? '；所选技能待建模，按常态估算' : '';
      ownWarnings.add(`${name} 使用粗模（单目标单段；天赋、模组特效、卫戍特质和复杂技能效果待补）${skillNote}`);
    }
    const factory = operator ? kitMechanicsFor(short) : genericKitMechanics;
    const kit = factory({ index: loadout.index, stage: loadout.stage, effects,
      elite: member.build.elite, level: member.build.level,
      golden: member.build.state === 'golden',
      talents: loadout.talents,
      ...(operator?.teamTalentTargets && { teamTalentTargets: operator.teamTalentTargets }),
      ...(loadout.attributes ? { moduleAttributes: loadout.attributes } : {}),
      ...(operator?.basicAttack ? { basicAttack: operator.basicAttack } : !operator ? {
        basicAttack: { damageType: definition?.profession === 'CASTER' ? 'arts' : 'physical', attacksWhenInactive: true, attacksWhenActive: true },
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
    const frame = { ...stats, atk: stats.atk + (module?.atk ?? 0) + (potential?.atk ?? 0),
      hp: stats.hp + (module?.max_hp ?? 0) + (potential?.hp ?? 0),
      def: stats.def + (module?.def ?? 0) + (potential?.def ?? 0),
      res: stats.res + (module?.magic_resistance ?? 0) + (potential?.res ?? 0) };
    const equipment = resolveEquipment(member, activeMembers, scenario.battle?.terminalHammer);
    equipment.warnings.forEach((warning) => ownWarnings.add(warning));
    const baseCost = skillCost(loadout.skill, member);
    // 可靠怀表：技能开启所需技力 -20%。与绝技的 -30% 同类，按乘法后再向上取整。
    const cost = equipment.costPct > 0
      ? Math.max(1, Math.ceil(baseCost * (1 - Math.min(0.9, equipment.costPct))))
      : baseCost;
    const maxSp = cost * (kit.chargeCount ?? 1);
    const solo = covenants.get('soloShip');
    const upgradedEyjaY = short === 'amgoat' && loadout.module?.type === 'Y' && loadout.stage >= 2;
    const initial = loadout.skill.initSp + equipment.deploymentSp + (upgradedEyjaY && count > 0 && eliteTarget() ? 15 : kit.initialSp ?? 0) +
      (solo?.contributors === 1 && receivesCovenant(member, solo) ? 15 : 0) +
      customInitialSpFor(customBuffs, member.build.operatorId, member.slotId);
    const buffs = upgradedEyjaY && loadout.stage === 3
      ? [modifier('aspd', count > 0 && eliteTarget() ? 15 : (6 + 15) / 2, 'module:amgoat')]
      : [];
    return [{ member, short, loadout, kit, frame, buffs, timedBuffs: new Map(), markers: new Map(),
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
      spBlockedUntil: -Infinity, pendingCast: Infinity,
      nextAttack: 0, earliestAttackFrame: 0,
      since: Infinity, end: Infinity, ammo: 0, alive: true, deadAt: Infinity, blocks: [], vortex: undefined,
      talentUsed: false,
      nextSnowTick: Infinity, snow: new Set(), dust: 3, dustReturns: [],
      healing: 0, selfLifeLoss: 0, nextLifeLoss: Infinity, ownWarnings,
    }];
  });
  const actorBySlot = new Map(actors.map((a) => [a.member.slotId, a]));
  const firstSkillBuffs = new Map<Actor, Modifier>();
  const skillTalents = actors.flatMap((a) => a.kit.teamSkillTalent ?? []);
  const sharedKillBonuses = actors.flatMap((a) => a.kit.covenantOnKill?.shared ? [a.kit.covenantOnKill] : []);
  const killBonuses = new Map<Actor, Map<string, { gain: number; remaining: number }>>();
  for (const a of actors) {
    const talents = skillTalents.filter((talent) => talent.recipients.includes(a.member.build.operatorId));
    if (talents.length) {
      a.sp = Math.min(a.maxSp, a.sp + Math.max(...talents.map((talent) => talent.initialSp)));
      const best = talents.reduce((max, talent) => talent.firstSkillAspd > max.firstSkillAspd ? talent : max);
      if (best.firstSkillAspd > 0) firstSkillBuffs.set(a, modifier('aspd', best.firstSkillAspd, best.source));
    }
    const grants = new Map<string, { gain: number; remaining: number }>();
    const ownKillBonus = a.kit.covenantOnKill;
    for (const rule of [...sharedKillBonuses, ...(ownKillBonus && !ownKillBonus.shared ? [ownKillBonus] : [])]) {
      if (!covenants.get(rule.id)?.active || !membership(a.member).includes(rule.id)) continue;
      if ((grants.get(rule.id)?.gain ?? 0) < rule.gain) grants.set(rule.id, { gain: rule.gain, remaining: rule.cap });
    }
    if (grants.size) killBonuses.set(a, grants);
  }
  const targetModifierActors = actors.filter((a) => a.kit.targetModifiers);
  const regenerationSources = actors.flatMap((actor) => actor.kit.auraRegeneration
    ? [{ actor, ...actor.kit.auraRegeneration }]
    : []);
  const skillListeners = actors.filter((a) => a.kit.onTeamSkillStart);
  const hitByListeners = actors.filter((a) => a.kit.onTeamHitBy);
  const attackListeners = actors.filter((a) => a.kit.onTeamAttack);
  const defeatListeners = actors.filter((a) => a.kit.onEnemyDefeated);
  const traces = new Map<Actor, ActorTrace>(actors.map((actor) => [actor, {
    events: [], skillTraces: new Map(), lastFrameBuffs: [],
  }]));

  /**
   * 初雪 S2 的 20%/s 积雪伤害要求目标在积雪上。默认木桩场景不会提供
   * snow-enter / snow-exit 事件；按「目标常驻积雪」估算，事件存在时完全交给事件控制。
   * 只给 S2 的施法者加，避免 S1/S3 误吃 S2 的周期伤害。
   */
  const snowDotActors = actors.filter((a) => a.short === 'sbell2' && a.loadout.index === 2);
  const snowEventSlots = new Set(scheduled.flatMap((e) => e.kind === 'snow-enter' || e.kind === 'snow-exit' ? [e.slotId] : []));
  for (const a of snowDotActors) {
    if (snowEventSlots.has(a.member.slotId)) continue;
    for (const id of allTargets) a.snow.add(id);
    a.ownWarnings.add('未提供 snow-enter/snow-exit 事件，按目标常驻积雪估算圣聆初雪 S2 的 20%/s 积雪伤害');
  }
  const sourcesInRange = (giver: TeamMember, receiver: TeamMember) =>
    giver.slotId !== receiver.slotId && coversSupportRange(giver, receiver.slotId);
  const auraFor = (source: Actor, recipient: TeamMember): readonly Modifier[] => {
    const profession = getOperator(recipient.build.operatorId)?.profession ?? null;
    const inRange = coversSupportRange(source.member, recipient.slotId);
    return source.kit.auraModifiers?.({ active: active(source), profession, inRange }) ?? [];
  };
  const canReceiveInspiration = (recipient: TeamMember) =>
    getOperator(recipient.build.operatorId)?.subProfessionId !== 'bard';
  const owned = (a: Actor) => liveBonds().filter((state) => receivesCovenant(a.member, state));
  const targetAt = (id: number) => {
    const enemy = enemies[id];
    if (!enemy) return buildTargetTimeline(scenario.target, []).at(now);
    const states: TargetModifierDraft[] = [...enemy.modifiers.values(),
      ...covenantTargetDrafts(liveBonds(), goldenCount),
      ...customTargetModifiers,
    ];
    const hpRatio = targetMaxHp > 0 ? enemy.hp / targetMaxHp : 0;
    for (const source of targetModifierActors) {
      if (source.alive) states.push(...source.kit.targetModifiers!({ active: active(source), hpRatio, blocked: source.blocks.includes(id) }));
    }
    if (steady.fallback) states.push(steady.fallback);
    states.push(...(steady.byTarget.get(id) ?? []));
    if (enemy.erosionShred) states.push({ k: 'defShredFlat', v: enemy.erosionShred, name: '侵蚀', src: '侵蚀', uptime: ALWAYS });
    if (enemy.arcaneShred) states.push({ k: 'resShredFlat', v: enemy.arcaneShred, name: '奥术', src: '奥术', uptime: ALWAYS });
    const flags = [...enemy.flags.values()];
    if (!elementReady(enemy)) flags.push({ flag: 'elementBurst', src: '元素爆发', start: now });
    return buildTargetTimeline(scenario.target, states, flags, {
      defense: enemy.defense?.at(enemy.defenseHp ?? enemy.hp, now),
    }).at(now);
  };

  type BattleStats = ReturnType<typeof fold> & { readonly rawAttackInterval?: number };
  const stats = (a: Actor, target: ReturnType<typeof targetAt>, inspire = true): BattleStats => {
    const m = a.member;
    const extra: Modifier[] = [
      ...a.buffs,
      ...teamCovenantMods,
      ...a.customModifiers,
    ];
    for (const { mod, start, end, decay } of a.timedBuffs.values()) {
      if (!ready(now, start) || ready(now, end)) continue;
      const value = Math.max(0, mod.v - decay * Math.floor(now - start + EPS));
      if (value > 0) extra.push({ ...mod, v: value });
    }
    const traitMods = a.kit.traitModifiers?.({
      state: m.build.state,
        at: now,
        alliesInRange: () => activeMembers.filter((x) => sourcesInRange(m, x) &&
          actorBySlot.get(x.slotId)?.alive !== false).length,
        stacks: (id) => stack(id),
        blocking: a.blocks.length > 0,
        enemyCount: targets().length,
        targetBursting: target.flags.has('elementBurst'),
      });
    if (traitMods?.length) extra.push(...traitMods);
    const receiveInspiration = canReceiveInspiration(m);
    for (const source of actors) {
      if (!source.alive) continue;
      if (source.kit.auraModifiers) extra.push(...auraFor(source, m));
      if (inspire && receiveInspiration && source.inspiration.length && sourcesInRange(source.member, m)) {
        extra.push(...source.inspiration);
      }
    }
    // 魔王不接受其他鼓舞，他发出的鼓舞只在对应技能窗口内存在。
    const ownBuffs = receiveInspiration ? extra : extra.filter((buff) => !buff.group?.startsWith('inspire:'));
    const inSkill = active(a);
    if (inSkill) ownBuffs.push(...a.kit.activeModifiers?.(a.casts.length) ?? []);
    if (inSkill && a.equipment.skillAspd !== 0) {
      ownBuffs.push(modifier('aspd', a.equipment.skillAspd, 'equip:passive'));
    }
    const bonds = owned(a);
    if (sargonExpirations.length > 0 && sargon && receivesCovenant(m, sargon)) {
      ownBuffs.push(modifier('aspd', 12 * sargonExpirations.length, 'covenant:sargonShip'));
    }
    // emptyShip 精锐 ×1.4、soloShip 生命 +60%、victoriaShip 装备门控
    // 都已下沉到 collectModifiers，两条路径共用。
    const solo = bonds.find((c) => c.id === 'soloShip');
    const resolved = fold(a.frame, collectModifiers({
      build: m.build, operatorId: m.build.operatorId, scenario, at: now, goldenCount,
      deployedCount: actors.length,
      covenants: bonds, extraModifiers: ownBuffs, target,
      equipmentState: { attacks: a.attacks, skillCasts: a.casts.length, inSkill, heals: a.heals },
      fieldEquipment,
    }), scenario.formula);
    const attackInterval = inSkill ? a.kit.fixedInterval ?? resolved.interval : resolved.interval;
    const interval = clampAttackInterval(attackInterval, clock.tickRateAt(now));
    return interval === resolved.interval && interval === attackInterval
      ? resolved : { ...resolved, interval, rawAttackInterval: attackInterval };
  };

  const attackCadence = (a: Actor, s: BattleStats, at: number, inSkill: boolean, useProfile = true) => {
    const tickRate = clock.tickRateAt(at);
    const nativeInterval = s.rawAttackInterval ?? s.interval;
    const timing = a.kit.frameAttack;
    const row = timing?.profile.tickRate === tickRate && (useProfile || !timing.emit)
      ? attackFrameRow(timing.profile, timing.form(inSkill), s.aspd, nativeInterval)
      : undefined;
    if (row) return { frames: row[0], tickRate, source: 'profile', emissions: row[4] } as const;
    const tableFrames = !inSkill || a.kit.fixedInterval === undefined
      ? lookupAttackCadence(a.member.build.operatorId, inSkill ? a.loadout.index : 0, tickRate, s.aspd, nativeInterval)
      : undefined;
    if (tableFrames !== undefined) return { frames: tableFrames, tickRate, source: 'table', emissions: undefined } as const;
    const frames = Math.ceil(clock.snapInterval(s.interval, at) * tickRate - 1e-9);
    return { frames, tickRate, source: 'formula', emissions: undefined } as const;
  };

  const baseDef = scenario.target.def;
  const up = (a: Actor, sp: number) => {
    // SP 是小数池：0.97 原样累加，跨过 cost 才施法；不要 floor/round，否则会产生系统性偏差。
    // 阻回（SP_RECOVER_STOPPED）期间停止自然回技；`recover()` 等强制回技不受影响。
    if (a.alive && (!active(a) || a.kit.lingeringEffect) && ready(now, a.spBlockedUntil)) {
      a.sp = Math.min(a.maxSp, a.sp + sp);
    }
  };
  const swift = covenants.get('swiftShip');
  const recoverSwift = (a: Actor) => {
    if (!swift?.active) return;
    const expected = swiftExpectedRecovery(covenants.get(swift.id)!, membership(a.member).includes('swiftShip'), a.maxSp - a.sp);
    // 迅捷在技能结束时直接回复技力，逐个结果已经按剩余容量截断。
    a.sp = Math.min(a.maxSp, a.sp + expected);
  };
  const notifyTeamSkillStart = (a: Actor) => {
    for (const listener of skillListeners) {
      if (listener.alive || listener.kit.updateAfterDeath) listener.kit.onTeamSkillStart!(actions(listener), a.member.slotId);
    }
  };
  const recordCast = (a: Actor, deferNotification = false) => {
    a.sp -= a.cost;
    a.casts.push(now);
    const firstSkillBuff = firstSkillBuffs.get(a);
    if (a.casts.length === 1 && firstSkillBuff) a.buffs.push(firstSkillBuff);
    if (sargon && receivesCovenant(a.member, sargon)) {
      sargonExpirations.push(now + sargonDuration);
      if (sargonExpirations.length > 25) sargonExpirations.shift();
    }
    if (deferNotification) skillStartNotifications.push(a);
    else notifyTeamSkillStart(a);
  };
  const castInstant = (a: Actor) => {
    recordCast(a);
    recoverSwift(a);
  };
  const cold = (id: number, seconds: number, direct = false) => {
    const enemy = enemies[id];
    if (!enemy || enemy.hp <= 0) return;
    const held = enemy.flags.get('cold');
    if (!targetImmune(scenario.target, 'frozen') && (direct || (held?.end ?? 0) > now)) {
      const old = enemy.flags.get('frozen');
      enemy.flags.delete('cold');
      enemy.flags.set('frozen', { flag: 'frozen', src: '寒冷',
        end: Math.max(now + seconds, held?.end ?? 0, old?.end ?? 0) });
    } else if (!direct) {
      enemy.flags.set('cold', { flag: 'cold', src: '寒冷', end: now + seconds });
    }
  };
  /** 光环上下文：供周期攻击回技与自然回技共用。 */
  const auraCtx = (source: Actor, target: Actor) => ({
    active: active(source),
    profession: getOperator(target.member.build.operatorId)?.profession ?? null,
    inRange: source === target || coversSupportRange(source.member, target.member.slotId),
    self: source === target,
    professionCount: (p: string) => actors.reduce((n, x) => x.alive &&
      getOperator(x.member.build.operatorId)?.profession === p ? n + 1 : n, 0),
  });
  /** 给目标挂「停顿」标记；只影响依赖该标记的条件（如铃兰天赋脆弱），不改变 DPS 本身。 */
  const stop = (id: number, seconds: number) => {
    const enemy = enemies[id];
    if (!enemy || enemy.hp <= 0) return;
    enemy.flags.set('stopped', { flag: 'stopped', src: '停顿', end: now + seconds });
  };
  const debuff: BattleActions['debuff'] = (id, k, v, seconds, name) => {
    const draft = { k, v, name, src: name, end: now + seconds, uptime: ALWAYS };
    enemies[id]?.modifiers.set(`${k}:${name}`, draft);
  };
  /** 全场最近一次灼燃损伤爆发的时间（任意来源），供「我即火焰」类天赋判定。 */
  let burningBurstAt = -Infinity;
  const recordDamage = (a: Actor, hit: Hit, damage: SettledDamage, weight: number, castIndex?: number | null, primaryAttack = false) => {
    traces.get(a)!.events.push({ t: now, ...damage, modelId: hit.modelId, hitWeight: weight * (damage.hitChance ?? 1),
      castIndex: castIndex === null ? undefined : castIndex ?? (castingActor === a || active(a) ? a.casts.length - 1 : undefined),
      primaryAttack: primaryAttack || attackingActor === a && !hit.isAdditional &&
        (hit.tags.includes('attack') || hit.tags.includes('skill')) });
  };
  const frontStackGrants = actors.flatMap((source) => {
    const bonus = source.kit.frontCovenantStackBonus;
    if (!bonus) return [];
    const { pos, facing } = source.member;
    if (!pos || !facing) {
      source.ownWarnings.add('卫戍特质「身前一格干员额外叠层」需要阿米娅的站位和朝向');
      return [];
    }
    const [dr, dc] = facing;
    // 部署前将符文授给接收者，授予者退场后接收者仍持有。
    return [{ row: pos.row + dr, col: pos.col + dc, bonus }];
  });
  const addRoundCovenantStacks = (actor: Actor, id: string, amount: number) => {
    const state = covenants.get(id);
    if (!state?.active || amount <= 0) return;
    const pos = actor.member.pos;
    const bonus = frontStackGrants.reduce((total, grant) =>
      pos?.row === grant.row && pos.col === grant.col ? total + grant.bonus : total, 0);
    covenants.set(id, { ...state, stacks: state.stacks + amount + bonus });
  };
  const recordTargetsCleared = () => {
    if (enemies.every((target) => target.hp <= 0)) targetsClearedAt ??= now;
  };
  const subtractHp = (id: number, amount: number, a: Actor, hit: Hit) => {
    const enemy = enemies[id]!;
    const before = enemy.hp;
    enemy.hp = Math.max(0, before - amount);
    const defenseHp = enemy.defenseHp;
    if (defenseHp === undefined) enemy.defense?.onDamage(before, enemy.hp, now);
    else {
      enemy.defenseHp = Math.max(0, defenseHp - amount);
      enemy.defense?.onDamage(defenseHp, enemy.defenseHp, now);
    }
    if (before > 0 && enemy.hp === 0) {
      recordTargetsCleared();
      const grants = killBonuses.get(a);
      if (grants) for (const [id, rule] of grants) {
        const gain = Math.min(rule.gain, rule.remaining);
        if (gain <= 0) continue;
        rule.remaining -= gain;
        addRoundCovenantStacks(a, id, gain);
      }
      for (const listener of defeatListeners) {
        if (listener.alive) listener.kit.onEnemyDefeated!(actions(listener), id, a.member.slotId, hit);
      }
    }
  };
  const elementBuildupFactor = Math.max(0, 1 - (scenario.target.elementBuildupRes ?? 0) / 100);
  const resetElementBuildup = (enemy: Enemy) => {
    enemy.element.erosion.value = 0;
    enemy.element.necrosis.value = 0;
    enemy.burning.buildup = 0;
  };
  const applyBurningBuildup = (enemy: Enemy, amount: number, modelId?: string) => {
    if (amount <= 0 || !elementReady(enemy)) return undefined;
    const result = accumulateBurningSource(enemy.burning, now, amount * elementBuildupFactor, scenario, modelId);
    if (result.fired) resetElementBuildup(enemy);
    return result.hit;
  };
  const applyIberia = (a: Actor, enemy: Enemy, landedWeight: number) => {
    if (!iberia || !a.alive || enemy.hp <= 0 || !receivesCovenant(a.member, iberia)) return;
    let dot = enemy.iberiaDots.get(a);
    if (!dot || ready(now, dot.end)) {
      dot = { stacks: 0, next: now + 1, end: now + 10, applications: [] };
      enemy.iberiaDots.set(a, dot);
    }
    dot.applications = dot.applications.filter((application) => !ready(now, application.end));
    // 同一来源对同一目标在 0.2 秒内至多施加一次。期望命中按概率占用冷却。
    const available = Math.max(0, 1 - dot.applications.reduce((sum, application) => sum + application.weight, 0));
    const weight = Math.min(1, landedWeight) * available;
    if (weight <= EPS) return;
    dot.applications.push({ end: now + 0.2, weight });
    dot.stacks = Math.min(10, dot.stacks + weight);
    dot.end = now + 10;
  };
  const takeDamage = (a: Actor, id: number, hit: Hit, applyModifiers = true, expectation?: HitExpectation,
    castIndex?: number | null, returnHpLoss = false, primaryAttack = false): number => {
    const enemy = enemies[id];
    const weight = expectation?.weight ?? 1;
    if (!enemy || enemy.hp <= 0 || weight <= 0) return 0;
    const target = targetAt(id);
    const extraHits = hit.isAdditional ? undefined : a.customExtras.hits;
    const directScales = hit.isAdditional ? undefined : a.customExtras.direct;
    const liveAttributes = applyModifiers || directScales || extraHits?.length ? stats(a, target) : unattributedDamageStats;
    const attributes = applyModifiers ? liveAttributes : unattributedDamageStats;
    const source = hit.skipSourceEvents
      ? { ...unattributedDamageStats, pen: attributes.pen, ignoreDefPct: attributes.ignoreDefPct } : attributes;
    const sourceEvents = applyModifiers && !hit.skipSourceEvents;
    const direct = directScales && { scales: directScales, atk: sourceEvents ? undefined : liveAttributes.atk };
    const damageHit = sourceEvents && !hit.skipModifierEvents ? a.kit.modifyDamageHit?.(id, hit) ?? hit : hit;
    if (!flooredHit && applyModifiers && (scenario.battle?.coverage?.paralysis ?? 1) < 1 &&
        !targetImmune(scenario.target, 'paralyzed') &&
        isFloored(damageHit, source, target, scenario.formula, direct)) flooredHit = true;
    const equipmentProcs = sourceEvents ? a.equipment.beforeDamage(hit) : [];
    const procs = expectation?.critical ? [...equipmentProcs, expectation.critical] : equipmentProcs;
    const damage = settleDamage(damageHit, source, target, scenario.formula, procs, weight, direct);
    const { amount } = damage;
    const landedWeight = weight * (damage.hitChance ?? 1);
    const reportedDamage = returnHpLoss ? Math.min(amount, enemy.hp) : amount;
    if (amount > 0) {
      if (attackListeners.length && !hit.skipModifierEvents && !hit.isAdditional &&
          (hit.normalAttack ?? (hit.tags.includes('attack') || hit.tags.includes('skill')))) {
        for (const listener of attackListeners) {
          if (listener.alive && active(listener) && enemy.hp > 0) {
            listener.kit.onTeamAttack!(actions(listener), id, a.member.build.operatorId, landedWeight, a.member.slotId);
          }
        }
      }
      subtractHp(id, amount, a, hit);
      recordDamage(a, hit, damage, weight, castIndex, primaryAttack);
    }
    // 原命中已选中有效目标，本次附伤全部结算。每段沿用原命中时的攻击方属性，
    // 读取结算该段时的目标状态，并作为独立伤害直接记账。
    if (extraHits?.length) {
      for (const extra of extraHits) {
        const extraHit: Hit = { t: now, type: extra.type, atkScale: extra.value / 100,
          isAdditional: true, tags: ['proc'], modelId: extra.modelId };
        const extraDamage = settleDamage(extraHit, liveAttributes, targetAt(id), scenario.formula, [], weight);
        if (extraDamage.amount <= 0) continue;
        subtractHp(id, extraDamage.amount, a, extraHit);
        recordDamage(a, extraHit, extraDamage, weight, castIndex);
      }
    }
    if (amount <= 0) return 0;
    if (hit.skipModifierEvents) return reportedDamage;
    if (arcaneCap > 0 && hit.type !== 'element') {
      enemy.arcaneShred = Math.min(enemy.arcaneShred + landedWeight, arcaneCap);
    }
    if (sourceEvents && enemy.hp > 0) {
      a.kit.onDamageDealt?.(actions(a), id, hit, damage.byType.arts, landedWeight,
        castIndex ?? (castIndex === null || (castingActor !== a && !active(a)) ? null : a.casts.length - 1));
      applyBurning(a, id, a.equipment.burningBuildup(hit, damage.byType.arts), undefined, castIndex);
      // 装备追加命中（骨刺刀/天马之耀）：各自带 modelId，便于 byModel 拆分。
      // 干员声明 `weaknessAll`（形意洞照）时，这些引擎自产的段同样是弱点伤害。
      // 干员的暴击期望（如克莱门莎天赋）同样作用于装备追加段与溅射段。
      const criticalProcs = expectation?.critical ? [expectation.critical] : [];
      for (const spec of a.equipment.additional(hit)) {
        const extra: Hit = { t: now, type: spec.type, atkScale: spec.atkScale,
          isAdditional: true, tags: ['proc'], modelId: spec.modelId,
          ...((a.equipment.weakness || a.kit.weaknessAll || a.customWeakness) ? { weakness: true } : {}) };
        const extraDamage = settleDamage(extra, source, enemy.defense ? targetAt(id) : target,
          scenario.formula, criticalProcs, landedWeight);
        if (extraDamage.amount <= 0) continue;
        subtractHp(id, extraDamage.amount, a, extra);
        recordDamage(a, extra, extraDamage, landedWeight, castIndex);
      }
      // 动能轰击弩：攻速叠满后按概率对范围内随机敌人追加一次物理伤害。
      // 随机目标按期望分摊到各目标；追加段 isAdditional 防止递归触发装备效果。
      for (const spec of a.equipment.splash(hit, a.attacks, targets())) {
        takeDamage(a, spec.target, { t: now, type: spec.type, atkScale: spec.atkScale,
          isAdditional: true, tags: ['proc'], modelId: spec.modelId,
          ...((a.equipment.weakness || a.kit.weaknessAll || a.customWeakness) ? { weakness: true } : {}) }, true,
          expectation?.critical ? { weight: spec.weight, critical: expectation.critical } : { weight: spec.weight }, castIndex);
      }
    }
    if (sourceEvents && !hit.isAdditional) {
      applyIberia(a, enemy, landedWeight);
      if (arcane && arcaneDamage && receivesCovenant(a.member, arcane)) {
        takeDamage(a, id, { t: now, ...arcaneDamage,
          isAdditional: true, tags: ['proc'], modelId: 'covenant:arcaneShip',
          ...((a.kit.weaknessAll || a.customWeakness) ? { weakness: true } : {}) }, true, { weight: landedWeight }, castIndex);
      }
      const siracusaStacks = siracusaPower ? stack(siracusaPower.id) : 0;
      if (siracusaPower && now < siracusaDeploymentDuration(siracusaStacks) + 10 && receivesCovenant(a.member, siracusaPower) &&
          (hit.tags.includes('attack') || hit.tags.includes('skill'))) {
        takeDamage(a, id, { t: now, type: 'true', atkScale: 0, flat: 5000 + 50 * siracusaStacks,
          isAdditional: true, tags: ['proc'], modelId: 'covenant:siracusaShip' }, true, { weight: landedWeight * 0.03 }, castIndex);
      }
      if (kazimierzPower && now < (a.casts.at(-1) ?? 0) + 30 && receivesCovenant(a.member, kazimierzPower)) {
        // AdvancedApplyDamage 取卡面攻击，且关闭攻击方 ON_CALCULATE_DAMAGE。
        takeDamage(a, id, { t: now, type: 'true', atkScale: kazimierzDamageScale, atkBase: a.frame.atk,
          isAdditional: true, tags: ['proc'], modelId: 'covenant:kazimierzShip' }, false, { weight: landedWeight }, castIndex);
      }
    }
    return reportedDamage;
  };
  const hit = (a: Actor, id: number, s: Parameters<BattleActions['attack']>[1]) => takeDamage(a, id, {
    t: now, type: s.type, atkScale: s.scale, tags: [s.tag], isAdditional: s.additional ?? false,
    ...(s.skipSourceEvents ? { skipSourceEvents: true } : {}),
    ...(s.normalAttack !== undefined ? { normalAttack: s.normalAttack } : {}),
    // 每个伤害来源独立 modelId：strike 传入的 s.modelId 不能被 loadout id 覆盖。
        modelId: s.modelId ?? a.loadout.id,
        ...(!s.unattributed && !s.skipSourceEvents && (s.weakness || a.equipment.weakness || a.kit.weaknessAll || a.customWeakness)
          ? { weakness: true } : {}),
    ...(s.flat !== undefined ? { flat: s.flat } : {}),
        ...(s.pen ? { penFlat: { arts: s.pen } } : {}),
        ...(s.penPct ? { penPct: s.penPct } : {}),
    ...(s.atkBase !== undefined ? { atkBase: s.atkBase } : {}),
  }, !s.unattributed, s.expectation, s.castIndex, s.returnHpLoss, s.primaryAttack);
  const notifyElementBurst = (id: number, kind: ElementBurst) => {
    if (enemies[id]!.hp <= 0) return;
    for (const source of actors) {
      if (source.alive && source.kit.onElementBurst) source.kit.onElementBurst(actions(source), id, kind, active(source));
    }
  };
  const applyBurning = (a: Actor, id: number, amount: number, modelId?: string, castIndex?: number | null) => {
    const enemy = enemies[id];
    if (!enemy || enemy.hp <= 0) return { fired: false };
    const burn = applyBurningBuildup(enemy, amount, modelId);
    if (!burn) return { fired: false };
    for (const source of actors) {
      if (source.alive && source.kit.beforeBurningBurst) source.kit.beforeBurningBurst(actions(source), active(source));
    }
    enemy.modifiers.set('element:burning', burningBurstShred(now, burn.modelId));
    takeDamage(a, id, burn, false, undefined, castIndex);
    burningBurstAt = now;
    notifyElementBurst(id, 'burning2');
    return { fired: true };
  };
  const elementalHit = (a: Actor, id: number, kind: Element, amount: number) => takeDamage(a, id, {
    t: now, type: 'element', atkScale: 0, flat: amount, tags: ['env'],
    isAdditional: true, modelId: `element:${kind}`,
  }, false);
  const erosionSpeed = () => actors.reduce((total, a) => a.short === 'clemnt' && a.alive ?
    total + Math.floor(stack('egirShip') / (a.member.build.state === 'golden' ? 10 : 20)) * 0.01 : total, 1);
  const burst = (a: Actor, id: number, kind: Element, amount: number) => {
    const enemy = enemies[id];
    if (!enemy || enemy.hp <= 0 || amount <= 0) return;
    const element = enemy.element[kind];
    if (!elementReady(enemy)) return;
    element.value += amount * elementBuildupFactor;
    const threshold = scenario.target.size === 'boss' ||
      (scenario.target.size === undefined && phaseAt(scenario, now).kind === 'boss') ? 2000 : 1000;
    if (element.value + EPS < threshold) return;
    resetElementBuildup(enemy);
    element.owner = a;
    element.end = now + (kind === 'erosion' ? 8 / erosionSpeed() : 15);
    if (kind === 'necrosis') {
      element.next = now + 1;
    } else {
      enemy.erosionShred += 120;
      elementalHit(a, id, kind, 5000);
    }
    notifyElementBurst(id, kind);
  };
  const actionMethods = (a: Actor): Omit<BattleActions, keyof ActionFrame> => ({
    allTargets: targets,
    blockedTargets: () => a.blocks,
    teamBlocksTarget: (id) => actors.some((unit) => unit.alive && unit.blocks.includes(id)),
    targetStopped: (id) => !ready(now, enemies[id]?.flags.get('stopped')?.end ?? -Infinity),
    ownCovenantIds: () => membership(a.member),
    targetImmune: (effect) => targetImmune(scenario.target, effect),
    targetMaxHp,
    attack: (id, s) => hit(a, id, s), debuff, element: (id, kind, amount) => burst(a, id, kind, amount),
    bursting: (id, kind) => {
      const enemy = enemies[id];
      if (!enemy) return false;
      if (kind === undefined) return !elementReady(enemy);
      return !ready(now, kind === 'burning2' ? enemy.burning.readyAt : enemy.element[kind].end);
    },
    accumulateBurning: (selfDealt, footstepPerSecond, modelId, target = 0, castIndex) => {
      // 足迹是持续法术伤害：按比例（这里传入的已是折算后的值）在两次命中之间线性累积，
      // 所以把这一帧的份额直接并入；selfDealt 为本次命中产生的一次性累积。
      return applyBurning(a, target, selfDealt + footstepPerSecond / 60, modelId, castIndex);
    },
    addRoundCovenantStacks: (id, amount) => addRoundCovenantStacks(a, id, amount),
    activeCovenantStacks: (id) => covenants.get(id)?.active ? stack(id) : 0,
    covenantStacks: (id) => stack(id),
    hasIncomingHits: (ids) => actors.some((unit) =>
      hitEventSlots.has(unit.member.slotId) && ids.includes(unit.member.build.operatorId)),
    lastBurningBurst: () => burningBurstAt,
    snapshotAtk: (i) => stats(a, targetAt(i)).atk,
    // 客户端 `_baseOnHostAtk: false` 走 Deck.Card 快照：白值 + 模组固定攻击，不含技能/战中加成。
    cardAtk: () => a.frame.atk,
    loweredDef: (i) => targetAt(i).def < baseDef,
    hp: (i) => enemies[i]?.hp ?? 0,
    atk: (i) => stats(a, targetAt(i)).atk,
    execute: (i) => {
      const enemy = enemies[i];
      if (!enemy || enemy.hp <= 0) return;
      takeDamage(a, i, { t: now, type: 'true', atkScale: 0, flat: enemy.hp,
        isAdditional: true, tags: ['skill'], modelId: a.loadout.id }, false);
      if (enemy.hp > 0) {
        enemy.hp = 0;
        recordTargetsCleared();
      }
    },
    cold, stop, recover: (amount) => up(a, amount),
    stun: (id, seconds) => {
      const enemy = enemies[id];
      if (!enemy || enemy.hp <= 0 || targetImmune(scenario.target, 'stunned')) return;
      enemy.flags.set('stunned', { flag: 'stunned', src: '晕眩',
        end: Math.max(now + seconds, enemy.flags.get('stunned')?.end ?? 0) });
    },
    get team(): TeamActions {
      return {
        self: a.member.slotId,
        alive: a.alive,
        members: () => actors.filter((unit) => unit.alive).map((unit) => {
          const offset = relativePosition(a.member, unit.member.pos);
          return {
            slotId: unit.member.slotId,
            operatorId: unit.member.build.operatorId,
            inRange: coversSupportRange(a.member, unit.member.slotId) &&
              (a.member.alliesInRange !== undefined || !offset || a.kit.targetInRange?.(offset) !== false),
            active: active(unit),
            hasSkill: unit.cost > 0 && unit.skillType !== 'passive',
            skillReady: unit.cost > 0 && unit.skillType !== 'passive' && unit.pendingCast === Infinity &&
              ready(unit.sp, unit.cost) && ready(now, unit.spBlockedUntil),
            spRatio: unit.maxSp > 0 ? unit.sp / unit.maxSp : 0,
            offset,
          };
        }),
        recover: (slotId, sp) => {
          const unit = actorBySlot.get(slotId);
          if (unit) up(unit, sp);
        },
        tryCast: (slotId) => {
          const unit = actorBySlot.get(slotId);
          if (!unit?.alive || unit.skillType !== 'manual' || unit.cost <= 0 || unit.kit.canCast === false ||
              unit.kit.attackSkill || unit.pendingCast !== Infinity || (active(unit) && !unit.kit.lingeringEffect) ||
              !ready(unit.sp, unit.cost) || !ready(now, unit.spBlockedUntil)) return;
          requestedCasts.add(unit);
        },
        marked: (slotId, key, own) => {
          const holders = actorBySlot.get(slotId)?.markers.get(key);
          if (!holders) return false;
          if (own) return !ready(now, holders.get(a) ?? -Infinity);
          for (const end of holders.values()) if (!ready(now, end)) return true;
          return false;
        },
        mark: (slotId, key, seconds = Infinity) => {
          const unit = actorBySlot.get(slotId);
          if (!unit) return;
          let holders = unit.markers.get(key);
          if (seconds <= 0) {
            holders?.delete(a);
            return;
          }
          if (!holders) unit.markers.set(key, holders = new Map());
          holders.set(a, now + seconds);
        },
        buff: (slotId, k, v, seconds, src, decay = 0) => {
          actorBySlot.get(slotId)?.timedBuffs.set(a, { mod: { k, v, src }, start: now, end: now + seconds, decay });
        },
      };
    },
    cost: a.cost,
    get castIndex() { return a.casts.length ? a.casts.length - 1 : undefined; },
    spendSkillRound: () => {
      if (!active(a) || a.ammo <= 0) return false;
      a.ammo -= 1;
      if (a.ammo === 0) finish(a);
      return true;
    },
    restoreSkillRounds: (amount) => {
      if (active(a) && a.kit.rounds) a.ammo = Math.min(a.kit.rounds, a.ammo + amount);
    },
    finishSpentSkill: () => {
      if (active(a) && a.ammo === 0) finish(a);
    },
    loseLife: (ratio) => { a.selfLifeLoss += ratio; },
    get interval() { return stats(a, targetAt(0)).interval; },
    get attackPeriod() {
      const timing = attackCadence(a, stats(a, targetAt(0)), now, active(a));
      return timing.frames / timing.tickRate;
    },
    targetOffset: (id) => relativePosition(a.member, scenario.battle?.targetPositions?.[id]),
    healEvents: healEventSlots.has(a.member.slotId),
    cast: () => castInstant(a),
    heal: (amount) => { a.healing += amount; a.heals += 1; },
    get windowEnd() { return a.end; },
    get selfAtk() { return stats(a, targetAt(0), false).atk; },
    get selfMaxHp() { return stats(a, targetAt(0), false).maxHp; },
    get selfDef() { return stats(a, targetAt(0), false).def; },
    inspire: (mod) => {
      a.inspiration.push({ ...mod, window: { start: now, end: a.end } });
    },
    setDust: (n) => { a.dust = n; },
    targetTile: (id) => {
      const pos = scenario.battle?.targetPositions?.[id];
      return pos ? `${Math.round(pos.row)},${Math.round(pos.col)}` : undefined;
    },
    auraAnchor: () => {
      let anchor = a;
      let maxHp = stats(a, targetAt(0), false).maxHp;
      for (const ally of actors) {
        if (!ally.alive || !sourcesInRange(a.member, ally.member)) continue;
        const hp = stats(ally, targetAt(0), false).maxHp;
        if (hp > maxHp) {
          anchor = ally;
          maxHp = hp;
        }
      }
      return { slotId: anchor.member.slotId, targets: (radius) => {
        if (!anchor.alive) return [];
        const center = anchor.member.pos;
        return targets().filter((id) => {
          const pos = scenario.battle?.targetPositions?.[id];
          return !center || !pos || Math.hypot(pos.row - center.row, pos.col - center.col) <= radius;
        });
      } };
    },
    splash: (id, radius) => {
      const pos = scenario.battle?.targetPositions;
      const center = pos?.[id];
      return !center ? targets() : targets().filter((i) => {
        const p = pos?.[i];
        return p && Math.hypot(p.row - center.row, p.col - center.col) <= radius;
      });
    },
  });
  // 每个干员共用方法和实时 getter，回调独立持有本次调用的帧与选中目标。
  const methodsByActor = new Map(actors.map((actor) => [actor, actionMethods(actor)]));
  const actions = (a: Actor, chosen: readonly number[] = targets()): BattleActions => {
    const frame: ActionFrame = { time: now, frameStep, targets: chosen, eliteTarget: eliteTarget(), vortex: a.vortex, sp: a.sp };
    const context = Object.create(methodsByActor.get(a)!) as Omit<BattleActions, keyof ActionFrame>;
    return Object.assign(context, frame);
  };

  const finish = (a: Actor, complete = true) => {
    if (a.since === Infinity) return;
    a.windows.push({ start: a.since, end: now, castIndex: a.casts.length - 1, complete });
    a.since = Infinity;
    a.kit.skillFinished?.(actions(a));
    if (complete && !a.kit.lingeringEffect) recoverSwift(a);
  };
  const cast = (a: Actor, ctx: BattleActions) => {
    const skill = a.loadout.skill;
    if (a.kit.lingeringEffect && active(a)) finish(a);
    recordCast(a, !a.kit.instant);
    castingActor = a;
    a.kit.start?.(ctx);
    const skillExtend = a.kit.skillExtend?.(ctx) ?? 0;
    const recoveryBlock = a.kit.recoveryBlock?.(ctx) ?? 0;
    if (recoveryBlock > 0) a.spBlockedUntil = Math.max(a.spBlockedUntil, now + recoveryBlock);
    castingActor = undefined;
    const afterCast = a.kit.afterCast;
    const resetAttack = a.kit.resetAttackOnCast ?? (kitRestartsShorterAttack(skill.skillId) ? 'afterInterval' : undefined);
    if (afterCast || !a.kit.instant && resetAttack === 'afterInterval') {
      afterCasts.push(() => {
        const current = actions(a);
        if (!a.kit.instant && resetAttack === 'afterInterval') {
          a.nextAttack = clock.snapTime(now + current.attackPeriod);
        }
        castingActor = a;
        afterCast?.(current);
        castingActor = undefined;
      });
    }
    if (a.kit.instant) {
      if (swift?.active && recoveryBlock > 0) a.swiftSkillEnds.push(now + recoveryBlock);
      else recoverSwift(a);
      return;
    }
    if (a.kit.lingeringEffect && swift?.active) {
      if (recoveryBlock > 0) a.swiftSkillEnds.push(now + recoveryBlock);
      else recoverSwift(a);
    }
    a.since = now;
    a.end = skill.duration > 0 ? clock.snapTime(now + skill.duration + skillExtend) : Infinity;
    a.ammo = a.kit.rounds ?? 0;
    if (resetAttack === true || a.short === 'sbell2' || a.short === 'logos' && a.loadout.index === 2 || a.short === 'monstr') {
      a.nextAttack = now;
    }
    if (a.short === 'sbell2' && a.loadout.index === 2) a.nextSnowTick = now + 1;
    if (a.short === 'monstr' && a.loadout.index === 3) a.nextLifeLoss = now + 1;
    // 技能释放完成（a.end 已确定）：窗口型鼓舞等由干员自己的 cast 钩子处理。
    a.kit.cast?.(actions(a));
    const trace = traces.get(a)!;
    if (trace.panelMid === undefined) {
      trace.panelMid = a.end === Infinity ? a.since : (a.since + a.end) / 2;
    }
  };
  const beginCast = (a: Actor) => {
    const ctx = actions(a);
    if (a.kit.canStart?.(ctx) === false) return;
    if (a.kit.castWindup) a.pendingCast = now + a.kit.castWindup;
    else cast(a, ctx);
  };

  const targetsInRange = (a: Actor) => {
    const current = targets();
    return a.kit.targetInRange ? current.filter((id) => {
      const offset = relativePosition(a.member, scenario.battle?.targetPositions?.[id]);
      return !offset || a.kit.targetInRange!(offset);
    }) : current;
  };
  const skillTriggerReady = (a: Actor, current: readonly number[]) => {
    const rule = a.member.build.skillScheme.rules.find((r) => r.skillIndex === a.loadout.index);
    return rule?.trigger === 'time' ? ready(now, rule.value ?? 0) :
      rule?.trigger === 'enemy-count' ? current.length >= (rule.value ?? 1) :
      rule?.trigger === 'manual' ? false : a.short === 'sbell2' && a.loadout.index !== 2 ? current.length > 0 : true;
  };

  function handle(event: BattleEvent) {
    if (event.kind === 'cold' || event.kind === 'freeze') {
      cold(event.target, event.duration, event.kind === 'freeze');
      return;
    }
    if (!('slotId' in event)) return;
    const a = actorBySlot.get(event.slotId);
    if (!a?.alive) return;
    switch (event.kind) {
      case 'knockout': {
        finish(a, false);
        a.alive = false;
        a.deadAt = now;
        if (getOperator(a.member.build.operatorId)?.position === 'MELEE' &&
            covenants.get('indomShip')?.active && effectiveContributors(covenants.get('indomShip')!) >= 3) {
          for (const unit of actors) up(unit, 5);
        }
        return;
      }
      case 'block': a.blocks = event.targets; return;
      case 'vortex': a.vortex = event.targets; return;
      case 'heal': {
        a.heals += 1;
        if (a.short !== 'monstr') return;
        const enhanced = a.loadout.index === 1 && !event.reconstruction && ready(a.sp, a.cost);
        if (enhanced) castInstant(a);
        else if (!event.reconstruction) up(a, 1);
        const max = enhanced ? 4 : 3;
        const firstHeal = stats(a, targetAt(0)).atk * (enhanced ? a.loadout.skill.effects.heal_scale! : 1);
        const decay = a.loadout.stage ? 0.85 : 0.75;
        const chain = [...new Set(event.recipients)].slice(0, max);
        if (!event.reconstruction) a.healing += chain.reduce((sum, _, i) => sum + firstHeal * decay ** i, 0);
        return;
      }
      case 'dust-hit':
        if (a.short === 'cetsyr' && a.loadout.index === 2 && active(a) && a.dust > 0) {
          a.dust--;
          a.dustReturns.push(now + 6);
          hit(a, event.target, { type: 'true', scale: a.loadout.skill.effects.atk_scale!, tag: 'skill' });
        }
        return;
      case 'hit-by':
        if (event.summon) {
          a.kit.onSummonHitBy?.(actions(a), event.target, event.damage, event.damageType);
          return;
        }
        if (a.short === 'sbell2') cold(event.target, 1.5);
        a.kit.onHitBy?.(actions(a), event.target, event.damage, event.damageType);
        for (const listener of hitByListeners) {
          if (listener.alive || listener.kit.updateAfterDeath) {
            listener.kit.onTeamHitBy!(actions(listener), event.slotId, event.target, event.damageType);
          }
        }
        return;
      case 'lethal-hit':
        if (a.short === 'sbell2' && !a.talentUsed) {
          a.talentUsed = true;
          a.nextAttack = Math.max(a.nextAttack, now + 4);
          for (const i of targets()) cold(i, 8, true);
        } else if (a.short === 'monstr' && a.loadout.index === 3) {
          finish(a);
        }
        return;
      case 'snow-enter':
        if (snowDotActors.includes(a)) a.snow.add(event.target);
        return;
      case 'snow-exit':
        if (a.snow.delete(event.target) && active(a)) cold(event.target, a.loadout.skill.effects['talent@cold'] ?? 5);
        return;
    }
  }

  const snapshotStats = (a: Actor, s: ReturnType<typeof stats>, t: number): PanelSnapshot => {
    const inSkill = active(a);
    const timing = a.kit.attacksInMode?.(inSkill) === false ? undefined : attackCadence(a, s, t, inSkill);
    return {
      at: t, atk: s.atk, def: s.def, maxHp: s.maxHp, interval: s.interval,
      intervalFrames: timing?.frames ?? null, intervalSource: timing?.source ?? null,
      tickRate: timing?.tickRate ?? clock.tickRateAt(t),
      aspd: s.aspd, atkPctTotal: s.atkPctTotal, damageMult: s.damageMult,
      penPhys: s.pen.phys, penArts: s.pen.arts, ignoreDefPct: s.ignoreDefPct,
      critRate: s.critRate, critDmg: s.critDmg,
      modifiers: s.live.map((m) => ({ k: String(m.k), v: m.v, src: m.src })),
    };
  };
  const panelSnapshot = (main: Actor, t: number): PanelSnapshot => {
    const savedNow = now;
    const savedSince = main.since;
    const savedEnd = main.end;
    const win = main.windows.find((w) => t + EPS >= w.start && t < w.end);
    // 取早期窗口时临时改回该窗口；正常在帧内采集时 since/end 已是当前窗口。
    if (win && !(t + EPS >= main.since && t < main.end)) {
      main.since = win.start;
      main.end = win.end;
    }
    now = t;
    const s = stats(main, targetAt(0));
    const panel = snapshotStats(main, s, t);
    now = savedNow;
    main.since = savedSince;
    main.end = savedEnd;
    return panel;
  };
  const recordSkillBuffs = (actor: Actor, trace: ActorTrace, target: ReturnType<typeof targetAt>, end: number) => {
    const index = actor.casts.length - 1;
    const resolved = stats(actor, target);
    let skill = trace.skillTraces.get(index);
    if (!skill) {
      skill = { panel: snapshotStats(actor, resolved, now), buffs: new Map() };
      trace.skillTraces.set(index, skill);
      trace.lastFrameBuffs.length = 0;
    }
    const previous = trace.lastFrameBuffs;
    // 常驻修饰符连续多帧相同，直接复用对应区间，无需每帧序列化来源和数值。
    previous.length = resolved.live.length;
    for (let i = 0; i < resolved.live.length; i++) {
      const { src, k, v } = resolved.live[i]!;
      let buff = previous[i];
      if (buff?.src !== src || buff.k !== k || buff.v !== v) {
        const key = JSON.stringify([src, k, v]);
        buff = skill.buffs.get(key);
        if (!buff) {
          buff = { src, k, v, spans: [] };
          skill.buffs.set(key, buff);
        }
        previous[i] = buff;
      }
      const last = buff.spans.at(-1);
      if (last && now <= last.end + EPS) last.end = Math.max(last.end, end);
      else buff.spans.push({ start: now, end });
    }
  };
  // 常驻型支援在 t=0 生效。
  for (const a of actors) a.kit.battleStart?.(actions(a));

  for (const a of actors.filter((unit) => unit.short === 'clemnt' || membership(unit.member).includes('maniShip'))
    .sort((x, y) => (x.member.pos?.col ?? 0) - (y.member.pos?.col ?? 0) ||
      (x.member.pos?.row ?? 0) - (y.member.pos?.row ?? 0))) {
    const egir = covenants.get('egirShip');
    if (!egir || !receivesCovenant(a.member, egir)) continue;
    if (!a.member.pos || !a.member.facing) {
      a.ownWarnings.add('阿戈尔吞噬需要站位与朝向');
      continue;
    }
    const seen = new Set([a.member.slotId]);
    let source = a.member;
    while (source.pos && source.facing) {
      const { row, col } = source.pos;
      const [dr, dc] = source.facing;
      const victim = activeMembers.find((m) => m.pos?.row === row + dr && m.pos?.col === col + dc);
      if (!victim || seen.has(victim.slotId)) break;
      seen.add(victim.slotId);
      const other = actorBySlot.get(victim.slotId);
      const frame = other?.frame ?? getStatFrameLoosely(victim.build.operatorId, victim.build.elite, victim.build.level);
      if (!frame) break;
      a.buffs.push(modifier('atkFinalAdd', frame.atk, 'covenant:egirShip'));
      if (other && stats(other, targetAt(0)).maxHp <= 5000) {
        other.alive = false;
        other.deadAt = now;
      }
      if (!membership(victim).includes('egirShip')) break;
      source = victim;
    }
  }

  for (const a of actors) {
    for (const w of a.kit.warnings?.() ?? []) a.ownWarnings.add(w);
    if (a.short === 'logos') a.ownWarnings.add('逻各斯的「获得时【奥术】+20、【远见】+10」未计入，层数请直接按含该加成的值填写');
    if (a.short === 'cetsyr') a.ownWarnings.add('魔王的「休整期结束时核心盟约+20」未计入，层数请直接按含该加成的值填写');
    if (a.short === 'acrbot') {
      a.ownWarnings.add('暴躁铁皮的阻挡数/攻击距离与「同时攻击阻挡的所有敌人」在单木桩下等同单体普攻，未单独建模');
      a.ownWarnings.add('暴躁铁皮的死亡爆炸（荒蛮之心）未计入 DPS');
      if (a.loadout.index === 1) a.ownWarnings.add('暴躁铁皮 S1「同时攻击敌方与我方」只结算敌方目标');
    }
    if (a.short === 'cetsyr' && a.loadout.index === 2 &&
      !scheduled.some((event) => event.kind === 'dust-hit' && event.slotId === a.member.slotId)) {
      a.ownWarnings.add('魔王二技能微尘伤害需要 dust-hit 碰撞事件');
    }
  }

  const target0 = targetAt(0);
  const periodicSpSources = actors.filter((source) => source.kit.auraSpInterval);
  const supportUpdateActors = actors.filter((source) => source.kit.updateSupport);
  const periodicSpProgress = new Map<Actor, Map<Actor, number>>();
  const endAfterAttack = new Set<Actor>();
  const frameCasts: { actor: Actor; completing: boolean }[] = [];
  let lastFrameTime = 0;
  let battleFrame = 0;
  // A skill reset or a phase change can bring the scheduled timestamp forward.
  const attackReady = (actor: Actor) => battleFrame >= actor.earliestAttackFrame && ready(now, actor.nextAttack);
  for (const phase of phaseSpans(scenario)) {
    frameStep = 1 / phase.tickRate;
    for (let frame = 0; phase.start + frame * frameStep < phase.end - EPS; frame++, battleFrame++) {
      now = phase.start + frame * frameStep;
      const elapsed = now - lastFrameTime;
      lastFrameTime = now;
      while (sargonExpirations.length > 0 && ready(now, sargonExpirations[0]!)) sargonExpirations.shift();
      while (scheduled[eventIndex] && ready(now, scheduled[eventIndex]!.at)) handle(scheduled[eventIndex++]!);
      for (const id of targets()) {
        const enemy = enemies[id]!;
        const necrosis = enemy.element.necrosis;
        if (necrosis.owner && ready(now, necrosis.next) && necrosis.next <= necrosis.end + EPS) {
          elementalHit(necrosis.owner, id, 'necrosis', 800);
          necrosis.next += 1;
        }
        for (const [source, dot] of enemy.iberiaDots) {
          if (ready(now, dot.next) && dot.next <= dot.end + EPS) {
            // 存活来源取卡面攻击，来源离场后走读取其攻击力的备用分支。
            const atkBase = source.alive ? source.frame.atk : stats(source, targetAt(id)).atk;
            takeDamage(source, id, { t: now, type: 'arts', atkScale: iberiaTickScale * dot.stacks, atkBase,
              isAdditional: false, tags: ['dot'], modelId: 'covenant:iberiaShip', skipModifierEvents: true }, false);
            dot.next += 1;
          }
          if (ready(now, dot.end)) enemy.iberiaDots.delete(source);
        }
      }
      // 开战面板必须在第一帧、任何施法/攻击之前采集；否则会读到战后叠层。
      if (now === 0) {
        for (const [actor, trace] of traces) trace.panelStart = panelSnapshot(actor, 0);
      }
      endAfterAttack.clear();
      frameCasts.length = 0;
      // 先结束到期窗口、发放同帧支援，再决定谁开技。命中在开技状态就绪后结算。
      for (const a of actors) {
        if (!a.alive) continue;
        const skillEnded = a.since !== Infinity && ready(now, a.end);
        const lastSkillAttack = skillEnded && a.kit.attackOnSkillEndFrame &&
          Math.abs(now - a.end) <= EPS && attackReady(a);
        if (lastSkillAttack) endAfterAttack.add(a);
        else if (skillEnded) finish(a);
        for (let i = a.swiftSkillEnds.length - 1; i >= 0; i--) {
          if (!ready(now, a.swiftSkillEnds[i]!)) continue;
          a.swiftSkillEnds.splice(i, 1);
          recoverSwift(a);
        }
        for (let i = a.buffs.length - 1; i >= 0; i--) {
          if (a.buffs[i]!.window && ready(now, a.buffs[i]!.window!.end)) a.buffs.splice(i, 1);
        }
      }
      for (const a of supportUpdateActors) {
        if (a.alive || a.kit.updateAfterDeath) a.kit.updateSupport!(actions(a, targetsInRange(a)), a.alive && active(a));
      }
      for (const a of actors) {
        if (!a.alive) continue;
        if (ready(now, a.pendingCast)) frameCasts.push({ actor: a, completing: true });
        else if (a.pendingCast === Infinity && a.kit.canCast !== false && !a.kit.attackSkill &&
            (!active(a) && !endAfterAttack.has(a) || a.kit.lingeringEffect) && ready(a.sp, a.cost) &&
            (requestedCasts.has(a) || skillTriggerReady(a, targetsInRange(a)))) {
          frameCasts.push({ actor: a, completing: false });
        }
      }
      requestedCasts.clear();
      for (const instant of [false, true]) {
        if (instant) {
          for (const actor of skillStartNotifications) notifyTeamSkillStart(actor);
          skillStartNotifications.length = 0;
        }
        for (const { actor, completing } of frameCasts) {
          if (Boolean(actor.kit.instant) !== instant || !actor.alive) continue;
          if (completing) {
            actor.pendingCast = Infinity;
            cast(actor, actions(actor));
          } else beginCast(actor);
        }
      }
      for (const effect of afterCasts) effect();
      afterCasts.length = 0;

      for (const a of actors) {
        if (!a.alive) {
          if (a.kit.lingeringEffect || a.kit.updateAfterDeath) a.kit.update?.(actions(a), false, frameStep);
          continue;
        }
        if (endAfterAttack.has(a)) endingAttackActor = a;
        const skill = a.loadout.skill;
        const current = targetsInRange(a);
        const allowedTargets = a.kit.attackTargets?.(current, a.blocks) ?? current;
        let on = active(a);
        if (on && ready(now, a.nextSnowTick)) {
          a.nextSnowTick += 1;
          for (const id of a.snow) hit(a, id, {
            // 0 潜保留 S2 的固定 20% 口径；潜能改写雪地倍率时才使用天赋覆盖值。
            type: 'arts', scale: a.member.build.potential > 0
              ? (a.loadout.talents.talent_magic_scale ?? skill.effects['talent@s2_magic_scale'] ?? 0.2)
              : (skill.effects['talent@s2_magic_scale'] ?? 0.2), tag: 'dot',
            modelId: 'snow.dot:sbell2',
          });
        } else if (a.short === 'cetsyr') {
          a.dustReturns = a.dustReturns.filter((time) => {
            if (!ready(now, time)) return true;
            a.dust = Math.min(on && a.loadout.index === 2 ? 6 : 3, a.dust + 1);
            return false;
          });
        } else if (a.short === 'monstr' && on && a.loadout.index === 3 && ready(now, a.nextLifeLoss)) {
          a.selfLifeLoss += a.loadout.skill.effects.damage_per_second!;
          a.nextLifeLoss += 1;
        }
        a.kit.update?.(actions(a, current), on, frameStep);
        on = active(a);
        const frameAttack = a.kit.frameAttack;
        const emitFrame = frameAttack?.emit;
        const matchingClock = emitFrame && frameAttack?.profile.tickRate === phase.tickRate;
        const frameStats = matchingClock ? stats(a, targetAt(allowedTargets[0] ?? 0)) : undefined;
        const form = frameAttack?.form(on);
        const row = frameAttack && frameStats && form !== undefined
          ? attackFrameRow(frameAttack.profile, form, frameStats.aspd, frameStats.rawAttackInterval ?? frameStats.interval)
          : undefined;
        if (!matchingClock) a.attackFrames = undefined;
        if (frameAttack && row && !a.attackFrames && attackReady(a)) {
          a.attackFrames = new AttackFrameSchedule(frameAttack.profile);
        }
        const schedule = a.attackFrames;
        let emitted = false;
        const emit: EmitAttackFrame | undefined = emitFrame && schedule ? (attackForm, segment, start) => {
          emitted = true;
          attackingActor = a;
          emitFrame(actions(a, targetsInRange(a)), attackForm, segment, start);
          attackingActor = undefined;
        } : undefined;
        if (schedule && emit && form !== undefined) {
          if (row) schedule.sync(battleFrame, form, row);
          schedule.advance(battleFrame, form, emit);
          a.nextAttack = now + Math.max(0, schedule.nextStart - battleFrame) * frameStep;
        }
        const canAttack = schedule ? battleFrame >= schedule.nextStart : attackReady(a);
        const remainingTargets = emitted && canAttack ? targetsInRange(a) : undefined;
        const attackTargets = remainingTargets
          ? a.kit.attackTargets?.(remainingTargets, a.blocks) ?? remainingTargets
          : allowedTargets;
        if (a.pendingCast === Infinity && (attackTargets.length || a.kit.canAttackWithoutEnemies?.()) &&
            a.kit.canAttack(on) && canAttack &&
            (!on || !a.kit.deferAmmoFinish || a.ammo > 0)) {
          const ticket = a.kit.attackSkill === true && ready(a.sp, a.cost) &&
            (skill.basic?.mode !== 'nextAttack' || skillTriggerReady(a, current));
          if (ticket) recordCast(a);
          const attackStats = frameStats ?? stats(a, targetAt(attackTargets[0] ?? 0));
          if (schedule && emit && row && form !== undefined) {
            schedule.start(battleFrame, form, row,
              { targets: attackTargets, castIndex: on || ticket ? a.casts.length - 1 : null });
            if (row[4][0] === 0) schedule.advance(battleFrame, form, emit);
            a.nextAttack = now + row[0] * frameStep;
          } else {
            // Finish any queued segments before falling back to a non-profile interval.
            a.attackFrames = undefined;
            const timing = attackCadence(a, attackStats, now, on || ticket, false);
            if (ticket) castingActor = a;
            attackingActor = a;
            a.kit.fire(actions(a, attackTargets), on || ticket, timing.emissions);
            castingActor = undefined;
            attackingActor = undefined;
            a.nextAttack = clock.snapTime(now + timing.frames / timing.tickRate);
          }
          a.attacks += 1;
          a.earliestAttackFrame = battleFrame + MIN_ATTACK_FRAMES;
          // 强力击/下次攻击类技能触发后会进入技能状态机，持有「阻回」（SP_RECOVER_STOPPED）：
          // 客户端对这类无标注持续时间的技能使用动态持续时间 ≈ 实际攻击间隔。
          // 这里把窗口放在强化攻击之后，长度 = 到下一次攻击的实际间隔，周期与客户端等价。
          if (ticket) { a.since = now; a.end = a.nextAttack; }
          if (on && a.kit.consumeRoundOnAttack && a.ammo > 0) {
            a.ammo--;
            if (a.ammo === 0 && !a.kit.deferAmmoFinish) finish(a);
          }
          if (!ticket && !on && skill.spType === 'INCREASE_WHEN_ATTACK') up(a, 1);
          if (a.loadout.module?.type === 'Y' && (a.short === 'logos' || a.short === 'amgoat') &&
              eliteTarget() && !ticket) up(a, 1);
        }
        if (endAfterAttack.has(a)) {
          endingAttackActor = undefined;
          finish(a);
        }
        if (skill.spType === 'INCREASE_WITH_TIME') {
          const step = a.member.build.state === 'golden' ? 1 : 2;
          const bonus = a.short === 'amgoat' ? 0.02 * Math.floor((stack('arcaneShip') + stack('lethaniaShip')) / step) : 0;
          // 自然回技光环（铃兰「技力光环·辅助」）：同类取最高，多个同源不叠加。
          let auraSp = 0;
          for (const source of actors) {
            if (!source.alive || !source.kit.auraSpPerSecond) continue;
            const value = source.kit.auraSpPerSecond(auraCtx(source, a));
            if (value > auraSp) auraSp = value;
          }
          const selfSp = a.kit.spRecoveryPerSecond?.(actions(a, current)) ?? 0;
          up(a, frameStep * (1 + bonus + a.equipment.spRegen + auraSp + selfSp));
        }
        // 自定义「每秒回技力」：与 spType 无关，按帧累加；up() 自身处理开局/技能期间不回技。
        if (a.customSpPerSecond > 0) up(a, a.customSpPerSecond * frameStep);
        if (skill.spType === 'INCREASE_WHEN_ATTACK' && periodicSpSources.length > 0) {
          let progress = periodicSpProgress.get(a);
          if (!progress) periodicSpProgress.set(a, progress = new Map());
          for (const source of periodicSpSources) {
            if (!source.alive) continue;
            const interval = source.kit.auraSpInterval!(auraCtx(source, a));
            if (interval <= 0) continue;
            // 周期始终推进，阻回只拦截发放当帧的整点技力。
            const next = (progress.get(source) ?? 0) + elapsed / interval;
            const pulses = Math.floor(next + EPS);
            progress.set(source, next - pulses);
            if (pulses > 0) up(a, pulses);
          }
        }
      }
      if (regenerationSources.length) {
        const strongest = new Map<string, typeof regenerationSources[number]>();
        for (const source of regenerationSources) {
          if (!source.actor.alive || !active(source.actor)) continue;
          if (source.ratio > (strongest.get(source.group)?.ratio ?? 0)) strongest.set(source.group, source);
        }
        if (strongest.size) {
          const target = targetAt(0);
          const teamMaxHp = actors.reduce((total, ally) => ally.alive ? total + stats(ally, target).maxHp : total, 0);
          for (const { actor, ratio } of strongest.values()) actor.healing += teamMaxHp * ratio * frameStep;
        }
      }
      let skillTarget: ReturnType<typeof targetAt> | undefined;
      for (const [actor, trace] of traces) {
        if (trace.panelSkill === undefined && trace.panelMid !== undefined && now + EPS >= trace.panelMid) {
          trace.panelSkill = panelSnapshot(actor, trace.panelMid);
        }
        if (now < skillTraceUntil && targetsClearedAt === undefined && actor.alive && active(actor) && !actor.kit.attackSkill) {
          const end = Math.min(now + frameStep, phase.end, actor.end, skillTraceUntil);
          if (end > now + EPS) recordSkillBuffs(actor, trace, skillTarget ??= targetAt(0), end);
        }
      }
    }
  }
  now = duration;
  for (const a of actors) if (a.since < duration) a.windows.push({
    start: a.since, end: duration, castIndex: a.casts.length - 1, complete: ready(duration, a.end),
  });
  for (const w of unimplementedCovenants(liveBonds().filter((c) => c.id !== 'arcaneShip' && c.id !== 'swiftShip'))) warnings.add(w);
  if (flooredHit) warnings.add('麻痹覆盖率按线性折算：本次有命中触发最低伤害保底，期望可能偏低');
  const results = new Map([...traces].map(([main, trace]) => {
    const panel = {
      frame: {
        atk: main.frame.atk, def: main.frame.def, maxHp: main.frame.hp,
        res: main.frame.res, interval: main.frame.baseAttackTime,
      },
      atStart: trace.panelStart ?? panelSnapshot(main, 0),
      inSkill: trace.panelSkill ?? null,
    };
    const support = canReceiveInspiration(main.member)
      ? actors
          .filter((source) => source !== main && sourcesInRange(source.member, main.member))
          .flatMap((source) => source.inspiration.map((m) => ({
            src: m.src,
            k: String(m.k),
            v: m.v,
            start: m.window?.start ?? 0,
            end: m.window?.end ?? duration,
          })))
      : [];
    // 每个成员：全局警告（盟约/场景/口径）全员保留，叠加他自己相关的警告。
    const memberWarnings = [...new Set([
      ...(restrictLethaniaAspd && !membership(main.member).includes('lethaniaShip')
        ? ['莱塔尼亚 6 人攻速仅对莱塔尼亚干员生效；主输出不是莱塔尼亚'] : []),
      ...warnings,
      ...main.ownWarnings,
    ])];
    return [main.member.slotId, { events: trace.events, skillTraces: trace.skillTraces, warnings: memberWarnings, main, panel, support }] as const;
  }));
  const combatDuration = targetsClearedAt === 0 ? Math.min(duration, 1 / clock.tickRateAt(0)) : targetsClearedAt ?? duration;
  return { target0, covenantStacks, ursusTemporaryStacks, combatDuration, members: results,
    combatRanges: [{ start: 0, end: duration, clearedAt: targetsClearedAt }] };
}

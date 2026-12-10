import type { BattleActions, Element, ElementBurst, HitExpectation, TeamActions } from '../attack/builtin/operators/types.ts';
import { covenantAdditionalDamage, covenantTargetDrafts, unimplementedCovenants } from '../covenants/interpreter.ts';
import { lookupAttackCadence } from '../data/attack-cadence.ts';
import { kitRestartsShorterAttack, kitUsesAmmo } from '../data/kits.ts';
import { getOperator, getStatFrameLoosely } from '../data/store.ts';
import type { DamageAtom, Hit } from '../domain/damage.ts';
import type { Modifier } from '../domain/modifier.ts';
import type { PanelSnapshot } from '../domain/report.ts';
import { hpForRatio, phaseAt, totalDuration } from '../domain/scenario.ts';
import type { BattleEvent } from '../domain/scenario.ts';
import type { GridPos, TeamMember } from '../domain/team.ts';
import { coversSupportRange } from '../domain/team.ts';
import { ALWAYS, targetImmune } from '../domain/target.ts';
import type { TargetModifierDraft } from '../domain/target.ts';
import {
  activeCovenants, additionalCovenantMods, arcaneShredCap, effectiveContributors,
  estimateUrsusStacks, membership, receivesCovenant, steadfastFragility, swiftExpectedRecovery,
} from '../resolve/covenant-state.ts';
import { collectModifiers, fold } from '../resolve/pipeline.ts';
import { createClock, phaseSpans } from '../time/clock.ts';
import { clampAttackInterval, MIN_ATTACK_FRAMES } from '../time/quantize.ts';
import { attackFrameRow, AttackFrameSchedule } from '../timing/attack-frame-schedule.ts';
import type { EmitAttackFrame } from '../timing/attack-frame-schedule.ts';
import type { TimedDamage } from './aggregate.ts';
import type { Actor, Enemy } from './battle-setup.ts';
import { buildBattleActors, buildBattleEnemies } from './battle-setup.ts';
import type { CalculateInput } from './evaluate.ts';
import type { SkillTrace, TracedBuff } from './panel-snapshot.ts';
import { buildPanelSnapshot, recordSkillBuffSpan } from './panel-snapshot.ts';
import type { SettledDamage } from './target.ts';
import { buildTargetTimeline, isFloored, settleDamage, settleDamageFromAtoms, unattributedDamageStats, zeroCappedDamage } from './target.ts';
import { burningBurstShred } from './burning.ts';
import {
  applyIberiaDot, resolveAegirDevourChain, resolvePostHitCovenantHits, SargonTracker,
} from './covenant-runtime.ts';
import {
  accumulateElemental, applyBurningBuildup as accumulateEnemyBurning,
  isElementReady, pollNecrosisTick,
} from './element-system.ts';
import { customTargetDrafts } from './custom-buff.ts';

const EPS = 1e-8;
// 卫戍方案成功代开后跳过接下来的十次扫描，第十一次才能重试。
const MANUAL_SKILL_RETRY_SECONDS = 2.2;
const ready = (t: number, when: number) => t + EPS >= when;
const modifier = (k: Modifier['k'], v: number, src: string): Modifier => ({ k, v, src });
const relativePosition = (source: TeamMember, target?: GridPos) => {
  if (!source.pos || !target) return undefined;
  const [dr, dc] = source.facing ?? [0, 1];
  const row = target.row - source.pos.row;
  const col = target.col - source.pos.col;
  return { row: row * dc - col * dr, col: row * dr + col * dc };
};
export type { SkillTrace } from './panel-snapshot.ts';
type ActionFrame = Pick<BattleActions, 'time' | 'frameStep' | 'targets' | 'eliteTarget' | 'vortex' | 'sp'>;
interface ActorTrace {
  readonly events: (TimedDamage & SettledDamage & { castIndex?: number })[];
  readonly skillTraces: Map<number, SkillTrace>;
  readonly lastFrameBuffs: TracedBuff[];
  panelStart?: PanelSnapshot;
  panelSkill?: PanelSnapshot;
  panelMid?: number;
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
  let nextCorrelationId = 1;
  const allocateCorrelationId = () => nextCorrelationId++;
  if (!scenario.battle?.resetEachPhase || scenario.phases.length <= 1) {
    return simulateRound(input, allocateCorrelationId, skillSubject, skillTraceUntil, previewDefenseHp);
  }
  const rounds: (ReturnType<typeof simulateRound> & { start: number })[] = [];
  for (const [i, phase] of phaseSpans(scenario).entries()) {
    const events = scenario.battle.events?.filter((e) => e.at >= phase.start && e.at < phase.end)
      .map((e) => ({ ...e, at: e.at - phase.start })) ?? [];
    const result = simulateRound({ ...input, scenario: { ...scenario,
      phases: [scenario.phases[i]!], battle: { ...scenario.battle, events },
    } }, allocateCorrelationId, skillSubject, Math.max(0, skillTraceUntil - phase.start), previewDefenseHp);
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
function simulateRound(input: CalculateInput, allocateCorrelationId: () => number, skillSubject?: TeamMember,
  skillTraceUntil = 0, previewDefenseHp?: number) {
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
  const sargonTracker = new SargonTracker(5 + 0.22 * (sargon?.stacks ?? 0));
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
  // 不屈 3 人档：显式 knockout 事件优先；否则用固定周期近似「场上近战炮灰周期性倒地」。
  // 只在该参数 > 0 且场景没有显式 knockout 时启用，避免与用户事件重复叠加。
  const indomIntervalRaw = scenario.battle?.indomKnockoutInterval ?? 0;
  const indomInterval = Number.isFinite(indomIntervalRaw)
    ? (indomIntervalRaw > 0 ? Math.max(0.05, indomIntervalRaw) : 0)
    : 0;
  const hasExplicitKnockout = scheduled.some((ev) => ev.kind === 'knockout');
  let nextIndomPulse = indomInterval > 0 && !hasExplicitKnockout ? indomInterval : Number.POSITIVE_INFINITY;
  let eventIndex = 0;
  const count = scenario.battle?.targetCount ?? scenario.battle?.targetPositions?.length ?? 1;
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('目标数量必须是非负整数');
  const targetMaxHp = hpForRatio(scenario.target);
  const enemies: Enemy[] = buildBattleEnemies(scenario, count, targetMaxHp, previewDefenseHp);
  const allTargets = enemies.map((_, i) => i);
  let targetsClearedAt: number | undefined;
  let now = 0;
  let frameStep = 1 / (scenario.phases[0]?.tickRate ?? 30);
  const eliteTarget = () => scenario.target.size === 'elite' || scenario.target.size === 'boss' ||
    (scenario.target.size === undefined && phaseAt(scenario, now).kind === 'boss');
  const activeAt = (actor: Actor, t: number) => t >= actor.since && (endingAttackActor === actor || !ready(t, actor.end));
  const active = (actor: Actor) => activeAt(actor, now);
  const targets = () => allTargets.filter((i) => enemies[i]!.hp > 0);
  const primaryTargetId = () => targets()[0] ?? 0;
  const elementReady = (enemy: Enemy) => isElementReady(enemy, now, EPS);
  const stack = (id: string) => Math.max(0, covenants.get(id)?.stacks ?? 0);
  const activeStack = (id: string) => covenants.get(id)?.active ? stack(id) : 0;
  const liveBonds = [...covenants.values()].filter((c) => c.active);

  const { actors, firstSkillBuffs } = buildBattleActors({
    activeMembers, activeSkill: input.activeSkill, skillSubjectSlotId: skillSubject?.slotId,
    scenario, covenants, customBuffs,
    hasEliteTarget: count > 0 && eliteTarget(),
    covenantStacks: stack, activeCovenantStacks: activeStack,
  });
  const actorBySlot = new Map(actors.map((a) => [a.member.slotId, a]));
  const slotEventKinds = new Map<string, Set<BattleEvent['kind']>>();
  for (const ev of scheduled) {
    if (!('slotId' in ev)) continue;
    let kinds = slotEventKinds.get(ev.slotId);
    if (!kinds) slotEventKinds.set(ev.slotId, kinds = new Set());
    kinds.add(ev.kind);
  }
  const targetModifierActors = actors.filter((a) => a.kit.targetModifiers);
  const regenerationSources = actors.flatMap((actor) => actor.kit.auraRegeneration
    ? [{ actor, ...actor.kit.auraRegeneration }]
    : []);
  const skillListeners = actors.filter((a) => a.kit.onTeamSkillStart);
  const ammoListeners = actors.filter((a) => a.kit.onTeamAmmoSpent);
  const hitByListeners = actors.filter((a) => a.kit.onTeamHitBy);
  const attackListeners = actors.filter((a) => a.kit.onTeamAttack);
  const defeatListeners = actors.filter((a) => a.kit.onEnemyDefeated);
  const traces = new Map<Actor, ActorTrace>(actors.map((actor) => [actor, {
    events: [], skillTraces: new Map(), lastFrameBuffs: [],
  }]));
  const sourcesInRange = (giver: TeamMember, receiver: TeamMember) =>
    giver.slotId !== receiver.slotId && coversSupportRange(giver, receiver.slotId);
  const auraFor = (source: Actor, recipient: Actor, at = now): readonly Modifier[] => {
    const { operatorId } = recipient.member.build;
    const profession = getOperator(operatorId)?.profession ?? null;
    const inRange = coversSupportRange(source.member, recipient.member.slotId);
    const ammoSkill = kitUsesAmmo(recipient.loadout.skill.skillId);
    return source.kit.auraModifiers?.({ active: activeAt(source, at), profession, inRange, operatorId, ammoSkill }) ?? [];
  };
  const canReceiveInspiration = (recipient: TeamMember) =>
    getOperator(recipient.build.operatorId)?.subProfessionId !== 'bard';
  const owned = (a: Actor) => liveBonds.filter((state) => receivesCovenant(a.member, state));
  const targetAt = (id: number, at = now) => {
    const enemy = enemies[id];
    if (!enemy) return buildTargetTimeline(scenario.target, []).at(at);
    const states: TargetModifierDraft[] = [...enemy.modifiers.values(),
      ...covenantTargetDrafts(liveBonds, goldenCount),
      ...customTargetModifiers,
    ];
    const hpRatio = targetMaxHp > 0 ? enemy.hp / targetMaxHp : 0;
    for (const source of targetModifierActors) {
      if (source.alive) states.push(...source.kit.targetModifiers!({ active: activeAt(source, at), hpRatio, blocked: source.blocks.includes(id) }));
    }
    if (steady.fallback) states.push(steady.fallback);
    states.push(...(steady.byTarget.get(id) ?? []));
    if (enemy.erosionShred) states.push({ k: 'defShredFlat', v: enemy.erosionShred, name: '侵蚀', src: '侵蚀', uptime: ALWAYS });
    if (enemy.arcaneShred) states.push({ k: 'resShredFlat', v: enemy.arcaneShred, name: '奥术', src: '奥术', uptime: ALWAYS });
    const flags = [...enemy.flags.values()];
    if (!elementReady(enemy)) flags.push({ flag: 'elementBurst', src: '元素爆发', start: at });
    return buildTargetTimeline(scenario.target, states, flags, {
      defense: enemy.defense?.at(enemy.defenseHp ?? enemy.hp, at),
    }).at(at);
  };

  type BattleStats = ReturnType<typeof fold> & { readonly rawAttackInterval?: number };
  const stats = (
    a: Actor,
    target: ReturnType<typeof targetAt>,
    inspire = true,
    override?: { at: number; inSkill: boolean },
  ): BattleStats => {
    const sampleAt = override?.at ?? now;
    const m = a.member;
    const extra: Modifier[] = [
      ...a.buffs,
      ...teamCovenantMods,
      ...a.customModifiers,
    ];
    for (const { mod, start, end, decay } of a.timedBuffs.values()) {
      if (!ready(sampleAt, start) || ready(sampleAt, end)) continue;
      const value = Math.max(0, mod.v - decay * Math.floor(sampleAt - start + EPS));
      if (value > 0) extra.push({ ...mod, v: value });
    }
    const traitMods = a.kit.traitModifiers?.({
      state: m.build.state,
        at: sampleAt,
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
      if (source.kit.auraModifiers) extra.push(...auraFor(source, a, sampleAt));
      if (inspire && receiveInspiration && source.inspiration.length && sourcesInRange(source.member, m)) {
        extra.push(...source.inspiration);
      }
    }
    // 魔王不接受其他鼓舞，他发出的鼓舞只在对应技能窗口内存在。
    const ownBuffs = receiveInspiration ? extra : extra.filter((buff) => !buff.group?.startsWith('inspire:'));
    const inSkill = override?.inSkill ?? active(a);
    if (inSkill) ownBuffs.push(...a.kit.activeModifiers?.(a.casts.length) ?? []);
    if (inSkill && a.equipment.skillAspd !== 0) {
      ownBuffs.push(modifier('aspd', a.equipment.skillAspd, 'equip:passive'));
    }
    const bonds = owned(a);
    if (sargonTracker.activeStacks > 0 && sargon && receivesCovenant(m, sargon)) {
      ownBuffs.push(modifier('aspd', 12 * sargonTracker.activeStacks, 'covenant:sargonShip'));
    }
    // emptyShip 精锐 ×1.4、soloShip 生命 +60%、victoriaShip 装备门控
    // 都已下沉到 collectModifiers，两条路径共用。
    const solo = bonds.find((c) => c.id === 'soloShip');
    const resolved = fold(a.frame, collectModifiers({
      build: m.build, operatorId: m.build.operatorId, scenario, at: sampleAt, goldenCount,
      deployedCount: activeMembers.length,
      covenants: bonds, extraModifiers: ownBuffs, target,
      equipmentState: { attacks: a.attacks, skillCasts: a.casts.length, inSkill, heals: a.heals },
      fieldEquipment,
    }), scenario.formula);
    const attackInterval = inSkill ? a.kit.fixedInterval ?? resolved.interval : resolved.interval;
    const interval = clampAttackInterval(attackInterval, clock.tickRateAt(sampleAt));
    return interval === resolved.interval && interval === attackInterval
      ? resolved : { ...resolved, interval, rawAttackInterval: attackInterval };
  };

  const attackCadence = (a: Actor, s: BattleStats, at: number, inSkill: boolean, useProfile = true) => {
    const tickRate = clock.tickRateAt(at);
    const nativeInterval = s.rawAttackInterval ?? s.interval;
    const timing = a.kit.frameAttack;
    const profile = timing?.profile.tickRate === tickRate ? timing.profile : timing?.alternateProfile;
    const row = timing && profile?.tickRate === tickRate && (useProfile || !timing.emit)
      ? attackFrameRow(profile, timing.form(inSkill), s.aspd, nativeInterval)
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
  /** 临时模式：单发伤害 > 30 万时整段清 0（按加权前单发伤害判定）。 */
  const damageCapZero = scenario.battle?.damageCapZero === true;
  const up = (a: Actor, sp: number) => {
    // SP 是小数池：0.97 原样累加，跨过 cost 才施法；不要 floor/round，否则会产生系统性偏差。
    // 阻回（SP_RECOVER_STOPPED）期间停止自然回技；`recover()` 等强制回技不受影响。
    if (a.alive && (!active(a) || a.kit.lingeringEffect) && ready(now, a.spBlockedUntil)) {
      a.sp = Math.min(a.maxSp, a.sp + sp);
    }
  };
  /** 不屈 3 人档：地面干员倒地时全队回复 5 SP；`up()` 自带存活 / 开技 / 阻回判定，阵亡者不会吃到。 */
  const indomRecover = () => {
    for (const unit of actors) up(unit, 5);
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
      sargonTracker.recordCast(now);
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
  const recordDamage = (a: Actor, hit: Hit, damage: SettledDamage, weight: number, castIndex?: number | null,
    primaryAttack = false, correlationId?: number, exclusiveRoll?: number) => {
    const entry: TimedDamage & SettledDamage & { castIndex?: number; correlationId?: number } = {
      t: now, ...damage, modelId: hit.modelId, hitWeight: weight * (damage.hitChance ?? 1),
      ...(correlationId === undefined ? {} : { correlationId }),
      ...(exclusiveRoll === undefined ? {} : { exclusiveRoll }),
      castIndex: castIndex === null ? undefined : castIndex ?? (castingActor === a || active(a) ? a.casts.length - 1 : undefined),
      primaryAttack: primaryAttack || attackingActor === a && !hit.isAdditional &&
        (hit.tags.includes('attack') || hit.tags.includes('skill')),
    };
    traces.get(a)!.events.push(entry);
    return entry;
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
      for (const listener of defeatListeners) {
        if (listener.alive) listener.kit.onEnemyDefeated!(actions(listener), id, a.member.slotId, hit);
      }
    }
  };
  const elementBuildupFactor = Math.max(0, 1 - (scenario.target.elementBuildupRes ?? 0) / 100);
  const applyBurningBuildup = (enemy: Enemy, amount: number, modelId?: string) =>
    accumulateEnemyBurning(enemy, now, amount, elementBuildupFactor, scenario, EPS, modelId);
  const applyIberia = (a: Actor, enemy: Enemy, landedWeight: number) => {
    if (!iberia || !a.alive || enemy.hp <= 0 || !receivesCovenant(a.member, iberia)) return;
    applyIberiaDot(enemy.iberiaDots, a, now, landedWeight, EPS);
  };
  type CoFatedSpec = {
    readonly parentAtoms: readonly DamageAtom[];
    readonly scaleProb: number;
    readonly correlationId: number;
    readonly inheritCritical?: boolean;
    readonly exclusiveRoll?: number;
  };
  const takeDamage = (a: Actor, id: number, hit: Hit, applyModifiers = true, expectation?: HitExpectation,
    castIndex?: number | null, returnHpLoss = false, primaryAttack = false, coFated?: CoFatedSpec): number => {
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
    const settled = coFated
      ? settleDamageFromAtoms(damageHit, source, target, scenario.formula, coFated.parentAtoms, {
          scaleProb: coFated.scaleProb, inherit: coFated.inheritCritical ? 'critical' : 'none',
          procs: equipmentProcs, direct,
        })
      : settleDamage(damageHit, source, target, scenario.formula, equipmentProcs, weight, direct,
          expectation?.branches, expectation?.critical);
    const damage = zeroCappedDamage(settled, weight, damageCapZero);
    const { amount } = damage;
    const landedWeight = weight * (damage.hitChance ?? 1);
    let eventCorrelationId = coFated?.correlationId;
    let recordedEntry: (TimedDamage & SettledDamage & { castIndex?: number; correlationId?: number }) | undefined;
    const ensureCorrelationId = () => {
      if (eventCorrelationId === undefined) {
        eventCorrelationId = allocateCorrelationId();
        if (recordedEntry) recordedEntry.correlationId = eventCorrelationId;
      }
      return eventCorrelationId;
    };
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
      recordedEntry = recordDamage(a, hit, damage, weight, castIndex, primaryAttack, eventCorrelationId, coFated?.exclusiveRoll);
    }
    // 原命中已选中有效目标，本次附伤全部结算。每段沿用原命中时的攻击方属性，
    // 读取结算该段时的目标状态，并作为独立伤害直接记账。
    if (extraHits?.length) {
      for (const extra of extraHits) {
        const extraHit: Hit = { t: now, type: extra.type, atkScale: extra.value / 100,
          isAdditional: true, tags: ['proc'], modelId: extra.modelId };
        const extraDamage = zeroCappedDamage(
          settleDamage(extraHit, liveAttributes, targetAt(id), scenario.formula, [], weight), weight, damageCapZero);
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
    // 附伤沿父数组的原始索引结算，只有造成伤害的分支能触发附伤。
    const parentAtoms = damage.atoms ?? [];
    const triggerWeight = parentAtoms.reduce((sum, atom) => sum + (atom.damage > 0 ? atom.prob : 0), 0);
    if (sourceEvents && enemy.hp > 0) {
      a.kit.onDamageDealt?.(actions(a), id, hit, damage.byType.arts, landedWeight,
        castIndex ?? (castIndex === null || (castingActor !== a && !active(a)) ? null : a.casts.length - 1));
      applyBurning(a, id, a.equipment.burningBuildup(hit, damage.byType.arts), undefined, castIndex);
      // 装备追加命中（骨刺刀/天马之耀）：各自带 modelId，便于 byModel 拆分。
      // 干员声明 `weaknessAll`（形意洞照）时，这些引擎自产的段同样是弱点伤害。
      // 干员的暴击期望（如克莱门莎天赋）同样作用于装备追加段与溅射段。
      for (const spec of a.equipment.additional(hit)) {
        const extra: Hit = { t: now, type: spec.type, atkScale: spec.atkScale,
          isAdditional: true, tags: ['proc'], modelId: spec.modelId,
          ...((a.equipment.weakness || a.kit.weaknessAll || a.customWeakness) ? { weakness: true } : {}) };
        const extraTarget = enemy.defense ? targetAt(id) : target;
        const settledExtra = settleDamageFromAtoms(extra, source, extraTarget, scenario.formula, parentAtoms,
          { inherit: 'critical' });
        const extraDamage = zeroCappedDamage(settledExtra, triggerWeight, damageCapZero);
        if (extraDamage.amount <= 0) continue;
        subtractHp(id, extraDamage.amount, a, extra);
        recordDamage(a, extra, extraDamage, triggerWeight, castIndex, false, ensureCorrelationId());
      }
      // 动能轰击弩：攻速叠满后按概率对范围内随机敌人追加一次物理伤害。
      // 随机目标按期望分摊到各目标；追加段 isAdditional 防止递归触发装备效果。
      for (const spec of a.equipment.splash(hit, a.attacks, targets())) {
        takeDamage(a, spec.target, { t: now, type: spec.type, atkScale: spec.atkScale,
          isAdditional: true, tags: ['proc'], modelId: spec.modelId,
          ...((a.equipment.weakness || a.kit.weaknessAll || a.customWeakness) ? { weakness: true } : {}) }, true,
          { weight: spec.weight * triggerWeight }, castIndex, false, false, {
            parentAtoms,
            scaleProb: spec.weight,
            correlationId: ensureCorrelationId(),
            inheritCritical: true,
            exclusiveRoll: spec.rollIndex,
          });
      }
    }
    if (sourceEvents && !hit.isAdditional) {
      applyIberia(a, enemy, landedWeight);
      const postHits = resolvePostHitCovenantHits({
        now,
        member: a.member,
        landedWeight: triggerWeight,
        weaknessAll: Boolean(a.kit.weaknessAll),
        customWeakness: a.customWeakness,
        cardAtk: a.frame.atk,
        lastCastAt: a.casts.at(-1) ?? 0,
        arcane,
        arcaneDamage,
        siracusaPower,
        siracusaStacks: siracusaPower ? stack(siracusaPower.id) : 0,
        kazimierzPower,
        kazimierzDamageScale,
      });
      for (const procHit of postHits) {
        if (procHit.weight <= 0) continue;
        takeDamage(a, id, procHit.hit, procHit.applyModifiers, { weight: procHit.weight },
          castIndex, false, false, {
            parentAtoms, scaleProb: procHit.weight / triggerWeight, correlationId: ensureCorrelationId(),
          });
      }
    }
    return reportedDamage;
  };
  const hit = (a: Actor, id: number, s: Parameters<BattleActions['attack']>[1]) => takeDamage(a, id, {
    t: now, type: s.type, atkScale: s.scale, tags: [s.tag], isAdditional: s.additional ?? false,
    ...(s.skipSourceEvents ? { skipSourceEvents: true } : {}),
    ...(s.normalAttack !== undefined ? { normalAttack: s.normalAttack } : {}),
    ...(s.precomputed ? { precomputed: true } : {}),
    // 每个伤害来源独立 modelId：strike 传入的 s.modelId 不能被 loadout id 覆盖。
        modelId: s.modelId ?? a.loadout.id,
        ...(!s.unattributed && !s.skipSourceEvents && (s.weakness || a.equipment.weakness || a.kit.weaknessAll || a.customWeakness)
          ? { weakness: true } : {}),
    ...(s.flat !== undefined ? { flat: s.flat } : {}),
    ...(s.damageBounds && { damageBounds: s.damageBounds }),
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
  const erosionSpeed = () => actors.reduce((total, a) =>
    a.alive && a.kit.erosionSpeedBonus ? total + a.kit.erosionSpeedBonus(stack) : total, 1);
  const burst = (a: Actor, id: number, kind: Element, amount: number) => {
    const enemy = enemies[id];
    if (!enemy || enemy.hp <= 0 || amount <= 0) return;
    const outcome = accumulateElemental(enemy, kind, now, amount, elementBuildupFactor, scenario, erosionSpeed(), a, EPS);
    if (!outcome.fired) return;
    if (outcome.burstDamage !== undefined) elementalHit(a, id, kind, outcome.burstDamage);
    notifyElementBurst(id, kind);
  };
  const spendAmmo = (a: Actor, count: number, deferFinish = false) => {
    if (!active(a) || a.ammo <= 0) return false;
    a.ammo = Math.max(0, a.ammo - count);
    for (const listener of ammoListeners) {
      if (listener.alive) listener.kit.onTeamAmmoSpent!(actions(listener), count);
    }
    if (a.ammo === 0 && !deferFinish) finish(a);
    return true;
  };
  const actionMethods = (a: Actor): Omit<BattleActions, keyof ActionFrame> => ({
    snapTime: (t) => clock.snapTime(t),
    allTargets: targets,
    blockedTargets: () => a.blocks,
    teamBlocksTarget: (id) => actors.some((unit) => unit.alive && unit.blocks.includes(id)),
    targetStopped: (id) => !ready(now, enemies[id]?.flags.get('stopped')?.end ?? -Infinity),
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
      return applyBurning(a, target, selfDealt + footstepPerSecond * frameStep, modelId, castIndex);
    },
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
        buff: (slotId, k, v, seconds, src, decay = 0, group) => {
          actorBySlot.get(slotId)?.timedBuffs.set(`${a.member.slotId}:${k}:${src}`,
            { mod: { k, v, src, ...(group ? { group } : {}) }, start: now, end: now + seconds, decay });
        },
      };
    },
    cost: a.cost,
    get castIndex() { return a.casts.length ? a.casts.length - 1 : undefined; },
    spendSkillRound: (count = 1, deferFinish = false) => spendAmmo(a, count, deferFinish),
    restoreSkillRounds: (amount) => {
      if (active(a) && a.kit.rounds) a.ammo = Math.min(a.kit.rounds, a.ammo + amount);
    },
    finishSpentSkill: () => {
      if (active(a) && a.ammo === 0) finish(a);
    },
    loseLife: (ratio) => { a.selfLifeLoss += ratio; },
    get interval() { return stats(a, targetAt(primaryTargetId())).interval; },
    get attackSpeed() { return stats(a, targetAt(primaryTargetId())).aspd; },
    get attackPeriod() {
      const timing = attackCadence(a, stats(a, targetAt(primaryTargetId())), now, active(a));
      return timing.frames / timing.tickRate;
    },
    targetOffset: (id) => relativePosition(a.member, scenario.battle?.targetPositions?.[id]),
    healEvents: healEventSlots.has(a.member.slotId),
    cast: () => castInstant(a),
    finishSkill: () => finish(a),
    delayNextAttack: (seconds) => { a.nextAttack = Math.max(a.nextAttack, now + seconds); },
    hasEventKind: (kind) => slotEventKinds.get(a.member.slotId)?.has(kind) ?? false,
    heal: (amount) => { a.healing += amount; a.heals += 1; },
    get windowEnd() { return a.end; },
    get selfAtk() { return stats(a, targetAt(primaryTargetId()), false).atk; },
    get selfMaxHp() { return stats(a, targetAt(primaryTargetId()), false).maxHp; },
    get selfDef() { return stats(a, targetAt(primaryTargetId()), false).def; },
    inspire: (mod) => {
      a.inspiration.push({ ...mod, window: { start: now, end: a.end } });
    },

    targetTile: (id) => {
      const pos = scenario.battle?.targetPositions?.[id];
      return pos ? `${Math.round(pos.row)},${Math.round(pos.col)}` : undefined;
    },
    auraAnchor: () => {
      let anchor = a;
      let maxHp = stats(a, targetAt(primaryTargetId()), false).maxHp;
      for (const ally of actors) {
        if (!ally.alive || !sourcesInRange(a.member, ally.member)) continue;
        const hp = stats(ally, targetAt(primaryTargetId()), false).maxHp;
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
    if (resetAttack === true) {
      a.nextAttack = now;
    }
    // 技能释放完成（a.end 已确定）：窗口型鼓舞等由干员自己的 cast 钩子处理。
    a.kit.cast?.(actions(a));
    const trace = traces.get(a)!;
    if (trace.panelMid === undefined) {
      trace.panelMid = a.end === Infinity ? a.since : (a.since + a.end) / 2;
    }
  };
  const beginCast = (a: Actor, delegated: boolean) => {
    const ctx = actions(a);
    if (a.kit.canStart?.(ctx) === false) return;
    if (a.skillType === 'manual' && !delegated) a.nextManualSchemeCast = now + MANUAL_SKILL_RETRY_SECONDS;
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
      rule?.trigger === 'manual' ? false : a.kit.requiresTargetToCast ? current.length > 0 : true;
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
        // 不屈 3 人档：地面干员被击倒 → 全队 +5 SP。
        // `position === 'ALL'`（可地面可高台）保守按非地面处理：落地规则未核实时不触发。
        if (getOperator(a.member.build.operatorId)?.position === 'MELEE' &&
            covenants.get('indomShip')?.active && effectiveContributors(covenants.get('indomShip')!) >= 3) {
          indomRecover();
        }
        return;
      }
      case 'block': a.blocks = event.targets; return;
      case 'vortex': a.vortex = event.targets; return;
      case 'heal': {
        const healsBefore = a.heals;
        a.kit.onHealEvent?.(actions(a), event);
        if (a.heals === healsBefore) a.heals += 1;
        return;
      }
      case 'hit-by':
        if (event.summon) {
          a.kit.onSummonHitBy?.(actions(a), event.target, event.damage, event.damageType);
          return;
        }
        a.kit.onHitBy?.(actions(a), event.target, event.damage, event.damageType);
        for (const listener of hitByListeners) {
          if (listener.alive || listener.kit.updateAfterDeath) {
            listener.kit.onTeamHitBy!(actions(listener), event.slotId, event.target, event.damageType);
          }
        }
        return;
      case 'lethal-hit':
        a.kit.onLethalHit?.(actions(a), active(a));
        return;
      default:
        a.kit.onBattleEvent?.(actions(a), event, active(a));
        return;
    }
  }

  const snapshotStats = (a: Actor, s: ReturnType<typeof stats>, t: number, inSkillOverride?: boolean): PanelSnapshot => {
    const inSkill = inSkillOverride ?? active(a);
    const timing = a.kit.attacksInMode?.(inSkill) === false ? undefined : attackCadence(a, s, t, inSkill);
    return buildPanelSnapshot(t, s, timing, clock.tickRateAt(t));
  };
  const panelSnapshot = (main: Actor, t: number): PanelSnapshot => {
    const win = main.windows.find((w) => t + EPS >= w.start && t < w.end);
    const inSkill = (win && !(t + EPS >= main.since && t < main.end))
      ? t >= win.start && !ready(t, win.end)
      : activeAt(main, t);
    const s = stats(main, targetAt(primaryTargetId(), t), true, { at: t, inSkill });
    return snapshotStats(main, s, t, inSkill);
  };
  const recordSkillBuffs = (actor: Actor, trace: ActorTrace, target: ReturnType<typeof targetAt>, end: number) => {
    const resolved = stats(actor, target);
    recordSkillBuffSpan(
      trace.skillTraces, trace.lastFrameBuffs, actor.casts.length - 1, now, end, EPS, resolved,
      () => snapshotStats(actor, resolved, now),
    );
  };
  // 常驻型支援在 t=0 生效。
  for (const a of actors) a.kit.battleStart?.(actions(a));

  for (const a of actors.filter((unit) => unit.kit.canDevourEgir || membership(unit.member).includes('maniShip'))
    .sort((x, y) => (x.member.pos?.col ?? 0) - (y.member.pos?.col ?? 0) ||
      (x.member.pos?.row ?? 0) - (y.member.pos?.row ?? 0))) {
    const egir = covenants.get('egirShip');
    if (!egir || !receivesCovenant(a.member, egir)) continue;
    if (!a.member.pos || !a.member.facing) {
      a.ownWarnings.add('阿戈尔吞噬需要站位与朝向');
      continue;
    }
    for (const victim of resolveAegirDevourChain(a.member, activeMembers)) {
      const other = actorBySlot.get(victim.slotId);
      const frame = other?.frame ?? getStatFrameLoosely(victim.build.operatorId, victim.build.elite, victim.build.level);
      if (!frame) break;
      a.buffs.push(modifier('atkFinalAdd', frame.atk, 'covenant:egirShip'));
      if (other && stats(other, targetAt(primaryTargetId())).maxHp <= 5000) {
        other.alive = false;
        other.deadAt = now;
      }
    }
  }

  for (const a of actors) {
    const ctx = { hasEventKind: (kind: BattleEvent['kind']) => slotEventKinds.get(a.member.slotId)?.has(kind) ?? false };
    for (const w of a.kit.warnings?.(ctx) ?? []) a.ownWarnings.add(w);
  }

  const target0 = targetAt(0);
  const initialPanels = new Map([...traces.keys()].map((actor) => [actor, panelSnapshot(actor, 0)]));
  const periodicSpSources = actors.filter((source) => source.kit.auraSpInterval);
  const supportUpdateActors = actors.filter((source) => source.kit.updateSupport);
  const periodicSpProgress = new Map<Actor, Map<Actor, number>>();
  const endAfterAttack = new Set<Actor>();
  const frameCasts: { actor: Actor; completing: boolean; delegated?: boolean }[] = [];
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
      sargonTracker.prune(now, EPS);
      while (scheduled[eventIndex] && ready(now, scheduled[eventIndex]!.at)) handle(scheduled[eventIndex++]!);
      // 不屈 3 人档的周期近似：与 knockout 事件同语义，只给存活干员 +5 SP。
      while (nextIndomPulse !== Number.POSITIVE_INFINITY && ready(now, nextIndomPulse)) {
        nextIndomPulse += indomInterval;
        const indom = covenants.get('indomShip');
        if (indom?.active && effectiveContributors(indom) >= 3) indomRecover();
      }
      for (const id of targets()) {
        const enemy = enemies[id]!;
        const necrosisOwner = pollNecrosisTick(enemy, now, EPS);
        if (necrosisOwner) elementalHit(necrosisOwner, id, 'necrosis', 800);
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
            (!active(a) && !endAfterAttack.has(a) || a.kit.lingeringEffect) && ready(a.sp, a.cost)) {
          const delegated = requestedCasts.has(a);
          if (delegated || (ready(now, a.nextManualSchemeCast) && skillTriggerReady(a, targetsInRange(a)))) {
            frameCasts.push({ actor: a, completing: false, delegated });
          }
        }
      }
      requestedCasts.clear();
      for (const instant of [false, true]) {
        if (instant) {
          for (const actor of skillStartNotifications) notifyTeamSkillStart(actor);
          skillStartNotifications.length = 0;
        }
        for (const { actor, completing, delegated } of frameCasts) {
          if (Boolean(actor.kit.instant) !== instant || !actor.alive) continue;
          if (completing) {
            actor.pendingCast = Infinity;
            cast(actor, actions(actor));
          } else beginCast(actor, delegated ?? false);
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
          // 触发后按专属动作时长或到下一次攻击的间隔结束阻回窗口。
          if (ticket) {
            const recoveryBlock = a.kit.recoveryBlock?.(actions(a, attackTargets));
            a.since = now;
            a.end = recoveryBlock === undefined ? a.nextAttack : clock.snapTime(now + recoveryBlock);
          }
          if (on && a.kit.consumeRoundOnAttack) {
            spendAmmo(a, 1, a.kit.deferAmmoFinish);
          }
          if (!ticket && !on && skill.spType === 'INCREASE_WHEN_ATTACK') up(a, 1);
          const extraSp = a.kit.spOnAttack?.(actions(a, attackTargets), ticket) ?? 0;
          if (extraSp > 0) up(a, extraSp);
        }
        if (endAfterAttack.has(a)) {
          endingAttackActor = undefined;
          finish(a);
        }
        if (skill.spType === 'INCREASE_WITH_TIME') {
          // 自然回技光环（铃兰「技力光环·辅助」）：同类取最高，多个同源不叠加。
          let auraSp = 0;
          for (const source of actors) {
            if (!source.alive || !source.kit.auraSpPerSecond) continue;
            const value = source.kit.auraSpPerSecond(auraCtx(source, a));
            if (value > auraSp) auraSp = value;
          }
          const selfSp = a.kit.spRecoveryPerSecond?.(actions(a, current)) ?? 0;
          up(a, frameStep * (1 + a.equipment.spRegen + auraSp + selfSp));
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
          const target = targetAt(primaryTargetId());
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
          if (end > now + EPS) recordSkillBuffs(actor, trace, skillTarget ??= targetAt(primaryTargetId()), end);
        }
      }
    }
  }
  now = duration;
  for (const a of actors) if (a.since < duration) a.windows.push({
    start: a.since, end: duration, castIndex: a.casts.length - 1, complete: ready(duration, a.end),
  });
  for (const w of unimplementedCovenants(liveBonds.filter((c) => c.id !== 'arcaneShip' && c.id !== 'swiftShip'))) warnings.add(w);
  if (flooredHit) warnings.add('麻痹覆盖率按线性折算：本次有命中触发最低伤害保底，期望可能偏低');
  const results = new Map([...traces].map(([main, trace]) => {
    const panel = {
      frame: {
        atk: main.frame.atk, def: main.frame.def, maxHp: main.frame.hp,
        res: main.frame.res, interval: main.frame.baseAttackTime,
      },
      atStart: trace.panelStart ?? initialPanels.get(main)!,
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

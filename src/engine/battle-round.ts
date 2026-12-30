import type { BattleActions, Element, ElementBurst } from '../attack/builtin/operators/types.ts';
import { getOperator } from '../data/store.ts';
import type { Hit } from '../domain/damage.ts';
import type { PanelSnapshot } from '../domain/report.ts';
import { hpForRatio, phaseAt } from '../domain/scenario.ts';
import type { BattleEvent } from '../domain/scenario.ts';
import { ALWAYS, targetImmune } from '../domain/target.ts';
import type { TeamMember } from '../domain/team.ts';
import { coversSupportRange } from '../domain/team.ts';
import { unimplementedCovenants } from '../resolve/covenant-hooks.ts';
import {
  effectiveContributors, membership, receivesCovenant, swiftRecovery,
} from '../resolve/covenant-state.ts';
import { phaseSpans } from '../time/clock.ts';
import { createAttackTick } from './attack-tick.ts';
import { createActions, createTeamActions, relativePosition } from './action-context.ts';
import type { ActionMethods } from './action-context.ts';
import { createAttackCadence } from './attack-driver.ts';
import type { Actor, Enemy } from './battle-setup.ts';
import { buildBattleActors, buildBattleEnemies } from './battle-setup.ts';
import { createTraces, EPS, ready } from './battle-state.ts';
import type { ActorTrace } from './battle-state.ts';
import { canReceiveInspiration, createStatsReader, sourcesInRange } from './battle-stats.ts';
import { burningBurstShred } from './burning.ts';
import { createDamageResolver } from './combat-damage.ts';
import {
  applyEgirDevour, applyIberiaDot, SargonTracker,
} from './covenant-runtime.ts';
import type { prepareRound } from './battle-plan.ts';
import { createDamageRecorder, type RoundOptions } from './round-output.ts';
import {
  accumulateElemental, applyBurningBuildup as accumulateEnemyBurning,
  isElementReady, pollElementTick, yanElement,
} from './element-system.ts';
import { shuffledDraws } from './sampling/random.ts';
import { buildPanelSnapshot, recordSkillBuffSpan } from './panel-snapshot.ts';
import { createSkillLifecycle } from './skill-lifecycle.ts';
import { createSkillScheduler } from './skill-scheduler.ts';
import { createTargetReader, createStatTargetReader } from './target-runtime.ts';

/** 在同一场战斗里按时间顺序运行队伍，先应用状态，再结算该次命中。 */
export function simulateRound(plan: ReturnType<typeof prepareRound>, allocateCorrelationId: () => number,
  options: RoundOptions & {
    skillSubject?: TeamMember | undefined;
    skillTraceUntil?: number;
    previewDefenseHp?: number | undefined;
  } = {}) {
  const { skillSubject, skillTraceUntil = 0, previewDefenseHp } = options;
  const { scenario, duration, clock, activeMembers, covenants, goldenCount, covenantStacks, ursusTemporaryStacks,
    customBuffs, customTargetModifiers, restrictLethaniaAspd, steady, iberia, iberiaTickScale, sargon } = plan;
  const warnings = new Set(plan.warnings);
  const sargonTracker = new SargonTracker(5 + 0.22 * (sargon?.stacks ?? 0));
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
  let livingTargets = enemies.flatMap((enemy, i) => enemy.hp > 0 ? [i] : []);
  let targetsClearedAt: number | undefined;
  let now = 0;
  let frameStep = 1 / (scenario.phases[0]?.tickRate ?? 30);
  const eliteTarget = () => scenario.target.size === 'elite' || scenario.target.size === 'boss' ||
    (scenario.target.size === undefined && phaseAt(scenario, now).kind === 'boss');
  const activeAt = (actor: Actor, t: number) => t >= actor.since && (endingAttackActor === actor || !ready(t, actor.end));
  const active = (actor: Actor) => activeAt(actor, now);
  const targets = () => livingTargets;
  const primaryTargetId = () => targets()[0] ?? 0;
  const elementReady = (enemy: Enemy) => isElementReady(enemy, now, EPS);
  const stack = (id: string) => Math.max(0, covenants.get(id)?.stacks ?? 0);
  const activeStack = (id: string) => covenants.get(id)?.active ? stack(id) : 0;
  const liveBonds = [...covenants.values()].filter((c) => c.active);

  const { actors, firstSkillBuffs } = buildBattleActors({
    activeMembers, activeSkill: plan.activeSkill, skillSubjectSlotId: skillSubject?.slotId,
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
  const regenerationSources = actors.flatMap((actor) => actor.kit.auraRegeneration
    ? [{ actor, ...actor.kit.auraRegeneration }]
    : []);
  const skillListeners = actors.filter((a) => a.kit.onTeamSkillStart);
  const ammoListeners = actors.filter((a) => a.kit.onTeamAmmoSpent);
  const hitByListeners = actors.filter((a) => a.kit.onTeamHitBy);
  const attackListeners = actors.filter((a) => a.kit.onTeamAttack);
  const defeatListeners = actors.filter((a) => a.kit.onEnemyDefeated);
  const traces = createTraces(options.totals ? [] : actors);
  const targetAt = createTargetReader(scenario, actors, enemies, liveBonds, goldenCount,
    customTargetModifiers, steady, activeAt, () => now);
  const statTarget = createStatTargetReader(scenario, enemies, () => now);
  const stats = createStatsReader({
    actors, activeMembers, actorBySlot, covenants, liveBonds, goldenCount, sargonTracker,
    scenario, clock, activeAt, active, time: () => now, stack, targets,
  });
  const attackCadence = createAttackCadence(clock);
  const baseDef = scenario.target.def;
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
    const live = targetsClearedAt === undefined && now < duration;
    const random = live ? options.random : undefined;
    const recovery = swiftRecovery(swift, membership(a.member).includes('swiftShip'), a.maxSp - a.sp,
      random ? kind => random(a.member.slotId, kind) : undefined, live ? options.observe : undefined);
    // 迅捷在技能结束时直接回复技力，逐个结果已经按剩余容量截断。
    a.sp = Math.min(a.maxSp, a.sp + recovery);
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
  const debuff: BattleActions['debuff'] = (id, k, v, seconds, name, policy = 'replace') => {
    const enemy = enemies[id];
    if (!enemy) return;
    const key = `${k}:${name}`;
    const existing = enemy.modifiers.get(key);
    if (policy === 'keepFirst' && existing && now < (existing.end ?? Infinity)) {
      enemy.modifiers.set(key, { ...existing, end: Math.max(existing.end ?? Infinity, now + seconds) });
      return;
    }
    const draft = { k, v, name, src: name, end: now + seconds, uptime: ALWAYS };
    enemy.modifiers.set(key, draft);
  };
  /** 全场最近一次灼燃损伤爆发的时间（任意来源），供「我即火焰」类天赋判定。 */
  let burningBurstAt = -Infinity;
  const recordDamage = createDamageRecorder(traces, () => now, () => castingActor, () => attackingActor, active, options.totals, options.breakdown);
  const recordTargetsCleared = () => {
    // 旧数组可能仍由本次攻击持有，保留它的选中目标快照。
    livingTargets = livingTargets.filter(id => enemies[id]!.hp > 0);
    if (!livingTargets.length) targetsClearedAt ??= now;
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
  const { yanPower } = plan;
  const elementSpeed = 1 + (yanPower ? Math.min(30, 0.8 + 0.015 * Math.max(0, yanPower.stacks)) : 0);
  // 探针、参考战斗和关闭采样时仍走一条合法路径，不能将损伤平均分到五条上。
  const yanDraw = yanPower && (options.random ?? shuffledDraws(1, 12345)(0));
  const yanActors = yanPower && new Set(actors.filter(a => receivesCovenant(a.member, yanPower)));
  if (yanActors?.size && elementBuildupFactor > 0) {
    warnings.add('六炎计入五种损伤和爆发伤害。木桩不主动攻击，未模拟麻痹消耗、狂躁加攻速和凋亡降攻击。');
  }
  const applyBurningBuildup = (enemy: Enemy, amount: number, modelId?: string) =>
    accumulateEnemyBurning(enemy, now, amount, elementBuildupFactor, scenario, EPS, modelId, elementSpeed);
  const applyIberia = (a: Actor, enemy: Enemy, landedWeight: number) => {
    if (!iberia || !a.alive || enemy.hp <= 0 || !receivesCovenant(a.member, iberia)) return;
    applyIberiaDot(enemy.iberiaDots, a, now, landedWeight, EPS);
  };
  const damageContext = {
    scenario, covenants, goldenCount, enemies, attackListeners, targets, targetAt, stats, active,
    time: () => now, casting: () => castingActor, flooredHit: false, allocateCorrelationId,
    recordDamage, subtractHp, applyIberia,
    applyYan: yanDraw && ((a: Actor, id: number, atk: number, weight: number) => {
      const enemy = enemies[id]!;
      if (enemy.hp <= 0 || !yanActors?.has(a) || !elementReady(enemy) || elementBuildupFactor <= 0) return;
      const amount = 0.2 * atk * weight;
      if (amount <= 0) return;
      if (!options.random && !options.observe) {
        a.ownWarnings.add('六炎采样已关闭，随机损伤仅展示固定种子的一场战斗。');
      }
      options.observe?.(0.2, 1);
      const kind = yanElement(yanDraw(a.member.slotId, 'yan'));
      if (kind === 'burning2') applyBurning(a, id, amount, 'element:burning');
      else burst(a, id, kind, amount);
    }),
    actions: (actor: Actor, chosen?: readonly number[]): BattleActions => actions(actor, chosen),
    applyBurning: (actor: Actor, id: number, amount: number, modelId?: string, castIndex?: number | null): void => {
      applyBurning(actor, id, amount, modelId, castIndex);
    },
  };
  const takeDamage = createDamageResolver(damageContext);
  const hit = (a: Actor, id: number, s: Parameters<BattleActions['attack']>[1]) => {
    const dealt = takeDamage(a, id, {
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
    if (s.countsAsAttack) a.attacks += 1;
    return dealt;
  };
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
    enemy.modifiers.set('element:burning', burningBurstShred(now, burn.modelId, enemy.burning.readyAt));
    takeDamage(a, id, burn, false, undefined, castIndex);
    burningBurstAt = now;
    notifyElementBurst(id, 'burning2');
    return { fired: true };
  };
  const elementalHit = (a: Actor, id: number, kind: Element, amount: number) => takeDamage(a, id, {
    t: now, type: 'element', atkScale: 0, flat: amount, tags: ['env'],
    isAdditional: true, modelId: `element:${kind}`,
  }, false);
  // 克莱门莎的战斗开始特质与六炎同为恢复速度加成，仅侵蚀使用前者。
  const erosionSpeed = actors.reduce((total, a) => total + (a.kit.erosionSpeedBonus?.(stack) ?? 0), elementSpeed);
  const burst = (a: Actor, id: number, kind: Element, amount: number) => {
    const enemy = enemies[id];
    if (!enemy || enemy.hp <= 0 || amount <= 0) return;
    const speed = kind === 'erosion' ? erosionSpeed : elementSpeed;
    const outcome = accumulateElemental(enemy, kind, now, amount, elementBuildupFactor, scenario, speed, a, EPS);
    if (!outcome.fired) return;
    if (kind === 'nervous' && !targetImmune(scenario.target, 'paralyzed')) {
      // 木桩不主动普攻，三层麻痹没有自然消耗事件。
      enemy.flags.set('paralyzed', { flag: 'paralyzed', src: '神经', start: now });
    }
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
  const teamActions = createTeamActions(actors, actorBySlot, requestedCasts, active, up, () => now);
  const actionMethods = (a: Actor): ActionMethods => ({
    snapTime: (t) => clock.snapTime(t),
    allTargets: targets,
    blockedTargets: () => a.blocks,
    teamBlocksTarget: (id) => actors.some((unit) => unit.alive && unit.blocks.includes(id)),
    targetStopped: (id) => !ready(now, enemies[id]?.flags.get('stopped')?.end ?? -Infinity),
    targetImmune: (effect) => targetImmune(scenario.target, effect),
    targetBlockCount: scenario.target.blockCount,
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
    snapshotAtk: (i) => stats(a, statTarget(i)).atk,
    // 卡面基础攻击（白值 + 模组固定攻击，不含技能/战中加成）；仅用于真正回退 Deck.Card 的分支。
    cardAtk: () => a.frame.atk,
    loweredDef: (i) => targetAt(i).def < baseDef,
    hp: (i) => enemies[i]?.hp ?? 0,
    atk: (i) => stats(a, statTarget(i)).atk,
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
    get team() { return teamActions(a); },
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
    get interval() { return stats(a, statTarget(primaryTargetId())).interval; },
    get attackSpeed() { return stats(a, statTarget(primaryTargetId())).aspd; },
    get attackPeriod() {
      const timing = attackCadence(a, stats(a, statTarget(primaryTargetId())), now, active(a));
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
    get selfAtk() { return stats(a, statTarget(primaryTargetId()), false).atk; },
    get selfMaxHp() { return stats(a, statTarget(primaryTargetId()), false).maxHp; },
    get selfDef() { return stats(a, statTarget(primaryTargetId()), false).def; },
    inspire: (mod) => {
      a.inspiration.push({ ...mod, window: { start: now, end: a.end } });
    },

    targetTile: (id) => {
      const pos = scenario.battle?.targetPositions?.[id];
      return pos ? `${Math.round(pos.row)},${Math.round(pos.col)}` : undefined;
    },
    auraAnchor: () => {
      let anchor = a;
      let maxHp = stats(a, statTarget(primaryTargetId()), false).maxHp;
      for (const ally of actors) {
        if (!ally.alive || !sourcesInRange(a.member, ally.member)) continue;
        const hp = stats(ally, statTarget(primaryTargetId()), false).maxHp;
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
  const actions = createActions(actors, actionMethods, targets, (a, chosen) => ({
    time: now, frameStep, targets: chosen, eliteTarget: eliteTarget(), vortex: a.vortex, sp: a.sp,
  }));

  const { finish, cast, beginCast } = createSkillLifecycle({
    clock, scenario, traces, actions, afterCasts, active, recordCast, recoverSwift,
    time: () => now, swiftActive: !!swift?.active, casting: actor => { castingActor = actor; },
  });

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
      trace.skillTraces, trace.lastFrameBuffs, trace.lastFrameDebuffs, actor.casts.length - 1, now, end, EPS,
      resolved, target.live, () => snapshotStats(actor, resolved, now),
    );
  };
  // 常驻型支援在 t=0 生效。
  for (const a of actors) a.kit.battleStart?.(actions(a));

  applyEgirDevour(covenants.get('egirShip'), actors, a => stats(a, targetAt(primaryTargetId())));

  for (const a of actors) {
    const ctx = { hasEventKind: (kind: BattleEvent['kind']) => slotEventKinds.get(a.member.slotId)?.has(kind) ?? false };
    for (const w of a.kit.warnings?.(ctx) ?? []) a.ownWarnings.add(w);
  }

  const target0 = targetAt(0);
  const initialPanels = new Map([...traces.keys()].map((actor) => [actor, panelSnapshot(actor, 0)]));
  let lastFrameTime = 0;
  let battleFrame = 0;
  // A skill reset or a phase change can bring the scheduled timestamp forward.
  const attackReady = (actor: Actor) => battleFrame >= actor.earliestAttackFrame && ready(now, actor.nextAttack);
  const attacks = createAttackTick({
    actions, targetsInRange, active, attackReady, skillTriggerReady, recordCast, clock, attackCadence, spendAmmo, up,
    readStats: (a, id) => stats(a, statTarget(id)),
    attacking: a => { attackingActor = a; },
    casting: a => { castingActor = a; },
  });
  const skills = createSkillScheduler({
    actors, actions, requestedCasts, skillStartNotifications, afterCasts, active, attackReady, finish,
    recoverSwift, targetsInRange, skillTriggerReady, notifyTeamSkillStart, cast, beginCast, up, auraCtx,
  });
  phases: for (const phase of phaseSpans(scenario)) {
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
        for (const kind of ['necrosis', 'anger'] as const) {
          const state = enemy.element[kind];
          while (now + EPS >= state.next) {
            const owner = pollElementTick(state, now, EPS);
            if (!owner) break;
            elementalHit(owner, id, kind, kind === 'anger' ? 160 + 130 * state.tick! : 800);
          }
        }
        for (const [source, dot] of enemy.iberiaDots) {
          if (ready(now, dot.next) && dot.next <= dot.end + EPS) {
            // 客户端 CheckUnitAlive 成功分支走 AdvancedApplyDamage 取实时攻击力，
            // 失败分支（离场后）读取上一跳写入的 atk_cache。
            const liveAtk = source.alive ? stats(source, targetAt(id)).atk : undefined;
            const atkBase = liveAtk ?? dot.cachedAtk;
            if (atkBase !== undefined && atkBase > 0) {
              takeDamage(source, id, { t: now, type: 'arts', atkScale: iberiaTickScale * dot.stacks, atkBase,
                isAdditional: false, tags: ['dot'], modelId: 'covenant:iberiaShip', skipModifierEvents: true }, false);
            }
            if (liveAtk !== undefined) dot.cachedAtk = liveAtk;
            dot.next += 1;
          }
          if (ready(now, dot.end)) enemy.iberiaDots.delete(source);
        }
      }
      // 开战面板必须在第一帧、任何施法/攻击之前采集；否则会读到战后叠层。
      if (!options.totals && now === 0) {
        for (const [actor, trace] of traces) trace.panelStart = panelSnapshot(actor, 0);
      }
      const endAfterAttack = skills.schedule(now);
      for (const a of actors) {
        if (!a.alive) {
          if (a.kit.lingeringEffect || a.kit.updateAfterDeath) a.kit.update?.(actions(a), false, frameStep);
          continue;
        }
        if (endAfterAttack.has(a)) endingAttackActor = a;
        const current = attacks.tick(a, now, battleFrame, phase.tickRate, frameStep);
        if (endAfterAttack.has(a)) {
          endingAttackActor = undefined;
          finish(a);
        }
        skills.recover(a, current, frameStep, elapsed);
      }
      attacks.resume();
      if (options.totals) {
        if (targetsClearedAt !== undefined) break phases;
        continue;
      }
      if (options.random && targetsClearedAt !== undefined) break phases;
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
  const observedEnd = options.random ? targetsClearedAt ?? duration : duration;
  now = observedEnd;
  if (!options.totals) {
    for (const a of actors) if (a.since < duration) a.windows.push({
      start: a.since, end: observedEnd, castIndex: a.casts.length - 1, complete: ready(observedEnd, a.end),
    });
  }
  for (const w of unimplementedCovenants(liveBonds.filter((c) => c.id !== 'arcaneShip' && c.id !== 'swiftShip'))) warnings.add(w);
  if (damageContext.flooredHit) warnings.add('麻痹覆盖率按线性折算：本次有命中触发最低伤害保底，期望可能偏低');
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
            end: observedEnd < duration ? Math.min(m.window?.end ?? duration, observedEnd) : m.window?.end ?? duration,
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

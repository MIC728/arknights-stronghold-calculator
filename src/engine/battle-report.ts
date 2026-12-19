import { getOperator } from '../data/store.ts';
import { DAMAGE_TYPES, zeroByType } from '../domain/damage.ts';
import type { DpsReport, MemberPeak, PhaseMetrics, SkillBuffCoverage, SkillRoundSample, TeamPeak } from '../domain/report.ts';
import { hasHpAmbiguity, hpForRatio, totalDuration } from '../domain/scenario.ts';
import type { TeamMember } from '../domain/team.ts';
import { phaseSpans, phaseWindows } from '../time/clock.ts';
import { damageBuckets, maxHitSummary, metricsOf, peakDamageWindow, summarizeSkillDamage } from './aggregate.ts';
import { sampleBattle } from './sampling/runner.ts';
import { simulateTeamBattle } from './battle.ts';
import type { SkillTrace } from './battle.ts';
import type { CalculateInput } from '../domain/calculate-input.ts';

type Battle = ReturnType<typeof simulateTeamBattle>;
type BattleMember = NonNullable<ReturnType<Battle['members']['get']>>;
const referenceDuration = 240;
const EPS = 1e-8;

export function battleReports(input: CalculateInput, subjects: readonly TeamMember[], skillSubject?: TeamMember,
  peakWindows: readonly number[] = []) {
  const operators = subjects.map((subject) => {
    const operator = getOperator(subject.build.operatorId);
    if (!operator) throw new Error(`未知干员: ${subject.build.operatorId}`);
    return { slotId: subject.slotId, operator: { id: operator.id, name: operator.name } };
  });
  const { scenario } = input;
  const duration = totalDuration(scenario);
  const { battle, reports: sampling } = sampleBattle(input, skillSubject, input.includeSkillRounds ? duration : 0);
  // 用固定参考战斗估计理论周期，避免结果受用户观测长度和分桶长度影响。
  const refPhase = scenario.phases[0]!;
  const targetHp = hpForRatio(scenario.target);
  const previewDefenseHp = targetHp > 0 && Number.isFinite(targetHp) && scenario.target.defenses?.some((rule) => rule.trigger)
    ? targetHp : undefined;
  const canReuseReference = previewDefenseHp === undefined && scenario.phases.length === 1 && duration <= referenceDuration;
  const referenceTarget = { ...scenario.target, hp: Infinity, hpPooled: Infinity };
  const unbounded = scenario.target.hp === Infinity && (scenario.target.hpPooled ?? Infinity) === Infinity;
  const reference = !sampling && unbounded && scenario.phases.length === 1 && duration === referenceDuration
    ? battle
    : simulateTeamBattle({
        ...input, scenario: { ...scenario, phases: [{ ...refPhase, duration: referenceDuration }],
          target: referenceTarget },
      }, skillSubject, input.includeSkillRounds && canReuseReference ? duration : 0);
  let preview = reference;
  if (!canReuseReference && (input.includeSkillRounds || peakWindows.length > 0)) {
    preview = unbounded ? battle : simulateTeamBattle({ ...input, scenario: { ...scenario, target: referenceTarget } },
      skillSubject, input.includeSkillRounds ? duration : 0, previewDefenseHp);
  }
  const reports = new Map(operators.map(({ slotId, operator }) => [
    slotId, battleReport(input, operator, battle, battle.members.get(slotId)!, reference.members.get(slotId)!,
      input.includeSkillRounds ? skillRoundsOf(preview.members.get(slotId)!, duration) : undefined),
  ]));
  if (sampling) {
    for (const [slot, report] of reports) reports.set(slot, { ...report, sampling: sampling.get(slot)! });
  }
  const peaks: TeamPeak[] = [];
  if (peakWindows.length > 0) {
    const events = [...preview.members].flatMap(([slotId, member]) =>
      member.events.map(({ t, amount, modelId }) => ({ t, amount, modelId, slotId })))
      .sort((a, b) => a.t - b.t);
    const spans = scenario.battle?.resetEachPhase ? phaseSpans(scenario) : [{ start: 0, end: duration }];
    for (const seconds of peakWindows) {
      let best: TeamPeak | undefined;
      for (const { start, end } of spans) {
        if (end - start < seconds) continue;
        const damageBySlot = new Map([...preview.members.keys()].map((slotId) => [slotId, 0]));
        const sample = peakDamageWindow(events, seconds, start, end, ({ slotId, amount }) => {
          damageBySlot.set(slotId, damageBySlot.get(slotId)! + amount);
        });
        if (!best || sample.dps > best.dps) best = { seconds, ...sample, damageBySlot: Object.fromEntries(damageBySlot) };
      }
      if (best) peaks.push(best);
    }
    for (const [slotId, report] of reports) {
      const memberEvents = preview.members.get(slotId)?.events ?? [];
      const memberPeaks: MemberPeak[] = [];
      for (const seconds of peakWindows) {
        let best: MemberPeak | undefined;
        for (const { start, end } of spans) {
          if (end - start < seconds) continue;
          const sample = peakDamageWindow(memberEvents, seconds, start, end);
          if (!best || sample.dps > best.dps) best = { seconds, ...sample };
        }
        if (best) memberPeaks.push(best);
      }
      if (memberPeaks.length) reports.set(slotId, { ...report, peaks: memberPeaks });
    }
  }
  return { reports, peaks };
}

function isSustainedSkill(main: BattleMember['main']): boolean {
  const skill = main.loadout.skill;
  return skill.basic ? skill.basic.sustained === true
    : skill.duration < 0 && !main.kit.rounds && !main.kit.attackSkill && !main.kit.instant;
}

function skillRoundsOf(member: BattleMember, duration: number, combatRanges?: Battle['combatRanges'],
  previewRounds?: readonly SkillRoundSample[]): SkillRoundSample[] {
  const { main, events, skillTraces } = member;
  const windows = new Map(main.windows.map((window) => [window.castIndex, window]));
  const attributed = new Map<number, BattleMember['events']>();
  for (const event of events) {
    if (event.t >= duration || event.castIndex === undefined) continue;
    const hits = attributed.get(event.castIndex) ?? [];
    hits.push(event);
    attributed.set(event.castIndex, hits);
  }
  const sustained = isSustainedSkill(main);
  const rounds: SkillRoundSample[] = [];
  let eventIndex = 0;
  let rangeIndex = 0;
  for (const [castIndex, cast] of main.casts.entries()) {
    if (cast >= duration) break;
    while (combatRanges?.[rangeIndex] && cast >= combatRanges[rangeIndex]!.end - EPS) rangeIndex++;
    const clearedAt = combatRanges?.[rangeIndex]?.clearedAt ?? Infinity;
    if (cast > clearedAt + EPS) continue;
    const window = main.kit.attackSkill ? undefined : windows.get(castIndex);
    const start = window?.start ?? cast;
    const windowEnd = Math.min(window?.end ?? start, duration);
    let endedByClear = clearedAt < windowEnd - EPS ||
      (!!window && !window.complete && Math.abs(windowEnd - clearedAt) <= EPS);
    const end = endedByClear ? Math.max(start, clearedAt) : windowEnd;
    // 技能结束同帧发出的该轮技能末发（如烛煌 S3 第 21 发）归属本轮技能期；
    // 同帧非本轮事件（如技能结束后的普攻）仍排除，严格晚于结束帧的延迟伤害继续归 tailDamage。
    const inRound = (event: BattleMember['events'][number]) =>
      event.t >= start - EPS && (event.t < end - EPS ||
        (Math.abs(event.t - end) <= EPS && (endedByClear || event.castIndex === castIndex)));
    const attributedHits = attributed.get(castIndex) ?? [];
    let hits = attributedHits;
    if (window) {
      while (events[eventIndex] && events[eventIndex]!.t < start - EPS) eventIndex++;
      let cursor = eventIndex;
      hits = [];
      while (events[cursor] && events[cursor]!.t <= end + EPS) {
        if (inRound(events[cursor]!)) hits.push(events[cursor]!);
        cursor++;
      }
      while (events[eventIndex] && events[eventIndex]!.t < end - EPS) eventIndex++;
    }
    let kind: SkillRoundSample['kind'] = !window ? 'complete' : sustained ? 'sustained'
      : !endedByClear && window.complete && window.end <= duration + EPS ? 'complete' : 'partial';
    const baseSample = summarizeSkillDamage(hits, { start, end, kind });
    if (!window && main.kit.attackSkill === true && clearedAt < Infinity && previewRounds?.length) {
      const preview = previewRounds.find((r) => r.castIndex === castIndex) ?? previewRounds[0];
      const expectedHits = preview?.byModel.reduce((sum, row) => sum + row.hits, 0);
      const actualHits = baseSample.byModel.reduce((sum, row) => sum + row.hits, 0);
      if (expectedHits !== undefined && actualHits < expectedHits - EPS) {
        endedByClear = true;
        kind = 'partial';
      }
    }
    const sample = kind === baseSample.kind ? baseSample : { ...baseSample, kind };
    const trace = window ? skillTraces.get(castIndex) : undefined;
    rounds.push({
      ...sample, castIndex,
      ...(endedByClear ? { endedByClear } : {}),
      dps: end > start ? sample.damage / (end - start) : null,
      tailDamage: window ? attributedHits.reduce((sum, hit) => !inRound(hit) ? sum + hit.amount : sum, 0) : 0,
      buffs: trace ? skillBuffCoverage(trace.buffs, start, end) : [],
      targetDebuffs: trace ? skillBuffCoverage(trace.targetDebuffs, start, end) : [],
      panel: trace?.panel ?? null,
    });
  }
  return rounds;
}

function skillBuffCoverage(traced: SkillTrace['buffs'], start: number, end: number): SkillBuffCoverage[] {
  const grouped = new Map<string, { src: string; k: string; spans: SkillBuffCoverage['spans'][number][] }>();
  for (const buff of traced.values()) {
    const key = JSON.stringify([buff.src, buff.k]);
    const group = grouped.get(key) ?? { src: buff.src, k: buff.k, spans: [] };
    for (const span of buff.spans) {
      const from = Math.max(start, span.start);
      const to = Math.min(end, span.end);
      if (to > from + EPS) group.spans.push({ start: from, end: to, v: buff.v });
    }
    if (group.spans.length) grouped.set(key, group);
  }
  return [...grouped.values()].map((buff) => {
    buff.spans.sort((a, b) => a.start - b.start);
    let covered = 0, cursor = start;
    for (const span of buff.spans) {
      covered += Math.max(0, span.end - Math.max(cursor, span.start));
      cursor = Math.max(cursor, span.end);
    }
    const duration = end - start;
    return { ...buff, coverage: covered >= duration - EPS ? 1 : covered / duration };
  });
}

/** 不屈 2/3 人档的口径说明；木桩没有真实阵亡，必须显式告诉用户假设。 */
function battleReport(input: CalculateInput, operator: DpsReport['operator'], battle: Battle,
  member: BattleMember, reference: BattleMember, skillRounds?: readonly SkillRoundSample[]): DpsReport {
  const { scenario } = input;
  const { target0 } = battle;
  const { events, main, support, panel } = member;
  const duration = totalDuration(scenario);
  const window = input.peakWindow ?? 1;
  const phaseMetrics = (kind?: 'wave' | 'boss'): PhaseMetrics => {
    const spans = kind ? phaseWindows(scenario).filter((s) => s.kind === kind) : [{ start: 0, end: duration }];
    let totalDamage = 0, peakBurst = 0, hits = 0, seconds = 0, skillSeconds = 0;
    for (const span of spans) {
      const m = metricsOf(events, { start: span.start, end: span.end, window });
      totalDamage += m.totalDamage;
      seconds += m.duration;
      hits += m.hits;
      peakBurst = Math.max(peakBurst, m.peakBurst);
      for (const skill of main.windows) skillSeconds += Math.max(0, Math.min(skill.end, span.end) - Math.max(skill.start, span.start));
    }
    return { totalDamage, peakBurst, hits, duration: seconds, sustained: seconds ? totalDamage / seconds : 0,
      skillUptime: seconds ? skillSeconds / seconds : 0 };
  };
  const overall = phaseMetrics();
  const phases = { wave: phaseMetrics('wave'), boss: phaseMetrics('boss') };
  const byType = zeroByType();
  const byModel = new Map<string, { hits: number; damage: number }>();
  for (const e of events) {
    for (const type of DAMAGE_TYPES) byType[type] += e.byType[type];
    const row = byModel.get(e.modelId) ?? { hits: 0, damage: 0 };
    row.hits += e.hitWeight ?? 1;
    row.damage += e.amount;
    byModel.set(e.modelId, row);
  }

  const sample = reference.main;
  const sustainedSkill = isSustainedSkill(sample);
  const cycleStart = sample.casts[0] ?? 0;
  const cycleEnd = sample.casts.at(-1) ?? 0;
  const cycleSeconds = sustainedSkill ? 0 : cycleEnd - cycleStart;
  const fullWindows = sample.windows.filter((w) => w.complete &&
    (cycleSeconds === 0 || w.castIndex < sample.casts.length - 1));
  const activeWindows = fullWindows.length || cycleSeconds > 0 ? fullWindows : sample.windows;
  const activeCastIds = new Set(activeWindows.map((w) => w.castIndex));
  const activeSeconds = activeWindows.reduce((sum, w) => sum + (w.end - w.start), 0);
  let activeDamage = 0, cycleDamage = 0, referenceDamage = 0;
  for (const hit of reference.events) {
    referenceDamage += hit.amount;
    if (hit.t >= cycleStart && hit.t < cycleEnd) cycleDamage += hit.amount;
    if (hit.castIndex !== undefined && activeCastIds.has(hit.castIndex)) activeDamage += hit.amount;
  }

  // 完整周期包含充能期的伤害，簇状命中按整段时间摊开。
  const activeDps = activeSeconds > 0 ? activeDamage / activeSeconds : 0;
  const period = cycleSeconds > 0 ? cycleSeconds / (sample.casts.length - 1) : Infinity;
  const coverage = cycleSeconds > 0 ? Math.min(1, activeSeconds / cycleSeconds) : Number(sustainedSkill && activeSeconds > 0);
  const cycleDps = cycleSeconds > 0 ? cycleDamage / cycleSeconds
    : sustainedSkill && activeSeconds > 0 ? activeDps : referenceDamage / referenceDuration;
  const steadyDps = battle.combatDuration > 0 ? overall.totalDamage / battle.combatDuration : 0;
  const series = damageBuckets(events, duration, input.bucketSeconds ?? 5);
  const maxHitDetail = maxHitSummary(events);
  const maxHit = maxHitDetail?.amount ?? 0;
  const skillWindow = main.windows.find((w) => w.complete) ?? main.windows[0];
  const firstCast = main.casts[0];
  const skillDamage = skillWindow ? summarizeSkillDamage(events.filter((e) => e.castIndex === skillWindow.castIndex), {
    start: skillWindow.start, end: skillWindow.end,
    kind: skillWindow.complete ? 'complete' : sustainedSkill ? 'sustained' : 'partial',
  }) : firstCast === undefined ? undefined : summarizeSkillDamage(events.filter((e) => e.castIndex === 0), {
    start: firstCast, end: firstCast, kind: 'complete',
  });

  const warnings = [
    ...member.warnings,
    ...(hasHpAmbiguity(scenario.target) ? [`斩杀按 ${scenario.target.hpRatioBasis ?? 'local'} 血量口径估算`] : []),
    ...(scenario.target.defenses?.some((rule) => rule.trigger)
      ? ['实战稳态 DPS 和完整技能预演按设置的血量推进血线，预演击破后继续结算已触发的防御状态。'] : []),
    ...(scenario.target.modelNotes ?? []),
    ...(scenario.battle?.damageCapZero
      ? ['限伤清0（临时模式）：单发伤害 >= 30 万时整段清 0；期望命中按加权前的单发伤害判定（10% 概率造成 100 万按 0 计，而不是期望 10 万）'] : []),
  ];
  return {
    operator, byType, byModel: [...byModel].map(([modelId, m]) => ({ modelId, ...m,
      share: overall.totalDamage > 0 ? m.damage / overall.totalDamage : 0 })),
    maxHit,
    ...(maxHitDetail ? { maxHitDetail } : {}),
    skillDamage, skillRounds,
    observedSkillRounds: input.includeSkillRounds ? skillRoundsOf(member, duration, battle.combatRanges, skillRounds) : undefined,
    overall: { ...overall, peakBurst: Math.max(phases.wave.peakBurst, phases.boss.peakBurst) }, phases,
    metrics: { activeDps, steadyDps, cycleDps, period, coverage, battleDamage: overall.totalDamage, battleDps: overall.sustained },
    target: { def: target0.def, res: target0.res, fragility: target0.fragility, flags: [...target0.flags] },
    battle: { combatDuration: battle.combatDuration, skillCasts: main.casts, skillWindows: main.windows.map(({ start, end }) => ({ start, end })),
      covenantStacks: battle.covenantStacks,
      ursusTemporaryStacks: battle.ursusTemporaryStacks,
      healing: main.healing, selfLifeLoss: main.selfLifeLoss,
      support },
    series, warnings,
    panel,
  };
}

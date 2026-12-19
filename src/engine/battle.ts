import type { CalculateInput } from '../domain/calculate-input.ts';
import { subjectOf, type TeamMember } from '../domain/team.ts';
import { prepareRound, roundInputs } from './battle-plan.ts';
import { simulateRound } from './battle-round.ts';
import type { RoundOptions } from './round-output.ts';
import type { Actor } from './battle-setup.ts';
import type { ActorTrace } from './battle-state.ts';

export type { SkillTrace } from './panel-snapshot.ts';
export function simulateBattle(input: CalculateInput, subject: TeamMember) {
  const { members, ...battle } = simulateTeamBattle(input, subject);
  const member = members.get(subject.slotId);
  if (!member) throw new Error(`未建立战斗模型：${subject.build.operatorId}`);
  return { ...battle, ...member };
}

export function simulateTeamBattle(input: CalculateInput, skillSubject?: TeamMember, skillTraceUntil = 0,
  previewDefenseHp?: number, sampling: Pick<RoundOptions, 'random' | 'observe'> = {}) {
  const { scenario } = input;
  let nextCorrelationId = 1;
  const allocateCorrelationId = () => nextCorrelationId++;
  if (!scenario.battle?.resetEachPhase || scenario.phases.length <= 1) {
    return simulateRound(prepareRound(input), allocateCorrelationId, { skillSubject, skillTraceUntil, previewDefenseHp, ...sampling });
  }
  const rounds: (ReturnType<typeof simulateRound> & { start: number })[] = [];
  for (const { input: round, start } of roundInputs(input)) {
    const result = simulateRound(prepareRound(round), allocateCorrelationId, {
      ...sampling, skillSubject, skillTraceUntil: Math.max(0, skillTraceUntil - start), previewDefenseHp,
    });
    rounds.push({ ...result, start });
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
        const targetDebuffs = new Map([...trace.targetDebuffs].map(([key, buff]) => [key, {
          ...buff, spans: buff.spans.map(({ start, end }) => ({ start: start + round.start, end: end + round.start })),
        }]));
        skillTraces.set(index + castOffset, { panel: { ...trace.panel, at: trace.panel.at + round.start }, buffs, targetDebuffs });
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

/** Prepare once for repeated runs. The input must stay immutable across runs. */
export function prepareDamageRun(input: CalculateInput) {
  const rounds = roundInputs(input).map(({ input }) => prepareRound(input));
  const subject = input.activeSkill ? subjectOf(input.team) : undefined;
  return (random?: RoundOptions['random']) => {
    let id = 0;
    const totals = new Map(rounds[0]!.activeMembers.map(m => [m.slotId, 0]));
    for (const plan of rounds) {
      simulateRound(plan, () => ++id, { skillSubject: subject, totals, random });
    }
    return totals;
  };
}

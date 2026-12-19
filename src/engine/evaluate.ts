import type { CalculateInput } from '../domain/calculate-input.ts';
import type { DpsReport } from '../domain/report.ts';
import { subjectOf } from '../domain/team.ts';
import { battleReports } from './battle-report.ts';

export type { CalculateInput } from '../domain/calculate-input.ts';

export function calculateTeam(input: CalculateInput): ReadonlyMap<string, DpsReport> {
  return calculateTeamWithPeaks(input, []).reports;
}

/** 全队峰值按耐久目标上的同一时间窗计算，沿用场景的时长和帧率。 */
export function calculateTeamWithPeaks(input: CalculateInput, peakWindows: readonly number[]) {
  // 离场成员不产生战斗报告；队伍输入仍保留它们供盟约/精锐计数。
  const members = input.team.members.filter((m) => !m.away);
  if (members.length === 0) return { reports: new Map<string, DpsReport>(), peaks: [] };
  const skillSubject = input.activeSkill ? subjectOf(input.team) : undefined;
  return battleReports(input, members, skillSubject, peakWindows);
}

export function calculate(input: CalculateInput): DpsReport {
  const subject = subjectOf(input.team);
  return battleReports(input, [subject], subject).reports.get(subject.slotId)!;
}

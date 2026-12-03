import type { CovenantMode, CovenantState, UrsusEstimate } from '../domain/build.ts';
import type { CustomBuffInput } from '../domain/custom-buff.ts';
import type { DpsReport } from '../domain/report.ts';
import type { ScenarioProfile } from '../domain/scenario.ts';
import type { TeamInput } from '../domain/team.ts';
import { subjectOf } from '../domain/team.ts';
import { battleReports } from './battle-report.ts';

export interface CalculateInput {
  readonly team: TeamInput;
  readonly scenario: ScenarioProfile;
  readonly covenants?: readonly CovenantState[];
  /** 自动模式仅从 covenants 读取层数。手动模式使用所给档位。 */
  readonly covenantMode?: CovenantMode;
  readonly ursusEstimate?: UrsusEstimate;
  /** 场上精锐数量 */
  readonly goldenCount?: number;
  /** 峰值窗口，默认 1 秒 */
  readonly peakWindow?: number;
  /** 覆盖主视角的技能 ID。缺省使用配装选定的技能。 */
  readonly activeSkill?: string;
  /** 时间轴切片长度（秒），默认 5；<=0 则不产出 series */
  readonly bucketSeconds?: number;
  /** 记录耐久目标上每次开技的伤害及修饰覆盖，供逐轮明细使用。 */
  readonly includeSkillRounds?: boolean;
  /** 用户自定义 buff（中性输入，由引擎翻译成 Modifier / 目标草稿 / 回技）。 */
  readonly customBuffs?: readonly CustomBuffInput[];
}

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

import type { CovenantMode, CovenantState, UrsusEstimate } from './build.ts';
import type { CustomBuffInput } from './custom-buff.ts';
import type { ScenarioProfile } from './scenario.ts';
import type { TeamInput } from './team.ts';

export type SamplingQuality = 'low' | 'medium' | 'high';

export interface CalculateInput {
  /** 默认关闭。开启时实战报告对应代表样本，概率汇总见 report.sampling。 */
  readonly sampling?: SamplingQuality | 'off';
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
  /** 记录实战与耐久预演每次开技的伤害及修饰覆盖。 */
  readonly includeSkillRounds?: boolean;
  /** 用户自定义 buff（中性输入，由引擎翻译成 Modifier / 目标草稿 / 回技）。 */
  readonly customBuffs?: readonly CustomBuffInput[];
}

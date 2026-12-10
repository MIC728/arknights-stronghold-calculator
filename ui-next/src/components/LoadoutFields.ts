import type { OperatorBuild } from '../../../src/domain/build.ts';
import { kitLoadout, getOperatorKit } from '../../../src/data/kits.ts';
import { getDeployPosition } from '../../../src/data/store.ts';
import { kitParamsFor } from '../../../src/attack/builtin/operators/registry.ts';
import type { ParamSpec } from '../../../src/attack/builtin/operators/types.ts';
import { skillIndexOf } from '../prefs.ts';
import { availableSkills } from '../state/draft.ts';
import type { DraftMember } from '../state/draft.ts';

/**
 * 该干员的可调建模参数声明（来自模型，不是技能黑板）。
 *
 * 这些参数表达的是「引擎读不出来、但显著影响 DPS」的口径，
 * 例如维什戴尔的余震段数。没有可调项的干员返回空数组。
 */
export function operatorParams(op: DraftMember): readonly ParamSpec[] {
  if (!op.operatorId) return [];
  const short = op.operatorId.split('_').at(-1) ?? '';
  const skill = skillIndexOf(op.activeSkill) ?? getOperatorKit(op.operatorId)?.defaultSkill;
  return kitParamsFor(short, op.state === 'golden' ? op.moduleStage : 0)
    .filter((spec) => spec.skillIndex === undefined || spec.skillIndex === skill);
}

/** 用当前配装的取值范围归一化输入和旧配队保存的参数（仅 number 参数）。 */
export function paramValue(spec: ParamSpec, value: number | undefined): number {
  const def = typeof spec.default === 'number' ? spec.default : 0;
  if (value === undefined || !Number.isFinite(value)) return def;
  const rounded = spec.step === 1 ? Math.round(value) : value;
  const max = spec.max ?? (spec.input === 'number' ? Infinity : def);
  const min = typeof spec.min === 'number' ? spec.min : def;
  return Math.min(max, Math.max(min, rounded));
}

/** 读取 member 参数：只接受当前有效槽位；队伍变动后残留的旧槽位回退为自己。 */
export function paramMemberValue(
  spec: ParamSpec,
  value: number | string | undefined,
  selfSlotId: string,
  validSlotIds: readonly string[] = [],
): string {
  void spec;
  return typeof value === 'string' && value && value !== 'self' && validSlotIds.includes(value)
    ? value
    : selfSlotId;
}

export interface MemberParamOption {
  readonly slotId: string;
  readonly label: string;
}

/** member 参数的可选项：自己 + 队伍中地面位（MELEE）且已有干员的成员。 */
export function memberParamOptions(team: readonly DraftMember[], selfSlotId: string): MemberParamOption[] {
  const options: MemberParamOption[] = [{ slotId: selfSlotId, label: '自己' }];
  for (const member of team) {
    if (member.slotId === selfSlotId || !member.operatorId) continue;
    if (getDeployPosition(member.operatorId) !== 'MELEE') continue;
    options.push({ slotId: member.slotId, label: member.operatorName ?? member.operatorId ?? member.slotId });
  }
  return options;
}

export interface ModulePick {
  id: string;
  name: string;
  type: string;
  stages: number;
}

/** 读取干员实际拥有的模组（来自 kits 数据）。 */
export function operatorModules(operatorId: string | null): ModulePick[] {
  if (!operatorId) return [];
  const op = getOperatorKit(operatorId);
  if (!op) return [];
  return Object.entries(op.modules).map(([id, m]) => ({
    id,
    name: m.name,
    type: m.type,
    stages: m.stages.length,
  }));
}

/** 用引擎里的真实技能档案查可绑定技能，并推断默认技能。仅用于 UI 提示。 */
export function skillPreview(op: DraftMember): { label: string; error: string | null } {
  if (!op.operatorId) return { label: '—', error: null };
  const kit = getOperatorKit(op.operatorId);
  if (!kit) return { label: '无技能模型', error: null };
  const build: OperatorBuild = {
    operatorId: op.operatorId,
    state: op.state,
    level: op.level,
    elite: op.elite,
    modules: op.modules,
    moduleStage: op.moduleStage,
    potential: op.potential,
    equipment: op.equipment.map((e) => ({ source: e.source, itemId: e.itemId, grade: e.grade })),
    skillScheme: { mode: 'auto', rules: [] },
  };
  try {
    const lo = kitLoadout(build, kit, op.activeSkill ?? undefined);
    return { label: lo.skill.name, error: null };
  } catch (err) {
    return { label: '—', error: err instanceof Error ? err.message : String(err) };
  }
}

export function skillOptions(op: DraftMember) {
  return availableSkills(op.operatorId, op.state);
}

/** 复核提示：所选技能 id 与引擎实际装载的技能是否对得上；无档案时提醒走默认。 */
export function skillHint(op: DraftMember): { ok: boolean; note: string | null } {
  if (!op.operatorId || !op.activeSkill) return { ok: true, note: null };
  if (!getOperatorKit(op.operatorId)) {
    return { ok: false, note: '该干员按通用普攻模型估算' };
  }
  const loadout = skillPreview(op);
  if (loadout.error) return { ok: false, note: loadout.error };
  if (op.operatorId === 'char_4134_cetsyr' && op.activeSkill.includes('.s3.')) {
    return { ok: true, note: 'S3 只加生命上限，不影响 DPS；攻击鼓舞请选 S2' };
  }
  return { ok: true, note: null };
}

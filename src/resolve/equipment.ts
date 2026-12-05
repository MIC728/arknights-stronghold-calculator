import { equipmentHasGrade, getEquipment, getEquipmentTier } from '../data/store.ts';
import { TERMINAL_HAMMER, terminalHammerSources } from '../domain/equipment.ts';
import type { EquipmentEffect } from '../domain/equipment.ts';
import type { TerminalHammerSetup } from '../domain/scenario.ts';
import type { TeamMember } from '../domain/team.ts';
import { equipmentHooks } from '../middleware/equipment.ts';
import { membership } from './covenant-state.ts';

export function resolveEquipment(
  member: TeamMember,
  members: readonly TeamMember[],
  terminalHammer?: TerminalHammerSetup,
) {
  const equipped = member.build.equipment;
  const crossbow = 'gear_动能单手弩';
  const accelerator = 'gear_动能加速器';
  const combined = equipped.some((item) => item.itemId === crossbow) &&
    equipped.some((item) => item.itemId === accelerator);
  const warnings = new Set<string>();
  if (combined) warnings.add('装备「动能轰击弩」的组合效果未计入');
  const mimic = 'gear_变形同构体';
  if (equipped.some((item) => item.itemId === mimic) &&
      !equipped.some((item) => item.itemId !== mimic && getEquipment(item.itemId)?.bondId)) {
    warnings.add('装备「变形同构体」未找到提供户口的另一件装备');
  }
  const effects: EquipmentEffect[] = [];
  for (const item of equipped) {
    if (combined && (item.itemId === crossbow || item.itemId === accelerator)) continue;
    const def = getEquipment(item.itemId);
    if (!def) {
      warnings.add(`未知装备: ${item.itemId}`);
      continue;
    }
    if (def.unmodeledEffects?.length) {
      warnings.add(`装备「${def.name}」未计入：${def.unmodeledEffects.join('、')}`);
    } else if (def.needsModel) {
      warnings.add(`装备「${def.name}」需要专属模型，当前只计通用属性`);
    }
    effects.push(...getEquipmentTier(def, item.grade)?.effects ?? []);
    if (!equipmentHasGrade(def, item.grade)) {
      warnings.add(`装备「${def.name}」没有${item.grade === 2 ? '进阶' : '基础'}档，按现有档位计算`);
    }
  }
  // 终极维式重锤：继承选中的特殊锤效果（灼燃的持续伤害等）。
  if (equipped.some((item) => item.itemId === TERMINAL_HAMMER)) {
    const field = members.flatMap((other) => other.build.equipment);
    for (const source of terminalHammerSources(equipped, field, terminalHammer)) {
      const def = getEquipment(source.itemId);
      if (!def) continue;
      effects.push(...getEquipmentTier(def, source.grade)?.effects ?? []);
    }
  }

  const sharesCovenant = new Set(membership(member));
  const sharedAllies = effects.some((effect) => effect.trigger === 'deploy') ? members.filter((other) =>
    other.slotId !== member.slotId && membership(other).some((id) => sharesCovenant.has(id))).length : 0;
  return { ...equipmentHooks(effects, sharedAllies), warnings: [...warnings] };
}

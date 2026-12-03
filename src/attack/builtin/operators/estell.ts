import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod } from './helpers.ts';

/**
 * 艾丝黛尔（char_127_estell，近卫／群攻，tier-1）。
 *
 * 证据：
 * - `character_table.char_127_estell`：baseAttackTime 1.2，物理；天赋「自愈能力」
 *   `hp_ratio` 0.07/0.12（周围敌人倒下回血，生存向）。
 * - `skill_table.skcom_atk_up[2]`（S1，窗口 `atk` 0.35/0.5）、`skchr_estell_2`
 *   （S2，`atk` 1.0/1.15、`block_cnt` 0，持续 15s）。
 * - `battle_equip_table.uniequip_002_estell`：Y 模组固定 max_hp/atk；特性改写
 *   「生命值高于50%时物理伤害降低 20%」、天赋回血改写为 16%（均生存向）。
 *
 * S2 是纯攻击力增益窗口（`atk+100%/115%`），在 generic 之上补 `atkPct` 即可；
 * 「不再成为治疗目标」「阻挡数 0」为生存/仇恨向，入 warnings。
 */
export const estell = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const warnings = [
    '艾丝黛尔天赋「自愈能力」在周围敌人倒下时按生命上限回血，为生存向，不计入 DPS',
    'Y 模组「生命值高于50%时物理受伤 -20%」与天赋回血改写为 16% 均为生存向，不计入 DPS',
    '卫戍特质「每次开启技能时使【萨尔贡】层数+2（每回合至多 4 层）」为盟约叠层，不直接产生伤害',
  ];
  if (cfg.index !== 2) return { ...base, warnings: () => [...(base.warnings?.() ?? []), ...warnings] };
  return {
    ...base,
    canCast: true,
    activeModifiers: () => [mod('atkPct', (e.atk ?? 0) * 100)],
    warnings: () => [
      ...(base.warnings?.() ?? []),
      ...warnings,
      'S2「舍身突击」为受击回技（INCREASE_WHEN_TAKEN_DAMAGE），无受击事件时不会开启；开启后按 atk+100%/115% 结算',
      'S2「舍身突击」的「不再成为其他角色的治疗目标」「阻挡数变为 0」为生存/仇恨向，未计入 DPS',
    ],
  };
};

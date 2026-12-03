import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 幽灵鲨（char_143_ghost，近卫／收割者，普通攻击物理）tier-1 增量建模。
 *
 * 数据来源：
 * - `character_table.char_143_ghost.talents`：生命上限 +10%（E2 另加每秒回血 2%）——纯生存。
 * - `battle_equip_table.uniequip_002_ghost`：所有档位 `overrideTraitDataBundle` 的
 *   `atk_scale 1.1` → 「同时攻击阻挡的所有敌人；攻击被阻挡的敌人攻击力提升至 110%」。
 *   Stg.2/3 另加 `addOrOverrideTalentDataBundle`「所有【深海猎人】造成的伤害提升 3%/5%」
 *   （幽灵鲨 `groupId: abyssal`，自身就是深海猎人 → 自身伤害 ×1.03/1.05）。
 * - `skill_table.skcom_atk_up[3]` / `skchr_ghost_2`：窗口加攻 45%/60%、70%/100%；S2 期间不死、结束后眩晕 10 秒。
 *
 * 建模范围：阻挡目标的 110% 攻击按物理 `damageMult` 常驻（单木桩，等价于该目标的攻击力 ×1.1）；
 * 模组 Stg.2/3 的深海猎人增伤对自身按无类型 `damageMult` ×1.03/1.05。
 * 生命上限/回血、S2 不死与眩晕不计入自身 DPS（眩晕停攻无引擎钩子，写入 warnings）。
 */
export const ghost = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { stage, moduleType } = cfg;
  const moduleOn = moduleType === 'X' && stage > 0;
  // 深海猎人增伤：幽灵鲨自身 groupId = abyssal，模组 Stg.2/3 对其自身同样生效。
  const selfDamage = moduleType === 'X' ? (stage >= 3 ? 1.05 : stage === 2 ? 1.03 : 1) : 1;

  return {
    ...base,
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleOn && ctx.blocking
        ? [{ ...traitMod('damageMult', 1.1, 'module:ghost'), damageType: 'physical' as const }]
        : []),
      ...(selfDamage > 1 ? [traitMod('damageMult', selfDamage, 'module:ghost.hunt')] : []),
    ],
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋「生命上限 +10% / 每秒回血」不影响 DPS，未计入',
      moduleOn
        ? 'X 模组「攻击被阻挡的敌人攻击力提升至 110%」按阻挡目标生效（TraitContext.blocking）；无 block 事件时按未阻挡、不触发'
        : '默认木桩无 block 事件，模组「阻挡目标 110%」不触发',
      '收割者特性「同时攻击阻挡的所有敌人」在单木桩下等同单体普攻，未单独建模',
      'S2「肉斩骨断」技能结束后 10 秒自身眩晕（停攻/停回技）无引擎钩子，未计入 DPS；技能期间不死同样不计',
      ...(selfDamage > 1
        ? [`X 模组 Stg.2/3「深海猎人造成的伤害 +3%/+5%」按幽灵鲨自身（groupId=abyssal）计入：伤害 ×${selfDamage.toFixed(2)}`]
        : []),
    ],
  };
};

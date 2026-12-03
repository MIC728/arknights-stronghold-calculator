import { genericKitMechanics } from './generic.ts';
import { strike } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 折桠（char_4207_branch，重装／不屈者，tier-1）。
 *
 * DPS 机制：
 * - S2「生存决心」攻击力 +100%/+120%（R4/R7）由 generic 的窗口加攻处理；
 * - S2「同时攻击阻挡的所有敌人」是目标数改写：有 block 事件时只结算其中存活的目标，
 *   无事件时按「当前目标都被阻挡」估算（与 Mon3tr S3 的约定一致）。
 * - S1 防御/抵抗、天赋技能结束回血、X 模组受伤降低都是生存向，写 warning。
 *
 * 证据：`character_table.char_4207_branch`（baseAttackTime 1.6、天赋「简易包扎」hp_ratio 0.4/0.5）；
 * `skill_table.skchr_branch_2`（atk 1.0/1.2、def 0.3/0.4、not_combat 5）；
 * `battle_equip_table.uniequip_002_branch`（max_hp/def、特性 damage_scale 0.85、
 * 天赋 hp_ratio 0.6/0.7、技能期 def 0.15/0.18）。
 */
export const branch = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const s2 = cfg.index === 2;
  return {
    ...base,
    ...(s2 && {
      attackTargets: (current, blocks) => {
        if (blocks.length === 0) return current;
        const blocked = current.filter((id) => blocks.includes(id));
        return blocked.length ? blocked : current;
      },
      fire(ctx, active) {
        if (!active) {
          base.fire(ctx, active);
          return;
        }
        for (const target of ctx.targets) strike(ctx, target, 'physical', 1, 'skill');
      },
    }),
    warnings: () => [
      '折桠 S1「绝境抵抗」防御+75%/+90% 与抵抗为生存向，不改变攻击，不计入 DPS',
      '折桠 S2「生存决心」按阻挡目标结算：有 block 事件时取其中存活目标，无事件时按当前全部目标视为被阻挡；「战栗」为控制，未单独建模',
      '天赋「简易包扎」技能结束回血为生存向；X 模组的受伤降低 15% 与技能期防御+15%/+18% 同样不计入 DPS',
      '卫戍特质「进入休整期时转化乌萨斯临时层数为固定层数」为盟约叠层，不直接产生伤害',
    ],
  };
};

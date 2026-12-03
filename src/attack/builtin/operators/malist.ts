import { genericKitMechanics } from './generic.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 至简（char_4054_malist，术师／驭械术师，普通攻击法术，tier-3）。
 *
 * 证据等级：
 * - B：`character_table.char_4054_malist.trait.candidates[0].blackboard`
 *   浮游单元同目标连续命中叠伤：`init_atk_scale 0.2`、`delta_atk_scale 0.15`、
 *   `max_atk_scale 1.1`、`max_stack_cnt 6`（描述「最高造成干员 110% 攻击力的伤害」）。
 *   与卡达（cammou）同分支同参数，沿用 `cammou.ts` 的叠层口径。
 * - B：天赋 1「忽有所悟」`character_table.talents`（E2、0 潜）：25% 概率当次攻击攻击力提升至 150%。
 * - B：`battle_equip_table.uniequip_002_malist`（Y）
 *   - `attributeBlackboard.atk = 20/25/30`（frame 已加，不重复）。
 *   - Stg.1/2/3 `overrideTraitDataBundle` 把叠伤上限 1.1→1.2、层数上限 6→7。
 *   - Stg.2 `addOrOverrideTalentDataBundle`：天赋改为 30% × 155%；Stg.3 改为 30% × 160%。
 * - B：`skill_table`
 *   - S1 `skcom_quickattack[3]`：35 秒窗口攻击力 +27%/+34%、攻速 +25/+35（generic 处理）。
 *   - S2 `skchr_malist_2`：下次攻击造成 130%/160% 攻击力法术伤害，并连续攻击两次；可充能 2/3 次。
 *
 * 建模范围：浮游单元同目标连续命中叠伤（每命中 +1 层，切换目标重置）、天赋暴击按期望结算、
 * S2 两连击与充能、模组叠伤/天赋改写。单元独立弹道/索敌频率不在引擎内，按「等于干员自身普攻」估算。
 */
export const malist = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage } = cfg;
  const moduleOn = stage > 0;
  const type = cfg.basicAttack?.damageType ?? 'arts';

  // 浮游单元叠伤：基础 0.2 + 0.15×层，首次取 init；Y 模组把上限提到 1.2 / 7 层。
  const init = 0.2;
  const delta = 0.15;
  const maxScale = moduleOn ? 1.2 : 1.1;
  const maxStack = moduleOn ? 7 : 6;
  // 天赋「忽有所悟」：E2 基础 25%×1.5；模组 Stg.2 30%×1.55、Stg.3 30%×1.6。
  const crit = stage >= 3 ? { probability: 0.3, multiplier: 1.6 }
    : stage === 2 ? { probability: 0.3, multiplier: 1.55 }
      : { probability: 0.25, multiplier: 1.5 };

  let lastTarget = -1;
  let stack = 0;

  return {
    ...base,
    fire(ctx: BattleActions, active: boolean) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (target !== lastTarget) {
        lastTarget = target;
        stack = 0;
      }
      // S2「神工意匠」：下次攻击 130%/160% 并连续攻击两次；其余攻击取 100% 攻击力。
      const isS2 = index === 2 && active;
      const hits = isS2 ? 2 : 1;
      const skillScale = isS2 ? cfg.basicSkill?.atkScale ?? 1 : 1;
      for (let h = 0; h < hits; h++) {
        const funnel = Math.min(maxScale, init + delta * stack);
        stack = Math.min(maxStack, stack + 1);
        ctx.attack(target, {
          type, scale: funnel * skillScale, tag: isS2 ? 'skill' : 'attack', additional: false,
          modelId: isS2 ? 'malist.s2' : 'attack.normal',
          expectation: { critical: crit },
        });
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `浮游单元按「同一目标连续命中叠伤」估算：${init.toFixed(2)} + ${delta.toFixed(2)}×层，上限 ${maxScale}（${maxStack} 层）；切换目标重置`,
      '浮游单元视为干员自身普攻，未单独建模单元独立攻击频率/弹道',
      `天赋「忽有所悟」按期望结算：${(crit.probability * 100).toFixed(0)}% 概率攻击力 ×${crit.multiplier}（非单发暴击，天赋增量并入普攻/技能归因）`,
      ...(moduleOn ? ['Y 模组把叠伤上限提到 1.2 / 7 层；固定生命上限 +60/85/100 为生存忽略'] : []),
      index === 2 ? 'S2「神工意匠」两连击与充能次数已计入；卫戍特质「购买价格为 1」为非 DPS' : '',
    ].filter(Boolean),
  };
};

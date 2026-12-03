import { genericKitMechanics } from './generic.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';
import { traitMod } from './helpers.ts';

/**
 * 耶拉（char_4013_kjera，术师／驭械术师，法术普攻，tier-3）。
 *
 * 证据等级（B，客户端表）：
 * - `character_table.char_4013_kjera.trait.candidates[0].blackboard`
 *   浮游单元同目标连续命中叠伤：`init_atk_scale 0.2`、`delta_atk_scale 0.15`、
 *   `max_atk_scale 1.1`、`max_stack_cnt 6`（与卡达/至简同分支同参数）。
 * - 天赋「低眉」`character_table.talents`（E2）：攻击力 +10%；若攻击范围内有 >=2 格地面
 *   地形改为 +16%。本模型默认按 +10% 常驻，地形条件未建模。
 * - `battle_equip_table.uniequip_002_kjera`（Y）：
 *   - `attributeBlackboard.atk = 18/23/28`（frame 已加，不重复），max_hp 为生存忽略。
 *   - Stg.1/2/3 `overrideTraitDataBundle` 把叠伤上限 1.1→1.2、层数上限 6→7（stage>0 生效）。
 * - `skill_table`
 *   - S1 `skcom_atk_up[3]`：30 秒窗口攻击力 +60%（R7，generic 处理）。
 *   - S2 `skchr_kjera_2`：25 秒窗口攻击力 +40%（R7），并「浮游单元 +1」；寒冷为控制忽略。
 *
 * 建模范围：浮游单元同目标连续命中叠伤（每命中 +1 层，切换目标重置，首击 0.2）、
 * 天赋 +10% 攻击、S2 额外单元按「每击多结算 1 段」近似（每段各自叠层并 +1）。
 * 单元独立弹道/索敌频率不在引擎内，按「等于干员自身普攻」估算。
 */
export const kjera = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage } = cfg;
  const moduleOn = stage > 0;
  const type = cfg.basicAttack?.damageType ?? 'arts';

  // 浮游单元叠伤：基础 0.2 + 0.15×层，首次取 init；Y 模组把上限提到 1.2 / 7 层。
  const init = 0.2;
  const delta = 0.15;
  const maxScale = moduleOn ? 1.2 : 1.1;
  const maxStack = moduleOn ? 7 : 6;
  // 天赋「低眉」：默认 +10% 攻击（地形 +16% 未建模）。
  const talentAtkPct = 10;

  let lastTarget = -1;
  let stack = 0;

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      traitMod('atkPct', talentAtkPct, 'talent:kjera'),
    ],
    fire(ctx: BattleActions, active: boolean) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (target !== lastTarget) {
        lastTarget = target;
        stack = 0;
      }
      // S2「心随意动」浮游单元 +1：按每击多结算 1 段近似（原段 + 额外段各自叠层）。
      const extra = index === 2 && active;
      const hits = extra ? 2 : 1;
      for (let h = 0; h < hits; h++) {
        const scale = Math.min(maxScale, init + delta * stack);
        stack = Math.min(maxStack, stack + 1);
        ctx.attack(target, {
          type, scale, tag: 'attack', additional: false,
          modelId: h === 0 ? 'attack.normal' : 'kjera.s2',
        });
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `浮游单元按「同一目标连续命中叠伤」估算：${init.toFixed(2)} + ${delta.toFixed(2)}×层，上限 ${maxScale}（${maxStack} 层）；切换目标重置`,
      '浮游单元视为干员自身普攻，未单独建模单元独立攻击频率/弹道',
      '天赋「低眉」默认按攻击力 +10% 结算；攻击范围内 >=2 格地面地形改为 +16% 的条件未建模',
      ...(moduleOn ? ['Y 模组把叠伤上限提到 1.2 / 7 层；固定生命上限为生存忽略（攻击力由 frame 加）'] : []),
      index === 2
        ? 'S2「心随意动」的浮游单元 +1 按每次攻击多结算 1 段近似；寒冷概率为控制效果，未计入 DPS'
        : 'S1「攻击力强化」为常规攻击力窗口',
    ],
  };
};

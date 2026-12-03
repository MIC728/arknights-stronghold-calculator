import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, TraitContext } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 可露希尔（char_4228_closur，先锋／战术家，6★，物理攻击，baseInterval 1.0）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - 战术家特性（`character_table.trait.atk_scale 1.5`）：自身攻击援军阻挡的敌人时攻击力提升至 150%。
 *   援军（召唤物）不建模 → 默认木桩未被援军阻挡 → ×1.0（warn）。
 * - 天赋 1「精准投放」：召唤指挥中心（战术点）协助作战 —— 与援军相关，不产直接伤害（warn）。
 * - 天赋 2「极限调度」（`addOrOverrideTalentDataBundle`）：【罗德岛】干员攻击力 +4%（base）；
 *   X 模组 Stg1 4% / Stg2 6% / Stg3 8%。自视为 RI → `traitModifiers` atkPct。
 *   部署费用下限降低为非伤害（warn）。
 * - 模组 X（默认 `uniequip_002`）：固定 max_hp/atk/def 由 frame 加；无攻速。
 * - 技能：
 *   - S1「递归策略」：AUTO `unsupported`（获得费用/援军护盾，无伤害）→ 普攻照常。
 *   - S2「模型扩展」：窗口 atkPct 40/55（generic），`attack@max_target 2` → `fire` 打前 2 个目标。
 *   - S3「Q.E.D.」：窗口 `intervalAdd -0.5`（basic），每次攻击 `attack@atk_scale` 1.5(R4)/1.9(R7)；
 *     每 9 次攻击目标数 +1（`attack_trigger_cnt 9`），最多触发 6 次（`max_trigger_cnt 6`）。
 *     `fire` 计数攻击次数：`targets = min(1 + floor(attacks/9), 7)`。迟钝控制忽略。
 * - 卫戍特质（投资人层数）非伤害，忽略。
 */
export const closur = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, golden } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // 天赋 2「极限调度」atkPct：X 模组 Stg1/2/3 = 4/6/8；其余（Y/无）4。
  const talentAtkPct = moduleType === 'X' && stageN > 0 ? [4, 6, 8][stageN - 1]! : 4;

  // S3 每次攻击的 atkScale：R4 1.5 / R7 1.9。
  const s3AtkScale = golden ? 1.9 : 1.5;

  // S3 攻击计数（每 9 次增 1 目标，最多 6 次 → 目标上限 7）。
  let attackCount = 0;

  return {
    ...base,
    traitModifiers: (ctx: TraitContext): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      traitMod('atkPct', talentAtkPct, 'talent:closur'),
    ],
    fire(ctx: BattleActions, active: boolean) {
      const targets = ctx.targets;
      if (targets.length === 0) return;

      if (index === 2 && active) {
        // S2「模型扩展」：同时攻击最多 2 个目标。
        for (const target of targets.slice(0, 2)) {
          ctx.attack(target, { type: 'physical', scale: 1, tag: 'skill', additional: false, modelId: 'closur.s2' });
        }
        return;
      }
      if (index === 3 && active) {
        // S3「Q.E.D.」：攻击计数递增目标数（每 9 次 +1，最多 6 次）。
        attackCount += 1;
        // 「每攻击 9 次后 +1 目标」→ 第 10 次起才 +1（故用 attackCount-1）。
        const count = Math.min(1 + Math.floor((attackCount - 1) / 9), 7);
        for (const target of targets.slice(0, count)) {
          ctx.attack(target, { type: 'physical', scale: s3AtkScale, tag: 'skill', additional: false, modelId: 'closur.s3' });
        }
        return;
      }
      // 普攻 / S1：单段。
      const target = targets[0];
      if (target === undefined) return;
      ctx.attack(target, { type: 'physical', scale: 1, tag: 'attack', additional: false, modelId: 'attack.normal' });
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '战术家特性「攻击援军阻挡的敌人攻击力提升至 150%」援军不建模，按木桩未被阻挡 ×1.0 结算',
      '天赋 1「精准投放」（召唤指挥中心/援军）不产直接伤害，未建模',
      `天赋 2「极限调度」【罗德岛】攻击力 +${talentAtkPct}% 已计入（自身视为 RI）；部署费用下限降低为非伤害`,
      index === 1 ? 'S1「递归策略」仅获得费用/援军护盾，无伤害，按普攻结算' : '',
      index === 2 ? 'S2「模型扩展」最多 2 目标已计入（单木桩=1）；费用/援军防御/阻挡为生存/经济，未计入' : '',
      index === 3 ? 'S3「Q.E.D.」每次攻击 ×1.5/1.9，第 9/18/... 次攻击目标数 +1（最多 6 次，上限 7）；迟钝为控制，忽略' : '',
      '模组固定 max_hp/atk/def 由 frame 加，不重复；卫戍特质（投资人叠层）非伤害，未计入',
    ].filter(Boolean),
  };
};

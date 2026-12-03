import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 海沫（char_4066_highmo，近卫／收割者，普通攻击物理，tier-3）。
 *
 * 证据等级：
 * - B：`character_table.char_4066_highmo`
 *   - `trait.candidates[0].blackboard.value = 50`：无法被友方治疗、攻击造成群体伤害、
 *     每命中一个敌人回复自身 50 生命；`description` 明确「攻击造成群体伤害」→ 普攻命中范围内全部目标。
 *   - 天赋 1「收割，给养」：每命中一个敌人回复自身 18/30（E1/E2）元素损伤 —— 纯生存（元素损伤回复）。
 *   - 天赋 2「罹患，浸染」：仅【水月与深蓝之树】中攻速 +10/25、阻挡 +1 —— 本模式不生效。
 * - B：`skill_table`
 *   - S1 `skchr_highmo_1`：下次攻击攻击力提升至 120%/135%，并连续攻击两次（attack-recovery / nextAttack）。
 *   - S2 `skchr_highmo_2`：20 秒窗口攻击力 +40%/+50%，物理闪避 45%/50%，范围敌人倒下回血 —— 后两者为生存。
 * - B：`battle_equip_table.uniequip_002_highmo`（X）
 *   - `attributeBlackboard.attack_speed = 4/5/6`（引擎 frame 不处理攻速，需注入 `traitModifiers`）。
 *   - `overrideTraitDataBundle` 把收割回复 50→60，`addOrOverrideTalentDataBundle` 把元素损伤回复 30→35/40 —— 均为生存。
 *
 * 建模范围：普攻群体命中（`ctx.targets` 全覆盖）、S1 两连击、S2 攻击力窗口、X 模组固定攻速。
 * 生存类效果（自身回血/元素损伤回复/物理闪避/击杀回血）与【水月与深蓝之树】限定天赋不计入 DPS，写入 warnings。
 */
export const highmo = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, moduleAttributes } = cfg;
  // 模组固定攻速在 attributeBlackboard 里，引擎 frame 不处理，必须自行注入。
  const moduleAspd = typeof moduleAttributes?.attack_speed === 'number' ? moduleAttributes.attack_speed : 0;

  return {
    ...base,
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:highmo')] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      if (ctx.targets.length === 0) return;
      // 收割者特性「攻击造成群体伤害」：命中范围内全部目标；单木桩下等价单体。
      // S1「回首，断舍」：下次攻击攻击力提升至 atkScale，并连续攻击两次。
      const isS1 = index === 1 && active;
      const type = active ? cfg.basicSkill?.damageType ?? 'physical' : 'physical';
      const scale = isS1 ? cfg.basicSkill?.atkScale ?? 1 : 1;
      for (const target of ctx.targets) {
        ctx.attack(target, { type, scale, tag: isS1 ? 'skill' : 'attack', additional: false,
          modelId: isS1 ? 'highmo.s1' : 'attack.normal' });
        if (isS1) {
          ctx.attack(target, { type, scale, tag: 'skill', additional: false, modelId: 'highmo.s1' });
        }
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '收割者特性「攻击造成群体伤害」按命中范围内全部目标结算；单木桩下等同单体普攻',
      '天赋「收割，给养」及模组改写的元素损伤回复、收割回复生命均为生存效果，未计入 DPS',
      '天赋「罹患，浸染」（攻速 +10/25、阻挡 +1）仅【水月与深蓝之树】生效，本模式不触发',
      'S2「泡影，殆尽」的物理闪避与「范围内敌人倒下回血」为生存效果，未计入 DPS',
      '卫戍特质「休整期结束时自身售出价格 +1/+2（至多 4/8）」为经济效果，未计入 DPS',
      ...(moduleAspd
        ? [`X 模组固定攻击速度 +${moduleAspd} 已计入；固定生命上限 +160/230/300 为生存忽略`]
        : []),
    ],
  };
};

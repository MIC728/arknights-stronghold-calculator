import { genericKitMechanics } from './generic.ts';
import { strike, traitMod } from './helpers.ts';
import { ALWAYS, type TargetModifierDraft } from '../../../domain/target.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 拉普兰德（char_140_whitew，近卫／领主，普通攻击物理）tier-1 增量建模。
 *
 * 数据来源：
 * - `character_table.char_140_whitew.talents`：精神摧毁（攻击使目标特殊能力失效 1/5 秒）——纯控制。
 * - `battle_equip_table.uniequip_002_whitew`：
 *   Stg.1 `overrideTraitDataBundle`：`atk_scale 0.8`（远程攻击惩罚）/ `atk_scale_m 0.1`
 *   → **攻击附带 10% 攻击力法术伤害**；
 *   Stg.2/3 `addOrOverrideTalentDataBundle`（talentIndex 0）：`damage_scale 1.04/1.08`、
 *   `duration 6`、`weak[limit] 6` → 精神摧毁额外给目标 **4%/8% 脆弱**（持续 6 秒）。
 * - `skill_table.skchr_whitew_1/2`：S1 `atk` 0.43/0.55；S2 `atk` 0.75/0.9、伤害类型变法术、
 *   额外攻击一个目标、远程不再降攻。
 *
 * 建模范围：模板窗口加攻由 generic 的 `activeModifiers` 负责；这里补
 * - 模组额外 10% 法术附伤（每段普攻/技能各一段独立 `modelId`，`additional: true`）；
 * - S2 伤害类型转法术 + 额外一个目标；
 * - 模组 Stg.2/3 的脆弱（目标侧 `fragility`，按覆盖率 100% 近似）。
 * 远程攻击 0.8 惩罚与 S1 的物理格挡概率、精神摧毁的沉默不计入 DPS（木桩按近战、无特殊能力）。
 */
export const whitew = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, moduleAttributes } = cfg;
  const moduleOn = stage > 0;
  // 模组的固定攻速在 attributeBlackboard 里，引擎 frame 不处理，需要自己注入。
  const moduleAspd = typeof moduleAttributes?.attack_speed === 'number' ? moduleAttributes.attack_speed : 0;
  // X 模组：攻击附带 10% 攻击力的法术伤害。
  const extraArtsScale = moduleType === 'X' && moduleOn ? 0.1 : 0;
  // X 模组 Stg.2/3：精神摧毁额外给予 4%/8% 脆弱（持续 6s，攻击刷新 → 近似常驻）。
  const fragile = moduleType === 'X' && stage >= 2 ? (stage >= 3 ? 8 : 4) : 0;
  const fragileDraft: TargetModifierDraft = {
    k: 'fragility', v: fragile, name: '精神摧毁', src: 'talent:whitew.fragile', uptime: ALWAYS,
  };

  return {
    ...base,
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:whitew')] : []),
    ],
    targetModifiers: () => (fragile > 0 ? [fragileDraft] : []),
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      // S2「狼魂」：伤害类型变为法术，并额外攻击一个目标。
      if (index === 2 && active) {
        for (const tgt of ctx.targets.slice(0, 2)) {
          strike(ctx, tgt, 'arts', 1, 'skill', false, 0, 'whitew.s2');
          if (extraArtsScale > 0) {
            strike(ctx, tgt, 'arts', extraArtsScale, 'attack', true, 0, 'whitew.module.arts');
          }
        }
        return;
      }
      const type = active ? cfg.basicSkill?.damageType ?? 'physical' : 'physical';
      const scale = active ? cfg.basicSkill?.atkScale ?? 1 : 1;
      strike(ctx, target, type, scale, active ? 'skill' : 'attack', false, 0,
        active ? 'whitew.skill' : 'attack.normal');
      if (extraArtsScale > 0) {
        strike(ctx, target, 'arts', extraArtsScale, 'attack', true, 0, 'whitew.module.arts');
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '拉普兰德天赋「精神摧毁」的沉默/特殊能力失效本身不改变木桩输出；X 模组 Stg.2/3 附带的目标脆弱已在 targetModifiers 按其覆盖率 100% 近似',
      '领主特性「远程攻击攻击力降至 80%」与 S2「远程攻击不再降低攻击力」未计入：单木桩按近战（不吃 0.8 惩罚）处理',
      'S1「日晷」的物理伤害格挡概率不改变输出，未建模',
      ...(extraArtsScale > 0 ? ['X 模组「攻击附带 10% 攻击力法术伤害」按每次出手一段（普攻/技能各算）'] : []),
    ],
  };
};

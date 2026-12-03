import { genericKitMechanics } from './generic.ts';
import { strike, traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 霜叶（char_193_frostl，近卫／领主，普通攻击物理）tier-1 增量建模。
 *
 * 数据来源：
 * - `character_table.char_193_frostl.talents`：掩护打击——攻击范围扩大，但攻击间隔略微增大。
 *   E2 blackboard `base_attack_time 0.15` → 进 `intervalAdd`（增量秒数，不是面板基数）。
 * - `battle_equip_table.uniequip_002_frostl`：
 *   `overrideTraitDataBundle`：`atk_scale 0.8` / `atk_scale_m 0.1` → 攻击附带 10% 攻击力法术伤害；
 *   Stg.2/3 `addOrOverrideTalentDataBundle`：额外 15%/25% 概率造成寒冷（纯控制）。
 * - `skill_table.skchr_frostl_1/2`：S1 下次攻击 `atk_scale` 1.2/1.35 物理（减速非 DPS）；
 *   S2 攻击速度 +20/35（减速/束缚非 DPS）。
 *
 * 建模范围：E2 天赋的 +0.15 秒攻击间隔、模组 10% 法术附伤；S1/S2 的倍率与攻速由 generic 负责。
 * 减速、束缚、寒冷概率与远程 0.8 惩罚不计入 DPS。
 */
export const frostl = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { stage, moduleType, talents } = cfg;
  const t = talents ?? {};
  // 天赋「掩护打击」：攻击间隔 +0.15 秒（E2 才解锁）。
  const intervalAdd = t.base_attack_time ?? 0;
  // X 模组：攻击附带 10% 攻击力的法术伤害。
  const extraArtsScale = moduleType === 'X' && stage > 0 ? 0.1 : 0;

  return {
    ...base,
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(intervalAdd ? [traitMod('intervalAdd', intervalAdd, 'talent:frostl')] : []),
    ],
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      const scale = active ? cfg.basicSkill?.atkScale ?? 1 : 1;
      strike(ctx, target, 'physical', scale, active ? 'skill' : 'attack', false, 0,
        active ? 'frostl.skill' : 'attack.normal');
      if (extraArtsScale > 0) {
        strike(ctx, target, 'arts', extraArtsScale, 'attack', true, 0, 'frostl.module.arts');
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋「掩护打击」的 +0.15 秒攻击间隔已按 intervalAdd 计入；攻击范围扩大本身不影响单木桩 DPS',
      'S1/S2 的减速、束缚、寒冷概率与领主特性「远程攻击攻击力降至 80%」不改变自身输出，未建模（木桩按近战处理）',
      ...(extraArtsScale > 0 ? ['X 模组「攻击附带 10% 攻击力法术伤害」按每次出手一段（普攻/技能各算）'] : []),
    ],
  };
};

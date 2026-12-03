import { genericKitMechanics } from './generic.ts';
import { mod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 泡泡（char_381_bubble，重装／守护者，tier-2）。
 *
 * DPS 机制：
 * - **S2「挨打」反伤**：技能期间停止攻击、防御 +65%/+85%，每次受到攻击时对攻击者
 *   造成相当于**泡泡当前防御力** 40% 的物理伤害（`atk_scale` = 0.4）。
 *   引擎用 `onHitBy`（scenario `hit-by` 事件）实现，伤害基数取 `ctx.selfDef`，
 *   所以本文件把 S2 的 `def` 也接进 `activeModifiers`（`defPct`）；该反伤是独立
 *   伤害源 `bubble.s2.reflect`，用 `flat` 表达「按防御力结算」而不是按攻击力。
 *
 * 非 DPS / 生存向：
 * - S1「防御力强化·β型」只加防御；
 * - 天赋「尖刺甲」敌人攻击泡泡后攻击力 -5%/-8%（模组 Stg.2/3 -10%/-12%），
 *   是降低敌方输出，不改变泡泡自身 DPS；
 * - X 模组「泡泡闪光必杀剑」固定 max_hp/def，特性「阻挡敌人时防御力+20%」；
 * - 嘲讽（`taunt_level`）为仇恨控制。
 *
 * 证据：`character_table.char_381_bubble`（baseAttackTime 1.2，天赋 `atk` -0.05/-0.08、
 * `duration` 5）；`skill_table.skchr_bubble_2`（`def` 0.65/0.85、`taunt_level` 1、
 * `atk_scale` 0.4）；`battle_equip_table.uniequip_002_bubble`（特性 `def` 0.2、
 * Stg.2/3 天赋 `atk` -0.1/-0.12）。
 */
export const bubble = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const s2 = cfg.index === 2;
  const defPct = s2 ? (cfg.effects.def ?? 0) * 100 : 0;
  const reflectScale = cfg.effects.atk_scale ?? 0.4;
  let activeNow = false;
  return {
    ...base,
    activeModifiers: (casts) => [
      ...(base.activeModifiers?.(casts) ?? []),
      ...(defPct ? [mod('defPct', defPct)] : []),
    ],
    update(ctx, active, dt) {
      activeNow = active;
      base.update?.(ctx, active, dt);
    },
    onHitBy(ctx, target) {
      if (!s2 || !activeNow) return;
      ctx.attack(target, {
        type: 'physical', scale: 0, flat: ctx.selfDef * reflectScale,
        tag: 'skill', additional: true, modelId: 'bubble.s2.reflect',
      });
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '泡泡 S1「防御力强化·β型」防御+35%/+50% 为生存向，不改变攻击，DPS 仅来自物理普攻',
      'S2「挨打」停止攻击、防御+65%/+85% 与嘲讽为生存/控制向；反伤按当前防御力 40% 结算，仅在提供 hit-by 事件时产生伤害（modelId bubble.s2.reflect）',
      '天赋「尖刺甲」使攻击者攻击力-5%/-8%（模组 Stg.2/3 -10%/-12%）降低敌方输出，不计入泡泡自身 DPS；X 模组「阻挡敌人时防御力+20%」同样为生存向',
      '卫戍特质「开启技能时使已激活的【萨尔贡】【坚守】层数+2/+4」为盟约叠层，不直接产生伤害',
    ],
  };
};

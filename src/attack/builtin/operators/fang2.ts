import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 历阵锐枪芬（char_1036_fang2，先锋／冲锋手，普通攻击物理，tier-3）。
 *
 * 证据等级：
 * - B：`character_table.char_1036_fang2`
 *   - 天赋「轻装上阵」：初次部署费用 -3、撤退后下一名干员费用 -1 —— 纯经济，不计 DPS。
 *   - 卫戍特质（被击倒时召唤卡西米尔干员 / 减再部署）—— 经济/生存，忽略。
 * - B：`skill_table`
 *   - S1 `skchr_fang2_1`（AUTO，下次攻击）：`atk_scale 1.5`、`cnt 2`（可充能 2 次）、
 *     击败回费 1 —— 下次攻击变为 1.5 倍二连击；回费为经济。
 *   - S2 `skchr_fang2_2`（PASSIVE）：`atk 0.95`、`def 0.3`、`block_cnt 1`，
 *     「同时攻击阻挡的所有敌人」—— 常驻攻击力 +95%，其余防御/阻挡/群体为近似。
 * - B：`battle_equip_table.uniequip_002_fang2`（X）
 *   - `attributeBlackboard.atk 40/55/65`（frame 自动加）、`attack_speed 3/4/5`（引擎 frame 不处理，需注入）。
 *   - `addOrOverrideTalentDataBundle` 只改写撤退回费倍率 —— 经济，忽略。
 *
 * 建模范围：普攻单体；S1 下次攻击 2 段 ×1.5（`attackSkill` + `chargeCount:2`）；
 * S2 常驻 `atkPct 95` + 群体（`ctx.targets`）；X 模组固定攻速 `traitMod('aspd')`。
 * 防御、阻挡、群攻的“仅阻挡目标”口径、经济特质均不计入或按全体近似，写入 warnings。
 */
export const fang2 = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, moduleAttributes } = cfg;
  // 模组固定攻速在 attributeBlackboard 里，引擎 frame 不处理，必须自行注入。
  const moduleAspd = typeof moduleAttributes?.attack_speed === 'number' ? moduleAttributes.attack_speed : 0;
  // S1 二连击每段倍率（skill_table.skchr_fang2_1.blackboard.atk_scale）。
  const s1Scale = cfg.basicSkill?.atkScale ?? 1.5;
  // S2 常驻攻击力百分比（skill_table.skchr_fang2_2.blackboard.atk = 0.95）。
  const s2AtkPct = 95;

  return {
    ...base,
    // S1：AUTO 下次攻击技能，可充能 2 次（本轮按 `attackSkill` 触发、不额外模拟充能层数）。
    ...(index === 1 ? { attackSkill: true, chargeCount: 2 } : {}),
    // S2 为 PASSIVE，不需要主动施放（攻击力走 traitModifiers）。
    ...(index === 2 ? { canCast: false } : {}),
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:fang2')] : []),
      ...(index === 2 ? [traitMod('atkPct', s2AtkPct, 'skill:fang2.s2')] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      if (ctx.targets.length === 0) return;
      if (index === 1 && active) {
        // S1「贯敌刺枪」：下一次攻击变为 1.5 倍二连击（每段各结算一次）。
        for (const target of ctx.targets) {
          ctx.attack(target, { type: 'physical', scale: s1Scale, tag: 'skill', additional: false, modelId: 'fang2.s1' });
          ctx.attack(target, { type: 'physical', scale: s1Scale, tag: 'skill', additional: false, modelId: 'fang2.s1' });
        }
        return;
      }
      if (index === 2) {
        // S2「执守阵线」：同时攻击阻挡的所有敌人；单木桩即单体，按 ctx.targets 全量结算。
        for (const target of ctx.targets) {
          ctx.attack(target, { type: 'physical', scale: 1, tag: active ? 'skill' : 'attack', additional: false, modelId: 'attack.normal' });
        }
        return;
      }
      // 常态普攻：单体物理倍率 1。
      ctx.attack(ctx.targets[0]!, { type: 'physical', scale: 1, tag: 'attack', additional: false, modelId: 'attack.normal' });
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      'S1「贯敌刺枪」按下一次攻击 1.5 倍二连击结算；2 层充能按引擎单次触发近似，击败回费为经济效果未计入',
      'S2「执守阵线」攻击力 +95% 常驻计入；防御力 +30%、阻挡 +1 与「仅阻挡目标」的群攻口径为近似（按全部目标结算）',
      '天赋「轻装上阵」（部署费 -3 / 撤退减费）与卫戍特质为经济效果，未计入 DPS',
      ...(moduleAspd
        ? [`X 模组固定攻击速度 +${moduleAspd} 已计入；固定攻击力由 frame 处理，撤退回费倍率忽略`]
        : []),
    ],
  };
};
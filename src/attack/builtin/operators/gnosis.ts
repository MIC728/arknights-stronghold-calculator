import { genericKitMechanics } from './generic.ts';
import { ALWAYS, type TargetModifierDraft } from '../../../domain/target.ts';
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, TraitContext } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 灵知（char_206_gnosis，辅助／削弱者，6★，法术攻击，baseInterval 1.6）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - 天赋 1「坚冰」（A 级 `gnosis_t_1[weak]`：FROZEN → fail → COLD）：攻击造成 1s 寒冷；范围内寒冷敌人受到脆弱。
 *   **脆弱取「寒冷」档 `damage_scale_cold`（不是冻结档 `damage_scale_freeze`）；用户要求默认全程覆盖。**
 *   cold 值：无 / Y / A = 1.25；X 模组（默认 `uniequip_002`）Stg1 1.25 / Stg2 1.28 / Stg3 1.3。
 *   `targetModifiers` 输出 `fragility v=(coldScale-1)*100`，`uptime: ALWAYS`。施加寒冷为控制（warn）。
 * - 天赋 2「殊途同归」：部署 10s 后【谢拉格】干员抵抗 + atk。自视为 Kjerag → Y 模组 Stg2/3 时
 *   `traitModifiers` atkPct 10/15（假设已过 10s）；抵抗为生存（warn）。
 * - 模组：
 *     X（默认）：固定 max_hp/atk/def 由 frame 加；trait 虚弱（10% atk down 2s，warn）。
 *     Y：固定 max_hp/atk；天赋 2 atk +10/15%。
 *     A（ISW）：忽略（warn）。
 * - 技能：
 *     S1「高速思考」：nextAttack 连续两次，每段 atkScale 1.35/1.5 法术 → `attackSkill:true`，fire 2 段。
 *     S2「零度爆发」：instant AoE 法术 atkScale 1.3/1.6 + 寒冷 → `instant:true`，`start` 对 `ctx.targets` 1 段。
 *     S3「失温症」：窗口 aspd +120/122（basic），最多 2 目标；冻结延长至结束；结束时对冻结敌人
 *       atkScale 3.0/4.0 法术。默认无冻结源 → 结束伤害 0（warn，不假设冻结）。
 * - 卫戍特质（谢拉格刷新）非伤害，忽略。
 */
export const gnosis = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, golden } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // 天赋 1 寒冷档脆弱倍率：X Stg1/2/3 = 1.25/1.28/1.30；无/Y/A = 1.25。
  const coldScale = moduleType === 'X' && stageN > 0 ? [1.25, 1.28, 1.3][stageN - 1]! : 1.25;
  const fragility: TargetModifierDraft = {
    k: 'fragility',
    v: (coldScale - 1) * 100,
    name: '坚冰',
    src: 'talent:gnosis.cold',
    uptime: ALWAYS,
  };

  // 天赋 2 攻击力加成（Y Stg2/3）：自视为 Kjerag，假设已过 10s。
  const talent2AtkPct = moduleType === 'Y' && stageN >= 2 ? [10, 15][stageN - 2]! : 0;

  // S1 每段 atkScale：R4 1.35 / R7 1.5。
  const s1AtkScale = golden ? 1.5 : 1.35;
  // S2 每段 atkScale：R4 1.3 / R7 1.6。
  const s2AtkScale = golden ? 1.6 : 1.3;

  return {
    ...base,
    ...(index === 1 ? { attackSkill: true } : {}),
    // kit 为 unsupported → generic 返回 canCast:false；instant 技能须显式放开施放。
    ...(index === 2 ? { instant: true, canCast: true } : {}),
    // Y 模组 overrideTrait：攻击范围内存在精英/领袖敌人时技力自然恢复 +0.25/秒。
    ...(moduleType === 'Y' && stageN > 0
      ? { spRecoveryPerSecond: (ctx: BattleActions) => (ctx.eliteTarget ? 0.25 : 0) }
      : {}),
    traitModifiers: (ctx: TraitContext): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(talent2AtkPct ? [traitMod('atkPct', talent2AtkPct, 'talent:gnosis')] : []),
    ],
    // 坚冰脆弱：默认全程覆盖（寒冷档，不是冻结档）。
    targetModifiers: () => [fragility],
    start(ctx) {
      // S2：立即对范围内所有敌人造成 atkScale 法术伤害。
      if (index === 2) {
        for (const target of ctx.targets) {
          ctx.attack(target, { type: 'arts', scale: s2AtkScale, tag: 'skill', additional: false, modelId: 'gnosis.s2' });
        }
      }
    },
    fire(ctx, active) {
      const targets = ctx.targets;
      if (index === 1 && active) {
        // S1：连续攻击两次（attackSkill 强化下一击）。
        const target = targets[0];
        if (target === undefined) return;
        ctx.attack(target, { type: 'arts', scale: s1AtkScale, tag: 'skill', additional: false, modelId: 'gnosis.s1' });
        ctx.attack(target, { type: 'arts', scale: s1AtkScale, tag: 'skill', additional: false, modelId: 'gnosis.s1' });
        return;
      }
      // 普攻 / S3：攻击最多 2 个目标（单桩 1）。
      for (const target of targets.slice(0, index === 3 ? 2 : 1)) {
        ctx.attack(target, { type: 'arts', scale: 1, tag: 'attack', additional: false, modelId: 'attack.normal' });
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋 1「坚冰」脆弱取「寒冷」档 ×${coldScale.toFixed(2)}（+${((coldScale - 1) * 100).toFixed(0)}%），默认全程覆盖；冻结档 ×2 仅冻结状态生效，未用`,
      '坚冰「攻击造成寒冷」为控制效果，未计入 DPS',
      talent2AtkPct
        ? `天赋 2「殊途同归」Y 模组 Stg${stageN} 攻击力 +${talent2AtkPct}%（自视为谢拉格，假设部署已满 10s）；抵抗效果忽略`
        : '天赋 2「殊途同归」仅 Y 模组 Stg2/3 提供攻击力加成；抗性提升为生存效果，未计入',
      index === 1 ? 'S1「高速思考」连续攻击两次（各 atkScale 法术）' : '',
      index === 2 ? 'S2「零度爆发」对范围内所有敌人造成 atkScale 法术伤害并施加寒冷（寒冷控制忽略）' : '',
      index === 3 ? 'S3「失温症」aspd +120/122、最多 2 目标；结束时对冻结敌人 atkScale 3/4 法术 —— 默认无冻结源按 0 结算' : '',
      moduleType === 'X' && stageN > 0 ? 'X 模组 trait 虚弱（10% 攻击力下降 2s）为控制/减益，未计入' : '',
      moduleType === 'Y' && stageN > 0
        ? 'Y 模组「攻击范围内存在精英或领袖敌人时技力自然恢复 +0.25/秒」按 ctx.eliteTarget 判定（默认普通木桩为 0）'
        : '',
      moduleType === 'A' ? 'A 模组为集成战略限定，天赋额外效果（寒冷/冻结 DOT 等）忽略' : '',
      '模组固定 max_hp/atk/def 由 frame 加，不重复；卫戍特质（谢拉格刷新）非伤害，未计入',
    ].filter(Boolean),
  };
};

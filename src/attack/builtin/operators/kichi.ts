import { genericKitMechanics } from './generic.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';
import { mod } from './helpers.ts';

/**
 * 吉星（char_4203_kichi，狙击／散射手，物理普攻，tier-3）。
 *
 * 证据等级（B，客户端表）：
 * - `character_table.char_4203_kichi.trait.candidates[0].blackboard`：`atk_scale 1.5`
 *   （对自己前方一横排的敌人攻击力提升至 150%）。
 * - 天赋「好运连击」：每击倒一种敌人伤害 +6%，最多 3 层——依赖击杀，无法稳定建模，忽略。
 * - `battle_equip_table.uniequip_002_kichi`（X）：
 *   - `attributeBlackboard.atk = 37/42/52`（frame 已加，不重复），max_hp 为生存忽略。
 *   - Stg.1/2/3 `overrideTraitDataBundle` 把 `atk_scale` 1.5→1.6（stage>0 且 moduleType==='X'）。
 * - `skill_table`
 *   - S1 `skchr_kichi_1`：36 秒窗口，攻击间隔 +0.5s（kit 已给 intervalAdd），
 *     每次攻击后攻击力 +20%，最多 4 层（+80%）。
 *   - S2 `skchr_kichi_2`：30 秒窗口，攻击力 +60%、攻击间隔 +0.7s（kit 已给，generic 处理）；
 *     停顿/束缚/晕眩为控制，忽略。
 *
 * 建模范围：散射手前方一横排 ×1.5/×1.6（单木桩按「位于正前方一横排」处理）、
 * S1 攻击后叠攻（反映此前累计层数）、S2 窗口值。
 */
export const kichi = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType } = cfg;
  const type = cfg.basicAttack?.damageType ?? 'physical';

  // 散射手特性：默认 150%，X 模组 stage>0 改为 160%。
  const traitScale = stage > 0 && moduleType === 'X' ? 1.6 : 1.5;
  const s1StackPct = 20;
  const s1MaxStack = 4;

  // S1「欢迎您来」攻击后叠攻计数：开技清零，每次攻击后 +1（封顶 4）。
  // stats 在 fire 前求值，因此 activeModifiers 反映的是此前累计层数，符合「攻击后叠加」。
  let s1Stacks = 0;

  return {
    ...base,
    start() {
      s1Stacks = 0;
    },
    skillFinished() {
      s1Stacks = 0;
    },
    activeModifiers: (casts: number): readonly Modifier[] => {
      const mods: Modifier[] = [...(base.activeModifiers?.(casts) ?? [])];
      if (index === 1) {
        mods.push(mod('atkPct', Math.min(s1MaxStack, s1Stacks) * s1StackPct));
      }
      return mods;
    },
    fire(ctx: BattleActions, active: boolean) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      ctx.attack(target, {
        type, scale: traitScale, tag: active ? 'skill' : 'attack', additional: false,
        modelId: 'attack.normal',
      });
      if (index === 1 && active) s1Stacks = Math.min(s1MaxStack, s1Stacks + 1);
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `散射手特性按「目标位于正前方一横排」处理，攻击力 ×${traitScale}${moduleType === 'X' && stage > 0 ? '（X 模组 160%）' : '（基础 150%）'}`,
      '天赋「好运连击」（每击倒一种敌人伤害 +6%，最多 3 层）依赖击杀、无法稳定建模，未计入',
      index === 1
        ? `S1「欢迎您来」每次攻击后攻击力 +${s1StackPct}%（最多 ${s1MaxStack} 层，+${s1StackPct * s1MaxStack}%）已计入，反映此前累计层数`
        : 'S2「吉星高照」的攻击力 +60% 与攻击间隔 +0.7s 由技能窗口结算；停顿/束缚/晕眩为控制忽略',
      '卫戍生存/控制特质忽略',
    ],
  };
};

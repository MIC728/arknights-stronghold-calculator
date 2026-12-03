import { genericKitMechanics } from './generic.ts';
import { mod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 卡涅利安（char_426_billro，术师／阵法术师，tier-3，法术攻击）。
 *
 * 证据等级（B 级表）：
 * - kit `basicAttack.attacksWhenInactive = false` / `attacksWhenActive = true`：
 *   特性「通常时不攻击，技能开启时攻击」→ generic `canAttack(active)` 已保证
 *   「通常时不攻击、技能期间攻击」。技能期间攻击为**群体法术伤害**（X 模组 overrideTrait
 *   「技能开启时……攻击造成群体法术伤害」亦一致）→ `fire` 覆盖 `ctx.targets` 全部目标。
 * - 天赋「生命之餐」（`character_table.talents[0]`）：开技能回血（40%/蓄力 80%）—— 纯生存。
 * - 天赋「蓄势待发」（`talents[1]`）：技力超上限时自然回复 +0.6/秒 —— 只影响回技，不产伤害。
 * - S1「沙暴守卫」（`skchr_billro_1`）：17s，atk +40%（kit window 处理）；防御 +70% 忽略。
 * - S2「沙缚镣锁」（`skchr_billro_2`）：25s，攻击间隔 -0.8（kit window 处理）；
 *   蓄力额外攻击力 +15% 为条件效果、未进 kit → 按**未蓄力**建模，不加 atk。
 * - S3「食噬之印」（`skchr_billro_3`）：21s，kit window 无 atkPct；描述「攻击力逐渐增至 +200%」
 *   → 用线性递增均值 **+100%** 近似（`activeModifiers` atkPct 100）。蓄力叠层受伤提升忽略。
 * - X 模组（`uniequip_002_billro`）：固定 max_hp +200/atk +66（frame 加，不重复）；
 *   overrideTrait 的群体法术与技能期攻击一致，无需额外处理。
 * - Y 模组（`uniequip_003_billro`）：固定 atk +65/def +30（frame 加）；hidden `damage_scale 0.03 × 5`
 *   为蓄力受伤提升，忽略。
 */
export const billro = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index } = cfg;
  const type = cfg.basicAttack?.damageType ?? 'arts';
  const scale = cfg.basicSkill?.atkScale ?? 1;

  return {
    ...base,
    activeModifiers: (casts: number): readonly Modifier[] => [
      ...(base.activeModifiers?.(casts) ?? []),
      // S3「食噬之印」攻击力逐渐增至 +200%：按线性递增均值 +100% 近似。
      ...(index === 3 ? [mod('atkPct', 100)] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      if (ctx.targets.length === 0) return;
      // 阵法术师技能期间攻击为群体法术伤害：命中范围全部目标；单木桩=单体。
      for (const target of ctx.targets) {
        ctx.attack(target, { type, scale, tag: active ? 'skill' : 'attack', additional: false,
          modelId: 'attack.normal' });
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '阵法术师特性「通常时不攻击、技能开启时攻击」由 canAttack(active) 保证，技能期间攻击按群体法术伤害结算（单木桩=单体）',
      '天赋「生命之餐」（开技能回血）与「蓄势待发」（超上限回技加速）不产伤害，未计入 DPS',
      index === 2
        ? 'S2「沙缚镣锁」仅建模攻击间隔 -0.8；蓄力额外攻击力 +15%（条件效果，未在 kit）未计入，按未蓄力结算'
        : index === 3
          ? 'S3「食噬之印」攻击力逐渐增至 +200%，按线性递增均值 +100% 近似；蓄力叠层「受伤提升」忽略'
          : index === 1
            ? 'S1「沙暴守卫」攻击力 +40% 已由技能窗口计入；防御力 +70% 为生存忽略'
            : '未建模技能',
      'X 模组固定 max_hp/atk、Y 模组固定 atk/def 由 frame 加，不重复；Y 模组蓄力受伤提升（damage_scale 0.03×5）忽略',
      '防御/法抗/生命/控制与卫戍特质（获得迅捷作战粮）不计入 DPS',
    ],
  };
};

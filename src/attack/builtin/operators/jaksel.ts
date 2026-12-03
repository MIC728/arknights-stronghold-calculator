import { genericKitMechanics } from './generic.ts';
import { strike } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 杰克（char_347_jaksel，近卫／斗士，普通攻击物理）tier-1 增量建模。
 *
 * 数据来源：
 * - 卫戍特质：`<战斗中>造成的伤害变为弱点伤害（根据敌人防御与法术抗性变换伤害类型）`
 *   → `weaknessAll: true`（引擎对全部命中做物理/法术选型）。
 * - `character_table.char_347_jaksel.talents`：极速闪避——物理闪避 15%/30%，
 *   闪避成功后攻击速度 +6/+12（持续 5 秒，不可叠加）。依赖受击与闪避判定，未计入 DPS。
 * - `battle_equip_table.uniequip_002_jaksel`：各档位只改写物理闪避概率（15%/35%/37%）——纯生存。
 * - `skill_table.skchr_jaksel_1/2`：S1 下次攻击 `atk_scale` 1.8/2.1；
 *   S2「全神贯注！」停止攻击，额外物理闪避 50%/60%；闪避成功后立即反击 `attack@atk_scale`
 *   1.35/1.5，反击频率不小于 `base_attack_time`（0.8/0.6 秒）。
 *
 * 建模范围：弱点伤害、S1 倍率（generic nextAttack 已验证）、S2 受击反击（`onHitBy`，按综合闪避
 * 概率折算期望，`base_attack_time` 节流）。闪避攻速 buff 与模组闪避概率不改变输出。
 */
export const jaksel = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, effects: e, talents } = cfg;
  const t = talents ?? {};
  // S2：额外闪避 + 天赋闪避按独立事件合成，作为「每次受击触发反击」的期望权重。
  const extraEvade = e['jaksel_skill_2[evade].prob'] ?? 0;
  const talentEvade = t.prob ?? 0;
  const counterWeight = Math.min(1, 1 - (1 - extraEvade) * (1 - talentEvade));
  const counterScale = e['attack@atk_scale'] ?? 1;
  // 「反击频率不小于 base_attack_time」：两次反击的最小间隔。
  const counterGap = e.base_attack_time ?? 0.6;
  let activeNow = false;
  let nextCounter = -Infinity;

  return {
    ...base,
    weaknessAll: true,
    update(ctx: BattleActions, active: boolean, dt: number) {
      activeNow = active;
      base.update?.(ctx, active, dt);
    },
    onHitBy(ctx: BattleActions, target: number) {
      // S2：技能期间停下普攻，靠受击闪避反击。
      if (index !== 2 || !activeNow) return;
      if (ctx.time + 1e-8 < nextCounter) return;
      nextCounter = ctx.time + counterGap;
      ctx.attack(target, {
        type: 'physical', scale: counterScale, tag: 'skill', additional: false,
        modelId: 'jaksel.s2.counter',
        ...(counterWeight > 0 && counterWeight < 1 ? { expectation: { weight: counterWeight } } : {}),
      });
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '卫戍特质「造成的伤害变为弱点伤害」已通过 weaknessAll 作用于全部命中（普攻/S1/S2 反击）',
      '天赋「极速闪避」闪避成功后的攻击速度 +6/+12 需要受击事件与闪避判定，未计入（默认无 hit-by 事件）',
      'X 模组仅改写物理闪避概率（15%/35%/37%），不改变输出，未单独建模',
      ...(index === 2
        ? ['S2「全神贯注！」反击只在提供 hit-by 事件时结算；反击按每次受击、综合闪避概率（额外 50%/60% 与天赋 15%/30% 独立合成）折算期望，并用 base_attack_time 节流（推断）']
        : []),
    ],
  };
};

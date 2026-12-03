import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { strike } from './helpers.ts';

/**
 * 雪猎（char_4211_snhunt，狙击／猎手，「规程·序列Ⅰ」）。
 *
 * 数据来源（A 级客户端，`trace_operator.py char_4211_snhunt`）：
 * - **特性**「攻击时需要消耗子弹且攻击力提升至 120%」：常态攻击能力 `_atkScaleKey: atk_scale`，
 *   `character_table.trait` 的 `atk_scale = 1.2` → 普攻倍率 1.2。
 * - **天赋「裂云一击」**（`char_4211_snhunt.ab/-8963850864112082827`）：
 *   `AdvancedApplyDamage` 为 `_damageType: PHYSICAL` / `_atkScaleVar: atk_scale` /
 *   `_baseOnHostAtk: false` / `_attackType: NORMAL` / `_forceUseProjectileCachedAtk: false`。
 *   即伤害取 **卡面白值**（不吃技能/战中攻击力加成），`_attackType NORMAL` → 可触发奥术附伤；
 *   命中后 `snhunt_t[try_cold]` 挂 `cold` 秒寒冷（E2 = 3 秒）。
 * - **S1「强力击·β型」**：`INCREASE_WHEN_ATTACK`，强化下一击的攻击力至 `atk_scale`（替换特性的 120%）。
 * - **S2「风雪连弩」**：`MANUAL` / 瞬时，攻击能力 `9135489955668255858` 为
 *   `_additionalTimes: 1`（两连击）+ `projectile_chr_snhunt_02`；buff `snhunt_2[atk_up]` 对
 *   静止（或非 `NONE/TRAP` 职业）目标用 `atk_scale_2`，移动目标用 `atk_scale_1`。
 *
 * 未建模：猎手特性的**子弹消耗与装填节奏**（`snhunt_attack[set_reload_*]` / `snhunt_tr_*` 状态机）。
 * 装填间隔不在可读配置里，按「持续有弹、持续攻击」估算，不扣装填停攻时间，写入 warnings。
 */
export function snhunt({ index, effects: e, talents, stage }: OperatorConfig): OperatorMechanics {
  const talent = talents ?? {};
  // 特性常驻普攻倍率（character_table.trait.blackboard.atk_scale）。
  const normalScale = 1.2;
  // 天赋 atk_scale：普通取 E1 档，精锐取 E2 档；模组 Stg.2/3 的
  // `addOrOverrideTalentDataBundle` 把裂云兽倍率改写为 195%/205%（0 潜）。
  const talentScale = stage >= 3 ? 2.05 : stage === 2 ? 1.95 : talent.atk_scale ?? 0;
  const talentCold = talent.cold ?? 0;

  /** 天赋裂云兽：卡面白值 × atk_scale 的物理伤害 + 寒冷。 */
  const riftBeast = (ctx: BattleActions, target: number) => {
    if (talentScale <= 0) return;
    strike(ctx, target, 'physical', talentScale, 'skill', false, 0, 'talent:snhunt', ctx.cardAtk());
    if (talentCold > 0) ctx.cold(target, talentCold);
  };

  return {
    // S1 是攻击回复型「下一击强化」，S2 是瞬时充能技能。
    ...(index === 1 ? { attackSkill: true } : {}),
    ...(index === 2 ? { instant: true, chargeCount: e.ct ?? 1 } : {}),
    canAttack: () => true,
    start(ctx) {
      // S2：立即使用特殊子弹发动两连击，随后天赋派出裂云兽。
      if (index !== 2) return;
      const target = ctx.targets[0];
      if (target === undefined) return;
      // 木桩静止，`snhunt_2[atk_up]` 走 atk_scale_2；移动目标才用 atk_scale_1。
      const perHit = e.atk_scale_2 ?? e.atk_scale_1 ?? 1;
      strike(ctx, target, 'physical', perHit, 'skill', false, 0, 'snhunt.s2');
      strike(ctx, target, 'physical', perHit, 'skill', false, 0, 'snhunt.s2');
      riftBeast(ctx, target);
    },
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 1 && active) {
        // S1 强化下一击：倍率替换特性的 120%（技能描述「提高至」）。
        strike(ctx, target, 'physical', e.atk_scale ?? normalScale, 'skill', false, 0, 'snhunt.s1');
        riftBeast(ctx, target);
      } else {
        strike(ctx, target, 'physical', normalScale, 'attack', false, 0, 'attack.normal');
      }
    },
    warnings: () => [
      '雪猎的猎手特性（攻击消耗子弹、不攻击时装填）未建模：按持续有弹、持续攻击估算，未扣装填停攻时间',
      '雪猎的「获得时【谢拉格】【精准】层数+4/+8」未计入，盟约层数请直接按含该加成的值填写',
      ...(index === 2
        ? ['风雪连弩按静止目标取 atk_scale_2（对移动目标为 atk_scale_1）；木桩按静止处理']
        : []),
    ],
  };
}

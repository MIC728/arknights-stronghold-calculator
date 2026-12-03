import { genericKitMechanics } from './generic.ts';
import { mod, traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics, TraitContext } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 远牙（char_430_fartth，狙击／远射手，6★，物理攻击，baseInterval 2.7）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - 远射手目标优先级（射程内最远敌人优先）不改变 DPS，忽略（warn）。
 * - 天赋 1「凝神」（A 级 `fartth_t_1` = `ATK MULTIPLIER`）：最近 delay 秒未受伤害时攻击力提升。
 *   按「假设未受伤害」常驻结算（potential=0，L1 未升级）：
 *     无模组/Y：+15%；X 模组：Stg1=15（未改写）/+20（Stg2）/+22（Stg3）。
 *     18% 是潜力 4 的档位，potential 恒 0 不实现。
 *   模组 Y 另给攻速：Stg1 无改写、Stg2 +4、Stg3 +7（A 级 `fartth_e_talent[atk_speed]` = ATTACK_SPEED ADDITION）。
 *   受击会中断 → warn。
 * - 天赋 2「屏息」（A 级 `fartth_t_2` = `SetIgnoreMissFlag PHYSICAL`）：技能期间攻击无视物理闪避 → 生存/命中，
 *   目标侧无闪避建模 → 忽略（warn）。
 * - 模组：
 *     X（默认，`uniequip_002`）：固定 atk 由 frame 加；`attack_speed +5/6/7` 注入；
 *       trait `DamageScaleBaseOnDistance`（`fartth_e_trait`）→ 按最远距离 `damageMult ×1.15`（假设满距离，warn）。
 *     Y（`uniequip_003`）：固定 max_hp/atk 由 frame 加；天赋 1 攻速 0/4/7；trait 给「未击倒时 +1 技力」（回技，warn）。
 * - 技能（basic 已带）：
 *     S1「迅捷打击·γ型」：窗口 atkPct 27/34、aspd 25/35（generic）。
 *     S2「同盟支援」：窗口 aspd 75/90（generic）；可打范围外被阻挡敌人 → 站位/目标，忽略（warn）。
 *     S3「光羽箭」：窗口 atkPct 80/100；攻击原本范围外目标时伤害 ×1.25（R4）/×1.3（R7）
 *       （A 级 `fartth_s_3[damagescale]` = `DamageScale`）→ 假设目标在范围外，`activeModifiers` 加 `damageMult` 1.25/1.3。
 *   注意：`fold.ts` 按倍率累乘 `damageMult`，所有 `v` 必须是倍率。
 * - 卫戍特质「攻击范围内击倒敌人使再部署时间 -3s」按用户要求忽略（warn）。
 */
export const fartth = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, golden } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // 天赋 1「凝神」atkPct（假设未受伤害；potential=0，L1 未升级）。
  // X：Stg1=15（未改写）、Stg2=20、Stg3=22；Y/无=15（18 是潜4，不实现）。
  const talentAtk = moduleType === 'X' && stageN > 0
    ? [15, 20, 22][stageN - 1]!
    : 15;

  // 天赋 1 的攻速加成（仅 Y 模组提供，Stg1 无改写）。
  const talentAspd = moduleType === 'Y' && stageN > 0 ? [0, 4, 7][stageN - 1]! : 0;
  // X 模组固定攻速（attributeBlackboard.attack_speed），frame 不处理 → 注入。
  const moduleAspd = moduleType === 'X' && stageN > 0 ? [5, 6, 7][stageN - 1]! : 0;

  // X 模组 trait「攻击越远伤害越高」最高 ×1.15 → damageMult（假设满距离）。
  // 注意 fold.ts 的 damageMult 按倍率累乘，m.v 必须是 1.15 而不是 0.15。
  const distanceMult = moduleType === 'X' && stageN > 0 ? 1.15 : 1;

  // S3 攻击范围外目标伤害倍率：R4 ×1.25 / R7 ×1.30（damageMult 采用倍率）。
  const s3DamageMult = golden ? 1.3 : 1.25;

  return {
    ...base,
    traitModifiers: (ctx: TraitContext): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      traitMod('atkPct', talentAtk, 'talent:fartth'),
      ...(talentAspd ? [traitMod('aspd', talentAspd, 'talent:fartth')] : []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:fartth')] : []),
      ...(distanceMult !== 1 ? [traitMod('damageMult', distanceMult, 'module:fartth')] : []),
    ],
    activeModifiers: (casts: number): readonly Modifier[] => [
      ...(base.activeModifiers?.(casts) ?? []),
      // S3 对范围外目标的最终伤害倍率（假设目标在原本范围外）。
      ...(index === 3 ? [mod('damageMult', s3DamageMult)] : []),
    ],
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋 1「凝神」按「未受伤害」常驻 +${talentAtk}% 攻击力${talentAspd ? `、攻速 +${talentAspd}` : ''}；实际最近 ${moduleType === 'Y' ? (stageN >= 3 ? 3 : 5) : (stageN >= 3 ? 6 : 8)} 秒内受击会中断`,
      '天赋 2「屏息」技能期间攻击无视物理闪避为命中/生存效果，目标侧无闪避建模，未计入',
      moduleType === 'X' && stageN > 0
        ? `X 模组固定攻速 +${moduleAspd} 已计入；trait「攻击越远伤害越高」按满距离 ×1.15 damageMult 估算`
        : '',
      moduleType === 'Y' && stageN > 0
        ? 'Y 模组「攻击未击倒敌人时额外 +1 技力」属回技，未计入伤害'
        : '',
      index === 2 ? 'S2「同盟支援」可攻击范围外被阻挡敌人，依赖占位/目标，未计入；攻速 +75/90 已由窗口结算' : '',
      index === 3 ? `S3「光羽箭」按目标在原本范围外结算（伤害 ×${s3DamageMult.toFixed(2)}）；攻击范围改为无限直线属站位，未建模` : '',
      '远射手「攻击最远敌人」目标优先级不改变 DPS，未建模',
      '卫戍特质「攻击范围内击倒敌人使再部署时间 -3s」按用户要求忽略',
    ].filter(Boolean),
  };
};

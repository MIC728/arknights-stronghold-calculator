import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, TraitContext } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 山（char_264_f12yin，近卫／斗士，6★，物理攻击，baseInterval 0.78）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - **弱点伤害（用户明确要求）**：`weaknessAll: true`。对应 `kit.traits` / `garrison_140_a`
 *   「造成的伤害变为弱点伤害（根据敌人的防御力与法术抗性变换伤害类型）」，引擎据此覆盖普攻/技能/附加段。
 * - 天赋 1「巨力重拳」（A 级 `f12yin_t_atk_scale` = `AtkScaleUp{atk_scale}`，命中倍率）：
 *   概率触发攻击力提升。按期望命中倍率 `1 + prob * (critScale - 1)` 乘在每段 `scale` 上。
 *   - 无 / X 模组：prob 0.20、crit 1.6（E2，潜力 4 的 1.65 不实现，potential=0）。
 *   - Y 模组（默认）：Stg1 未改写（0.20/1.6）、Stg2 0.23/1.65、Stg3 0.25/1.7。
 *   - S3 期间 prob 提升到 48%（R4）/55%（R7）（`talent@prob`），crit 沿用天赋档。
 * - 天赋 2「强壮肉体」：防御 +10%、15% 物理闪避（生存，忽略）。
 * - 模组：
 *     Y（`uniequip_002`，默认）：固定 max_hp/atk/def 由 frame 加；trait「hp>50% 攻速 +10」
 *       → `traitModifiers` aspd 10（假设 hp>50%，warn）。
 *     X（`uniequip_003`）：固定 max_hp/atk 由 frame 加；天赋 2 改写 + 闪避（生存，warn）。
 *     `attack_speed` 无固定值，无需注入。
 * - 技能：
 *     S1「左勾扫拳」：nextAttack atkScale 1.7/2.0，最多 2 个目标 → `fire` 打前 2 个目标各一段。
 *     S2「横扫架势」：切换姿态（kit `unsupported`，不施放）→ 常量 atkPct 35/50（`traitModifiers`，index===2）；
 *       防御 -/阻挡 +/每秒回血/推动为生存/控制，忽略。
 *     S3「震地碎岩击」：窗口 atkPct 55/70、间隔 +0.7（basic）；2 连击、最多 3 目标、prob 48/55%；
 *       推动效果按用户要求不建模。
 * - 卫戍特质「造成的伤害变为弱点伤害」已由 weaknessAll；其余叠层不计入 DPS。
 */
export const f12yin = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, golden } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // 天赋 1 档位（potential=0，L1 未升级）。
  // 无/X：prob 0.20、crit 1.6。Y：Stg1 未改写(0.20/1.6)、Stg2 0.23/1.65、Stg3 0.25/1.7。
  const yTalent = moduleType === 'Y' && stageN >= 2
    ? [{ prob: 0.23, crit: 1.65 }, { prob: 0.25, crit: 1.7 }][stageN - 2]!
    : { prob: 0.2, crit: 1.6 };
  const talentProb = yTalent.prob;
  const talentCrit = yTalent.crit;

  // S3 天赋发动几率提升（talent@prob）：R4 0.48 / R7 0.55。
  const s3Prob = golden ? 0.55 : 0.48;
  // 当前攻击使用的天赋触发概率：S3 期间提升。
  const probFor = (active: boolean) => (index === 3 && active ? s3Prob : talentProb);
  // 期望命中倍率。
  const expectedScale = (prob: number) => 1 + prob * (talentCrit - 1);

  // Y 模组 trait「生命值高于 50% 时攻击速度 +10」：假设 hp>50% 常驻。
  const moduleAspd = moduleType === 'Y' && stageN > 0 ? 10 : 0;

  // S2 姿态攻击力加成（index===2 常驻）：R4 +35 / R7 +50。
  const s2AtkPct = golden ? 50 : 35;

  return {
    ...base,
    weaknessAll: true,
    traitModifiers: (ctx: TraitContext): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:f12yin')] : []),
      // S2「横扫架势」常驻姿态攻击力加成。
      ...(index === 2 ? [traitMod('atkPct', s2AtkPct, 'skill:f12yin')] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      const type = cfg.basicAttack?.damageType ?? 'physical';
      const crit = expectedScale(probFor(active));

      if (index === 1 && active) {
        // S1「左勾扫拳」：下一次攻击 atkScale，额外攻击一个目标（最多 2 个）。
        const scale = (cfg.basicSkill?.atkScale ?? 1) * crit;
        for (const target of ctx.targets.slice(0, 2)) {
          ctx.attack(target, { type, scale, tag: 'skill', additional: false, modelId: 'f12yin.s1' });
        }
        return;
      }
      if (index === 3 && active) {
        // S3「震地碎岩击」：2 连击、最多 3 目标、期望命中倍率。
        const chosen = ctx.targets.slice(0, 3);
        for (const target of chosen) {
          for (let i = 0; i < 2; i += 1) {
            ctx.attack(target, { type, scale: crit, tag: 'skill', additional: false, modelId: 'f12yin.s3' });
          }
        }
        return;
      }
      // 普攻 / S2 姿态普攻：单段 × 期望命中倍率。
      const target = ctx.targets[0];
      if (target === undefined) return;
      ctx.attack(target, { type, scale: crit, tag: 'attack', additional: false, modelId: 'attack.normal' });
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '卫戍特质「造成的伤害变为弱点伤害」已由 weaknessAll 覆盖普攻/技能/附加段（按敌人防/抗选型）',
      `天赋 1「巨力重拳」按期望命中倍率建模：基础 ${(talentProb * 100).toFixed(0)}% × ${talentCrit}${index === 3 ? `，S3 期间概率提升至 ${(s3Prob * 100).toFixed(0)}%` : ''}；未按逐发随机`,
      '天赋 2「强壮肉体」防御力加成与物理闪避为生存效果，未计入 DPS',
      index === 2 ? 'S2「横扫架势」按常驻姿态 atkPct 计入（单木桩 1 目标）；防御 -/阻挡 +/每秒回血为生存，未计入' : '',
      index === 3 ? 'S3「震地碎岩击」的推动效果按用户要求不建模；2 连击/最多 3 目标/概率提升已计入' : '',
      'Y 模组「生命值高于 50% 时攻击速度 +10」按 hp>50% 恒满足计入',
      'X 模组：职业特性改写为 15% 物理闪避（overrideTrait prob 0.15）；天赋 2 改写为防御 +14%/20%、闪避 20%/25%、触发闪避后下次攻击战栗；均为生存/控制，未计入',
      '模组固定 max_hp/atk/def 由 frame 加，不重复',
    ].filter(Boolean),
  };
};

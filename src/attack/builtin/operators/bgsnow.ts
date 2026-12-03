import { genericKitMechanics } from './generic.ts';
import { strike } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 鸿雪（char_4055_bgsnow，狙击／近距狙，6★，物理攻击，baseInterval 1.6）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - X 模组（默认 `uniequip_003`）overrideTrait：攻击正前方敌人攻击力提升至 105% 且无视物理闪避。
 *   假设目标在正前方 → 每次命中 ×1.05（warn）；固定 atk/def 由 frame 加（无攻速）。
 * - 天赋 1「自动打字机」：可部署打字机召唤物（拥有同一技能）→ 不产直接伤害，忽略（warn）。
 * - 天赋 2「弱点速记」：打字机攻击降低目标防御（18~35%）→ 依赖召唤物，忽略（warn）。
 * - 技能：
 *   - S1「抑扬格」：窗口 atkPct 35/50（无限，`sustained`）；30% 概率当次攻击力提升至 1.45/1.6
 *     → 期望命中倍率 `1 + 0.3*(crit-1)`，`fire` 在 S1 期间乘上。
 *   - S2「点题」：instant，立即对前方 3 次攻击，每次 atkScale 1.8/2.0，可充能 2 次
 *     → `instant:true, chargeCount:2`，`start` 发 3 段。
 *   - S3「锐笔速写」：窗口 intervalAdd -0.6（basic）；每次攻击 atkScale 1.55/1.7（正前方 3 格 1.85/2.15）
 *     → 默认按正前方 1.85/2.15（warn），`fire` 覆盖。
 * - 卫戍特质（萨尔贡/精准叠层）非伤害，忽略。
 */
export const bgsnow = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, golden } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // X 模组「攻击正前方敌人 ×1.05」（假设在正前方）。
  const frontTrait = moduleType === 'X' && stageN > 0 ? 1.05 : 1;

  // S1 概率命中：30% × crit 1.45(R4)/1.6(R7) → 期望倍率。
  const s1Crit = golden ? 1.6 : 1.45;
  const s1Expected = 1 + 0.3 * (s1Crit - 1);

  // S2 每段 atkScale：R4 1.8 / R7 2.0。
  const s2AtkScale = golden ? 2.0 : 1.8;

  // S3 每次攻击 atkScale（正前方 3 格）：R4 1.85 / R7 2.15。
  const s3AtkScale = golden ? 2.15 : 1.85;

  return {
    ...base,
    // kit 为 unsupported → generic 返回 canCast:false；instant 技能须显式放开施放。
    ...(index === 2 ? { instant: true, chargeCount: 2, canCast: true } : {}),
    start(ctx) {
      // S2：立即对前方 3 次攻击，每次 atkScale × 正前方特性。
      if (index !== 2) return;
      const target = ctx.targets[0];
      if (target === undefined) return;
      for (let i = 0; i < 3; i += 1) {
        strike(ctx, target, 'physical', s2AtkScale * frontTrait, 'skill', false, 0, 'bgsnow.s2');
      }
    },
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;

      if (index === 1 && active) {
        // S1「抑扬格」：期望概率命中倍率。
        strike(ctx, target, 'physical', s1Expected * frontTrait, 'skill', false, 0, 'bgsnow.s1');
        return;
      }
      if (index === 3 && active) {
        // S3「锐笔速写」：正前方 atkScale。
        strike(ctx, target, 'physical', s3AtkScale * frontTrait, 'skill', false, 0, 'bgsnow.s3');
        return;
      }
      // 普攻 / 其他技能：单段 × 正前方特性。
      strike(ctx, target, 'physical', 1 * frontTrait, active ? 'skill' : 'attack', false, 0,
        active ? `bgsnow.s${index}` : 'attack.normal');
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `X 模组「攻击正前方敌人攻击力提升至 105% 且无视物理闪避」按目标在正前方结算（每次命中 ×${frontTrait.toFixed(2)}）`,
      '天赋 1「自动打字机」（召唤打字机）不产直接伤害，未建模',
      '天赋 2「弱点速记」（打字机攻击降防）依赖召唤物，未建模',
      index === 1 ? `S1「抑扬格」按期望命中倍率 ${s1Expected.toFixed(3)}（30% × ${s1Crit}）计入；无限持续` : '',
      index === 2
        ? `S2「点题」立即 3 次攻击（各 atkScale）、可充能 2 次；携带时打字机再部署缩短至 ${golden ? '0.60' : '0.65'} 倍（依赖召唤物，未计入）`
        : '',
      moduleType === 'X' && stageN > 0
        ? 'X 模组天赋 2 改写：打字机（含周围八格）攻击降防 23~35%（依赖召唤物，未建模）'
        : '',
      index === 3 ? `S3「锐笔速写」按正前方 3 格 atkScale ${s3AtkScale} 结算；攻击范围扩大属站位，未建模` : '',
      '模组固定 atk/def 由 frame 加，不重复（X 无攻速）',
      '卫戍特质（萨尔贡/精准叠层）非伤害，未计入 DPS',
    ].filter(Boolean),
  };
};

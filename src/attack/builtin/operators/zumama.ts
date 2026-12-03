import { genericKitMechanics } from './generic.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, TraitContext } from './types.ts';

/**
 * 森蚺（char_416_zumama，重装／决战者，6★，物理攻击，baseInterval 1.6）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - 决战者 SP：不阻挡敌人时无法自然回技力。模组改写：
 *     X（默认，`uniequip_002`）：`sp_recover_ratio -0.8` → 净 0.2/s；
 *     Y（`uniequip_003`）：`-0.999`（≈0）；
 *     无模组：`-1.0` → 0。
 *   以 `spRecoveryPerSecond` 返回该负值（引擎按 `1 + ratio` 结算净回复）。
 * - 天赋 1「勇冠三军」（A 级 `zumama_t_1`）：hp>50% → `zumama_t_1[atk]` 的
 *   `AtkScaleUp{atk_scale}`（独立命中倍率；E2/X/无/A 均 ×1.15，Y 模组 L2/L3 改写 ×1.20/×1.23）。
 *   按阈值恒成立结算。Y 模组 overrideTrait「阻挡时攻击力+15%」未建模（默认未阻挡）。
 *   hp≤50% 的庇护（damage_resistance）为生存，忽略。
 * - 天赋 2「愈战愈勇」：阻挡敌人时技力回复 +0.2/s（X 模组 0.4/0.55）。仅在阻挡时触发；
 *   默认木桩未阻挡 → 0（warn）。
 * - 模组固定 atk/def 由 frame 加，不重复。A 模组为生息演算限定 → 天赋额外效果忽略（warn）。
 * - 技能：
 *     S1「轻型挂斧」：PASSIVE，攻击力 +14/18% → `traitModifiers` atkPct（仅 index===1）。
 *     S2「震慑劈砍」：窗口 atkPct 100/130，间隔 +0.4（basic 已带）；晕眩为控制，忽略。
 *     S3「钢铁意志」：窗口 atkPct 140/170；`zumama_s_3` 结束时创建 `stun` 5s → 自身眩晕，
 *       期间停止攻击（`canAttack` 依据 `stunUntil` 判定）。
 */
export const zumama = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, golden } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // 决战者自然回技速度（相对基准 1.0 的偏移）。
  const spRecovery = moduleType === 'X' && stageN > 0
    ? -0.8
    : moduleType === 'Y' && stageN > 0
      ? -0.999
      : moduleType === 'A' && stageN > 0
        ? -1.0
        : -1.0;

  // 天赋 1 命中倍率（hp>50%，L1 未升级）：Y 模组 L2/L3 改写 1.20/1.23；X/无/A 为 E2 1.15
  // （A 的 uniequip_004 没有 talent0 改写）。
  const atkScaleUp = moduleType === 'Y' && stageN > 0
    ? [1.15, 1.2, 1.23][stageN - 1]!
    : 1.15;

  // S1 攻击力百分比：R4 +14 / R7 +18（skill_table.skchr_zumama_1.atk）。
  const s1AtkPct = golden === false ? 14 : 18;

  // 天赋 2「愈战愈勇」阻挡回技：X 模组 R4 0.4 / R7 0.55；其余 0.2。
  const talent2Sp = moduleType === 'X'
    ? (golden === false ? 0.4 : 0.55)
    : 0.2;

  // S3 结束后的自身眩晕结束时刻；`current` 由 update 维护，供 canAttack 判定。
  let stunUntil = -Infinity;
  let current = 0;

  return {
    ...base,
    // 决战者基础负回复。（天赋 2「愈战愈勇」的阻挡回技依赖 blocking，BattleActions 不提供；
    // 默认木桩不阻挡 → 0，见 warnings。）
    spRecoveryPerSecond: () => spRecovery,
    traitModifiers: (ctx: TraitContext) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      // S1 常驻攻击力加成。
      ...(index === 1 ? [{ k: 'atkPct' as const, v: s1AtkPct, src: 'skill' }] : []),
    ],
    update(ctx: BattleActions, _active: boolean) {
      current = ctx.time;
    },
    canAttack() {
      // S3 结束后的自身眩晕期间停止攻击。
      return !(current < stunUntil - 1e-8);
    },
    skillFinished(ctx: BattleActions) {
      if (index === 3) stunUntil = ctx.time + 5;
    },
    fire(ctx: BattleActions, active: boolean) {
      // 眩晕期间不攻击（双保险：canAttack 已被调用，此处同样拦截）。
      if (current < stunUntil - 1e-8) return;
      const target = ctx.targets[0];
      if (target === undefined) return;
      const isSkill = active;
      const scale = (isSkill ? cfg.basicSkill?.atkScale ?? 1 : 1) * atkScaleUp;
      ctx.attack(target, {
        type: cfg.basicAttack?.damageType ?? 'physical', scale,
        tag: isSkill ? 'skill' : 'attack', additional: false,
        modelId: isSkill ? `zumama.s${index}` : 'attack.normal',
      });
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '决战者「不阻挡敌人时无法自然回技力」已按模组 sp_recover_ratio 计入（X -0.8→净0.2/s，Y -0.999，无模组 -1.0）',
      `天赋 2「愈战愈勇」阻挡回技 +${talent2Sp}/s 仅在阻挡敌人时生效；默认木桩未阻挡，按 0 结算`,
      `天赋 1「勇冠三军」命中倍率 ×${atkScaleUp} 按 hp>50% 恒满足结算；hp≤50% 的庇护忽略`,
      index === 3 ? 'S3「钢铁意志」结束后自身眩晕 5 秒，期间停止攻击（按 stunUntil 判定）' : '',
      index === 2 ? 'S2「震慑劈砍」的持续晕眩为控制效果，未计入 DPS' : '',
      '模组固定 atk/def 由 frame 加，不重复；A 模组为生息演算限定，天赋额外效果（食物回技/吸引/物理脆弱）忽略',
      moduleType === 'Y' && stageN > 0
        ? 'Y 模组 overrideTrait「阻挡敌人时攻击力+15%」默认木桩未阻挡，未建模'
        : '',
      '卫戍特质「部署时使【萨尔贡】【不屈】盟约层数 +4/+8」为叠层特质，不计入 DPS',
    ].filter(Boolean),
  };
};



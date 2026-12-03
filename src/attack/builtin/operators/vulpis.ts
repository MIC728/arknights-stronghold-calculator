import { genericKitMechanics } from "./generic.ts";
import { traitMod } from "./helpers.ts";
import type { BattleActions, OperatorConfig, OperatorMechanics } from "./types.ts";
import type { Modifier } from "../../../domain/modifier.ts";

/**
 * 忍冬（char_4026_vulpis，先锋／尖兵，物理普攻，tier-3）。
 *
 * 证据（B 级表 character_table / skill_table / battle_equip_table）：
 * - 天赋 1「追凶」：对每个敌人造成首次伤害后 10 秒内，忍冬对该敌人造成伤害时，
 *   额外造成攻击力 30%（atk_scale 0.3）的法术伤害。
 * - 天赋 2「蓄势」：部署费用自然回复 +10%、4 秒内未受伤每秒回 4% 生命 —— 经济/生存，忽略。
 * - S1「小施惩戒」（kit unsupported，AUTO / nextAttack）：下次攻击额外造成 245%
 *   （extra_damage_ratio 2.45）法术伤害并获得费用，可充能 3 次（ct 3）。
 * - S2「坠刃拷问」（kit unsupported）：立即对周围最多 6 名敌人造成 245%（atk_scale 2.45）
 *   法术伤害并令其停顿，可充能 2 次（ct 2）。
 * - S3「隐狐之艺」：10 秒，攻击力 +80%（atk 0.8），攻击速度从 +170（attack_speed 170）
 *   线性衰减至 +0；同时攻击阻挡的所有敌人。
 * - 模组 X：固定 atk/max_hp（frame 自动加），特性改写「阻挡敌人时攻击/防御 +8%」。
 *
 * 建模范围：S1 普攻 + 2.45 法术段、S2 瞬发群伤、S3 攻击力窗口 + 攻速线性衰减 + 群体、
 * 天赋 1 的 10 秒内附伤、X 模组阻挡 +8% 攻击。费用、回血、迷彩、停顿/晕眩、另两个模组忽略并写 warning。
 */
export const vulpis = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, effects: e } = cfg;
  // 天赋「追凶」：额外法术伤害倍率与窗口（character_table.talents.atk_scale / interval）。
  const talentScale = 0.3;
  const talentWindow = 10;
  // S1 额外法术伤害（skill_table.skchr_vulpis_1.blackboard.extra_damage_ratio）。
  const s1Extra = e.extra_damage_ratio ?? 2.45;
  // S2 法术伤害倍率与最多目标数（skill_table.skchr_vulpis_2.blackboard）。
  const s2Scale = e.atk_scale ?? 2.45;
  const s2Max = Math.max(1, Math.round(e.max_target ?? 6));
  // S3 攻击速度初始加成与持续时间（skill_table.skchr_vulpis_3.blackboard.attack_speed / duration）。
  const s3Aspd = 170;
  const s3Duration = 10;
  // X 模组「阻挡敌人时攻击力 +8%」（battle_equip_table.uniequip_002_vulpis overrideTrait）。
  const moduleBlockAtk = moduleType === "X" && stage > 0 ? 8 : 0;

  // 天赋「追凶」：每个目标首次命中时刻（闭包内按目标 id 记录）。
  const firstHit = new Map<number, number>();
  // S3 施放时刻，用于攻速线性衰减（-Infinity 表示不在窗口内）。
  let s3Start = -Infinity;

  // 命中一个目标：若已在 10 秒追凶窗口内，额外结算 0.3 法术伤害。
  const applyTalent = (ctx: BattleActions, target: number) => {
    const first = firstHit.get(target);
    if (first !== undefined && ctx.time - first < talentWindow) {
      ctx.attack(target, { type: "arts", scale: talentScale, tag: "attack", additional: false, modelId: "vulpis.t1" });
    }
  };

  return {
    ...base,
    // S1：下次攻击技能，可充能 3 次。
    ...(index === 1 ? { attackSkill: true, chargeCount: 3 } : {}),
    // S2：瞬发范围技能，可充能 2 次。
    ...(index === 2 ? { canCast: true, instant: true, chargeCount: 2 } : {}),
    start(ctx: BattleActions) {
      base.start?.(ctx);
      if (index === 3) s3Start = ctx.time;
      if (index !== 2) return;
      // S2「坠刃拷问」：立即对最多 6 名敌人各结算一次法术伤害。
      for (const target of ctx.targets.slice(0, s2Max)) {
        ctx.attack(target, { type: "arts", scale: s2Scale, tag: "skill", additional: false, modelId: "vulpis.s2" });
      }
    },
    skillFinished(ctx: BattleActions) {
      base.skillFinished?.(ctx);
      if (index === 3) s3Start = -Infinity;
    },
    traitModifiers: (ctx): readonly Modifier[] => {
      const mods: Modifier[] = [...(base.traitModifiers?.(ctx) ?? [])];
      // S3 攻速线性衰减：w = clamp(1 - (t - start)/10, 0, 1)；窗口外为 0。
      if (index === 3 && Number.isFinite(s3Start)) {
        const w = Math.max(0, Math.min(1, 1 - (ctx.at - s3Start) / s3Duration));
        if (w > 0) mods.push(traitMod("aspd", s3Aspd * w, "skill:vulpis.s3"));
      }
      if (moduleBlockAtk && ctx.blocking) mods.push(traitMod("atkPct", moduleBlockAtk, "module:vulpis"));
      return mods;
    },
    fire(ctx: BattleActions, active: boolean) {
      const targets = ctx.targets;
      if (targets.length === 0) return;
      if (index === 3 && active) {
        // S3「隐狐之艺」：同时攻击阻挡的所有敌人；单木桩下等同单体。
        for (const target of targets) {
          ctx.attack(target, { type: "physical", scale: 1, tag: "skill", additional: false, modelId: "attack.normal" });
          applyTalent(ctx, target);
        }
        return;
      }
      if (index === 1 && active) {
        // S1「小施惩戒」：先结算普攻，再额外一段 2.45 法术伤害。
        for (const target of targets) {
          ctx.attack(target, { type: "physical", scale: 1, tag: "attack", additional: false, modelId: "attack.normal" });
          applyTalent(ctx, target);
          ctx.attack(target, { type: "arts", scale: s1Extra, tag: "attack", additional: false, modelId: "vulpis.s1" });
          applyTalent(ctx, target);
        }
        return;
      }
      // 常态 / S2 窗口下的普攻：单体物理。
      const target = targets[0]!;
      ctx.attack(target, { type: "physical", scale: 1, tag: "attack", additional: false, modelId: "attack.normal" });
      applyTalent(ctx, target);
      // 记录首次命中时刻（首次不触发额外段）。
      if (!firstHit.has(target)) firstHit.set(target, ctx.time);
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      "天赋「追凶」按每个目标首次命中后 10 秒内、对其造成伤害时额外结算攻击力 30% 法术伤害；首次命中只记录不触发",
      "S1「小施惩戒」的下次攻击为普攻 100% + 额外 245% 法术伤害；可充能 3 次、费用回复忽略",
      "S2「坠刃拷问」按周围最多 6 名敌人结算 245% 法术伤害；停顿/晕眩/费用回复忽略",
      "S3「隐狐之艺」攻击力 +80% 与攻速 +170 线性衰减至 +0 已计入；「同时攻击阻挡的所有敌人」按全体目标近似，迷彩/晕眩/费用忽略",
      "天赋「蓄势」（部署费用回复 +10%、未受伤回血）与卫戍特质为经济/生存效果，未计入 DPS",
      ...(moduleBlockAtk
        ? ["X 模组「阻挡敌人时攻击力/防御力 +8%」：攻击力 +8% 按 TraitContext.blocking 结算，木桩无 block 事件时不触发；固定 atk/hp 由 frame 处理"]
        : []),
    ],
  };
};

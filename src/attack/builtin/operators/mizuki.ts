import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, TraitContext } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 水月（char_437_mizuki，特种／潜伏者，6★，物理攻击，baseInterval 3.5）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - 潜伏者特性：普攻对攻击范围内**所有**敌人造成伤害；50% 物理/法术闪避（Y 模组 65%）→ 闪避为生存，忽略。
 *   `fire` 对 `ctx.targets` 全部结算（单木桩=1）。
 * - 天赋 1「创伤性癔症」（A 级 `mizuki_t_1`）：每次攻击对**生命值最少**的目标额外造成法术伤害，
 *   `MAGICAL` / `_baseOnHostAtk:false`（取卡面 atk = `ctx.cardAtk()`）/ `_attackType NORMAL`。
 *   `atk_scale` 0.5（E2）/ X 模组 Stg1 未改写（0.5）/ Stg2 0.55 / Stg3 0.6；`max_target` 1 / X Stg1 1、Stg2/3 2。
 *   S1 `talent_scale` 2.0/2.3 倍率提升第一天赋。额外段 `additional:false`（`_attackType NORMAL`）。
 *   额外目标数 = 基础（X Stg2/3 为 2，否则 1）+ (S2?1:0) + (S3?2:0)，受可用目标数上限约束。
 * - 天赋 2「反移情」：攻击范围内存在 hp<50% 敌人时攻击力 +10%（potential=0；Y 模组 Stg1 未改写=10、Stg2=15、Stg3=20）。
 *   用 `update` 依据 `ctx.hp/targetMaxHp` 设标志，`traitModifiers` 输出 atkPct；默认木桩满血 → 不触发。
 * - 模组：
 *     X（默认，`uniequip_002`）：固定 max_hp/atk 由 frame 加；天赋 1 Stg1 未改写 0.5/1、Stg2 0.55/2、Stg3 0.6/2。
 *     Y（`uniequip_003`）：固定 atk 由 frame 加；`attack_speed +5/6/7` 注入；闪避 65%（忽略）；天赋 2 Stg1 10、Stg2 15、Stg3 20；击杀回血（生存，忽略）。
 *     A（`uniequip_004`，集成战略限定）：固定 max_hp/atk 由 frame 加；天赋额外效果忽略（warn）。
 * - 技能：
 *     S1「唤醒」：nextAttack atkScale 2.0/2.3，可充能 2 次；天赋 1 主倍率 × `talent_scale` 2.0/2.3。
 *     S2「囚徒困境」：窗口 atkPct 15/20、间隔 -0.7/-1.2（basic）；天赋 1 额外攻击 +1 目标；束缚为控制，忽略。
 *     S3「镜花水月」：窗口 atkPct 90/105；天赋 1 额外攻击 +2 目标；晕眩为控制；每次命中目标 <3 名时自身
 *       流失 15% 最大生命（生存，忽略）。
 * - 卫戍特质（【阿戈尔】盟约移速 -1%）为叠层/控制，忽略。
 */
export const mizuki = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, golden } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // 天赋 1 atk_scale（potential=0，L1 未升级）：X Stg1=0.5（未改写）/Stg2=0.55/Stg3=0.6；其余 E2 0.5。
  const talentScale = moduleType === 'X' && stageN > 0 ? [0.5, 0.55, 0.6][stageN - 1]! : 0.5;
  // 天赋 1 基础额外目标：X Stg1=1（未改写）/Stg2、Stg3=2；其余 1。
  const talentBaseTargets = moduleType === 'X' && stageN >= 2 ? 2 : 1;

  // 天赋 2 atkPct（potential=0，L1 未升级）：基础 +10；Y Stg1=10（未改写）/Stg2=15/Stg3=20。
  const talent2Atk = moduleType === 'Y' && stageN > 0 ? [10, 15, 20][stageN - 1]! : 10;

  // Y 模组固定攻速，frame 不处理 → 注入。
  const moduleAspd = moduleType === 'Y' && stageN > 0 ? [5, 6, 7][stageN - 1]! : 0;

  // S1 天赋倍率提升（talent_scale）：R4 2.0 / R7 2.3。
  const s1TalentScale = golden ? 2.3 : 2.0;
  // S1 可充能次数（cnt）。
  const s1Charges = 2;

  // 天赋 2 条件标志：范围内有 hp<50% 敌人。由 update 维护。
  let lowHpInRange = false;

  // 天赋 1 额外法术命中：对最低血量目标（按当前 hp 升序）结算 atkScale × cardAtk。
  const talentHit = (ctx: BattleActions, scale: number, extraTargets: number) => {
    const count = Math.max(0, talentBaseTargets + extraTargets);
    const chosen = [...ctx.targets]
      .sort((a, b) => ctx.hp(a) - ctx.hp(b))
      .slice(0, Math.min(count, ctx.targets.length));
    if (chosen.length === 0) return;
    const cardAtk = ctx.cardAtk();
    for (const target of chosen) {
      // A 级 `_attackType: NORMAL`：额外段可触发奥术等普通攻击附伤 → `additional:false`；
      // 但它不是主击，tag 用 `proc` 避免被引擎计为 primaryAttack（影响出手间隔/DPH 统计）。
      ctx.attack(target, {
        type: 'arts', scale, tag: 'proc', additional: false, modelId: 'mizuki.t1', atkBase: cardAtk,
      });
    }
  };

  return {
    ...base,
    ...(index === 1 ? { chargeCount: s1Charges } : {}),
    traitModifiers: (ctx: TraitContext): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(lowHpInRange ? [traitMod('atkPct', talent2Atk, 'talent:mizuki')] : []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:mizuki')] : []),
    ],
    update(ctx: BattleActions) {
      const maxHp = ctx.targetMaxHp;
      lowHpInRange = maxHp !== undefined && maxHp > 0 &&
        ctx.targets.some((t) => ctx.hp(t) / maxHp < 0.5);
    },
    fire(ctx: BattleActions, active: boolean) {
      if (ctx.targets.length === 0) return;

      if (index === 1 && active) {
        // S1：主段物理 atkScale，命中范围内全部敌人（潜伏者 AoE）；天赋 1 倍率提升。
        const scale = cfg.basicSkill?.atkScale ?? 1;
        for (const target of ctx.targets) {
          ctx.attack(target, { type: 'physical', scale, tag: 'skill', additional: false, modelId: 'mizuki.s1' });
        }
        talentHit(ctx, talentScale * s1TalentScale, 0);
        return;
      }

      // 普攻 / S2 / S3：物理段命中范围内全部敌人（潜伏者 AoE）。
      const type = cfg.basicAttack?.damageType ?? 'physical';
      for (const target of ctx.targets) {
        ctx.attack(target, { type, scale: 1, tag: active ? 'skill' : 'attack', additional: false,
          modelId: active ? `mizuki.s${index}` : 'attack.normal' });
      }
      // 天赋 1：普攻触发额外法术命中；S2 +1 目标、S3 +2 目标。
      const extra = active ? (index === 2 ? 1 : index === 3 ? 2 : 0) : 0;
      talentHit(ctx, talentScale, extra);
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '潜伏者特性：普攻对攻击范围内所有敌人造成伤害（单木桩=1）；50%（Y 模组 65%）物理/法术闪避为生存效果，未计入',
      `天赋 1「创伤性癔症」对最低血量目标额外造成 ${talentScale * 100}% 卡面攻击力的法术伤害（atkBase=cardAtk），基础 ${talentBaseTargets} 目标`,
      `天赋 2「反移情」在范围内存在 hp<50% 敌人时攻击力 +${talent2Atk}%，按 ctx.hp/targetMaxHp 动态判定；默认木桩满血→不触发`,
      index === 2 ? 'S2「囚徒困境」的束缚为控制效果，未计入 DPS；天赋额外攻击 +1 目标' : '',
      index === 3
        ? 'S3「镜花水月」的晕眩为控制；每次命中目标 <3 名时自身流失 15% 最大生命为生存效果，未计入；天赋额外攻击 +2 目标'
        : '',
      '模组固定 max_hp/atk 由 frame 加，不重复；A 模组为集成战略限定，天赋额外效果忽略',
      moduleType === 'Y' && stageN > 0
        ? 'Y 模组「每击杀一名敌人回复 5%/10% 最大生命」为生存效果，未计入 DPS'
        : '',
      '卫戍特质「【阿戈尔】盟约移速 -1%」为叠层/控制，不计入 DPS',
    ].filter(Boolean),
  };
};

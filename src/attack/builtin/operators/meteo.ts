import { genericKitMechanics } from './generic.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { strike } from './helpers.ts';

/**
 * 陨星（char_219_meteo，狙击／炮手，tier-1）。
 *
 * 证据：
 * - `character_table.char_219_meteo`：baseAttackTime 2.8，物理；天赋「爆破附着改装」
 *   `atk` 0.6、`prob` 0.15/0.3（普通攻击与技能释放时概率把当次攻击力 +60%）。
 * - `skill_table.skchr_meteo_1`（S1，`atk_scale` 1.5/1.7，攻击回复「下一击」）；
 *   `skchr_meteo_2`（S2，瞬时，`atk_scale` 2.1/2.4、`def` -170/-210、`duration` 10）。
 * - `battle_equip_table.uniequip_002_meteo`：Y 模组固定 max_hp/atk；特性改写
 *   「攻击时无视敌人 100 点防御力」；2/3 档把天赋概率改写为 40%/50%。
 *
 * 天赋按「期望额外段」折算：每次命中额外结算 `atk × 0.6 × prob` 的一段物理伤害，
 * 独立 `modelId: talent:meteo`、`additional: true`（不再触发盟约附伤）。
 * 模组固定无视防御用目标 `defShredFlat 100` 的瞬时减益近似（结算前生效）。
 */
export const meteo = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  // 模组 Stg.2/3 改写天赋概率（TALENT_DATA_ONLY）。
  const talentProb = cfg.stage >= 3 ? 0.5 : cfg.stage >= 2 ? 0.4 : (t.prob ?? 0.15);
  const talentAtk = t.atk ?? 0.6;
  const ignoreDef = cfg.moduleType === 'Y' && cfg.stage > 0 ? 100 : 0;

  const bonus = (ctx: BattleActions, target: number, tag: 'attack' | 'skill') => {
    if (talentProb <= 0 || talentAtk <= 0) return;
    ctx.attack(target, { type: 'physical', scale: talentAtk, tag, additional: true,
      modelId: 'talent:meteo', expectation: { weight: talentProb } });
  };
  const main = (ctx: BattleActions, target: number, scale: number, tag: 'attack' | 'skill', modelId?: string) => {
    if (ignoreDef > 0) ctx.debuff(target, 'defShredFlat', ignoreDef, ctx.frameStep, 'module:meteo');
    strike(ctx, target, 'physical', scale, tag, false, 0, modelId);
    bonus(ctx, target, tag);
  };

  const warnings = [
    `天赋「爆破附着改装」按期望段结算（${(talentProb * 100).toFixed(0)}% × 攻击力+${(talentAtk * 100).toFixed(0)}%）`,
    ignoreDef > 0
      ? 'Y 模组「攻击时无视敌人 100 点防御力」以瞬时 defShredFlat 近似（只影响当帧结算）'
      : '未装 Y 模组，不启用「攻击时无视 100 点防御力」',
    '炮手的溅射半径与多目标分摊未单独建模（单木桩等同单体），技能范围扩大同样不改变单体伤害',
    '卫戍特质「每次开启技能时使【迅捷】层数+2（每回合至多 4 层）」为盟约叠层，不直接产生伤害',
  ];

  if (cfg.index === 1) {
    return {
      ...base,
      canCast: true,
      // S1 是攻击回复的「下一击强化」：普攻即释放，不吃普通窗口施放。
      attackSkill: true,
      fire(ctx, active) {
        const target = ctx.targets[0];
        if (target === undefined) return;
        if (active) main(ctx, target, e.atk_scale ?? 1, 'skill');
        else main(ctx, target, 1, 'attack', 'attack.normal');
      },
      warnings: () => [...(base.warnings?.() ?? []), ...warnings],
    };
  }

  if (cfg.index === 2) {
    return {
      ...base,
      canCast: true,
      instant: true,
      fire(ctx, active) {
        const target = ctx.targets[0];
        if (target === undefined) return;
        main(ctx, target, 1, active ? 'skill' : 'attack', active ? undefined : 'attack.normal');
      },
      start(ctx) {
        const scale = e.atk_scale ?? 1;
        const seconds = e.duration ?? 10;
        for (const target of ctx.targets) {
          // 火焰弹对范围内所有敌人造成物理伤害，并附带防御力下降。
          main(ctx, target, scale, 'skill');
          ctx.debuff(target, 'defShredFlat', -(e.def ?? 0), seconds, 'skill:meteo.s2');
        }
      },
      warnings: () => [
        ...(base.warnings?.() ?? []),
        ...warnings,
        `S2「高爆弹头」瞬时对范围内所有目标结算 ${(e.atk_scale ?? 1) * 100}% 物理，并 -${-(e.def ?? 0)} 防御 ${e.duration ?? 10}s`,
      ],
    };
  }

  return { ...base, warnings: () => [...(base.warnings?.() ?? []), ...warnings] };
};

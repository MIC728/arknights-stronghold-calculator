import { genericKitMechanics } from './generic.ts';
import { mod, strike, traitMod } from './helpers.ts';
import type { HitTag } from '../../../domain/damage.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 慕斯（char_185_frncat，近卫／术战者，普通攻击法术）tier-1 增量建模。
 *
 * 数据来源：
 * - `character_table.char_185_frncat.talents`：连击——攻击时 10%/20% 概率连续攻击两次。
 * - `battle_equip_table.uniequip_002_frncat`：
 *   Stg.1 `overrideTraitDataBundle`：未阻挡敌人时攻击速度 +8；
 *   Stg.2/3 `addOrOverrideTalentDataBundle`（talentIndex 0）：连击概率改为 23%/25%。
 * - `skill_table.skchr_frncat_1/2`：S1「挠伤」下次攻击 `atk` 0.45/0.6（并降低目标攻击，非 DPS）；
 *   S2「炸毛」`atk`/`def` 0.36/0.45，持续 40 秒（防御部分不计 DPS）。
 *
 * 建模范围：连击按「第二段命中，期望权重 = 概率」结算（不与攻击力翻倍混淆，保证减防后仍正确）；
 * 模组未阻挡攻速 +8；S1 强化下一击、S2 窗口加攻。目标攻击力 debuff 与防御加成不计入自身 DPS。
 */
export const frncat = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, effects: e, talents } = cfg;
  const t = talents ?? {};
  // 模组改写天赋概率（Stg.2/3）；Stg.0/1 用天赋本值。
  const comboProb = moduleType === 'X' && stage >= 2
    ? (stage >= 3 ? 0.25 : 0.23)
    : t.prob ?? 0;
  // 模组：未阻挡敌人时攻击速度 +8（默认木桩不阻挡）。
  const moduleAspd = moduleType === 'X' && stage > 0 ? 8 : 0;
  const s1Scale = 1 + (e.atk ?? 0);

  const combo = (ctx: BattleActions, target: number, scale: number, tag: HitTag, modelId: string) => {
    if (comboProb <= 0) return;
    ctx.attack(target, {
      type: 'arts', scale, tag, additional: false, modelId,
      expectation: { weight: comboProb },
    });
  };

  return {
    ...base,
    ...(index === 1 ? { attackSkill: true, canCast: true } : {}),
    ...(index === 2 ? { canCast: true } : {}),
    activeModifiers: (casts) => {
      if (index === 1) return [];
      if (index === 2) return [mod('atkPct', (e.atk ?? 0) * 100)];
      return [...(base.activeModifiers?.(casts) ?? [])];
    },
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleAspd && !ctx.blocking ? [traitMod('aspd', moduleAspd, 'module:frncat')] : []),
    ],
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 1 && active) {
        strike(ctx, target, 'arts', s1Scale, 'skill', false, 0, 'frncat.s1');
        combo(ctx, target, s1Scale, 'skill', 'frncat.s1.combo');
        return;
      }
      strike(ctx, target, 'arts', 1, active ? 'skill' : 'attack', false, 0,
        active ? 'frncat.skill' : 'attack.normal');
      combo(ctx, target, 1, active ? 'skill' : 'attack', active ? 'frncat.skill.combo' : 'frncat.talent.combo');
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋「连击」按第二段独立命中、期望权重 = 概率结算（减防后与「攻击力翻倍」不等价，避免高估）；S1 强化击触发连击时两段按同一强化倍率结算（推断）',
      'S1「挠伤」降低目标攻击力只影响敌方输出，未计入自身 DPS；S2「炸毛」的防御力加成同样不计',
      moduleAspd
        ? 'X 模组「未阻挡敌人时攻击速度 +8」按默认木桩不阻挡生效；有 block 事件阻挡时自动取消'
        : '默认木桩无 block 事件，按「未阻挡」处理（无 X 模组时该假设不影响输出）',
    ],
  };
};

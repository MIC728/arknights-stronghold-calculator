import { genericKitMechanics } from './generic.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 烈夏（char_194_leto，近卫／领主，tier-1）。
 *
 * 证据：
 * - `character_table.char_194_leto`：baseAttackTime 1.3，物理；职业特性 `atk_scale` 0.8
 *   （领主远程攻击降攻至 80%）；天赋「快点快点！」`attack_speed` 10/21
 *   （开启技能时【乌萨斯学生自治团】干员攻速 +N，持续至技能结束）。
 * - `skill_table.skcom_quickattack[3]`（S1，窗口 `atk` 0.27/0.34、`attack_speed` 25/35）；
 *   `skchr_leto_2`（S2，窗口 `atk` 0.5/0.8、`attack@max_target` 2，远程不再降攻）。
 * - `battle_equip_table.uniequip_002_leto`：Y 模组固定 atk/def；
 *   特性「攻击范围内存在 2 名及以上敌人时攻速 +12」；2/3 档把天赋攻速改写为 27/32。
 *
 * 领主远程降攻（×0.8）在未阻挡时生效；S2 期间取消该惩罚。天赋攻速只在自己/同团
 * 干员技能窗口内生效，模型只对自身生效（AuraContext 无集团信息）。
 */
export const leto = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  const talentAspd = cfg.stage >= 3 ? 32 : cfg.stage === 2 ? 27 : (t.attack_speed ?? 10);
  const moduleTraitAspd = cfg.stage > 0 ? 12 : 0;
  const rangedPenalty = 0.8;
  let blockingNow = false;
  // 模组 2 档起天赋攻速改写；Stg.1 仍用基础天赋值。
  const talentEnemyCount = cfg.stage > 0;

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => {
      blockingNow = ctx.blocking;
      const mods: Modifier[] = [...(base.traitModifiers?.(ctx) ?? [])];
      if (talentEnemyCount && (ctx.enemyCount ?? 1) >= 2) {
        mods.push(traitMod('aspd', moduleTraitAspd, 'module:leto.enemies'));
      }
      return mods;
    },
    activeModifiers: (casts) => [
      ...(base.activeModifiers?.(casts) ?? []),
      mod('aspd', talentAspd),
    ],
    fire(ctx: BattleActions, active: boolean) {
      const targets = ctx.targets;
      const primary = targets[0];
      if (primary === undefined) return;
      // S2 期间远程不再降攻（×1.0），其余情况未阻挡时按领主特性 ×0.8。
      const scale = blockingNow || (cfg.index === 2 && active) ? 1 : rangedPenalty;
      if (cfg.index === 2 && active) {
        const count = Math.max(1, Math.round(e['attack@max_target'] ?? 1));
        for (const target of targets.slice(0, count)) strike(ctx, target, 'physical', scale, 'skill');
        return;
      }
      strike(ctx, primary, 'physical', scale, active ? 'skill' : 'attack',
        false, 0, active ? undefined : 'attack.normal');
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `领主特性：未阻挡时远程攻击力 ×${rangedPenalty}（木桩不阻挡，按远程处理）；S2 期间取消该惩罚`,
      `天赋「快点快点！」按自身技能窗口内攻速 +${talentAspd} 计入；对同团其他干员的光环因缺少集团信息未建模`,
      cfg.index === 2
        ? 'S2「一呼百应」的「立刻使技能就绪的同团干员同时开启技能」未建模；额外攻击目标按射程内其他目标近似'
        : 'S1 为常规攻速/攻击窗口，无额外目标',
      moduleTraitAspd
        ? `Y 模组「攻击范围内 ≥2 名敌人时攻速 +${moduleTraitAspd}」在单木桩（1 名）下不触发`
        : '未装模组，不启用「≥2 名敌人时攻速 +12」',
      '卫戍特质「战斗开始时【乌萨斯】临时层数+8」为盟约叠层，不直接产生伤害',
    ],
  };
};

import { genericKitMechanics } from './generic.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { strike, traitMod } from './helpers.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 卡达（char_328_cammou，术师／驭械术师，tier-1）。
 *
 * 证据：
 * - `character_table.char_328_cammou`：baseAttackTime 1.3，法术；特性
 *   「操作浮游单元造成法术伤害，单元攻击同一敌人伤害提升」——
 *   `init_atk_scale` 0.2、`delta_atk_scale` 0.15、`max_atk_scale` 1.1、`max_stack_cnt` 6。
 *   天赋「协调一致」`attack_speed` 6/12。
 * - `skill_table.skchr_cammou_2`（S2，窗口 `atk` 0.49/0.58、`attack@prob` 0.23、
 *   `attack@stun` 0.4/0.7）。
 * - `battle_equip_table.uniequip_002_cammou`：Y 模组固定 atk/def；特性改写把单元
 *   最高倍率 1.1→1.2、层数上限 6→7；2/3 档把天赋攻速改写为 15/18。
 *
 * 浮游单元的「同一敌人连续命中叠伤」按每目标连续命中数折算：
 * `scale = min(max, init + delta × stack)`，首次命中取 init。单木桩下会持续叠到上限。
 * S2 的 atk% 走 generic 的窗口修饰器；晕眩为控制，入 warnings。
 */
export const cammou = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const t = cfg.talents ?? {};
  const talentAspd = cfg.stage >= 3 ? 18 : cfg.stage === 2 ? 15 : (t.attack_speed ?? 0);
  const init = 0.2;
  const delta = 0.15;
  const maxScale = cfg.stage > 0 ? 1.2 : 1.1;
  const maxStack = cfg.stage > 0 ? 7 : 6;
  let lastTarget = -1;
  let stack = 0;
  const type = cfg.basicAttack?.damageType ?? 'arts';

  return {
    ...base,
    traitModifiers: (): readonly Modifier[] => {
      const mods: Modifier[] = [];
      if (talentAspd) mods.push(traitMod('aspd', talentAspd, 'talent:cammou'));
      return mods;
    },
    fire(ctx: BattleActions, active: boolean) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (target !== lastTarget) {
        lastTarget = target;
        stack = 0;
      }
      const scale = Math.min(maxScale, init + delta * stack);
      stack = Math.min(maxStack, stack + 1);
      if (active) strike(ctx, target, type, scale, 'skill');
      else strike(ctx, target, type, scale, 'attack', false, 0, 'attack.normal');
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `浮游单元按「同一目标连续命中叠伤」估算：${init.toFixed(2)} + ${delta.toFixed(2)}×层，上限 ${maxScale}（${maxStack} 层）`,
      '浮游单元被视为干员自身的普攻，未单独建模单元独立攻击频率/弹道；切换目标后会重置叠层',
      'S2「同步索敌攻击」的晕眩为控制，未计入 DPS；「攻击范围扩大」在单木桩下不改变伤害',
      '卫戍特质「休整期结束时使【奥术】层数+2」为盟约叠层，不直接产生伤害',
    ],
  };
};

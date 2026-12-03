import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { traitMod } from './helpers.ts';

/** 魔王：不攻击，只提供鼓舞；模组在范围内有 2 名以上友方时给自身 +8% 攻击。 */
export function cetsyr({ index, effects: e, stage }: OperatorConfig): OperatorMechanics {
  return {
    canAttack: () => false,
    fire() {},
    // 模组「范围内有 2 名以上友方」按 100% 覆盖率写死：只要装备了 X 模组就生效。
    traitModifiers: () => stage ? [traitMod('atkPct', 8, 'module:cetsyr')] : [],
    // S2：攻击力鼓舞（atkFinalAdd）；S3：生命上限鼓舞（hpFinalAdd）。窗口 = 技能持续时间。
    cast(ctx) {
      if (index < 2) return;
      const health = index === 3;
      const ratio = health ? e.max_hp! : e['attack@atk']!;
      ctx.inspire({
        k: health ? 'hpFinalAdd' : 'atkFinalAdd',
        v: ratio * (health ? ctx.selfMaxHp : ctx.selfAtk),
        src: 'skill:魔王',
        ratio,
        group: health ? 'inspire:hp' : 'inspire:atk',
      });
      if (!health) ctx.setDust(6);
    },
  };
}

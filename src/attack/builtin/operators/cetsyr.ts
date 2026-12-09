import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { strike, traitMod } from './helpers.ts';

/** 魔王：不攻击，只提供鼓舞；模组在范围内有 2 名以上友方时给自身 +8% 攻击。 */
export function cetsyr({ index, effects: e, stage }: OperatorConfig): OperatorMechanics {
  let dust = 3;
  let dustReturns: number[] = [];
  return {
    warnings: (ctx) => [
      '魔王的「休整期结束时核心盟约+20」未计入，层数请直接按含该加成的值填写',
      ...(index === 2 && ctx && !ctx.hasEventKind('dust-hit') ? ['魔王二技能微尘伤害需要 dust-hit 碰撞事件'] : []),
    ],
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
      if (!health) dust = 6;
    },
    update(ctx, active) {
      dustReturns = dustReturns.filter((time) => {
        if (ctx.time + 1e-8 < time) return true;
        dust = Math.min(active && index === 2 ? 6 : 3, dust + 1);
        return false;
      });
    },
    onBattleEvent(ctx, event, active) {
      if (event.kind === 'dust-hit' && index === 2 && active && dust > 0) {
        dust--;
        dustReturns.push(ctx.time + 6);
        strike(ctx, event.target, 'true', e.atk_scale!, 'skill');
      }
    },
  };
}

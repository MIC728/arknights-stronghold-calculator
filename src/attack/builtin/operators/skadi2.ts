import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 浊心斯卡蒂：S2「同葬无光之愿」攻击力/防御力 +60%，持续无限。
 *
 * S2 按常驻鼓舞估算，从 t=0 生效。64 技力启动尚未建模。
 */
export function skadi2({ index }: OperatorConfig): OperatorMechanics {
  return {
    canAttack: () => false,
    canCast: false,
    fire() {},
    battleStart(ctx) {
      if (index !== 2) return;
      ctx.inspire({ k: 'atkFinalAdd', v: 0.6 * ctx.selfAtk, src: 'skill:浊心斯卡蒂', ratio: 0.6, group: 'inspire:atk' });
      ctx.inspire({ k: 'defFinalAdd', v: 0.6 * ctx.selfDef, src: 'skill:浊心斯卡蒂', ratio: 0.6, group: 'inspire:def' });
    },
    warnings: () => index === 2 ? ['浊心斯卡蒂 S2 按常驻鼓舞估算（未模拟 64SP 启动）'] : [],
  };
}

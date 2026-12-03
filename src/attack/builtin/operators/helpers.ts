import type { DamageType, HitTag } from '../../../domain/damage.ts';
import type { Modifier } from '../../../domain/modifier.ts';
import type { BattleActions } from './types.ts';

export const mod = (k: Modifier['k'], v: number): Modifier => ({ k, v, src: 'skill' });
export const traitMod = (k: Modifier['k'], v: number, src: string): Modifier => ({ k, v, src });
export const strike = (ctx: BattleActions, target: number, type: DamageType, scale: number, tag: HitTag,
  additional = false, pen = 0, modelId?: string, atkBase?: number) =>
  ctx.attack(target, { type, scale, tag, additional, pen,
    ...(modelId ? { modelId } : {}), ...(atkBase !== undefined ? { atkBase } : {}) });

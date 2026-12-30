import type { BattleActions } from './types.ts';

/** garrison_142 / 144 是部署时发放的 30 秒增益，来源退场后仍按发放时的数值结算。 */
export function egirDeploymentBuff(ctx: BattleActions, golden: boolean | undefined, stat: 'atkPct' | 'aspd') {
  const amount = Math.floor((ctx.covenantStacks?.('egirShip') ?? 0) / (golden ? 10 : 20));
  if (!ctx.team || amount <= 0) return;
  const source = stat === 'atkPct' ? 'trait:ulpia' : 'trait:udflow';
  for (const { slotId, offset, inRange } of ctx.team.members()) {
    if (!inRange || (offset && Math.abs(offset.row) + Math.abs(offset.col) > 1)) continue;
    ctx.team.buff(slotId, stat, amount, 30, source);
  }
}

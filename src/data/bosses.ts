import json from './json/bosses.json' with { type: 'json' };
import type { TargetProfile } from '../domain/scenario.ts';
import type { TargetDefense, TargetImmunity } from '../domain/target.ts';

export type BossParty = 'single' | 'multi';

interface BossMode {
  readonly id: string;
  readonly name: string;
  readonly party: BossParty;
}

interface BossVariant {
  readonly levelFile: string;
  readonly def: number;
  readonly res: number;
  readonly elementRes: number;
  readonly elementBuildupRes?: number;
  readonly immunities: readonly TargetImmunity[];
  readonly defenses?: readonly (TargetDefense & { readonly condition?: boolean })[];
  readonly condition?: { readonly label: string; readonly initial: boolean };
  readonly note?: string;
}

interface Boss {
  readonly id: string;
  readonly enemyId: string;
  readonly name: string;
  readonly hidden: boolean;
  readonly hpByMode: Readonly<Partial<Record<string, number>>>;
  readonly variants: Readonly<Record<BossParty, BossVariant>>;
}

export interface BossSelection {
  readonly bossId: string;
  readonly modeId: string;
  /** 多人模式人数；单人忽略。缺省 1，UI 默认 4。 */
  readonly players?: number;
  readonly condition?: boolean;
}

const table = json as unknown as { readonly modes: readonly BossMode[]; readonly bosses: readonly Boss[] };
export const bosses = table.bosses;
const byBoss = new Map(bosses.map((boss) => [boss.id, boss]));
const byMode = new Map(table.modes.map((mode) => [mode.id, mode]));

export const modesForBoss = (id: string) => {
  const hpByMode = byBoss.get(id)?.hpByMode;
  return table.modes.filter(({ id: modeId }) => hpByMode?.[modeId] !== undefined);
};

export function resolveBoss(selection: BossSelection) {
  const boss = byBoss.get(selection.bossId);
  const mode = byMode.get(selection.modeId);
  const hp = boss?.hpByMode[selection.modeId];
  if (!boss || !mode || hp === undefined) return undefined;
  const variant = boss.variants[mode.party];
  const condition = selection.condition ?? variant.condition?.initial;
  const defenses = variant.defenses?.filter((rule) => rule.condition === undefined || rule.condition === condition);
  const players = mode.party === 'multi'
    ? Math.max(1, Math.min(4, Math.floor(selection.players ?? 1)))
    : 1;
  const totalHp = hp * players;
  const target: TargetProfile = {
    size: 'boss', hp: totalHp, def: variant.def, res: variant.res, elementRes: variant.elementRes,
    ...(variant.elementBuildupRes !== undefined ? { elementBuildupRes: variant.elementBuildupRes } : {}),
    immunities: variant.immunities, defenses,
    modelNotes: [
      ...(mode.party === 'multi'
        ? [`多人 ${players} 人：领袖生命 ${hp} × ${players} = ${totalHp}；多人共享血量与换场暂不结算。`]
        : []),
      ...(variant.note ? [variant.note] : []),
    ],
  };
  return { boss, mode, variant, condition, target };
}

export const bossImmunityLabels: Readonly<Record<TargetImmunity, string>> = {
  stunned: '晕眩', silenced: '沉默', asleep: '沉睡', frozen: '冻结', levitated: '浮空', disarmed: '缴械',
  feared: '恐惧', paralyzed: '麻痹', attracted: '牵引', teleported: '传送', groundBound: '地面束缚', rooted: '束缚',
};

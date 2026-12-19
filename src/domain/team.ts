import type { OperatorBuild } from './build.ts';

export interface GridPos {
  readonly row: number;
  readonly col: number;
}

export interface TeamMember {
  /** 稳定标识，例如 'subject' / 'm1' / 'm2' */
  readonly slotId: string;
  readonly build: OperatorBuild;
  readonly role: 'subject' | 'support';
  /** 用于吞噬等位置事件。 */
  readonly pos?: GridPos;
  /** 上下左右分别为 [-1,0]、[1,0]、[0,-1]、[0,1]。 */
  readonly facing?: readonly [row: number, col: number];
  /** 工作台直接指定身前一格的槽位，缺省时沿用坐标和朝向。 */
  readonly egirTarget?: string;
  /** 允许标明自选编队或其他干员的实战盟约。 */
  readonly covenantIds?: readonly string[];
  /** @deprecated 增益默认按理想范围覆盖。使用 alliesInRange 显式指定范围。 */
  readonly summonPos?: GridPos;
  /** 显式约束空间型增益的队友范围，缺省按全队覆盖。 */
  readonly alliesInRange?: readonly string[];
  /**
   * 暂时离场。离场成员不参与任何战斗（攻击/技能/天赋/光环/治疗/回技/受击/别队增益），
   * 但仍计入盟约人数、激活判定、精锐数与名册归属（提供盟约所需人数）。
   */
  readonly away?: boolean;

}

export interface TeamInput {
  readonly members: readonly TeamMember[];
  /** 默认取 role === 'subject' 的第一个成员 */
  readonly subjectSlotId?: string;
}

/** 空间型增益采用理想覆盖；来源对自身的资格由具体机制决定。 */
export const coversSupportRange = (granter: TeamMember, receiverSlotId: string): boolean =>
  granter.slotId === receiverSlotId || (granter.alliesInRange?.includes(receiverSlotId) ?? true);

export const subjectOf = (team: TeamInput): TeamMember => {
  // 未离场者优先：离场成员不参与战斗，不应被选为结算主体/技能主体。
  // 若显式 slot / role 命中离场成员，则在未离场者中退而求其次。
  if (team.subjectSlotId) {
    const hit = team.members.find((m) => m.slotId === team.subjectSlotId);
    if (hit && !hit.away) return hit;
  }
  const byRole = team.members.find((m) => m.role === 'subject' && !m.away);
  if (byRole) return byRole;
  // 全部离场时回退到原逻辑（slot → role → first），避免无成员可选。
  if (team.subjectSlotId) {
    const hit = team.members.find((m) => m.slotId === team.subjectSlotId);
    if (hit) return hit;
  }
  const anyRole = team.members.find((m) => m.role === 'subject');
  if (anyRole) return anyRole;
  const first = team.members[0];
  if (!first) throw new Error('TeamInput.members 不能为空');
  return first;
};

/** 单个干员的部署位（由数据层注入，避免 L1 依赖 L0） */
export type DeployPosition = 'RANGED' | 'MELEE' | 'ALL' | null;

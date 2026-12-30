import { seasonCovenantIds } from '../data/kits.ts';
import { allCovenants, getCovenant, getDeployPosition, getEquipment } from '../data/store.ts';
import type { CovenantMode, CovenantState, OperatorBuild, UrsusEstimate } from '../domain/build.ts';
import type { Modifier } from '../domain/modifier.ts';
import type { ScenarioProfile } from '../domain/scenario.ts';
import type { TeamMember } from '../domain/team.ts';
import { ALWAYS, fixed, FRAGILITY_OVERRIDE_KEY } from '../domain/target.ts';
import type { TargetModifierDraft } from '../domain/target.ts';
import { createClock, phaseSpans } from '../time/clock.ts';

/** 大盟约 = 数据表 `category: 'core'` 的全部条目；不要手写列表，避免漏掉新增核心盟约。 */
export const coreBonds = new Set(
  allCovenants().filter((c) => c.category === 'core').map((c) => c.id),
);

const globalBonds = new Set(['steadShip', 'deputShip', 'docShip', 'indomShip', 'skillfulShip']);
const threeMemberTiers = new Set(['preciShip', 'steadShip', 'deputShip', 'indomShip', 'docShip', 'arcaneShip']);
interface CovenantMember {
  readonly build: {
    readonly operatorId: string;
    readonly state: OperatorBuild['state'];
    readonly equipment?: readonly { readonly itemId: string }[];
  };
  readonly covenantIds?: readonly string[];
}

/** 变形同构体：携带者获得「同干员另一件装备」的户口（giveBondId）。 */
const MIMIC_BOND = 'gear_变形同构体';

const mimicBonds = (member: CovenantMember): readonly string[] => {
  const equipment = member.build.equipment;
  if (!equipment?.some((e) => e.itemId === MIMIC_BOND)) return [];
  return equipment
    .filter((e) => e.itemId !== MIMIC_BOND)
    .map((e) => getEquipment(e.itemId)?.bondId)
    .filter((bond): bond is string => Boolean(bond));
};

export const membership = (member: CovenantMember): readonly string[] => {
  const base = member.covenantIds ?? seasonCovenantIds(member.build.operatorId);
  const extra = mimicBonds(member);
  return extra.length ? [...new Set([...base, ...extra])] : base;
};

/** 激活判定人数：调和给核心盟约 +1 时 activationCount 已包含。 */
export const effectiveContributors = (state: CovenantState): number =>
  state.activationCount ?? state.contributors;

export function covenantTiers(id: string): readonly number[] {
  const basic = getCovenant(id)?.activateCount ?? 2;
  if (id === 'suntShip') return [basic, 5];
  if (coreBonds.has(id)) return [basic, 6];
  if (threeMemberTiers.has(id)) return [basic, 3];
  return [basic];
}

export function activeCovenants(members: readonly CovenantMember[], input: readonly CovenantState[],
  goldenCount: number, mode?: CovenantMode): Map<string, CovenantState> {
  const snapshots = new Map(input.map((c) => [c.id, c]));
  if (mode === 'manual') return snapshots;

  const byId = new Map<string, Set<string>>();
  for (const member of members) {
    for (const id of membership(member)) {
      const names = byId.get(id) ?? new Set<string>();
      names.add(member.build.operatorId);
      byId.set(id, names);
    }
  }
  const ids = new Set([...byId.keys(), ...snapshots.keys(), 'suntShip']);
  const harmony = mode === 'auto' ? byId.has('maniShip') : snapshots.get('maniShip')?.active ?? byId.has('maniShip');
  const states = new Map<string, CovenantState>();
  for (const id of ids) {
    const snapshot = snapshots.get(id);
    if (snapshot && mode === undefined) {
      states.set(id, snapshot);
      continue;
    }
    const contributors = id === 'suntShip' ? goldenCount : byId.get(id)?.size ?? 0;
    const required = covenantTiers(id)[0]!;
    const activationCount = contributors + Number(coreBonds.has(id) && harmony);
    const active = id === 'soloShip' ? contributors === 1 : activationCount >= required;
    states.set(id, { id, active, contributors,
      ...(activationCount !== contributors ? { activationCount } : {}),
      stacks: snapshot?.stacks ?? 0 });
  }
  return states;
}

/**
 * 卫戍特质强化乌萨斯临时层数（客户端 `garrison_23_a/b`）。
 * 普通（a）每次击倒 +2、6 名不同乌萨斯时再 +2 → 4/6；精锐（b）+4 → 6/8。
 */
const URSUS_KILL_BONUS: Readonly<Record<string, { normal: number; golden: number }>> = {
  char_4247_oxi: { normal: 2, golden: 4 },
};

/** 层数由开战快照给定。乌萨斯的临时层按独立估计并入计算。 */
export function estimateUrsusStacks(
  state: CovenantState | undefined,
  estimate?: UrsusEstimate,
  members: readonly CovenantMember[] = [],
): number {
  if (!estimate) return 0;
  const six = (state ? effectiveContributors(state) : 0) >= 6;
  let bonus = 0;
  for (const member of members) {
    const table = URSUS_KILL_BONUS[member.build.operatorId];
    if (!table) continue;
    bonus = Math.max(bonus, member.build.state === 'golden' ? table.golden : table.normal);
  }
  const perKill = estimate.stacksPerKill ?? (six ? 4 : 2) + bonus;
  const temporary = estimate.kills * perKill;
  if (![estimate.kills, perKill, temporary].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('乌萨斯击倒数和每次临时层数必须为非负整数，且乘积须在安全整数范围');
  }
  return state?.active ? temporary : 0;
}

export function receivesCovenant(receiver: TeamMember, state: CovenantState): boolean {
  if (!state.active) return false;
  if (state.id === 'suntShip') return receiver.build.state === 'golden';
  if (globalBonds.has(state.id)) return true;
  const own = membership(receiver);
  if (state.id === 'soloShip') return state.contributors === 1 && own.includes(state.id);
  if (state.id === 'preciShip') {
    // 精准成员本人**不分部署位**都吃（地面干员转职精准后也生效）；
    // 非成员只有在 3 名精准时才作为「全部远程」的扩展目标吃到。
    if (own.includes(state.id)) return true;
    const position = getDeployPosition(receiver.build.operatorId);
    return (position === 'RANGED' || position === 'ALL') && effectiveContributors(state) >= 3;
  }
  return own.includes(state.id) || (coreBonds.has(state.id) && own.includes('maniShip'));
}

export const RAID_TEAM_STACKS = 50;

export function additionalCovenantMods(states: ReadonlyMap<string, CovenantState>): Modifier[] {
  const raid = states.get('raidShip');
  if (raid?.active && raid.stacks >= RAID_TEAM_STACKS) {
    return [{ k: 'aspd', v: 50, src: 'covenant:raidShip' }];
  }
  return [];
}

export const arcaneShredCap = (state?: CovenantState): number =>
  state?.active && effectiveContributors(state) >= 3 ? Math.min(100, 30 + state.stacks * 0.05) : 0;

export const siracusaDeploymentDuration = (stacks: number): number => 32 + 0.4 * stacks;

/** 卡西米尔加攻使用固定的开战部署次数。叙拉古的攻速随部署窗口结束。 */
export function deploymentCovenantMods(states: readonly CovenantState[], at: number, deployedCount: number): Modifier[] {
  const mods: Modifier[] = [];
  const siracusa = states.find((state) => state.id === 'siracusaShip' && state.active);
  if (siracusa && at >= 0 && at < siracusaDeploymentDuration(siracusa.stacks)) {
    mods.push({ k: 'aspd', v: 25 + 0.8 * siracusa.stacks, src: 'covenant:siracusaShip' });
  }
  const kazimierz = states.find((state) => state.id === 'kazimierzShip' && state.active);
  if (kazimierz) {
    if (!Number.isSafeInteger(deployedCount) || deployedCount < 0) {
      throw new Error('卡西米尔部署次数必须为非负整数');
    }
    const atkPct = Math.min(20 * deployedCount, 50 + kazimierz.stacks);
    if (atkPct > 0) mods.push({ k: 'atkPct', v: atkPct, src: 'covenant:kazimierzShip' });
  }
  return mods;
}

/** 迅捷：一级回 12 点（游戏内文本已确认：技能结束时立刻回复 12 点技力）。 */
export const SWIFT_OWN_RECOVERY = 12;
/** 迅捷：40 层时所有干员额外回 15 点。 */
export const SWIFT_TEAM_RECOVERY = 15;
export const SWIFT_TEAM_STACKS = 40;

/** 概率 = (20 + 0.35 × 层数)%；原文无封顶，概率本身按 100% 封顶。 */
export const swiftProbability = (stacks: number): number =>
  Math.min(1, Math.max(0, 0.2 + 0.0035 * stacks));

/**
 * 迅捷技能结束时的期望回技力。
 *
 * 一级：迅捷干员以 p 回 12；二级（40 层）：所有干员以同概率额外回 15。
 * 两次判定按**独立**处理（PRTS 未说明是独立还是同一次判定，先按“额外”取独立）。
 * remaining 是当前离满技力还差多少；每个结果各自截断。
 */
export const swiftRecovery = (
  state: CovenantState | undefined,
  isSwiftMember: boolean,
  remaining: number,
  random?: (kind: 'own' | 'team') => number,
  observe?: (p: number, draws: number) => void,
): number => {
  if (!state?.active || remaining <= 0) return 0;
  const p = swiftProbability(state.stacks);
  const own = isSwiftMember ? SWIFT_OWN_RECOVERY : 0;
  const team = state.stacks >= SWIFT_TEAM_STACKS ? SWIFT_TEAM_RECOVERY : 0;
  if (own === 0 && team === 0) return 0;
  if (p === 1) return Math.min(remaining, own + team);
  if (p === 0) return 0;
  observe?.(p, Number(own > 0) + Number(team > 0));
  if (random) {
    const first = own && random('own') < p ? own : 0;
    const second = team && random('team') < p ? team : 0;
    return Math.min(remaining, first + second);
  }
  // 恰好一次成功：own-only 或 team-only（两者互斥，期望相加）。
  const exactlyOne = p * (1 - p) * (Math.min(remaining, own) + Math.min(remaining, team));
  // 两次都成功。
  const both = p * p * Math.min(remaining, own + team);
  return exactlyOne + both;
};

export const covenantSkillCost = (member: TeamMember, state: CovenantState | undefined, cost: number): number =>
  state && effectiveContributors(state) >= 5 && cost > 0 && receivesCovenant(member, state)
    ? Math.max(1, Math.ceil(cost * 0.7)) : cost;

/** 三坚守有受击记录时按来源建窗口，木桩可改用指定覆盖率。 */
export function steadfastFragility(state: CovenantState | undefined, members: readonly TeamMember[],
  scenario: ScenarioProfile) {
  const byTarget = new Map<number, TargetModifierDraft[]>();
  if (!state?.active || effectiveContributors(state) < 3) return { byTarget };

  const slots = new Set(members.filter((m) => membership(m).includes('steadShip')).map((m) => m.slotId));
  const clock = createClock(scenario, scenario.rounding);
  const rounds = scenario.battle?.resetEachPhase ? phaseSpans(scenario) : [];
  const draft = { k: 'fragility', v: 40, name: FRAGILITY_OVERRIDE_KEY, src: 'covenant:steadShip', uptime: ALWAYS } as const;
  const defeatedAt = new Map<string, number>();
  for (const event of [...(scenario.battle?.events ?? [])].sort((a, b) => a.at - b.at)) {
    if (!('slotId' in event) || !slots.has(event.slotId)) continue;
    const round = rounds.find((p) => event.at >= p.start && event.at < p.end);
    const roundStart = round?.start ?? 0;
    if ((defeatedAt.get(event.slotId) ?? -Infinity) >= roundStart) continue;
    if (event.kind === 'knockout') defeatedAt.set(event.slotId, event.at);
    if (event.kind !== 'hit-by' && event.kind !== 'lethal-hit') continue;
    const entries = byTarget.get(event.target) ?? [];
    const start = clock.snapTime(event.at);
    entries.push({ ...draft, start, end: Math.min(start + 5, round?.end ?? Infinity) });
    byTarget.set(event.target, entries);
  }
  if (byTarget.size) return { byTarget };
  // 木桩没有受击事件时，默认按 100% 覆盖；steadfastUptime 作为线性覆盖率参数。
  const uptime = scenario.battle?.steadfastUptime ?? 1;
  return { byTarget, fallback: { ...draft, uptime: fixed(uptime) } };
}

export const swiftExpectedRecovery = (state: CovenantState | undefined, member: boolean, remaining: number) =>
  swiftRecovery(state, member, remaining);

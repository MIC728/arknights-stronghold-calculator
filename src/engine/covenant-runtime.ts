import type { ScenarioProfile } from '../domain/scenario.ts';
import type { CovenantState } from '../domain/build.ts';
import type { Hit } from '../domain/damage.ts';
import type { TeamMember } from '../domain/team.ts';
import { baseAttack } from '../resolve/fold.ts';
import type { Actor } from './battle-setup.ts';
import type { BattleStats } from './attack-driver.ts';
import { effectiveContributors, membership, receivesCovenant, siracusaDeploymentDuration } from '../resolve/covenant-state.ts';

export interface IberiaDot {
  cachedAtk?: number;
  stacks: number;
  next: number;
  end: number;
  applications: { end: number; weight: number }[];
}

export function applyIberiaDot<TSource>(
  iberiaDots: Map<TSource, IberiaDot>,
  source: TSource,
  now: number,
  landedWeight: number,
  eps: number,
): void {
  let dot = iberiaDots.get(source);
  if (!dot || now + eps >= dot.end) {
    dot = { stacks: 0, next: now + 1, end: now + 10, applications: [] };
    iberiaDots.set(source, dot);
  }
  dot.applications = dot.applications.filter((application) => !(now + eps >= application.end));
  // 同一来源对同一目标在 0.2 秒内至多施加一次。期望命中按概率占用冷却。
  const available = Math.max(0, 1 - dot.applications.reduce((sum, application) => sum + application.weight, 0));
  const weight = Math.min(1, landedWeight) * available;
  if (weight <= eps) return;
  dot.applications.push({ end: now + 0.2, weight });
  dot.stacks = Math.min(10, dot.stacks + weight);
  dot.end = now + 10;
}

export class SargonTracker {
  private readonly expirations: number[] = [];
  private readonly duration: number;

  constructor(duration: number) {
    this.duration = duration;
  }

  recordCast(now: number): void {
    this.expirations.push(now + this.duration);
    if (this.expirations.length > 25) this.expirations.shift();
  }

  prune(now: number, eps: number): void {
    while (this.expirations.length > 0 && now + eps >= this.expirations[0]!) {
      this.expirations.shift();
    }
  }

  get activeStacks(): number {
    return this.expirations.length;
  }
}

export interface PostHitCovenantContext {
  readonly now: number;
  readonly member: TeamMember;
  readonly landedWeight: number;
  readonly weaknessAll: boolean;
  readonly customWeakness: boolean;
  readonly liveAtk: number;
  readonly lastCastAt: number;
  readonly arcane?: CovenantState;
  readonly arcaneDamage?: Pick<Hit, 'type' | 'atkScale'>;
  readonly siracusaPower?: CovenantState;
  readonly siracusaStacks: number;
  readonly kazimierzPower?: CovenantState;
  readonly kazimierzDamageScale: number;
}

export interface PostHitCovenantStrike {
  readonly hit: Hit;
  readonly applyModifiers: boolean;
  readonly weight: number;
}

/** 计算主命中结算后触发的盟约附伤（奥术 / 叙拉古六人 / 卡西米尔六人）。 */
export function resolvePostHitCovenantHits(ctx: PostHitCovenantContext): PostHitCovenantStrike[] {
  const out: PostHitCovenantStrike[] = [];
  if (ctx.arcane && ctx.arcaneDamage && receivesCovenant(ctx.member, ctx.arcane)) {
    out.push({
      hit: {
        t: ctx.now,
        ...ctx.arcaneDamage,
        isAdditional: true,
        tags: ['proc'],
        modelId: 'covenant:arcaneShip',
        ...((ctx.weaknessAll || ctx.customWeakness) ? { weakness: true } : {}),
      },
      applyModifiers: true,
      weight: ctx.landedWeight,
    });
  }
  // 按普通伤害逐段判定，包含技能释放的浮游单元等独立命中。
  if (ctx.siracusaPower &&
      ctx.now < siracusaDeploymentDuration(ctx.siracusaStacks) + 10 &&
      receivesCovenant(ctx.member, ctx.siracusaPower)) {
    out.push({
      hit: {
        t: ctx.now,
        type: 'true',
        atkScale: 0,
        flat: 5000 + 50 * ctx.siracusaStacks,
        isAdditional: true,
        tags: ['proc'],
        modelId: 'covenant:siracusaShip',
      },
      applyModifiers: true,
      weight: ctx.landedWeight * 0.03,
    });
  }
  if (ctx.kazimierzPower &&
      ctx.now < ctx.lastCastAt + 30 &&
      receivesCovenant(ctx.member, ctx.kazimierzPower)) {
    // AdvancedApplyDamage 取来源实时攻击力，且关闭攻击方 ON_CALCULATE_DAMAGE。
    out.push({
      hit: {
        t: ctx.now,
        type: 'true',
        atkScale: ctx.kazimierzDamageScale,
        atkBase: ctx.liveAtk,
        isAdditional: true,
        tags: ['proc'],
        modelId: 'covenant:kazimierzShip',
      },
      applyModifiers: false,
      weight: ctx.landedWeight,
    });
  }
  return out;
}

/** 解析阿戈尔吞噬链，按顺位返回沿朝向被吞噬的干员列表。 */
export function resolveAegirDevourChain(
  eater: TeamMember,
  activeMembers: readonly TeamMember[],
  eaten: ReadonlySet<string> = new Set(),
): TeamMember[] {
  const victims: TeamMember[] = [];
  const seen = new Set([eater.slotId]);
  let source = eater;
  while (true) {
    const { pos, facing, egirTarget } = source;
    const victim = egirTarget ? activeMembers.find(m => m.slotId === egirTarget)
      : pos && facing && activeMembers.find(m => m.pos?.row === pos.row + facing[0] && m.pos.col === pos.col + facing[1]);
    if (!victim || eaten.has(victim.slotId) || seen.has(victim.slotId)) break;
    seen.add(victim.slotId);
    victims.push(victim);
    if (!membership(victim).some(id => id === 'egirShip' || id === 'maniShip')) break;
    source = victim;
  }
  return victims;
}

/** 所有来源先发放标记、读取白值，再逐个结算 5000 流失。仅开场吞噬涉及复活。 */
export function applyEgirDevour(state: CovenantState | undefined, actors: readonly Actor[],
  stats: (unit: Actor) => BattleStats) {
  if (!state?.active) return;
  const ordered = [...actors].sort((a, b) => (a.member.pos?.col ?? 0) - (b.member.pos?.col ?? 0)
    || (a.member.pos?.row ?? 0) - (b.member.pos?.row ?? 0));
  const roster = ordered.map(a => a.member);
  const slots = new Map(ordered.map(a => [a.member.slotId, a]));
  const marks = new Map<Actor, Set<string>>();
  const victims: Actor[] = [];
  for (const source of ordered) {
    if (!receivesCovenant(source.member, state)) continue;
    // 不反向标记已经标记自己的干员。多个来源可以各自获得同一目标的白值。
    const chain = resolveAegirDevourChain(source.member, roster, marks.get(source));
    if (chain.length) source.ownWarnings.add('阿戈尔吞噬只继承基础攻击力，未模拟阻挡数变化。盟约层数使用输入值。');
    for (const member of chain) {
      const victim = slots.get(member.slotId)!;
      const owners = marks.get(victim) ?? new Set<string>();
      owners.add(source.member.slotId);
      marks.set(victim, owners);
      victims.push(victim);
      const mult = stats(victim).live.reduce((n, m) => m.k === 'atkBaseMult' ? n * m.v : n, 1);
      const v = baseAttack(victim.frame.atk, mult);
      source.buffs.push({ k: 'atkFinalAdd', v, src: 'covenant:egirShip' });
    }
  }
  let revives = effectiveContributors(state) >= 6 ? 3 : 0;
  const loss = new Map<Actor, number>();
  const defeated = new Set<Actor>();
  for (const victim of victims) {
    // 首次击倒会清除该目标尚未触发的标记，包含复活的情况。
    if (defeated.has(victim)) continue;
    const damage = (loss.get(victim) ?? 0) + 5000;
    loss.set(victim, damage);
    if (damage < stats(victim).maxHp) continue;
    defeated.add(victim);
    if (revives && receivesCovenant(victim.member, state)) {
      revives--;
      victim.ownWarnings.add('阿戈尔吞噬后立即复活，按保留开场状态估算。');
    } else {
      victim.alive = false;
      victim.deadAt = 0;
      victim.ownWarnings.add('开场被阿戈尔吞噬击倒，本场无法继续输出。');
    }
  }
}

export function indomWarning(scenario: ScenarioProfile, indom?: CovenantState): string | null {
  const count = indom?.active ? effectiveContributors(indom) : 0;
  if (count === 2) {
    const chance = Math.min(100, 18 + 0.4 * indom!.stacks);
    return `不屈 2 人档：地面干员被击倒时按 ${chance}% 概率立即再部署；不回技力，木桩不模拟概率复活。`;
  }
  if (count >= 3) {
    const interval = scenario.battle?.indomKnockoutInterval ?? 0;
    const explicit = scenario.battle?.events?.some((event) => event.kind === 'knockout');
    if (!(interval > 0)) return '不屈 3 人档：需显式 knockout 事件或设置「地面击倒间隔」才会触发全队 +5 技力。';
    if (explicit) return '不屈 3 人档：场景已有显式 knockout 事件，地面击倒间隔参数不生效。';
    return `不屈 3 人档：按「地面击倒间隔 ${interval}s」周期性给全队 +5 技力（近似场上近战炮灰倒地）。`;
  }
  return null;
}

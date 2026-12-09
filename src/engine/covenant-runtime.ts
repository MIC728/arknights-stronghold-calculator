import type { CovenantState } from '../domain/build.ts';
import type { Hit } from '../domain/damage.ts';
import type { TeamMember } from '../domain/team.ts';
import { membership, receivesCovenant, siracusaDeploymentDuration } from '../resolve/covenant-state.ts';

export interface IberiaDot {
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
  readonly cardAtk: number;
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
    // AdvancedApplyDamage 取卡面攻击，且关闭攻击方 ON_CALCULATE_DAMAGE。
    out.push({
      hit: {
        t: ctx.now,
        type: 'true',
        atkScale: ctx.kazimierzDamageScale,
        atkBase: ctx.cardAtk,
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
): TeamMember[] {
  const victims: TeamMember[] = [];
  const seen = new Set([eater.slotId]);
  let source = eater;
  while (source.pos && source.facing) {
    const { row, col } = source.pos;
    const [dr, dc] = source.facing;
    const victim = activeMembers.find((m) => m.pos?.row === row + dr && m.pos?.col === col + dc);
    if (!victim || seen.has(victim.slotId)) break;
    seen.add(victim.slotId);
    victims.push(victim);
    if (!membership(victim).includes('egirShip')) break;
    source = victim;
  }
  return victims;
}

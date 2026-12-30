import type { HitExpectation } from '../attack/builtin/operators/types.ts';
import type { CovenantState } from '../domain/build.ts';
import type { DamageAtom, Hit } from '../domain/damage.ts';
import type { ScenarioProfile } from '../domain/scenario.ts';
import type { TargetState } from '../domain/target.ts';
import { targetImmune } from '../domain/target.ts';
import { covenantAdditionalDamage } from '../resolve/covenant-hooks.ts';
import { arcaneShredCap, effectiveContributors } from '../resolve/covenant-state.ts';
import type { Actions } from './action-context.ts';
import { settleCustomHits } from './additional-damage.ts';
import type { TimedDamage } from './aggregate.ts';
import type { BattleStats } from './attack-driver.ts';
import type { Actor, Enemy } from './battle-setup.ts';
import { resolvePostHitCovenantHits } from './covenant-runtime.ts';
import type { SettledDamage } from './target.ts';
import { isFloored, settleDamage, settleDamageFromAtoms, unattributedDamageStats, zeroCappedDamage } from './target.ts';

interface DamageContext {
  scenario: ScenarioProfile;
  covenants: ReadonlyMap<string, CovenantState>;
  goldenCount: number;
  enemies: readonly Enemy[];
  attackListeners: readonly Actor[];
  actions: Actions;
  time(): number;
  targets(): number[];
  targetAt(id: number): TargetState;
  stats(actor: Actor, target: TargetState): BattleStats;
  active(actor: Actor): boolean;
  allocateCorrelationId(): number;
  recordDamage(actor: Actor, hit: Hit, damage: SettledDamage, weight: number, castIndex?: number | null,
    primary?: boolean, correlationId?: number, exclusiveRoll?: number): TimedDamage & SettledDamage & { correlationId?: number } | undefined;
  subtractHp(id: number, amount: number, actor: Actor, hit: Hit): void;
  applyIberia(actor: Actor, enemy: Enemy, weight: number): void;
  applyYan?(actor: Actor, id: number, atk: number, weight: number): void;
  applyBurning(actor: Actor, id: number, amount: number, modelId?: string, castIndex?: number | null): void;
  casting(): Actor | undefined;
  flooredHit: boolean;
}

export function createDamageResolver(ctx: DamageContext) {
  const { scenario, covenants, goldenCount, enemies, attackListeners, actions, targets, targetAt, stats,
    active, allocateCorrelationId, recordDamage, subtractHp, applyIberia, applyBurning } = ctx;
  const arcane = covenants.get('arcaneShip');
  const arcaneCap = arcaneShredCap(arcane);
  const arcaneDamage = arcane && covenantAdditionalDamage(arcane, goldenCount);
  const siracusa = covenants.get('siracusaShip');
  const siracusaPower = siracusa?.active && effectiveContributors(siracusa) >= 6 ? siracusa : undefined;
  const kazimierz = covenants.get('kazimierzShip');
  const kazimierzPower = kazimierz?.active && effectiveContributors(kazimierz) >= 6 ? kazimierz : undefined;
  const kazimierzDamageScale = 0.55;
  /** 临时模式：单发伤害 >= 30 万时整段清 0（按加权前单发伤害判定）。 */
  const damageCapZero = scenario.battle?.damageCapZero === true;
  type CoFatedSpec = {
    readonly parentAtoms: readonly DamageAtom[];
    readonly scaleProb: number;
    readonly correlationId: number;
    readonly inheritCritical?: boolean;
    readonly exclusiveRoll?: number;
  };
  const takeDamage = (a: Actor, id: number, hit: Hit, applyModifiers = true, expectation?: HitExpectation,
    castIndex?: number | null, returnHpLoss = false, primaryAttack = false, coFated?: CoFatedSpec): number => {
    const now = ctx.time();
    const enemy = enemies[id];
    const weight = expectation?.weight ?? 1;
    if (!enemy || enemy.hp <= 0 || weight <= 0) return 0;
    const target = targetAt(id);
    const extraHits = hit.isAdditional ? undefined : a.customExtras.hits;
    const directScales = hit.isAdditional ? undefined : a.customExtras.direct;
    const liveAttributes = applyModifiers || directScales || extraHits?.length ? stats(a, target) : unattributedDamageStats;
    const attributes = applyModifiers ? liveAttributes : unattributedDamageStats;
    const source = hit.skipSourceEvents
      ? { ...unattributedDamageStats, pen: attributes.pen, ignoreDefPct: attributes.ignoreDefPct } : attributes;
    const sourceEvents = applyModifiers && !hit.skipSourceEvents;
    const direct = directScales && { scales: directScales, atk: sourceEvents ? undefined : liveAttributes.atk };
    const damageHit = sourceEvents && !hit.skipModifierEvents ? a.kit.modifyDamageHit?.(id, hit) ?? hit : hit;
    if (!ctx.flooredHit && applyModifiers && (scenario.battle?.coverage?.paralysis ?? 1) < 1 &&
        !targetImmune(scenario.target, 'paralyzed') &&
        isFloored(damageHit, source, target, scenario.formula, direct)) ctx.flooredHit = true;
    const equipmentProcs = sourceEvents ? a.equipment.beforeDamage(hit) : [];
    const settled = coFated
      ? settleDamageFromAtoms(damageHit, source, target, scenario.formula, coFated.parentAtoms, {
          scaleProb: coFated.scaleProb, inherit: coFated.inheritCritical ? 'critical' : 'none',
          procs: equipmentProcs, direct,
        })
      : settleDamage(damageHit, source, target, scenario.formula, equipmentProcs, weight, direct,
          expectation?.branches, expectation?.critical);
    const damage = zeroCappedDamage(settled, weight, damageCapZero);
    const { amount } = damage;
    const landedWeight = weight * (damage.hitChance ?? 1);
    let eventCorrelationId = coFated?.correlationId;
    let recordedEntry: (TimedDamage & SettledDamage & { castIndex?: number; correlationId?: number }) | undefined;
    const ensureCorrelationId = () => {
      if (eventCorrelationId === undefined) {
        eventCorrelationId = allocateCorrelationId();
        if (recordedEntry) recordedEntry.correlationId = eventCorrelationId;
      }
      return eventCorrelationId;
    };
    const reportedDamage = returnHpLoss ? Math.min(amount, enemy.hp) : amount;
    if (amount > 0) {
      if (attackListeners.length && !hit.skipModifierEvents && !hit.isAdditional &&
          (hit.normalAttack ?? (hit.tags.includes('attack') || hit.tags.includes('skill')))) {
        for (const listener of attackListeners) {
          if (listener.alive && active(listener) && enemy.hp > 0) {
            listener.kit.onTeamAttack!(actions(listener), id, a.member.build.operatorId, landedWeight, a.member.slotId);
          }
        }
      }
      subtractHp(id, amount, a, hit);
      recordedEntry = recordDamage(a, hit, damage, weight, castIndex, primaryAttack, eventCorrelationId, coFated?.exclusiveRoll);
    }
    if (amount <= 0) return 0;
    const parentAtoms = damage.atoms ?? [];
    const triggerWeight = parentAtoms.reduce((sum, atom) => sum + (atom.damage > 0 ? atom.prob : 0), 0);
    if (extraHits?.length) {
      settleCustomHits(extraHits, now, liveAttributes, () => targetAt(id), scenario.formula, parentAtoms,
        triggerWeight, damageCapZero, (extraHit, extraDamage) => {
          subtractHp(id, extraDamage.amount, a, extraHit);
          recordDamage(a, extraHit, extraDamage, triggerWeight, castIndex, false, ensureCorrelationId());
        });
    }
    if (hit.skipModifierEvents) return reportedDamage;
    if (arcaneCap > 0 && hit.type !== 'element') {
      enemy.arcaneShred = Math.min(enemy.arcaneShred + landedWeight, arcaneCap);
    }
    if (sourceEvents && enemy.hp > 0) {
      a.kit.onDamageDealt?.(actions(a), id, hit, damage.byType.arts, landedWeight,
        castIndex ?? (castIndex === null || (ctx.casting() !== a && !active(a)) ? null : a.casts.length - 1));
      applyBurning(a, id, a.equipment.burningBuildup(hit, damage.byType.arts), undefined, castIndex);
      // 装备追加命中（骨刺刀/天马之耀）：各自带 modelId，便于 byModel 拆分。
      // 干员声明 `weaknessAll`（形意洞照）时，这些引擎自产的段同样是弱点伤害。
      // 干员的暴击期望（如克莱门莎天赋）同样作用于装备追加段与溅射段。
      for (const spec of a.equipment.additional(hit)) {
        if (enemy.hp <= 0) break;
        const extra: Hit = { t: now, type: spec.type, atkScale: spec.atkScale,
          isAdditional: true, tags: ['proc'], modelId: spec.modelId,
          ...((a.equipment.weakness || a.kit.weaknessAll || a.customWeakness) ? { weakness: true } : {}) };
        const extraTarget = targetAt(id);
        const settledExtra = settleDamageFromAtoms(extra, source, extraTarget, scenario.formula, parentAtoms,
          { inherit: 'critical' });
        const extraDamage = zeroCappedDamage(settledExtra, triggerWeight, damageCapZero);
        if (extraDamage.amount <= 0) continue;
        subtractHp(id, extraDamage.amount, a, extra);
        recordDamage(a, extra, extraDamage, triggerWeight, castIndex, false, ensureCorrelationId());
      }
      // 动能轰击弩：攻速叠满后按概率对范围内随机敌人追加一次物理伤害。
      // 随机目标按期望分摊到各目标；追加段 isAdditional 防止递归触发装备效果。
      for (const spec of a.equipment.splash(hit, a.attacks, targets())) {
        takeDamage(a, spec.target, { t: now, type: spec.type, atkScale: spec.atkScale,
          isAdditional: true, tags: ['proc'], modelId: spec.modelId,
          ...((a.equipment.weakness || a.kit.weaknessAll || a.customWeakness) ? { weakness: true } : {}) }, true,
          { weight: spec.weight * triggerWeight }, castIndex, false, false, {
            parentAtoms,
            scaleProb: spec.weight,
            correlationId: ensureCorrelationId(),
            inheritCritical: true,
            exclusiveRoll: spec.rollIndex,
          });
      }
    }
    if (sourceEvents && !hit.isAdditional) {
      ctx.applyYan?.(a, id, liveAttributes.atk, triggerWeight);
      applyIberia(a, enemy, landedWeight);
      const postHits = resolvePostHitCovenantHits({
        now,
        member: a.member,
        landedWeight: triggerWeight,
        weaknessAll: Boolean(a.kit.weaknessAll),
        customWeakness: a.customWeakness,
        liveAtk: liveAttributes.atk,
        lastCastAt: a.casts.at(-1) ?? 0,
        arcane,
        arcaneDamage,
        siracusaPower,
        siracusaStacks: siracusaPower ? Math.max(0, siracusaPower.stacks) : 0,
        kazimierzPower,
        kazimierzDamageScale,
      });
      for (const procHit of postHits) {
        if (procHit.weight <= 0) continue;
        takeDamage(a, id, procHit.hit, procHit.applyModifiers, { weight: procHit.weight },
          castIndex, false, false, {
            parentAtoms, scaleProb: procHit.weight / triggerWeight, correlationId: ensureCorrelationId(),
          });
      }
    }
    return reportedDamage;
  };
  return takeDamage;
}

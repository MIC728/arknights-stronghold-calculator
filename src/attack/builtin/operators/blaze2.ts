import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, traitMod } from './helpers.ts';

const EPS = 1e-8;
const BURNING = 'blaze2.burning';
const MODULE = 'module:blaze2';
const AURA_RELEASE = 14 / 30;
const AURA_CAST_TIME = 38 / 30;
const S2_BEGIN = 10 / 30;
const S3_BEGIN = 12 / 30;
const S3_TRAVEL = 0.3;

type AuraAnchor = ReturnType<BattleActions['auraAnchor']>;
interface FireCircle {
  readonly anchor: AuraAnchor;
  readonly atk: number;
  readonly end: number;
  readonly castIndex?: number;
  next: number;
}
interface S3Projectile {
  readonly target: number;
  readonly at: number;
  readonly castIndex?: number;
}

export function blaze2({ index, stage, moduleType, effects: e, talents = {} }: OperatorConfig): OperatorMechanics {
  const x = stage > 0 && moduleType === 'X';
  const y = stage > 0 && moduleType === 'Y';
  const talentScale = x && stage >= 2 ? stage === 2 ? 3.9 : 4.2 : talents.ep_damage_scale ?? 0;
  const moduleAtk = x && stage >= 2 ? stage === 2 ? 5 : 10 : 0;
  let moduleAtkEnd = -Infinity;
  let garrisonLayers = 0;
  let nextLifeLoss = Infinity;
  let nextAura = Infinity;
  let attackResumes = 0;
  let s2Starts = Infinity;
  let attackReady = true;
  const circles = new Map<string, FireCircle>();
  const trails = new Map<number | string, number>();
  const projectiles: S3Projectile[] = [];
  const tile = (ctx: BattleActions, target: number) => ctx.targetTile?.(target) ?? target;

  const tickTrail = (ctx: BattleActions, burnedTile: string | number) => {
    for (const target of ctx.targets) {
      if (tile(ctx, target) !== burnedTile) continue;
      const hpLoss = ctx.attack(target, {
        type: 'arts', scale: e.atk_scale!, tag: 'dot', modelId: 'blaze2.s2.trail', returnHpLoss: true,
      });
      ctx.accumulateBurning(hpLoss * e.element_damage_scale!, 0, BURNING, target);
    }
  };

  return {
    ...(index === 1 && {
      lingeringEffect: true,
      recoveryBlock: () => AURA_CAST_TIME,
      skillExtend: (ctx) => Math.ceil((AURA_RELEASE - EPS) / ctx.frameStep) * ctx.frameStep,
    }),
    ...(index === 2 && { resetAttackOnCast: true, skillExtend: () => S2_BEGIN }),
    ...(index === 3 && { resetAttackOnCast: true, rounds: e['attack@trigger_time'], consumeRoundOnAttack: true, deferAmmoFinish: true }),
    activeModifiers: () => index === 1 ? [] : [
      mod('atkPct', e.atk! * 100),
      mod('intervalAdd', e.base_attack_time!),
    ],
    traitModifiers: ({ at, targetBursting }) => [
      ...(at + EPS < moduleAtkEnd ? [traitMod('atkPct', moduleAtk, MODULE)] : []),
      ...(x && targetBursting ? [traitMod('damageMultIndependent', 1.1, MODULE)] : []),
    ],
    ...(y && { spRecoveryPerSecond: (ctx) => ctx.targets.some((id) => ctx.bursting(id)) ? 0.2 : 0 }),
    beforeBurningBurst(ctx, active) {
      // 事件 81 早于 69；EXTEND 续加持续时间，只有一个攻击力状态。
      if (moduleAtk) moduleAtkEnd = Math.max(ctx.time, moduleAtkEnd) + 10;
      if (index === 3 && active) ctx.restoreSkillRounds(e.ammo_recover!);
    },
    onElementBurst(ctx, target, kind) {
      if (kind === 'burning2' && talentScale) {
        ctx.attack(target, { type: 'element', scale: talentScale, tag: 'proc', modelId: 'blaze2.t1' });
      }
      const layers = Math.min(talents.bond_add_count ?? 0, (talents.max_add_count_per_battle ?? 0) - garrisonLayers);
      if (!ctx.targets.includes(target) || layers <= 0) return;
      garrisonLayers += layers;
      ctx.addRoundCovenantStacks('yanShip', layers);
      ctx.addRoundCovenantStacks('victoriaShip', layers);
    },
    cast(ctx) {
      if (index === 1) {
        nextAura = ctx.time + AURA_RELEASE;
        attackResumes = ctx.time + AURA_CAST_TIME;
      } else if (index === 2) {
        trails.clear();
        s2Starts = ctx.time + S2_BEGIN;
        attackResumes = Infinity;
      } else if (index === 3) {
        attackResumes = ctx.time + S3_BEGIN;
        nextLifeLoss = attackResumes + 1;
      }
    },
    update(ctx, active) {
      if (index === 2 && active && ctx.time + EPS >= s2Starts) {
        s2Starts = Infinity;
        // Skill_2_Loop 在 75 帧动画的第 13 帧发出攻击事件。
        attackResumes = ctx.time + ctx.interval * (13 / 75);
      }
      attackReady = ctx.time + EPS >= attackResumes;
      if (index === 1) {
        if (ctx.time + EPS >= nextAura) {
          nextAura = Infinity;
          const anchor = ctx.auraAnchor();
          const circle = circles.get(anchor.slotId);
          circles.set(anchor.slotId, {
            anchor, atk: ctx.snapshotAtk(0), end: ctx.time + e.max_duration!,
            next: circle && ctx.time <= circle.end + EPS ? circle.next : ctx.time + e.interval!,
            castIndex: ctx.castIndex,
          });
        }
        for (const [slot, circle] of circles) {
          if (ctx.time > circle.end + EPS) {
            circles.delete(slot);
            continue;
          }
          if (ctx.time + EPS < circle.next) continue;
          circle.next += e.interval!;
          for (const target of circle.anchor.targets(1.7)) {
            const hpLoss = ctx.attack(target, {
              type: 'arts', scale: 0, flat: circle.atk * e.atk_scale!, tag: 'dot', modelId: 'blaze2.s1.aura',
              unattributed: true, returnHpLoss: true, castIndex: circle.castIndex,
            });
            ctx.accumulateBurning(hpLoss * e.element_multiplier!, 0, BURNING, target, circle.castIndex);
          }
        }
      } else if (index === 2) {
        if (!active) trails.clear();
        for (const [burnedTile, next] of trails) {
          if (ctx.time + EPS < next) continue;
          trails.set(burnedTile, next + 1);
          tickTrail(ctx, burnedTile);
        }
      } else {
        if (active && ctx.time + EPS >= nextLifeLoss) {
          ctx.loseLife(e.lose_hp_scale!);
          nextLifeLoss += 1;
        }
        const projectile = projectiles[0];
        if (projectile && ctx.time + EPS >= projectile.at) {
          projectiles.shift();
          for (const target of ctx.splash(projectile.target, 1.7)) {
            // 在主伤害前判定，主伤害触发的爆发只影响后续子弹。
            if (ctx.bursting(target, 'burning2')) {
              ctx.attack(target, { type: 'element', scale: e['attack@atk_scale']!, tag: 'proc',
                modelId: 'blaze2.s3.element', castIndex: projectile.castIndex });
            }
            ctx.attack(target, { type: 'arts', scale: 1, tag: 'skill',
              modelId: 'blaze2.s3.attack', castIndex: projectile.castIndex, primaryAttack: true });
          }
          if (projectiles.length === 0) ctx.finishSpentSkill();
        }
      }
    },
    canAttack: (active) => index === 1 ? attackReady : !active || attackReady,
    fire(ctx, active) {
      const primary = ctx.targets[0];
      if (primary === undefined) return;
      if (!active || index === 1) {
        ctx.attack(primary, { type: 'arts', scale: 1, tag: 'attack', modelId: 'blaze2.attack' });
      } else if (index === 2) {
        ctx.loseLife(e['attack@hp_ratio']!);
        for (const target of ctx.targets.slice(0, e['attack@max_target'])) {
          ctx.attack(target, { type: 'arts', scale: 1, tag: 'skill', modelId: 'blaze2.s2.attack' });
          const burnedTile = tile(ctx, target);
          if (trails.has(burnedTile)) continue;
          trails.set(burnedTile, ctx.time + 1);
          // on_tile 的 waitFirstTriggerInterval 为 false，进地块即首跳。
          tickTrail(ctx, burnedTile);
        }
      } else {
        projectiles.push({ target: primary, at: ctx.time + S3_TRAVEL, castIndex: ctx.castIndex });
      }
    },
    warnings: () => [
      ...(index === 1 ? ['烛煌 S1 无站位时按火圈覆盖目标估算'] : []),
      ...(index === 2 ? ['烛煌 S2 按地面目标与固定地块计算，减速不改变靶位'] : []),
      ...(index === 2 || index === 3 ? ['烛煌的技能生命流失计入统计，DPS 按可持续站场估算'] : []),
      ...(index === 3 ? ['烛煌 S3 按弹药用尽结算，暂未纳入手动停技'] : []),
      ...(y && stage >= 2 ? ['烛煌 Y 模组的倒地反击与复活回技随生存天赋略去'] : []),
    ],
  };
}

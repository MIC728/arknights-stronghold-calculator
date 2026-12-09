import type { HitTag } from '../../../domain/damage.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';
import { mod } from './helpers.ts';

const EPS = 1e-8;
const POD_RELEASE = 7 / 30; // Skill_2_Begin 与 Skill_Down_2_Begin 的攻击事件。
const POD_TRAVEL = 3 / 2; // 客户端放逐仓：无障碍时 3 格，速度 2 格/秒。
const PULSE_INTERVAL = 1;

const extraSalvoInterval = {
  key: 'clemnt_s3_extra_salvo_interval',
  label: '额外轰炸间隔（秒）',
  min: 0,
  max: 120,
  step: 0.1,
  default: 0,
  input: 'number',
  skillIndex: 3,
  note: '0 为关闭。开技后每隔此时间，假设有一次小怪侵蚀引爆的炮击能覆盖首要目标。每次消耗 1 发弹药。',
} satisfies ParamSpec;

export const CLEMNT_PARAMS: readonly ParamSpec[] = [extraSalvoInterval];

interface Bombardment {
  readonly target: number;
  /** 只有实际目标的标记会占用场上的中心格。 */
  readonly tile?: string | number;
  readonly castIndex?: number;
  readonly end: number;
  next: number;
  remaining: number;
}

const clemenciaHit = (ctx: BattleActions, target: number, scale: number, tag: HitTag, modelId: string,
  castIndex?: number, critical = 1.35) =>
  ctx.attack(target, {
    type: 'physical', scale, tag, modelId, castIndex,
    expectation: { critical: { probability: ctx.loweredDef(target) ? 0.5 : 0.25, multiplier: critical } },
  });

export function clemencia({ index, effects: e, talents, golden }: OperatorConfig): OperatorMechanics {
  const critical = talents?.t1_atk_scale ?? 1.35;
  const requestedInterval = e[extraSalvoInterval.key] ?? 0;
  const extraInterval = Number.isFinite(requestedInterval) && requestedInterval > 0
    ? Math.min(extraSalvoInterval.max, Math.max(extraSalvoInterval.step, requestedInterval))
    : Infinity;
  let podEmitsAt = Infinity;
  let podStopsAt = Infinity;
  let s2FirstAttackAt = Infinity;
  let s2AttackReady = false;
  const vortexTicks = new Map<number, number>();
  const marks = new Map<number, number>();
  let nextExtraSalvo = Infinity;
  let bombardments: Bombardment[] = [];

  const tickVortex = (ctx: BattleActions) => {
    const covered = ctx.vortex === undefined ? ctx.targets : ctx.targets.filter((id) => ctx.vortex!.includes(id));
    for (const id of vortexTicks.keys()) if (!covered.includes(id)) vortexTicks.delete(id);
    for (const target of covered) {
      const next = vortexTicks.get(target) ?? ctx.time + PULSE_INTERVAL;
      if (ctx.time + EPS < next) {
        vortexTicks.set(target, next);
        continue;
      }
      vortexTicks.set(target, next + PULSE_INTERVAL);
      // clemnt_s2[damage] 先加损伤，再打物理，爆发当跳即可吃到减防。
      ctx.element(target, 'erosion', e['attack@water_element']!);
      clemenciaHit(ctx, target, e['attack@physical_atk_scale']!, 'dot', 'clemnt.s2.vortex', undefined, critical);
    }
  };

  const tickBombardments = (ctx: BattleActions) => {
    bombardments = bombardments.filter((bomb) => ctx.time + EPS < bomb.end);
    for (const bomb of bombardments) {
      if (bomb.remaining === 0 || ctx.time + EPS < bomb.next) continue;
      bomb.remaining--;
      bomb.next += PULSE_INTERVAL;
      const assumed = bomb.tile === undefined;
      const targets = assumed ? [bomb.target] : ctx.splash(bomb.target, 1.01);
      const source = assumed ? 'clemnt.s3.extraSalvo' : 'clemnt.s3.salvo';
      for (const target of targets) {
        clemenciaHit(ctx, target, e.s3_atk_scale!, 'proc', `${source}.phys`, bomb.castIndex, critical);
        ctx.attack(target, {
          type: 'element', scale: e.ep_damage_scale!, tag: 'proc', modelId: `${source}.element`,
          castIndex: bomb.castIndex,
        });
      }
    }
  };

  const tileOf = (ctx: BattleActions, target: number) => ctx.targetTile?.(target) ?? target;
  const launchSalvo = (ctx: BattleActions, target: number, tile?: string | number) => {
    if (!ctx.spendSkillRound?.()) return false;
    bombardments.push({
      target, tile, castIndex: ctx.castIndex, next: ctx.time + PULSE_INTERVAL,
      end: ctx.time + e.projectile_life_time!, remaining: e.audio_trigger_cnt!,
    });
    return true;
  };
  const launchMarkedSalvo = (ctx: BattleActions) => {
    for (const [id, markedAt] of marks) {
      if (ctx.hp(id) <= 0 || ctx.time + EPS >= markedAt + e.ep_break_duration!) marks.delete(id);
    }
    for (const [target, markedAt] of marks) {
      const tile = tileOf(ctx, target);
      if (ctx.time <= markedAt + EPS || bombardments.some((bomb) => bomb.tile === tile)) continue;
      if (!launchSalvo(ctx, target, tile)) return false;
      for (const id of marks.keys()) if (tileOf(ctx, id) === tile) marks.delete(id);
      return true;
    }
    return false;
  };

  return {
    canDevourEgir: true,
    erosionSpeedBonus: (stacks) => Math.floor(stacks('egirShip') / (golden ? 10 : 20)) * 0.01,
    ...(index === 1 ? { attackSkill: true } : {}),
    ...(index === 2 ? { skillExtend: () => POD_RELEASE } : {}),
    ...(index === 3 ? {
      rounds: e.trigger_time!,
      onElementBurst(ctx, target, kind, active) {
        if (active && kind === 'erosion') marks.set(target, ctx.time);
      },
    } : {}),
    activeModifiers: () => index === 2 ? [mod('aspd', e.attack_speed!)] : [],
    canAttack: (active) => index !== 2 || !active || s2AttackReady,
    start(ctx) {
      if (index === 2) {
        podEmitsAt = ctx.time + POD_RELEASE;
        podStopsAt = Infinity;
        s2FirstAttackAt = Infinity;
        s2AttackReady = false;
        vortexTicks.clear();
      }
      if (index === 3) {
        marks.clear();
        nextExtraSalvo = ctx.time + extraInterval;
      }
    },
    update(ctx, active) {
      if (index === 2 && active) {
        if (ctx.time + EPS >= podEmitsAt) {
          podEmitsAt = Infinity;
          podStopsAt = ctx.time + POD_TRAVEL;
        }
        if (ctx.time + EPS >= podStopsAt) {
          // Skill_2_Loop 的 OnAttack 在 0.4/1.2 动画秒，随当前攻击间隔缩放。
          if (s2FirstAttackAt === Infinity) s2FirstAttackAt = ctx.time + ctx.interval / 3;
          s2AttackReady = ctx.time + EPS >= s2FirstAttackAt;
          tickVortex(ctx);
        }
      }
      if (index === 3) {
        tickBombardments(ctx);
        if (active && !launchMarkedSalvo(ctx) && ctx.time + EPS >= nextExtraSalvo) {
          nextExtraSalvo = ctx.time + extraInterval;
          const target = ctx.targets.find((id) => ctx.hp(id) > 0);
          if (target !== undefined) launchSalvo(ctx, target);
        }
      }
    },
    fire(ctx, active) {
      if (active && index === 2) {
        const primary = ctx.targets[0];
        if (primary === undefined) return;
        clemenciaHit(ctx, primary, e['attack@aoe_atk_scale']!, 'skill', 'clemnt.s2.aoe', undefined, critical);
        const splash = ctx.splash(primary, 1.1).filter((id) => id !== primary);
        for (const target of splash.slice(0, e['attack@max_target']! - 1)) {
          clemenciaHit(ctx, target, 1, 'proc', 'clemnt.s2.splash', undefined, critical);
        }
        return;
      }
      for (const target of ctx.targets.slice(0, active && index === 3 ? e['attack@max_target'] : 1)) {
        const amount = clemenciaHit(ctx, target,
          active ? e.atk_scale ?? e['attack@atk_scale']! : 1, active ? 'skill' : 'attack',
          active ? index === 1 ? 'clemnt.s1.attack' : 'clemnt.s3.attack' : 'clemnt.attack',
          undefined, critical);
        if (active) ctx.element(target, 'erosion', amount * (e.ep_damage_ratio ?? e['attack@ep_damage_ratio']!));
      }
    },
    warnings: () => index === 2
      ? ['克莱门莎 S2 放逐仓按无障碍飞满 3 格。停下与漩涡检测按同帧估算，覆盖目标可用 vortex 事件指定']
      : index === 3 ? ['克莱门莎 S3 按静止目标估算轰炸范围，不模拟目标走位'] : [],
  };
}

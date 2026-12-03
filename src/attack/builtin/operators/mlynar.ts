import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

const REFLECT_RATE = {
  key: 'reflectsPerSecond', label: '反伤频率（次/秒）', min: 0, max: 30, step: 0.1, default: 0, input: 'number',
  note: '全队原生卡西米尔干员合计每秒触发次数。0 表示木桩不模拟受击，存在有效受击事件时按事件结算。',
} as const satisfies ParamSpec;
export const MLYNAR_PARAMS: readonly ParamSpec[] = [REFLECT_RATE];

const EPS = 1e-8;
const REFLECT = 'mlynar.reflect';
const S3_BONUS = 'mlynar.s3.additional';
const S3_ALLY_BONUS = 'mlynar.s3.additional.ally';
const OWNER = 'char_4064_mlynar';
type Offset = ReturnType<BattleActions['targetOffset']>;

// range_table：常态/S1 1-2，S2 2-3，S3 3-18，游侠计数 x-4。
const inRange = (index: number, offset: Offset): boolean => {
  if (!offset) return true;
  const row = Math.abs(Math.round(offset.row));
  const col = Math.round(offset.col);
  if (col < 0) return false;
  if (index === 3) return row <= 2 && col <= 3 - row;
  if (index === 2) return row <= 1 && col <= 2 - row;
  return row <= 1 && col <= 1 - row;
};
const inRangerRange = (offset: Offset) =>
  !offset || Math.abs(Math.round(offset.row)) <= 1 && Math.abs(Math.round(offset.col)) <= 1;

/** 解放者蓄力、技能攻击与受击反伤共享攻击方属性和战斗时钟。 */
export function mlynar({ index, stage, effects: e, talents: t = {}, moduleAttributes,
  teamTalentTargets = [OWNER] }: OperatorConfig): OperatorMechanics {
  const allies = new Set(teamTalentTargets);
  const configuredRate = e[REFLECT_RATE.key] ?? REFLECT_RATE.default;
  const rate = Number.isFinite(configuredRate) ? Math.max(0, Math.min(REFLECT_RATE.max, configuredRate)) : 0;
  const reflectScale = t.atk_scale ?? 0;
  const rangerBase = stage >= 2 ? 1.05 + stage * 0.05 : t.atk_scale_base ?? 1;
  const rangerUp = stage >= 2 ? rangerBase + 0.05 : t.atk_scale_up ?? rangerBase;
  const attackModel = `mlynar.s${index}.attack`;
  const attacks: { at: number; targets: readonly number[]; castIndex?: number }[] = [];
  let held: number | undefined;
  let holdUntil = 0;
  let startStacks = stage > 0 ? 20 : 0;
  let restSince = 0;
  let garrison = 0;
  let nearby = 0;
  let checkNearby = 0.05;
  let nextReflect = Infinity;
  let delivering = false;
  let attackKills = 0;
  let retained = false;
  let reduced = 0;
  let duplicate = false;

  const charge = (at: number) => Math.min(40, startStacks + Math.floor(at + EPS) - Math.floor(restSince + EPS));
  const reflect = (ctx: BattleActions, target: number) => {
    if (!reflectScale) return;
    ctx.attack(target, { type: 'true', scale: 0, flat: ctx.snapshotAtk(target) * reflectScale,
      tag: 'proc', normalAttack: true, skipSourceEvents: true, modelId: REFLECT });
  };

  return {
    canAttack: (active) => active,
    resetAttackOnCast: true,
    castWindup: 10 / 30,
    targetInRange: (offset) => inRange(index, offset),
    canStart: (ctx) => index === 3 ? ctx.targets.length > 0 : ctx.targets.some((id) => inRange(index, ctx.targetOffset(id))),
    activeModifiers: () => index === 1 ? [mod('defPct', e.def! * 100)] :
      index === 2 ? [mod('intervalAdd', e.base_attack_time!)] : [],
    traitModifiers({ at }) {
      const inSkill = held !== undefined && at + EPS < holdUntil;
      const stacks = inSkill ? held! : held === undefined ? charge(at) : index === 2 && retained ? held : 0;
      const multiplier = inSkill && index === 3 ? e.trait_up! : 1;
      const bonus = Math.max(0, stacks * 5 * multiplier - (inSkill ? reduced : 0));
      return [
        ...(bonus > 0 ? [traitMod('atkPct', bonus, '特性 · 解放者')] : []),
        ...(moduleAttributes?.attack_speed ? [traitMod('aspd', moduleAttributes.attack_speed, 'module:mlynar')] : []),
        ...(garrison > 0 && at < t.garrison_duration! ? [
          traitMod('atkAdd', garrison * t.garrison_atk!, 'trait:mlynar'),
          traitMod('hpAdd', garrison * t.garrison_hp!, 'trait:mlynar'),
        ] : []),
      ];
    },
    battleStart(ctx) {
      garrison = Math.floor((ctx.covenantStacks?.('kazimierzShip') ?? 0) / (t.garrison_divisor ?? 5));
      if (rate > 0 && reflectScale && !ctx.hasIncomingHits?.(teamTalentTargets)) nextReflect = ctx.time + 1 / rate;
      duplicate = (ctx.team?.members().filter((unit) => unit.operatorId === OWNER).length ?? 0) > 1;
    },
    cast(ctx) {
      held = Math.max(index === 3 ? 1 : 0, charge(ctx.time));
      holdUntil = ctx.windowEnd;
      retained = false;
      reduced = 0;
    },
    skillFinished(ctx) {
      startStacks = index === 2 && retained ? held ?? 0 : 0;
      restSince = ctx.time;
      held = undefined;
      reduced = 0;
      attacks.length = 0;
    },
    onTeamHitBy(ctx, slotId, target) {
      const unit = ctx.team?.members().find((unit) => unit.slotId === slotId);
      if (unit && allies.has(unit.operatorId)) reflect(ctx, target);
    },
    onTeamAttack: index === 3 ? (ctx, target, attacker, weight, sourceSlotId) => {
      if (!allies.has(attacker) || !inRange(3, ctx.targetOffset(target))) return;
      const modelId = sourceSlotId === ctx.team?.self ? S3_BONUS : S3_ALLY_BONUS;
      ctx.attack(target, { type: 'true', scale: 0, flat: ctx.snapshotAtk(target) * e.atk_scale!,
        tag: 'proc', additional: true, skipSourceEvents: true, modelId, expectation: { weight } });
    } : undefined,
    onEnemyDefeated(ctx, _target, sourceSlotId, hit) {
      if (delivering && sourceSlotId === ctx.team?.self && hit.type !== 'element' && hit.modelId !== REFLECT) {
        attackKills++;
      }
    },
    fire(ctx) {
      const selected = ctx.targets.slice(0, index === 3 ? e['attack@max_target']! : 1);
      const period = ctx.interval;
      const at = index === 2 ? [8 / 48, 17 / 48] : [16 / 36];
      for (const ratio of at) attacks.push({ at: ctx.time + period * ratio, targets: selected, castIndex: ctx.castIndex });
    },
    update(ctx) {
      if (ctx.time + EPS >= checkNearby) {
        nearby = (ctx.allTargets?.() ?? ctx.targets).filter((id) => inRangerRange(ctx.targetOffset(id))).length;
        checkNearby += 0.2;
      }
      for (let attack = attacks[0]; attack && ctx.time + EPS >= attack.at; attack = attacks[0]) {
        attacks.shift();
        delivering = true;
        attackKills = 0;
        const scale = e['attack@atk_scale']! * (nearby >= (t.cnt ?? 3) ? rangerUp : rangerBase);
        for (const target of attack.targets) {
          ctx.attack(target, { type: 'physical', scale, tag: 'skill', modelId: attackModel,
            castIndex: attack.castIndex, primaryAttack: true });
        }
        delivering = false;
        if (attackKills > 0) {
          if (index === 2) retained = true;
          if (index === 3) reduced += attackKills * -(e.per_kill_reduce ?? -0.1) * 100;
        }
      }
      while (ctx.time + EPS >= nextReflect) {
        const target = (ctx.allTargets?.() ?? ctx.targets)[0];
        if (target !== undefined) reflect(ctx, target);
        nextReflect += 1 / rate;
      }
    },
    warnings: () => [
      '玛恩纳的反伤频率表示全队原生卡西米尔成员合计每秒的有效受击次数。频率模拟等距触发，反伤结算到首个存活目标。',
      '缺少坐标时，游侠按所有存活目标计数，技能攻击与附伤按理想范围覆盖。嘲讽、游侠减伤和 S2 主动取消依赖敌方行为或手动操作，当前未纳入。',
      ...(duplicate ? ['多名玛恩纳目前分别结算反伤和 S3 光环，客户端会对同名光环仲裁。'] : []),
    ],
  };
}

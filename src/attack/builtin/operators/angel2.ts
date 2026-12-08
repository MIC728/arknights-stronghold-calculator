import timing from '../../../data/json/angel2-timing.json' with { type: 'json' };
import waveTiming from '../../../data/json/angel2-wave-timing.json' with { type: 'json' };
import type { AttackFrameProfile } from '../../../timing/attack-frame-schedule.ts';
import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec, Strike } from './types.ts';

const TALENT = 'talent:angel2.fire-radio';
const STEAL = 'skill:angel2.s2.steal';
const SHOTS_PER_VOLLEY = 5;
const SHOT_SPACING = 0.1;
const BOMB_DELAY = 0.3;
const FIRST_EVENT = { 1: 4 / 15, 3: 1 / 6 };
const SKILL_CLIP_DURATION = 4 / 3;
const BOSS_TIMING = timing as unknown as AttackFrameProfile;
const WAVE_TIMING = waveTiming as unknown as AttackFrameProfile;
const EPS = 1e-8;

const s2Aspd = {
  key: 'angel2_s2_aspd',
  label: 'S2 偷取攻速',
  input: 'number',
  min: 0,
  default: 70,
  skillIndex: 2,
  note: '填写她获得的攻速。填 0 时为 35 发，填正值时为 40 发。',
} as const satisfies ParamSpec;

export const ANGEL2_PARAMS = [s2Aspd] as const;

export function angel2({ index, stage, moduleType, effects, talents = {}, teamTalentTargets = [] }:
  OperatorConfig): OperatorMechanics {
  const laterano = new Set(teamTalentTargets);
  const xStage = moduleType === 'X' ? stage : 0;
  const chance = xStage === 3 ? 0.35 : xStage === 2 ? 0.30 : talents.prob!;
  // 模组覆盖基础倍率，潜能对基础与模组都额外提高 0.15。
  const scale = talents.damage_scale ?? talents.aoe_atk_scale!;
  const bombScale = scale + (xStage === 3 ? 0.35 : xStage === 2 ? 0.15 : 0);
  const enteredAspd = effects[s2Aspd.key] ?? s2Aspd.default;
  const stolenAspd = index === 2 ? Math.max(0, Number.isFinite(enteredAspd) ? enteredAspd : s2Aspd.default) : 0;
  const rounds = effects['attack@trigger_time']! + (stolenAspd > 0 ? effects.recover_each_cnt! : 0);
  const skillScale = effects['attack@atk_scale']!;
  const skillModel = `angel2.s${index}`;
  const timingForm = `s${index}`;
  type Shot = { at: number; target: number; strike: Strike; ammo?: number };
  let pending: Shot[] = [];
  let life = 1;
  let nextDrain = 1;
  const hasPendingAttack = () => pending.some(({ strike }) => strike.modelId === skillModel);

  const land = (ctx: BattleActions, { target, strike, ammo }: Shot) => {
    if (ammo !== undefined) ctx.spendSkillRound?.(ammo, true);
    ctx.attack(target, strike);
  };
  const emit = (ctx: BattleActions, target: number, strike: Strike, delay = 0, ammo?: number) => {
    const shot = { at: ctx.snapTime?.(ctx.time + delay) ?? ctx.time + delay, target, strike, ammo };
    if (delay === 0) land(ctx, shot);
    else pending.push(shot);
  };

  return {
    params: ANGEL2_PARAMS,
    rounds,
    consumeRoundOnAttack: index === 2,
    deferAmmoFinish: index !== 2,
    ...(index !== 2 && { frameAttack: {
      profile: BOSS_TIMING, alternateProfile: WAVE_TIMING, form: (active) => active ? timingForm : 'normal',
    } }),
    resetAttackOnCast: true,
    canAttack: (active) => !active || !hasPendingAttack(),
    auraModifiers: ({ operatorId, ammoSkill }) => ammoSkill && talents.atk && operatorId
      ? [traitMod('atkPct', talents.atk * 100 * (laterano.has(operatorId) ? talents.mult! : 1),
        'talent:angel2.ammo-pact')]
      : [],
    activeModifiers: () => {
      if (index === 3) return [mod('atkPct', effects.atk! * 100)];
      if (index !== 2) return [];
      const interval = mod('intervalAdd', effects.base_attack_time!);
      return stolenAspd > 0 ? [interval, traitMod('aspd', stolenAspd, STEAL)] : [interval];
    },
    spRecoveryPerSecond: () => xStage > 0 && life + EPS >= 0.8 ? 0.25 : 0,
    onTeamAmmoSpent(ctx, count) {
      const recovered = Math.min(1 - life, talents.hp_ratio! * count);
      life += recovered;
      if (recovered > 0) ctx.heal(recovered * ctx.selfMaxHp);
      // 每轮锁同一木桩。第 n 枚炸弹的期望次数是「至少 n 次成功」的概率。
      const target = ctx.targets[0];
      if (target === undefined) return;
      const probabilities = Array<number>(count + 1).fill(0);
      probabilities[0] = 1;
      for (let i = 1; i <= count; i++) {
        for (let n = i; n >= 1; n--) {
          probabilities[n] = probabilities[n]! * (1 - chance) + probabilities[n - 1]! * chance;
        }
        probabilities[0] = probabilities[0]! * (1 - chance);
      }
      let weight = 0;
      const tails = Array<number>(count);
      for (let n = count; n >= 1; n--) {
        weight += probabilities[n]!;
        tails[n - 1] = weight;
      }
      for (const [shot, expected] of tails.entries()) {
        emit(ctx, target, {
          type: 'physical', scale: bombScale, tag: 'proc', normalAttack: true,
          expectation: { weight: expected }, modelId: 'angel2.bomb',
        }, BOMB_DELAY + shot * SHOT_SPACING);
      }
    },
    fire(ctx, active, emissions) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      const strike: Strike = {
        type: 'physical', scale: active ? skillScale : 1, tag: active ? 'skill' : 'attack',
        modelId: active ? skillModel : 'angel2.attack',
        ...(active && index === 2 ? { precomputed: true, atkBase: ctx.snapshotAtk(target) } : {}),
      };
      if (!active || (index !== 1 && index !== 3)) {
        emit(ctx, target, strike);
        return;
      }
      const scale = Math.min(1, ctx.interval / SKILL_CLIP_DURATION);
      const first = Math.ceil((FIRST_EVENT[index] * scale - EPS) / ctx.frameStep) + 1;
      const gap = Math.max(1, Math.round(SHOT_SPACING * scale / ctx.frameStep));
      const count = index === 3 ? SHOTS_PER_VOLLEY : 1;
      for (let n = 0; n < count; n++) {
        const frames = emissions?.[n] ?? first + n * gap;
        emit(ctx, target, { ...strike, castIndex: ctx.castIndex ?? null, primaryAttack: true },
          frames * ctx.frameStep, n === 0 ? count : undefined);
      }
    },
    update(ctx, active) {
      if (ctx.time + EPS >= nextDrain) {
        nextDrain += 1;
        const drained = Math.min(life, 0.01);
        life -= drained;
        ctx.loseLife(drained);
      }
      const due = pending.filter(({ at }) => at <= ctx.time + EPS);
      if (due.length) {
        pending = pending.filter(({ at }) => at > ctx.time + EPS);
        for (const shot of due) land(ctx, shot);
      }
      if (active && index !== 2 && !hasPendingAttack()) {
        ctx.finishSpentSkill();
      }
    },
    warnings: () => [
      ...(xStage > 0 ? ['X 模组回技按自身流失与火力电台自疗推算血线；外部治疗、受伤与屏障未纳入。'] : []),
      '队友须有已建模的弹药消耗事件，才能触发火力电台。',
      ...(index === 1 ? ['S1 按自动开启并逐发耗尽结算。'] : []),
      ...(index === 2 ? ['S2 按填入的攻速和对应弹药数结算自身输出；屏障与主动停技未建模。'] : []),
      ...(index === 3 ? ['S3 按卫戍开场无投递坐标结算。'] : []),
    ],
  };
}

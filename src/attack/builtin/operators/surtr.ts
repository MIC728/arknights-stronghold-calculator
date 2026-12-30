import { ALWAYS } from '../../../domain/target.ts';
import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

const EPS = 1e-8;
const TALENT = 'talent:surtr';
const MOD_X = 'module:surtr.x';
const MOD_Y = 'module:surtr.y';

/**
 * 史尔特尔（char_350_surtr，近卫／术战者，Ⅵ阶）。
 *
 * - T1「熔火」：固定无视法抗（E2 20，P5 +2；X2 24/26，X3 26/28）。
 * - T2「余烬」：首次受致命伤锁血不退场（E2 8s，P3 +1s；Y2 8/9s 攻速 +20；Y3 9/10s 攻速 +30）。
 * - X 模「萨米的不灭心脏碎片」：未阻挡敌人时攻速 +8（`TraitContext.blocking`）。
 * - Y 模「旅游必需品」：阻挡的敌人受到 10% 法术脆弱（`targetModifiers`）。
 * - 卫戍特质（V3_1_1 `garrison_117_a/b`）：部署时已激活的【突袭】【不屈】层数 +4/+8，
 *   每回合至多叠加 16/32 层；由开战盟约快照输入体现。
 */
export function surtr({
  index, stage, moduleType, effects: e, talents: t = {}, slotId,
}: OperatorConfig): OperatorMechanics {
  const x = moduleType === 'X' && stage > 0;
  const y = moduleType === 'Y' && stage > 0;

  const potPenDelta = (t.magic_resist_penetrate_fixed ?? 20) - 20;
  const basePen = x && stage >= 3 ? 26 : x && stage === 2 ? 24 : 20;
  const resPen = basePen + potPenDelta;

  const potWithdrawDelta = (t['surtr_t_2[withdraw].interval'] ?? 8) - 8;
  const withdrawInterval = (y && stage >= 3 ? 9 : 8) + potWithdrawDelta;
  const undyingAspd = y && stage >= 3 ? 30 : y && stage === 2 ? 20 : 0;

  const bleedInterval = e.interval ?? 0.2;
  const bleedCap = e.hp_ratio ?? 0.2;
  const bleedRamp = e.duration ?? 60;

  let rangeExtend = 0;
  let s1Firing = false;
  let undyingUsed = false;
  let undyingUntil = -Infinity;
  let s3Start = Infinity;
  let nextBleed = Infinity;

  const targetInRange = ({ row, col }: { row: number; col: number }) =>
    Math.round(row) === 0 && Math.round(col) >= 0 && Math.round(col) <= 1 + rangeExtend;

  return {
    ...(index === 1 ? { attackSkill: true } : {}),
    resetAttackOnCast: index === 2 || index === 3,
    targetInRange,
    activeModifiers: () => {
      if (index === 2) return [mod('atkPct', e.atk! * 100)];
      if (index === 3) return [mod('atkPct', e.atk! * 100), mod('hpAdd', e.max_hp ?? 5000)];
      return [];
    },
    traitModifiers: ({ at, blocking }) => [
      traitMod('ignoreResFlat', resPen, TALENT),
      ...(x && !blocking ? [traitMod('aspd', 8, MOD_X)] : []),
      ...(undyingAspd > 0 && at + EPS < undyingUntil ? [traitMod('aspd', undyingAspd, MOD_Y)] : []),
    ],
    targetModifiers: ({ blocked }) => y && blocked
      ? [{ k: 'artsFragility', v: 10, name: '法术脆弱', src: MOD_Y, uptime: ALWAYS }]
      : [],
    start() {
      if (index === 2 || index === 3) {
        rangeExtend = Math.max(0, Math.round(e.ability_range_forward_extend ?? (index === 2 ? 1 : 2)));
      }
    },
    cast(ctx: BattleActions) {
      if (index !== 3) return;
      ctx.heal(ctx.selfMaxHp);
      s3Start = ctx.time;
      nextBleed = ctx.time + bleedInterval;
    },
    skillFinished() {
      rangeExtend = 0;
      s3Start = Infinity;
      nextBleed = Infinity;
    },
    update(ctx, active) {
      if (index !== 3 || !active || bleedInterval <= 0) return;
      while (ctx.time + EPS >= nextBleed) {
        const elapsed = nextBleed - s3Start;
        const ratio = bleedRamp > 0 ? Math.min(1, elapsed / bleedRamp) : 1;
        ctx.loseLife(ratio * bleedCap * bleedInterval);
        nextBleed += bleedInterval;
      }
    },
    onLethalHit(ctx) {
      if (undyingUsed) return;
      undyingUsed = true;
      undyingUntil = ctx.time + withdrawInterval;
    },
    onEnemyDefeated(ctx, _target, sourceSlotId, hit) {
      if (!s1Firing || sourceSlotId !== slotId || hit.modelId !== 'surtr.s1') return;
      ctx.recover(ctx.cost);
    },
    canAttack: () => true,
    fire(ctx, active) {
      const alive = ctx.targets.filter((id) => ctx.hp(id) > 0);
      const first = alive[0];
      if (first === undefined) return;

      if (index === 1 && active) {
        s1Firing = true;
        try {
          ctx.attack(first, { type: 'arts', scale: e.atk_scale!, tag: 'skill', modelId: 'surtr.s1' });
        } finally {
          s1Firing = false;
        }
        return;
      }

      if (index === 2 && active) {
        const maxTargets = Math.max(1, Math.round(e['attack@max_target'] ?? 2));
        const chosen = alive.slice(0, maxTargets);
        const single = chosen.length === 1;
        const scale = single ? (e['attack@surtr_s_2[critical].atk_scale'] ?? 1.4) : 1;
        const modelId = single ? 'surtr.s2.single' : 'surtr.s2';
        for (const target of chosen) {
          ctx.attack(target, { type: 'arts', scale, tag: 'skill', modelId });
        }
        return;
      }

      if (index === 3 && active) {
        const maxTargets = Math.max(1, Math.round(e['attack@max_target'] ?? 3));
        for (const target of alive.slice(0, maxTargets)) {
          ctx.attack(target, { type: 'arts', scale: 1, tag: 'skill', modelId: 'surtr.s3' });
        }
        return;
      }

      ctx.attack(first, { type: 'arts', scale: 1, tag: 'attack', modelId: 'surtr.attack' });
    },
    warnings: () => [
      '第一天赋「熔火」的固定无视法抗已计入（含潜能与 X 模 2/3 阶）；技能选敌按客户端地面掩码近似，未建模空中目标过滤。',
      '第二天赋「余烬」需由场景提供 `lethal-hit` 事件触发且仅生效一次；锁血期满后不自动触发退场（knockout）。',
      ...(x ? ['X 模组「未阻挡敌人时攻速 +8」由场景中的阻挡事件判定；默认木桩无阻挡事件时视为生效。'] : []),
      ...(y ? ['Y 模组的 10% 法术脆弱由场景中的阻挡事件判定；默认木桩无阻挡事件时不触发。'] : []),
      ...(index === 3 ? ['S3「黄昏」按持续存活（假设有外部治疗支撑）结算，不因自损自动退场；生命流失按 0 → 20%/秒（60 秒达上限、每 0.2 秒一跳）累计至 selfLifeLoss。'] : []),
      '卫戍特质（V3_1_1 `garrison_117_a/b`：部署时已激活的【突袭】【不屈】层数 +4/+8，每回合至多 +16/+32）按开战盟约快照输入。',
    ],
  };
}

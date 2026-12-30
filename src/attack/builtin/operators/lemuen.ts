import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

const EPS = 1e-8;
const OP_ID = 'char_4193_lemuen';
const TALENT_T1 = 'talent:lemuen.t1';
const TALENT_T2 = 'talent:lemuen.t2';
const S2_POST_DELAY = 1.2;
const S3_LOCK_PREDELAY = 0.1;
const S3_BOMB_FIRST_DELAY = 0.1;
const S3_BOMB_INTERVAL = 0.3;
const S3_BOMB_FLIGHT = 0.25;
const S3_END_DURATION = 2.0;

export const LEMUEN_PARAMS = [
  {
    key: 'lemuen_target_distance',
    label: 'X 模组目标距离（格）',
    input: 'number',
    min: 0,
    max: 10,
    step: 0.1,
    default: 4.5,
    note: '仅在装备 X 模组「胜算」且场景未提供坐标时生效；1.0 格及以内为 0%，4.5 格及以上为满额 +15% 独立增伤。',
  },
] as const satisfies readonly ParamSpec[];

interface S3Lock {
  readonly target: number;
  readonly pos?: { readonly row: number; readonly col: number };
}

interface S3Bomb {
  readonly at: number;
  readonly center: number;
  readonly centerPos?: { readonly row: number; readonly col: number };
  readonly atkBase: number;
  readonly castIndex: number | null;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * 蕾缪安（char_4193_lemuen，狙击／神射手，Ⅵ阶）。
 *
 * - T1「跨境追缉许可」：精英/领袖目标在拉特兰干员射程内停留 8/6s（X2 7/5s，X3 6/4s）后永久通缉，
 *   受到拉特兰干员全伤害提升 15%/18%（X2 19%/22% 自身 +6%，X3 22%/25% 自身 +10%）。
 * - T2「逃犯引渡手续」：在场 20s（Y3 15s）后攻击力 +10%（Y2 +15%，Y3 +18%），自身弹药上限 +1（Y2/Y3 +2）。
 *   原生 `CastSkillWithLimitTimes::SetMaxAdditionCount` 在技能生效期间跳过刷新，故在 `start()` 锁存 `rounds`。
 * - Y 模「“弹匣与花窗”」：常态普攻命中未击倒目标时额外获得 1 点技力；Y2/Y3 强化 T2。
 * - X 模「胜算」：按距离线性独立增伤（1.0 → 4.5 格对应 0% → +15%）；X2/X3 强化 T1。
 */
export function lemuen({
  index, stage, moduleType, effects: e, talents: t = {}, teamTalentTargets = [],
}: OperatorConfig): OperatorMechanics {
  const x = moduleType === 'X' && stage > 0;
  const y = moduleType === 'Y' && stage > 0;
  const laterano = new Set(teamTalentTargets);

  // T1 与 T2 在黑板中共享键名 `interval`，合并后被 T2 的 20 覆盖；5 潜由 `damage_scale >= 1.18` 识别。
  const isP4 = (t.damage_scale ?? 1.15) >= 1.18 - 1e-6;
  const t1Interval = (x && stage >= 3 ? 6 : x && stage === 2 ? 7 : 8) - (isP4 ? 2 : 0);
  const t1AllyBase = x && stage >= 3 ? 1.22 : x && stage === 2 ? 1.19 : 1.15;
  const t1AllyScale = round3(t1AllyBase + (isP4 ? 0.03 : 0));
  const t1SelfAdd = x && stage >= 3 ? 0.1 : x && stage === 2 ? 0.06 : 0;
  const t1SelfScale = round3(t1AllyScale + t1SelfAdd);

  const t2Interval = y && stage >= 3 ? 15 : 20;
  const t2Atk = y && stage >= 3 ? 0.18 : y && stage === 2 ? 0.15 : (t.atk ?? 0.1);
  const t2AddCount = y && stage >= 2 ? 2 : Math.round(t.add_count ?? 1);

  const rawDist = e.lemuen_target_distance;
  const defaultDist = Math.max(0, Number.isFinite(rawDist) ? rawDist! : 4.5);

  const baseRounds = Math.round(e['attack@trigger_time'] ?? (index === 2 ? 6 : 5));
  const s1Scale = e['attack@atk_scale'] ?? 1.8;

  const s2AimDuration = e['attack@aim_duration'] ?? 3;
  const s2Interval = e['attack@interval'] ?? 0.25;
  const s2MainScale = e['attack@main_atk_scale'] ?? 1.8;
  const s2ExScale = e['attack@ex_atk_scale'] ?? 0.175;
  const s2FinScale = e['attack@fin_atk_scale'] ?? 3.9;

  const s3AimInterval = e['attack@aim_interval'] ?? 0.5;
  const s3Scale1 = e['attack@proj_atk_scale_1'] ?? 3.9;
  const s3Scale2 = e['attack@proj_atk_scale_2'] ?? 2.7;
  const s3Dist1 = e['attack@dist_1'] ?? 0.8;
  const s3Dist2 = e['attack@dist_2'] ?? 1.5;

  const targetOffsets = new Map<number, { row: number; col: number }>();
  let eliteTarget = false;
  let wantedAt = Infinity;
  let wanted = false;
  let t2Active = false;
  let latchedRounds = baseRounds;
  let ySpPending = false;

  // S2 通缉瞄准状态（独立于攻速，固定瞄准与 1.2s 后摇）。
  let s2Aiming = false;
  let s2AimTarget = -1;
  let s2AimStart = Infinity;
  let s2AimEnd = Infinity;
  let s2Ticks = 0;
  let s2Scale = s2MainScale;
  let s2NextAimAt = Infinity;
  let s2FinishedByShot = false;

  // S3 锁定与轰炸状态（7 弹第 7 发在关技后 0.15s 落地，须在 !active 时继续排空）。
  let s3Phase: 'idle' | 'locking' | 'salvo' = 'idle';
  let s3Locked: S3Lock[] = [];
  const s3Excluded = new Set<number>();
  let s3Remaining = 0;
  let s3NextLockAt = Infinity;
  let s3PendingLockAt = Infinity;
  let s3PendingLockTarget = -1;
  let s3SalvoEndAt = Infinity;
  const s3Bombs: S3Bomb[] = [];

  const cacheOffsets = (ctx: BattleActions) => {
    const ids = ctx.allTargets?.() ?? ctx.targets;
    for (const id of ids) {
      const p = ctx.targetOffset?.(id);
      if (p) targetOffsets.set(id, p);
    }
  };

  const syncTimers = (ctx: BattleActions) => {
    if (ctx.eliteTarget && !eliteTarget) {
      eliteTarget = true;
      wantedAt = t1Interval;
    }
    if (!wanted && ctx.time + EPS >= wantedAt) wanted = true;
    if (!t2Active && ctx.time + EPS >= t2Interval) t2Active = true;
  };

  const fireS2Aim = (ctx: BattleActions) => {
    const target = s2AimTarget;
    const scale = s2Scale;
    const castIdx = ctx.castIndex ?? null;
    s2Aiming = false;
    s2AimTarget = -1;
    s2AimStart = Infinity;
    s2AimEnd = Infinity;
    s2Ticks = 0;
    s2Scale = s2MainScale;
    if (ctx.hp(target) > 0) {
      ctx.attack(target, {
        type: 'physical',
        scale,
        tag: 'skill',
        modelId: 'lemuen.s2.aim',
        precomputed: true,
        atkBase: ctx.snapshotAtk(target),
        normalAttack: true,
        primaryAttack: true,
        castIndex: castIdx,
      });
    }
    s2FinishedByShot = true;
    ctx.spendSkillRound?.(1, false);
    s2FinishedByShot = false;
    s2NextAimAt = ctx.time + S2_POST_DELAY;
  };

  const stepS2 = (ctx: BattleActions) => {
    if (!wanted) return;
    const alive = ctx.targets.filter((id) => ctx.hp(id) > 0);
    if (!s2Aiming && ctx.time + EPS >= s2NextAimAt) {
      const first = alive[0];
      if (first === undefined) return;
      s2Aiming = true;
      s2AimTarget = first;
      s2AimStart = ctx.time;
      s2AimEnd = ctx.time + s2AimDuration;
      s2Ticks = 0;
      s2Scale = s2MainScale;
    }
    if (!s2Aiming) return;
    if (ctx.hp(s2AimTarget) <= 0 || !alive.includes(s2AimTarget)) {
      s2Aiming = false;
      s2AimTarget = -1;
      s2AimStart = Infinity;
      s2AimEnd = Infinity;
      s2Ticks = 0;
      s2Scale = s2MainScale;
      s2NextAimAt = ctx.time;
      return;
    }
    while (s2Aiming && ctx.time + EPS >= s2AimStart + s2Ticks * s2Interval) {
      if (ctx.snapshotAtk(s2AimTarget) * s2Scale >= ctx.hp(s2AimTarget)) {
        fireS2Aim(ctx);
        return;
      }
      s2Ticks += 1;
      s2Scale = Math.min(s2FinScale, s2MainScale + s2Ticks * s2ExScale);
    }
    if (s2Aiming && ctx.time + EPS >= s2AimEnd) {
      fireS2Aim(ctx);
    }
  };

  const detonateS3Bomb = (ctx: BattleActions, bomb: S3Bomb) => {
    const alive = (ctx.allTargets?.() ?? ctx.targets).filter((id) => ctx.hp(id) > 0);
    if (alive.length === 0) return;
    let hitList: number[];
    if (bomb.centerPos) {
      hitList = alive.filter((id) => {
        const p = ctx.targetOffset?.(id);
        return p
          ? Math.hypot(p.row - bomb.centerPos!.row, p.col - bomb.centerPos!.col) <= s3Dist2 + EPS
          : id === bomb.center;
      });
    } else if (ctx.splash) {
      const splashed = ctx.splash(bomb.center, s3Dist2).filter((id) => ctx.hp(id) > 0);
      hitList = splashed.length > 0 ? splashed : (ctx.hp(bomb.center) > 0 ? [bomb.center] : []);
    } else {
      hitList = ctx.hp(bomb.center) > 0 ? [bomb.center] : [];
    }
    for (const target of hitList) {
      const p = bomb.centerPos ? ctx.targetOffset?.(target) : undefined;
      const dist = bomb.centerPos && p
        ? Math.hypot(p.row - bomb.centerPos.row, p.col - bomb.centerPos.col)
        : 0;
      const inner = dist <= s3Dist1 + EPS;
      ctx.attack(target, {
        type: 'physical',
        scale: inner ? s3Scale1 : s3Scale2,
        tag: 'skill',
        modelId: inner ? 'lemuen.s3.inner' : 'lemuen.s3.outer',
        precomputed: true,
        atkBase: bomb.atkBase,
        normalAttack: true,
        primaryAttack: target === bomb.center,
        castIndex: bomb.castIndex,
      });
    }
  };

  const stepS3 = (ctx: BattleActions, active: boolean) => {
    while (s3Bombs.length > 0 && ctx.time + EPS >= s3Bombs[0]!.at) {
      detonateS3Bomb(ctx, s3Bombs.shift()!);
    }
    if (!active || s3Phase === 'idle') return;
    if (s3Phase === 'locking') {
      if (s3PendingLockTarget >= 0 && ctx.time + EPS >= s3PendingLockAt) {
        const target = s3PendingLockTarget;
        s3PendingLockTarget = -1;
        s3PendingLockAt = Infinity;
        s3Locked.push({ target, pos: ctx.targetOffset?.(target) });
        s3Excluded.add(target);
        s3Remaining -= 1;
        ctx.spendSkillRound?.(1, true);
        if (s3Remaining <= 0) {
          s3Phase = 'salvo';
          const cachedAtk = ctx.snapshotAtk(s3Locked[0]!.target);
          const castIdx = ctx.castIndex ?? null;
          for (let k = 0; k < s3Locked.length; k++) {
            const lock = s3Locked[k]!;
            s3Bombs.push({
              at: ctx.time + S3_BOMB_FIRST_DELAY + S3_BOMB_INTERVAL * k + S3_BOMB_FLIGHT,
              center: lock.target,
              centerPos: lock.pos,
              atkBase: cachedAtk,
              castIndex: castIdx,
            });
          }
          s3Bombs.sort((a, b) => a.at - b.at);
          s3SalvoEndAt = ctx.time + S3_END_DURATION;
          return;
        }
      }
      if (s3PendingLockTarget < 0 && s3Remaining > 0 && ctx.time + EPS >= s3NextLockAt) {
        const alive = ctx.targets.filter((id) => ctx.hp(id) > 0);
        if (alive.length > 0) {
          let pool = alive.filter((id) => !s3Excluded.has(id));
          if (pool.length === 0) {
            s3Excluded.clear();
            pool = alive;
          }
          s3PendingLockTarget = pool[0]!;
          s3PendingLockAt = ctx.time + S3_LOCK_PREDELAY;
          s3NextLockAt = ctx.time + s3AimInterval;
        }
      }
    }
    if (s3Phase === 'salvo' && ctx.time + EPS >= s3SalvoEndAt) {
      s3Phase = 'idle';
      ctx.finishSpentSkill?.();
    }
  };

  return {
    params: LEMUEN_PARAMS,
    get rounds() {
      return latchedRounds;
    },
    consumeRoundOnAttack: index === 1,
    deferAmmoFinish: index === 3,
    resetAttackOnCast: true,
    ...(index === 3 ? { requiresTargetToCast: true } : {}),
    canAttack: (active) => {
      if (!active) return true;
      if (index === 1) return true;
      if (index === 2) return !wanted;
      return false;
    },
    attacksInMode: (active) => !active || index === 1 || (index === 2 && !wanted),
    activeModifiers: () => index === 2
      ? [mod('atkPct', e.atk! * 100), mod('aspd', e.attack_speed!)]
      : [],
    traitModifiers: ({ at }) => [
      ...(at + EPS >= wantedAt ? [traitMod('damageMultIndependent', t1SelfScale, TALENT_T1)] : []),
      ...(at + EPS >= t2Interval ? [traitMod('atkPct', t2Atk * 100, TALENT_T2)] : []),
    ],
    auraModifiers: ({ operatorId }) =>
      wanted && operatorId && operatorId !== OP_ID && laterano.has(operatorId)
        ? [traitMod('damageMultIndependent', t1AllyScale, TALENT_T1)]
        : [],
    modifyDamageHit: (target, h) => {
      if (!x || !h.modelId.startsWith('lemuen.')) return h;
      const p = targetOffsets.get(target);
      const dist = p ? Math.hypot(p.row, p.col) : defaultDist;
      const mult = 1 + 0.15 * Math.min(1, Math.max(0, (dist - 1) / 3.5));
      return mult === 1 ? h : { ...h, damageScale: (h.damageScale ?? 1) * mult };
    },
    battleStart(ctx) {
      eliteTarget = ctx.eliteTarget;
      wantedAt = eliteTarget ? t1Interval : Infinity;
      wanted = ctx.time + EPS >= wantedAt;
      t2Active = ctx.time + EPS >= t2Interval;
      cacheOffsets(ctx);
    },
    start(ctx) {
      syncTimers(ctx);
      latchedRounds = baseRounds + (t2Active ? t2AddCount : 0);
    },
    cast(ctx) {
      syncTimers(ctx);
      cacheOffsets(ctx);
      if (index === 2) {
        s2Aiming = false;
        s2AimTarget = -1;
        s2AimStart = Infinity;
        s2AimEnd = Infinity;
        s2Ticks = 0;
        s2Scale = s2MainScale;
        s2NextAimAt = ctx.time;
        stepS2(ctx);
      } else if (index === 3) {
        s3Phase = 'locking';
        s3Locked = [];
        s3Excluded.clear();
        s3Remaining = latchedRounds;
        s3NextLockAt = ctx.time;
        s3PendingLockAt = Infinity;
        s3PendingLockTarget = -1;
        s3SalvoEndAt = Infinity;
        stepS3(ctx, true);
      }
    },
    update(ctx, active) {
      syncTimers(ctx);
      cacheOffsets(ctx);
      if (index === 2 && active) stepS2(ctx);
      if (index === 3) stepS3(ctx, active);
    },
    skillFinished(ctx) {
      if (index === 2) {
        s2Aiming = false;
        s2AimTarget = -1;
        s2AimStart = Infinity;
        s2AimEnd = Infinity;
        s2Ticks = 0;
        s2Scale = s2MainScale;
        s2NextAimAt = Infinity;
        if (s2FinishedByShot) {
          s2FinishedByShot = false;
          ctx.delayNextAttack?.(S2_POST_DELAY);
        }
      } else if (index === 3) {
        s3Phase = 'idle';
        s3Locked = [];
        s3Excluded.clear();
        s3Remaining = 0;
        s3NextLockAt = Infinity;
        s3PendingLockAt = Infinity;
        s3PendingLockTarget = -1;
        s3SalvoEndAt = Infinity;
      }
    },
    fire(ctx, active) {
      syncTimers(ctx);
      cacheOffsets(ctx);
      ySpPending = false;
      const alive = ctx.targets.filter((id) => ctx.hp(id) > 0);
      if (alive.length === 0) return;

      if (index === 1 && active) {
        for (const target of alive.slice(0, 2)) {
          ctx.attack(target, { type: 'physical', scale: s1Scale, tag: 'skill', modelId: 'lemuen.s1' });
        }
        return;
      }

      const first = alive[0]!;
      if (index === 2 && active) {
        ctx.attack(first, { type: 'physical', scale: 1, tag: 'skill', modelId: 'lemuen.s2' });
        s2NextAimAt = ctx.time + (ctx.attackPeriod ?? ctx.interval ?? 0);
        return;
      }

      ctx.attack(first, { type: 'physical', scale: 1, tag: 'attack', modelId: 'lemuen.attack' });
      if (y && ctx.hp(first) > 0) ySpPending = true;
    },
    spOnAttack() {
      if (!ySpPending) return 0;
      ySpPending = false;
      return 1;
    },
    warnings: () => [
      'S0/S1 在 20 fps 下使用精确帧表（未计入目标距离 > 4.2 格且极高攻速时的弹道等待帧）；S1/S3 开技 Buff 为 `_waitForCasting: 0`，未加 `castWindup`。',
      '第一天赋「跨境追缉许可」按场景 `eliteTarget` 判定，通缉后为全伤害独立乘区；其余拉特兰友方通过光环共享基础增伤。',
      '第二天赋「逃犯引渡手续」的自身弹药上限在开技瞬间锁存（技能中途触发延后至下次开技生效）。',
      ...(y && stage >= 3 ? ['Y 模组 3 阶对其他拉特兰干员弹药上限 +1 的效果未跨干员修改，请手动参考。'] : []),
      ...(x ? ['X 模组「胜算」在场景提供坐标时按欧氏距离计算；无坐标时按参数 `lemuen_target_distance`（默认 4.5 格）结算。'] : []),
      ...(index === 2 ? ['S2「归乡邀约」通缉瞄准的斩杀判定按 `snapshotAtk * scale >= hp` 近似（未计目标防御）；非通缉普攻分支走攻速公式，在 ASPD < 100 时与客户端 `_maxAnimScale: 1.0` 存在差异。'] : []),
      ...(index === 3 ? ['S3「礼炮·强制追思」无坐标时溅射目标均按中心倍率（360%/390%）结算；7 弹第 7 发在关技后 0.15s 落地，仍沿用发射时快照攻击力。'] : []),
    ],
  };
}

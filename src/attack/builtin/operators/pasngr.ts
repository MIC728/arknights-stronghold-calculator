import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

const EPS = 1e-8;
const TALENT_T2 = 'talent:pasngr.t2';
const MOD_X = 'module:pasngr.x';
const T2_FIRST_TICK = 0.2;
const CHAIN_RADIUS = 1.7;
const S3_CAST_LOCK = 1.2;
const S3_SPAWN_DELAY = 8 / 30;
const S3_DEFAULT_DURATION = 4;
const S3_DEFAULT_INTERVAL = 0.5;

export const PASNGR_PARAMS = [
  {
    key: 'pasngr_no_enemy_around',
    label: '周围 4 格无敌人（孤卒）',
    min: 0,
    max: 1,
    step: 1,
    default: 1,
    optionLabels: { 0: '周围有敌人', 1: '周围无敌人' },
    note: '第二天赋「孤卒」与 X 模组 2/3 阶额外自然回技在周围 4 格（x-5）无敌人时于 t ≥ 0.2s 生效；默认按周围无敌人（1）计算。',
  },
] as const satisfies readonly ParamSpec[];

interface Offset {
  readonly row: number;
  readonly col: number;
}

interface PendingS3Spawn {
  readonly at: number;
  readonly anchor: number;
  readonly anchorPos?: Offset;
  readonly castIndex: number | null;
}

interface ActiveS3Storm {
  readonly anchor: number;
  readonly anchorPos?: Offset;
  readonly atkBase: number;
  readonly castIndex: number | null;
  readonly endAt: number;
  readonly interval: number;
  nextStrikeAt: number;
  remaining: number;
}

const distBetween = (a: Offset, b: Offset): number => Math.hypot(a.row - b.row, a.col - b.col);

const inBoxX1 = (p: Offset, center: Offset): boolean =>
  Math.max(Math.abs(p.row - center.row), Math.abs(p.col - center.col)) <= 1 + EPS;

/**
 * 异客（char_472_pasngr，术师／链术师，Ⅳ阶）。
 *
 * 证据等级（A 级：`char_472_pasngr.745993.ab`、`[uc]skills.9ad938.ab`、
 * `buff_template_holder.118f18.ab`、`[uc]projectiles.c4ef20.ab`、`chararts/char_472_pasngr.ab`；
 * B 级：`character_table`、`skill_table`、`battle_equip_table`）：
 * - 特性：攻击造成法术伤害并按 `CircleCollider2D`（`r = 1.7`）在敌人间跳跃（E0/E1 3 目标，E2 4 目标），
 *   每次跳跃伤害乘以 `0.85`（X 模组 `0.9`，Y 模组 `1.0`）并造成 `0.5s` 停顿（X 模组 `0.8s`）。
 * - T1「机理分析」（`pasngr_t_1`，`_additiveActiveBuffs`、`_targetFamilyMask: 31`）：伤前检查目标当前血量比例
 *   `>= hp_ratio`（`0.8`，Y3 `0.7`），施加非派生 `pasngr_t_1[enhance]`（`overrideType: DEFAULT`、`maxStackCnt: 1`），
 *   事件 10 按 `CheckEntityEquals(BUFF_SOURCE, MODIFIER_SOURCE)` 无过滤乘算 `DamageScale`（触发段即生效）。
 * - T2「孤卒」（`pasngr_t_2`）：`triggerInterval: 0.2s`、`waitFirstTriggerInterval: 1`，检查 `x-5`（周围 4 格）
 *   无敌人时施加 `ATK / MULTIPLIER`（E2 `0.08`，3 潜 `0.10`）；X2/X3 `pasngr_e_t_10` 同间隔施加
 *   `sp_recovery_per_sec: 0.15 / 0.25`。
 * - S1「电能之触」：`attackSkill`（自动，6 SP，`-8503048755615441650`），倍率 `1.8 / 2.1`，4 目标，
 *   停顿 `1.5s`（`pasngr_s_1.sluggish` 不被 X 模组 `skill@sluggish: 0.8` 覆盖）。
 * - S2「聚焦指令」：手动 `28 / 31s`（47/44 SP，初 13/16），`switch_mode_restart_fsm` 切 Mode 1，
 *   攻击力 `+15% / +20%`，最多 5 目标，`base_attack_time` 为 `MULTIPLIER`（`×0.7 / ×0.6`，即 `1.61s / 1.38s`）。
 * - S3「辉煌裂片」：手动顺发（35/34 SP，2 充能，`_allowNoTarget: 0`），`FROM_ANIMATION`（`Skill3` Front
 *   `36/30s = 1.2s`，`OnAttack` `8/30s`；Back `1.0s`），`_useCachedAtkOnly: 1`，`_emitToInputPosWhenTargetIsInvalid: 1`。
 *   `projectile_chr_pasngr_s3` 持续 `4.0s`（`_waitFirstPeriod: 1`、`interval: 0.5s`，共 8 次落雷，
 *   `_stopWhenSourceInvalid: 1`、`_detachAllBuffsWhenStopped: 1`），`GroupSelector` 经 `BoxRange x-1`
 *   择首目标后以 `r = 1.7` 跳跃最多 4 目标。
 * - S0/S1 20 fps 精确帧表由 `attack-cadence.json` 提供（`_waitForProjectileInvalid: 1`，投射物速度 15 格/秒）。
 */
export function pasngr({
  index, stage, elite, moduleType, moduleAttributes, effects: e, talents: t = {},
}: OperatorConfig): OperatorMechanics {
  const rankElite = elite ?? 2;
  const isE1 = rankElite >= 1;
  const isE2 = rankElite >= 2;
  const x = moduleType === 'X' && stage > 0;
  const y = moduleType === 'Y' && stage > 0;
  const aMod = moduleType === 'A' && stage > 0;
  const noEnemyAround = e.pasngr_no_enemy_around === undefined ? true : Boolean(e.pasngr_no_enemy_around);

  const rawT1Scale = t['pasngr_t_1[enhance].damage_scale'] ?? (isE2 ? 1.2 : 1.1);
  const isPot6 = rawT1Scale >= (isE2 ? 1.24 : 1.14);
  const t1Scale = !isE1 ? 1
    : y && stage >= 3 ? (isPot6 ? 1.33 : 1.28)
    : y && stage === 2 ? (isPot6 ? 1.3 : 1.25)
    : rawT1Scale;
  const t1HpRatio = y && stage >= 3 ? 0.7 : (t.hp_ratio ?? 0.8);
  const t1Duration = y && stage >= 2 ? 4 : (t['pasngr_t_1[enhance].duration'] ?? 3);

  const t2Atk = isE2 ? (t.atk ?? 0.08) : 0;
  const xSpRegen = x && stage >= 3 ? 0.25 : x && stage === 2 ? 0.15 : 0;
  const modAspd = x ? (moduleAttributes?.attack_speed ?? 0) : 0;

  const chainDecay = y ? 1.0 : x ? 0.9 : 0.85;
  const baseSluggish = x ? 0.8 : 0.5;
  const s0MaxTargets = isE2 ? 4 : 3;
  const s1Scale = e['pasngr_s_1.atk_scale']!;
  const s1MaxTargets = Math.max(1, Math.round(e['pasngr_s_1.max_target'] ?? 4));
  const s1Sluggish = e['pasngr_s_1.sluggish'] ?? 1.5;
  const s2MaxTargets = Math.max(1, Math.round(e['attack@max_target'] ?? 5));
  const s3Scale = e.atk_scale!;
  const s3MaxTargets = Math.max(1, Math.round(e['chain.max_target'] ?? 4));
  const s3Duration = e.projectile_delay_time ?? e.duration ?? S3_DEFAULT_DURATION;
  const s3Interval = e.interval ?? S3_DEFAULT_INTERVAL;
  const s3Sluggish = x ? 0.8 : (e.sluggish ?? 0.5);

  const enhanceUntil = new Map<number, number>();
  const pendingSpawns: PendingS3Spawn[] = [];
  const storms: ActiveS3Storm[] = [];
  let lockedUntil = -Infinity;
  let attackAllowed = true;

  const aliveTargets = (ctx: BattleActions): number[] =>
    (ctx.allTargets?.() ?? ctx.targets).filter((id) => ctx.hp(id) > 0);

  const applyT1 = (ctx: BattleActions, target: number) => {
    if (!isE1) return;
    const hp = ctx.hp(target);
    if (hp <= 0) return;
    const maxHp = ctx.targetMaxHp;
    const highHp = maxHp === undefined || !Number.isFinite(maxHp) || maxHp <= 0
      || hp / maxHp >= t1HpRatio - EPS;
    if (highHp) enhanceUntil.set(target, ctx.time + t1Duration);
  };

  const chainTargets = (ctx: BattleActions, first: number, maxTargets: number): number[] => {
    const visited = new Set<number>([first]);
    const order = [first];
    let cur = first;
    while (order.length < maxTargets) {
      const curPos = ctx.targetOffset(cur);
      const candidates = ctx.splash(cur, CHAIN_RADIUS).filter((id) => !visited.has(id) && ctx.hp(id) > 0);
      if (candidates.length === 0) break;
      let next = candidates[0]!;
      if (curPos) {
        let bestDist = Infinity;
        for (const id of candidates) {
          const p = ctx.targetOffset(id);
          const d = p ? distBetween(curPos, p) : Infinity;
          if (d < bestDist - EPS) {
            bestDist = d;
            next = id;
          }
        }
      }
      visited.add(next);
      order.push(next);
      cur = next;
    }
    return order;
  };

  const emitChain = (
    ctx: BattleActions,
    first: number,
    maxTargets: number,
    baseScale: number,
    sluggish: number,
    tag: 'attack' | 'skill',
    modelId: string,
    castIndex?: number | null,
    atkBase?: number,
  ) => {
    const order = chainTargets(ctx, first, maxTargets);
    for (let k = 0; k < order.length; k++) {
      const target = order[k]!;
      if (ctx.hp(target) <= 0) continue;
      applyT1(ctx, target);
      if (sluggish > 0) ctx.stop?.(target, sluggish);
      ctx.attack(target, {
        type: 'arts',
        scale: baseScale * (chainDecay ** k),
        tag,
        additional: false,
        primaryAttack: k === 0,
        ...(castIndex !== undefined ? { castIndex } : {}),
        ...(atkBase !== undefined ? { atkBase } : {}),
        modelId,
      });
    }
  };

  const pickStormTarget = (ctx: BattleActions, storm: ActiveS3Storm): number | undefined => {
    const alive = aliveTargets(ctx);
    if (alive.length === 0) return undefined;
    if (!storm.anchorPos) return ctx.hp(storm.anchor) > 0 ? storm.anchor : alive[0];
    const inBox = alive.filter((id) => {
      const p = ctx.targetOffset(id);
      return p !== undefined && inBoxX1(p, storm.anchorPos!);
    });
    if (inBox.length === 0) return undefined;
    if (inBox.includes(storm.anchor)) return storm.anchor;
    let best = inBox[0]!;
    let bestDist = Infinity;
    for (const id of inBox) {
      const p = ctx.targetOffset(id);
      const d = p ? distBetween(p, storm.anchorPos) : Infinity;
      if (d < bestDist - EPS) {
        bestDist = d;
        best = id;
      }
    }
    return best;
  };

  return {
    params: PASNGR_PARAMS,
    ...(index === 1 ? { attackSkill: true } : {}),
    ...(index === 2 ? { resetAttackOnCast: true } : {}),
    ...(index === 3 ? {
      instant: true,
      chargeCount: Math.max(1, Math.round(e.ct ?? 2)),
      requiresTargetToCast: true,
      recoveryBlock: () => S3_CAST_LOCK,
    } : {}),
    activeModifiers: () => index === 2
      ? [mod('atkPct', e.atk! * 100), mod('intervalMult', 1 + e.base_attack_time!)]
      : [],
    traitModifiers: ({ at }) => [
      ...(modAspd > 0 ? [traitMod('aspd', modAspd, MOD_X)] : []),
      ...(t2Atk > 0 && noEnemyAround && at + EPS >= T2_FIRST_TICK
        ? [traitMod('atkPct', t2Atk * 100, TALENT_T2)]
        : []),
    ],
    spRecoveryPerSecond: (ctx) =>
      xSpRegen > 0 && noEnemyAround && ctx.time + EPS >= T2_FIRST_TICK ? xSpRegen : 0,
    modifyDamageHit: (target, hit) => {
      if (t1Scale === 1) return hit;
      const until = enhanceUntil.get(target) ?? -Infinity;
      return hit.t + EPS < until
        ? { ...hit, damageScale: (hit.damageScale ?? 1) * t1Scale }
        : hit;
    },
    battleStart() {
      enhanceUntil.clear();
      pendingSpawns.length = 0;
      storms.length = 0;
      lockedUntil = -Infinity;
      attackAllowed = true;
    },
    ...(index === 3 ? {
      canStart: (ctx: BattleActions) =>
        ctx.time + EPS >= lockedUntil && ctx.targets.some((id) => ctx.hp(id) > 0),
    } : {}),
    canAttack: () => attackAllowed,
    start(ctx) {
      if (index !== 3) return;
      const anchor = ctx.targets.find((id) => ctx.hp(id) > 0);
      if (anchor === undefined) return;
      lockedUntil = ctx.time + S3_CAST_LOCK;
      attackAllowed = false;
      ctx.delayNextAttack?.(S3_CAST_LOCK);
      pendingSpawns.push({
        at: ctx.time + S3_SPAWN_DELAY,
        anchor,
        anchorPos: ctx.targetOffset(anchor),
        castIndex: ctx.castIndex ?? null,
      });
      pendingSpawns.sort((a, b) => a.at - b.at);
    },
    update(ctx) {
      while (pendingSpawns[0] && pendingSpawns[0].at <= ctx.time + EPS) {
        const pending = pendingSpawns.shift()!;
        const anchorAlive = ctx.hp(pending.anchor) > 0;
        const alive = aliveTargets(ctx);
        const anchorPos = anchorAlive ? (ctx.targetOffset(pending.anchor) ?? pending.anchorPos) : pending.anchorPos;
        const snapTarget = anchorAlive ? pending.anchor : alive[0];
        const atkBase = snapTarget !== undefined ? ctx.snapshotAtk(snapTarget) : ctx.selfAtk;
        const count = s3Interval > 0 ? Math.floor(s3Duration / s3Interval + EPS) : 0;
        if (count > 0) {
          storms.push({
            anchor: pending.anchor,
            anchorPos,
            atkBase,
            castIndex: pending.castIndex,
            endAt: pending.at + s3Duration,
            interval: s3Interval,
            nextStrikeAt: pending.at + s3Interval,
            remaining: count,
          });
        }
      }
      for (let i = storms.length - 1; i >= 0; i--) {
        const storm = storms[i]!;
        while (storm.remaining > 0 && storm.nextStrikeAt <= ctx.time + EPS) {
          const first = pickStormTarget(ctx, storm);
          const clampedSluggish = Math.max(0, Math.min(s3Sluggish, storm.endAt - ctx.time));
          if (first !== undefined) {
            emitChain(
              ctx, first, s3MaxTargets, s3Scale, clampedSluggish,
              'skill', 'pasngr.s3', storm.castIndex, storm.atkBase,
            );
          }
          storm.remaining -= 1;
          storm.nextStrikeAt += storm.interval;
        }
        if (storm.remaining <= 0) storms.splice(i, 1);
      }
      attackAllowed = ctx.time + EPS >= lockedUntil;
    },
    fire(ctx, active) {
      const first = ctx.targets.find((id) => ctx.hp(id) > 0);
      if (first === undefined) return;
      if (index === 1 && active) {
        emitChain(ctx, first, s1MaxTargets, s1Scale, s1Sluggish, 'skill', 'pasngr.s1', ctx.castIndex ?? null);
        return;
      }
      if (index === 2 && active) {
        emitChain(ctx, first, s2MaxTargets, 1, baseSluggish, 'skill', 'pasngr.s2', ctx.castIndex ?? null);
        return;
      }
      emitChain(ctx, first, s0MaxTargets, 1, baseSluggish, 'attack', 'pasngr.attack');
    },
    warnings: () => [
      `第二天赋「孤卒」${xSpRegen > 0 ? `与 X 模组额外回技（+${xSpRegen} SP/s）` : ''}由参数 pasngr_no_enemy_around 控制（当前：${noEnemyAround ? '周围无敌人' : '周围有敌人'}），按客户端 triggerInterval=0.2s、waitFirstTriggerInterval=1 于 t ≥ 0.2s 生效。`,
      `第一天赋「机理分析」（血线 ≥ ${(t1HpRatio * 100).toFixed(0)}%，伤害 ×${t1Scale}，持续 ${t1Duration}s）为伤前非派生增益且触发段即生效；无限血木桩视作 100% 血量常驻。装备附加伤害（equipment.additional）绕过引擎 modifyDamageHit，暂未吃该增伤。`,
      `链式跳跃半径 ${CHAIN_RADIUS} 格（当前衰减 ×${chainDecay}/跳）；无目标坐标时按全体存活目标近似，单木桩场景自然退化为单体。`,
      'S0/S1 在 20 fps 下使用精确帧表（_waitForProjectileInvalid=1，投射物速度 15 格/秒；600 攻速下消费帧 2、收招帧 8，余 6 帧 / 0.30s 折合 4.5 格，常规射程内不额外拖帧；未计入超距飞行等待帧）。',
      ...(x ? [
        `X 模组「电磁调节器」固定攻速 +${modAspd} 经 traitModifiers 注入；停顿覆盖 S0/S2/S3 至 0.8s，不覆盖 S1 的 1.5s（pasngr_s_1.sluggish）。`,
      ] : []),
      ...(y ? [
        'Y 模组「王权金币」固定生命上限 +20/40/60 为生存属性忽略；固定攻击力 +70/85/100 已由基础面板计入。',
      ] : []),
      ...(aMod ? [
        'A 模组「异客特限证章」（RA-A，仅【生息演算】生效）的专属效果（pasngr_e_004 等）已忽略；固定生命上限 +100/130/150 为生存属性忽略，固定攻击力 +70/80/90 已由基础面板计入。',
      ] : []),
      ...(index === 2 ? [
        'S2「聚焦指令」攻击间隔为档位相关乘算（R4 ×0.7 = 1.61s，R7 ×0.6 = 1.38s），沿用公式帧间隔；关技时 switch_mode_restart_fsm 的状态机重置未强行归零下一次普攻计时；射程前伸 +1 格在无坐标时未过滤目标。',
      ] : []),
      ...(index === 3 ? [
        'S3「辉煌裂片」施法锁攻与阻回按正面 Skill3 剪辑 1.2s（36/30s，背面为 1.0s）及 OnAttack 8/30s 建模；未逐格过滤 x-3 选敌射程，无坐标时风暴退化为优先锚点；引擎 stop() 会覆写既有停顿剩余时间；投射物 _extraDelayTime=0.3s 仅影响表现留存不增加落雷段数。',
      ] : []),
      '卫戍特质（garrison_161_a/b：进入休整期获得道具）为非 DPS 效果，已忽略。',
    ],
  };
}

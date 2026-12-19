import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

const EPS = 1e-8;
const ATTACK_EVENTS = [14 / 30, 17 / 30] as const;
const S1_EVENTS = [11 / 30, 20 / 30] as const;
const S2_EVENT = 8 / 30;
const S3_START_EVENT = 4 / 30;
const S3_BOMB_START = 8 / 30;
const S3_BOMB_RADIUS = 1.0;

export const IRENE_PARAMS = [
  {
    key: 'irene_seamonster',
    label: '场上有【海怪】敌人',
    min: 0, max: 1, step: 1, default: 0,
    optionLabels: { 0: '否', 1: '是（T2 加成翻倍）' },
    note: '第二天赋「净化之剑」的攻速与 Y 模组 2/3 阶攻击加成在场上有【海怪】敌人时翻倍。',
  },
  {
    key: 'irene_light_target',
    label: '目标重量 ≤ 3（S2 浮空）',
    skillIndex: 2,
    min: 0, max: 1, step: 1, default: 0,
    optionLabels: { 0: '否（不浮空）', 1: '是（浮空）' },
    note: '二技能「裂潮」仅令重量 ≤ 3 的敌人浮空；木桩默认按重型（不浮空）估算。',
  },
] satisfies readonly ParamSpec[];

interface QueuedStrike {
  readonly at: number;
  readonly target: number;
  readonly scale: number;
  readonly tag: 'attack' | 'skill';
  readonly modelId: string;
  readonly castIndex?: number | null;
  readonly primaryAttack?: boolean;
  readonly levitate?: number;
}

/**
 * 艾丽妮（char_4009_irene，近卫／剑豪，Ⅴ阶）。
 *
 * 卫戍特质「【伊比利亚】每叠加 2/1 层攻击力 +1%」由 `kits.stackAttack` 在
 * `resolve/pipeline.ts` 统一结算，此处不重复注入。
 * X 模组固定攻速（5/6/7）不被 `resolveStats` 自动吸收，经 `traitModifiers` 注入。
 */
export function irene({
  index, stage, moduleType, moduleAttributes, effects: e, talents: t = {}, slotId,
}: OperatorConfig): OperatorMechanics {
  const x = moduleType === 'X' && stage > 0;
  const y = moduleType === 'Y' && stage > 0;
  const seamonster = Boolean(e.irene_seamonster);
  const lightTarget = Boolean(e.irene_light_target);

  const prob = t.prob ?? 0.5;
  const pen = x && stage >= 3 ? 0.55 : (t.def_penetrate ?? 0.5);
  const killAirSp = x && stage >= 2 ? (stage === 2 ? 4 : 6) : 0;
  const t2Aspd = (t.attack_speed ?? 18) * (seamonster ? 2 : 1);
  const t2Atk = (y && stage >= 2 ? (stage === 2 ? 0.03 : 0.05) : (t.atk ?? 0)) * (seamonster ? 2 : 1);
  const modAspd = x ? (moduleAttributes?.attack_speed ?? 0) : 0;

  const levitateUntil = new Map<number, number>();
  const queue: QueuedStrike[] = [];
  const pendingSp: number[] = [];

  let lockedUntil = -Infinity;
  let canAttack = true;
  let s2EndAt = Infinity;
  let skillActive = false;
  let killedAirThisSkill = false;

  let s3StartAt = Infinity;
  let s3NextBomb = Infinity;
  let s3BombsLeft = 0;
  let s3Cast: number | null = null;

  const enqueue = (item: QueuedStrike) => {
    queue.push(item);
    queue.sort((a, b) => a.at - b.at);
  };

  // 引擎在攻击起手即回 1 点技力，手动 S2/S3 会在下一帧施放；先结算在途普攻段避免反吃自身浮空。
  const flushPendingAttacks = (ctx: BattleActions) => {
    for (let i = 0; i < queue.length;) {
      const item = queue[i]!;
      if (item.modelId !== 'irene.attack') { i += 1; continue; }
      queue.splice(i, 1);
      hit(ctx, item.target, item.scale, item.tag, item.modelId, {
        castIndex: item.castIndex, primaryAttack: item.primaryAttack,
      });
    }
  };

  const isLevitated = (ctx: BattleActions, target: number) =>
    (levitateUntil.get(target) ?? -Infinity) > ctx.time + EPS && !(ctx.targetImmune?.('levitated') ?? false);

  const applyLevitate = (ctx: BattleActions, target: number, seconds: number) => {
    if (seconds <= 0 || ctx.hp(target) <= 0 || (ctx.targetImmune?.('levitated') ?? false)) return;
    levitateUntil.set(target, Math.max(levitateUntil.get(target) ?? -Infinity, ctx.time + seconds));
  };

  const hit = (
    ctx: BattleActions,
    target: number,
    scale: number,
    tag: 'attack' | 'skill',
    modelId: string,
    opts?: { readonly castIndex?: number | null; readonly primaryAttack?: boolean; readonly weight?: number },
  ) => {
    if (ctx.hp(target) <= 0) return;
    const baseWeight = opts?.weight ?? 1;
    const triggerProb = isLevitated(ctx, target) ? 1 : prob;
    for (const [weight, physPen] of [
      [baseWeight * (1 - triggerProb), 0],
      [baseWeight * triggerProb, pen * 100],
    ] as const) {
      if (weight <= EPS) continue;
      ctx.attack(target, {
        type: 'physical',
        scale,
        tag,
        modelId,
        ...(opts?.castIndex !== undefined ? { castIndex: opts.castIndex } : {}),
        ...(opts?.primaryAttack ? { primaryAttack: true } : {}),
        expectation: { weight },
        ...(physPen > 0 ? { penPct: { phys: physPen } } : {}),
      });
    }
  };

  const skillTargets = (ctx: BattleActions) => {
    const alive = (ctx.allTargets?.() ?? ctx.targets).filter((id) => ctx.hp(id) > 0);
    return index === 2 ? alive.slice(0, e.max_target) : alive;
  };

  return {
    ...(index === 1 ? { attackSkill: true, recoveryBlock: (ctx) => ctx.attackPeriod } : {}),
    ...(index === 2 ? { instant: true, chargeCount: 2, recoveryBlock: (ctx) => ctx.attackPeriod } : {}),
    traitModifiers: () => [
      ...(t2Aspd > 0 ? [traitMod('aspd', t2Aspd, 'talent:irene')] : []),
      ...(t2Atk > 0 ? [traitMod('atkPct', t2Atk * 100, 'talent:irene')] : []),
      ...(y ? [traitMod('ignoreDefFlat', 70, 'module:irene.y')] : []),
      ...(modAspd > 0 ? [traitMod('aspd', modAspd, 'module:irene.x')] : []),
    ],
    modifyDamageHit: (_, h) => x && h.modelId.startsWith('irene.s')
      ? { ...h, damageScale: (h.damageScale ?? 1) * 1.1 } : h,
    attacksInMode: (active) => !(index === 3 && active),
    canAttack: (active) => canAttack && (index !== 3 || !active),
    canStart: (ctx) => {
      if (index !== 2) return true;
      return ctx.time + EPS >= lockedUntil && skillTargets(ctx).length > 0;
    },
    start(ctx) {
      if (index !== 2) return;
      flushPendingAttacks(ctx);
      const targets = skillTargets(ctx);
      lockedUntil = ctx.time + ctx.attackPeriod;
      canAttack = false;
      ctx.delayNextAttack?.(ctx.attackPeriod);
      s2EndAt = lockedUntil;
      skillActive = true;
      killedAirThisSkill = false;
      const speed = ctx.attackSpeed ?? 100;
      const at = ctx.time + S2_EVENT * 100 / speed;
      const castIndex = ctx.castIndex ?? null;
      const levitate = lightTarget ? (e.levitate ?? 0) : 0;
      for (const target of targets) {
        enqueue({ at, target, scale: e.atk_scale!, tag: 'skill', modelId: 'irene.s2', castIndex, primaryAttack: true, levitate });
      }
    },
    cast(ctx) {
      if (index !== 3) return;
      flushPendingAttacks(ctx);
      skillActive = true;
      killedAirThisSkill = false;
      s3Cast = ctx.castIndex ?? null;
      s3StartAt = ctx.time + S3_START_EVENT;
      s3BombsLeft = Math.round(e.multi_times ?? 10);
      s3NextBomb = s3BombsLeft > 0 ? ctx.time + S3_BOMB_START : Infinity;
    },
    skillFinished(ctx) {
      if (killedAirThisSkill && killAirSp > 0) pendingSp.push(ctx.time + 0.1);
      skillActive = false;
      killedAirThisSkill = false;
      s3StartAt = Infinity;
      s3NextBomb = Infinity;
      s3BombsLeft = 0;
      s3Cast = null;
    },
    onEnemyDefeated(ctx, target, sourceSlotId) {
      if (killAirSp <= 0 || killedAirThisSkill || !skillActive) return;
      if (sourceSlotId === slotId && isLevitated(ctx, target)) {
        killedAirThisSkill = true;
      }
    },
    update(ctx, active) {
      while (pendingSp[0] !== undefined && pendingSp[0] <= ctx.time + EPS) {
        pendingSp.shift();
        ctx.recover(killAirSp);
      }
      while (queue[0] && queue[0].at <= ctx.time + EPS) {
        const item = queue.shift()!;
        hit(ctx, item.target, item.scale, item.tag, item.modelId, {
          castIndex: item.castIndex, primaryAttack: item.primaryAttack,
        });
        if (item.levitate) applyLevitate(ctx, item.target, item.levitate);
      }
      if (s2EndAt !== Infinity && ctx.time + EPS >= s2EndAt) {
        if (killedAirThisSkill && killAirSp > 0) pendingSp.push(s2EndAt + 0.1);
        s2EndAt = Infinity;
        killedAirThisSkill = false;
        if (!active) skillActive = false;
      }
      canAttack = ctx.time + EPS >= lockedUntil;
      if (!active || index !== 3) return;
      if (ctx.time + EPS >= s3StartAt) {
        s3StartAt = Infinity;
        for (const target of skillTargets(ctx)) {
          hit(ctx, target, e.atk_scale!, 'skill', 'irene.s3.start', { castIndex: s3Cast, primaryAttack: true });
          applyLevitate(ctx, target, e.levitate ?? 0);
        }
      }
      while (ctx.time + EPS >= s3NextBomb && s3BombsLeft > 0) {
        s3BombsLeft--;
        s3NextBomb = s3BombsLeft > 0 ? s3NextBomb + (e.multi_hit_interval ?? 0.3) : Infinity;
        const pool = skillTargets(ctx);
        if (!pool.length) continue;
        const weight = 1 / pool.length;
        for (const center of pool) {
          for (const target of ctx.splash(center, S3_BOMB_RADIUS)) {
            hit(ctx, target, e.multi_atk_scale!, 'skill', 'irene.s3.bomb', { castIndex: s3Cast, weight });
          }
        }
      }
    },
    fire(ctx, powered) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      const speed = ctx.attackSpeed ?? 100;
      if (index === 1 && powered) {
        skillActive = true;
        killedAirThisSkill = false;
        const castIndex = ctx.castIndex ?? null;
        enqueue({
          at: ctx.time + S1_EVENTS[0] * 100 / speed,
          target, scale: e.atk_scale!, tag: 'skill', modelId: 'irene.s1',
          castIndex, primaryAttack: true, levitate: e.levitate ?? 0,
        });
        enqueue({
          at: ctx.time + S1_EVENTS[1] * 100 / speed,
          target, scale: e.atk_scale!, tag: 'skill', modelId: 'irene.s1',
          castIndex, primaryAttack: true,
        });
        return;
      }
      for (const offset of ATTACK_EVENTS) {
        enqueue({
          at: ctx.time + offset * 100 / speed,
          target, scale: 1, tag: 'attack', modelId: 'irene.attack',
          castIndex: null, primaryAttack: true,
        });
      }
    },
    warnings: () => [
      '第一天赋「审判之火」按自身技能追踪浮空状态（非浮空按期望概率拆分穿防）；固有空中目标或队友施加的浮空未自动标记。',
      '卫戍特质「【伊比利亚】每叠加 2/1 层攻击力 +1%」按开战快照层数由属性管线统一结算。',
      ...(index === 2 ? ['S2 攻击范围按在场目标近似（未逐格过滤 3-12 偏移），浮空由「目标重量 ≤ 3」参数控制。'] : []),
      ...(index === 3 ? ['S3 攻击范围按在场目标近似（未逐格过滤 x-1 偏移），多目标时轰炸按等权随机中心与半径 1.0 溅射期望分摊。'] : []),
      ...(moduleType === 'A' && stage > 0 ? ['特限模组（A）为集成战略专属，仅计入固定属性（生命/攻击）。'] : []),
    ],
  };
}

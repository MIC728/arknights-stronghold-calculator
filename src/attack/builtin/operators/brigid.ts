import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

const EPS = 1e-8;
const OUT_SPEED = 15;
const BACK_SPEED = OUT_SPEED * 0.25;
const BOUNCE_SPEED = 6;
const NORMAL_DELAY = 0.01;

export const BRIGID_PARAMS = [
  {
    key: 'brigid_target_distance',
    label: '目标距离（格）',
    input: 'number',
    min: 0, max: 4, step: 0.1, default: 1,
    note: '未配置场景坐标时，用于估算回旋镖去程/回程时间与 X 模组周围 8 格（≤ √2 格）增伤。',
  },
] satisfies readonly ParamSpec[];

interface QueuedHit {
  readonly at: number;
  readonly target: number;
  readonly scale: number;
  readonly tag: 'attack' | 'skill' | 'dot';
  readonly modelId: string;
  readonly castIndex: number | null;
  readonly primaryAttack?: boolean;
  readonly normalAttack?: boolean;
  readonly stop?: number;
}

/**
 * 水灯心（char_4177_brigid，狙击／回环射手，Ⅲ阶）。
 *
 * 卫戍特质：造成的全部伤害变为弱点伤害（`weaknessAll: true`）。
 */
export function brigid({
  index, stage, moduleType, effects: e, talents: t = {},
}: OperatorConfig): OperatorMechanics {
  const x = moduleType === 'X' && stage > 0;
  const defaultDist = Math.max(0, e.brigid_target_distance ?? 1);
  const threshold = x && stage >= 2 ? (stage === 2 ? 18 : 16) : (t.trigger_damage_count ?? 20);

  const targetOffsets = new Map<number, { readonly row: number; readonly col: number } | undefined>();
  const queue: QueuedHit[] = [];
  let hasBoomerang = true;
  let boomerangReturnsAt = -Infinity;
  let hitsDealt = 0;
  let t1Triggered = false;

  const enqueue = (item: QueuedHit) => {
    queue.push(item);
    queue.sort((a, b) => a.at - b.at);
  };

  const cacheOffsets = (ctx: BattleActions) => {
    for (const id of ctx.allTargets?.() ?? ctx.targets) {
      targetOffsets.set(id, ctx.targetOffset(id));
    }
  };

  const distOf = (ctx: BattleActions, target: number) => {
    const p = ctx.targetOffset(target);
    return p ? Math.hypot(p.row, p.col) : defaultDist;
  };

  const hopDist = (ctx: BattleActions, from: number, to: number) => {
    const pa = ctx.targetOffset(from);
    const pb = ctx.targetOffset(to);
    return pa && pb ? Math.hypot(pb.row - pa.row, pb.col - pa.col) : 1;
  };

  const inEightTiles = (target: number) => {
    const p = targetOffsets.get(target);
    return p ? Math.max(Math.abs(p.row), Math.abs(p.col)) <= 1 : defaultDist <= Math.SQRT2 + 1e-6;
  };

  return {
    weaknessAll: true,
    ...(index === 1 ? { attackSkill: true } : {}),
    resetAttackOnCast: index === 2,
    activeModifiers: () => index === 2 ? [mod('atkPct', e.atk! * 100)] : [],
    traitModifiers: () => t1Triggered && x && stage >= 2
      ? [traitMod('atkPct', stage === 2 ? 6 : 10, 'module:brigid.x')] : [],
    modifyDamageHit: (target, h) => x && h.modelId.startsWith('brigid.') && inEightTiles(target)
      ? { ...h, atkScale: h.atkScale * 1.1 } : h,
    attacksInMode: () => true,
    canAttack: () => hasBoomerang,
    battleStart: cacheOffsets,
    update(ctx) {
      cacheOffsets(ctx);
      if (!hasBoomerang && ctx.time + EPS >= boomerangReturnsAt) {
        hasBoomerang = true;
        boomerangReturnsAt = -Infinity;
      }
      while (queue[0] && queue[0].at <= ctx.time + EPS) {
        const item = queue.shift()!;
        if (ctx.hp(item.target) <= 0) continue;
        ctx.attack(item.target, {
          type: 'physical',
          scale: item.scale,
          tag: item.tag,
          modelId: item.modelId,
          castIndex: item.castIndex,
          ...(item.primaryAttack ? { primaryAttack: true } : {}),
          ...(item.normalAttack ? { normalAttack: true } : {}),
        });
        if (item.stop) ctx.stop?.(item.target, item.stop);
      }
    },
    onDamageDealt(_ctx, _target, h, _arts, weight) {
      if (t1Triggered || h.isAdditional || weight <= 0) return;
      hitsDealt += weight;
      if (hitsDealt + EPS >= threshold) t1Triggered = true;
    },
    fire(ctx, powered) {
      cacheOffsets(ctx);
      const target = ctx.targets[0];
      if (target === undefined) return;
      hasBoomerang = false;
      const d0 = distOf(ctx, target);
      const hitAt = ctx.time + d0 / OUT_SPEED;

      if (index === 1 && powered) {
        const castIndex = ctx.castIndex ?? null;
        const scale = e.atk_scale!;
        enqueue({ at: hitAt, target, scale, tag: 'skill', modelId: 'brigid.s1', castIndex, primaryAttack: true });
        let prev = target;
        let now = hitAt;
        const bounces = Math.round(e.times ?? 0);
        const pool = ctx.allTargets?.() ?? ctx.targets;
        for (let i = 0; i < bounces; i++) {
          const others = pool.filter((id) => id !== prev && ctx.hp(id) > 0);
          if (!others.length) break;
          others.sort((a, b) => hopDist(ctx, prev, a) - hopDist(ctx, prev, b));
          const next = others[0]!;
          now += hopDist(ctx, prev, next) / BOUNCE_SPEED;
          enqueue({ at: now, target: next, scale, tag: 'skill', modelId: 'brigid.s1', castIndex });
          prev = next;
        }
        boomerangReturnsAt = now + NORMAL_DELAY + distOf(ctx, prev) / BACK_SPEED;
        return;
      }

      if (index === 2 && powered) {
        const castIndex = ctx.castIndex ?? null;
        enqueue({
          at: hitAt, target, scale: 1, tag: 'skill', modelId: 'brigid.s2',
          castIndex, primaryAttack: true, stop: e['attack@sluggish'] ?? 0,
        });
        const cutInterval = e['attack@interval'] ?? 0.25;
        const cutDur = e['attack@cut_duration'] ?? 1;
        const cutScale = e['attack@cut_scale'] ?? 1;
        const cutCount = Math.round(cutDur / cutInterval);
        for (let i = 1; i <= cutCount; i++) {
          enqueue({
            at: hitAt + i * cutInterval,
            target, scale: cutScale, tag: 'dot', modelId: 'brigid.s2.cut',
            castIndex, normalAttack: true,
          });
        }
        const stay = e['attack@projectile_delay_time'] ?? cutDur;
        boomerangReturnsAt = hitAt + stay + d0 / BACK_SPEED;
        return;
      }

      enqueue({ at: hitAt, target, scale: 1, tag: 'attack', modelId: 'brigid.attack', castIndex: null, primaryAttack: true });
      boomerangReturnsAt = hitAt + NORMAL_DELAY + d0 / BACK_SPEED;
    },
    warnings: () => [
      '天赋「结绳老手」达到命中次数后的常驻物理闪避仅影响生存；X 模组 2/3 阶触发后的常驻加攻（+6%/+10%）已计入。',
      ...(index === 1 ? ['S1 弹射选敌半径未解出，多目标时默认按最近的其他在场目标（无坐标时间距 1 格）近似。'] : []),
      ...(index === 2 ? ['S2 切割段按客户端 NORMAL 实时攻击力结算（不锁面板），目标提前被击倒时跳过剩余切割。'] : []),
    ],
  };
}

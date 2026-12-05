import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

const EPS = 1e-8;
type Offset = { row: number; col: number };
const inRange = ({ row, col }: Offset) => Math.abs(Math.round(row)) <= 1 && col >= -0.5 && col < (Math.round(row) === 0 ? 3.5 : 1.5);
const inS2 = ({ row, col }: Offset) => Math.round(row) === 0 && col >= -0.5 && col < 4.5;
const inS3 = ({ row, col }: Offset) => Math.abs(Math.round(row)) <= 1 && col >= -0.5 && col < (Math.round(row) === 0 ? 3.5 : 2.5);

export function qiubai({ index, stage, moduleType, effects: e, talents: t = {}, moduleAttributes }: OperatorConfig): OperatorMechanics {
  const x = moduleType === 'X' && stage > 0;
  const y = moduleType === 'Y' && stage > 0;
  const rootChance = (t.prob ?? 0.2) + (y && stage >= 2 ? stage === 2 ? 0.03 : 0.05 : 0);
  const talentScale = (t.atk_scale ?? 0.4) + (x && stage >= 2 ? 0.05 : 0);
  const roots = new Map<number, { end: number; chance: number }[]>();
  const firstHit = new Set<number>();
  const delayedTalent: { target: number; at: number; castIndex: number | null }[] = [];
  const bursts: { target: number; at: number; castIndex: number | null }[] = [];
  let skillActive = false;
  let stacks = 0;
  let nearby = 0;
  let finishAt = Infinity;

  const targetsIn = (ctx: BattleActions, range: (pos: Offset) => boolean) => (ctx.allTargets?.() ?? ctx.targets).filter((id) => {
    const offset = ctx.targetOffset(id);
    return !offset || range(offset);
  });
  const applyRoot = (ctx: BattleActions, target: number, seconds: number, chance: number) => {
    const held = (roots.get(target) ?? []).filter(({ end }) => end > ctx.time + EPS);
    held.push({ end: ctx.time + seconds, chance });
    roots.set(target, held);
  };
  const afterHit = (ctx: BattleActions, target: number, castIndex: number | null) => {
    const first = !firstHit.has(target);
    firstHit.add(target);
    if (!ctx.targetImmune?.('rooted')) {
      if (first && y && stage >= 2) applyRoot(ctx, target, 3, 1);
      else applyRoot(ctx, target, t.duration ?? 1.5, rootChance);
    }
    delayedTalent.push({ target, castIndex, at: ctx.time + 0.1 });
  };
  const sword = (ctx: BattleActions, target: number, close: boolean) => {
    const scale = close ? e.sword_end_atk_scale! : e.sword_begin_atk_scale!;
    ctx.attack(target, { type: close ? 'physical' : 'arts', scale,
      tag: 'skill', modelId: close ? 'qiubai.s2.finish' : 'qiubai.s2.start' });
  };

  return {
    ...(index === 1 ? { attackSkill: true } : index === 2 ? { castWindup: 15 / 30 } : {}),
    activeModifiers: () => index === 1 ? [] : [mod('atkPct', e.atk! * 100),
      ...(index === 3 ? [mod('aspd', stacks * e.attack_speed!)] : [])],
    traitModifiers: () => [traitMod('aspd', (moduleAttributes?.attack_speed ?? 0) + (y && nearby >= 2 ? 12 : 0), 'module:qiubai')],
    targetInRange: (p) => (skillActive && index === 2 ? inS2 : skillActive && index === 3 ? inS3 : inRange)(p),
    battleStart(ctx) { nearby = targetsIn(ctx, inRange).length; },
    canAttack: () => true,
    start(ctx) {
      if (index !== 2) return;
      for (const id of targetsIn(ctx, inS2)) {
        sword(ctx, id, false);
        ctx.stop?.(id, 1.2);
      }
    },
    cast(ctx) {
      skillActive = true;
      if (index === 2) finishAt = ctx.time + e.sword_end_duration!;
    },
    skillFinished() { skillActive = false; stacks = 0; },
    fire(ctx, active) {
      const skill = active;
      const arts = skill && index === 3;
      for (const target of ctx.targets.slice(0, arts ? 3 : 1)) {
        const melee = ctx.blockedTargets?.().includes(target) ?? false;
        const castIndex = skill ? ctx.castIndex ?? null : null;
        if (skill && index === 1 && !ctx.targetImmune?.('rooted')) {
          applyRoot(ctx, target, e.duration!, 1);
          bursts.push({ target, at: ctx.time + e.duration!, castIndex });
        }
        ctx.attack(target, { type: arts ? 'arts' : 'physical', scale: arts || melee || (skill && index === 1) ? 1 : 0.8,
          tag: skill ? 'skill' : 'attack', modelId: skill ? `qiubai.s${index}.attack` : 'qiubai.attack' });
      }
      if (arts) stacks = Math.min(stacks + 1, e.max_stack_cnt!);
    },
    update(ctx, active) {
      nearby = ctx.targets.length;
      if (index === 2 && active) {
        for (const id of ctx.targets) ctx.stop?.(id, ctx.frameStep * 2);
        if (ctx.time + EPS >= finishAt) {
          finishAt = Infinity;
          for (const id of targetsIn(ctx, inS2)) sword(ctx, id, true);
        }
      }
      for (let i = bursts.length - 1; i >= 0; i--) {
        const { target, at, castIndex } = bursts[i]!;
        if (ctx.time + EPS < at && ctx.hp(target) > 0) continue;
        bursts.splice(i, 1);
        for (const id of ctx.splash(target, 1.7)) {
          ctx.attack(id, { type: 'arts', scale: e.aoe_scale!, tag: 'skill', modelId: 'qiubai.s1.burst', castIndex });
        }
      }
      while (delayedTalent[0] && ctx.time + EPS >= delayedTalent[0].at) {
        const { target, castIndex } = delayedTalent.shift()!;
        const rooted = 1 - (roots.get(target) ?? []).filter(({ end }) => end > ctx.time + EPS)
          .reduce((without, { chance }) => without * (1 - chance), 1);
        const stopped = ctx.targetStopped?.(target) ?? false;
        const weight = stopped ? 1 : rooted;
        if (weight <= EPS) continue;
        const dual = stopped && x ? rooted * (stage === 3 ? 0.2 : stage === 2 ? 0.1 : 0) : 0;
        ctx.attack(target, { type: 'arts', scale: talentScale * (1 + dual), tag: 'proc', additional: true,
          atkBase: ctx.snapshotAtk(target), skipSourceEvents: true,
          expectation: { weight }, modelId: 'qiubai.talent', castIndex });
      }
    },
    onDamageDealt(ctx, target, _hit, _artsDamage, weight, castIndex) {
      afterHit(ctx, target, castIndex);
      if (x) ctx.attack(target, { type: 'arts', scale: 0.1, atkBase: ctx.snapshotAtk(target), skipSourceEvents: true,
        tag: 'proc', additional: true, modelId: 'qiubai.module.x', expectation: { weight }, castIndex });
    },
    warnings: () => ['领主普攻默认按远程 80% 攻击力，场景明确阻挡的目标按近战。束缚逐目标按概率计算，停顿复用战斗状态，其他干员施加的束缚未接入。获得棋子时的盟约层数已由输入体现。'],
  };
}

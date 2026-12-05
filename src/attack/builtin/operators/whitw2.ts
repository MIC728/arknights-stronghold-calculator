import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';
import { mod } from './helpers.ts';

export const WHITW2_PARAMS: readonly ParamSpec[] = [{
  key: 's3_target_distance', label: 'S3 狼群估算距离（格）', skillIndex: 3,
  min: 0, max: 20, step: 0.1, default: 2, input: 'number',
  note: '单目标站在面朝方向，有明确站位时按实际坐标计算。影响狼群首段追击和范围伤害起始时间。',
}];

const EPS = 1e-8;
const BASE_ATTACK_INTERVAL = 1.3;
const WOLF_PERIOD_FRAMES = Array.from({ length: 501 }, (_, index) =>
  Math.max(1, Math.ceil(Math.fround(BASE_ATTACK_INTERVAL) * 100 / (index + 100) / 0.05 - 1)));

const quantizedInterval = (interval: number, step: number) => Math.ceil(interval / step - EPS) * step;

function lockedWolfPeriod(interval: number, step: number) {
  // MultiFunnelHitBehaviour subtracts one logic step before resetting its timer.
  const aspd = BASE_ATTACK_INTERVAL * 100 / interval;
  const speed = Math.round(aspd);
  const frames = step === 0.05 && Math.abs(aspd - speed) <= EPS ? WOLF_PERIOD_FRAMES[speed - 100] : undefined;
  return (frames ?? Math.max(1, Math.ceil(interval / step - 1 - EPS))) * step;
}

type Point = { readonly row: number; readonly col: number };
type Chain = { target?: number; repeats: number };
interface Hunt {
  readonly born: number;
  readonly angle: number;
  target?: number;
  from?: Point;
  position?: Point;
  chaseAt: number;
  next: number;
}

const distance = (a: Point, b: Point) => Math.hypot(a.row - b.row, a.col - b.col);
const travel = (time: number, initial: number, acceleration: number, max: number) => {
  const ramp = Math.min(time, (max - initial) / acceleration);
  return initial * ramp + acceleration * ramp ** 2 / 2 + (time - ramp) * max;
};
const radial = (angle: number, radius: number): Point => ({ row: Math.sin(angle) * radius, col: Math.cos(angle) * radius });

export function whitw2({ index, stage, moduleType, golden, effects: e, talents = {}, teamTalentTargets = [] }: OperatorConfig): OperatorMechanics {
  const x = moduleType === 'X' ? stage : 0;
  const initScale = x > 0 ? 0.35 : 0.2;
  const growthAt = talents.interval ?? Infinity;
  const chains: Chain[][] = [[], [], [], []];
  const normalFlights: { readonly target: number; readonly wolf: number; readonly at: number }[] = [];
  const hunts: Hunt[] = [];
  const zoneTicks = new Map<number, number>();
  let nextRemote = Infinity;
  let spawnAt = Infinity;
  let firstBodyHit = Infinity;
  let bodyReady = true;
  const wolfCount = (ctx: BattleActions, active: boolean) => 1 + Number(ctx.time + EPS >= 3 * growthAt) +
    (index === 1 ? 1 : active ? e['attack@cnt']! : 0);
  const point = (ctx: BattleActions, id: number) => ctx.targetOffset(id) ??
    { row: 0, col: e.s3_target_distance ?? 2 };

  const bite = (ctx: BattleActions, target: number, wolf: number, mode: number) => {
    if (ctx.hp(target) <= 0) return;
    const form = chains[mode]!;
    const chain = form[wolf] ??= { repeats: 0 };
    chain.repeats = chain.target === target ? chain.repeats + 1 : 0;
    chain.target = target;
    const cap = 1.1 * (ctx.time + EPS >= growthAt ? talents.scale ?? 1 : 1);
    ctx.attack(target, {
      type: 'arts', scale: Math.min(cap, initScale + chain.repeats * 0.15),
      tag: 'proc', additional: mode === 0, modelId: mode === 0 ? 'whitw2.wolf' : `whitw2.s${mode}.wolf`,
      // 普攻弹道在开技前发射，即使在技能期间命中也归属普攻。
      castIndex: mode === 0 ? null : undefined,
    });
  };

  const tickHunt = (ctx: BattleActions) => {
    if (ctx.time + EPS < spawnAt) return;
    const total = wolfCount(ctx, true);
    while (hunts.length < total) hunts.push({
      born: ctx.time, angle: hunts.length / total * 2 * Math.PI, chaseAt: Infinity, next: -Infinity,
    });
    const covered = new Set<number>();
    const points = new Map(ctx.targets.map((id) => [id, point(ctx, id)]));
    for (const [i, wolf] of hunts.entries()) {
      const elapsed = ctx.time - wolf.born;
      const scatter = e['attack@times']!;
      let at = radial(wolf.angle, 0.5 + travel(Math.min(elapsed, scatter), 0.1, 1.9, 2));
      if (wolf.from) at = wolf.from;
      if (elapsed + EPS >= scatter) {
        if (wolf.target === undefined || !points.has(wolf.target)) {
          if (wolf.from) at = wolf.position ?? at;
          const nearest = [...points].sort(([, a], [, b]) => distance(at, a) - distance(at, b) ||
            Math.hypot(a.row, a.col) - Math.hypot(b.row, b.col))[0];
          wolf.target = nearest?.[0];
          wolf.from = at;
          wolf.chaseAt = ctx.time;
          wolf.next = -Infinity;
        }
        if (wolf.target !== undefined) {
          const destination = points.get(wolf.target)!;
          const length = distance(at, destination);
          const fraction = length === 0 ? 1 : Math.min(1, travel(ctx.time - wolf.chaseAt, 2, 1, 4) / length);
          at = { row: at.row + (destination.row - at.row) * fraction, col: at.col + (destination.col - at.col) * fraction };
          if (fraction === 1 && ctx.time + EPS >= wolf.next) {
            bite(ctx, wolf.target, i, 3);
            wolf.next = ctx.time + lockedWolfPeriod(ctx.interval, ctx.frameStep);
          }
        }
      }
      wolf.position = at;
      for (const [id, p] of points) if (distance(at, p) <= e['attack@range_radius']! + EPS) covered.add(id);
    }
    for (const id of zoneTicks.keys()) if (!covered.has(id)) zoneTicks.delete(id);
    for (const target of covered) {
      if (ctx.time + EPS < (zoneTicks.get(target) ?? -Infinity)) continue;
      ctx.attack(target, { type: 'arts', scale: e['attack@magic_atk_scale']!, tag: 'dot', modelId: 'whitw2.s3.dot' });
      zoneTicks.set(target, ctx.time + 1);
    }
  };

  return {
    params: WHITW2_PARAMS,
    teamSkillTalent: { recipients: teamTalentTargets, initialSp: talents.sp ?? 0,
      firstSkillAspd: x === 3 ? 10 : x === 2 ? 6 : 0, source: 'talent:叙拉古的荣幸' },
    covenantOnKill: { id: 'siracusaShip', gain: talents.bond_add_count ?? 0,
      cap: talents.max_add_count_per_battle ?? 0, shared: golden ?? false },
    activeModifiers: () => [mod('atkPct', e.atk! * 100)],
    resetAttackOnCast: true,
    canAttack: (active) => !active || bodyReady,
    afterCast(ctx) {
      // 先保留 S2 释放到锁敌的首击模型，锁敌后的周期由狼的计时器决定。
      nextRemote = index === 2 ? ctx.time + quantizedInterval(ctx.interval, ctx.frameStep) : ctx.time;
      spawnAt = ctx.time + 0.1;
      const attackEvent = [5, 12, 3][index - 1]!;
      firstBodyHit = ctx.time + ctx.interval * attackEvent / 39;
      hunts.length = 0;
      zoneTicks.clear();
    },
    update(ctx, active) {
      bodyReady = ctx.time + EPS >= firstBodyHit;
      while (normalFlights[0] && ctx.time + EPS >= normalFlights[0].at) {
        const { target, wolf } = normalFlights.shift()!;
        bite(ctx, target, wolf, 0);
      }
      if (!active) return;
      if (index === 3) tickHunt(ctx);
      else if (ctx.time + EPS >= nextRemote && ctx.targets.length) {
        nextRemote = ctx.time + (index === 2 ? lockedWolfPeriod(ctx.interval, ctx.frameStep)
          : quantizedInterval(ctx.interval, ctx.frameStep));
        const count = wolfCount(ctx, true);
        for (let wolf = 0; wolf < count; wolf++) {
          const held = chains[index]![wolf]?.target;
          bite(ctx, held !== undefined && ctx.hp(held) > 0 ? held : ctx.targets[wolf % ctx.targets.length]!, wolf, index);
        }
      }
    },
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      ctx.attack(target, { type: 'arts', scale: 1, tag: active ? 'skill' : 'attack', modelId: 'whitw2.attack' });
      if (!active) {
        for (let wolf = 0; wolf < wolfCount(ctx, false); wolf++) {
          if (normalFlights.some((flight) => flight.wolf === wolf)) continue;
          normalFlights.push({ target, wolf, at: ctx.time + 0.5 });
        }
      }
    },
    warnings: () => [
      '荒芜拉普兰德按固定靶位结算，恐惧、沉默和减速对敌方行为的影响省略',
      '荒芜拉普兰德本体弹道按出手帧结算',
      ...(index === 1 ? ['荒芜拉普兰德 S1 按开技后保持当前形态，目标视为静止'] : []),
      ...(index === 3 ? ['荒芜拉普兰德 S3 以直线近似追击，范围按每模拟帧判断，缺少站位时使用默认目标距离'] : []),
    ],
  };
}

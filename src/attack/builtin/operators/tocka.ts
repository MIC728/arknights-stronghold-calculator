import { mod } from './helpers.ts';
import type { BattleActions, BattleUnit, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

const EPS = 1e-9;
const POLL = 0.2;
const BASIC = 'tocka.attack';
const MARK_ATTACK = 'tocka.t2.attack';
const MARK_DOT = 'tocka.t2.dot';
const S3_ATTACK = 'tocka.s3.attack';
const S1_MARK = 'tocka.s1';
const S2_MARK = 'tocka.s2';
export const TOCKA_PARAMS = [{
  key: 's2_auto_cast_mode',
  label: 'S2 代开范围',
  skillIndex: 2,
  min: 0, max: 1, step: 1, default: 0,
  optionLabels: { 0: '全队代开（最优 DPS）', 1: '模拟实战选人' },
  note: '全队代开只扩大手动技能的代开范围。攻速仍按二技能实际选人结算。',
}] satisfies readonly ParamSpec[];
// Spine 剪辑原始秒数与事件比例。引擎在下一逻辑帧执行到期事件。
const S1_CLIP = 35 / 30;
const S2_CLIP = 65 / 30;
const S1_RELEASE = 11 / 30;
const S2_RELEASE = 24 / 30;
const S3_BEGIN = 24 / 30;
const BASIC_EVENT_RATIO = 1 / 63;
const S3_EVENT_RATIO = 3 / 63;

interface Shot {
  at: number;
  readonly target: number;
  readonly model: typeof BASIC | typeof MARK_ATTACK | typeof S3_ATTACK;
  readonly castIndex?: number;
  flight: number | undefined;
  atk?: number;
}

const travel = (offset: BattleUnit['offset'], speed: number) =>
  offset ? Math.hypot(offset.row, offset.col) / speed : 0;

// 普通和精锐棋子均为精二，range_table 的 3-18。
const inAttackRange = (offset?: BattleUnit['offset']) => {
  if (!offset) return true;
  const row = Math.abs(Math.round(offset.row));
  const col = Math.round(offset.col);
  return row <= 2 && col >= 0 && col <= 3 - row;
};

/** 冻河的标记依赖选中对象实际施法、受击或离场的时间。 */
export function tocka({ index, effects: e, talents: t = {} }: OperatorConfig): OperatorMechanics {
  const teamwideAuto = index === 2 && e.s2_auto_cast_mode !== 1;
  const s2Marks = new Map<string, number>();
  const s2Auto = new Map<string, { next: number; end: number }>();
  let nextTeamAuto = POLL;
  const dots = new Map<number, { instances: { atk: number; end: number }[]; next: number }>();
  const shots: Shot[] = [];
  let releaseAt = Infinity;
  let resumeAt = 0;
  let attackReady = true;
  let s1Recipients: readonly string[] = [];
  let s2Flight: { slotId: string; at: number } | undefined;
  let enhanced = false;
  let s3Mark: string | undefined;
  let s3NextSp = Infinity;

  const armAttack = () => { enhanced = (t['attack@t2_buff_duration'] ?? 0) > 0; };
  const s1Targets = (ctx: BattleActions) => {
    const team = ctx.team;
    return team ? [...team.members()].reverse()
      .filter((unit) => unit.inRange && !team.marked(unit.slotId, S1_MARK))
      .slice(0, e.max_target) : [];
  };
  const s2Target = (ctx: BattleActions) => {
    const team = ctx.team;
    if (!team) return undefined;
    const eligible = [...team.members()].reverse().filter((unit) => unit.hasSkill && !team.marked(unit.slotId, S2_MARK));
    return eligible.find((unit) => unit.slotId !== team.self) ?? eligible[0];
  };

  const consumeS2 = (ctx: BattleActions, slotId: string) => {
    if (!s2Marks.delete(slotId)) return;
    const end = ctx.time + e.buff_duration!;
    if (!teamwideAuto) s2Auto.set(slotId, { next: ctx.time + POLL, end });
    ctx.team?.mark(slotId, S2_MARK, e.buff_duration!);
    ctx.team?.buff(slotId, 'aspd', e.attack_speed!, e.buff_duration!, 'support:冻河 · 意欲呼啸之心');
    ctx.recover(t.sp ?? 0);
  };

  const assignS3 = (ctx: BattleActions, previous?: string) => {
    const team = ctx.team;
    const priority = (unit: BattleUnit) => unit.hasSkill ? unit.active ? 1 : 2 : 0;
    const selected = team?.members().reduce<BattleUnit | undefined>((best, unit) => {
      if (!unit.inRange || unit.slotId === team.self || unit.slotId === previous) return best;
      if (!best || priority(unit) > priority(best)) return unit;
      return priority(unit) === priority(best) && unit.spRatio + EPS >= best.spRatio ? unit : best;
    }, undefined);
    s3Mark = selected?.slotId;
    s3NextSp = selected ? ctx.time + 1 : Infinity;
    if (selected) armAttack();
  };

  const consumeS3 = (ctx: BattleActions, slotId: string) => {
    const team = ctx.team;
    if (!team) return;
    const source = 'support:冻河 · 踽踽独行之春';
    const bonus = e.bonus_init_atk! * 100;
    const decay = e.bonus_atk_dec_per_sec! * 100;
    team.buff(slotId, 'atkPct', bonus, e.bonus_duration!, source, decay);
    team.buff(team.self, 'atkPct', bonus, e.bonus_duration!, source, decay);
    ctx.recover(t.sp ?? 0);
    assignS3(ctx, slotId);
  };

  const land = (ctx: BattleActions, shot: Shot) => {
    const source = ctx.team?.alive === false ? { atkBase: shot.atk, unattributed: true } : {};
    if (shot.model === S3_ATTACK) {
      ctx.attack(shot.target, { type: 'physical', scale: e['attack@atk_scale']!, tag: 'skill',
        modelId: S3_ATTACK, castIndex: shot.castIndex, primaryAttack: true, ...source });
      ctx.stun?.(shot.target, e['attack@stun']!);
    } else if (shot.model === MARK_ATTACK) {
      const atk = shot.atk!;
      for (const target of ctx.splash(shot.target, t['attack@projectile_range']!)) {
        ctx.attack(target, { type: 'physical', scale: 1, tag: 'attack', modelId: MARK_ATTACK,
          castIndex: null, primaryAttack: target === shot.target, ...source });
        if (ctx.hp(target) <= 0) continue;
        const dot = dots.get(target) ?? { instances: [], next: ctx.time + 1 };
        // 客户端 DEFAULT 逐份计时，同源最早的有效实例占用触发器。
        for (const instance of dot.instances) instance.atk = Math.max(instance.atk, atk);
        dot.instances.push({ atk, end: ctx.time + t['attack@t2_buff_duration']! });
        dots.set(target, dot);
      }
    } else {
      ctx.attack(shot.target, { type: 'physical', scale: 1, tag: 'attack', modelId: BASIC,
        castIndex: null, primaryAttack: true, ...source });
    }
  };

  return {
    canAttack: () => attackReady,
    instant: index !== 3,
    resetAttackOnCast: index === 3,
    castWindup: index === 3 ? S3_BEGIN : 0,
    targetInRange: inAttackRange,
    updateAfterDeath: true,
    recoveryBlock: () => index === 1 ? S1_CLIP : index === 2 ? S2_CLIP : 0,
    canStart(ctx) {
      if (index === 1) return s1Targets(ctx).length > 0;
      if (index === 2) return s2Target(ctx) !== undefined;
      return true;
    },
    activeModifiers: () => index === 3 ? [mod('aspd', e.attack_speed!)] : [],
    start(ctx) {
      if (index === 1) {
        s1Recipients = s1Targets(ctx).map((unit) => unit.slotId);
        releaseAt = ctx.time + S1_RELEASE;
        resumeAt = ctx.time + S1_CLIP;
      } else if (index === 2) {
        releaseAt = ctx.time + S2_RELEASE;
        resumeAt = ctx.time + S2_CLIP;
      }
    },
    cast(ctx) {
      if (index !== 3) return;
      if (s3Mark && ctx.team?.members().some((unit) => unit.slotId === s3Mark)) consumeS3(ctx, s3Mark);
      else assignS3(ctx);
    },
    onTeamSkillStart(ctx, slotId) {
      if (index === 2) consumeS2(ctx, slotId);
      if (index === 3 && slotId === s3Mark && ctx.team?.alive) consumeS3(ctx, slotId);
    },
    onTeamHitBy(ctx, slotId, target, type) {
      const team = ctx.team;
      if (index !== 1 || type === 'element' || !team?.marked(slotId, S1_MARK, true)) return;
      team.mark(slotId, S1_MARK, 0);
      ctx.stun?.(target, e.stun!);
      ctx.recover(t.sp ?? 0);
    },
    fire(ctx, active) {
      const first = ctx.targets[0];
      if (first === undefined) return;
      if (index === 3 && active) {
        for (const target of ctx.targets.slice(0, e['attack@max_target'])) {
          shots.push({ at: ctx.time + ctx.interval * S3_EVENT_RATIO, flight: travel(ctx.targetOffset(target), 6),
            target, model: S3_ATTACK, castIndex: ctx.castIndex });
        }
      } else {
        shots.push({ at: ctx.time + ctx.interval * BASIC_EVENT_RATIO, flight: travel(ctx.targetOffset(first), 10),
          target: first, model: enhanced ? MARK_ATTACK : BASIC });
        enhanced = false;
      }
    },
    updateSupport(ctx, active) {
      const team = ctx.team;
      if (team && ctx.time + EPS >= releaseAt) {
        releaseAt = Infinity;
        if (team.alive && index === 1) {
          for (const unit of team.members()) {
            if (!s1Recipients.includes(unit.slotId)) continue;
            team.mark(unit.slotId, S1_MARK);
            armAttack();
          }
        } else if (team.alive && index === 2) {
          const unit = s2Target(ctx);
          if (unit) s2Flight = { slotId: unit.slotId, at: ctx.time + travel(unit.offset, 10) };
        }
      }
      if (team && s2Flight && ctx.time + EPS >= s2Flight.at) {
        const { slotId } = s2Flight;
        s2Flight = undefined;
        if (team.members().some((unit) => unit.slotId === slotId)) {
          team.mark(slotId, S2_MARK);
          s2Marks.set(slotId, ctx.time + POLL);
          armAttack();
        }
      }
      const pollTeam = teamwideAuto && team?.alive && ctx.time + EPS >= nextTeamAuto;
      if (team && index === 2 && (s2Marks.size || s2Auto.size || pollTeam)) {
        const units = team.members();
        if (pollTeam) {
          nextTeamAuto += POLL;
          for (const unit of units) team.tryCast(unit.slotId);
        }
        for (const [slotId, next] of s2Marks) {
          const unit = units.find((x) => x.slotId === slotId);
          if (!unit) s2Marks.delete(slotId);
          else if (ctx.time + EPS >= next) {
            if (unit.skillReady && !unit.active) consumeS2(ctx, slotId);
            else s2Marks.set(slotId, next + POLL);
          }
        }
        for (const [slotId, auto] of s2Auto) {
          if (ctx.time + EPS >= auto.end || !units.some((unit) => unit.slotId === slotId)) s2Auto.delete(slotId);
          else if (ctx.time + EPS >= auto.next) {
            auto.next += POLL;
            team.tryCast(slotId);
          }
        }
      }
      if (team && index === 3 && s3Mark && ctx.time + EPS >= s3NextSp) {
        s3NextSp += 1;
        const units = team.members();
        if (!team.alive || !units.some((unit) => unit.slotId === s3Mark)) s3Mark = undefined;
        else if (active) team.recover(s3Mark, e.bonus_sp!);
      }
    },
    update(ctx, active) {
      attackReady = ctx.time + EPS >= resumeAt;
      const team = ctx.team;
      for (let i = 0; i < shots.length;) {
        const shot = shots[i]!;
        if (ctx.time + EPS < shot.at) {
          i++;
          continue;
        }
        if (shot.flight !== undefined) {
          if (team?.alive === false) {
            shots.splice(i, 1);
            continue;
          }
          shot.atk = ctx.snapshotAtk(shot.target);
          shot.at = ctx.time + shot.flight;
          shot.flight = undefined;
        }
        if (ctx.time + EPS >= shot.at) {
          land(ctx, shot);
          shots.splice(i, 1);
        } else i++;
      }
      for (const [target, dot] of dots) {
        const current = dot.instances[0]!;
        if (ctx.hp(target) <= 0) {
          dots.delete(target);
          continue;
        }
        if (ctx.time + EPS >= dot.next && dot.next <= current.end + EPS) {
          dot.next += 1;
          ctx.attack(target, { type: 'arts', scale: 0, flat: current.atk * t['attack@t2_magic_atk_scale']!,
            tag: 'dot', additional: true, skipSourceEvents: true, castIndex: null, modelId: MARK_DOT });
        }
        if (ctx.time + EPS >= current.end) {
          dot.instances.shift();
          if (dot.instances.length) dot.next = current.end + 1;
          else dots.delete(target);
        }
      }
    },
    warnings: () => [
      '冻河天赋「夜的哑然」的技力已计入，治疗与「雪的印痕」的虚弱（敌方减攻）缺少双方生命和敌方伤害结算，未计入。',
      '冻河使用客户端动作事件与弹速估算命中帧，弹道按格心距离。缺坐标时飞行时间为 0，并按理想范围覆盖。',
      ...(index === 1 ? ['一技能按 hit-by 记录消耗标记并施加晕眩。当前未结算屏障吸收与衰减，等血量按编队逆序选人。'] : []),
      ...(index === 2 ? [teamwideAuto
        ? '二技能按全队持续代开估算，攻速按实际标记目标结算。'
        : '二技能按编队逆序模拟选人，代开和攻速仅在标记触发后的增益期间生效。'] : []),
      ...(index === 3 ? ['三技能技力比例相同时按创建时间倒序，模拟以编队顺序作为创建顺序。'] : []),
    ],
  };
}

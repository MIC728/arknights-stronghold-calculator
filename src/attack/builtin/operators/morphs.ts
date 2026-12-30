import attackFrameData from '../../../data/json/morphs-attack-frames.json' with { type: 'json' };
import { roundHalfToEven } from '../../../time/quantize.ts';
import type { AttackFrameProfile } from '../../../timing/attack-frame-schedule.ts';
import { mod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec, Strike } from './types.ts';

const blockParam = {
  key: 'morphsTokenBlocking', label: '目标被卡尔顿阻挡', min: 0, max: 1, step: 1, default: 1,
  optionLabels: { 0: '否', 1: '是' },
  note: '选「是」时仅在目标可被阻挡且卡尔顿堆叠层数足够时生效（不可阻挡领袖或处于「未被阻挡」条件的鳍／矩兽会自动按未阻挡结算）。选「否」时停用 X 模组的阻挡加成和卡尔顿的普攻。碰撞伤害仍按落点结算。',
} as const satisfies ParamSpec;
const splashParam = {
  key: 'morphsPrimarySplash', label: '第二发也溅射主目标', min: 0, max: 1, step: 1, default: 0,
  optionLabels: { 0: '否', 1: '是' }, skillIndex: 3,
  note: '缺少坐标时使用。选「是」表示第二发落在主目标旁边，让主目标额外吃一段 105% 的法伤。有坐标时按实际范围结算。',
} as const satisfies ParamSpec;
const collisionTailParam = {
  key: 'morphsCollisionTailSeconds', label: '碰撞覆盖修正（秒）', min: 0, max: 0.5, step: 0.05, default: 0.1,
  input: 'number', skillIndex: 3,
  note: '卡尔顿或目标缺少坐标时，估算同一轮受击的卡尔顿错峰撞到目标，使碰撞覆盖多持续多久。填 0 使用原始 0.5 秒。',
} as const satisfies ParamSpec;
export const MORPHS_PARAMS: readonly ParamSpec[] = [blockParam, splashParam, collisionTailParam];

const EPS = 1e-8;
const ATTACK_FRAME_PROFILE = attackFrameData as unknown as AttackFrameProfile;
const TOKEN_INTERVAL = 1;
const SPLASH_RADIUS = 1.5;
const CAST_CLIP = 48 / 30;
const S1_RELEASE = 16 / 30;
const BOLT_SPEED = 12;
const COLLISION_SPEED = 3;
type Cell = { readonly row: number; readonly col: number };
interface Token {
  readonly cell?: Cell;
  layers: number;
  hp: number;
  next: number;
}
type Destination = { readonly target: number } | { readonly summon: Token };
interface Bolt {
  readonly at: number;
  readonly mode: 0 | 2 | 3;
  readonly destination: Destination;
  readonly tile?: Cell;
  readonly pairedEnemy?: number;
  readonly castIndex: number | null;
}
interface CollisionArrival {
  readonly at: number;
  readonly end: number;
  readonly target: number;
  readonly skillOnly: boolean;
}

const distance = (a?: Cell, b?: Cell) => a && b ? Math.hypot(a.row - b.row, a.col - b.col) : 0;
const sameTile = (a: Cell, b: Cell) => Math.round(a.row) === Math.round(b.row) && Math.round(a.col) === Math.round(b.col);
const toTile = (cell: Cell): Cell => ({ row: Math.round(cell.row), col: Math.round(cell.col) });

// token_10073_morphs_ghost 的三个精英档首末帧。卡尔顿攻击用独立面板。
const tokenFrames = [
  { levels: 50, hp: [894, 1118], atk: [63, 89] },
  { levels: 80, hp: [1177, 1419], atk: [92, 119] },
  { levels: 90, hp: [1494, 1800], atk: [123, 150] },
] as const;

export function morphs({ index, stage, golden, elite, level, moduleType, effects: e, talents: t = {} }: OperatorConfig): OperatorMechanics {
  const frame = tokenFrames[elite ?? 2] ?? tokenFrames[2];
  const ratio = Math.max(0, Math.min(1, ((level ?? (golden ? 60 : 1)) - 1) / (frame.levels - 1)));
  const tokenHp = roundHalfToEven(frame.hp[0] + (frame.hp[1] - frame.hp[0]) * ratio);
  const tokenAtk = roundHalfToEven(frame.atk[0] + (frame.atk[1] - frame.atk[0]) * ratio);
  const tokenCap = elite === 0 ? 2 : elite === 1 ? 3 : t.max_token_cnt ?? 4;
  // 配装的天赋表取精二档，低精英档按每档少 10 个百分点还原。
  const reviveProbability = (t.spawn_prob ?? 0.6) - (2 - (elite ?? 2)) * 0.1;
  const talentTwo = (elite ?? 2) === 2 ? t.damage_scale ?? 0 : 0;
  const hasModule = moduleType === 'X' && stage > 0;
  const upgradedTalent = hasModule && stage >= 2 && talentTwo > 0;
  const collisionScale = talentTwo + (upgradedTalent ? stage === 2 ? 0.03 : 0.05 : 0);
  const penPerHit = talentTwo ? (t.pen_per_stack ?? 0) + (upgradedTalent ? stage === 2 ? 0.1 : 0.2 : 0) : 0;
  const penCap = t['morphs_t_2[penetrate].max_stack_cnt'] ?? 15;
  const collisionInterval = t.interval ?? 0.1;
  const collisionDuration = t.damage_duration ?? 0.5;
  const requestedTail = e[collisionTailParam.key] ?? collisionTailParam.default;
  const collisionTail = Number.isFinite(requestedTail)
    ? Math.max(collisionTailParam.min, Math.min(collisionTailParam.max, requestedTail)) : collisionTailParam.default;
  const splashPrimary = (e[splashParam.key] ?? splashParam.default) >= 0.5;
  const blocksTargets = (e[blockParam.key] ?? blockParam.default) >= 0.5;
  const tokens: Token[] = [];
  const bolts: Bolt[] = [];
  const collisionArrivals: CollisionArrival[] = [];
  const nearbyTokens = new Map<number, Token>();
  const blockedTokens = new Map<number, Token>();
  let requiredBlock = blocksTargets ? 1 : Infinity;
  const collided = new Map<number, { next: number; skillEnd: number; eventEnd: number }>();
  const penetration = new Map<number, number>();
  const nightmares = new Map<number, { end: number; atk: number; sampleAt: number;
    hp: number; threshold: number; wakeAt: number; castIndex: number | null }>();
  let randomState = 1972;
  let s1Stacks = 0;
  let active = false;
  let canAttack = true;
  let s1LockedUntil = -Infinity;
  let s1Hit: { at: number; scale: number; castIndex: number | null; enemies: readonly number[]; summons: readonly Token[] } | undefined;
  let s3Volley: { at: number; castIndex: number | null } | undefined;
  let spawnRemaining = 0;
  let nextSpawn = Infinity;

  const random = () => {
    randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
    return randomState / 4294967296;
  };
  const inRange = (offset?: Cell) => {
    if (!offset) return true;
    const { row, col } = toTile(offset);
    if (col < 0) return false;
    if (active && index === 3) return Math.abs(row) <= 2 && col <= (Math.abs(row) === 2 ? 1 : 3);
    return Math.abs(row) <= 1 && col <= (row === 0 && elite !== 0 ? 3 : 2);
  };
  const targetInRange = (offset?: Cell) => inRange(offset) ||
    !!offset && tokens.some((token) => token.cell && sameTile(token.cell, offset));
  const live = (ctx: BattleActions) => ctx.allTargets?.() ?? ctx.targets;
  const inRadius = (ctx: BattleActions, center: Cell | undefined, radius: number) =>
    live(ctx).filter((target) => distance(center, ctx.targetOffset(target)) <= radius + EPS);

  const spawn = (ctx: BattleActions, preferred?: Cell, distinctFrom?: Cell) => {
    const max = tokenCap + (active ? e['talent@skill_token_cnt_add'] ?? 0 : 0);
    const positioned = preferred !== undefined || live(ctx).some((id) => ctx.targetOffset(id) !== undefined) ||
      ctx.team?.members().some((unit) => unit.offset !== undefined);
    let tile: Cell | undefined;
    if (positioned) {
      const occupied = ctx.team?.members().flatMap((unit) => unit.offset ? [unit.offset] : []) ?? [];
      const spawnTiles: Cell[] = [];
      if (preferred) spawnTiles.push(toTile(preferred));
      for (let col = 0; col <= 3; col++) {
        for (let row = -2; row <= 2; row++) {
          const cell = { row, col };
          if ((row !== 0 || col !== 0) && inRange(cell)) spawnTiles.push(cell);
        }
      }
      if (preferred) spawnTiles.sort((a, b) => distance(a, preferred) - distance(b, preferred));
      tile = spawnTiles.find((cell) => !occupied.some((pos) => sameTile(cell, pos)) &&
        !tokens.some((token) => token.cell && sameTile(cell, token.cell)) &&
        (!distinctFrom || !sameTile(cell, distinctFrom)));
    }
    if (tokens.length < max && (!positioned || tile)) {
      tokens.push({ cell: tile, layers: 1, hp: tokenHp, next: ctx.time + TOKEN_INTERVAL });
      return;
    }
    const existing = tokens.find((token) => token.cell && preferred && sameTile(token.cell, preferred)) ??
      tokens[Math.floor(random() * tokens.length)];
    if (!existing) return;
    existing.layers++;
    existing.hp = tokenHp;
  };

  const damageToken = (ctx: BattleActions, token: Token, damage: number, ownHit: boolean) => {
    if (!Number.isFinite(damage) || damage <= 0 || !tokens.includes(token)) return;
    token.hp -= damage;
    if (token.hp > 0) return;
    if (index === 1) s1Stacks = Math.min(e.max_stack_cnt!, s1Stacks + 1);
    const skillOnly = index === 3 && ownHit;
    if (collisionScale && (!skillOnly || active)) {
      const candidates = inRadius(ctx, token.cell, t.range_radius ?? 1.5);
      const chosen = candidates[Math.floor(random() * candidates.length)];
      if (chosen !== undefined) {
        const targetCell = ctx.targetOffset(chosen);
        const at = ctx.time + distance(token.cell, targetCell) / COLLISION_SPEED;
        // 木桩没有坐标时用一个碰撞代表同轮错峰到达的多次碰撞，只延长覆盖末端。
        const tail = skillOnly && (!token.cell || !targetCell) ? collisionTail : 0;
        collisionArrivals.push({ at, end: at + collisionDuration + tail, target: chosen, skillOnly });
        collisionArrivals.sort((a, b) => a.at - b.at);
      }
    }
    if (token.layers > 1) {
      token.layers--;
      token.hp = tokenHp;
    } else {
      tokens.splice(tokens.indexOf(token), 1);
    }
    if (active && index === 3 && random() < e['talent@skill_spawn_prob']!) spawn(ctx, undefined, token.cell);
    if (random() < (ownHit ? t.spawn_prob_morphs ?? 1 : reviveProbability)) spawn(ctx, token.cell);
  };

  const hit = (ctx: BattleActions, target: number, scale: number, modelId: string, data: Partial<Strike> = {}) =>
    ctx.attack(target, { type: 'arts', scale, tag: 'skill', modelId, ...data });

  const mark = (target: number) => {
    if (penPerHit) penetration.set(target, Math.min(penCap, (penetration.get(target) ?? 0) + 1));
  };
  const tryNightmare = (ctx: BattleActions, target: number, dealt: number) => {
    if (index !== 2 || !active || dealt <= 0 || ctx.hp(target) <= 0 || ctx.targetImmune?.('asleep') ||
        nightmares.has(target) || random() >= e['attack@sleep_prob']!) return;
    const hp = ctx.hp(target);
    nightmares.set(target, { end: ctx.time + e['attack@sleep']!, atk: ctx.snapshotAtk(target), hp,
      threshold: (ctx.targetMaxHp ?? hp) * 0.5, wakeAt: Infinity, sampleAt: ctx.time + 0.1, castIndex: ctx.castIndex ?? null });
    spawn(ctx, ctx.targetOffset(target));
  };
  const collisionTick = (ctx: BattleActions, target: number) => {
    const dealt = hit(ctx, target, collisionScale, 'morphs.token.collision', { tag: 'dot', normalAttack: true });
    if (dealt > 0) mark(target);
    tryNightmare(ctx, target, dealt);
  };
  const transfer = (ctx: BattleActions, damage: number) => {
    const weakest = tokens.reduce<Token | undefined>((best, token) => !best || token.hp < best.hp ? token : best, undefined);
    if (weakest) damageToken(ctx, weakest, damage * e.damage_ghost_scale!, false);
  };

  const landBolt = (ctx: BattleActions, bolt: Bolt) => {
    const { destination, mode, tile, castIndex } = bolt;
    const target = 'target' in destination ? destination.target : undefined;
    if (mode !== 3) {
      if (target === undefined) return;
      const dealt = hit(ctx, target, 1, mode === 2 ? 'morphs.s2.attack' : 'morphs.attack',
        { castIndex, primaryAttack: true, tag: mode === 2 ? 'skill' : 'attack' });
      if (mode === 2) tryNightmare(ctx, target, dealt);
      return;
    }
    const direct = 'summon' in destination ? destination.summon : undefined;
    const nearbyToken = target === undefined ? undefined : nearbyTokens.get(target);
    // 缺坐标时，用目标附近的卡尔顿估算这枚弹的溅射范围。
    const affected = tokens.filter((token) => token !== direct && (tile && token.cell
      ? distance(tile, token.cell) <= SPLASH_RADIUS + EPS : token === nearbyToken));
    const atk = ctx.snapshotAtk(target ?? 0);
    if (target !== undefined) hit(ctx, target, e['attack@atk_scale']!, 'morphs.s3.attack',
      { castIndex, primaryAttack: true, tag: 'skill' });
    for (const other of inRadius(ctx, tile, SPLASH_RADIUS)) {
      if (other === target) continue;
      if (other === bolt.pairedEnemy && !splashPrimary && (!tile || !ctx.targetOffset(other))) continue;
      hit(ctx, other, e['attack@splash_atk_scale']!, 'morphs.s3.splash',
        { castIndex, normalAttack: true, tag: 'skill' });
    }
    if (direct) damageToken(ctx, direct, atk * e['attack@atk_scale']!, true);
    for (const token of affected) damageToken(ctx, token, atk * e['attack@splash_atk_scale']!, true);
  };

  const launchS3 = (ctx: BattleActions, castIndex: number | null) => {
    const count = e['attack@max_target']!;
    const enemies = live(ctx).filter((id) => targetInRange(ctx.targetOffset(id))).slice(0, count);
    const selected: Destination[] = enemies.map((target) => ({ target }));
    if (selected.length < count) {
      for (const summon of tokens.filter((token) => inRange(token.cell)).slice(0, count - selected.length)) selected.push({ summon });
    }
    for (const destination of selected) {
      const target = 'target' in destination ? destination.target : undefined;
      const tile = 'summon' in destination ? destination.summon.cell : ctx.targetOffset(destination.target);
      bolts.push({ at: ctx.time + distance({ row: 0, col: 0 }, tile) / BOLT_SPEED, mode: 3, destination, tile,
        pairedEnemy: enemies.find((id) => id !== target), castIndex });
    }
    bolts.sort((a, b) => a.at - b.at);
  };

  const launchNormal = (ctx: BattleActions, targets: readonly number[], mode: 0 | 2, windup: number) => {
    const count = mode ? e['attack@max_target']! : 1;
    for (const target of targets.slice(0, count)) {
      const tile = ctx.targetOffset(target);
      bolts.push({ at: ctx.time + windup + distance({ row: 0, col: 0 }, tile) / BOLT_SPEED, mode,
        destination: { target }, tile,
        castIndex: mode === 0 ? null : ctx.castIndex ?? null });
    }
    bolts.sort((a, b) => a.at - b.at);
  };
  const landDueBolts = (ctx: BattleActions) => {
    while (bolts[0] && ctx.time + EPS >= bolts[0].at) landBolt(ctx, bolts.shift()!);
  };

  return {
    ...(index === 1 ? { instant: true, chargeCount: 2, recoveryBlock: () => CAST_CLIP } : {}),
    ...(index === 3 ? { frameAttack: {
      modeBuff: 'afterBuffTick',
      profile: ATTACK_FRAME_PROFILE,
      form: (inSkill) => inSkill ? 's3' : 'normal',
      emit(ctx, form, _segment, start) {
        if (form === 's3') launchS3(ctx, start.castIndex);
        else launchNormal(ctx, start.targets, 0, 0);
        landDueBolts(ctx);
      },
    } } : {}),
    modifyDamageHit(target, hit) {
      if (hit.type !== 'arts' && !hit.weakness) return hit;
      const blocker = blockedTokens.get(target);
      const atkScale = hasModule && blocker && tokens.includes(blocker) && blocker.layers >= requiredBlock
        ? hit.atkScale * 1.15 : hit.atkScale;
      const pen = (penetration.get(target) ?? 0) * penPerHit;
      if (!pen && atkScale === hit.atkScale) return hit;
      return { ...hit, atkScale, ...(pen && { penFlat: { ...hit.penFlat, arts: (hit.penFlat?.arts ?? 0) + pen } }) };
    },
    canStart: (ctx) => ctx.time + EPS >= s1LockedUntil,
    canAttack: () => canAttack,
    canAttackWithoutEnemies: () => active && index === 3 && tokens.some((token) => inRange(token.cell)),
    targetInRange,
    activeModifiers: () => index === 1 ? [] : [mod('atkPct', e.atk! * 100), ...(index === 2 ? [mod('aspd', e.attack_speed!)] : [])],
    start(ctx) {
      if (index !== 1) return;
      s1LockedUntil = ctx.time + CAST_CLIP;
      s1Hit = { at: ctx.time + S1_RELEASE, scale: e.base_atk_scale! * (1 + s1Stacks * e.extra_atk_scale!),
        castIndex: ctx.castIndex ?? null, enemies: ctx.targets.filter((id) => inRange(ctx.targetOffset(id))),
        summons: tokens.filter((token) => inRange(token.cell)) };
      s1Stacks = 0;
    },
    cast(ctx) {
      active = true;
      if (index === 3) {
        spawnRemaining = e.spawn_cnt_start!;
        nextSpawn = ctx.time + 0.1;
      }
    },
    skillFinished() {
      active = false;
      spawnRemaining = 0;
      s3Volley = undefined;
      for (const [id, dot] of collided) {
        if (dot.eventEnd === -Infinity) collided.delete(id);
        else dot.skillEnd = -Infinity;
      }
      for (let i = collisionArrivals.length - 1; i >= 0; i--) {
        if (collisionArrivals[i]!.skillOnly) collisionArrivals.splice(i, 1);
      }
    },
    onEnemyDefeated(ctx, target) {
      if (inRange(ctx.targetOffset(target))) spawn(ctx, ctx.targetOffset(target));
    },
    onHitBy(ctx, _target, damage, type) {
      if (active && index === 3 && damage !== undefined && (type === undefined || type === 'arts' || type === 'physical')) {
        transfer(ctx, damage);
      }
    },
    onSummonHitBy(ctx, target, damage) {
      const token = nearbyTokens.get(target) ?? tokens[0];
      if (token && damage !== undefined) damageToken(ctx, token, damage, false);
    },
    fire(ctx, inSkill) {
      if (inSkill && index === 3) {
        // 客户端 S3 在 OnAttack 出弹前索敌，开技后生成的卡尔顿可以成为本轮第二目标。
        s3Volley = { at: ctx.time + ctx.attackPeriod * 16 / 48, castIndex: ctx.castIndex ?? null };
        return;
      }
      const mode = inSkill && index === 2 ? 2 : 0;
      const enemies = [...ctx.targets];
      if (mode === 2) enemies.sort((a, b) => Number(nightmares.has(b)) - Number(nightmares.has(a)));
      launchNormal(ctx, enemies, mode, ctx.attackPeriod * (mode === 2 ? 15 : 16) / 48);
    },
    update(ctx) {
      canAttack = ctx.time + EPS >= s1LockedUntil;
      if (spawnRemaining > 0 && ctx.time + EPS >= nextSpawn) {
        spawnRemaining--;
        nextSpawn += 0.1;
        spawn(ctx);
      }
      if (s3Volley && ctx.time + EPS >= s3Volley.at) {
        launchS3(ctx, s3Volley.castIndex);
        s3Volley = undefined;
      }
      if (s1Hit && ctx.time + EPS >= s1Hit.at) {
        const { scale, castIndex, enemies, summons } = s1Hit;
        s1Hit = undefined;
        const atk = ctx.snapshotAtk(0);
        for (const token of summons) damageToken(ctx, token, atk * scale, true);
        for (const target of enemies) hit(ctx, target, scale, 'morphs.s1', { castIndex });
      }
      landDueBolts(ctx);
      for (const [id, nightmare] of nightmares) {
        if (ctx.time + EPS >= nightmare.wakeAt) {
          nightmares.delete(id);
          for (const target of ctx.splash(id, 1)) {
            const dealt = hit(ctx, target, e['attack@wake_atk_scale']!, 'morphs.s2.wake', {
              tag: 'proc', normalAttack: true, atkBase: nightmare.atk, castIndex: nightmare.castIndex,
            });
            tryNightmare(ctx, target, dealt);
          }
          continue;
        }
        if (nightmare.wakeAt !== Infinity) continue;
        const hp = ctx.hp(id);
        if (nightmare.hp - hp >= nightmare.threshold) {
          nightmare.wakeAt = ctx.time + 0.01;
        } else if (hp <= 0 || ctx.time + EPS >= nightmare.end) {
          nightmares.delete(id);
        } else if (active && ctx.time + EPS >= nightmare.sampleAt) {
          nightmare.atk = ctx.snapshotAtk(id);
          nightmare.sampleAt += 0.1;
        }
      }
      for (const [id, dot] of collided) {
        const end = Math.max(dot.skillEnd, dot.eventEnd);
        while (dot.next <= Math.min(end, ctx.time) + EPS && ctx.hp(id) > 0) {
          dot.next += collisionInterval;
          collisionTick(ctx, id);
        }
        if (ctx.hp(id) <= 0 || ctx.time + EPS >= end) collided.delete(id);
      }
      // 同一目标只有一条跳伤时间线，用不可叠加的覆盖区间并集近似覆盖交接。
      while (collisionArrivals[0] && ctx.time + EPS >= collisionArrivals[0].at) {
        const { at, end, target, skillOnly } = collisionArrivals.shift()!;
        if (ctx.hp(target) <= 0) continue;
        const dot = collided.get(target) ?? { next: at + collisionInterval, skillEnd: -Infinity, eventEnd: -Infinity };
        const field = skillOnly ? 'skillEnd' : 'eventEnd';
        dot[field] = Math.max(dot[field], end);
        collided.set(target, dot);
      }
      nearbyTokens.clear();
      blockedTokens.clear();
      requiredBlock = blocksTargets ? Math.max(1, ctx.targetBlockCount ?? 1) : Infinity;
      for (const token of [...tokens]) {
        const inReach = inRadius(ctx, token.cell, 0.71);
        const nearby = inReach.filter((id) => !nearbyTokens.has(id)).slice(0, token.layers);
        for (const id of nearby) nearbyTokens.set(id, token);
        const capacity = Number.isFinite(requiredBlock) ? Math.floor(token.layers / requiredBlock) : 0;
        const blocked = capacity > 0 ? inReach.filter((id) => !blockedTokens.has(id)).slice(0, capacity) : [];
        for (const id of blocked) blockedTokens.set(id, token);
        const target = blocked[0];
        if (target === undefined || ctx.time + EPS < token.next) continue;
        token.next = ctx.time + TOKEN_INTERVAL;
        for (let i = 0; i < token.layers && ctx.hp(target) > 0; i++) {
          const dealt = ctx.attack(target, { type: 'arts', scale: 1, tag: 'proc', atkBase: tokenAtk,
            unattributed: true, modelId: 'morphs.token.attack' });
          if (dealt > 0) mark(target);
          tryNightmare(ctx, target, dealt);
        }
      }
    },
    warnings: () => [
      '莫菲丝的卡尔顿用木桩坐标近似落点。无坐标时按目标集中、每个敌人附近有至多一只卡尔顿估算。未模拟地形、移动、部署压死卡尔顿及跨干员施加的沉睡。',
      '卡尔顿阻挡受目标所需阻挡数约束：不可阻挡领袖（以及开启「未被阻挡」条件的鳍／矩兽）会自动关闭 X 模组 115% 阻挡倍率与卡尔顿普攻；1 层卡尔顿无法阻挡占 2 挡的矩兽（需堆叠至 2 层以上）。',
      '卡尔顿重生、噩梦与碰撞选敌按可复现的随机轨迹结算。无坐标时省略飞行距离。',
      '卡尔顿升级按被升级者回满生命。未单独模拟升级动作附带的最高生命值卡尔顿治疗。',
      ...(index === 1 ? ['一技能按 48 帧阻回、16 帧命中。施法结束的普攻冷却半帧复位未单独校准。'] : []),
      ...(index === 3 ? ['三技能碰撞 DoT 随出手频率变化。缺少坐标时，直击敌人的弹道会溅射目标附近的卡尔顿，并用覆盖修正估算错峰撞击；第二发是否溅射主目标由开关决定。常规期的自击覆盖按 0% 估算，显式受击事件仍按实际处理。'] : []),
    ],
  };
}

import type { Modifier } from '../../../domain/modifier.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';

export const OXI_PARAMS = [
  {
    key: 'oxi_normal_hits_per_wave', label: '普通每波命中数',
    min: 0, max: 5, step: 1, default: 1, skillIndex: 3,
    note: '单个目标每波实际吃到的簇火数。0 表示未命中，首枚全额，后续每枚 15%。',
  },
  {
    key: 'oxi_overload_hits_per_wave', label: '过载每波命中数',
    min: 0, max: 13, step: 1, default: 1, skillIndex: 3,
    note: '单个目标在过载阶段每波实际吃到的簇火数，范围扩展后按实测填写。',
  },
] as const satisfies readonly ParamSpec[];

// 普通波次 Buff 在标准战斗中每 80 帧触发，技能表写的 2.67 是近似值。
const NORMAL_WAVE_SECONDS = 8 / 3;
// S1 的 Skill_1 剪辑长 36/30 秒，使用 FROM_ANIMATION。
const S1_CAST_SECONDS = 36 / 30;

/**
 * 塔露拉（char_4247_oxi，本源近卫，普通攻击造成法术伤害）。
 *
 * 数据来源：
 * - `character_table.char_4247_oxi.talents`（两态都是精二，天赋取 E2 档）
 * - `skill_table.skchr_oxi_1/2/3`（Rank4 = levels[3]，Rank7 = levels[6]）
 * - 角色预制件与 Buff 模板的静态追踪
 *
 * 天赋1「绝不妥协」：
 *   造成**法术**伤害时附带 `ep_damage_ratio` 灼燃损伤（客户端 `oxi_t_1_burning_damage`
 *   监听 `event 21` 的 MAGICAL 伤害，用 `ApplyElementDamageBasedOnDamageValue` 取**实际伤害值**，
 *   不是攻击力×倍率）；停止攻击 3 秒后法术/元素伤害逐渐提升（`arcane_step` / `arcane_max`），
 *   每次普攻掉一层并锁 3 秒。怒火只作用于法术与元素伤害（`oxi_t_1_arcane_stack` 的
 *   `FilterDamageModifer` 掩码为 MAGICAL / ELEMENT），因此走**类型化** `damageMult`。
 *
 * 天赋2「我即火焰」：任意来源的灼燃爆发后，客户端 `oxi_t_2_fire_break_detector` 创建
 *   `oxi_t_2_trail`（lifeTime 5 秒）每 0.5 秒刷新 `oxi_fire_field_lease` 地块租约；
 *   单格足迹持续 3 秒、每 `field_interval` 造成攻击力 `field_atk_scale` 的法术伤害。
 *   即：一次爆发 → 5 秒铺设期 + 末尾 3 秒租约 ≈ 8 秒足迹，期间可被后续爆发刷新。
 *
 * S1「照霎白夜」：AUTO / 8 SP，固定 1.2 秒技能动作，对目标地块造成 `atk_scale`（400%/490%）法术伤害。
 * S2「阂断骤雪」：**受击触发**、可充能 5 次。每次受击消耗 1 充能，对攻击来源造成
 *   `retaliate_atk_scale`（170%/230%）法术伤害，并获得 5 秒攻击/防御 +`atk`%（可叠 5 层）。
 * S3「日冕重烈」：停止攻击引导簇火。**每次开技**先走 18 秒普通阶段（`normal_interval`），
 *   到 18 秒切入过载并立即发一波（`overload_interval`）；同波次后续簇火降为 15%。
 */
export function oxi({ index, effects: e, talents }: OperatorConfig): OperatorMechanics {
  // 天赋数值来自 character_table.talents，不在 skill blackboard 里。
  const t = talents ?? {};
  const rageStep = t.arcane_step ?? 0;
  const rageInterval = t.arcane_step_interval || 0.5;
  const rageMax = t.arcane_max ?? 0;
  const epRatio = t.ep_damage_ratio ?? 0;
  const fieldDuration = t.field_duration ?? 0;
  const fieldInterval = t.field_interval || 0.3;
  const fieldScale = t.field_atk_scale ?? 0;
  // 客户端 `oxi_t_2_trail` lifeTime = 5 秒的铺设期。
  const fieldPaving = 5;

  // 【怒火】每 rageInterval 涨 1 层，满层 = rageMax / rageStep（6 层 = 3 秒）。
  const rageCap = rageStep > 0 ? Math.round(rageMax / rageStep) : 0;

  /** 普攻时刻表（驱动怒火掉层与 3 秒禁涨）。 */
  const fireTimes: number[] = [];
  /** S2 受击时刻表（驱动攻击/防御叠层，5 秒窗口）。 */
  const hitTimes: number[] = [];
  const stackDuration = e.stack_duration ?? 5;
  const maxStacks = e.max_stack_cnt ?? 5;

  // S3 簇火生成的下一个时刻（技能相位内）。
  let nextWave = -Infinity;
  // S3 本次开技时刻与是否已切入过载。
  let skillStartedAt = -1;
  let overloadStarted = false;
  const [normalHits, overloadHits] = OXI_PARAMS.map(({ key, max, default: fallback }) => {
    const configured = e[key];
    return configured !== undefined && Number.isFinite(configured)
      ? Math.min(max, Math.max(0, Math.round(configured))) : fallback;
  });
  const heatwaveScale = e.heatwave_atk_scale ?? 1;
  const repeatScale = e.same_wave_repeat_damage_scale ?? 0.15;

  /**
   * 怒火状态机：每次普攻「之后」掉 1 层，随后 3 秒禁涨；其余时间每
   * `rageInterval` 涨 1 层直到满层。停攻不掉层，所以涨满后一直保持满层。
   *
   * 引擎会以乱序/重复的时刻调用 `traitModifiers`，因此把普攻与涨层事件
   * 重放成 (time → 层数) 表，查询走二分，避免依赖调用顺序。
   */
  const rageTable = () => {
    const times: number[] = [0];
    const layers: number[] = [0];
    const fires = [...fireTimes].sort((a, b) => a - b);
    const horizon = (fires.at(-1) ?? 0) + 3 + rageInterval * (rageCap + 1);
    let fi = 0;
    let value = 0;
    let lockedUntil = 0;
    let growAt = rageInterval;
    let guard = 0;
    while (growAt <= horizon && guard++ < 100000) {
      const fireAt = fi < fires.length ? fires[fi]! : Infinity;
      if (fireAt < growAt) {
        value = Math.max(0, value - 1);
        times.push(fireAt); layers.push(value);
        lockedUntil = fireAt + 3;
        if (growAt < lockedUntil) growAt = lockedUntil + rageInterval;
        fi++;
      } else {
        if (value < rageCap) { value += 1; times.push(growAt); layers.push(value); }
        growAt += rageInterval;
      }
    }
    return { times, layers, horizon, endValue: value };
  };

  let rageCache: ReturnType<typeof rageTable> | null = null;
  let rageCacheKey = -1;
  const rageAt = (time: number) => {
    if (rageCap === 0 || time <= 0) return 0;
    if (!rageCache || rageCacheKey !== fireTimes.length) {
      rageCache = rageTable();
      rageCacheKey = fireTimes.length;
    }
    const { times, layers, horizon, endValue } = rageCache;
    if (time >= horizon) return endValue;
    let lo = 0, hi = times.length - 1, idx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid]! <= time) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return layers[idx]!;
  };

  const rageMultiplier = (time: number) => 1 + rageStep * rageAt(time);

  /** S2 在时刻 `at` 生效的叠层数（5 秒窗口，最多 5 层）。 */
  const s2StacksAt = (at: number) => {
    if (index !== 2) return 0;
    let n = 0;
    for (const hitAt of hitTimes) {
      if (hitAt <= at + 1e-9 && at - hitAt <= stackDuration + 1e-9 && ++n >= maxStacks) break;
    }
    return n;
  };

  /**
   * 单格足迹：一次灼燃爆发铺设 `fieldPaving` 秒，单格租约持续 `fieldDuration` 秒，
   * 铺设刷新会延长结束时间（= 爆发时刻 + 5 + 3）。
   */
  interface Footstep { start: number; end: number; nextTick: number }
  const footsteps: Footstep[] = [];

  const syncFootsteps = (ctx: BattleActions) => {
    if (fieldDuration <= 0) return;
    const burstAt = ctx.lastBurningBurst();
    if (!(burstAt > -Infinity) || burstAt > ctx.time + 1e-8) return;
    const end = burstAt + fieldPaving + fieldDuration;
    const merged = footsteps.find((f) => burstAt >= f.start - 1e-6 && burstAt <= f.end + 1e-6);
    if (merged) { merged.end = Math.max(merged.end, end); return; }
    footsteps.push({ start: burstAt, end, nextTick: burstAt + fieldInterval });
  };

  /** 造成一段法术伤害，并按**实际伤害值**累积灼燃损伤（客户端 event 21 的口径）。 */
  const artsHit = (ctx: BattleActions, target: number, tag: 'attack' | 'skill' | 'dot',
    scale: number, modelId: string, atkBase?: number) => {
    const dealt = strike(ctx, target, 'arts', scale, tag, false, 0, modelId, atkBase);
    if (epRatio > 0 && dealt > 0) ctx.accumulateBurning(dealt * epRatio, 0, 'talent:oxi.burning');
    return dealt;
  };

  /** 推进足迹：到点跳一次法术伤害（并累积灼燃），结束后清理。 */
  const tickFootsteps = (ctx: BattleActions) => {
    for (let i = footsteps.length - 1; i >= 0; i--) {
      const f = footsteps[i]!;
      // 闭区间 [start, end]：持续 3s、每 0.3s 一跳，最后一跳可能恰好在 end 上。
      if (ctx.time > f.end + 1e-8) { footsteps.splice(i, 1); continue; }
      if (ctx.time + 1e-8 < f.nextTick) continue;
      f.nextTick += fieldInterval;
      const card = ctx.cardAtk();
      for (const target of ctx.targets) {
        artsHit(ctx, target, 'dot', fieldScale, 'oxi.field', card);
      }
    }
  };

  const attacksInMode = (active: boolean) => !(active && (index === 1 || index === 3));
  return {
    ...(index === 3 ? { params: OXI_PARAMS } : {}),
    activeModifiers: () => (index === 3 ? [mod('atkPct', (e.atk ?? 0) * 100)] : []),
    // S1 仍按当前模型等待下一次出手，之后按独立的技能动作时长阻回。
    ...(index === 1 ? { attackSkill: true, recoveryBlock: () => S1_CAST_SECONDS } : {}),
    ...(index === 2 ? { canCast: false, chargeCount: maxStacks } : {}),
    /*
     * 怒火只加法术/元素伤害，走类型化 damageMult，避免物理附伤也吃到。
     * S2 的受击叠层同时给攻击力与防御力（防御不影响 DPS，但面板要一致）。
     */
    traitModifiers: ({ at }): readonly Modifier[] => {
      const mods: Modifier[] = [];
      if (rageMax > 0) {
        const v = rageMultiplier(at);
        mods.push({ ...traitMod('damageMult', v, 'talent:oxi.rage'), damageType: 'arts' });
        mods.push({ ...traitMod('damageMult', v, 'talent:oxi.rage'), damageType: 'element' });
      }
      if (index === 2) {
        const stacks = s2StacksAt(at);
        if (stacks > 0) {
          mods.push(traitMod('atkPct', (e.atk ?? 0) * 100 * stacks, 'skill:阂断骤雪'));
          mods.push(traitMod('defPct', (e.def ?? 0) * 100 * stacks, 'skill:阂断骤雪'));
        }
      }
      return mods;
    },
    attacksInMode,
    canAttack: attacksInMode,
    start(ctx) {
      // S3：每次开技重新计时，第一波在开技瞬间。
      if (index === 3) {
        skillStartedAt = ctx.time;
        nextWave = ctx.time;
        overloadStarted = false;
      }
    },
    onHitBy(ctx, target) {
      // S2：有充能才反击；消耗 1 充能，反击攻击来源并叠 5 秒攻防。
      if (index !== 2) return;
      if (ctx.sp + 1e-9 < ctx.cost) return;
      ctx.cast();
      hitTimes.push(ctx.time);
      artsHit(ctx, target, 'skill', e.retaliate_atk_scale ?? 1, 'oxi.s2.counter');
    },
    update(ctx, active) {
      // 足迹与爆发来源无关，任何时刻都推进；先认领新爆发的铺设期。
      syncFootsteps(ctx);
      tickFootsteps(ctx);
      if (index !== 3 || !active) return;
      if (skillStartedAt < 0) { skillStartedAt = ctx.time; nextWave = ctx.time; overloadStarted = false; }
      const half = (e.__duration ?? 36) / 2;
      if (!overloadStarted && ctx.time - skillStartedAt >= half - 1e-9) {
        overloadStarted = true;
        // 客户端切入过载时启动新的波次计时器并立即发一波。
        nextWave = skillStartedAt + half;
      }
      const interval = overloadStarted ? (e.overload_interval ?? 2) : NORMAL_WAVE_SECONDS;
      if (ctx.time + 1e-8 < nextWave) return;
      nextWave = ctx.time + interval;
      const hitCount = (overloadStarted ? overloadHits : normalHits) ?? 1;
      const primaryTarget = ctx.targets[0];
      if (hitCount === 0 || primaryTarget === undefined) return;
      const cachedAtk = ctx.snapshotAtk(primaryTarget);
      const waveId = overloadStarted ? 'oxi.s3.overload' : 'oxi.s3.heatwave';
      for (const target of ctx.targets) {
        for (let i = 0; i < hitCount; i++) {
          const scale = i === 0 ? heatwaveScale : heatwaveScale * repeatScale;
          const modelId = i === 0 ? waveId : `${waveId}.repeat`;
          // 每枚簇火命中时判定灼燃状态，整波共用发射时的攻击力。
          if (ctx.bursting(target, 'burning2')) strike(ctx, target, 'element', scale, 'skill', false, 0, modelId, cachedAtk);
          else artsHit(ctx, target, 'skill', scale, modelId, cachedAtk);
        }
      }
    },
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      // S1「照霎白夜」：强化这一次攻击，对目标地块造成 atk_scale 法术伤害。
      // 这是技能攻击，不触发「非技能普攻掉怒火层」。
      if (index === 1 && active) {
        artsHit(ctx, target, 'skill', e.atk_scale ?? 1, 'oxi.s1');
        return;
      }
      artsHit(ctx, target, 'attack', 1, 'oxi.attack');
      fireTimes.push(ctx.time);
    },
    warnings: () => [
      ...(index === 1
        ? ['S1「照霎白夜」按原始技能动作固定阻回 1.2 秒，攻速只改变普通攻击间隔；模型仍以强化攻击帧为阻回起点，实际施法、命中与挂止阻回的相位待复核']
        : []),
      ...(index === 2
        ? ['S2「阂断骤雪」为受击触发（可充能 5 次）：需要 scenario 提供 hit-by 事件才会反击；无受击事件时只普攻',
          'S2 反击按每次受击 1 次、攻击/防御加成按 5 秒内受击次数叠至 5 层结算；庇护减伤与 5% 回血不计入 DPS']
        : []),
      ...(index === 3
        ? ['S3 簇火按配装里的单目标每波命中数结算，普通和过载分别设置；实战命中数取决于站位和目标碰撞范围。']
        : []),
    ],
  };
}

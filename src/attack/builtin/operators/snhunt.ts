import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { strike } from './helpers.ts';
import { clampAspd } from '../../../timing/aspd-breakpoints.ts';
import { intervalQ32, q32FromDouble, q32FromFloat } from '../../../timing/attack-timing-math.ts';

const Q32_ONE = 4294967296n;
const Q32_HALF = 2147483648n;
const Q32_SCALE = 4294967296;
const S2_BASE_Q32 = 6871947776; // FP.FromFloat(1.6f)
const BOSS_STEP_Q32 = 214748364n; // AutoChessBattleConst.DELTA_TIME_FP_IN_STEPMODE (0x0ccccccc)
const WAVE_STEP_FLOAT = Math.fround(0.03333330154418945); // Unity TimeManager default_step
const S2_BEGIN_CLIP = Math.fround(0.1666666716337204); // Skill_2_Begin (5/30s)
const S2_LOOP_CLIP = Math.fround(0.6666666865348816); // Skill_2_Loop (20/30s)
const S2_TOTAL_CLIP = Math.fround(S2_BEGIN_CLIP + S2_LOOP_CLIP);
const S2_FIRST_EVENT = Math.fround(0.03333333507180214); // Skill_2_Loop 首个 OnAttack (1/30s)
const S2_TRIGGER_DELTA = Math.fround(0.18000000715255737); // MultiRangedAttack._triggerDelta

const waitFloatFrames = (duration: number, stepFloat: number): number => {
  if (duration <= 0) return 1;
  const ratio = Math.fround(duration / stepFloat);
  const whole = Math.floor(ratio);
  const frac = ratio - whole;
  const rounded = frac > 0.5 ? whole + 1 : frac < 0.5 ? whole : (whole & 1) !== 0 ? whole + 1 : whole;
  return Math.max(1, rounded);
};

const waitQ32Frames = (duration: bigint, waitStep: bigint): number => {
  if (duration <= 0n) return 1;
  const ratio = (duration * Q32_ONE + waitStep / 2n) / waitStep;
  const whole = ratio >> 32n;
  const frac = ratio & (Q32_ONE - 1n);
  const rounded = frac > Q32_HALF ? whole + 1n : frac < Q32_HALF ? whole : (whole & 1n) !== 0n ? whole + 1n : whole;
  return Math.max(1, Number(rounded));
};

/**
 * 雪猎 S2「风雪连弩」原生施法结束帧数 N（不含次帧 UpdateSpRecovery 解冻的 +1 帧）。
 *
 * 复现客户端 `ThreePartOneshotAnimation` + `MultiRangedAttack` + `WaitForFixedSeconds`：
 * 1. 属性层/公式层合并夹取 `[20, 600]`，按 Q32.32 计算冷却 `cd`；
 * 2. `Skill_2_Begin` 按 `cd / (5/30 + 20/30)` 缩放并等待；
 * 3. `Skill_2_Loop` 帧末按严格 `animTime > 1/30` 派发首个 `OnAttack`，次帧协程消费；
 * 4. `_animKey` 为空使 `m_animScale = 1`，`_triggerDelta = 0.18f` 不吃攻速缩放（20 fps 恒 4 帧、30 fps 恒 5 帧）；
 * 5. `postDelay` 等待 `max(0, cd - elapsed)`，至少 1 帧（20 fps 下除以 `FP.FromFloat(0.05f) = 214748368`）。
 */
export function snhuntS2CastFrames(aspd: number, frameStep: number): number {
  const clamped = clampAspd(Number.isFinite(aspd) ? aspd : 100, 20, 600);
  const isBoss = Math.abs(frameStep - 1 / 20) < 1e-6;
  const isWave = Math.abs(frameStep - 1 / 30) < 1e-6;
  const stepQ32 = isBoss
    ? BOSS_STEP_Q32
    : isWave
      ? q32FromFloat(WAVE_STEP_FLOAT)
      : q32FromDouble(frameStep > 0 ? frameStep : 1 / 20);
  const stepFloat = isWave ? WAVE_STEP_FLOAT : Math.fround(Number(stepQ32) / Q32_SCALE);
  const waitStepQ32 = q32FromFloat(stepFloat);

  const cooldownQ32 = intervalQ32(S2_BASE_Q32, clamped);
  const scale = Math.fround(Math.fround(cooldownQ32 / Q32_SCALE) / S2_TOTAL_CLIP);
  const speed = Math.fround(1 / scale);
  const beginFrames = waitFloatFrames(Math.fround(S2_BEGIN_CLIP / speed), stepFloat);

  const animStep = Math.fround(speed * stepFloat);
  let animTime = 0;
  let eventFrames = 0;
  while (animTime <= S2_FIRST_EVENT && animStep > 0) {
    animTime = Math.fround(animStep + animTime);
    eventFrames++;
  }
  const hit2 = beginFrames + eventFrames + waitFloatFrames(S2_TRIGGER_DELTA, stepFloat);
  const remainingQ32 = BigInt(cooldownQ32) - BigInt(hit2) * stepQ32;
  return hit2 + waitQ32Frames(remainingQ32, waitStepQ32);
}

/**
 * 雪猎（char_4211_snhunt，狙击／猎手，「规程·序列Ⅰ」）。
 *
 * 数据来源（A 级客户端，`trace_operator.py char_4211_snhunt`）：
 * - **特性**「攻击时需要消耗子弹且攻击力提升至 120%」：常态攻击能力 `_atkScaleKey: atk_scale`，
 *   `character_table.trait` 的 `atk_scale = 1.2` → 普攻倍率 1.2。
 * - **天赋「裂云一击」**（`char_4211_snhunt.ab/-8963850864112082827`）：
 *   `AdvancedApplyDamage` 为 `_damageType: PHYSICAL` / `_atkScaleVar: atk_scale` /
 *   `_baseOnHostAtk: false` / `_attackType: NORMAL` / `_forceUseProjectileCachedAtk: false`。
 *   `AdvancedApplyDamage::Execute`（RVA `0x1152240`）仅在 `_baseOnHostAtk: true` 时走召唤物宿主分支；
 *   `_baseOnHostAtk: false` 在来源存活时进入 `CalculateDamageBySource`，取 **实时局内攻击力**
 *   （吃盟约/装备/技能/鼓舞等加攻）；`_attackType NORMAL` → 可触发奥术附伤；
 *   命中后 `snhunt_t[try_cold]` 挂 `cold` 秒寒冷（E2 = 3 秒）。
 * - **S1「强力击·β型」**：`INCREASE_WHEN_ATTACK`，强化下一击的攻击力至 `atk_scale`（替换特性的 120%）。
 * - **S2「风雪连弩」**：`MANUAL` / 瞬时，攻击能力 `9135489955668255858` 为
 *   `_additionalTimes: 1`（两连击）+ `projectile_chr_snhunt_02`；buff `snhunt_2[atk_up]` 对
 *   静止（或非 `NONE/TRAP` 职业）目标用 `atk_scale_2`，移动目标用 `atk_scale_1`。
 *
 * 未建模：猎手特性的**子弹消耗与装填节奏**（`snhunt_attack[set_reload_*]` / `snhunt_tr_*` 状态机）。
 * 装填间隔不在可读配置里，按「持续有弹、持续攻击」估算，不扣装填停攻时间，写入 warnings。
 */
export function snhunt({ index, effects: e, talents, stage }: OperatorConfig): OperatorMechanics {
  const talent = talents ?? {};
  // 特性常驻普攻倍率（character_table.trait.blackboard.atk_scale）。
  const normalScale = 1.2;
  // 天赋 atk_scale：普通取 E1 档，精锐取 E2 档；模组 Stg.2/3 的
  // `addOrOverrideTalentDataBundle` 把裂云兽倍率改写为 195%/205%（0 潜）。
  const talentScale = stage >= 3 ? 2.05 : stage === 2 ? 1.95 : talent.atk_scale ?? 0;
  const talentCold = talent.cold ?? 0;

  /** 天赋裂云兽：实时局内攻击力 × atk_scale 的物理伤害 + 寒冷。 */
  const riftBeast = (ctx: BattleActions, target: number) => {
    if (talentScale <= 0) return;
    strike(ctx, target, 'physical', talentScale, 'skill', false, 0, 'talent:snhunt');
    if (talentCold > 0) ctx.cold(target, talentCold);
  };

  return {
    // S1 是攻击回复型「下一击强化」，S2 是瞬时充能技能。
    ...(index === 1 ? { attackSkill: true } : {}),
    ...(index === 2 ? {
      instant: true,
      chargeCount: e.ct ?? 1,
      // 与仓库其余已建模干员（demetr/blkkgt/judge 等）一致，按施法结束帧 N 计阻回；
      // 客户端 UpdateSpRecovery 在次帧 SpController::OnTick 后解冻（卫戍代开实际多丢 1 帧）。
      recoveryBlock: (ctx) => {
        const step = ctx.frameStep > 0 ? ctx.frameStep : 1 / 20;
        return snhuntS2CastFrames(ctx.attackSpeed ?? 100, step) * step;
      },
    } : {}),
    canAttack: () => true,
    start(ctx) {
      // S2：立即使用特殊子弹发动两连击，随后天赋派出裂云兽。
      if (index !== 2) return;
      const target = ctx.targets[0];
      if (target === undefined) return;
      // 木桩静止，`snhunt_2[atk_up]` 走 atk_scale_2；移动目标才用 atk_scale_1。
      const perHit = e.atk_scale_2 ?? e.atk_scale_1 ?? 1;
      strike(ctx, target, 'physical', perHit, 'skill', false, 0, 'snhunt.s2');
      strike(ctx, target, 'physical', perHit, 'skill', false, 0, 'snhunt.s2');
      riftBeast(ctx, target);
    },
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 1 && active) {
        // S1 强化下一击：倍率替换特性的 120%（技能描述「提高至」）。
        strike(ctx, target, 'physical', e.atk_scale ?? normalScale, 'skill', false, 0, 'snhunt.s1');
        riftBeast(ctx, target);
      } else {
        strike(ctx, target, 'physical', normalScale, 'attack', false, 0, 'attack.normal');
      }
    },
    warnings: () => [
      '雪猎的猎手特性（攻击消耗子弹、不攻击时装填）未建模：按持续有弹、持续攻击估算，未扣装填停攻时间',
      '雪猎的「获得时【谢拉格】【精准】层数+4/+8」未计入，盟约层数请直接按含该加成的值填写',
      ...(index === 2
        ? ['风雪连弩按静止目标取 atk_scale_2（对移动目标为 atk_scale_1）；木桩按静止处理']
        : []),
    ],
  };
}

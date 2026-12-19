import attackFrameData from '../../../data/json/heyak-s2-attack-frames.json' with { type: 'json' };
import waveFrameData from '../../../data/json/heyak-s2-wave-frames.json' with { type: 'json' };
import type { AttackFrameProfile } from '../../../timing/attack-frame-schedule.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike } from './helpers.ts';
import { ALWAYS } from '../../../domain/target.ts';

const S2_ATTACK_FRAME_PROFILE = attackFrameData as unknown as AttackFrameProfile;

/**
 * 霍尔海雅（char_4027_heyak，术师／中坚术师）。
 *
 * 数据来源：
 * - `character_table.char_4027_heyak`：普攻为法术（`profession: CASTER`，特性「攻击造成法术伤害」）。
 * - `skill_table.skchr_heyak_1/2/3`（Rank4 = levels[3]，Rank7 = levels[6]）。
 * - charpack `char_4027_heyak.ab` + 技能/投射物预制件（A 级）：
 *   - 普攻 `_damageType: 2`(MAGICAL) / `_attackType: 1`(NORMAL) / `_atkScaleKey: atk_scale`(常态 1.0)。
 *   - S1 额外弹 `_atkScaleKey: atk_scale`（技能黑板 200%/240%），`_waitForAttackEvent: 1` → 在普攻之后
 *     追加一次 `atk_scale` 的法术弹；单目标时该弹也命中同一目标（`_alwaysIncludeTarget: 1`）。
 *   - S2 `_additionalTimes: 8` → 每次攻击 **9 连发**，每发 `attack@atk_scale`（27%/35%），
 *     追加发射由 `_triggerDelta: 0.05` 计时。
 *   - S3 mode 有 `_abilities[0..2]` 三发平行的 `projectile_chr_heyak_s3`（技能描述「平行的旋风」，
 *     单体只落在一条旋风路径上 → 每次攻击 1 次命中）。伤害随行进距离增长，最高
 *     `attack@max_atk_scale`（350%/380%）；攻击间隔 `base_attack_time` = +1.4 秒。
 *
 * 明确忽略（按需求）：天赋 1「传承终焉」对空中目标的攻击力提升与「特殊能力失效」、
 * 天赋 2「曾有羽翼」的失重、以及 S1/S2/S3 的浮空。它们都不影响地面单木桩的直伤建模。
 *
 * 模组：
 * - X「图书馆」/ A「特限证章」的 trait override 都带 `magic_resist_penetrate_fixed = 10`
 *   → 全部伤害无视 10 点法术抗性（`strike` 的 `pen`）。
 * - Y「羽蛇的时间博物馆」的 trait override「普通攻击命中精英或领袖敌人时获得 1 点技力」
 *   → 普攻命中 `ctx.eliteTarget` 时回 1 技力。
 * - Y Stg.2/3 使攻击范围内生命低于 50% 的敌人获得 10%/20% 法术脆弱。
 * - A Stg.3 的技能溅射不计入单目标模型。
 */
export function heyak({ index, effects: e, moduleType, stage }: OperatorConfig): OperatorMechanics {
  // X / A 模组 trait：无视目标 10 点法术抗性（flat arts pen）。
  const pen = moduleType === 'X' || moduleType === 'A' ? 10 : 0;
  const shotInterval = 0.05;
  const volleys: {
    target: number; remaining: number; next: number; castIndex: number | null;
  }[] = [];
  // S3：Skill_3_Begin 0.2667s + 每轮攻击父组件 0.5s 定时前摇。
  let s3FirstAt = -Infinity;
  // 前摇期间触发的出手改记为前摇结束时的首击，避免直接丢弃。
  let s3Pending: { target: number; at: number } | undefined;
  // S3 攻击间隔延长：客户端 blackboard `base_attack_time`，按 intervalAdd 处理。
  const intervalAdd = e.base_attack_time ?? 1.4;
  // S3 旋风伤害取行进三格后的最大值。
  const swirlScale = e['attack@max_atk_scale'] ?? e['attack@min_atk_scale'] ?? 1;
  const shot = {
    type: 'arts', scale: e['attack@atk_scale'] ?? 1, tag: 'skill', pen,
    modelId: 'heyak.s2', primaryAttack: true,
  } as const;
  // Y 模组：普通攻击命中精英/领袖回 1 技力。
  const eliteSp = moduleType === 'Y';
  const fragility = eliteSp && stage >= 2 ? (stage >= 3 ? 20 : 10) : 0;

  const fireHit = (ctx: Parameters<OperatorMechanics['fire']>[0], target: number, scale: number,
    tag: 'attack' | 'skill', modelId: string) =>
    strike(ctx, target, 'arts', scale, tag, false, pen, modelId);

  return {
    // S1「但为求索」：自动回复、攻击触发，可充能 cnt 次（Rank4 1 / Rank7 2）。
    ...(index === 1 ? { attackSkill: true, chargeCount: e.cnt ?? 1 } : {}),
    activeModifiers: () => (index === 3 ? [mod('intervalAdd', intervalAdd)] : []),
    ...(fragility > 0 ? {
      targetModifiers: ({ hpRatio }) => hpRatio < 0.5
        ? [{ k: 'artsFragility', v: fragility, name: 'heyak.talent2', src: 'module:heyak', uptime: ALWAYS }]
        : [],
    } : {}),
    canAttack: () => true,
    ...(index === 3 ? {
      afterCast(ctx) {
        s3FirstAt = ctx.time + 0.26666666666666666 + 0.5;
        s3Pending = undefined;
      },
      skillFinished() { s3Pending = undefined; },
    } : {}),
    update(ctx) {
      if (index === 3 && s3Pending && ctx.time + 1e-8 >= s3Pending.at) {
        const { target } = s3Pending;
        s3Pending = undefined;
        if (ctx.hp(target) > 0) fireHit(ctx, target, swirlScale, 'skill', 'heyak.s3');
      }
      if (index !== 2) return;
      for (let i = 0; i < volleys.length;) {
        const volley = volleys[i]!;
        if (ctx.hp(volley.target) <= 0) {
          volleys.splice(i, 1);
          continue;
        }
        if (ctx.time + 1e-8 >= volley.next) {
          ctx.attack(volley.target, { ...shot, castIndex: volley.castIndex });
          if (--volley.remaining === 0) {
            volleys.splice(i, 1);
            continue;
          }
          // 等待到下一可用逻辑帧，再从本发起算下一次等待。
          volley.next = ctx.time + shotInterval;
        }
        i++;
      }
    },
    ...(index === 2 ? {
      frameAttack: {
        modeBuff: 'afterBuffTick',
        profile: S2_ATTACK_FRAME_PROFILE,
        alternateProfile: waveFrameData as unknown as AttackFrameProfile,
        form: (active) => active ? 's2' : 'normal',
        emit(ctx, form, _segment, start) {
          const target = start.targets[0];
          if (target === undefined || ctx.hp(target) <= 0) return;
          if (form === 's2') {
            ctx.attack(target, { ...shot, castIndex: start.castIndex });
          } else {
            if (eliteSp && ctx.eliteTarget) ctx.recover(1);
            fireHit(ctx, target, 1, 'attack', 'attack.normal');
          }
        },
      },
      // MultiRangedAttack waits between shots inside _DoCast. DoDetach always
      // cleans up that coroutine, even when _interruptAbilityOnDetach is false.
      skillFinished() { volleys.length = 0; },
    } : {}),
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      // Y 模组「普通攻击命中精英或领袖敌人时获得 1 点技力」。
      if (eliteSp && ctx.eliteTarget && (index === 1 || !active)) ctx.recover(1);

      if (index === 1 && active) {
        // S1：普通攻击之后追加一次 atk_scale 的法术弹（单目标时命中同一目标）。
        fireHit(ctx, target, 1, 'attack', 'attack.normal');
        fireHit(ctx, target, e.atk_scale ?? 1, 'skill', 'heyak.s1');
        return;
      }
      if (index === 2 && active) {
        // 非标准基础间隔没有适用帧表，保留按时间推进的回退路径。
        ctx.attack(target, shot);
        if (ctx.hp(target) > 0) {
          volleys.push({ target, remaining: 8, next: ctx.time + shotInterval, castIndex: ctx.castIndex ?? null });
        }
        return;
      }
      if (index === 3 && active) {
        // S3：等 Skill_3_Begin(0.2667s) + 父组件 0.5s 前摇后再出手；前摇内的那次出手顺延为首击。
        if (ctx.time + 1e-8 < s3FirstAt) {
          s3Pending ??= { target, at: s3FirstAt };
          return;
        }
        // 旋风单体命中，取行进三格后的最大倍率。
        fireHit(ctx, target, swirlScale, 'skill', 'heyak.s3');
        return;
      }
      fireHit(ctx, target, 1, 'attack', 'attack.normal');
    },
    warnings: () => [
      '天赋「传承终焉」对空中目标的攻击力提升（110%/120%，X 模组 130%/135%、A 模组 140%/145%）与「特殊能力失效」未计入：木桩按地面目标处理',
      '天赋「曾有羽翼」的失重，以及浮空、失去特殊能力均不影响地面单木桩直伤，未建模',
      '默认忽略卫戍特质的战斗内盟约叠层（每次开技 +4/+8，每场上限 8/16）',
      index === 3 ? 'S3 单目标伤害按旋风行进三格后的最大倍率计算；已按 Skill_3_Begin 0.2667s + 父组件 0.5s 延迟首击，旋风的发射/弹道命中时点仍按出手帧近似' : '',
      moduleType === 'A' && stage >= 3 ? 'A 模组 Stg.3 的技能溅射未计入单目标模型' : '',
    ].filter(Boolean),
  };
}

import { ALWAYS, type TargetModifierDraft } from '../../../domain/target.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';

/**
 * 铃兰（char_358_lisa，辅助／凝滞师）。
 *
 * 数据来源：
 * - `character_table.char_358_lisa`：
 *   - 特性 `sluggish = 0.8`：普攻造成法术伤害并对目标施加 0.8s「停顿」。
 *     **停顿是移动速度 -80%，不是眩晕**；这里只作为天赋触发条件，不改变敌人输出。
 *   - 天赋 1「技力光环·辅助」：E2 所有【辅助】技力自然回复 +0.4/s（同类取最高）。
 *   - 天赋 2「画地为牢」：攻击范围内被停顿的敌人受到 `damage_scale = 1.2`（20%）脆弱；
 *     客户端 `lisa_t_2` 检测 `sluggish` 后施加 `weak[inf]`，影响物理、法术和真实伤害。
 * - `skill_table.skchr_lisa_1/2/3`（Rank4 = levels[3]，Rank7 = levels[6]）：
 *   - S1 全力以赴：自动回复、自动触发，atk +45%/+60%、攻速 +10/+15，持续 23/26s。
 *   - S2 儿时的舞乐：自动回复、自动触发，atk +20%/+30%，同时攻击 2/2 个目标，持续无限。
 *   - S3 狐火渺然：手动、持续 27/29s；停止攻击，范围扩大，范围内所有敌人被停顿，
 *     第二天赋效果提升至 `scale_delta_to_one = 1.4/1.7` 倍，并每秒回血（不计 DPS）。
 * - `battle_equip_table` 模组：
 *   - X「怀中御守」：Stg.2/3 给天赋 1 追加攻击力 +6%/+9%（`atk` 0.06/0.09）。
 *   - Y「孩子们」：特性停顿 0.8s → 1.2s；Stg.2/3 天赋 2 `damage_scale` 1.21/1.22，
 *     自身攻击力 ×0.95/×0.92（这里按 atkPct -5/-8 近似）。
 */
export function lisa({ index, effects: e, talents, moduleType, stage }: OperatorConfig): OperatorMechanics {
  const t = talents ?? {};
  // Y 模组：停顿时长 0.8→1.2s；天赋 2 脆弱 21%/22%；自身攻击力 ×0.95/×0.92。
  const y = moduleType === 'Y' ? stage : 0;
  const stopSeconds = moduleType === 'Y' ? 1.2 : 0.8;
  const talentScale = y >= 3 ? 1.22 : y === 2 ? 1.21 : (t.damage_scale ?? 1.2);
  const selfAtkPct = y >= 3 ? -8 : y === 2 ? -5 : 0;
  // X 模组 Stg.2/3：天赋 1 攻击力 +6%/+9%。
  const xAtkPct = moduleType === 'X' && stage >= 3 ? 9 : moduleType === 'X' && stage === 2 ? 6 : 0;
  const fragilePct = (talentScale - 1) * 100;

  return {
    // S3 停止攻击，只负责停顿/脆弱/回血。
    canAttack: (active) => !(index === 3 && active),
    activeModifiers: () => index === 1
      ? [mod('atkPct', (e.atk ?? 0) * 100), mod('aspd', e.attack_speed ?? 0)]
      : index === 2
        ? [mod('atkPct', (e.atk ?? 0) * 100)]
        : [],
    traitModifiers: () => [
      ...(xAtkPct ? [traitMod('atkPct', xAtkPct, 'module:lisa')] : []),
      ...(selfAtkPct ? [traitMod('atkPct', selfAtkPct, 'module:lisa')] : []),
    ],
    // 天赋 1「技力光环·辅助」：所有【辅助】自然回技 +0.4/s（在场即生效，不限范围）。
    // X 模组自身额外 +0.2/s（「攻击范围内存在敌人时」，木桩按常驻敌人处理）。
    //
    // 客户端 `lisa_e_trait` → `lisa_e_trait[sp_recover]`：
    //   SP_RECOVERY_PER_SEC: ADDITION，但 buff 本身
    //   `overrideType: DEFAULT` / `maxStackCnt: 1` / `disableOverride: false` /
    //   `independentCharacterSource: false` → 多个铃兰只保留一份（引擎按 max）。
    // 对照：同干员 `lisa_e_heal` 是 `independentCharacterSource: true`，说明该字段确实区分来源。
    // 空弦兰登本质也是周期回技：`archet_e_004_t[sp+]` 的 `ModifySp` 每 `interval`（2.5s）+1，
    // `_spMask: INCREASE_WHEN_ATTACK` 只是筛「攻击回复技能」。区别在 aura buff 的 override：
    // `disableOverride: true` → 多个空弦共存、各自每 2.5s +1 → 叠加；
    // 铃兰 `disableOverride: false` + `maxStackCnt: 1` → 同 key 覆盖 → 不叠加。
    auraSpPerSecond: ({ profession, self }) => {
      const talent = profession === 'SUPPORT' ? (t.sp_recovery_per_sec ?? 0) : 0;
      return talent + (self && moduleType === 'X' ? 0.2 : 0);
    },
    // 天赋 2：范围内被「停顿」的敌人获得脆弱。目标没有停顿标记时，这条不会生效。
    // S3 把第二天赋效果提升至 scale_delta_to_one 倍（1.4/1.7）。
    targetModifiers: ({ active }) => {
      const k = index === 3 && active ? (e.scale_delta_to_one ?? 1) : 1;
      const fragility: TargetModifierDraft = {
        k: 'fragility',
        v: fragilePct * k,
        name: 'lisa.talent',
        src: 'talent:lisa',
        uptime: ALWAYS,
        requires: ['stopped'],
      };
      return [fragility];
    },
    start(ctx) {
      // S3：开启瞬间给范围内所有敌人挂停顿，之后 update 每帧刷新。
      if (index === 3) for (const id of ctx.targets) ctx.stop?.(id, stopSeconds);
    },
    update(ctx, active, dt) {
      if (index !== 3 || !active) return;
      // S3 持续停顿范围内所有敌人；顺带维持脆弱依赖的标记。
      for (const id of ctx.targets) ctx.stop?.(id, Math.max(dt * 2, 0.1));
    },
    fire(ctx, active) {
      if (index === 3 && active) return;
      const targets = index === 2 && active
        ? ctx.targets.slice(0, e['attack@max_target'] ?? 1)
        : ctx.targets.slice(0, 1);
      for (const target of targets) {
        // 先挂停顿再结算：客户端逐帧检测，同一帧的这次命中也能吃到天赋脆弱。
        ctx.stop?.(target, stopSeconds);
        const modelId = index === 1 && active ? 'lisa.s1'
          : index === 2 && active ? 'lisa.s2' : 'attack.normal';
        strike(ctx, target, 'arts', 1, active ? 'skill' : 'attack', false, 0, modelId);
      }
    },
    warnings: () => [
      '「停顿」按移动速度 -80% 处理，不是眩晕；本模型只用它作为天赋脆弱的条件标记',
      '天赋 1「技力光环·辅助」按 +0.4/s 计入所有【辅助】的自然回技；X 模组自身 +0.2/s 按常驻敌人处理',
      '天赋 2 的脆弱只对攻击范围内被停顿的目标生效；木桩默认在范围内，范围外目标不享受',
      'S3 停止攻击、范围扩大、每秒回血均不计 DPS；S3 只用于给范围内敌人挂停顿与提升脆弱倍率',
      ...(moduleType === 'Y'
        ? ['Y 模组的自身攻击力 ×0.95/×0.92 按 atkPct -5/-8 近似（客户端为 0.95/0.92 倍率）']
        : []),
    ],
  };
}

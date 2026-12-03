import { genericKitMechanics } from './generic.ts';
import { strike, traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 棘刺（char_293_thorns，近卫／领主，6★，物理攻击，baseInterval 1.3）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - 领主特性：远程攻击攻击力 ×0.8（默认按远程结算，warn）；S3 期间「远程攻击不再降低攻击力」→ ×1.0。
 * - 天赋 1「神经腐蚀」（毒 DoT）：攻击使目标中毒，每整秒受到固定法术伤害（3s）。
 *   - 无 / Y 模组 / 无模组：125/s、1 层。
 *   - X 模组（默认 `uniequip_002`）：Stg1 125/1、Stg2 125/3、Stg3 135/4（伤害/最大层数）。
 *   - D 模组：Stg2 200、Stg3 300，神经损伤爆发期间 ×2/×2.5 且转元素（本模式默认 X，warn）。
 *   实现：每层独立 `{nextTick, end}`；`fire` 加一层（到上限刷新最旧到期），`update` 每整秒对每层结算
 *   `flat: poisonDps` 法术，`modelId:'thorns.poison'`。
 * - X 模组另有「攻击附带 10% 攻击力的法术伤害」（A 级 `thorns_e_002_tr`，`_attackType: ADDITION`）
 *   → 每次攻击额外 `arts` 段（`additional:true`，不触发奥术附伤）。
 * - 天赋 2「故土潮声」：停攻 2s 后每秒回血（生存，忽略）。
 * - 模组：X（盐与沙，默认）固定 max_hp/atk + aspd + 毒层数 + 10% 法术；D（沙蚀）固定 max_hp/atk + aspd
 *   + 毒 200/300 + 神经损伤（warn）。模组 `attack_speed` 5/6/7 经 `traitMod('aspd')` 注入。
 * - 技能：
 *   - S1「攻击力强化·γ型」：窗口 atkPct 45/60（generic）。
 *   - S2「护身尖刺」：窗口 atkPct 30/40，`attacksWhenActive:false`（停止普攻）；受击时尖刺反击：
 *     最多 4 个目标、冷却 0.75(R4)/0.8(R7)s、远程 atkScale 0.8。用 `onHitBy`；无受击事件 → 0，warn。
 *   - S3「至高之术」：窗口 atkPct 33/40、aspd 14/16、远程惩罚取消（×1.0）；第二次及以后：
 *     atkPct 66/80、aspd 28/32、持续时间无限。`start` 计数 `castCount`（beginCast 的 castIndex 早于
 *     recordCast），`activeModifiers` 在 `castCount>=2` 时加额外 atkPct/aspd，`skillExtend` 拉到整场。
 * - 卫戍特质（伊比利亚/奥术叠层）非伤害，忽略。
 */
export const thorns = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, golden } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // 毒 DoT 档位。
  let poisonDps = 125;
  let poisonMaxStacks = 1;
  if (moduleType === 'X' && stageN > 0) {
    poisonDps = [125, 125, 135][stageN - 1]!;
    poisonMaxStacks = [1, 3, 4][stageN - 1]!;
  } else if (moduleType === 'D' && stageN >= 2) {
    poisonDps = [200, 300][stageN - 2]!;
    poisonMaxStacks = 1;
  }
  const moduleAspd = (moduleType === 'X' || moduleType === 'D') && stageN > 0 ? [5, 6, 7][stageN - 1]! : 0;
  // X 模组「攻击附带 10% 攻击力法术伤害」。
  const moduleArts = moduleType === 'X' && stageN > 0 ? 0.1 : 0;

  // S2 尖刺反击：冷却 0.75(R4)/0.8(R7)s，最多 4 目标。
  const spikeCooldown = golden ? 0.75 : 0.8;

  // S3 第二次及以后：加成翻倍 + 无限。
  let castCount = 0;
  // S2 尖刺反击冷却追踪（工厂内独立，避免跨实例共享）。
  let nextSpike = -Infinity;

  // 毒层计时。
  interface PoisonStack { nextTick: number; end: number }
  const stacks: PoisonStack[] = [];

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:thorns')] : []),
    ],
    // S3 计数在 start（recordCast 之后、skillExtend 之前）。
    start: () => { if (index === 3) castCount += 1; },
    activeModifiers: (casts: number): readonly Modifier[] => {
      const mods: Modifier[] = [...(base.activeModifiers?.(casts) ?? [])];
      // S3 第二次及以后：额外 +33/40 atkPct + 14/16 aspd（叠加在原窗口之上，合计翻倍）。
      if (index === 3 && castCount >= 2) {
        mods.push({ k: 'atkPct' as const, v: golden ? 40 : 33, src: 'skill' });
        mods.push({ k: 'aspd' as const, v: golden ? 16 : 14, src: 'skill' });
      }
      return mods;
    },
    skillExtend: () => (index === 3 && castCount >= 2 ? 1e6 : 0),
    canAttack: (active) => (index === 2 ? !active : true),
    fire(ctx, active) {
      const targets = ctx.targets;
      const primary = targets[0];
      if (primary === undefined) return;

      // 远程攻击倍率：默认领主 ×0.8；S3 期间 ×1.0。
      const rangeScale = index === 3 && active ? 1 : 0.8;
      const isSkill = active;

      if (index === 2 && active) {
        // S2 停止普攻（canAttack 已拦）；受击反击由 onHitBy 处理。
        return;
      }

      // 主段：普攻/技能单目标。
      strike(ctx, primary, 'physical', rangeScale, isSkill ? 'skill' : 'attack', false, 0,
        isSkill ? `thorns.s${index}` : 'attack.normal');
      // X 模组：攻击附带 10% 攻击力法术附加段（additional）。
      if (moduleArts > 0) {
        strike(ctx, primary, 'arts', moduleArts, 'proc', true, 0, 'thorns.module.arts');
      }

      // 天赋 1：叠加毒层。
      addPoison(ctx.time);
    },
    onHitBy(ctx, target) {
      // S2「护身尖刺」：受击时对前方最多 4 个敌人远程反击（冷却由引擎逐次受击节奏近似）。
      if (index !== 2) return;
      if (ctx.time < nextSpike) return;
      nextSpike = ctx.time + spikeCooldown;
      for (const t of ctx.targets.slice(0, 4)) {
        strike(ctx, t, 'physical', 0.8, 'skill', false, 0, 'thorns.s2.spike');
      }
    },
    update(ctx) {
      // 每整秒对每个存活毒层结算一次法术伤害。
      for (let i = stacks.length - 1; i >= 0; i -= 1) {
        const s = stacks[i]!;
        if (ctx.time > s.end + 1e-8) { stacks.splice(i, 1); continue; }
        while (s.nextTick <= s.end + 1e-8 && s.nextTick <= ctx.time + 1e-8) {
          for (const t of ctx.targets) {
            ctx.attack(t, { type: 'arts', scale: 0, flat: poisonDps, tag: 'dot', additional: false, modelId: 'thorns.poison' });
          }
          s.nextTick += 1;
        }
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '领主特性「远程攻击攻击力 ×0.8」按远程结算（warn）；S3 期间取消惩罚（×1.0）',
      `天赋 1「神经腐蚀」毒：${poisonDps}/s 法术，最多 ${poisonMaxStacks} 层；X 模组毒层与 10% 攻击力法术附加段已计入`,
      '毒对「会远程攻击的敌人」伤害加倍（damage[ranged] 250/270/400/600）未建模：默认单木桩非远程，按 damage[normal] 结算',
      'S2 反击段不叠毒、不带 X 模组 10% 法伤附加（客户端反击是否算「攻击」未找到依据，保守不触发）',
      moduleType === 'D' ? 'D 模组「神经损伤爆发期间中毒 ×2/×2.5 且转元素」依赖神经损伤状态，本模式默认 X，未计入' : '',
      '天赋 2「故土潮声」（停攻 2s 后回血）为生存效果，未计入',
      index === 2 ? `S2「护身尖刺」停止普攻，仅在受击时反击（冷却 ${spikeCooldown}s，最多 4 目标）；无受击事件时反击 DPS=0` : '',
      index === 3 ? 'S3「至高之术」第二次及以后加成翻倍且持续时间无限（castCount 计数）' : '',
      '卫戍特质（伊比利亚/奥术叠层）非伤害，未计入',
      '模组固定 max_hp/atk 由 frame 加，不重复；模组 attack_speed 已经 traitMod 注入',
    ].filter(Boolean),
  };

  // 毒层录入：满层时刷新最旧一层的到期时间（保留跳点）。
  function addPoison(now: number) {
    const end = now + 3;
    if (stacks.length >= poisonMaxStacks) {
      // 刷新最旧（nextTick 最早的）
      let oldest = 0;
      for (let i = 1; i < stacks.length; i += 1) if (stacks[i]!.nextTick < stacks[oldest]!.nextTick) oldest = i;
      stacks[oldest]!.end = end;
      return;
    }
    const nextTick = Math.ceil(now + 1e-9);
    stacks.push({ nextTick, end });
  }
};

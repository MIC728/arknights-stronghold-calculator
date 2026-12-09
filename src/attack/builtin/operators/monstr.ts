import type { AuraContext, OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike } from './helpers.ts';

/**
 * Mon3tr（`char_4179_monstr`，医疗／链愈师，6★）。
 *
 * 数据来源：
 * - `character_table.char_4179_monstr.talents`：
 *   - 天赋 1「自我修复」：**重构体周围**友方单位攻击力 +`atk`（E2 0 潜 15%），并允许放置 1 个重构体。
 *   - 天赋 2「战术协同」：**自身或重构体造成治疗时**，使**治疗目标及自身**攻击速度 +`attack_speed`
 *     （E2 0 潜 20），持续 `buff_duration` 10s，无法叠加。（客户端 buff `monstr_t_2[atk_spd]`）
 * - `skill_table.skchr_monstr_1/2/3`（Rank4 = levels[3]，Rank7 = levels[6]）。
 * - `battle_equip_table.uniequip_002_monstr`（模组「记忆存档」，X）：仅 `attributeBlackboard` 的
 *   atk 40/55/65、def 30/35/40；**`tokenAttributeBlackboard` 为空**，且无
 *   `addOrOverrideTalentDataBundle` / `overrideTraitDataBundle` → 模组**不提供任何拐力**，
 *   只抬高 Mon3tr 自身攻击（进而抬高 S3 真伤）。
 *
 * 技能：
 * - **S1「超压链接」**：攻击回复；下一次治疗强化，**不造成伤害**。
 * - **S2「超负荷」**：攻击回复、持续 30s；技能期间优先治疗重构体、每次治疗额外跳跃一次；
 *   **第二天赋（战术协同/攻速）效果提升至 `talent_scale` 倍（1.8/2.3）**。只放大攻速，不放大天赋 1 攻击。
 *   技能本身不造成伤害 —— 价值全在「拐」。
 * - **S3「熔毁」**：攻击回复、持续 25s；**伤害类型变为真实**，攻击力 +`atk`（+250%/+280%）、
 *   攻击间隔降低（`base_attack_time` -1.5s，2.85→1.35s）、阻挡 +2（1→3）、生命上限 +5000、
 *   **每秒流失 80 自身生命**、攻击治疗自身 50% 攻击力；同时攻击阻挡的所有敌人。
 *
 * 口径与近似（写进 warnings）：
 * - 不模拟站位：天赋 1/2 的范围拐一律按**全队（含自身）**处理，不再按 inRange 过滤。
 * - 天赋 1 的攻击光环实际锚定在**重构体**上；天赋 2 的实际受益者是「被治疗目标 + 自身」。
 * - S3 每秒 80 点自身流失生命不属于输出，未建模；技能结束返回初始位置同样未建模。
 * - 普攻（治疗）本身不产生伤害；S3 期间才攻击。攻击回复按「每个攻击间隔回 1 技力」模拟。
 */
export function mon3tr({ index, stage, effects: e, talents = {} }: OperatorConfig): OperatorMechanics {
  let nextHeal = 0;
  let nextLifeLoss = Infinity;
  // 天赋 1「自我修复」：重构体周围友方攻击力 +atk%（blackboard 是比例，atkPct 用百分点）。
  const atkAura = (talents.atk ?? 0.15) * 100;
  // 天赋 2「战术协同」：治疗时目标及自身 +attack_speed 攻速（E2 20），持续 buff_duration 10s。
  const aspdAura = talents.attack_speed ?? 20;
  // S2「超负荷」：第二天赋效果提升至 talent_scale 倍（只放大攻速）。
  const talentScale = e.talent_scale ?? 1;

  return {
    resetAttackOnCast: true,
    ...(index === 1 ? { attackSkill: true } : {}),
    // S3：攻击力 +atk%（MULTIPLIER）、攻击间隔降低、生命上限提升。
    activeModifiers: () => index === 3 ? [
      mod('atkPct', e.atk! * 100),
      mod('intervalAdd', e.base_attack_time!),
      mod('hpFinalAdd', e.max_hp!),
    ] : [],
    // 常驻拐：天赋 1 攻击光环 + 天赋 2 攻速光环。S2 期间只把天赋 2 的攻速乘 talent_scale。
    // 不模拟站位 → M3 的范围拐按**全队**处理（含自身），不按 inRange 过滤。
    auraModifiers: ({ active }: AuraContext) => [
      { ...mod('atkPct', atkAura), src: 'talent:自我修复', group: 'talent:自我修复' },
      { ...mod('aspd', aspdAura * (active && index === 2 ? talentScale : 1)),
        src: 'talent:战术协同', group: 'talent:战术协同' },
    ],
    // 常态只治疗不攻击；S3 期间才攻击。
    canAttack: (active) => index === 3 && active,
    // S3 只打阻挡目标；无 block 事件时按最理想情况视为阻挡当前目标（1 基础 + 2，至多 3 个）。
    attackTargets: (current, blocks) =>
      (blocks.length ? current.filter((i) => blocks.includes(i)) : current).slice(0, 3),
    // 攻回干员：每次治疗按攻击间隔回 1 技力；S1 强化治疗消耗技力。
    // 有显式 heal 事件时引擎走事件分支，这里不重复回技。
    cast(ctx) {
      if (index === 3) nextLifeLoss = ctx.time + 1;
    },
    onHealEvent(ctx, event) {
      const enhanced = index === 1 && !event.reconstruction && ctx.sp + 1e-8 >= ctx.cost;
      if (enhanced) ctx.cast();
      else if (!event.reconstruction) ctx.recover(1);
      const max = enhanced ? 4 : 3;
      const targetId = ctx.targets[0] ?? 0;
      const firstHeal = ctx.atk(targetId) * (enhanced ? e.heal_scale! : 1);
      const decay = stage ? 0.85 : 0.75;
      const chain = [...new Set(event.recipients)].slice(0, max);
      if (!event.reconstruction) ctx.heal(chain.reduce((sum, _, i) => sum + firstHeal * decay ** i, 0));
    },
    onLethalHit(ctx) {
      if (index === 3) ctx.finishSkill?.();
    },
    update: (ctx, active) => {
      if (index === 3 && active && ctx.time + 1e-8 >= nextLifeLoss) {
        ctx.loseLife(e.damage_per_second!);
        nextLifeLoss += 1;
      }
      if (active || ctx.healEvents || ctx.time + 1e-8 < nextHeal) return;
      nextHeal = ctx.time + ctx.interval;
      if (index === 1 && ctx.sp >= ctx.cost) ctx.cast();
      else ctx.recover(1);
    },
    fire(ctx, active) {
      // 只有 S3 激活时才有伤害；S1/S2 与常态只治疗（即便被 attackSkill 路径调用也不产 Hit）。
      if (!(index === 3 && active)) return;
      for (const target of ctx.targets) {
        strike(ctx, target, 'true', 1, 'skill', false, 0, 'monstr.s3.attack');
      }
      if (ctx.targets[0] !== undefined) {
        ctx.heal(ctx.atk(ctx.targets[0]) * e['attack@heal_scale']!);
      }
    },
    warnings: () => [
      '天赋 1「自我修复」的攻击光环实际锚定在「重构体」周围；不模拟站位，按全队（含自身）处理，重构体放置/被治疗跳跃未建模',
      '天赋 2「战术协同」实际只给「被治疗目标及自身」+攻速（10s、不叠加）；不模拟站位，按全队 100% 覆盖处理',
      `S2「超负荷」只把第二天赋（战术协同/攻速）提升到 ${talentScale} 倍，不放大天赋 1 攻击；重构体优先治疗与额外跳跃不改变输出`,
      '模组「记忆存档」无天赋/特性改写（tokenAttributeBlackboard 为空），零拐力；只加自身 atk/def，从而抬高 S3 真伤',
      'S3 的「每秒流失 80 生命」「结束后返回初始位置」不影响 DPS，未建模；攻击回复按每攻击间隔回 1 技力模拟',
      'Mon3tr 的「周围八格干员叠层上限+60%」未实现（只影响盟约叠层上限）',
    ],
  };
}

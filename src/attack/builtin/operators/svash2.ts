import { ALWAYS, type TargetModifierDraft } from '../../../domain/target.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { strike, traitMod } from './helpers.ts';

/**
 * 凛御银灰（char_1045_svash2，先锋／策士，异格银灰）。
 *
 * 数据来源：
 * - `character_table.char_1045_svash2`：普攻物理、攻击间隔 1.2s、阻挡 2；天赋 1「开放性开局」
 *   （E2：部署时+4技力，再部署-20%）、天赋 2「雪境先驱」（E2：防御+60、每秒回 1.5% 生命，15s 后翻倍）。
 * - `skill_table.skchr_svash2_1/2/3`（Rank4 = levels[3]，Rank7 = levels[6]）。
 * - `battle_equip_table.uniequip_002_svash2`（模组「邀约」，X）：`attributeBlackboard.atk` 40/50/65；
 *   Stg.2/3 的 `addOrOverrideTalentDataBundle` 给天赋 1 追加 `atk = 0.07 / 0.10`（攻击力+7%/+10%）。
 *
 * 技能：
 * - **S1「周旋的谋略」**：自动回复、瞬发；只获得部署费用 + 待部署区减费 + 屏障，**不造成伤害**。
 * - **S2「御敌的锋锐」**：回技 `INCREASE_WITH_TIME`、开启方式手动、瞬发、可充能 2 次；对前方至多
 *   6 名敌人造成 `atk_scale`（2.6/3.2）物理伤害并施加寒冷。
 * - **S3「变革已至」**：回技 `INCREASE_WITH_TIME`、持续 48s；本体不普攻，改由丹增按本体攻击间隔对
 *   直线范围造成 `bird_atk_scale`（1.4/1.7）物理伤害并施加 `damage_scale_display`（20/25%）脆弱。
 *
 * 按需求忽略：S1/S3 的减费、回费，天赋 1 的部署时+技力、天赋 2 的防御/回血——都不改变自身直伤。
 * 未计入：S2 给「风雪之眼左侧干员」的部署触发范围攻击、S3 的协同攻击与风雪之眼召唤物，
 * 这些依赖队友的部署时机/站位；脆弱按 100% 覆盖处理。
 */
export function svash2({ index, effects: e, moduleType, stage }: OperatorConfig): OperatorMechanics {
  const maxTargets = e.max_target ?? 6;
  // 模组「邀约」的天赋改写：攻击力 +7%（Stg.2）/ +10%（Stg.3）。
  // 客户端只给 blackboard `atk = 0.07/0.10`，未标注修饰器；按天赋的 MULTIPLIER → atkPct 处理。
  const moduleAtk = moduleType === 'X' ? (stage >= 3 ? 10 : stage === 2 ? 7 : 0) : 0;
  // 瞬时技能在客户端仍会进入技能状态机并持有「阻回」；配置表没有时长，
  // 按「无标注持续时间 ≈ 实际攻击间隔」近似（与强力击类的动态持续时间同口径）。
  const recoveryBlock = (ctx: BattleActions) => ctx.interval;
  // S3 的通用脆弱以百分点表示，与其他通用脆弱取最高。
  const fragility: TargetModifierDraft = {
    k: 'fragility',
    v: (e.damage_scale_display ?? 0) * 100,
    name: 'svash2.s3',
    src: 'skill:svash2',
    uptime: ALWAYS,
  };

  return {
    ...(index === 1 ? { instant: true, recoveryBlock } : {}),
    ...(index === 2 ? { instant: true, chargeCount: 2, recoveryBlock } : {}),
    canAttack: () => true,
    start(ctx) {
      if (index !== 2) return;
      // 对前方至多 max_target 名敌人各结算一次；单木桩时只命中当前目标。
      for (const target of ctx.targets.slice(0, maxTargets)) {
        strike(ctx, target, 'physical', e.atk_scale ?? 1, 'skill', false, 0, 'svash2.s2');
        if (e.cold) ctx.cold(target, e.cold);
      }
    },
    traitModifiers: () => (moduleAtk ? [traitMod('atkPct', moduleAtk, 'module:svash2')] : []),
    // S3 期间对所有目标常驻脆弱（按需求视为 100% 覆盖）。与初雪 `targetModifiers` 同一机制。
    targetModifiers: ({ active }) => (index === 3 && active ? [fragility] : []),
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 3 && active) {
        // 丹增代打：用本体攻击力、本体攻击间隔的直线物理伤害。
        strike(ctx, target, 'physical', e.bird_atk_scale ?? 1, 'skill', false, 0, 'svash2.s3');
        return;
      }
      strike(ctx, target, 'physical', 1, 'attack', false, 0, 'attack.normal');
    },
    warnings: () => [
      'S1「周旋的谋略」不造成伤害（只获得部署费用/减费/屏障），DPS 记为 0；其阻回不影响伤害',
      'S1/S2 的「阻回」时长未在客户端配置表暴露，按动态持续时间≈实际攻击间隔近似；PRTS 对 S1 标注「不提供阻回」，与用户实测冲突，S1 的阻回存疑',
      'S2「御敌的锋锐」使「风雪之眼左侧干员」部署时以自身攻击力施放一次范围攻击（最多叠 2 层），依赖队友部署时机，未计入',
      'S3 的协同攻击（每名获得该效果的干员各自请丹增攻击）与风雪之眼召唤物未计入；只计凛御银灰自身的丹增伤害',
      'S3 脆弱是目标侧 debuff（客户端命中后挂 2s、同名取最高、逐次刷新），本模型用 targetModifiers 在技能窗口内常驻（100% 覆盖）；weak[limit]=2 是否叠 2 层未证实，只按单层',
      'S3 丹增的攻击间隔按本体攻击间隔结算；charpack 的 _cooldownKey="duration" 指向缺失键，未由客户端 cooldown 证实',
      'S3 直线范围的多目标/溅射未建模，单木桩按 1 个目标结算',
      '天赋「开放性开局」的部署时 +4 技力/减费与「雪境先驱」的防御/回血按需求不计入 DPS',
      ...(moduleAtk
        ? [`模组「邀约」的攻击力 +${moduleAtk}% 按 atkPct 计入；文案前提是「风雪之眼」在场，模型按常驻处理`]
        : []),
      '卫戍特质「身前一格【谢拉格】【灵巧】干员叠层上限 +75%/+150%」不影响自身直伤，未建模',
    ],
  };
}

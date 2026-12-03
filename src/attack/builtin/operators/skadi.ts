import { genericKitMechanics } from './generic.ts';
import { mod, traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 斯卡蒂（char_263_skadi，近卫／剑圣，普通攻击物理，tier-3）。
 *
 * 证据等级：
 * - B：`character_table.char_263_skadi`
 *   - 天赋 1「深海掠食者」：编入队伍时所有【深海猎人】攻击力 +14%；自身即深海猎人 → 自身 +14%。
 *     团队光环部分忽略（需跨干员识别阵营），自身加成计入。
 *   - 天赋 2「迅捷出击」：再部署时间 -10s —— 生存类，忽略。
 *   - 卫戍特质（部署时【阿戈尔】层数 +4/+8）—— 叠层特质，忽略。
 * - B：`skill_table`
 *   - S1 `skcom_quickattack[3]`：窗口 35s，`atk 0.34` / `attack_speed 35`（generic 处理）。
 *   - S2 `skchr_skadi_2`（PASSIVE）：部署后 25 秒内攻击力 +120%（`atk 1.2` / `duration 25`）。
 *   - S3 `skchr_skadi_3`：41s，攻击力/防御力/生命上限 +100%（仅攻击计入，其余防御/生命忽略）。
 * - B：`battle_equip_table`
 *   - Y `uniequip_002_skadi`：固定 atk/hp 由 frame 加；overrideTrait「被击倒一次复活 + 攻速 30」
 *     仅在被击倒触发，木桩无被击倒事件 → 忽略，仅写 warning。
 *   - X `uniequip_003_skadi`：固定 atk/hp 由 frame 加；overrideTrait「攻击被阻挡的敌人时 攻击力×1.15」
 *     → 用条件 `damageMult 1.15（物理）` 表达，依赖 `ctx.blocking`（默认无 block 事件不触发）。
 *
 * 建模范围：自身常驻 atkPct 14；S2 部署 25s 内 atkPct 120；S3 技能中 atkPct 100；
 * S1 窗口由 generic 处理；X 模组条件物理 damageMult 1.15。
 */
export const skadi = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, moduleType, stage } = cfg;
  // 天赋「深海掠食者」自身攻击力 +14%（character_table 天赋 blackboard.atk = 0.14）。
  const selfAtkPct = 14;
  // S2 跃浪击：部署后 25 秒内攻击力 +120%（skill_table.skchr_skadi_2.blackboard.atk = 1.2）。
  const s2AtkPct = 120;
  const s2Window = 25;
  // S3 涌潮悲歌：技能持续 41 秒，攻击力 +100%（skill_table.skchr_skadi_3.blackboard.atk = 1.0）。
  const s3AtkPct = 100;
  // X 模组「攻击被阻挡的敌人时攻击力提升至 115%」→ 物理伤害乘区 1.15（依赖 blocking）。
  const moduleX = moduleType === 'X' && stage > 0;

  return {
    ...base,
    // S3 为主动持续技能，需要真正施放并进入技能窗口。
    ...(index === 3 ? { canCast: true } : {}),
    // S3 的 +100% 替换窗口加成；S1 的窗口 atkPct/aspd 由 generic 提供，需透传。
    activeModifiers: (casts): readonly Modifier[] =>
      index === 3 ? [mod('atkPct', s3AtkPct)] : (base.activeModifiers?.(casts) ?? []),
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      traitMod('atkPct', selfAtkPct, 'talent:skadi.hunt'),
      ...(index === 2 && ctx.at < s2Window ? [traitMod('atkPct', s2AtkPct, 'skill:skadi.s2')] : []),
      ...(moduleX && ctx.blocking
        ? [{ ...traitMod('damageMult', 1.15, 'module:skadi'), damageType: 'physical' as const }]
        : []),
    ],
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋「深海掠食者」自身攻击力 +14% 已计入；对其他【深海猎人】的队伍光环需跨干员阵营识别，未建模',
      '天赋「迅捷出击」再部署时间 -10s 与卫戍特质【阿戈尔】层数叠加为生存/叠层效果，未计入 DPS',
      'S2「跃浪击」按部署后 25 秒内攻击力 +120% 结算（未模拟再部署循环）',
      'S3「涌潮悲歌」攻击力 +100% 已计入；防御力与生命上限 +100% 为生存效果，忽略',
      moduleX
        ? 'X 模组「攻击被阻挡的敌人时攻击力 ×1.15」按 TraitContext.blocking 条件结算；默认木桩无 block 事件时不触发'
        : 'Y 模组「被击倒一次后复活 + 攻速 30」仅在被击倒时触发，木桩无被击倒事件，未计入',
    ],
  };
};
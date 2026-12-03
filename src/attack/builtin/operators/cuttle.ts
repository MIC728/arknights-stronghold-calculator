import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 安哲拉（char_218_cuttle，狙击／神射手）。
 *
 * 证据（B 级表）：
 * - 天赋「深海直觉」：编入队伍时所有【深海猎人】攻速 +6（E1）/+12（E2）。
 *   安哲拉自身是深海猎人，因此自吃；模组 Stg.2/3 把天赋改写为 +17/+20。
 * - `battle_equip_table.uniequip_002_cuttle`：固定 atk；X 模组特性
 *   「攻击越远的敌人伤害越高，最高 +15%（距离 1~4.5）」。
 * - S1「攻击力强化·γ型」：攻击力 +45%/+60%（窗口）。
 * - S2「阻滞射击战术」：攻击力 +160%/+190%（窗口），不攻击生命值低于 50% 的目标，
 *   命中后减速（控制）。
 *
 * 距离增伤需要目标与站位距离，单木桩没有距离信息，写入 warning；减速/限目标为控制与选敌规则。
 */
export const cuttle = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, talents } = cfg;
  const t = talents ?? {};
  const talentAspd = stage >= 3 ? 20 : stage === 2 ? 17 : t.attack_speed ?? 0;

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(talentAspd > 0 ? [traitMod('aspd', talentAspd, 'talent:cuttle')] : []),
    ],
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「深海直觉」按自身为深海猎人计入 +${talentAspd} 攻速；对队伍其他【深海猎人】的攻速光环未单独建模`,
      'X 模组「攻击越远伤害越高（最高 +15%）」依赖目标距离，单木桩无距离信息，未建模',
      index === 2
        ? 'S2「阻滞射击战术」不攻击生命值低于 50% 的目标：单木桩默认满血，不影响；减速为控制效果'
        : 'S1「攻击力强化」为常规攻击力窗口',
      '卫戍特质「每击倒敌人/我方干员使【阿戈尔】【助力】层数 +3/+6」为盟约叠层，不直接产生伤害',
    ],
  };
};

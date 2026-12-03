import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { AuraContext, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 波登可（char_258_podego，辅助／凝滞师）。
 *
 * 证据（B 级表）：
 * - 天赋「园丁」：在场时所有【辅助】干员攻击力 +5%（E1）/+9%（E2）。
 *   模组 Stg.2/3 追加攻击速度 +3/+5。
 * - `battle_equip_table.uniequip_002_podego`：固定 atk；
 *   隐藏天赋 `sp_recovery_per_sec = 0.2`（攻击范围内存在敌人时自然回技 +0.2/s）。
 * - S1「花香疗法」：攻击力 +20%/+30%，但普通攻击改为治疗友方单位（不产生伤害）。
 * - S2「孢子扩散」：立即投掷孢子群，持续 5 秒，每秒对范围内敌人造成攻击力
 *   `atk_scale`（0.50/0.60）的法术伤害；停顿/沉默为控制。
 *
 * 天赋是「所有辅助」光环，波登可自身是辅助，因此自吃；按全队辅助、无距离限制处理。
 */
export const podego = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, effects: e, talents } = cfg;
  const t = talents ?? {};
  const talentAtk = (t.atk ?? 0) * 100;
  const moduleAspd = stage >= 3 ? 5 : stage === 2 ? 3 : 0;
  const spRegen = stage > 0 ? 0.2 : 0;
  const fieldDuration = e.projectile_delay_time ?? 0;
  const fieldScale = e.atk_scale ?? 0;
  interface Field { end: number; next: number }
  const fields: Field[] = [];

  return {
    ...base,
    ...(index === 2 ? { canCast: true, instant: true } : {}),
    canAttack: (active) => (index === 1 && active ? false : base.canAttack(active)),
    auraModifiers: ({ profession }: AuraContext): readonly Modifier[] => {
      if (profession !== 'SUPPORT') return [];
      return [
        ...(talentAtk > 0 ? [traitMod('atkPct', talentAtk, 'talent:podego')] : []),
        ...(moduleAspd > 0 ? [traitMod('aspd', moduleAspd, 'module:podego')] : []),
      ];
    },
    spRecoveryPerSecond: () => spRegen,
    start(ctx) {
      base.start?.(ctx);
      if (index !== 2 || fieldDuration <= 0 || fieldScale <= 0) return;
      fields.push({ end: ctx.time + fieldDuration, next: ctx.time + 1 });
    },
    update(ctx) {
      for (let i = fields.length - 1; i >= 0; i -= 1) {
        const field = fields[i]!;
        while (field.next <= field.end + 1e-8 && ctx.time + 1e-8 >= field.next) {
          for (const target of ctx.targets) {
            ctx.attack(target, { type: 'arts', scale: fieldScale, tag: 'dot', modelId: 'podego.s2' });
          }
          field.next += 1;
        }
        if (ctx.time > field.end + 1e-8) fields.splice(i, 1);
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「园丁」按「所有辅助干员」光环处理（含自身），攻击力 +${talentAtk}%${moduleAspd ? `、攻速 +${moduleAspd}` : ''}；无距离限制`,
      'S1「花香疗法」把普通攻击改为治疗友方，不产生伤害，本模型在技能期间停止攻击；治疗量不计 DPS',
      'S2「孢子扩散」的停顿与失去特殊能力为控制效果，未计入 DPS；孢子群按单木桩每秒法术伤害结算',
      stage > 0
        ? 'X 模组「攻击范围内存在敌人时自然回技 +0.2/s」按木桩常驻在范围内计入'
        : '无模组时没有 +0.2/s 自然回技',
      '卫戍特质「售出时下回合额外获得资金」为非 DPS',
    ],
  };
};

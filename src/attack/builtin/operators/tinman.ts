import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 锡人（char_4151_tinman，特种／炼金师）。
 *
 * 证据（B 级表）：
 * - S1「老科利」：投掷炼金单元，`projectile_delay_time` 8s 内使落点周围地面敌人
 *   每秒受到攻击力 `atk_scale`（0.45/0.60）的法术伤害，并附带虚弱（减攻，非 DPS）。
 * - S2「大拉里」：炼金单元 12s 内每秒造成 `atk_scale`（0.65/0.80）法术伤害、
 *   友方每秒回复攻击力 20% 生命；可充能 2 次。
 * - 天赋 2「凋敝魂灵」（E2）：炼金单元范围内地面敌人受到的持续伤害提高 20%，
 *   模组 Stg.2/3 改写为 23%/25%。
 * - `battle_equip_table.uniequip_002_tinman`：固定 atk；模组隐藏天赋
 *   `sp_recovery_per_sec 0.1`（场上存在炼金单元时自然回技 +0.1/s）。
 *
 * 单木桩下炼金单元按持续伤害折算；治疗、虚弱与部署费用均不计 DPS。
 */
export const tinman = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, effects: e, talents } = cfg;
  const t = talents ?? {};
  const damageScale = stage >= 3 ? 1.25 : stage >= 2 ? 1.23 : t['skill@damage_scale'] ?? 1;
  const fieldDuration = e.projectile_delay_time ?? 0;
  const fieldScale = (e.atk_scale ?? 0) * damageScale;
  const fieldModel = index === 2 ? 'tinman.s2' : 'tinman.s1';
  const spRegen = stage > 0 ? 0.1 : 0;
  interface Field { end: number; next: number; modelId: string }
  const fields: Field[] = [];

  return {
    ...base,
    ...(index === 1 ? { canCast: true, instant: true } : {}),
    ...(index === 2 ? { canCast: true, instant: true, chargeCount: Math.max(1, Math.round(e.ct ?? 2)) } : {}),
    start(ctx) {
      base.start?.(ctx);
      if (fieldDuration <= 0 || fieldScale <= 0) return;
      fields.push({ end: ctx.time + fieldDuration, next: ctx.time + 1, modelId: fieldModel });
    },
    spRecoveryPerSecond: () => (spRegen > 0 && fields.length > 0 ? spRegen : 0),
    update(ctx) {
      for (let i = fields.length - 1; i >= 0; i -= 1) {
        const field = fields[i]!;
        while (field.next <= field.end + 1e-8 && ctx.time + 1e-8 >= field.next) {
          for (const target of ctx.targets) {
            ctx.attack(target, {
              type: 'arts', scale: fieldScale, tag: 'dot', modelId: field.modelId,
            });
          }
          field.next += 1;
        }
        if (ctx.time > field.end + 1e-8) fields.splice(i, 1);
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `炼金单元按每秒 1 跳持续伤害折算，天赋「凋敝魂灵」对持续伤害的 ×${damageScale} 已计入；多目标范围伤害按单木桩结算`,
      '炼金单元视为独立持续伤害，与锡人普攻并存；若客户端实际是「用投掷替换一次普攻」，本模型会略微高估普攻段',
      '炼金单元的虚弱（降低敌人攻击力）、部署费用回复与友方治疗均不影响自身 DPS，未建模',
      stage > 0
        ? 'X 模组「场上存在炼金单元时自然回技 +0.1/s」只在炼金单元持续期间计入；S1 为攻击回复，不吃该自然回技'
        : '无模组时没有炼金单元自然回技 +0.1/s',
      '天赋 1「在路上」只在【萨卡兹的无终奇语】生效，与 DPS 无关',
      '卫戍特质「获得时【投资人】层数 +4/+8」为盟约叠层，不直接产生伤害',
    ],
  };
};

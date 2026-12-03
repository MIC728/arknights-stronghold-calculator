import { ALWAYS, type TargetModifierDraft } from '../../../domain/target.ts';
import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 铸铁（char_333_sidero，近卫／术战者，攻击造成法术伤害，tier-2）。
 *
 * DPS 机制：
 * - **S2「破浪回神」攻击力 +60%/+80%**：`basic.atkPct` 走 generic 的窗口修饰器，
 *   攻击间隔不变，法术普攻照常；每秒回血为生存向。
 * - **Y 模组「漫游者的压舱石」特性改写**：`battle_equip_table.uniequip_002_sidero`
 *   的 `overrideTraitDataBundle` 给 `damage_scale = 1.1` ——「自身阻挡的敌人受到
 *   10% 的法术脆弱效果」。客户端字段是 `damage_scale`（乘法），用目标侧
 *   `artsDamageScale` 表达；无 block 事件时按「当前目标被自身阻挡」估算
 *   （与折桠 S2 的约定一致）。
 *
 * 非 DPS / 单木桩不满足：
 * - 天赋「佣兵之韧」需击杀 7 个敌人后才获得攻速 +15（模组 Stg.2/3 改写为
 *   击杀 6/5 个后 +20/+23）；单体木桩无法满足击杀条件，未计入；
 * - 天赋同时给「抵抗」（`one_minus_status_resistance` -0.5），为控制向；
 * - S1「生命回复·γ型」立即恢复最大生命 40%/50%，为生存向。
 *
 * 证据：`character_table.char_333_sidero`（baseAttackTime 1.25，天赋 `times` 7、
 * `attack_speed` 15）；`skill_table.skchr_sidero_2`（`atk` 0.6/0.8、
 * `hp_recovery_per_sec_by_max_hp_ratio` 0.06/0.07）；`battle_equip_table.uniequip_002_sidero`
 * （特性 `damage_scale` 1.1，Stg.2/3 天赋 `times` 6/5、`attack_speed` 20/23）。
 */
const MODULE_ARTS_DAMAGE_SCALE = 1.1;

export const sidero = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const moduleActive = cfg.moduleType === 'Y' && cfg.stage > 0;
  const blockedFragility: TargetModifierDraft = {
    k: 'artsDamageScale',
    v: MODULE_ARTS_DAMAGE_SCALE,
    name: 'sidero.module',
    src: 'module:sidero',
    uptime: ALWAYS,
  };
  return {
    ...base,
    targetModifiers: () => (moduleActive ? [blockedFragility] : []),
    warnings: () => [
      ...(base.warnings?.() ?? []),
      'S2「破浪回神」攻击力+60%/+80% 由 generic 窗口修饰器计入法术普攻；每秒回血为生存向，不计入 DPS',
      `Y 模组「自身阻挡的敌人受 10% 法术脆弱」按 targetModifiers 常驻当前目标近似（无 block 事件时视为被阻挡）；客户端字段为 damage_scale=${MODULE_ARTS_DAMAGE_SCALE}，按目标侧 artsDamageScale 乘法桶建模，与「脆弱」加法桶不同`,
      '天赋「佣兵之韧」需击杀 7 名敌人后获得攻速+15（模组 Stg.2/3 为击杀 6/5 名后 +20/+23），单体木桩不满足击杀条件，未计入；抵抗为控制向',
    ],
  };
};

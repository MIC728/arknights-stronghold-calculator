import { genericKitMechanics } from './generic.ts';
import { mod, strike, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 奥尔佳（char_4245_alga，近卫／教官，普通攻击物理，tier-3）。
 *
 * 证据等级：
 * - A（charpack `char_4245_alga.ab` + buff 模板）：
 *   - 特性 `alga_tr` = `AtkScaleUp { _atkScaleKey: atk_scale, _overwriteAtkScale: false }`，
 *     包在 `CheckBlocked(TARGET vs BUFF_OWNER) → IfNot` 里：**攻击自身未阻挡的敌人时**把攻击倍率乘 1.2。
 *     这是独立于 `atkPct` 的**攻击倍率乘区**（本模型直接乘进 `fire` 的 scale）。
 *   - 天赋 `alga[check_enemy]`（EVENT 2）：`CheckEnemyLevelMaskInRange` 命中精英/领袖时
 *     `CalculateBlackboardValueViaParams(input=alga[atk_up].atk, addParam=alga[check_enemy].atk)` →
 *     生成 `alga_buff`（`attributeType: ATK`）。即天赋攻击力 = `atk_up + check_enemy`，是**加法 atk%**。
 *     用户要求**默认吃满**（视为范围内有精英/领袖），因此常驻取 `5% + check_enemy`。
 * - B（`battle_equip_table.uniequip_002_alga`，X）：
 *   - `attributeBlackboard.atk/hp/def` 由 frame 加一次，模型不重复。
 *   - `overrideTraitDataBundle.atk_scale` 1.2→1.3（独立乘区随模组提高到 1.3）。
 *   - Stg.2 `addOrOverrideTalentDataBundle` 把 `alga[check_enemy].atk` 改成 8%，
 *     Stg.3 改成 10%（0 潜；Stg.1 不覆盖，仍是 5%）。
 * - B（`skill_table`）：
 *   - S1「交叉施压」`atk_scale` 1.25/1.45，连续攻击两次，攻击回复 4 SP（下一击强化）。
 *     客户端 `_waitForAttackEvent: 1` → 强力击。**阻回**由引擎的 `attackSkill` 票窗表达：
 *     触发后窗口 = `[本次出手, 下一次出手]` ≈ 一次攻击间隔，期间自然回技停止；`recoveryBlock`
 *     只作用于普通施法，对强力击无效，故模型不设置它。
 *   - S2「只为我的答案」15s 窗口 atk +40%/+50%，天赋效果提升至 `talent_scale` 倍（1.4/1.7）。
 *
 * 默认口径：单木桩无 block 事件 → 特性按未阻挡吃满 ×1.2/×1.3；天赋按范围内有精英/领袖吃满。
 * 忽略（warnings）：防御/生命/费用、停顿/嘲讽/攻击距离、团队光环只建模自身、卫戍特质。
 */
export const alga = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType } = cfg;
  const golden = cfg.golden === true;
  const moduleX = stage > 0 && moduleType === 'X';

  // 特性独立乘区：未阻挡 1.2；X 模组 1.3。默认木桩视为未阻挡 → 吃满。
  const traitScale = moduleX ? 1.3 : 1.2;
  // 天赋「先声夺人」：atk_up 5%（E2 常驻）+ check_enemy（精英/领袖在场，默认吃满）。
  // X 模组 Stg.2/3 把 check_enemy 提高到 8%/10%（0 潜）。
  const checkEnemyPct = moduleX ? (stage >= 3 ? 10 : stage === 2 ? 8 : 5) : 5;
  const talentPct = 5 + checkEnemyPct;
  // S2 天赋效果 ×talent_scale（R4 1.4 / R7 1.7）→ 窗口内额外 atkPct。
  const s2Scale = golden ? 1.7 : 1.4;
  const s2ExtraPct = talentPct * (s2Scale - 1);

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      // 天赋吃满：atk_up + check_enemy（默认精英/领袖在场）。
      traitMod('atkPct', talentPct, 'talent:alga'),
    ],
    // S2 期间天赋整体 ×talent_scale：在常驻 talentPct 之上补差量。
    activeModifiers: (casts: number): readonly Modifier[] => [
      ...(base.activeModifiers?.(casts) ?? []),
      ...(index === 2 ? [mod('atkPct', s2ExtraPct)] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 1 && active) {
        // 强力击：下次攻击 atk_scale（R4 1.25 / R7 1.45），连续两次；各乘特性独立乘区。
        const scale = (cfg.basicSkill?.atkScale ?? 1.45) * traitScale;
        strike(ctx, target, 'physical', scale, 'skill', false, 0, 'alga.s1');
        strike(ctx, target, 'physical', scale, 'skill', false, 0, 'alga.s1');
        return;
      }
      const scale = (active ? cfg.basicSkill?.atkScale ?? 1 : 1) * traitScale;
      strike(ctx, target, 'physical', scale, active ? 'skill' : 'attack', false, 0,
        active ? 'alga.s2' : 'attack.normal');
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `教官特性「攻击未阻挡的敌人攻击力提升至 ${(traitScale * 100).toFixed(0)}%」按单木桩未阻挡吃满，乘进攻击倍率；有 block 事件时不动态关闭`,
      `天赋「先声夺人」按范围内有精英/领袖吃满：自身 atk +${talentPct}%（atk_up 5% + check_enemy ${checkEnemyPct}%）${moduleX && stage >= 2 ? '；X 模组 Stg.2/3 已把 check_enemy 提高到 8%/10%' : ''}`,
      '团队光环（周围 8 格友方）未按队友建模，只计自身吃满；停顿/嘲讽/攻击距离为控制/仇恨，未计入',
      index === 2
        ? `S2「只为我的答案」天赋 ×${s2Scale}：窗口内额外 atkPct +${s2ExtraPct.toFixed(2)}（天赋 ${talentPct}%→${(talentPct + s2ExtraPct).toFixed(2)}%），叠加 kit 的 +50%`
        : 'S1「交叉施压」为强力击（客户端 _waitForAttackEvent=1）：阻回由引擎 attackSkill 票窗≈一次攻击间隔表达，recoveryBlock 对强力击无效故未设置',
      'S2 为普通窗口，窗口期间自然回技停止、结束后恢复；防御/生命加成、卫戍特质「获得乌萨斯呼吸器」不计入 DPS',
    ],
  };
};

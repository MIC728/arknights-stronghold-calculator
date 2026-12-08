import type { AuraContext, OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';

/**
 * 空弦（char_332_archet，狙击／速射手，6★）。
 *
 * 数据来源：
 * - `character_table.char_332_archet.talents`
 * - `skill_table.skchr_archet_1/2/3`（Rank4 = levels[3]，Rank7 = levels[6]）
 * - `battle_equip_table.uniequip_002/003/004_archet`
 *
 * 天赋 1「兰登战术」：**在场时所有【狙击】干员的攻击回复技能**每 `interval` 秒回复 1 点技力。
 *   E1 3 秒 / E2 2.5 秒；场上存在其他【狙击】时，空弦自身在 X 模组 Stg.2/3 下改为 2.0/1.8 秒。
 *   注意：`character_table` 把天赋 1（`sp=1`）与天赋 2「铁弦」（`sp=7`）合并进同一个
 *   `talents` 对象时 `sp` 键冲突，后写者胜 → `talents.sp` 是 7。每个光环来源独立发放 1 点技力。
 *
 * 天赋 2「铁弦」：Y 模组 Stg.2/3 部署立即回 5/9 点技力，护盾破裂回技依赖受击。
 *
 * 三个技能都是攻击回复：
 * - S1「箭矢·散逸」：下一击 `atk_scale`，并额外对主目标周围最多 3 名敌人造成 `atk_scale_2`。
 * - S2「箭矢·追猎」：瞬发，单体 5 连击（`times`），可充能 `cnt` 次；弹射减次未建模。
 * - S3「箭矢·暴风」：20 秒，攻击力 +`atk`%，攻击变为 `attack@times`(3) 连击，每次最多打
 *   `attack@max_target`(2) 个敌人。
 *
 * 模组固定攻速（`attributeBlackboard.attack_speed`）引擎的 frame 不负责，由 `traitModifiers` 注入：
 *   Y：Stg.1/2/3 属性攻速 +2/3/4，另有隐藏天赋「范围内有地面敌人时攻速+8」→ +10/11/12。
 *   A：+6/7/8。X：无攻速。X 模组 Stg.2/3 另改写天赋间隔（见上）。
 */
export function archetto({ index, effects: e, talents, moduleType, stage }: OperatorConfig): OperatorMechanics {
  const t = talents ?? {};
  const baseInterval = t.interval ?? 2.5;
  const moduleStage = Math.min(3, Math.max(0, stage));
  const xStage = moduleType === 'X' ? moduleStage : 0;
  const interval = xStage >= 2 ? (xStage >= 3 ? 2.2 : 2.3) : baseInterval;
  const selfInterval = xStage >= 2 ? (xStage >= 3 ? 1.8 : 2.0) : interval;
  // S2「箭矢·追猎」的 CastSkill 设 `_switchToState: 1` / `_allowSpRecoveryWhenAffecting: 0`；
  // 暂按 `Skill_2` 完整剪辑 1.3333333730697632s 计阻回（OnAttack 在 0.7s），待原生 GetDuration 确认。
  const S2_RECOVERY_BLOCK = 1.3333333730697632;

  const moduleAspd = moduleType === 'Y' && moduleStage > 0
    ? [2, 3, 4][moduleStage - 1]! + 8
    : moduleType === 'A' && moduleStage > 0
      ? [6, 7, 8][moduleStage - 1]!
      : 0;

  return {
    ...(index === 1 ? { attackSkill: true } : {}),
    ...(index === 2 ? { instant: true, chargeCount: e.cnt ?? 1, recoveryBlock: () => S2_RECOVERY_BLOCK } : {}),
    initialSp: moduleType === 'Y' && moduleStage >= 2 ? (moduleStage === 3 ? 9 : 5) : 0,
    activeModifiers: () => (index === 3 ? [mod('atkPct', (e.atk ?? 0) * 100)] : []),
    traitModifiers: () => (moduleAspd ? [traitMod('aspd', moduleAspd, 'module:archet')] : []),
    auraSpInterval: ({ profession, self, professionCount }: AuraContext) => {
      if (profession !== 'SNIPER') return 0;
      return self && (professionCount?.('SNIPER') ?? 1) > 1 ? selfInterval : interval;
    },
    canAttack: () => true,
    start(ctx) {
      // S2：立即发射，单体 times 连击（弹射到其他敌人时每次减 1 段，未建模）。
      if (index !== 2) return;
      const target = ctx.targets[0];
      if (target === undefined) return;
      const times = Math.max(1, Math.round(e.times ?? 5));
      for (let i = 0; i < times; i += 1) {
        strike(ctx, target, 'physical', e.atk_scale ?? 1, 'skill', false, 0, 'archet.s2');
      }
    },
    fire(ctx, active) {
      const targets = ctx.targets;
      const primary = targets[0];
      if (primary === undefined) return;
      if (index === 3 && active) {
        // S3：attack@times 连击，每次最多 attack@max_target 个敌人。
        const chosen = targets.slice(0, Math.max(1, Math.round(e['attack@max_target'] ?? 1)));
        const times = Math.max(1, Math.round(e['attack@times'] ?? 1));
        for (const target of chosen) {
          for (let i = 0; i < times; i += 1) {
            strike(ctx, target, 'physical', 1, 'skill', false, 0, 'archet.s3');
          }
        }
      } else if (index === 1 && active) {
        // S1：主目标 atk_scale，周围最多 show_max_target 名其他敌人吃 atk_scale_2。
        strike(ctx, primary, 'physical', e.atk_scale ?? 1, 'skill', false, 0, 'archet.s1');
        const extra = targets.filter((id) => id !== primary).slice(0, Math.round(e.show_max_target ?? 3));
        for (const target of extra) {
          strike(ctx, target, 'physical', e.atk_scale_2 ?? 1, 'skill', false, 0, 'archet.s1.splash');
        }
      } else {
        strike(ctx, primary, 'physical', 1, 'attack', false, 0, 'attack.normal');
      }
    },
    warnings: () => [
      '空弦天赋「铁弦」的部署护盾与破盾回 7 点技力依赖受击，未计入',
      moduleType === 'Y' ? 'Y 模组「范围内存在地面敌人时攻速+8」按木桩为地面敌人、始终生效估算' : '',
      index === 1 ? '箭矢·散逸的「周围其他敌人」按射程内其他目标近似，未用真实溅射半径' : '',
      index === 2 ? '箭矢·追猎按单体 5 连击结算；弹射到其他敌人时每次减少 1 段，未建模；阻回暂按 Skill_2 完整剪辑 1.3333s（待原生 GetDuration 确认）' : '',
      index === 3 ? '箭矢·暴风按单木桩 3 连击 ×1.0 结算；攻击距离+1 与多目标分配未单独建模' : '',
    ].filter(Boolean),
  };
}

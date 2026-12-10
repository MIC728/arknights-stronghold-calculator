import { genericKitMechanics } from './generic.ts';
import { mod, traitMod } from './helpers.ts';
import type {
  AuraContext, BattleActions, OperatorConfig, OperatorMechanics, TraitContext,
} from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 安洁莉娜（char_291_aglina，辅助／减速辅，6★，法术攻击，baseInterval 1.9）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - `character_table.talents[0]`「加速力场」：全场友方攻速 +7（E2 潜力 0；潜力 5 为 +8）。
 *   自身**不在**自己的攻击范围内 → 攻击范围内友方的额外 +0/3/5（X 模组 Stg1/2/Stg3）**不作用于自身**。
 * - `battle_equip_table.uniequip_003_aglina`（X）：
 *   - `attributeBlackboard.attack_speed` = 4/5/6（引擎 frame 不处理 → `traitMod` 注入）。
 *   - 隐藏天赋 `sp_recovery_per_sec = 0.2`（「攻击范围内存在敌人时技力自然恢复速度+0.2/秒」）。
 *     按木桩恒在范围内 → 100% 覆盖，`spRecoveryPerSecond: () => 0.2`（用户口径）。
 *   - `addOrOverrideTalentDataBundle` 把攻速天赋改写为「全场+7，自身攻击范围内额外+3/5」（Stg1 未改写）。
 * - `battle_equip_table.uniequip_002_aglina`（Y，默认）：固定 max_hp+90/110/120、atk+35/45/50，
 *   无攻速/无 SP；特性改为「攻击造成较长的停顿」（控制，忽略）。
 * - `battle_equip_table.uniequip_004_aglina`（A，集成战略限定）：固定 atk+35/51/65、攻速+5/6/7，
 *   天赋只在 ISW 内额外生效（失衡/浮空敌人 0.5s 40/60% 法术 + 浮空）→ 本模式不生效，warn。
 * - `talents[1]`「兼职工作」：技能未开启时全场友方每秒回血（生存，忽略）。
 * - 派遣师特性 `sluggish 0.8`（攻击停顿）：控制，忽略。
 * - 技能（kit basic 已带基础数值）：
 *   - S1「秘杖·速充模式」：窗口 atkPct 60/80（generic）。
 *   - S2「秘杖·微粒模式」：窗口内攻击间隔乘以 0.15，每次造成 atkScale 0.35/0.4 法术伤害。
 *   - S3「秘杖·反重力模式」：窗口 atkPct 90/105，`attack@max_target` 4/5；
 *     覆盖 `fire` 攻击最多 max_target 个目标（单木桩=1）。`attacksWhenInactive:false`。
 */
export const aglina = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // X 模组固定攻速（attributeBlackboard.attack_speed），frame 不处理 → 自行注入。
  const moduleAspd = moduleType === 'X' && stageN > 0
    ? [4, 5, 6][stageN - 1]!
    : moduleType === 'A' && stageN > 0
      ? [5, 6, 7][stageN - 1]!
      : 0;

  // 天赋 1「加速力场」自身常驻攻速（E2 潜力 0 = +7；优先用数据层传入的天赋黑板）。
  const talentSelfAspd = cfg.talents?.attack_speed ?? 7;
  // X 模组「攻击范围内友方额外攻速」：L1 未改写 → Stg1=0、Stg2 +3、Stg3 +5。
  const xRangeAspdBonus = moduleType === 'X' && stageN > 0 ? [0, 3, 5][stageN - 1]! : 0;
  // X 模组 SP 回复：攻击范围内存在敌人时 +0.2/秒（木桩恒在范围内 → 100% 覆盖）。
  const xSpPerSecond = moduleType === 'X' && stageN > 0 ? 0.2 : 0;

  // S3「attack@max_target」4/5：kit basic 不携带该值；用本技能档位的 atkPct 反推 R4/R7
  // （R4 atkPct=90 → 4，R7 atkPct=105 → 5）。不要用 golden，那是精英/等级而非技能等级。
  const s3MaxTarget = (cfg.basicSkill?.atkPct ?? 105) >= 100 ? 5 : 4;

  return {
    ...base,
    ...(xSpPerSecond ? { spRecoveryPerSecond: () => xSpPerSecond } : {}),
    traitModifiers: (ctx: TraitContext): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      traitMod('aspd', talentSelfAspd, 'talent:aglina'),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:aglina')] : []),
    ],
    // 天赋 1 的光环：给其他友方攻速，X 模组范围内额外 +0/3/5；自身不享受（self 直接跳过）。
    // 客户端 `aglina_t_1`（attributeType 7 / ASPD）：`maxStackCnt=1`、`independentCharacterSource=0`
    // → 多个安洁莉娜的同名光环只保留一份（见 `_scratch/ark-il2cpp/aglina-charpack.json`）。
    auraModifiers: ({ self, inRange }: AuraContext): readonly Modifier[] => {
      if (self) return [];
      return [{ ...traitMod('aspd', talentSelfAspd + (inRange ? xRangeAspdBonus : 0), 'aura:aglina'),
        group: 'talent:aglina' }];
    },
    activeModifiers: (casts: number): readonly Modifier[] => [
      ...(base.activeModifiers?.(casts) ?? []),
      ...(index === 2 ? [mod('intervalMult', cfg.effects.base_attack_time ?? 0.15)] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      // S3：攻击最多 max_target 个目标（单木桩=1）；其余技能由 generic 处理。
      if (index === 3 && active) {
        const chosen = ctx.targets.slice(0, s3MaxTarget);
        const type = cfg.basicSkill?.damageType ?? 'arts';
        const scale = cfg.basicSkill?.atkScale ?? 1;
        for (const target of chosen) {
          ctx.attack(target, { type, scale, tag: 'skill', additional: false, modelId: 'aglina.s3' });
        }
        return;
      }
      base.fire(ctx, active);
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋「兼职工作」（技能未开启时全场友方每秒回血）为生存效果，未计入 DPS',
      '派遣师特性「攻击造成停顿」为控制效果，未计入 DPS',
      `天赋「加速力场」自身按 +7 攻速计入；X 模组「攻击范围内友方额外攻速」Stg1 未改写（+0）/ Stg2 +3 / Stg3 +5，按 auraModifiers 提供给友方（自身不在自身范围内故不享受）`,
      '卫戍特质（叙拉古/奇迹 刷新叠层）为叠层效果，不产伤害，未计入 DPS',
      ...(moduleType === 'A'
        ? ['A 模组为集成战略限定：固定攻速已计入，天赋额外（浮空敌人 DOT / 浮空）仅 ISW 生效，本模式忽略']
        : []),
      ...(xSpPerSecond
        ? ['X 模组「攻击范围内存在敌人时技力+0.2/秒」按木桩恒在范围内 100% 覆盖计入']
        : []),
      ...(index === 3 ? ['S3「反重力模式」按最多 max_target 个目标结算（单木桩=1）；失重/范围扩大不改变单桩 DPS'] : []),
    ],
  };
};


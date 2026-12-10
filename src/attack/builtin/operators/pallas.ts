import { genericKitMechanics } from './generic.ts';
import { mod, traitMod } from './helpers.ts';
import type {
  BattleActions, OperatorConfig, OperatorMechanics, ParamSpec, TraitContext,
} from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/** S3「英勇的祝福」精力充沛目标：当前队伍的**地面位（MELEE）**干员下拉，默认自己。 */
export const PALLAS_PARAMS: readonly ParamSpec[] = [{
  key: 's3Target',
  label: 'S3 精力充沛目标',
  kind: 'member', groundOnly: true, default: 'self', skillIndex: 3,
  note: '仅当前队伍的地面干员；默认自己',
}];

/**
 * 帕拉斯（char_485_pallas，近卫／教官，6★，物理攻击，baseInterval 1.05）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - 教官特性（`character_table.trait.atk_scale 1.2`，A 级 `support_warrior_trait`）：
 *   `CheckBlocked(target by source) → IfNot → AtkScaleUp{atk_scale}`，即目标未被自身阻挡时
 *   **独立命中倍率** ×1.2（X 模组特性改写 1.3）。默认单木桩不被自身阻挡 → `fire` 里每段 `scale × traitScale`
 *   （不是 damageMult，减伤顺序不同）。
 * - 天赋 1「英雄的诞生」（精力充沛，同类取最高）：自身【米诺斯】hp>80% → atkPct +25（E2）。
 *     X 模组改写 hp>50% → Stg1 未改写（+25）/ Stg2 +27 / Stg3 +30。按阈值恒满足结算（warn）。
 * - 天赋 2「女神的振奋」：每次攻击回血（生存，忽略）。
 * - 模组：
 *     X（默认，`uniequip_002`）：固定 max_hp/atk 由 frame 加；特性 1.3；天赋 27/27/30、阈值 50%。
 *     Y（`uniequip_003`）：固定 atk 由 frame 加；`attack_speed +3/4/5`（frame 不处理 → traitMod 注入）；特性仍 1.2。
 * - 技能（basic 值已由 kit 提供）：
 *     S1「胜利的连击」：nextAttack atkScale 1.25/1.45，**连续攻击两次** → `fire` 发两段，各 `atkScale * traitScale`。
 *     S2「信念的长鞭」：窗口 atkPct 35/50（generic）；晕眩为控制，忽略。
 *     S3「英勇的祝福」：窗口 atkPct 55/70（generic），额外攻击 `attack@max_target` 3 个目标（单桩=1）；
 *       身前格位「精力充沛 +35/40 攻击力」：自身获得时与天赋 1 精力充沛**同类取最高，不相加**（见
 *       `pallas_s_3[peak]`：自身获得的 S3 peak 是独立 `pallas_s_3[peak][stop]`；精力充沛同类取最高）。
 *       防御 +20/25%、阻挡 +1 忽略。
 */
export const pallas = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType } = cfg;
  const stageN = Math.min(3, Math.max(0, stage));

  // 教官特性命中倍率：X 模组改写为 1.3，其余 1.2。
  const traitScale = moduleType === 'X' && stageN > 0 ? 1.3 : 1.2;

  // 天赋 1「英雄的诞生」自身 atkPct（精力充沛，阈值恒满足；potential=0，L1 未升级）。
  // 无模组 / Y：E2 +25；X：Stg1=25（未改写）/ Stg2=27 / Stg3=30。
  const talentPeak = moduleType === 'X' && stageN > 0 ? [25, 27, 30][stageN - 1]! : 25;

  // S3 精力充沛目标：队伍地面位成员 slotId（'self'/空 → 自身）。
  const selectedSlot = cfg.paramChoices?.s3Target;
  // S3 自身精力充沛（+35 R4 / +40 R7）；与天赋 1 同类取最高，不相加。
  // 自身获得 S3 peak 的条件：S3 生效且目标为自己（未选 / 'self' / 恰好是自己槽位）。
  const s3Peak = cfg.golden === false ? 35 : 40;
  const isSelfPeak = index === 3 &&
    (!selectedSlot || selectedSlot === 'self' || selectedSlot === cfg.slotId);
  /** 「精力充沛」同类取最高分组：天赋与 S3 都挂同一组，由 `mergeModifiers` 保留较高者。 */
  const VIGOROUS = 'vigorous';

  // Y 模组固定攻速（attributeBlackboard.attack_speed），frame 不处理 → 注入。
  const moduleAspd = moduleType === 'Y' && stageN > 0 ? [3, 4, 5][stageN - 1]! : 0;

  const s3MaxTarget = 3;

  return {
    ...base,
    ...(index === 3 ? { params: PALLAS_PARAMS } : {}),
    traitModifiers: (ctx: TraitContext): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      // 天赋 1「英雄的诞生」常驻值；与 S3 自身精力充沛同组，窗口内由 mergeModifiers 取最高。
      { ...traitMod('atkPct', talentPeak, 'talent:pallas'), group: VIGOROUS },
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:pallas.y')] : []),
    ],
    // S3 自身精力充沛：只在技能窗口内出现，同组取最高（窗口外只剩天赋）。
    activeModifiers: (casts): readonly Modifier[] => [
      ...(base.activeModifiers?.(casts) ?? []),
      ...(isSelfPeak
        ? [{ ...traitMod('atkPct', s3Peak, 'skill:pallas.s3'), group: VIGOROUS }]
        : []),
    ],
    // S3 选中队友时，把精力充沛（atkPct）作为窗口型鼓舞推给该成员（持续到技能结束）。
    cast(ctx: BattleActions) {
      if (index !== 3 || isSelfPeak || !selectedSlot) return;
      ctx.team?.buff(selectedSlot, 'atkPct', s3Peak, Math.max(0, ctx.windowEnd - ctx.time),
        'skill:pallas.s3', 0, VIGOROUS);
    },
    fire(ctx: BattleActions, active: boolean) {
      if (index === 1 && active) {
        // S1：连续攻击两次，每段 atkScale × 教官倍率。
        const target = ctx.targets[0];
        if (target === undefined) return;
        const scale = (cfg.basicSkill?.atkScale ?? 1) * traitScale;
        ctx.attack(target, { type: 'physical', scale, tag: 'skill', additional: false, modelId: 'pallas.s1' });
        ctx.attack(target, { type: 'physical', scale, tag: 'skill', additional: false, modelId: 'pallas.s1' });
        return;
      }
      if (index === 3 && active) {
        // S3：最多 max_target 个目标（单桩=1），每段 × 教官倍率。
        const chosen = ctx.targets.slice(0, s3MaxTarget);
        for (const target of chosen) {
          ctx.attack(target, { type: 'physical', scale: 1 * traitScale, tag: 'skill', additional: false, modelId: 'pallas.s3' });
        }
        return;
      }
      // 普攻 / S2 窗口：generic 发单段，但需乘教官倍率。
      const target = ctx.targets[0];
      if (target === undefined) return;
      const isSkill = active;
      const scale = (isSkill ? cfg.basicSkill?.atkScale ?? 1 : 1) * traitScale;
      ctx.attack(target, {
        type: cfg.basicAttack?.damageType ?? 'physical', scale,
        tag: isSkill ? 'skill' : 'attack', additional: false,
        modelId: isSkill ? `pallas.s${index}` : 'attack.normal',
      });
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '教官特性「攻击未阻挡的敌人时攻击力提升至 120%（X 模组 130%）」按单木桩未被自身阻挡结算（命中倍率 ×traitScale）；有 block 事件不动态关闭',
      '天赋「女神的振奋」（每次攻击为自身与身前一格回血）为生存效果，未计入 DPS',
      index === 2 ? 'S2「信念的长鞭」的晕眩为控制效果，未计入 DPS' : '',
      index === 3
        ? `S3「英勇的祝福」精力充沛（+${s3Peak}）目标=${isSelfPeak ? '自己' : `队伍成员 ${selectedSlot}`}；`
          + (isSelfPeak
            ? '与天赋 1 精力充沛同类取最高：天赋 +' + talentPeak + ' 与 S3 +' + s3Peak + ' 同组（vigorous），窗口内只保留较高者；'
            : '帕拉斯自身只保留天赋 1 精力充沛；')
          + '给队友按窗口型鼓舞写入（同组取最高）；hp>80% 假设已满足；防御 +/阻挡 + 忽略'
        : '',
      `天赋 1「英雄的诞生」精力充沛按阈值恒满足结算（atkPct +${talentPeak}）；实际低于阈值时失效`,
      'X 模组固定 max_hp/atk、Y 模组固定 atk 由 frame 加，不重复',
      '卫戍特质「使自身及身前一格盟约层数 +9/+18」为叠层特质，不计入 DPS',
    ].filter(Boolean),
  };
};


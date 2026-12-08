import { genericKitMechanics } from './generic.ts';
import { mod, traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 怒潮凛冬（char_1051_headb2，近卫/撼地者，6★，tier-5）。
 *
 * 数据来源（A 级优先）：
 * - `out/attack-cycle/batch-expanded/traces/headb2-s3.json`：
 *   `[uc]skills.9ad938.ab/-1263665048268030402`（`headb2_s3`，`MultiMeleeAttack`）
 *   `_timeMode: 1`（FROM_ANIMATION）、`_additionalTimes: 4`（共 5 段）、
 *   `_affectedBySlowDown: 0`、`_atkScaleKey: atk_scale`、`_attackType: 1`(NORMAL)、
 *   `_damageType: 1`(PHYSICAL)。`Skill_3` 动画 9.2333s，`OnAttack` 在
 *   1.10 / 2.80 / 4.43 / 6.07 / 7.77s —— 固定，不随攻速变化。
 * - `headb2_skill_judge`（同一 trace）：给自身挂 `headb2_t_2[student]`，
 *   对应天赋 2「万众巨潮」对【乌萨斯学生自治团】翻倍 → 自身按 +28%（E2 0 潜）。
 * - `operator-kits.json`：S1 已被解析为 `window`（atkPct 32/39、aspd 35/40）。
 *   S2 / S3 解析器判为 `unsupported`（S2 描述以「被动效果：」开头；S3 为逐段动画），
 *   因此本文件接管这两者。
 * - PRTS 补数值：S2 首次 atkPct 60/75、16s；第二次起翻倍且持续时间无限；
 *   S3 每段 atk_scale 190%/210%，每段额外 +30% 攻击力（叠满 5 段）。
 *
 * 纯输出口径：主目标单体。特性 50% 溅射、天赋 1 高台溅射、束缚/停顿、
 * 高台扩散均不影响单木桩伤害，写进 warnings。
 */

/** A 级：Skill_3 五个 OnAttack 相对施法开始的秒数（`_timeMode: FROM_ANIMATION`）。 */
const S3_HIT_TIMES = [1.10, 2.80, 4.43, 6.07, 7.77] as const;
const S3_HITS = S3_HIT_TIMES.length;
const S3_CLIP = 9.2333;
/** 每段命中后攻击力额外 +30%（叠加到下一段）。 */
const S3_RAMP_PCT = 30;
/** 天赋 2「万众巨潮」：E2 0 潜 14%，学生团翻倍 → 自身 +28%（潜 3 +18% 未接线）。 */
const TIDE_SELF_ATK_PCT = 28;

const headb2Warnings = (index: number, golden: boolean): string[] => {
  const common = [
    '特性「撼地者」的 50% 攻击力溅射只作用于主目标周围的其他敌人，单木桩（1 目标）不计',
    '天赋 1「汹涌怒火」：特性溅射物理伤害 +24%（E2；X 模组改写到 32%/40%），溅射到高台时再对周围地面敌人造成 24% 攻击力并附 0.5s 停顿；均只作用于多目标/高台，单木桩不计',
    '默认木桩无 block 事件；任何「对被阻挡敌人」的增伤（若客户端存在）不触发',
    '天赋 2「万众巨潮」按自身【乌萨斯学生自治团】翻倍 +28% 计入；对友方的 +14/28% 在 S3 连击期间未接线（S3 的自身加成已烘焙进每段倍率）',
    '卫戍特质【乌萨斯】【奇迹】每 10 层 +攻/技力回速属于盟约层数加成，由盟约系统处理，不在本模型内',
  ];
  if (index === 1) return [...common, 'S1「誓不低头」为窗口 atkPct 32%/39% + aspd 35/40，直接沿用 generic'];
  if (index === 2) return [...common,
    `S2「绝不罢休」首次 atkPct ${golden ? 75 : 60}% / 16s；第二次起翻倍（${golden ? 150 : 120}%）且持续时间无限`,
    'S2 由 `skill_table` 的 skillType=AUTO 判定为自动施放（自动触发由引擎处理）；防御力加成与「每个高台触发天赋 1 时获得技力」不影响纯输出，未计入'];
  return [...common,
    `S3「无可抵挡」为 5 段固定连击（${S3_HIT_TIMES.map((t) => t.toFixed(2)).join('/')}s，总 ${S3_CLIP}s，不随攻速变化）`,
    `每段 atk_scale ${golden ? 2.1 : 1.9}，攻击力 +${golden ? 80 : 65}%，每段额外 +${S3_RAMP_PCT}% 已计入`,
    'S3 首段不吃 +30%（客户端 `spell_times` 初值 -1，event 18 每次 +1 → 首段 0 层、第二段起 +30%）；叠层按 atkPct 加算，模型假定 `atkBucket=additive`',
    'attack-cadence 表对怒潮凛冬 S3 标记 matches=false；模型改用 A 级动画 OnAttack 偏移，未使用该行帧表',
    'S3 连击进行中禁止再次施放（`attackReady` 同时作为 canStart 门槛）；连击结束当帧首次普攻的时序为近似',
    'S3 的束缚、高台效果扩散与溅射属控制/多目标，单木桩不计'];
};

export function headb2(cfg: OperatorConfig): OperatorMechanics {
  const base = genericKitMechanics(cfg);
  const { index, golden } = cfg;
  const isGolden = golden === true;
  const s2AtkPct = isGolden ? 75 : 60;
  const s3AtkPct = isGolden ? 80 : 65;
  const s3HitScale = isGolden ? 2.1 : 1.9;
  let s2Casts = 0;
  let comboStart = Infinity;
  let hitIdx = 0;
  let attackReady = true;

  return {
    ...base,
    // S2/S3 解析器判为 unsupported，但两者都需要真正施放。
    canCast: index >= 2 ? true : base.canCast,
    // S3 是 9.23s 固定动画连击，施法瞬间进入，期间不能普攻、也不能再次施放。
    ...(index === 3 ? { instant: true, canStart: () => attackReady } : {}),
    canAttack: (active) => index === 3 ? attackReady : base.canAttack(active),
    // 天赋 2：S1/S2 技能窗口内对自身与友方 +28%。S3 烘焙进每段倍率，避免重复计算。
    auraModifiers: ({ active }) => index === 3
      ? []
      : active ? [traitMod('atkPct', TIDE_SELF_ATK_PCT, 'talent:headb2.tide')] : [],
    start(ctx) {
      base.start?.(ctx);
      if (index === 2) s2Casts += 1;
      if (index === 3) {
        comboStart = ctx.time;
        hitIdx = 0;
        attackReady = false;
      }
    },
    activeModifiers: (casts): readonly Modifier[] => {
      const mods: Modifier[] = [...(base.activeModifiers?.(casts) ?? [])];
      // S2：第一次 atkPct 75/60；第二次及以后翻倍。
      if (index === 2) mods.push(mod('atkPct', s2Casts >= 2 ? s2AtkPct * 2 : s2AtkPct));
      return mods;
    },
    skillExtend: (ctx) => {
      // S2：第二次及以后「持续时间无限」→ 把窗口拉长到整场（buildr 同款手法）。
      if (index === 2 && s2Casts >= 2) return 1e6;
      return base.skillExtend?.(ctx) ?? 0;
    },
    update(ctx, active, dt) {
      base.update?.(ctx, active, dt);
      if (index !== 3) return;
      while (hitIdx < S3_HITS && ctx.time + 1e-8 >= comboStart + S3_HIT_TIMES[hitIdx]!) {
        const target = ctx.targets[0];
        if (target !== undefined) {
          // 每段 = atk_scale × (1 + (技能atk% + 天赋2 + 段数×30%)/100)。
          // 即时技能期间 activeModifiers 不生效，故把百分比直接烘焙进倍率。
          const pct = s3AtkPct + TIDE_SELF_ATK_PCT + S3_RAMP_PCT * hitIdx;
          ctx.attack(target, {
            type: 'physical', scale: s3HitScale * (1 + pct / 100), tag: 'skill',
            additional: false, modelId: 'headb2.s3.hit',
          });
        }
        hitIdx += 1;
      }
      if (hitIdx >= S3_HITS && ctx.time + 1e-8 >= comboStart + S3_CLIP) attackReady = true;
    },
    warnings: () => [...(base.warnings?.() ?? []), ...headb2Warnings(index, isGolden)],
  };
}

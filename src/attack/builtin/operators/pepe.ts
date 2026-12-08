import { genericKitMechanics } from './generic.ts';
import { mod, traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 佩佩（char_4058_pepe，近卫/撼地者，6★，tier-5）。
 *
 * 数据来源：
 * - 特性「撼地者」：攻击使主目标周围其他敌人受 50% 攻击力群体物理伤害。
 *   单木桩无其他敌人 → 主目标只吃单体普攻（溅射不计，见 warnings）。
 * - 天赋 2「弥漫莲香」：在场时所有【近卫】攻击力 +16%（E2 0 潜；潜 3 +20%）。
 *   走 `auraModifiers`，`coversSupportRange` 对自身也为真，因此自身也享受。
 * - `operator-kits.json`：S1/S2/S3 的 `basic` 已被解析器识别，直接由 `genericKitMechanics` 处理：
 *   - S1「盖戳！」`nextAttack`：下次攻击 190%(R4)/230%(R7)。
 *   - S2「阻遏混乱锤」`window`：atkPct 55/70、aspd 50/70；每次使用后后续技能攻速额外 +25/30，最多 2 层。
 *   - S3「时光震荡」`window`：atkPct 150/180、intervalAdd +0.2；每次攻击后攻击力额外 +13/16%，最多 4 层。
 *
 * 本文件仅在 generic 之上补三处：天赋 2 光环、S2 跨次叠攻速、S3 每次攻击叠攻。
 * 模组固定属性由引擎 frame 处理；模组/天赋的 SP 与「技能强启」不影响纯输出。
 */

const GUARD = 'WARRIOR';
/** 天赋 2「弥漫莲香」：E2 0 潜 +16%（潜 3 +20% 未接线，见 warnings）。 */
const LOTUS_ATK_PCT = 16;
/** S2 每次使用后，后续技能攻速额外加成（R4 25 / R7 30），最多 2 层。 */
const S2_STACK_ASPD = (golden: boolean) => (golden ? 30 : 25);
const S2_MAX_STACKS = 2;
/** S3 每次攻击后攻击力额外加成（R4 13% / R7 16%），最多 4 层。 */
const S3_RAMP_PCT = (golden: boolean) => (golden ? 16 : 13);
const S3_MAX_STACKS = 4;

const pepeWarnings = (index: number, golden: boolean): string[] => {
  const common = [
    '特性「撼地者」的 50% 攻击力溅射只作用于主目标周围的其他敌人，单木桩不计',
    `天赋 2「弥漫莲香」按 E2 0 潜 +${LOTUS_ATK_PCT}% 计入（潜 3 +20% 因 potentials.json 无天赋覆盖未接线）`,
    '天赋 1「往昔传承」按击杀返还技力、HA XP 模组的 SP 改写、以及 S1「技能强启」清除异常状态均不影响纯输出，未建模',
    'X 模组「晴雨」特性「溅射范围≥3 个敌人时当次攻击力 115%」在单木桩（1 名）下不触发',
  ];
  if (index === 1) return [...common, 'S1「盖戳！」按下次攻击 190%/230% 建模；充能次数与清除异常状态不计入 DPS'];
  if (index === 2) return [...common,
    `S2「阻遏混乱锤」攻击力/攻速来自技能 blackboard；跨次施放攻速最多叠 ${S2_MAX_STACKS} 层（每层 ${S2_STACK_ASPD(golden)}；上限 cnt 初值未逐字段取证，C 级）`,
    'S2「随机攻击范围内目标」在单木桩下无差异；扩大后的攻击范围未建模'];
  return [...common,
    `S3「时光震荡」攻击间隔 +0.2s、攻击力 +150%/180%，每次攻击后额外 +${S3_RAMP_PCT(golden)}%（最多 ${S3_MAX_STACKS} 层）已计入`,
    'S3 首次攻击不吃叠层（攻击后才 +）；叠层按 atkPct 加算（客户端 `attack@atk` 走 MULTIPLIER）',
    'S3 的晕眩、溅射范围随攻击扩大（+0.25/次至 2.0）属于控制/多目标效果，单木桩不计'];
};

export function pepe(cfg: OperatorConfig): OperatorMechanics {
  const base = genericKitMechanics(cfg);
  const { index, golden } = cfg;
  const isGolden = golden === true;
  let s2Casts = 0;
  let s3Stacks = 0;

  return {
    ...base,
    /** 天赋 2「弥漫莲香」：所有【近卫】攻击力 +16%（含自身）。 */
    auraModifiers: ({ profession }) => profession === GUARD
      ? [traitMod('atkPct', LOTUS_ATK_PCT, 'talent:pepe.lotus')]
      : [],
    start(ctx) {
      base.start?.(ctx);
      if (index === 2) s2Casts += 1;
      if (index === 3) s3Stacks = 0;
    },
    activeModifiers: (casts): readonly Modifier[] => {
      const mods: Modifier[] = [...(base.activeModifiers?.(casts) ?? [])];
      // S2：每次使用后，后续开启技能的攻速额外 +C，最多 2 层。
      if (index === 2 && s2Casts > 1) {
        mods.push(mod('aspd', S2_STACK_ASPD(isGolden) * Math.min(S2_MAX_STACKS, s2Casts - 1)));
      }
      // S3：每次攻击后攻击力额外 +G%，最多 4 层。
      if (index === 3) mods.push(mod('atkPct', S3_RAMP_PCT(isGolden) * s3Stacks));
      return mods;
    },
    fire(ctx, active) {
      base.fire(ctx, active);
      // 叠层在该次攻击之后结算，只影响下一次攻击。
      if (index === 3 && active) s3Stacks = Math.min(S3_MAX_STACKS, s3Stacks + 1);
    },
    warnings: () => [...(base.warnings?.() ?? []), ...pepeWarnings(index, isGolden)],
  };
}

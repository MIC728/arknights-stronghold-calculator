import { mod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

const EPS = 1e-8;
const BASE_ATTACK_INTERVAL = 1.3;
const INIT_SCALE = 0.2;
const DELTA_SCALE = 0.15;
const S2_HIT_FRACTIONS = [10 / 39, 16 / 39] as const;

interface QueuedS2Shot {
  readonly at: number;
  readonly target: number;
  readonly castIndex: number | null;
}

/**
 * 至简（char_4054_malist，术师／驭械术师，普通攻击法术，tier-3）。
 *
 * 证据等级（A 级：`char_4054_malist.7f297d.ab`、`[uc]skills.9ad938.ab`、`buff_template_holder.a2bb13.ab`；
 * 数值表 B 级：`character_table`、`skill_table`、`battle_equip_table`）：
 * - 本体 `RangedAttack`（`-6027145717244080580`）与浮游单元 `MultiFunnelNormalAttack`
 *   `Funnel`（`4490310067924651580`）/`Funnel_s2`（`-2408162207599903286`）均为 `_attackType: 1`（NORMAL）、
 *   `_damageType: 2`（法术）；`AbstractBasicAttack::get_attackType` 未被覆写，
 *   `MultiFunnelNormalAttack::OnOutputAttackOrHeal` 为空实现（不触发攻击回技事件 22）。
 * - `malist_tr`（`overrideKey: "malist_funnel"`, `priority: 0`）与 `malist_s_2`（`priority: 1`）
 *   在事件 19（`OnCastOnTarget`）触发 `Funnel` / `Funnel_s2`；`malist_s_2` 事件 14 仅对 `Funnel_s2`
 *   乘算 `atk_scale`。`MultiFunnelTrait::SetNormalAtkScale` 在 `Funnel` 与 `Funnel_s2` 间共享
 *   `lastTarget` 与 `stack`（`0.2 + 0.15×层`，上限 `1.1 / 6`；Y 模组 `1.2 / 7`）。
 * - S2 `skchr_malist_2`：`MultiRangedAttack`（`-7100181449093169718`），`_animKey: "Skill_2"`
 *   （`1.3s`，`_timeMode: 0` `FROM_ATTACK_TIME`），`_additionalTimes: 1`、
 *   `_waitAttackEventForAllAttacks: 1`、`_castToFirstRoundTargetLocationsAtProjectileBirth: 0`，
 *   两段 `OnAttack` 位于 `10/30s` 与 `16/30s`（占比 `10/39`、`16/39`），每段各触发一次 `Funnel_s2`
 *   （单次 S2 共 2 本体 + 2 浮游单元）。
 * - `Skill_2` 动画时长等于基础攻击间隔 `1.3s`，省略 `recoveryBlock` 使引擎 `a.end === a.nextAttack`，
 *   避免帧取整导致 `a.nextAttack < a.end` 时误判 `active` 触发幻影二次 S2。
 * - 天赋「忽有所悟」（`malist_t_1`）：事件 14 无能力过滤，本体与浮游单元各自独立按
 *   `prob × atk_scale` 期望结算；5 潜（`requiredPotentialRank: 4`）`prob +0.05`；
 *   Y2 `0.30/0.35 × 1.55`、Y3 `0.30/0.35 × 1.60`。
 * - S0/S1/S2 20 fps 精确起手帧表已导入 `attack-cadence.json`（`hostOnly`，20→130、100→26、600→6）；
 *   S2 内部两段仍按 `10/39`、`16/39` 随攻速缩放。
 */
export function malist({
  index, stage, moduleType, effects: e, talents: t = {},
}: OperatorConfig): OperatorMechanics {
  const moduleOn = moduleType === 'Y' && stage > 0;
  const maxScale = moduleOn ? 1.2 : 1.1;
  const maxStack = moduleOn ? 7 : 6;
  const baseProb = t.prob ?? 0.25;
  const hasPot5 = baseProb >= 0.29;
  const crit = {
    probability: moduleOn && stage >= 2 ? (hasPot5 ? 0.35 : 0.3) : baseProb,
    multiplier: moduleOn && stage >= 3 ? 1.6 : moduleOn && stage === 2 ? 1.55 : (t.atk_scale ?? 1.5),
  };

  const queued: QueuedS2Shot[] = [];
  let lastTarget = -1;
  let stack = 0;

  const strike = (
    ctx: BattleActions,
    target: number,
    isS2: boolean,
    bodyTag: 'attack' | 'skill',
    castIndex?: number | null,
  ) => {
    if (ctx.hp(target) <= 0) return;
    if (target !== lastTarget) {
      lastTarget = target;
      stack = 0;
    }
    const skillScale = isS2 ? e.atk_scale! : 1;
    const funnelScale = Math.min(maxScale, INIT_SCALE + DELTA_SCALE * stack);
    ctx.attack(target, {
      type: 'arts',
      scale: skillScale,
      tag: bodyTag,
      additional: false,
      primaryAttack: true,
      castIndex,
      modelId: isS2 ? 'malist.s2' : 'malist.attack',
      expectation: { critical: crit },
    });
    if (ctx.hp(target) <= 0) return;
    stack = Math.min(maxStack, stack + 1);
    ctx.attack(target, {
      type: 'arts',
      scale: funnelScale * skillScale,
      tag: 'proc',
      additional: false,
      castIndex,
      modelId: isS2 ? 'malist.s2.funnel' : 'malist.funnel',
      expectation: { critical: crit },
    });
  };

  return {
    ...(index === 2 ? {
      attackSkill: true,
      chargeCount: Math.max(1, Math.round(e.ct ?? 1)),
    } : {}),
    activeModifiers: () => index === 1
      ? [mod('atkPct', e.atk! * 100), mod('aspd', e.attack_speed!)]
      : [],
    battleStart() {
      lastTarget = -1;
      stack = 0;
      queued.length = 0;
    },
    canAttack: () => true,
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 2 && active) {
        const speed = ctx.attackSpeed ?? 100;
        const action = BASE_ATTACK_INTERVAL * 100 / speed;
        const castIndex = ctx.castIndex ?? null;
        for (const fraction of S2_HIT_FRACTIONS) {
          queued.push({ target, at: ctx.time + action * fraction, castIndex });
        }
        queued.sort((a, b) => a.at - b.at);
        return;
      }
      strike(ctx, target, false, active ? 'skill' : 'attack');
    },
    update(ctx) {
      while (queued[0] && queued[0].at <= ctx.time + EPS) {
        const event = queued.shift()!;
        strike(ctx, event.target, true, 'skill', event.castIndex);
      }
    },
    warnings: () => [
      `浮游单元（Funnel / Funnel_s2）共享同目标连续命中叠层：${INIT_SCALE.toFixed(2)} + ${DELTA_SCALE.toFixed(2)}×层，上限 ${maxScale}（${maxStack} 层）；切换目标重置。`,
      '本体与浮游单元投射物均为 SimpleProjectile（速度 10 格/秒，无额外起飞/命中延迟），本模型忽略飞行时间并按攻击事件即时结算；S2 若首段击倒目标，次段沿用锁定目标跳过（未重选次目标）。',
      '浮游单元按客户端 A 级 _attackType: 1（NORMAL）设为 additional: false（tag: proc，不触发攻击回技），与荒芜拉普兰德常态狼（additional: true）的旧约定不同。',
      `天赋「忽有所悟」按期望结算（本体与浮游单元独立判定）：${(crit.probability * 100).toFixed(0)}% 概率攻击力 ×${crit.multiplier}（增量并入对应来源）。`,
      'S0/S1/S2 20 fps 精确起手帧表已导入 attack-cadence.json（hostOnly，20→130、100→26、600→6）；S2 内部两段仍按 10/39、16/39 随攻速缩放。',
      ...(moduleOn ? ['Y 模组「“新家园”」固定生命上限 +60/85/100 为生存属性忽略；固定攻击力 +20/25/30 已由基础面板计入。'] : []),
      ...(index === 2 ? ['S2「神工意匠」单次施放计入 2 次本体 + 2 次浮游单元及充能次数；卫戍特质「购买价格为 1」为非 DPS。'] : ['卫戍特质「购买价格为 1」为非 DPS。']),
    ],
  };
}

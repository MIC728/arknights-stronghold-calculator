import { ALWAYS, type TargetModifierDraft } from '../../../domain/target.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { strike, traitMod } from './helpers.ts';

/**
 * 塞雷娅（char_202_demkni，重装／守护者，6★）。
 *
 * 数据来源：
 * - `character_table.char_202_demkni`：普攻物理、攻击间隔 1.2s、阻挡 3；天赋 1「莱茵充能护服」
 *   （E1 解锁，E2 0 潜：每 `interval` 20s 叠 1 层，最多 `max_stack_cnt` 5 层，每层攻击力 +`atk`
 *   0.05、防御 +`def` 0.04）；天赋 2「精神回复」（E2：每次治疗额外回 1 技力）。
 * - `skill_table.skchr_demkni_1/2/3`（Rank4 = levels[3]，Rank7 = levels[6]）。
 * - `battle_equip_table.uniequip_002/003_demkni`：只有 `attributeBlackboard` 的
 *   max_hp/atk/def 平属性，没有 `addOrOverrideTalentDataBundle` / `overrideTraitDataBundle`。
 *
 * 技能：
 * - **S1「急救」**（瞬发）：下一次攻击治疗低血量友军，**不造成伤害**（普攻照常）。
 * - **S2「药物配置」**（瞬发）：治疗范围内所有友军，**不造成伤害**（普攻照常）。
 * - **S3「钙质化」**（持续 16s／22s）：**停止攻击**，每秒治疗友军，并让附近敌人
 *   「受到的法术伤害 +`fake.b`」（R4 30%／R7 40%）、移动速度降低。
 *
 * S3 的易伤到底是什么（A 级证据，`battle/prefabs/[uc]skills.ab`）：
 *   buffKey `demkni_s_3` → `templateKey: "damage_scale[mag]"` →
 *   `Torappu.Battle.Action.Nodes+DamageScale`（event 10 = 受击侧，`_damageMask: MAGICAL`，
 *   `_isOneMinus: false`，`_isStackable: false`，`maxStackCnt: 1`），值取
 *   `demkni_s_3.damage_scale`（1.3/1.4）。
 *   所以它不是 `fragile` 状态（整个模板库没有 fragile/fragil 模板），而是**目标侧 magical
 *   damage_scale（倍率）**；`damage_scale = 1 + fake.b`（全 10 级一一对应）。引擎里必须用
 *   以 `artsDamageScale` 表示，与结算出的等效法术脆弱倍率独立相乘。
 *   这样它和队友的「法术脆弱」是相乘而不是被合并/取最高。
 *
 * 按需求与引擎口径：
 * - 天赋 2 的回技力忽略（不影响直伤）。
 * - 天赋 1 的「停留场上叠攻」按 `ctx.at` 纯函数建模为 `atkPct`（每层 +5%，最多 5 层）。
 * - S3 不攻击，份易伤不记在她自己的 `byModel`，而体现在打同一目标的队友伤害上。
 * - 三个模组都只有平属性加成（引擎已在 `frame.atk` 里加），对 DPS 无额外机制 → 模型复用。
 */
export function demkni({ index, effects: e, talents }: OperatorConfig): OperatorMechanics {
  // 天赋 1「莱茵充能护服」：每 interval 秒叠 1 层（最多 max_stack_cnt），每层攻击力 +atk。
  // blackboard 是比例（0.05），atkPct 用百分点（5）。
  const talentAtk = (talents?.atk ?? 0.05) * 100;
  const stackInterval = talents?.interval ?? 20;
  const maxStacks = talents?.max_stack_cnt ?? 5;

  // S3「钙质化」目标侧法术伤害倍率：客户端 buffKey `demkni_s_3`、模板 `damage_scale[mag]`。
  // 取 `demkni_s_3.damage_scale`（1.3/1.4，本身就是「1+增伤」的倍率）；兜底用 `1 + fake.b`。
  const artsDamageScale: TargetModifierDraft = {
    k: 'artsDamageScale',
    v: e['demkni_s_3.damage_scale'] ?? (1 + (e['fake.b'] ?? 0.3)),
    name: 'demkni_s_3',
    src: 'skill:demkni.s3',
    uptime: ALWAYS,
  };

  return {
    // S1/S2 是瞬发技能（客户端仍进入技能状态机）；S3 是有持续时间的窗口技能。
    ...(index < 3 ? { instant: true } : {}),
    // S3 停止攻击；S1/S2 不停止普攻。
    canAttack: (active) => !(index === 3 && active),
    fire(ctx: BattleActions, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 3 && active) return;
      strike(ctx, target, 'physical', 1, 'attack', false, 0, 'attack.normal');
    },
    // S3 期间对所有目标挂目标侧法术伤害倍率（受击侧 DamageScale）。与初雪/银灰的 targetModifiers 同一机制，
    // `artsDamageScale` 以倍率表示。
    targetModifiers: ({ active }) => (index === 3 && active ? [artsDamageScale] : []),
    // 天赋 1：停留场上按时间叠攻（`traitModifiers` 会被重复/乱序调用，必须写成 t 的纯函数）。
    traitModifiers: ({ at }) => {
      const stacks = Math.min(maxStacks, Math.floor(at / stackInterval + 1e-9));
      return stacks > 0 ? [traitMod('atkPct', stacks * talentAtk, 'talent:demkni')] : [];
    },
    warnings: () => [
      'S1「急救」/S2「药物配置」是治疗技能，不造成伤害；其治疗量不计入 DPS（普攻照常物理）',
      '天赋 2「精神回复」的「每次治疗额外回 1 技力」按需求忽略（不影响直伤）',
      '天赋 1「莱茵充能护服」按 atkPct 每层 +5%、最多 5 层建模；首层按 20s 起算，客户端的初始层数与乘区归属未逐字段核实（B 级推断）',
      `S3「钙质化」的易伤是客户端 damage_scale[mag]（buffKey demkni_s_3，倍率 ${artsDamageScale.v.toFixed(2)}），按目标侧 artsDamageScale 乘法桶建模；不是 fragile/脆弱，与队友的「法术脆弱」相乘而非合并`,
      'S3 的「附近敌人」按单木桩当前目标近似；敌人离开/进入范围、以及每秒治疗量未建模',
      '模组 uniequip_002/003 只有 max_hp/atk/def 平属性（引擎已加进面板），无天赋/特性改写，三个模组模型复用',
    ],
  };
}

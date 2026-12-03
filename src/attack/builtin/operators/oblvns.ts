import type { DamageType } from '../../../domain/damage.ts';
import type { Modifier } from '../../../domain/modifier.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { traitMod } from './helpers.ts';

/**
 * 丰川祥子（char_4182_oblvns，近卫/领主，持续攻击型）。
 *
 * 她是**外援**：外援按设计不进入正式赛程的棋子池，等阶由玩家选 5 或 6 档，
 * 户口由使用方指定（本模型按「协防干员」）。所以不要用「不在 `charShopChessDatas`」
 * 推断她不该建模——外援本来就不在池里。
 *
 * 简化口径（用户指定，优先于逐帧仿真）：
 * - **发射即命中**，不建音符队列、不算飞行时间。
 * - **颂乐音符穿透按满层 100% 覆盖**，不按存活音符数动态计算。
 * - S1 **每 4 SP 释放一次**（每层 4 SP、可存 2 层）。
 * - S2 每次攻击**两枚音符都算**。
 *
 * 其余按 A 级证据：
 * - 所有攻击层 `_useCachedAtkOnly: 1`，`_attackType: 1`，`_damageType` 1 = 物理 / 2 = 法术；
 *   投射物无弱点转换节点 → **不走弱点伤害**。
 * - `character_table.traits[0].blackboard`：`atk_scale: 0.8`（领主未阻挡远程降攻）。
 * - 天赋1 颂乐音符：`def_penetrate_ratio` / `magic_resist_penetrate_ratio` / `max_cnt`。
 * - 天赋2 毋畏遗忘：`cnt` = 每次伤害加的 Fever，`attack_speed` = 范围内攻速。
 * - 模组 `uniequip_002_oblvns` 2/3 档改写颂乐音符为 4%/2%、5%/2.5%，上限 12。
 * - S1 八段 `atk_scale`…`atk_scale_8`；S2 `attack@atk` / `attack@attack_speed`；S3 `attack@atk_scale`。
 */

/** Fever 计量阈值（charpack 不可见，按用户口径）。 */
const FEVER_THRESHOLD = 450;
/** Fever 条时长（客户端只有 `fever_duration` 这个 key，没有具体数值；按用户口径 20 秒）。 */
const FEVER_SECONDS = 20;

export function oblvns({ index, stage, moduleType, effects: e, talents }: OperatorConfig): OperatorMechanics {
  const t = talents ?? {};
  const moduleStage = Math.min(3, Math.max(0, stage));
  // 颂乐音符：满层穿透 = 层数上限 × 每层百分比（模组 2/3 档改写，见 addOrOverrideTalentDataBundle）。
  const penCap = moduleStage >= 2 ? 12 : (t.max_cnt ?? 10);
  const penPerPhys = moduleStage >= 3 ? 0.05 : moduleStage >= 2 ? 0.04 : (t.def_penetrate_ratio ?? 0);
  const penPerArts = moduleStage >= 3 ? 0.025 : moduleStage >= 2 ? 0.02 : (t.magic_resist_penetrate_ratio ?? 0);
  /** 满层穿透（百分比 0-100），命中时恒定生效。 */
  const penPct = { phys: penCap * penPerPhys * 100, arts: penCap * penPerArts * 100 };
  /** 每次伤害给 Fever 的加值；E1/E2 才启用。 */
  const feverAdd = t.enable ? (t.cnt ?? 0) : 0;
  /** 天赋 2「毋畏遗忘」：攻击范围内干员攻击速度 +N（E2 = 12）。 */
  const talentAspd = t.attack_speed ?? 0;
  /** 模组 `uniequip_002_oblvns` 的固定攻速（attributeBlackboard.attack_speed 5/6/7，引擎 frame 不处理）。 */
  const moduleAspd = moduleType === 'Y' && moduleStage > 0 ? [5, 6, 7][moduleStage - 1]! : 0;
  /** 领主特质：未阻挡时远程攻击力 ×0.8。 */
  const RANGED_PENALTY = 0.8;

  const s2AtkPct = (e['attack@atk'] ?? 0) * 100;
  const s2Aspd = e['attack@attack_speed'] ?? 0;
  /** 音色：0 = 钢琴（物理、初始），1 = 风琴（法术、攻速）。 */
  const organ = e.oblvns_organ === 1;
  const s1Scales = ['atk_scale', 'atk_scale_2', 'atk_scale_3', 'atk_scale_4',
    'atk_scale_5', 'atk_scale_6', 'atk_scale_7', 'atk_scale_8'].map((k) => e[k] ?? 0);
  const s3Scale = e['attack@atk_scale'] ?? 1;

  let blockingNow = false;
  let gauge = 0;
  /** Fever 条是否已满，等待下一次释放技能来开启 Fever 条。 */
  let feverReady = false;
  /** 本次施法要把 Fever 时长并入技能窗口的秒数。 */
  let pendingExtend = 0;
  let feverUntil = -Infinity;
  const inFever = (at: number) => at < feverUntil;

  /**
   * 发射即命中。`skillNote` = 这枚音符由技能产生（S1 释放 / S2 音色 / S3 窗口），
   * 模组 2 档起技能音符取消远程惩罚；技能外的常态平 A 仍吃 0.8。
   */
  const strike = (ctx: BattleActions, skillNote: boolean, type: DamageType, scale: number, modelId: string) => {
    const target = ctx.targets[0];
    if (target === undefined) return;
    const penalty = (stage >= 2 && skillNote) || blockingNow ? 1 : RANGED_PENALTY;
    ctx.attack(target, {
      type, scale: scale * penalty, tag: 'attack', additional: false, modelId, penPct,
    });
    if (feverAdd > 0 && !inFever(ctx.time) && !feverReady) {
      gauge += feverAdd;
      if (gauge >= FEVER_THRESHOLD) feverReady = true;
    }
  };

  return {
    canAttack: () => true,
    /** S1：只靠被动蓄能自动释放，不让引擎按窗口施放。 */
    ...(index === 1 ? { canCast: false, instant: true, chargeCount: 2 } : {}),
    /** S2：常驻音色切换，不是持续时间窗口。 */
    ...(index === 2 ? { canCast: false, instant: true } : {}),
    /** 天赋 2「毋畏遗忘」：范围内干员攻击速度 +N。范围效果按「对全员生效」处理。 */
    auraModifiers: () => (talentAspd
      ? [traitMod('aspd', talentAspd, 'talent:oblvns')]
      : []),
    traitModifiers: ({ blocking, enemyCount }): readonly Modifier[] => {
      // `fire` 拿不到阻挡状态，由这里带进来。
      blockingNow = blocking;
      const mods: Modifier[] = [];
      // 模组固定攻速（attributeBlackboard）。
      if (moduleAspd) mods.push(traitMod('aspd', moduleAspd, 'module:oblvns'));
      // 模组特性：攻击范围内存在 ≥2 名敌人时自身攻速 +12（单木桩为 1，不触发）。
      if (moduleStage > 0 && (enemyCount ?? 1) >= 2) mods.push(traitMod('aspd', 12, 'module:oblvns.enemies'));
      if (index === 2) {
        if (organ) mods.push(traitMod('aspd', s2Aspd, 'skill:oblvns.s2.organ'));
        else mods.push(traitMod('atkPct', s2AtkPct, 'skill:oblvns.s2.piano'));
      }
      return mods;
    },
    /**
     * Fever：满条后**下一次释放有持续时间的技能**进入 20 秒 Fever。
     * PRTS：Fever 期间技能持续开启（不耗技力），这 20 秒计入技能时长
     * （进入 Fever 前正在释放的持续类技能暂停计时，直至 Fever 结束）→ 技能窗口延长 20 秒。
     */
    start(ctx) {
      if (!feverReady) return;
      feverReady = false;
      gauge = 0;
      feverUntil = ctx.time + FEVER_SECONDS;
      pendingExtend = FEVER_SECONDS;
    },
    skillExtend: () => {
      const extend = pendingExtend;
      pendingExtend = 0;
      return extend;
    },
    update(ctx, active) {
      // S1：每满一层（`spCost` 4 SP）就释放一次；`chargeCount: 2` 只允许存两层。
      if (index === 1 && !active && ctx.sp + 1e-8 >= ctx.cost) {
        ctx.cast();
        for (const scale of s1Scales) strike(ctx, true, 'arts', scale, 'oblvns.s1.note');
      }
    },
    fire(ctx, active) {
      if (index === 3 && active) {
        // S3：每次出手 2 物理 + 2 法术，各自倍率 `attack@atk_scale`。
        strike(ctx, true, 'physical', s3Scale, 'oblvns.s3.phys');
        strike(ctx, true, 'physical', s3Scale, 'oblvns.s3.phys');
        strike(ctx, true, 'arts', s3Scale, 'oblvns.s3.arts');
        strike(ctx, true, 'arts', s3Scale, 'oblvns.s3.arts');
        return;
      }
      if (index === 2) {
        // S2：钢琴两枚物理 / 风琴两枚法术，两枚都算。
        const type: DamageType = organ ? 'arts' : 'physical';
        strike(ctx, true, type, 1, 'oblvns.s2.note');
        strike(ctx, true, type, 1, 'oblvns.s2.note');
        return;
      }
      strike(ctx, false, 'physical', 1, 'oblvns.attack');
    },
    warnings: () => {
      const common = [
        '丰川祥子是外援：外援按设计不进正式赛程棋子池，等阶可选 5 或 6 档，户口按协防干员处理。本模型按 6 阶（E2 Lv.1 / Lv.60、模组 Stg.3）取值',
        `颂乐音符穿透按满层覆盖（当前 ${penCap} 层 → 物穿 ${penPct.phys.toFixed(0)}% / 法穿 ${penPct.arts.toFixed(0)}%），不按存活音符数动态计算`,
        '音符按「发射即命中」建模，不模拟飞行时间、飞行路线与「飘出范围 1 秒后消失」',
        '协防干员（emptyShip）不提供实际盟约加成，只是户口 tag',
        'Fever：阈值 450 / 20 秒为 PRTS 口径（charpack 只有 Fever 累加，没有阈值与时长）；满条后下一次释放有持续时间的技能，该技能窗口 +20 秒（Fever 期间即技能时间）。S1 在 Fever 期间的连续触发、S2 切换类排除、Fever 值全队共享未建模',
        '模组固定攻速（Stg.1/2/3 = +5/6/7）已计入；模组特性「攻击范围内 ≥2 名敌人时攻速 +12」在单木桩（1 名）下不触发',
        '天赋 2「攻击范围内干员攻速 +N」按「对全员生效」计入（含自身）',
      ];
      if (index === 1) return [...common,
        `S1 每满一层（${e.__cost ?? 4} SP）释放一次，八段倍率依次 ${s1Scales.map((s) => `${(s * 100).toFixed(0)}%`).join(' / ')}`,
        'S1 满充能自动释放不启动 Fever；Fever 期间由 Fever 技能逻辑续放的链路未建模',
      ];
      if (index === 2) return [...common,
        `S2 默认常驻钢琴（攻击力 +${s2AtkPct.toFixed(0)}%、物理音符）；风琴（攻速 +${s2Aspd}、法术音符）需 effects.oblvns_organ = 1，UI 未接线`,
        'S2 切换消耗 5 SP 与「只在 Fever 满/在 Fever 期间才切换」的门控未建模',
      ];
      if (index === 3) return [...common,
        `S3 每次出手 2 物理 + 2 法术，各按攻击力 ${(s3Scale * 100).toFixed(0)}%`,
        'S3「物理组追法抗最高 / 法术组追防御最高」在客户端 selector 里没有排序字段，单木桩下无差异',
        'S3 技能内攻击范围扩大到 rangeId 3-21 未建模',
        'S3 的 Fever 免死与延迟退场属生存效果，纯 DPS 木桩不计',
      ];
      return common;
    },
  };
}

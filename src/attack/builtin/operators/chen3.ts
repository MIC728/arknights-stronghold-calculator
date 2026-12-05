import attackFrameData from '../../../data/json/chen3-attack-frames.json' with { type: 'json' };
import type { DamageType } from '../../../domain/damage.ts';
import type { Modifier } from '../../../domain/modifier.ts';
import type { AttackFrameProfile } from '../../../timing/attack-frame-schedule.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec, Strike } from './types.ts';
import { mod, traitMod } from './helpers.ts';

const EPS = 1e-8;
const ATTACK_FRAME_PROFILE = attackFrameData as unknown as AttackFrameProfile;

const projectileParam = {
  key: 'chen3_projectile_damage',
  label: 'S3 剑气伤害基值',
  min: 0,
  max: 300_000,
  default: 0,
  input: 'number',
  skillIndex: 3,
  note: '每次开技能的单次基值，上限 30 万；低于攻击力×5.3/5.5 时按保底，填 0 也按保底。仍结算弱点和减伤。',
} as const satisfies ParamSpec;

export const CHEN3_PARAMS = [projectileParam] as const;

/**
 * 赤刃明霄陈（char_1050_chen3，近卫/术战者，攻击造成法术伤害）。
 *
 * 她是卫戍的**外援**：正式赛程的 `charShopChessDatas` 里没有她，只出现在
 * `activity_table.AUTOCHESS.act3autochess.V3_1.trainingData.charShopChessDatas`。
 * 所以她的「卫戍特质」不是 `<战斗中>` 的 `char_attribute_mul`，而是训练场棋子卡上的
 * 普通文本「攻击力和生命值+30%／+60%」——不参与战前乘算，只记录在 traits 里。
 *
 * 数据来源（A 级优先）：
 * - charpack `char_1050_chen3.ab`：`chen3_t1` buff（ATK MULTIPLIER + 攻速属性项）
 *   与 `common_weak_damage`（event 14 → `WeakDamage`）→ 弱点伤害是**天赋**给的，
 *   不是装备给的，所以每段伤害都要显式声明 `weakness`。
 * - `buff_template_holder.ab`：`common_weak_damage_buff` 的 event 14 先检查目标有没有
 *   `common_weak_damage_flag`（固定弱点），没有才比较理论物理/法术。
 * - `skill_table.skchr_chen3_1/2/3`（Rank4 = levels[3]，Rank7 = levels[6]）
 * - `DamageViaCurHpRatio`：S3 剑气的弱点和减伤在基值之后处理，计算器的基值由用户填写。
 *
 * 天赋1「形意洞照」（精英 1 → 精英 2）：
 *   攻击力 +8%/+13%（`atk`），攻击速度 +8/+13（`attack_speed`），攻击变为弱点伤害。
 *   攻击力进 `atkPct` 加法桶；攻速走 `aspd`。
 * 天赋2「寒暑觉知」：自疗与闪避，纯输出木桩不计。
 *
 * X 模组「记忆残页」：未阻挡敌人时攻速 +8。是否阻挡由 `TraitContext.blocking` 给出；
 * 木桩默认不阻挡，所以 +8 生效。没有显式 block 事件时该假设写进 warnings。
 *
 * 三个技能的模型范围见各分支注释与 `warnings()`。
 */
export function chen3({ index, stage, moduleType, effects: e, talents, golden }: OperatorConfig): OperatorMechanics {
  const t = talents ?? {};
  const talentAtk = (t.atk ?? 0) * 100;
  const talentAspd = t.attack_speed ?? 0;
  // 模组固定攻速只在精锐档生效（stage 是模组档位，不是精英化等级）。
  const moduleAspd = moduleType === 'X' && stage > 0 ? 8 : 0;

  /** 弱点伤害：形意洞照让火陈的全部伤害都走弱点选型。 */
  const weak = (ctx: BattleActions, target: number, type: DamageType, scale: number, tag: 'attack' | 'skill' | 'dot',
    modelId: string, extra: Pick<Strike, 'flat' | 'castIndex'> = {}) =>
    ctx.attack(target, { type, scale, tag, additional: false, modelId, weakness: true, ...extra });

  // S2MultiMeleeAttack 用 times=10 和 _triggerDelta=0.4，落地后才开始 6 秒阻回与加攻。
  const s2Interval = 0.4;
  const s2Slashes = 10;
  const s2SlashDuration = s2Interval * s2Slashes;
  const s2BuffSeconds = 6;
  let slashesLeft = 0;
  let nextSlash = -Infinity;
  let respawnAt = Infinity;
  let respawned = false;
  const s2AtkPct = (e['chen3_s2[respawn_buff].atk'] ?? 0) * 100;
  const s2SlashScale = e.atk_scale ?? 1;

  // ---- S3 剑气
  const projectileInput = e[projectileParam.key];
  const projectileDamage = projectileInput !== undefined && Number.isFinite(projectileInput)
    ? Math.min(projectileParam.max, Math.max(projectileParam.min, projectileInput))
    : projectileParam.default;
  // 客户端技能描述：剑气伤害为当前生命 6%，且至少为自身攻击力 × 5.3/5.5。
  // 用户填的是单次基值；低于保底时取保底，填 0 也仍然有剑气。
  const projectileMinScale = e.projectile_min_atk_scale ?? (golden ? 5.5 : 5.3);
  const tripleScale = e['attack@atk_scale'] ?? 1;
  const maxTargets = Math.max(1, Math.round(e['attack@max_target'] ?? 1));

  return {
    ...(index === 3 ? {
      params: CHEN3_PARAMS,
      frameAttack: {
        profile: ATTACK_FRAME_PROFILE,
        form: (active) => active ? 's3' : 'normal',
        emit(ctx, form, _segment, start) {
          if (form === 's3') {
            for (const target of start.targets.slice(0, maxTargets)) {
              weak(ctx, target, 'arts', tripleScale, 'skill', 'chen3.s3.strike', { castIndex: start.castIndex });
            }
          } else {
            const target = start.targets[0];
            if (target !== undefined) weak(ctx, target, 'arts', 1, 'attack', 'chen3.attack', { castIndex: null });
          }
        },
      },
    } : {}),
    // skill_table.duration 只含落地后的 6 秒，前置斩击也属于这一次技能。
    ...(index === 2 ? { skillExtend: () => s2SlashDuration } : {}),
    /** 形意洞照让她的**全部**伤害（含装备追加/溅射/奥术附伤）都走弱点选型。 */
    weaknessAll: true,
    canAttack: (active) => index !== 2 || !active || respawned,
    activeModifiers: () => {
      if (index === 1) return [mod('atkPct', (e.atk ?? 0) * 100)];
      return [];
    },
    /**
     * 形意洞照：攻击力 / 攻速；X 模组未阻挡 +8 攻速。
     * S2 落地加攻按本次施法的落地时刻与 6 秒窗口生效。
     */
    traitModifiers: ({ at, blocking }): readonly Modifier[] => {
      const mods: Modifier[] = [
        traitMod('atkPct', talentAtk, 'talent:chen3.shape'),
        traitMod('aspd', talentAspd + (blocking ? 0 : moduleAspd), 'talent:chen3.shape'),
      ];
      if (index === 2 && at + EPS >= respawnAt && at + EPS < respawnAt + s2BuffSeconds) {
        mods.push(traitMod('atkPct', s2AtkPct, 'skill:chen3.s2.respawn'));
      }
      return mods;
    },
    start(ctx) {
      if (index === 2) {
        slashesLeft = s2Slashes;
        nextSlash = ctx.time;
        respawnAt = ctx.time + s2SlashDuration;
        respawned = false;
      }
    },
    afterCast(ctx) {
      if (index === 3) {
        const target = ctx.targets[0];
        if (target === undefined) return;
        // 剑气基值 = max(用户填写, 当前攻击力 × 5.3/5.5)；仍参与弱点选型和减伤。
        const floor = Math.max(0, ctx.snapshotAtk(target)) * projectileMinScale;
        const base = Math.max(projectileDamage, floor);
        if (base > 0) weak(ctx, target, 'arts', 0, 'skill', 'chen3.s3.projectile', { flat: base });
      }
    },
    update(ctx, active) {
      if (index !== 2 || !active || respawned) return;
      if (ctx.time + EPS >= respawnAt) {
        respawned = true;
        return;
      }
      if (slashesLeft === 0 || ctx.time + EPS < nextSlash) return;
      nextSlash += s2Interval;
      const target = ctx.targets[0];
      if (target === undefined) {
        // 单体木桩被击倒时停止余下的斩击。
        slashesLeft = 0;
        return;
      }
      weak(ctx, target, 'arts', s2SlashScale, 'skill', 'chen3.s2.slash');
      slashesLeft -= 1;
    },
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 1 && active) {
        // S1「赤霄·奔夜」：每次出手两段，各用一次完整倍率、各自选弱点/减伤/扣血。
        // 第一段若已击倒目标，第二段由 `takeDamage` 的目标存活判定自然失效。
        //
        // 时序近似：客户端两段在动画开始后 0.433s / 0.667s 出伤（30fps 下第 13 / 20 帧，
        // 相隔约 7 帧）。引擎的 `attack` 只能落在当前帧，所以这里共用一次出手的时间戳；
        // 做逐帧理论出伤时间线时才需要按 13/20 帧拆开。
        weak(ctx, target, 'arts', 1, 'skill', 'chen3.s1.strike');
        weak(ctx, target, 'arts', 1, 'skill', 'chen3.s1.strike');
        return;
      }
      if (index === 2 && active) {
        weak(ctx, target, 'arts', 1, 'skill', 'chen3.s2.respawn');
        return;
      }
      if (index === 3 && active) {
        // S3「赤霄·天喟」：`_additionalTimes: 2` → 每个目标 3 段；
        // `attack@max_target` 是 **目标数** 上限（不是段数），所以按目标逐一分配。
        //
        // 帧表之外的场景用同一时间戳近似三段出手。
        const chosen = ctx.targets.slice(0, maxTargets);
        for (const tgt of chosen.length ? chosen : [target]) {
          for (let i = 0; i < 3; i++) weak(ctx, tgt, 'arts', tripleScale, 'skill', 'chen3.s3.strike');
        }
        return;
      }
      weak(ctx, target, 'arts', 1, 'attack', 'chen3.attack');
    },
    warnings: () => {
      /**
       * 她是外援：正式赛程的 `charShopChessDatas` 里没有她，所以**没有** `<战斗中>` 卫戍特质。
       * 但训练场棋子卡 `trainingData.charChessDataDict.chess_char_6_01_a` 挂了
       * `garrisonIds: ['garrison_40_a']`，而训练表里的 `garrison_40_a` 是
       * `battleRuneKey: 'char_attribute_mul'`, `atk/max_hp = 1.3`（精锐 `garrison_40_b` = 1.6）。
       * 主表同 id 的 `garrison_40_a` 是另一条效果（`env_gbuff_new_with_verify`，炎/投资人每3层）。
       * 因为来源是 `trainingData`（`mode_training_2` / `trStageBossHP: 30000`），本模型判为
       * **训练场专用**，不计入正式赛程；这条差异必须让用户看到。
       */
      /**
       * 她是外援：正式赛程的 `charShopChessDatas` 里没有她，只存在于 `trainingData`。
       *
       * 训练场棋子卡绑定 `garrison_40_a/b`，两条 `eventType` 都是 `IN_BATTLE`，
       * `battleRuneKey` 都是 `char_attribute_mul` → **基础**攻击力与生命上限 ×1.3 / ×1.6，
       * 即走 `atkBaseMult` / `hpBaseMult`（战前乘算 + ToEven），不是 `atkPct`。
       *
       * 正式赛程的自选槽位 `garrisonIds` 为空，客户端按当前对局的 `actData` 查特质；
       * 正式主表里同 id 的 `garrison_40_a/b` 归属**老鲤**，效果是【炎】【投资人】每叠
       * 3 层攻击力 +1% / +2%。所以正式赛程**默认不计入** ×1.3/×1.6。
       */
      const common = [
        '赤刃明霄陈是外援：正式赛程棋子表没有她，只存在于 trainingData。训练场棋子卡绑定 garrison_40_a/b（eventType = IN_BATTLE，battleRuneKey = char_attribute_mul，基础攻击力与生命上限 ×1.3 / ×1.6），本条按**训练场**口径；正式赛程按自选编队规则**默认不计入**（正式主表同 id 的 garrison_40_a 属于老鲤，效果是【炎】【投资人】每 3 层 +1% / +2%）',
      ];
      if (index === 1) return [...common,
        '赤刃明霄陈 S1「赤霄·奔夜」的「目标特殊能力失效」只作为控制效果记录，木桩没有特殊能力，不改变输出',
        'S1 二连击按 `_additionalTimes: 1`（= 1 次额外段）建模：每次出手两段，各用一次完整倍率、各自选弱点/减伤/扣血；第一段击倒目标时第二段按目标失效处理',
      ];
      if (index === 2) return [...common,
        '赤刃明霄陈 S2 按单 Boss 估算：起手记首斩，末斩后一个 0.4 秒节拍落地。落点、移动动画和击倒后换目标加段未计入',
      ];
      if (index === 3) return [...common,
        `S3 三连击来自 _additionalTimes: 2（每目标 3 段），且按 attack@max_target（当前 ${maxTargets}）逐个目标分配；逐目标站位与射程判定未建模`,
      ];
      // 默认木桩没有 block 事件，`TraitContext.blocking` 为 false。
      return moduleType === 'X' && stage > 0
        ? ['赤刃明霄陈 X 模组「记忆残页」的「未阻挡敌人时攻速+8」按未阻挡生效（默认木桩无 block 事件）；有 block 事件阻挡敌人时自动取消']
        : ['默认木桩无 block 事件，按「未阻挡」处理；无 X 模组时该假设不影响输出'];
    },
  };
}

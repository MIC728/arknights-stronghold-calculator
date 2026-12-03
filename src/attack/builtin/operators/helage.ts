import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec, TraitContext } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/** 当前生命比例（越低越接近坚忍攻速上限）。默认满血 = 0 加成。 */
export const HELAGE_PARAMS: readonly ParamSpec[] = [{
  key: 'helage_hp_ratio',
  label: '当前生命比例',
  min: 0.1, max: 1, step: 0.05, default: 1.0, input: 'number',
  note: '当前生命比例；越低越接近坚忍上限',
}];

/**
 * 赫拉格（char_188_helage，近卫／武者，6★，物理攻击，baseInterval 1.2）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - 武者特性：不成为治疗目标、每次攻击回复生命（生存，忽略）。
 * - 天赋 1「月盈星亏」坚忍攻速（A 级 `helage_t_1` 无 AAD，属性型）：
 *   `bonus = maxAspd * clamp((1 - hpRatio) / (1 - minHpRatio), 0, 1)`。
 *   - 无 / Y 模组：maxAspd 100，minHpRatio 0.3（E2）。
 *   - X 模组（默认 `uniequip_002`）：Stg1 100/0.3、Stg2 120/0.4、Stg3 130/0.5。
 *   生命比例由参数 `helage_hp_ratio` 提供（默认满血 → 0 加成），`traitModifiers` 输出 aspd。
 * - 天赋 2「运筹帷幄」：未阻挡或 hp<30% 回血（生存，忽略）。
 * - 模组：X（藏锋）固定 max_hp/atk（frame 加）；Y（热的雪）固定 atk/def（frame 加）+ 复活特性（生存）。
 *   无模组攻速。
 * - 技能（basic 已带）：
 *   - S1「新月」nextAttack atkScale 1.25/1.45，**连续攻击两次** → fire 两段。
 *   - S2「弦月」窗口 atkPct 35/50，**攻击变为二连击** → fire 两段；75% 物理闪避（生存）。
 *   - S3「满月」窗口 atkPct 55/70，**最多 3 个目标** → fire 打前 3 个目标各一段；范围 +1（站位）。
 * - 卫戍特质（乌萨斯/突袭叠层）非伤害，忽略。
 */
export const helage = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType } = cfg;
  const e = cfg.effects;
  const stageN = Math.min(3, Math.max(0, stage));
  const golden = cfg.golden === true;

  // 天赋 1 坚忍上限：X 模组 Stg1/2/3 = 100/0.3、120/0.4、130/0.5；无/Y = 100/0.3。
  const berserkCap = moduleType === 'X' && stageN > 0 ? [100, 120, 130][stageN - 1]! : 100;
  const berserkMinHp = moduleType === 'X' && stageN > 0 ? [0.3, 0.4, 0.5][stageN - 1]! : 0.3;

  // 当前生命比例（参数，默认满血 = 1）。
  const hpRatio = Math.min(1, Math.max(0, e.helage_hp_ratio ?? 1));
  const lossRatio = 1 - hpRatio;
  const berserkSpan = Math.max(1e-9, 1 - berserkMinHp);
  const berserkBonus = berserkCap * Math.min(1, Math.max(0, lossRatio / berserkSpan));

  return {
    ...base,
    params: HELAGE_PARAMS,
    traitModifiers: (ctx: TraitContext): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(berserkBonus > 0 ? [traitMod('aspd', berserkBonus, 'talent:helage')] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      const type = cfg.basicAttack?.damageType ?? 'physical';

      if (index === 1 && active) {
        // S1「新月」：连续攻击两次，各 atkScale。
        const target = ctx.targets[0];
        if (target === undefined) return;
        const scale = cfg.basicSkill?.atkScale ?? 1;
        ctx.attack(target, { type, scale, tag: 'skill', additional: false, modelId: 'helage.s1' });
        ctx.attack(target, { type, scale, tag: 'skill', additional: false, modelId: 'helage.s1' });
        return;
      }
      if (index === 2 && active) {
        // S2「弦月」：攻击变为二连击，各 1.0（atkPct 由 activeModifiers 处理）。
        const target = ctx.targets[0];
        if (target === undefined) return;
        ctx.attack(target, { type, scale: 1, tag: 'skill', additional: false, modelId: 'helage.s2' });
        ctx.attack(target, { type, scale: 1, tag: 'skill', additional: false, modelId: 'helage.s2' });
        return;
      }
      if (index === 3 && active) {
        // S3「满月」：最多 3 个目标，各一段。
        for (const target of ctx.targets.slice(0, 3)) {
          ctx.attack(target, { type, scale: 1, tag: 'skill', additional: false, modelId: 'helage.s3' });
        }
        return;
      }
      // 普攻（或非当前技能态）：单段。
      const target = ctx.targets[0];
      if (target === undefined) return;
      ctx.attack(target, { type, scale: 1, tag: active ? 'skill' : 'attack', additional: false,
        modelId: active ? `helage.s${index}` : 'attack.normal' });
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '武者特性「不成为治疗目标、攻击回复生命」为生存效果，未计入 DPS',
      `天赋 1「月盈星亏」坚忍攻速按参数 helage_hp_ratio=${hpRatio.toFixed(2)} 计算：当前 +${berserkBonus.toFixed(1)}（上限 +${berserkCap}，hp≤${berserkMinHp} 达上限）`,
      '天赋 2「运筹帷幄」（未阻挡或 hp<30% 回血）为生存效果，未计入 DPS',
      index === 1 ? 'S1「新月」连续攻击两次已计入（各 ×atkScale）' : '',
      index === 2 ? 'S2「弦月」攻击变为二连击已计入；75% 物理闪避为生存效果，未计入' : '',
      index === 3 ? 'S3「满月」最多 3 个目标已计入（单木桩=1）；攻击范围 +1 格属站位，未建模' : '',
      '模组固定 atk/def/max_hp 由 frame 加，不重复；Y 模组复活特性为生存效果，未计入',
      '卫戍特质「部署时使【乌萨斯】【突袭】层数 +4/+8」为叠层特质，不计入 DPS',
    ].filter(Boolean),
  };
};

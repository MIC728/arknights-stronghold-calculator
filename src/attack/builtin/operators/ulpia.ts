import { genericKitMechanics } from './generic.ts';
import { egirDeploymentBuff } from './egir.ts';
import { traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics, ParamSpec, TraitContext } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/** 击杀叠层（0-9）：每次击倒敌人自身攻击力 +flat。 */
export const ULPIA_PARAMS: readonly ParamSpec[] = [{
  key: 'ulpia_stacks',
  label: '击杀叠层（0-9）',
  min: 0, max: 9, step: 1, default: 0, input: 'number',
  note: '击杀叠层（0-9）',
}];

/**
 * 乌尔比安（char_4145_ulpia，近卫／重剑手，6★，物理攻击，baseInterval 2.5，def 0）。
 *
 * 数据来源（B 级表 + A 级 client）：
 * - 天赋 1「本性的坚守」：每次受击治疗自身（生存，忽略）。
 * - 天赋 2「血脉的哺养」：每次击倒敌人，自身生命上限 +120/150、攻击力 +flat 30（base/X）；
 *   Y 模组 Stg2 +35、Stg3 +38（`addOrOverrideTalentDataBundle`）。最多 9 层；其他深海 50/60%（团队，忽略）。
 *   单木桩默认 0 层 → 参数 `ulpia_stacks`（0-9），`traitModifiers` `atkAdd = stacks * atkPerStack`。
 * - 模组：
 *     X（默认 `uniequip_002`）：固定 max_hp/atk 由 frame 加。
 *     Y（`uniequip_003`）：固定 max_hp/atk 由 frame 加；天赋 2 改写；trait「被阻挡敌人伤害 ×1.1」
 *       → 默认木桩未被阻挡，不生效（warn）。
 * - 技能：
 *     S1「必须促成的接触」：instant，投掷船锚拖拽目标并造成 atkScale 1.85/2.1 物理伤害，最多 2 目标
 *       → `instant:true`，`start` 1 段（单桩 1）；拖拽为控制，忽略。
 *     S2「必须维系的界限」：无限窗口 atkPct 115/130（generic）；第一天赋 ×talent_scale 1.6/1.8（治疗，忽略）、
 *       生命上限 +/阻挡 +（生存）。
 *     S3「必须开辟的通路」：窗口 25s atkPct 200/230（generic），生命上限 +；`start` 1 段 atkScale 1.35/1.4；
 *       晕眩/位移为控制，忽略。
 * - 卫戍特质 garrison_63 → 144，按开场层数给自己及四邻加攻。
 */
export const ulpia = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, golden } = cfg;
  const e = cfg.effects;
  const stageN = Math.min(3, Math.max(0, stage));

  // 天赋 2 每层 atkAdd：X/无 30；Y Stg2 35、Stg3 38（Stg1 无改写 = 30）。
  const atkPerStack = moduleType === 'Y' && stageN >= 2 ? [35, 38][stageN - 2]! : 30;
  const maxStacks = 9;
  // 击杀叠层（参数，默认 0）。
  const stacks = Math.min(maxStacks, Math.max(0, Math.round(e.ulpia_stacks ?? 0)));
  const atkAdd = stacks * atkPerStack;

  // S1/S3 投锚 atkScale。
  const s1AtkScale = golden ? 2.1 : 1.85;
  const s3AtkScale = golden ? 1.4 : 1.35;

  return {
    ...base,
    params: ULPIA_PARAMS,
    battleStart: ctx => egirDeploymentBuff(ctx, golden, 'atkPct'),
    // kit 为 unsupported → generic 返回 canCast:false；instant 技能须显式放开施放。
    ...(index === 1 ? { instant: true, canCast: true } : {}),
    traitModifiers: (ctx: TraitContext): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(atkAdd ? [traitMod('atkAdd', atkAdd, 'talent:ulpia')] : []),
    ],
    afterCast(ctx) {
      // S1：船锚对目标造成 atkScale 物理伤害（单桩 1）。
      if (index === 1) {
        // S1：船锚拖拽目标地点周围最多 2 名敌人，各造成 atkScale 物理伤害（单桩=1）。
        for (const target of ctx.targets.slice(0, 2)) {
          ctx.attack(target, { type: 'physical', scale: s1AtkScale, tag: 'skill', additional: false, modelId: 'ulpia.s1' });
        }
      } else if (index === 3) {
        // S3：船锚撞击造成 atkScale 物理伤害。
        const target = ctx.targets[0];
        if (target !== undefined) {
          ctx.attack(target, { type: 'physical', scale: s3AtkScale, tag: 'skill', additional: false, modelId: 'ulpia.s3' });
        }
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋 1「本性的坚守」（受击回血）为生存效果，未计入 DPS',
      `天赋 2「血脉的哺养」击杀叠层按参数 ulpia_stacks=${stacks} 计算：atkAdd +${atkAdd}（每层 +${atkPerStack}，上限 ${maxStacks} 层）；团队深海加成忽略`,
      index === 1 ? 'S1「必须促成的接触」拖拽为控制效果，未计入；单桩 1 目标' : '',
      index === 2 ? 'S2「必须维系的界限」的 talent_scale（治疗）、生命上限 +、阻挡 + 为生存效果，未计入；无限持续' : '',
      index === 3 ? 'S3「必须开辟的通路」的晕眩/位移为控制/站位，未计入；生命上限 + 为生存' : '',
      '模组固定 max_hp/atk 由 frame 加，不重复；Y 模组「对被阻挡敌人伤害 ×1.1」默认木桩未被阻挡，未生效',
      moduleType === 'Y' && stageN > 0
        ? 'Y 模组天赋 2 改写的 block_cnt +1 / add_block_cnt_stack_cnt 为阻挡/生存效果，未计入 DPS'
        : '',
    ].filter(Boolean),
  };
};

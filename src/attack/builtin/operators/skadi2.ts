import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

const EPS = 1e-8;
const INSPIRE_SRC = 'skill:浊心斯卡蒂';

export const SKADI2_PARAMS = [
  {
    key: 'skadi2_seaborn_overlap',
    label: '海嗣光环叠加（S3）',
    skillIndex: 3,
    min: 0, max: 1, step: 1, default: 0,
    optionLabels: { 0: '否（仅本体）', 1: '是（本体 + 海嗣）' },
    note: '开启后按「海嗣」召唤物与本体同时覆盖目标估算，额外计入 20 跳海嗣真实伤害（首跳 0.85s、间隔 1.0s）。',
  },
] satisfies readonly ParamSpec[];

/**
 * 浊心斯卡蒂（char_1012_skadi2，辅助／吟游诗人，Ⅵ阶）。
 *
 * 不攻击；S2 永久鼓舞在 66/64 SP 自然回满后开启；S3 鼓舞持续 20 秒并附带本体/海嗣真实伤害与自身流血。
 */
export function skadi2({
  index, stage, moduleType, effects: e, talents: t = {}, teamTalentTargets, slotId,
}: OperatorConfig): OperatorMechanics {
  const x = moduleType === 'X' && stage > 0;
  const y = moduleType === 'Y' && stage > 0;
  const overlap = Boolean(e.skadi2_seaborn_overlap);
  const abyssal = new Set(teamTalentTargets ?? []);

  const potDelta1 = (t['skadi2_t_2[atk][1].atk'] ?? 0.06) - 0.06;
  const potDelta2 = (t['skadi2_t_2[atk][2].atk'] ?? 0.15) - 0.15;
  const atkNormal = (y && stage >= 3 ? 0.09 : y && stage === 2 ? 0.08 : 0.06) + potDelta1;
  const atkAbyssal = (y && stage >= 3 ? 0.2 : 0.15) + potDelta2;
  const defPct = y && stage >= 3 ? 8 : y && stage === 2 ? 6 : 0;
  const spPerAlly = y && stage >= 3 ? 3 : y && stage === 2 ? 2 : 0;

  let allyCount = 0;
  let hasAlly = false;
  let hasAbyssal = false;
  let nextSelf = Infinity;
  let nextToken = Infinity;
  let nextBleed = Infinity;
  let s3Cast: number | null = null;

  const syncAllies = (ctx: BattleActions) => {
    const members = ctx.team?.members() ?? [];
    let count = 0;
    let foundAbyssal = false;
    for (const unit of members) {
      if (unit.slotId === slotId || !unit.inRange) continue;
      count++;
      if (abyssal.has(unit.operatorId)) foundAbyssal = true;
    }
    allyCount = count;
    hasAlly = count > 0;
    hasAbyssal = foundAbyssal;
  };

  const flushS3 = (ctx: BattleActions) => {
    if (index !== 3) return;
    while (ctx.time + EPS >= nextSelf) {
      nextSelf += 1;
      for (const target of ctx.targets) {
        ctx.attack(target, {
          type: 'true', scale: e.atk_scale!, tag: 'dot', normalAttack: true,
          castIndex: s3Cast, modelId: 'skadi2.s3',
        });
      }
    }
    while (ctx.time + EPS >= nextToken) {
      nextToken += 1;
      for (const target of ctx.targets) {
        ctx.attack(target, {
          type: 'true', scale: e.atk_scale!, tag: 'dot', normalAttack: true,
          castIndex: s3Cast, modelId: 'skadi2.s3.token',
        });
      }
    }
    while (ctx.time + EPS >= nextBleed) {
      nextBleed += 1;
      ctx.loseLife(e.hp_ratio!);
    }
  };

  return {
    canAttack: () => false,
    attacksInMode: () => false,
    fire() {},
    activeModifiers: () => index === 1 ? [mod('hpPct', e.max_hp! * 100)] : [],
    traitModifiers: () => [
      ...(hasAlly ? [traitMod('atkPct', (hasAbyssal ? atkAbyssal : atkNormal) * 100, 'talent:skadi2')] : []),
      ...(hasAlly && defPct > 0 ? [traitMod('defPct', defPct, 'module:skadi2.y')] : []),
      ...(x && allyCount >= 2 ? [traitMod('atkPct', 8, 'module:skadi2.x')] : []),
    ],
    battleStart(ctx) {
      syncAllies(ctx);
      if (spPerAlly > 0 && allyCount > 0) ctx.recover(allyCount * spPerAlly);
    },
    cast(ctx) {
      syncAllies(ctx);
      if (index === 2) {
        ctx.inspire({ k: 'atkFinalAdd', v: e.atk! * ctx.selfAtk, src: INSPIRE_SRC, ratio: e.atk!, group: 'inspire:atk' });
        ctx.inspire({ k: 'defFinalAdd', v: e.def! * ctx.selfDef, src: INSPIRE_SRC, ratio: e.def!, group: 'inspire:def' });
      } else if (index === 3) {
        ctx.inspire({ k: 'atkFinalAdd', v: e.atk! * ctx.selfAtk, src: INSPIRE_SRC, ratio: e.atk!, group: 'inspire:atk' });
        s3Cast = ctx.castIndex ?? null;
        nextSelf = ctx.time + 0.9;
        nextToken = overlap ? ctx.time + 0.85 : Infinity;
        nextBleed = ctx.time + 0.95;
      }
    },
    update(ctx, active) {
      syncAllies(ctx);
      if (active) flushS3(ctx);
    },
    skillFinished(ctx) {
      flushS3(ctx);
      nextSelf = Infinity;
      nextToken = Infinity;
      nextBleed = Infinity;
      s3Cast = null;
    },
    warnings: () => [
      '吟游诗人常驻范围回复（治疗）未计入；卫戍特质「攻击范围内每有一名我方干员部署，已激活【阿戈尔】层数 +2/+4（至多 20/40 层）」未动态累计，请直接按快照层数填写。',
      ...(index === 1 ? ['S1 庇护与伤害分摊仅影响生存，未计入输出模型。'] : []),
      ...(x && stage >= 2 ? ['X 模组 2/3 阶的海嗣持续时间延长（28s/30s）未单独建模，S3 双重真伤叠加请使用参数开关。'] : []),
      ...(y ? ['Y 模组特性「受到的伤害固定降低 30」仅影响生存，未计入输出模型。'] : []),
    ],
  };
}

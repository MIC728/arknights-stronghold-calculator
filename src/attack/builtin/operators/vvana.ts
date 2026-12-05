import { ALWAYS } from '../../../domain/target.ts';
import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

const EPS = 1e-8;
const TALENT = 'talent:vvana';
const MODULE = 'module:vvana';

export function vvana({ index, stage, moduleType, effects: e, talents: t = {} }: OperatorConfig): OperatorMechanics {
  const delta = moduleType === 'D' && stage > 0;
  const y = moduleType === 'Y' && stage > 0;
  const burning = delta && stage >= 2 ? stage === 2 ? 0.05 : 0.09 : 0;
  let casts = 0;
  let stolen = 0;
  let eliteNearby = false;
  let extendedRange = false;
  const targetInRange = ({ row, col }: { row: number; col: number }) =>
    Math.round(row) === 0 && Math.round(col) >= 0 && Math.round(col) <= (extendedRange ? 3 : 1);
  const checkElite = (ctx: BattleActions) => {
    eliteNearby = ctx.eliteTarget && (ctx.allTargets?.() ?? ctx.targets).some((id) => {
      const offset = ctx.targetOffset(id);
      return !offset || targetInRange(offset);
    });
  };

  return {
    ...(index === 1 ? { attackSkill: true, chargeCount: 2 } : {}),
    targetInRange,
    activeModifiers: () => index === 1 ? [] : [mod('atkPct', e.atk! * 100), mod('defPct', e.def! * 100),
      ...(index === 2 ? [mod('aspd', stolen)] : [mod('intervalAdd', e.base_attack_time!)])],
    traitModifiers: () => [{ ...traitMod('damageMultIndependent', 1 + (t.damage_scale_m ?? 0.08) * (eliteNearby ? t.super_scale ?? 2 : 1), TALENT),
      damageType: 'arts' }],
    targetModifiers: ({ blocked }) => y && blocked ? [{ k: 'artsFragility', v: 10, name: '法术脆弱', src: MODULE, uptime: ALWAYS }] : [],
    battleStart: checkElite,
    start() {
      casts++;
      extendedRange = index === 3 && casts >= 2;
    },
    skillExtend: () => extendedRange ? e.enhance_duration! - 15 : 0,
    skillFinished() { extendedRange = false; stolen = 0; },
    update: checkElite,
    canAttack: () => true,
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 1 && active) {
        // 强化一击入场时已扣一份 SP，蓄力攻击清除剩下的 SP。
        const charged = ctx.sp + EPS >= ctx.cost;
        if (charged) ctx.recover(-ctx.sp);
        for (let i = 0; i < (charged ? 3 : 2); i++) {
          ctx.attack(target, { type: 'arts', scale: e.atk_scale!, tag: 'skill', modelId: 'vvana.s1' });
        }
        return;
      }
      if (index === 2 && active) {
        const blocked = (ctx.blockedTargets?.() ?? []).filter((id) => ctx.hp(id) > 0);
        const targets = blocked.length ? blocked : [target];
        for (const id of targets) {
          ctx.attack(id, { type: 'arts', scale: 1, tag: 'skill', modelId: 'vvana.s2.attack', expectation: { weight: e['attack@prob_once']! } });
          for (let i = 0; i < 2; i++) {
            ctx.attack(id, { type: 'arts', scale: e['attack@atk_scale_twice']!, tag: 'skill', modelId: 'vvana.s2.double',
              expectation: { weight: e['attack@prob_twice']! } });
          }
        }
        // 双段一旦偷满，上限持续到技能结束。用尚未触发的概率更新期望攻速。
        if (targets.some((id) => ctx.hp(id) > 0)) {
          stolen += (e['attack@steal_atk_speed_max']! - stolen) * e['attack@prob_twice']!;
        }
        return;
      }
      const powered = index === 3 && active;
      for (let i = 0; i < (powered ? extendedRange ? 3 : 2 : 1); i++) {
        ctx.attack(target, { type: 'arts', scale: 1, tag: powered ? 'skill' : 'attack', modelId: powered ? 'vvana.s3' : 'vvana.attack' });
      }
    },
    onDamageDealt(ctx, target, hit, artsDamage, weight, castIndex) {
      if (!delta || hit.modelId === 'vvana.module.delta') return;
      if (ctx.bursting(target, 'burning2')) {
        ctx.attack(target, { type: 'element', scale: 0.15, tag: 'proc', modelId: 'vvana.module.delta',
          additional: true, expectation: { weight }, castIndex });
      }
      if (burning > 0 && artsDamage > 0) {
        ctx.accumulateBurning(artsDamage * burning * (eliteNearby ? t.super_scale ?? 2 : 1), 0, 'vvana.burning', target, castIndex);
      }
    },
    warnings: () => ['薇薇安娜的攻速偷取按期望计算。护盾、减伤与法抗提升属于生存效果。共享盟约队友的战斗叠层上限提升尚未接入。',
      ...(y ? ['Y 模的法术脆弱由场景中的阻挡事件判定。'] : [])],
  };
}

import type { DamageType, Hit } from '../domain/damage.ts';
import type { AttackPowerProc, EquipmentEffect } from '../domain/equipment.ts';

export interface EquipmentHooks {
  readonly deploymentSp: number;
  /** 技力自然回复速度加成（点/秒） */
  readonly spRegen: number;
  /** 技能开启所需技力降低比例（0..1） */
  readonly costPct: number;
  /** 技能期间攻击速度增减 */
  readonly skillAspd: number;
  /** 双模机械臂：物理/法术伤害按«弱点伤害»规则选择类型 */
  readonly weakness: boolean;
  readonly beforeDamage: (hit: Hit) => readonly AttackPowerProc[];
  readonly burningBuildup: (hit: Hit, artsDamage: number) => number;
  /** 每次伤害后的追加命中（伊比利亚骨刺刀 / 天马之耀） */
  readonly additional: (hit: Hit) => readonly {
    readonly type: DamageType;
    readonly atkScale: number;
    readonly modelId: string;
  }[];
  /** 攻速叠满后的范围物理（动能轰击弩）：对范围内随机敌人追加，按期望分配到各目标 */
  readonly splash: (hit: Hit, attacks: number, targets: readonly number[]) => readonly {
    readonly target: number;
    readonly type: DamageType;
    readonly atkScale: number;
    readonly weight: number;
    readonly modelId: string;
    /** 同一装备效果生成的备选目标共用一次触发和选敌判定。 */
    readonly rollIndex: number;
  }[];
}

/** 将携带者的配装编译为本场战斗的钩子。 */
export function equipmentHooks(effects: readonly EquipmentEffect[], sharedCovenantAllies: number): EquipmentHooks {
  let deploymentSp = 0;
  let burningRatio = 0;
  let spRegen = 0;
  let costPct = 0;
  let skillAspd = 0;
  let weakness = false;
  const powerProcs: AttackPowerProc[] = [];
  const additionalSpecs: { type: DamageType; atkScale: number; modelId: string }[] = [];
  const splashSpecs: { probability: number; atkScale: number; requiresAttacks: number; modelId: string }[] = [];
  for (const effect of effects) {
    switch (effect.trigger) {
      case 'deploy':
        deploymentSp += effect.spPerMember * (1 + sharedCovenantAllies);
        break;
      case 'beforeDamage':
        powerProcs.push(effect.proc);
        break;
      case 'afterDamage':
        if (effect.kind === 'burningFromArts') burningRatio += effect.ratio;
        else if (effect.kind === 'additionalHit') {
          additionalSpecs.push({ type: effect.damageType, atkScale: effect.atkScale,
            modelId: effect.modelId ?? 'equip:additional' });
        } else {
          splashSpecs.push({ probability: effect.probability, atkScale: effect.atkScale,
            requiresAttacks: effect.requiresAttacks, modelId: effect.modelId ?? 'equip:splash' });
        }
        break;
      case 'passive':
        if (effect.kind === 'spRegen') spRegen += effect.perSecond;
        else if (effect.kind === 'costPct') costPct += effect.pct;
        else if (effect.kind === 'skillAspd') skillAspd += effect.aspd;
        else weakness = true;
        break;
    }
  }
  return {
    deploymentSp,
    spRegen,
    costPct,
    skillAspd,
    weakness,
    beforeDamage: (hit) => hit.atkScale > 0 && !hit.precomputed && !hit.tags.includes('env') ? powerProcs : [],
    burningBuildup: (hit, artsDamage) => hit.tags.includes('env') ? 0 : artsDamage * burningRatio,
    additional: (hit) => hit.isAdditional || hit.tags.includes('env') ? [] : additionalSpecs,
    splash: (hit, attacks, targets) => {
      if (hit.isAdditional || hit.tags.includes('env') || targets.length === 0) return [];
      return splashSpecs
        .filter((spec) => attacks >= spec.requiresAttacks)
        .flatMap((spec, rollIndex) => targets.map((target) => ({
          target,
          type: 'physical' as const,
          atkScale: spec.atkScale,
          weight: spec.probability / targets.length,
          modelId: spec.modelId,
          rollIndex,
        })));
    },
  };
}

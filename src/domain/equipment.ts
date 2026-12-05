import type { DamageType } from './damage.ts';
import type { TerminalHammerSetup } from './scenario.ts';

/** 装备按触发时点声明效果。相同机制可由多件装备复用。 */
export type EquipmentEffect =
  | { readonly trigger: 'deploy'; readonly kind: 'spBySharedCovenant'; readonly spPerMember: number }
  | { readonly trigger: 'beforeDamage'; readonly kind: 'attackPower'; readonly proc: AttackPowerProc }
  | { readonly trigger: 'afterDamage'; readonly kind: 'burningFromArts'; readonly ratio: number }
  /** 每次造成伤害后追加一次命中（伊比利亚骨刺刀 / 天马之耀） */
  | { readonly trigger: 'afterDamage'; readonly kind: 'additionalHit'; readonly atkScale: number; readonly damageType: DamageType; readonly modelId?: string }
  /** 攻速叠满后的范围物理（动能轰击弩）：按概率对范围内随机敌人追加一次 */
  | { readonly trigger: 'afterDamage'; readonly kind: 'splashProc'; readonly probability: number; readonly atkScale: number; readonly requiresAttacks: number; readonly modelId?: string }
  /** 常驻被动：不依赖命中，直接改引擎状态 */
  | { readonly trigger: 'passive'; readonly kind: 'spRegen'; readonly perSecond: number }
  | { readonly trigger: 'passive'; readonly kind: 'costPct'; readonly pct: number }
  | { readonly trigger: 'passive'; readonly kind: 'skillAspd'; readonly aspd: number }
  /** 双模机械臂：物理/法术伤害按「弱点伤害」规则选择伤害类型 */
  | { readonly trigger: 'passive'; readonly kind: 'weakness' };

export interface AttackPowerProc {
  readonly probability: number;
  readonly multiplier: number;
}

/** 普通维式重锤：只提供攻击力，不是特殊效果。 */
export const NORMAL_HEAVY_HAMMER = 'gear_维式重锤';

/** 带有特殊效果的维式重锤。终极锤按「种」继承这些锤，每种种 +20% 攻击。 */
export const SPECIAL_HEAVY_HAMMERS = [
  'gear_加速维式重锤',
  'gear_坚固维式重锤',
  'gear_战栗维式重锤',
  'gear_灼燃维式重锤',
  'gear_电流维式重锤',
] as const;

export type SpecialHeavyHammer = (typeof SPECIAL_HEAVY_HAMMERS)[number];

/** 维式重锤家族（含普通锤）。保留给旧调用方；特殊效果判断请用 SPECIAL_HEAVY_HAMMERS。 */
export const HEAVY_HAMMERS = [
  NORMAL_HEAVY_HAMMER,
  ...SPECIAL_HEAVY_HAMMERS,
] as const;

export const TERMINAL_HAMMER = 'gear_终极维式重锤';

const SPECIAL_HEAVY_HAMMER_SET: ReadonlySet<string> = new Set(SPECIAL_HEAVY_HAMMERS);

export const isSpecialHeavyHammer = (itemId: string): boolean =>
  SPECIAL_HEAVY_HAMMER_SET.has(itemId);

export interface HammerInstance {
  readonly itemId: string;
  readonly grade: 1 | 2;
}

/**
 * 终极锤实际吃到的特殊锤。
 *
 * - auto：按场上所有实际装备去重，每种特殊锤只算一次；
 * - manual：只吃 setup.hammers 中选中的特殊锤，避免队伍里没有其他锤时无法配平。
 *
 * 普通维式重锤没有特殊效果，不计入；终极锤自身不递归。
 */
export function terminalHammerSources(
  equipped: readonly HammerInstance[],
  field: readonly HammerInstance[],
  setup?: TerminalHammerSetup,
): readonly HammerInstance[] {
  if (!equipped.some((item) => item.itemId === TERMINAL_HAMMER)) return [];
  if (setup?.mode === 'manual') {
    const selected = new Set(setup.hammers);
    return SPECIAL_HEAVY_HAMMERS
      .filter((itemId) => selected.has(itemId))
      .map((itemId) => ({ itemId, grade: 1 as const }));
  }
  const seen = new Map<string, HammerInstance>();
  for (const item of field) {
    if (isSpecialHeavyHammer(item.itemId)) seen.set(item.itemId, item);
  }
  return [...seen.values()];
}

/**
 * 引擎侧装备状态，用于按攻击次数 / 施法次数叠层的装备。
 * 旧路径（evaluate）没有逐击模拟，缺省传 0；时间类叠层不受影响。
 */
export interface EquipmentState {
  readonly attacks: number;
  readonly skillCasts: number;
  /** 当前是否处于技能窗口（汲取者之镰的技能期间翻倍） */
  readonly inSkill?: boolean;
  /** 累计治疗次数（动能加速器：攻击或治疗都叠层） */
  readonly heals?: number;
}

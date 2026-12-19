import type { DamageType } from './damage.ts';

export interface TargetProfile {
  readonly def: number;
  readonly res: number;
  /** 元素抗性，缺省 0 */
  readonly elementRes?: number;
  /** 损伤抵抗 EP_RESISTANCE，降低元素条累积，缺省 0。 */
  readonly elementBuildupRes?: number;
  /**
   * 本地血量：自己客户端上显示与结算的那一份。
   * 单人模式即为唯一血量；多人 Boss 还有一份全队血量（见 hpPooled）。
   */
  readonly hp: number;
  /** 多人 Boss 的全队/服务器血量。缺省视为等于 hp（单人） */
  readonly hpPooled?: number;
  /**
   * 「按血量百分比」类效果以哪一份血量为基准。
   *
   * 默认 'local'：多人 Boss 的本地血量与全队血量不一致，而 PRTS 只记载了
   * 「领袖轮所有玩家剩余的目标生命值合并」，并未记载 Boss 血量的判定口径。
   * 因此这一项**只能是估算**，报告里必须带 warning。
   */
  readonly hpRatioBasis?: 'local' | 'pooled';
  /** 谢拉格对冻结目标额外加成 */
  readonly isFrozen?: boolean;
  readonly freezeImmune?: boolean;
  readonly immunities?: readonly TargetImmunity[];
  readonly defenses?: readonly TargetDefense[];
  readonly modelNotes?: readonly string[];
  /**
   * 目标的**固定弱点**类型（客户端 `common_weak_damage_flag` + `weak_damage_type`：
   * 1 = PHYSICAL，2 = MAGICAL）。
   *
   * 弱点伤害的选型顺序是「先看目标有没有固定弱点，有就直接用；否则比较理论物理/法术」。
   * 木桩通常没有固定弱点，留空即可。
   */
  readonly weakness?: 'physical' | 'arts';
  readonly size?: 'normal' | 'elite' | 'boss';
  /** 阻挡该目标所需的阻挡数。缺省视为 1；`Infinity` 表示不可阻挡或当前条件设定为未被阻挡。 */
  readonly blockCount?: number;
  /** 来自哪个预设（targets.json），便于 UI 回显 */
  readonly presetId?: string;
}

/**
 * 覆盖率策略。
 *
 * 覆盖率不是全局假设，而是每个「条件型效果」自带的属性。
 * 例：三坚守的 40% 脆弱需要敌人攻击坚守干员才触发 → 木桩目标下 uptime = never。
 */
export type UptimePolicy =
  | { readonly mode: 'always' }
  | { readonly mode: 'never' }
  | { readonly mode: 'fixed'; readonly fraction: number }
  /** 由事件流推算（尚未实现，当前按 always 处理并告警） */
  | { readonly mode: 'from-timeline' };

export const ALWAYS: UptimePolicy = { mode: 'always' };
export const NEVER: UptimePolicy = { mode: 'never' };
/** 客户端 weak[inf] 与 weak[limit] 共用的覆盖键。 */
export const FRAGILITY_OVERRIDE_KEY = 'weak[bonus]';
export const fixed = (fraction: number): UptimePolicy => ({ mode: 'fixed', fraction });
export const fromTimeline = (): UptimePolicy => ({ mode: 'from-timeline' });

export const effectiveUptime = (p: UptimePolicy): number => {
  switch (p.mode) {
    case 'always': return 1;
    case 'never': return 0;
    case 'fixed': return Math.min(1, Math.max(0, p.fraction));
    case 'from-timeline': return 1;
  }
};

/**
 * 目标侧修饰符。
 *
 * PRTS《术语释义》的分型（**必须分开**）：
 *   脆弱     —— 物理、法术、真实
 *   物理脆弱 —— 仅物理
 *   法术脆弱 —— 仅法术
 *   元素脆弱 —— 仅元素
 * 四类各自跨来源取最高。通用脆弱与物理或法术脆弱按倍率相乘。
 */
export type TargetModifierKey =
  | 'fragility'         // 通用：物理 / 法术 / 真实
  | 'physicalFragility'
  | 'artsFragility'
  | 'elementFragility'
  | 'artsFlatDamage'
  | 'defShred'          // 防御 -x%（百分比）
  | 'resShred'          // 法抗 -x%（百分比）
  | 'defShredFlat'      // 防御 -x（直接加算，如侵蚀损伤 -100）
  | 'resShredFlat'      // 法抗 -x（直接加算，如灼燃 -20、冻结 -15）
  | 'defScale'          // 防御最终倍率（FINAL_SCALER）
  | 'resScale'          // 法抗最终倍率（FINAL_SCALER）
  // ↓ 客户端 `DamageScale` 节点（`damage_scale[...]` 模板）：目标侧「受到的伤害倍率」，**乘法**叠加。
  //   与结算出的等效脆弱倍率独立相乘。
  | 'damageScale'          // 通用：物理 / 法术 / 真实 / 元素
  | 'physicalDamageScale'
  | 'artsDamageScale'
  | 'elementDamageScale'
  | 'trueDamageScale';

/** 目标状态标记，供「条件型攻击方效果」查询（如电流锤：对麻痹目标无视 30%） */
export type TargetFlag =
  | 'paralyzed'
  | 'frozen'
  | 'cold'
  | 'slowed'
  /** 停顿（移动速度 -80%，铃兰凝滞师特性）；不等于眩晕。 */
  | 'stopped'
  | 'stunned'
  | 'elementBurst';

export type TargetImmunity =
  | 'stunned' | 'silenced' | 'asleep' | 'frozen' | 'levitated' | 'disarmed'
  | 'feared' | 'paralyzed' | 'attracted' | 'teleported' | 'groundBound' | 'rooted';

export const targetImmune = (target: TargetProfile, effect: TargetImmunity | TargetFlag): boolean =>
  (effect === 'frozen' && target.freezeImmune === true) ||
  target.immunities?.some((immunity) => immunity === effect) === true;

export type TargetDefenseTrigger =
  | { readonly below: number }
  | { readonly crossings: readonly number[]; readonly seconds: number };

export interface TargetDefense {
  readonly trigger?: TargetDefenseTrigger;
  readonly types?: readonly DamageType[];
  readonly dodge?: number;
  readonly damageScale?: number;
  readonly defScale?: number;
  readonly resFlat?: number;
}

export interface TargetDefenseState {
  readonly damageScale: Readonly<Record<DamageType, number>>;
  readonly hitChance: Readonly<Record<DamageType, number>>;
}

export interface TargetModifierDraft {
  readonly k: TargetModifierKey;
  readonly v: number;
  /**
   * 效果标识：同 `(k, name)` 的草稿默认只保留最强的一条（同名取最高），
   * 因此同名减防/减抗/易伤不会因同干员多编位而误叠加。
   */
  readonly name: string;
  readonly src: string;
  /** 允许同名叠加（默认 `false`）。侵蚀这类明确可无限叠层的效果显式打开。 */
  readonly stackable?: boolean;
  /** 生效窗口（秒）。缺省 = 全程 */
  readonly start?: number;
  readonly end?: number;
  readonly uptime: UptimePolicy;
  /**
   * 条件：目标在结算时刻必须同时持有这些状态标记。
   *
   * 铃兰「画地为牢」只对**被停顿**的敌人生效，就是靠 `requires: ['stopped']` 表达；
   * 目标没有停顿标记时，这条脆弱不会进入目标时间轴。
   */
  readonly requires?: readonly TargetFlag[];
}

export interface TargetFlagDraft {
  readonly flag: TargetFlag;
  readonly src: string;
  readonly start?: number;
  readonly end?: number;
}

/** 目标在某一时刻的快照 */
export interface TargetState {
  readonly base: TargetProfile;
  readonly t: number;
  readonly def: number;
  readonly res: number;
  readonly artsFlatDamage?: number;
  /** 分伤害类型的等效脆弱%，含通用与对应类型脆弱的乘算结果。 */
  readonly fragility: Readonly<Record<DamageType, number>>;
  /** 分伤害类型的「目标伤害倍率」（客户端 DamageScale 节点），乘法叠加；缺省全 1 */
  readonly damageScale: Readonly<Record<DamageType, number>>;
  readonly defense?: TargetDefenseState;
  readonly flags: ReadonlySet<TargetFlag>;
  /** 血量口径（多人 Boss 下本地血量 ≠ 全队血量） */
  readonly hp: TargetHpView;
  readonly live: readonly TargetModifierDraft[];
  readonly notes: readonly string[];
}

/** 供「按血量百分比」类效果使用的血量视图 */
export interface TargetHpView {
  /** 客户端这一份 */
  readonly local: number;
  /** 全队/服务器那一份；单人时等于 local */
  readonly pooled: number;
  /** 百分比效果使用哪一份（默认 local） */
  readonly ratioBasis: 'local' | 'pooled';
  /** 按 ratioBasis 取出的基准血量 */
  readonly ratioBase: number;
  /** 本地血量与全队血量是否不一致（估算场景） */
  readonly ambiguous: boolean;
}

/** 时间化的目标：属性不再是常量，随 debuff 窗口变化 */
export interface TargetTimeline {
  readonly base: TargetProfile;
  at(t: number): TargetState;
}

export const emptyFragility = (): Record<DamageType, number> => ({
  physical: 0, arts: 0, true: 0, element: 0,
});

export const emptyDamageScale = (): Record<DamageType, number> => ({
  physical: 1, arts: 1, true: 1, element: 1,
});

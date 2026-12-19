import type { DamageType, Hit, HitBranch, HitTag } from '../../../domain/damage.ts';
import type { BasicAttackProfile, BasicSkillProfile } from '../../../domain/build.ts';
import type { Modifier } from '../../../domain/modifier.ts';
import type { TargetImmunity, TargetModifierDraft, TargetModifierKey } from '../../../domain/target.ts';

export type Element = 'nervous' | 'erosion' | 'necrosis' | 'anger';
export type ElementBurst = Element | 'burning2';

/**
 * 干员的**可调建模参数**（不是技能黑板值）。
 *
 * 用于表达「引擎无法从客户端读出来、但会显著改变 DPS 的口径」，
 * 例如维什戴尔的余震段数。UI 按这份声明渲染输入框，
 * 值经 `OperatorBuild.params` 合入 `effects` 后传给模型。
 */
export interface ParamSpec {
  readonly key: string;
  readonly label: string;
  /** 参数种类；缺省 `number`。`member` 为队伍成员下拉（取值为 slotId 或 `'self'`）。 */
  readonly kind?: 'number' | 'member';
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly default: number | string;
  /** 缺省使用下拉选项，宽范围的数值使用输入框。 */
  readonly input?: 'number';
  readonly optionLabels?: Readonly<Record<number, string>>;
  /** `member` 参数只列出地面位（MELEE）干员。 */
  readonly groundOnly?: boolean;
  /** 只在这个技能的配装中展示。 */
  readonly skillIndex?: 1 | 2 | 3;
  /** 取值含义说明，UI 用作提示。 */
  readonly note?: string;
}

export interface HitExpectation {
  /** 命中发生的期望次数。多目标随机选取按各目标的命中概率拆分。 */
  readonly weight?: number;
  readonly critical?: { readonly probability: number; readonly multiplier: number };
  /** 显式互斥分支（如不同倍率/类型的概率结果）；缺省时按单分支 weight 结算。 */
  readonly branches?: readonly HitBranch[];
}

export interface Strike {
  readonly type: DamageType;
  readonly scale: number;
  readonly tag: HitTag;
  readonly additional?: boolean;
  readonly precomputed?: boolean;
  readonly pen?: number;
  /** 本段额外的百分比穿透（0-100），按物/法分别给；见 `Hit.penPct`。 */
  readonly penPct?: { readonly phys?: number; readonly arts?: number };
  readonly flat?: number;
  readonly damageBounds?: Hit['damageBounds'];
  readonly expectation?: HitExpectation;
  /** 覆盖默认的 modelId；用于把同一干员的积雪/天赋等拆成独立伤害来源。 */
  readonly modelId?: string;
  /** 已发射的弹道按发射时的技能归属，null 表示发射时没有所属技能。 */
  readonly castIndex?: number | null;
  /** 延迟结算的攻击主击仍计入技能 DPH。 */
  readonly primaryAttack?: boolean;
  /**
   * 攻击力基准覆盖（卡面白值）。
   * 客户端 `_baseOnHostAtk: false` 的 BUFF 型伤害源用它代替实时面板攻击力。
   */
  readonly atkBase?: number;
  /** 独立于攻击方修饰器的预计算伤害，仍按目标抗性结算。 */
  readonly unattributed?: boolean;
  /** 预计算伤害保留来源与穿透属性，跳过攻击方伤害事件。 */
  readonly skipSourceEvents?: boolean;
  /** 显式标记客户端 NORMAL/SPLASH 伤害，供目标侧攻击触发效果使用。 */
  readonly normalAttack?: boolean;
  /** 独立于主攻击循环的攻击出手（如浮游单元锁敌攻击），推进攻击次数叠层。 */
  readonly countsAsAttack?: boolean;
  /** 返回本段实际扣掉的生命值，溢出与后续附伤不计入。 */
  readonly returnHpLoss?: boolean;
  /**
   * 本段是否走「弱点伤害」选型（客户端 `common_weak_damage` 系列 Buff）。
   *
   * 形意洞照把火陈的**全部**伤害（普攻/技能/剑气）变成弱点伤害，所以由干员在
   * 每一段上显式声明，而不是只看装备。选型在 `engine/target.ts` 里做，
   * 结算完的类型会写回事件，供 `byType` / 奥术 / 脆弱使用。
   */
  readonly weakness?: boolean;
}

export interface BattleActions {
  readonly time: number;
  readonly frameStep: number;
  readonly snapTime?: (time: number) => number;
  readonly targets: readonly number[];
  readonly allTargets?: () => readonly number[];
  readonly eliteTarget: boolean;
  readonly targetImmune?: (effect: TargetImmunity) => boolean;
  readonly targetBlockCount?: number;
  readonly targetMaxHp?: number;
  readonly blockedTargets?: () => readonly number[];
  readonly teamBlocksTarget?: (target: number) => boolean;
  readonly targetStopped?: (target: number) => boolean;
  readonly attack: (target: number, strike: Strike) => number;
  readonly debuff: (target: number, k: TargetModifierKey, amount: number, seconds: number, name: string,
    policy?: 'replace' | 'keepFirst') => void;
  readonly element: (target: number, kind: Element, amount: number) => void;
  readonly bursting: (target: number, kind?: ElementBurst) => boolean;
  /**
   * 累积灼燃损伤（与装备「灼燃维式重锤」同一条通道）。
   * `selfDealt` = 本次法术伤害量 × 灼燃比例；`footstepPerSecond` = 场上足迹每秒法术伤害 × 灼燃比例。
   * 爆发伤害记在 `modelId` 名下，默认累积在 0 号目标；返回本次是否触发爆发。
   */
  readonly accumulateBurning: (selfDealt: number, footstepPerSecond: number, modelId: string, target?: number, castIndex?: number | null) => { fired: boolean };
  /**
   * 全场灼燃损伤爆发的最近一次时间（任意来源：队友、装备、塔露拉自己）。
   * PRTS「我即火焰」触发条件是「全场敌人灼燃损伤爆发」，不限定来源。
   * 没有爆发时返回 -Infinity。
   */
  readonly lastBurningBurst: () => number;
  /** 伤害结算用的攻击力快照；存在时不随时间重新求值（S3 簇火的「缓存攻击力」）。 */
  readonly snapshotAtk: (target: number) => number;
  /**
   * 卡面（Deck.Card 快照）攻击力，不含技能/战中加成。
   *
   * 客户端 `AdvancedApplyDamage._baseOnHostAtk: false` 的分支走
   * `Deck.Card.ObscuredAttributesSnapshot::get_atk`，取的是这张卡的基础攻击力。
   * 塔露拉天赋2「足迹」就是这种 BUFF 型伤害源。
   */
  readonly cardAtk: () => number;
  readonly cold: (target: number, seconds: number, freeze?: boolean) => void;
  /** 给目标挂「停顿」标记（移动 -80%，不是眩晕）；铃兰凝滞师特性/脆弱条件用。 */
  readonly stop?: (target: number, seconds: number) => void;
  readonly loweredDef: (target: number) => boolean;
  readonly hp: (target: number) => number;
  readonly atk: (target: number) => number;
  readonly execute: (target: number) => void;
  readonly recover: (amount: number) => void;
  readonly splash: (target: number, radius: number) => readonly number[];
  readonly auraAnchor: () => { readonly slotId: string; readonly targets: (radius: number) => readonly number[] };
  readonly targetTile?: (target: number) => string | undefined;
  /** 当前漩涡/领域内目标；没有显式事件时为 undefined，由干员决定是否按全体近似 */
  readonly vortex?: readonly number[];
  /** 当前技力与单次消耗，供回技/强化治疗等使用 */
  readonly sp: number;
  readonly cost: number;
  readonly castIndex?: number;
  /** 消耗一批技能弹药。缺省为一发，耗尽时结束技能。 */
  readonly spendSkillRound?: (count?: number, deferFinish?: boolean) => boolean;
  /** 干员自补弹仍受技能弹药容量限制。 */
  readonly restoreSkillRounds: (amount: number) => void;
  readonly finishSpentSkill: () => void;
  /** 记录技能流失的生命比例。 */
  readonly loseLife: (ratio: number) => void;
  /** 当前攻击间隔（秒），受攻速影响；按需计算 */
  readonly interval: number;
  /** 当前攻击间隔按模拟逻辑帧就近取整。 */
  readonly attackPeriod: number;
  readonly attackSpeed?: number;
  /** 以干员站位和朝向为原点与前方的坐标。 */
  readonly targetOffset: (target: number) => { readonly row: number; readonly col: number } | undefined;
  /** 该干员这一场是否有显式 heal 事件（有则引擎走事件分支，干员不要自动回技） */
  readonly healEvents: boolean;
  /** 释放并立即结束一次技能，供强化治疗、反击等逻辑使用。 */
  readonly cast: () => void;
  /** 提前结束当前持续中的技能窗口。 */
  readonly finishSkill?: () => void;
  /** 延后下一次攻击至至少 `now + seconds`。 */
  readonly delayNextAttack?: (seconds: number) => void;
  /** 查询当前干员是否配置了指定类型的场景调度事件。 */
  readonly hasEventKind?: (kind: import('../../../domain/scenario.ts').BattleEvent['kind']) => boolean;
  /** 累加治疗量（只影响报告，不影响伤害） */
  readonly heal: (amount: number) => void;
  /** 本次施法后的技能窗口结束时间（窗口型支援用） */
  readonly windowEnd: number;
  /** 携带者当前攻击力 / 生命上限 / 防御力（不含鼓舞） */
  readonly selfAtk: number;
  readonly selfMaxHp: number;
  readonly selfDef: number;
  /** 推入一条窗口型鼓舞，window 自动为 [now, windowEnd] */
  readonly inspire: (mod: {
    readonly k: Modifier['k'];
    readonly v: number;
    readonly src: string;
    readonly group?: string;
    readonly ratio?: number;
  }) => void;
  /** 设置携带者的微尘层数（魔王 S2，已由干员闭包自持时可省） */
  readonly setDust?: (n: number) => void;
  readonly team?: TeamActions;
  readonly stun?: (target: number, seconds: number) => void;
  readonly hasIncomingHits?: (operatorIds: readonly string[]) => boolean;
  readonly activeCovenantStacks?: (id: string) => number;
  /** 原始盟约层数（不要求盟约已激活）；卫戍「按层数」类特质用。 */
  readonly covenantStacks?: (id: string) => number;
}

export interface BattleUnit {
  readonly slotId: string;
  readonly operatorId: string;
  readonly inRange: boolean;
  readonly active: boolean;
  readonly hasSkill: boolean;
  readonly skillReady: boolean;
  readonly spRatio: number;
  readonly offset?: { readonly row: number; readonly col: number };
}

export interface TeamActions {
  readonly self: string;
  readonly alive: boolean;
  /** 存活棋子，按场景中的创建顺序排列。 */
  readonly members: () => readonly BattleUnit[];
  readonly recover: (slotId: string, sp: number) => void;
  readonly tryCast: (slotId: string) => void;
  readonly marked: (slotId: string, key: string, own?: boolean) => boolean;
  /** 默认持续到显式清除，0 秒用于清除本来源的标记。 */
  readonly mark: (slotId: string, key: string, seconds?: number) => void;
  /** 同一来源重复施加时刷新。每满一秒扣除 decay，直至到期。`group` 用于「同类取最高」。 */
  readonly buff: (slotId: string, k: 'atkPct' | 'aspd', value: number, seconds: number, src: string, decay?: number, group?: string) => void;
}

export interface OperatorConfig {
  readonly index: number;
  readonly stage: number;
  readonly elite?: number;
  readonly level?: number;
  readonly golden?: boolean;
  readonly teamTalentTargets?: readonly string[];
  readonly moduleType?: string;
  readonly moduleAttributes?: Readonly<Record<string, number>>;
  readonly effects: Readonly<Record<string, number>>;
  /** 天赋 blackboard（按 build.state 取已解锁的最高精英档）。缺省为空。 */
  readonly talents?: Readonly<Record<string, number>>;
  readonly basicAttack?: BasicAttackProfile;
  readonly basicSkill?: BasicSkillProfile;
  /** 当前干员所在槽位（`member` 参数默认自己时使用）。 */
  readonly slotId?: string;
  /** 非数值参数（`kind: 'member'` 的 slotId / 'self'）。 */
  readonly paramChoices?: Readonly<Record<string, string>>;
}

/** 光环钩子的上下文。范围/职业由引擎查好后传入，干员不直接依赖数据层。 */
export interface AuraContext {
  /** 来源当前是否处于技能窗口 */
  readonly active: boolean;
  /** 受光环者的职业（由引擎从数据层查得） */
  readonly profession: string | null;
  /** 受光环者是否在来源的支援范围内（含自身） */
  readonly inRange: boolean;
  /** 光环来源是否就是受光环者本人。 */
  readonly self?: boolean;
  readonly operatorId?: string;
  readonly ammoSkill?: boolean;
  /** 场上（存活）指定职业的干员数量，含光环来源自己。 */
  readonly professionCount?: (profession: string) => number;
}

export interface OperatorMechanics {
  /** Optional offline timing. A numbered segment is an emission, before projectile travel. */
  readonly frameAttack?: {
    readonly profile: import('../../../timing/attack-frame-schedule.ts').AttackFrameProfile;
    /** Audited self mode buff. The model's cast time is its mount, after this owner's buff pass. */
    readonly modeBuff?: 'afterBuffTick';
    readonly alternateProfile?: import('../../../timing/attack-frame-schedule.ts').AttackFrameProfile;
    readonly form: (inSkill: boolean) => string;
    /** Omit when fire consumes the form's steady rows and owns its queued emissions. */
    readonly emit?: (ctx: BattleActions, form: string, segment: number,
      start: import('../../../timing/attack-frame-schedule.ts').AttackFrameStart) => void;
  };
  /** 该干员的可调建模参数，供 UI 渲染。 */
  readonly params?: readonly ParamSpec[];
  readonly canCast?: boolean;
  readonly chargeCount?: number;
  readonly instant?: boolean;
  /** 施法结束后效果独立持续，允许技能窗口内重新回技和施放。 */
  readonly lingeringEffect?: boolean;
  /**
   * 技能释放后的「阻回」秒数（`SP_RECOVER_STOPPED`）。
   *
   * 普通施法只延后回技。下次攻击类技能（`attackSkill`）用它设定本次动作的技能窗口，
   * 缺省沿用到下一次攻击的间隔。
   */
  readonly recoveryBlock?: (ctx: BattleActions) => number;
  readonly attackSkill?: boolean;
  readonly rounds?: number;
  /** 每次完成攻击消耗一发。 */
  readonly consumeRoundOnAttack?: boolean;
  /** 弹药用完后保留技能属性，直到在途的最后一发结算。 */
  readonly deferAmmoFinish?: boolean;
  /** 关技帧恰好到点的攻击先使用技能形态结算。 */
  readonly attackOnSkillEndFrame?: boolean;
  /** true 将下一击安排在开技帧，afterInterval 按技能形态重新等待一个攻击间隔。 */
  readonly resetAttackOnCast?: boolean | 'afterInterval';
  /** 开技指令与技能实际开始之间的入场动作。 */
  readonly castWindup?: number;
  readonly initialSp?: number;
  readonly initialSpOverride?: (ctx: { readonly eliteTarget: boolean }) => number;
  readonly initialModifiers?: (ctx: {
    readonly eliteTarget: boolean;
    readonly covenantStacks: (id: string) => number;
    readonly activeCovenantStacks: (id: string) => number;
  }) => readonly Modifier[];
  readonly teamSkillTalent?: {
    readonly recipients: readonly string[];
    readonly initialSp: number;
    readonly firstSkillAspd: number;
    readonly source: string;
  };
  readonly activeModifiers?: (casts: number) => readonly Modifier[];
  /**
   * 干员常驻特质（卫戍「战斗中」/天赋/模组被动）。
   *
   * 这是表达式注册表，避免在 `battle` 里堆 `if (short === ...)`：
   * 引擎每帧结算前把动态上下文传进来，干员自己产出 Modifier。
   */
  readonly traitModifiers?: (ctx: TraitContext) => readonly Modifier[];
  /** 来源参与伤害计算时，按本段命中的目标修正伤害。 */
  readonly modifyDamageHit?: (target: number, hit: Hit) => Hit;
  /** 对范围内敌人的持续减益，按当前技能状态与目标血量判断。 */
  readonly targetModifiers?: (ctx: { readonly active: boolean; readonly hpRatio: number;
    readonly blocked?: boolean }) => readonly TargetModifierDraft[];
  /** 对队友/自身的光环（炎息、自我修复、战术协同等）。范围与职业由引擎判断后传入。 */
  readonly auraModifiers?: (ctx: AuraContext) => readonly Modifier[];
  /** 技能中按友方各自生命上限每秒恢复。同组取最高，恢复不触发治疗次数效果。 */
  readonly auraRegeneration?: { readonly ratio: number; readonly group: string };
  /**
   * 攻击回复光环每隔返回的秒数给予 1 点技力，返回 0 表示不覆盖该干员。
   * 每个来源独立计时，技能期间或阻回期间只跳过当次回技。
   */
  readonly auraSpInterval?: (ctx: AuraContext) => number;
  /**
   * 光环：为受光环者的「自然回技」技能额外提供技力（SP/秒）。
   *
   * 与 `auraSpInterval`（攻击回复）分开；铃兰「技力光环·辅助」用这个。
   * 引擎在 `INCREASE_WITH_TIME` 分支调用，按来源取**最大值**（同类取最高），不是叠加。
   */
  readonly auraSpPerSecond?: (ctx: AuraContext) => number;
  readonly spRecoveryPerSecond?: (ctx: BattleActions) => number;
  /** 完成一次攻击后额外回复的技力（如术师 Y 模组命中精英/领袖 +1 技力）。 */
  readonly spOnAttack?: (ctx: BattleActions, ticket: boolean) => number;
  /** 侵蚀爆发持续时间的流逝加速加成（如克莱门莎阿戈尔特质）。 */
  readonly erosionSpeedBonus?: (stacks: (id: string) => number) => number;
  /** 自动施法前是否要求攻击范围内至少存在 1 个存活目标。 */
  readonly requiresTargetToCast?: boolean;
  /** 攻击目标过滤（如 Mon3tr S3 只打阻挡目标）。缺省用全部可用目标。 */
  readonly attackTargets?: (current: readonly number[], blocks: readonly number[]) => readonly number[];
  readonly targetInRange?: (offset: NonNullable<BattleUnit['offset']>) => boolean;
  /** 该干员未建模效果的提示，由引擎统一收集。 */
  readonly warnings?: (ctx?: { readonly hasEventKind: (kind: import('../../../domain/scenario.ts').BattleEvent['kind']) => boolean }) => readonly string[];
  /**
   * 该干员的**全部**伤害都是弱点伤害（形意洞照这类天赋）。
   *
   * 与逐段 `Strike.weakness` 的区别：本字段还要覆盖引擎自己产生的段
   * （装备追加命中、溅射、奥术附伤），客户端 `common_weak_damage` 对这些段同样生效。
   */
  readonly weaknessAll?: boolean;
  readonly fixedInterval?: number;
  /**
   * 释放有持续时间的技能时，额外延长技能窗口（秒）。
   *
   * 丰川祥子「Fever」：满条后下一次释放技能进入 20 秒 Fever，Fever 期间技能持续开启、
   * 且这 20 秒计入技能时长（PRTS：进入 Fever 前正在释放的持续类技能暂停计时，直至 Fever 结束）。
   * 引擎在 `cast()` 里把 `end` 加上本值。
   */
  readonly skillExtend?: (ctx: BattleActions) => number;
  /** Whether this form has a recurring attack cycle, independent of temporary attack locks. */
  readonly attacksInMode?: (active: boolean) => boolean;
  readonly canAttack: (active: boolean) => boolean;
  readonly canAttackWithoutEnemies?: () => boolean;
  readonly fire: (ctx: BattleActions, active: boolean, emissions?: readonly number[]) => void;
  readonly start?: (ctx: BattleActions) => void;
  /** 需要至少一个有效技能目标时，在消耗技力之前检查。 */
  readonly canStart?: (ctx: BattleActions) => boolean;
  readonly onTeamSkillStart?: (ctx: BattleActions, slotId: string) => void;
  /** 每轮触发一次，传入请求消耗的发数，包含自身消耗。 */
  readonly onTeamAmmoSpent?: (ctx: BattleActions, count: number) => void;
  readonly onTeamHitBy?: (ctx: BattleActions, slotId: string, target: number, type?: DamageType) => void;
  readonly onEnemyDefeated?: (ctx: BattleActions, target: number, sourceSlotId: string, hit: Hit) => void;
  /** 结算目标侧普通／溅射命中触发的效果，伤害权重含命中概率。 */
  readonly onTeamAttack?: (ctx: BattleActions, target: number, operatorId: string, weight: number, sourceSlotId: string) => void;
  readonly updateAfterDeath?: boolean;
  /** 该干员受到攻击（scenario `hit-by` 事件）时触发，用于受击反击/叠层。 */
  readonly onHitBy?: (ctx: BattleActions, target: number, damage?: number, type?: DamageType) => void;
  readonly onSummonHitBy?: (ctx: BattleActions, target: number, damage?: number, type?: DamageType) => void;
  /** 收到显式 heal 事件时触发的干员专属逻辑（如 Mon3tr 强化治疗/回技）。 */
  readonly onHealEvent?: (ctx: BattleActions, event: { readonly recipients: readonly string[]; readonly reconstruction?: boolean }) => void;
  /** 收到 lethal-hit 事件时触发的干员专属逻辑。 */
  readonly onLethalHit?: (ctx: BattleActions, active: boolean) => void;
  /** 干员专属场景事件分发（如 dust-hit、snow-enter、snow-exit）。 */
  readonly onBattleEvent?: (ctx: BattleActions, event: import('../../../domain/scenario.ts').BattleEvent, active: boolean) => void;
  /** 灼燃进入冷却前的动作（客户端事件 81）。 */
  readonly beforeBurningBurst?: (ctx: BattleActions, active: boolean) => void;
  /** 一个存活目标开始元素爆发（客户端事件 69）。 */
  readonly onElementBurst?: (ctx: BattleActions, target: number, kind: ElementBurst, active: boolean) => void;
  readonly onDamageDealt?: (ctx: BattleActions, target: number, hit: Hit, artsDamage: number, weight: number, castIndex: number | null) => void;
  /** 整场战斗开始前调用一次（常驻鼓舞等，不依赖施法）。 */
  readonly battleStart?: (ctx: BattleActions) => void;
  /** 技能释放完成后（此时 a.end 已确定），用于窗口型鼓舞等 */
  readonly cast?: (ctx: BattleActions) => void;
  /** 开技状态和同帧支援就绪后，处理开场伤害或依赖实时攻速的首击时点。 */
  readonly afterCast?: (ctx: BattleActions) => void;
  /** 到期的支援效果，在本帧普通攻击及在途命中前处理。 */
  readonly updateSupport?: (ctx: BattleActions, active: boolean) => void;
  readonly skillFinished?: (ctx: BattleActions) => void;
  readonly update?: (ctx: BattleActions, active: boolean, dt: number) => void;
}

/** 特质钩子的动态上下文。静态数据（stage / moduleType / effects）由工厂闭包持有。 */
export interface TraitContext {
  readonly state: 'normal' | 'golden';
  /** 当前结算时刻（秒）。时间相关的特质（如停攻线性增伤）必须用它，不要维护可变层数。 */
  readonly at: number;
  /** 范围内存活友方数（不含自己）。按需计算，避免每次命中都遍历队伍。 */
  readonly alliesInRange: () => number;
  /** 盟约层数查询 */
  readonly stacks: (id: string) => number;
  /**
   * 携带者当前是否正在阻挡敌人。
   *
   * 赤刃明霄陈 X 模组「未阻挡敌人时攻击速度+8」需要它；没有显式 block 事件时
   * 恒为 false（木桩默认不阻挡），干员应把该假设写进 warnings。
   */
  readonly blocking: boolean;
  /**
   * 当前存活敌人数（假定都在攻击范围内）。
   *
   * 丰川祥子模组「攻击范围内存在 2 名及以上敌人时攻击速度+12」需要按目标数判定；
   * 未提供时按 1（单木桩）处理。
   */
  readonly enemyCount?: number;
  readonly targetBursting?: boolean;
}

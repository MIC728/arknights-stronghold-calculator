import data from './json/operator-kits.json' with { type: 'json' };
import membershipData from './json/membership.json' with { type: 'json' };
import type { BasicAttackProfile, BasicSkillProfile, OperatorBuild, OperatorState } from '../domain/build.ts';
import { emptySkillScheme } from '../domain/build.ts';
import { defaultCultivationTier, getPotential } from './store.ts';

export type SkillIndex = 1 | 2 | 3;
export type ModuleStage = 0 | 1 | 2 | 3;
export type Values = Readonly<Record<string, number>>;

export interface KitSkill {
  readonly skillId: string;
  readonly name: string;
  readonly rank: 4 | 7;
  readonly duration: number;
  readonly spCost: number;
  readonly initSp: number;
  readonly spType: string;
  readonly effects: Values;
  readonly basic?: BasicSkillProfile;
}

interface KitModule {
  readonly name: string;
  readonly type: string;
  readonly stages: readonly Values[];
}

export interface KitOperator {
  readonly tier: number;
  /** 自选外援可占用的等阶。 */
  readonly diyTiers?: readonly (5 | 6)[];
  readonly defaultSkill: SkillIndex;
  readonly defaultModule: string | null;
  readonly moduleStage: ModuleStage;
  readonly progress?: Readonly<Record<OperatorState, Pick<OperatorBuild, 'elite' | 'level'>>>;
  readonly basicAttack?: BasicAttackProfile;
  /** 自持有养成档。原型干员不可获得，没有模拟配置的 10% 白值 → 'none'。 */
  readonly ownCultivation?: 'none' | 'level60';
  readonly bonds: readonly string[];
  readonly teamTalentTargets?: readonly string[];
  readonly traits: readonly [string, string];
  /** 战斗中按指定盟约的合计层数，每满一档获得一次百分比加攻。 */
  readonly stackAttack?: Readonly<Record<OperatorState, {
    readonly bonds: readonly string[];
    readonly divisor: number;
    readonly attackPct: number;
  }>>;
  /** 天赋 blackboard：普通 / 精锐各取已解锁的最高精英档（0 潜）。 */
  readonly talents?: {
    readonly normal: Values;
    readonly golden: Values;
  };
  /**
   * 潜力天赋覆盖：索引 = 潜力 0..max 的天赋数值。来自 `potentials.json`。
   * `kitLoadout` 将其**合并**到 `talents` 基线之上（不替换），只覆盖同名 key。
   */
  readonly potentialTalents?: {
    readonly normal: readonly Values[];
    readonly golden: readonly Values[];
  };
  readonly modules: Readonly<Record<string, KitModule>>;
  readonly skills: readonly (readonly [KitSkill, KitSkill])[];
}

const operators = new Map(Object.entries(data.operators as unknown as Record<string, KitOperator>));
export const getOperatorKit = (id: string) => operators.get(id);

/** 干员 id 的 short（`char_485_pallas` → `pallas`），与 buff `src` 的 `talent:pallas` 一致。 */
export const operatorShort = (id: string): string => id.split('_').at(-1) ?? id;

/** short → kits。供来源名称解析（`module:pallas`、`skill:pallas.s3`）使用。 */
const kitsByShort = new Map<string, KitOperator>(
  [...operators].map(([id, kit]) => [operatorShort(id), kit]),
);
export const getKitByShort = (short: string): KitOperator | undefined => kitsByShort.get(short);
const automaticSkills = new Set(data.automaticSkills);
const passiveSkills = new Set(data.passiveSkills);
const ammoSkills = new Set(data.ammoSkills);
export const kitUsesAmmo = (id: string) => ammoSkills.has(id);
/** 客户端原生触发方式，供只支持手动或非被动技能的支援判断。 */
export const kitSkillType = (id: string) => passiveSkills.has(id) ? 'passive'
  : automaticSkills.has(id) ? 'automatic' : 'manual';

// 客户端以负值直接缩短基础攻击间隔，且开技的 SwitchMode 设置 restartFSM=true。
// 这里只收录可用普通攻击调度估算首击的限时输出技能。有独立起手的模型可覆盖这条规则。
const shorterAttackRestarts = new Set([
  'skchr_acrbot_1', 'skchr_amgoat_3', 'skchr_bgsnow_3', 'skchr_billro_2', 'skchr_closur_3',
  'skchr_halo2_3', 'skchr_jesca2_2', 'skchr_mantra_2', 'skchr_siege2_3', 'skchr_sntlla_2',
  'skchr_veen_2', 'skchr_wisdel_2',
]);
export const kitRestartsShorterAttack = (skillId: string) => shorterAttackRestarts.has(skillId);

const seasonMembership = new Map(Object.entries(membershipData.membership as Record<string, readonly string[]>));
export const seasonCovenantIds = (id: string) => getOperatorKit(id)?.bonds ?? seasonMembership.get(id) ?? [];

/** 选定模组与档位；技能选择与模组无关，单独给 resolveStats 这类不带技能上下文的路径用。 */
export function kitModuleSelection(build: OperatorBuild, operator: KitOperator) {
  const golden = build.state === 'golden';
  const moduleId = build.moduleId !== undefined ? build.moduleId : build.modules[0] ?? operator.defaultModule;
  if (moduleId && !Object.hasOwn(operator.modules, moduleId)) throw new Error(`未知模组：${moduleId}`);
  const stage = golden && moduleId ? build.moduleStage ?? operator.moduleStage : 0;
  const module = stage && moduleId ? operator.modules[moduleId] : undefined;
  return { moduleId, stage, module, attributes: module?.stages[stage - 1] };
}

/** 模组固定属性；无棋子数据、普通或无模组返回 undefined。 */
export function kitModuleAttributes(build: OperatorBuild): Values | undefined {
  const operator = operators.get(build.operatorId);
  return operator ? kitModuleSelection(build, operator).attributes : undefined;
}

/** 默认模组由棋子配置决定，明确指定 Stg.0 或 moduleId=null 时不装模组。 */
export function kitLoadout(build: OperatorBuild, operator: KitOperator, activeSkill?: string) {
  const short = build.operatorId.split('_').at(-1);
  const golden = build.state === 'golden';
  const rank = golden ? 7 : 4;
  const match = activeSkill?.match(new RegExp(`^${short}\\.s([123])(?:\\.r([47]))?$`));
  if (activeSkill && (!match || (match[2] && Number(match[2]) !== rank))) {
    throw new Error(`技能 ${activeSkill} 与 ${build.operatorId} Rank ${rank} 不匹配`);
  }
  const index = Number(match?.[1] ?? build.skillIndex ?? build.skillScheme.rules[0]?.skillIndex ?? operator.defaultSkill);
  const skill = operator.skills[index - 1]?.[golden ? 1 : 0];
  if (!skill) throw new Error(`未知技能编号：${index}`);
  const { stage, module, attributes } = kitModuleSelection(build, operator);
  const stateKey = build.state === 'golden' ? 'golden' : 'normal';
  return { index: index as SkillIndex, skill, stage, module,
    attributes,
    talents: resolveTalents(build, operator, stateKey),
    id: `${short}.${build.state}.s${index}.${module?.type ?? 'm'}${stage}`,
  };
}

/**
 * 选定潜力档下生效的天赋数值。
 *
 * 保留 kits 的基线 `operator.talents`，再叠加 `potentials.json` 中该潜力的
 * 覆盖值（同名 key 覆盖，其余保留）。潜力 clamp 到 `0..min(5, max)`；
 * 原始表无潜力数据的干员（max 0）不回退、不报错。
 */
export function resolveTalents(
  build: OperatorBuild,
  operator: KitOperator,
  stateKey: 'normal' | 'golden',
): Values {
  const base = operator.talents?.[stateKey] ?? {};
  const entry = getPotential(build.operatorId);
  const levels = entry?.talents?.[stateKey];
  if (!levels || levels.length === 0) return base;
  const top = Math.min(entry.max, levels.length - 1);
  const level = Math.max(0, Math.min(top, Math.floor(build.potential || 0)));
  const override = levels[level]?.values;
  return override ? { ...base, ...override } : base;
}

/** 创建卫戍协议棋子配装，可从返回值继续覆盖装备或技能方案。 */
export function createKitBuild(operatorId: string, state: OperatorState, skillIndex?: SkillIndex,
  moduleId?: string | null): OperatorBuild {
  const operator = operators.get(operatorId);
  if (!operator) throw new Error(`未知棋子干员：${operatorId}`);
  const ownCultivation = operator.ownCultivation ?? 'level60';
  const build: OperatorBuild = {
    operatorId, state,
    ...(operator.progress?.[state] ?? { elite: 2, level: state === 'golden' ? 60 : 1 }),
    modules: [], skillIndex: skillIndex ?? operator.defaultSkill, equipment: [],
    potential: 0, skillScheme: emptySkillScheme(),
    ownCultivation,
    // 普通干员默认最高养成档；原型干员不可获得，固定 0（不提升）。
    cultivationTier: ownCultivation === 'none' ? 0 : defaultCultivationTier().cultivateNum,
    ...(moduleId !== undefined ? { moduleId } : {}),
  };
  kitLoadout(build, operator);
  return build;
}

/** 模式内所有普通、精锐无模组与精锐可选模组组合。技能数按干员实际配置（原型干员可能只有 1 个）。 */
export function kitVariants(operatorId: string) {
  const operator = operators.get(operatorId);
  if (!operator) throw new Error(`未知棋子干员：${operatorId}`);
  const skills = operator.skills.map((_, i) => (i + 1) as SkillIndex);
  return skills.flatMap((index) => [
    createKitBuild(operatorId, 'normal', index, null),
    ...[null, ...Object.keys(operator.modules)].map((id) => createKitBuild(operatorId, 'golden', index, id)),
  ].map((build) => ({ build, ...kitLoadout(build, operator) })));
}

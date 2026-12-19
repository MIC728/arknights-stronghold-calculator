/**
 * 卫戍协议 DPS 计算器 —— 公共入口
 *
 * 分层：
 *   domain(类型与纯函数) ← time/timing/data(帧、时钟与静态表) ← resolve(属性与钩子)
 *   ← attack(干员模型) ← engine(逐帧战斗/伤害/报告)
 *
 * UI 只应依赖这个入口。
 */
export * from './domain/index.ts';

export { calculate, calculateTeam, calculateTeamWithPeaks } from './engine/evaluate.ts';
export type { CalculateInput } from './engine/evaluate.ts';

export { createClock, phaseWindows, phaseSpans } from './time/clock.ts';
export {
  applyRounding, roundHalfToEven, snapIntervalSeconds, snapTimeSeconds,
} from './time/quantize.ts';

export {
  mitigate, buildTargetTimeline, staticTargetTimeline, baseTargetState,
} from './engine/target.ts';
export { maxWindowDamage, metricsOf } from './engine/aggregate.ts';
export type { TimedDamage, MetricsOptions } from './engine/aggregate.ts';

export { resolveStats, collectModifiers, fold } from './resolve/pipeline.ts';
export type { ResolveRequest } from './resolve/pipeline.ts';
export {
  covenantModifiers, covenantTargetDrafts, unimplementedCovenants,
} from './resolve/covenant-hooks.ts';

export * as store from './data/store.ts';
export { bosses, modesForBoss, resolveBoss, bossImmunityLabels } from './data/bosses.ts';
export type { BossParty, BossSelection } from './data/bosses.ts';
export { kitVariants, createKitBuild, getOperatorKit } from './data/kits.ts';
export { activeCovenants, covenantTiers, estimateUrsusStacks } from './resolve/covenant-state.ts';
export type * from './data/types.ts';

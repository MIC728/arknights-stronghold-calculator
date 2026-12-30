/**
 * 引擎适配层。UI 只依赖这里，不直接 import 引擎内部。
 *
 * 场景语义（重要）：
 *   卫戍协议里每个回合都是**独立的一场战斗**，道中轮与领袖轮不是首尾相接的
 *   一段连续时间轴。所以这里不累加回合，只算**单段相位**，且从 t = 0 开始。
 *   默认只算 Boss：20fps、240 秒（软上限之后仍可继续打，时长可调）。
 */
import { calculateTeamWithPeaks } from '../../../src/index.ts';
import type { CalculateInput } from '../../../src/engine/evaluate.ts';
import type { SamplingQuality } from '../../../src/domain/calculate-input.ts';
import * as store from '../../../src/data/store.ts';
import { resolveBoss } from '../../../src/data/bosses.ts';
import type { BossSelection } from '../../../src/data/bosses.ts';
import { kitLoadout, getOperatorKit } from '../../../src/data/kits.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../../../src/domain/scenario.ts';
import type { TerminalHammerMode } from '../../../src/domain/scenario.ts';
import { SPECIAL_HEAVY_HAMMERS } from '../../../src/domain/equipment.ts';
import { emptySkillScheme } from '../../../src/domain/build.ts';
import type { CovenantState, EquipmentInstance, OperatorBuild } from '../../../src/domain/build.ts';
import type { DpsBucket, DpsReport, PanelSnapshot as EnginePanelSnapshot, PeakHitSummary, SamplingReport, SkillRoundSample, TeamPeak } from '../../../src/domain/report.ts';
import type { Phase, TickRate } from '../../../src/domain/scenario.ts';
import type { TeamInput, TeamMember } from '../../../src/domain/team.ts';
import type { CustomBuffInput } from '../../../src/domain/custom-buff.ts';
import type { Draft, DraftMember } from '../state/draft.ts';
import { memberLabels } from '../state/draft.ts';
import { dmgUpGroupFor, presetOf } from '../buff-presets.ts';
import {
  activeCovenants,
  covenantTiers,
  receivesCovenant,
} from '../../../src/resolve/covenant-state.ts';

export { covenantTiers };
export { bossImmunityLabels, bosses, modesForBoss } from '../../../src/data/bosses.ts';
export type { TargetDefense } from '../../../src/domain/target.ts';

export type { SamplingQuality };
export type SamplingMode = SamplingQuality | 'off';

/** 默认采样精度：移动端默认快速，桌面端默认均衡。 */
export function defaultSamplingQuality(): SamplingQuality {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(max-width: 768px), (pointer: coarse)').matches) return 'low';
  }
  return 'medium';
}

export type PhaseKind = 'boss' | 'wave';

/** 道中 30fps，领袖轮 20fps（PRTS 相位帧率） */
export const BOSS_TICK: TickRate = 20;
export const WAVE_TICK: TickRate = 30;

export const tickOf = (phase: PhaseKind): TickRate => (phase === 'boss' ? BOSS_TICK : WAVE_TICK);
/** 一帧 = 多少秒。曲线按这个粒度出点。 */
export const frameOf = (phase: PhaseKind): number => 1 / tickOf(phase);

export interface ScenarioSettings {
  /** 只算单段：Boss（默认）或道中 */
  phase: PhaseKind;
  /** 该相位时长（秒）。Boss 默认 240 */
  duration: number;
  targetDef: number;
  targetRes: number;
  targetHp: number;
  boss?: BossSelection;
  ursusKills: number;
  ursusStacksPerKill: number | null;
  steadfastUptime: number | null;
  /** 元素爆发加伤的覆盖率估计（%），null = 100% */
  elementBurstCoverage: number | null;
  /** 异常状态加伤的覆盖率估计（%），null = 100% */
  abnormalCoverage: number | null;
  /** 麻痹状态覆盖率（%），null = 100%；电流锤穿防/穿抗按线性折算 */
  paralysisCoverage: number | null;
  /** 莱塔尼亚 6 人乐部攻速估计，null = 默认 100 */
  lethania6Aspd: number | null;
  /** 手动指定卡西米尔的开战部署次数，缺省自动。 */
  kazimierzExtraDeployments?: number;
  /** 不屈 3 人档：按该周期近似「地面干员被击倒」，给全队 +5 SP（秒）。null = 关闭。 */
  indomKnockoutInterval: number | null;
  /** 终极维式重锤：自动识别场上其他锤，或使用默认特殊锤组合。 */
  terminalHammerMode: TerminalHammerMode;
  /** manual 模式下勾选吃的特殊锤 itemId。 */
  terminalHammers: string[];
  /** 临时模式：单发伤害 > 30 万时整段清 0（含期望命中，按加权前单发伤害判定）。 */
  damageCapZero?: boolean;
  /** 关闭时迅捷取回技期望，六炎走固定单场。 */
  sampling?: SamplingMode;
}

export const defaultSettings = (): ScenarioSettings => ({
  phase: 'boss',
  duration: 240,
  targetDef: 300,
  targetRes: 30,
  targetHp: 1e9,
  boss: { bossId: 'boss_1', modeId: 'mode_multi_abyss', players: 4 },
  ursusKills: 0,
  ursusStacksPerKill: null,
  steadfastUptime: null,
  elementBurstCoverage: null,
  abnormalCoverage: null,
  paralysisCoverage: null,
  lethania6Aspd: null,
  indomKnockoutInterval: null,
  terminalHammerMode: 'auto',
  terminalHammers: [...SPECIAL_HEAVY_HAMMERS],
  damageCapZero: false,
  sampling: defaultSamplingQuality(),
});

export const phaseLabel = (phase: PhaseKind): string =>
  phase === 'boss' ? '领袖轮' : '道中轮';

/** 单段相位的时长上限，避免用户填出天文数字把浏览器卡死 */
export const MAX_DURATION = 900;
export const MIN_DURATION = 10;

export function phasesOf(settings: ScenarioSettings): Phase[] {
  const duration = Math.min(MAX_DURATION, Math.max(MIN_DURATION, settings.duration));
  return [{ kind: settings.phase, tickRate: tickOf(settings.phase), duration }];
}

export const selectedBoss = (settings: ScenarioSettings) =>
  settings.phase === 'boss' && settings.boss ? resolveBoss(settings.boss) : undefined;

const clampPotential = (value: unknown): number => {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : 0;
  return Math.max(0, Math.min(5, n));
};

/**
 * 解析成员生效的潜力与自持有养成档。
 *
 * `team` 模式（缺省）用草稿级的 `teamPotential` / `teamCultivationTier`；
 * `per` 模式用成员各自的 `potential` / `cultivationTier`。
 * 旧草稿缺字段时全部回退默认值（潜力 0 / 最高养成档）。
 */
export function effectiveBuildSettings(
  member: DraftMember,
  draft?: Pick<Draft, 'potentialMode' | 'teamPotential' | 'teamCultivationTier'>,
): { potential: number; cultivationTier: number } {
  const defaultTier = store.defaultCultivationTier().cultivateNum;
  const mode = draft?.potentialMode ?? 'team';
  if (mode === 'team') {
    return {
      potential: clampPotential(draft?.teamPotential ?? 0),
      cultivationTier: draft?.teamCultivationTier ?? defaultTier,
    };
  }
  return {
    potential: clampPotential(member.potential),
    cultivationTier: member.cultivationTier ?? defaultTier,
  };
}

export function toBuild(member: DraftMember, draft?: Draft): OperatorBuild | null {
  if (!member.operatorId) return null;
  const equipment: EquipmentInstance[] = member.equipment
    .filter((e) => e.itemId)
    .map((e) => {
      const def = store.getEquipment(e.itemId);
      // 单档装备没有进阶；把 UI 残留的 grade:2 收回 1，避免静默回退。
      const grade = def && !store.equipmentHasGrade(def, e.grade) ? 1 : e.grade;
      return { source: e.source, itemId: e.itemId, grade };
    });
  const { potential, cultivationTier } = effectiveBuildSettings(member, draft);

  const build: OperatorBuild = {
    operatorId: member.operatorId,
    state: member.state,
    level: member.level,
    elite: member.elite,
    modules: member.modules,
    moduleStage: member.moduleStage,
    potential,
    cultivationTier,
    equipment,
    skillScheme: emptySkillScheme(),
    ...(member.params && Object.keys(member.params).length ? { params: member.params } : {}),
  };
  const kit = getOperatorKit(member.operatorId);
  if (!kit) return build;
  return {
    ...build,
    ownCultivation: kit.ownCultivation ?? 'level60',
    skillIndex: kitLoadout(build, kit, member.activeSkill ?? undefined).index,
  };
}

/** 使用同一套盟约归属判定，含调和及变形同构体。 */
export function canDevour(member: DraftMember, state: CovenantState): boolean {
  if (member.away || state.id !== 'egirShip') return false;
  const build = toBuild(member);
  return !!build && receivesCovenant({ slotId: member.slotId, build, role: 'support' }, state);
}

export function toCovenants(draft: Draft): CovenantState[] {
  const out: CovenantState[] = [];
  for (const c of draft.covenants) {
    if (!store.getCovenant(c.id)) continue;
    const tiers = covenantTiers(c.id);
    out.push({
      id: c.id,
      // 没有层数概念的盟约直接按 0 层处理，不把 UI/CV 的脏值带进结算。
      stacks: store.covenantUsesStacks(c.id) ? Math.max(0, c.stacks) : 0,
      active: c.active,
      contributors: c.active ? tiers[(c.level ?? 1) - 1] ?? tiers[0]! : 0,
    });
  }
  const members = draft.members.flatMap((m) => m.operatorId && store.getOperator(m.operatorId)
    ? [{ build: { operatorId: m.operatorId, state: m.state,
        equipment: m.equipment.filter((e) => e.itemId).map((e) => ({
          source: e.source, itemId: e.itemId, grade: e.grade,
        })) } }] : []);
  const goldenCount = members.filter((m) => m.build.state === 'golden').length;
  return [...activeCovenants(members, out, goldenCount, draft.covenantMode ?? 'auto').values()];
}

function buildInput(
  draft: Draft,
  settings: ScenarioSettings,
  team: TeamInput,
): CalculateInput {
  // 关闭的、模板找不到的都直接丢弃；弱点伤害是纯开关，value 由引擎忽略。
  const labels = memberLabels(draft.members);
  const slotIdByMemberKey = new Map<string, string>();
  for (const [slotId, entry] of labels) slotIdByMemberKey.set(entry.key, slotId);
  const customBuffs = (draft.buffs ?? []).flatMap((b) => {
    if (!b.enabled) return [];
    const preset = presetOf(b.presetId);
    if (!preset) return [];
    const mode: 'percent' | 'flat' = b.valueMode ?? preset.valueModes?.[0] ?? 'percent';
    // 额外伤害单独处理：没有伤害类型即无效，直接跳过，避免脏数据进引擎。
    const isExtra = preset.kind === 'extraDamage';
    if (isExtra && !b.damageType) return [];
    const flatStage: 'base' | 'final' = b.flatStage === 'final' ? 'final' : 'base';
    const kind = mode === 'flat'
      ? (flatStage === 'final' && preset.flatFinalKind ? preset.flatFinalKind : preset.flatKind ?? preset.kind)
      : preset.kind;
    // 作用范围：新的 members（memberKey）与旧的 operators（operatorId）都映射成 slots。
    // 指定范围没有匹配到任何上阵干员时直接跳过该 Buff，不能静默回退到全队。
    let scope: CustomBuffInput['scope'] = { mode: 'all' };
    if (!preset.global && b.scope.mode === 'members') {
      const slotIds = b.scope.memberKeys.flatMap((key) => { const slotId = slotIdByMemberKey.get(key); return slotId ? [slotId] : []; });
      if (!slotIds.length) return [];
      scope = { mode: 'slots', slotIds };
    } else if (!preset.global && b.scope.mode === 'operators') {
      const ids = b.scope.operatorIds;
      const slotIds = draft.members.flatMap((m) => m.operatorId && ids.includes(m.operatorId) ? [m.slotId] : []);
      if (!slotIds.length) return [];
      scope = { mode: 'slots', slotIds };
    }
    const extraMode: 'direct' | 'hit' = b.extraMode ?? 'direct';
    // dmg_up：合并后的「造成伤害提升」用用户选的伤害类型（undefined = 通用），
    // 分组键按类型映射到旧模板的组，保持「同组取最高」的语义不变。
    const isDmgUp = preset.id === 'dmg_up';
    const dmgUpType = isDmgUp ? b.damageType : undefined;
    const isFragility = preset.kind === 'fragility';
    // 伤害类型：额外伤害、dmg_up 与脆弱用用户选择；其它模板沿用预设自带类型。
    const resolvedDamageType = isExtra || isDmgUp || isFragility ? b.damageType : preset.damageType;
    // 分组：dmg_up 按类型映射；其它模板沿用预设 group。
    const resolvedGroup = isDmgUp ? dmgUpGroupFor(dmgUpType) : preset.group;
    return [{
      // Include the preset label in the internal source id so result tables can
      // render 「攻击力提升」 instead of the raw `user:buff_<uuid>` key.
      id: `${preset.label}:${b.id}`,
      kind,
      value: kind === 'weakness' ? 1 : b.value,
      ...(resolvedDamageType ? { damageType: resolvedDamageType } : {}),
      // 无视防御/法抗：百分比或固定点数，走攻击方侧。
      ...(kind === 'ignoreDef' || kind === 'ignoreRes' ? { targetMode: mode } : {}),
      ...(preset.kind === 'targetShred'
        ? { targetStat: preset.targetStat, targetMode: mode }
        : {}),
      // 额外伤害：直伤 / 独立命中。自定义额外伤害恒为不互相触发（引擎铁律），不再传 propagate。
      ...(isExtra ? { extraMode } : {}),
      ...(resolvedGroup && kind !== 'atkAdd' && kind !== 'atkFinalAdd' ? { group: resolvedGroup } : {}),
      scope,
    }];
  });
  return {
    team,
    scenario: {
      phases: phasesOf(settings),
      target: selectedBoss(settings)?.target ?? { def: settings.targetDef, res: settings.targetRes, hp: settings.targetHp },
      battle: { resetEachPhase: true, steadfastUptime: settings.steadfastUptime == null
        ? undefined : settings.steadfastUptime / 100,
        coverage: {
          elementBurst: settings.elementBurstCoverage == null ? undefined : settings.elementBurstCoverage / 100,
          abnormal: settings.abnormalCoverage == null ? undefined : settings.abnormalCoverage / 100,
          paralysis: settings.paralysisCoverage == null ? undefined : settings.paralysisCoverage / 100,
        },
        lethania6Aspd: settings.lethania6Aspd == null ? undefined : settings.lethania6Aspd,
        kazimierzExtraDeployments: settings.kazimierzExtraDeployments,
        indomKnockoutInterval: settings.indomKnockoutInterval ?? undefined,
        terminalHammer: {
          mode: settings.terminalHammerMode ?? 'auto',
          hammers: settings.terminalHammers ?? [],
        },
        damageCapZero: settings.damageCapZero === true },
      rounding: DEFAULT_ROUNDING,
      formula: DEFAULT_FORMULA,
    },
    covenants: toCovenants(draft),
    covenantMode: draft.covenantMode ?? 'auto',
    customBuffs,
    ursusEstimate: {
      kills: settings.ursusKills,
      ...(settings.ursusStacksPerKill !== null
        ? { stacksPerKill: settings.ursusStacksPerKill }
        : {}),
    },
    // 逐帧分桶：一帧一桶，曲线上才能真正看到爆发节奏
    bucketSeconds: frameOf(settings.phase),
    includeSkillRounds: true,
    ...(settings.sampling ? { sampling: settings.sampling } : {}),
  };
}

export interface MemberResult {
  readonly slotId: string;
  readonly operatorId: string;
  readonly name: string;
  readonly report: DpsReport;
}

export const PEAK_WINDOWS = [1, 2, 3, 4, 5] as const;
export type PeakWindow = typeof PEAK_WINDOWS[number];

export function observedSkillDps(report: DpsReport): number | null {
  const sample = report.skillDamage;
  return sample && sample.end > sample.start ? sample.damage / (sample.end - sample.start) : null;
}

export interface SamplingSummary {
  readonly method: SamplingReport['method'];
  readonly samples: number;
  readonly budget: number;
  readonly effectiveDraws: number;
  readonly representativeIndex: number;
  readonly representativeCleared: boolean;
  readonly representativeRanges: SamplingReport['representativeRanges'];
  readonly combatDuration: number;
  readonly clearProbability: number;
  readonly meanClearDuration: number | null;
  readonly team: SamplingReport['team'];
  /** 代表战斗本场总伤害与本场交战时长（对应时间轴曲线积分与排轴明细）。 */
  readonly representativeDamage: number;
  readonly representativeDuration: number;
}

export interface EvaluateResult {
  readonly members: readonly MemberResult[];
  readonly errors: readonly { slotId: string; message: string }[];
  /** 完整相位时长（秒），用于时间轴和相位平均。 */
  readonly duration: number;
  /** 击破时停止计时，全队和各成员的稳态 DPS 共用；开启概率采样时为平均交战时长。 */
  readonly combatDuration: number;
  /** 帧长（秒） */
  readonly frameSeconds: number;
  readonly frameCount: number;
  /** 开启采样且存在有效随机分支时的全队概率统计。 */
  readonly sampling?: SamplingSummary;
  /** 合计指标 */
  readonly totals: {
    readonly steadyDps: number;
    readonly peaks: readonly TeamPeak[];
    readonly maxHit: number;
    readonly maxHitDetail?: PeakHitSummary & {
      readonly slotId: string;
      readonly name: string;
      readonly skillName: string | null;
    };
    readonly battleDamage: number;
  };
}

/**
 * 从同一场整队模拟读取各成员报告。遇到无效输入时保留逐成员的错误提示。
 */
export function evaluateDraft(draft: Draft, settings: ScenarioSettings): EvaluateResult {
  const roster: TeamMember[] = [];
  const validDraftMembers: DraftMember[] = [];
  const errors: { slotId: string; message: string }[] = [];
  for (const m of draft.members) {
    if (!m.operatorId) continue;
    try {
      if (!store.getOperator(m.operatorId)) throw new Error(`未知干员: ${m.operatorId}`);
      // 传整份 draft，让潜力/养成解析同时看到 team 模式的全局配置。
      const build = toBuild(m, draft)!;
      // 暂离成员仍留在 roster / validDraftMembers（计入盟约人数），但标 away：
      // 引擎据此排除其攻击/技能/光环，只保留名册计数。
      roster.push({ slotId: m.slotId, build, role: 'support', away: m.away === true,
        ...(m.egirTarget && { egirTarget: m.egirTarget }),
        ...(m.egirNeighbors && { alliesInRange: m.egirNeighbors }),
      });
      validDraftMembers.push(m);
    } catch (err) {
      errors.push({
        slotId: m.slotId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const { reports, peaks } = calculateTeamWithPeaks(
    buildInput({ ...draft, members: validDraftMembers }, settings, { members: roster }), PEAK_WINDOWS,
  );
  const members: MemberResult[] = [...reports].map(([slotId, report]) => ({
    slotId, operatorId: report.operator.id, name: report.operator.name, report,
  }));
  const sum = (pick: (r: DpsReport) => number) =>
    members.reduce((a, m) => a + pick(m.report), 0);
  const duration = Math.min(MAX_DURATION, Math.max(MIN_DURATION, settings.duration));
  const representativeDuration = members[0]?.report.battle.combatDuration ?? duration;
  const representativeDamage = sum((r) => r.metrics.battleDamage);
  const firstSampling = members[0]?.report.sampling;
  const sampling: SamplingSummary | undefined = firstSampling
    ? {
        method: firstSampling.method,
        samples: firstSampling.samples,
        budget: firstSampling.budget,
        effectiveDraws: firstSampling.effectiveDraws,
        representativeIndex: firstSampling.representativeIndex,
        representativeCleared: firstSampling.representativeCleared,
        representativeRanges: firstSampling.representativeRanges,
        combatDuration: firstSampling.combatDuration,
        clearProbability: firstSampling.clearProbability,
        meanClearDuration: firstSampling.meanClearDuration,
        team: firstSampling.team,
        representativeDamage,
        representativeDuration,
      }
    : undefined;
  const combatDuration = sampling?.combatDuration ?? representativeDuration;
  const battleDamage = sampling?.team.battleDamage ?? representativeDamage;
  let maxHit = 0;
  let maxHitDetail: EvaluateResult['totals']['maxHitDetail'];
  for (const member of members) {
    const detail = member.report.maxHitDetail;
    const hitAmount = detail?.amount ?? member.report.maxHit;
    if (hitAmount > maxHit) {
      maxHit = hitAmount;
      if (detail) {
        const draftMember = validDraftMembers.find((m) => m.slotId === member.slotId);
        const skillName = draftMember?.activeSkill ? (store.getSkill(draftMember.activeSkill)?.name ?? null) : null;
        maxHitDetail = { ...detail, slotId: member.slotId, name: member.name, skillName };
      } else {
        maxHitDetail = undefined;
      }
    }
  }
  return {
    members,
    errors,
    duration,
    combatDuration,
    frameSeconds: frameOf(settings.phase),
    frameCount: members[0]?.report.series?.length ?? 0,
    ...(sampling ? { sampling } : {}),
    totals: {
      steadyDps: sampling?.team.steadyDps ?? (combatDuration > 0 ? battleDamage / combatDuration : 0),
      peaks,
      maxHit,
      ...(maxHitDetail ? { maxHitDetail } : {}),
      battleDamage,
    },
  };
}

export interface PhaseBand {
  readonly start: number;
  readonly end: number;
  readonly kind: PhaseKind;
  readonly tickRate: number;
}

/** 单段相位就是一条 band；保留数组形态是为了图表逻辑不用改。 */
export function phaseBands(settings: ScenarioSettings): PhaseBand[] {
  let cursor = 0;
  return phasesOf(settings).map((phase) => {
    const start = cursor;
    cursor += phase.duration;
    return { start, end: cursor, kind: phase.kind, tickRate: phase.tickRate };
  });
}

// ─────────────────────────────────────────────────────────────
// 调试面板：单个干员的结算快照
// ─────────────────────────────────────────────────────────────

export interface PanelSnapshot {
  readonly at: number;
  /** 数据表面板（未加成） */
  readonly base: {
    readonly atk: number;
    readonly def: number;
    readonly hp: number;
    readonly res: number;
    readonly interval: number;
  } | null;
  /** 战斗引擎采集的属性 */
  readonly final: {
    readonly atk: number;
    readonly def: number;
    readonly maxHp: number;
    readonly interval: number;
    /** 该相位帧率下，一次攻击隔多少帧。无常规攻击循环时为 null。 */
    readonly intervalFrames: EnginePanelSnapshot['intervalFrames'];
    readonly tickRate: number;
    readonly aspd: number;
    readonly atkPctTotal: number;
    readonly damageMult: number;
    readonly penPhys: number;
    readonly penArts: number;
    readonly ignoreDefPct: number;
    readonly critRate: number;
    readonly critDmg: number;
  };
  /** 归并后的修饰符（同类取最高已处理），用于看「这个数是怎么来的」 */
  readonly modifiers: readonly { k: string; v: number; src: string }[];
  readonly warnings: readonly string[];
}

// ─────────────────────────────────────────────────────────────
// 按干员的曲线（用于图上逐条隐藏）
// ─────────────────────────────────────────────────────────────

export type ChartView = 'trend' | 'windowDamage' | 'cumulative';
export const DAMAGE_WINDOWS = [1, 2, 5, 10] as const;
export type DamageWindow = typeof DAMAGE_WINDOWS[number];

export interface ChartPoint {
  readonly t: number;
  readonly v: number;
}

interface MemberCurve {
  readonly slotId: string;
  readonly name: string;
  readonly points: readonly ChartPoint[];
}

interface CurveSet {
  readonly perMember: readonly MemberCurve[];
  readonly total: readonly ChartPoint[];
}

type DamageFrame = Pick<DpsBucket, 'start' | 'end' | 'damage'>;

/** 伤害帧在整秒边界上对齐，取帧中点可避开小数帧长的浮点误差。 */
function damageWindows(frames: readonly DamageFrame[], seconds: number): DamageFrame[] {
  if (!frames.length) return [];
  const end = frames.at(-1)!.end;
  const damage = new Float64Array(Math.ceil(end / seconds));
  for (const frame of frames) {
    const index = Math.floor((frame.start + frame.end) / (2 * seconds));
    damage[index] = damage[index]! + frame.damage;
  }
  return Array.from(damage, (amount, index) => ({
    start: index * seconds, end: Math.min(end, (index + 1) * seconds), damage: amount,
  }));
}

/**
 * 用紧支撑的余弦权重淡出窗口边缘，避免命中进出窗口时造成折线突跳。
 *
 * 关键：核必须完整落在 [0, end] 内。否则首尾会退化成单边核——对「每秒一发的点射」
 * 这类周期信号，t=0 处会多算起手那一发、少算 t<0 的发放，让曲线起始凭空高出
 * ~20%~40% 再衰减（看起来像平滑 bug）。所以把核中心夹在 [radius, end-radius]，
 * 边缘沿用最近的满窗估计；总时长不足 2*radius 时缩成整段平均。
 */
function dpsTrend(frames: readonly DamageFrame[]): ChartPoint[] {
  if (!frames.length) return [];
  const end = frames.at(-1)!.end;
  const radius = Math.min(2.5, end / 2);
  const step = 0.5;
  const points: ChartPoint[] = [];
  let first = 0;
  for (let sample = 0; ; sample++) {
    const t = Math.min(end, sample * step);
    // 核中心：保证 [center - radius, center + radius] 完整落在 [0, end] 内。
    const center = Math.max(radius, Math.min(end - radius, t));
    while (first < frames.length && frames[first]!.end <= center - radius) first++;
    let damage = 0;
    let seconds = 0;
    for (let i = first; i < frames.length && frames[i]!.start < center + radius; i++) {
      const frame = frames[i]!;
      const offset = Math.abs((frame.start + frame.end) / 2 - center);
      if (offset >= radius) continue;
      const weight = 0.5 + 0.5 * Math.cos(Math.PI * offset / radius);
      damage += frame.damage * weight;
      seconds += (frame.end - frame.start) * weight;
    }
    points.push({ t, v: seconds > 0 ? damage / seconds : 0 });
    if (t === end) return points;
  }
}

export function buildCurves(
  members: readonly MemberResult[],
  view: ChartView,
  hidden: ReadonlySet<string>,
  windowSeconds: DamageWindow = 1,
): CurveSet {
  const visible = members.filter((m) => !hidden.has(m.slotId));
  if (view === 'cumulative') {
    let damage = 0;
    const frames = visible[0]?.report.series ?? [];
    if (!frames.length) return { perMember: [], total: [] };
    const total = [{ t: 0, v: 0 }, ...frames.map((frame, i) => {
      damage += visible.reduce((sum, m) => sum + (m.report.series?.[i]?.damage ?? 0), 0);
      return { t: frame.end, v: damage };
    })];
    const perMember = visible.map((member) => {
      let running = 0;
      const points = [{ t: 0, v: 0 }, ...frames.map((frame, j) => {
        running += member.report.series?.[j]?.damage ?? 0;
        return { t: frame.end, v: running };
      })];
      return { slotId: member.slotId, name: member.name, points };
    });
    return { perMember, total };
  }

  const perMember = visible.map(({ slotId, name, report }) => {
    const frames = report.series ?? [];
    const points = view === 'trend' ? dpsTrend(frames) : damageWindows(frames, windowSeconds)
      .map((window) => ({ t: (window.start + window.end) / 2, v: window.damage }));
    return { slotId, name, points };
  });
  // 区间伤害由各干员的柱堆叠得出。趋势合计直接相加，使悬浮读数和各条线一致。
  const total = view === 'trend' ? (perMember[0]?.points ?? []).map(({ t }, i) => ({
    t, v: perMember.reduce((sum, m) => sum + (m.points[i]?.v ?? 0), 0),
  })) : [];
  return { perMember, total };
}

// ─────────────────────────────────────────────────────────────
// 单个干员的完整明细
// ─────────────────────────────────────────────────────────────

type DetailSkillRound = Omit<SkillRoundSample, 'panel'> & { readonly panel: PanelSnapshot | null };

export interface MemberDetail {
  readonly slotId: string;
  readonly name: string;
  readonly operatorId: string;
  readonly build: {
    readonly state: 'normal' | 'golden';
    readonly level: number;
    readonly elite: number;
    readonly moduleStage: number;
    readonly potential: number;
    readonly equipment: readonly string[];
    readonly activeSkill: string | null;
  };
  /** 面板快照：开战时刻 + 首次技能中段（若该干员有技能窗口） */
  readonly panelAtStart: PanelSnapshot | null;
  readonly observedSkillRounds: readonly DetailSkillRound[];
  readonly battleByModel: DpsReport['byModel'];
  readonly sampling: SamplingReport | null;
  readonly maxHitDetail: PeakHitSummary | null;
  readonly series: DpsReport['series'];
  /**
   * 技能档案（来自 kit-skill-profiles.json）。
   * 这是**攻击侧**的倍率来源，不含目标减伤。
   */
  readonly skill: {
    readonly id: string;
    readonly name: string;
    readonly rank: number;
    readonly damageType: string;
    /** 技能自带倍率 */
    readonly atkScale: number;
    /** 技能自带攻击力%（模型内部按 (1 + atkPct/100) 折算） */
    readonly atkPct: number;
    readonly aspd: number;
    readonly resPenFlat: number;
    readonly duration: number;
    readonly spCost: number;
    readonly initSp: number;
  } | null;
  readonly metrics: {
    readonly activeDps: number;
    readonly steadyDps: number;
    readonly battleDamage: number;
    readonly coverage: number;
    readonly period: number;
  };
  readonly battle: DpsReport['battle'] | null;
  readonly target: DpsReport['target'] | null;
  readonly warnings: readonly string[];
}

export function memberDetail(
  draft: Draft,
  member: MemberResult,
): MemberDetail {
  const draftMember = draft.members.find((m) => m.slotId === member.slotId);
  const enginePanel = member.report.panel;
  const convert = (snap: EnginePanelSnapshot | null): PanelSnapshot | null => {
    if (!snap) return null;
    return {
      at: snap.at,
      base: {
        atk: enginePanel.frame.atk,
        def: enginePanel.frame.def,
        hp: enginePanel.frame.maxHp,
        res: enginePanel.frame.res,
        interval: enginePanel.frame.interval,
      },
      final: {
        atk: snap.atk,
        def: snap.def,
        maxHp: snap.maxHp,
        interval: snap.interval,
        intervalFrames: snap.intervalFrames,
        tickRate: snap.tickRate,
        aspd: snap.aspd,
        atkPctTotal: snap.atkPctTotal,
        damageMult: snap.damageMult,
        penPhys: snap.penPhys,
        penArts: snap.penArts,
        ignoreDefPct: snap.ignoreDefPct,
        critRate: snap.critRate,
        critDmg: snap.critDmg,
      },
      modifiers: snap.modifiers.map((m) => ({ k: m.k, v: m.v, src: m.src })),
      warnings: [],
    };
  };

  const skillId = draftMember?.activeSkill ?? null;
  const profile = skillId ? store.getSkill(skillId) : undefined;
  const skill = profile
    ? {
        id: profile.id,
        name: profile.name,
        rank: profile.rank,
        damageType: String(profile.damageType),
        atkScale: profile.atkScale,
        atkPct: profile.atkPct,
        aspd: profile.aspd,
        resPenFlat: profile.resPenFlat ?? 0,
        duration: profile.duration,
        spCost: profile.spCost,
        initSp: profile.initSp,
      }
    : null;

  return {
    slotId: member.slotId,
    name: member.name,
    operatorId: member.operatorId,
    build: {
      state: draftMember?.state ?? 'golden',
      level: draftMember?.level ?? 0,
      elite: draftMember?.elite ?? 0,
      moduleStage: draftMember?.moduleStage ?? 0,
      // 显示实际生效潜力（team/per 模式解析后），而不是原始成员字段。
      potential: draftMember ? effectiveBuildSettings(draftMember, draft).potential : 0,
      equipment: (draftMember?.equipment ?? []).map((e) => e.itemId),
      activeSkill: skillId,
    },
    panelAtStart: convert(enginePanel.atStart),
    observedSkillRounds: (member.report.observedSkillRounds ?? []).map((round) => ({ ...round, panel: convert(round.panel) })),
    battleByModel: member.report.byModel,
    sampling: member.report.sampling ?? null,
    maxHitDetail: member.report.maxHitDetail ?? null,
    series: member.report.series,
    skill,
    metrics: {
      activeDps: member.report.metrics.activeDps,
      steadyDps: member.report.metrics.steadyDps,
      battleDamage: member.report.metrics.battleDamage,
      coverage: member.report.metrics.coverage,
      period: member.report.metrics.period,
    },
    battle: member.report.battle ?? null,
    target: member.report.target ?? null,
    warnings: member.report.warnings,
  };
}

export { store };

import { defaultSettings, covenantTiers, bosses, modesForBoss, store, toCovenants } from './api/engine.ts';
import type { ScenarioSettings } from './api/engine.ts';
import type { BossParty, BossSelection } from '../../src/data/bosses.ts';
import { availableSkills, defaultMemberCultivationTier, defaultProgress, emptyDraft, emptyMember, makeCovenant, newSlotId, pickDefaultSkill } from './state/draft.ts';
import type { Draft, DraftCovenant, DraftMember } from './state/draft.ts';
import { skillIndexOf } from './prefs.ts';
import type { OperatorPref, OperatorPrefs, TeamPotentialPref } from './prefs.ts';
import { getOperatorKit, seasonCovenantIds } from '../../src/data/kits.ts';
import type { CovenantState } from '../../src/domain/build.ts';
import { RAID_TEAM_STACKS, SWIFT_TEAM_STACKS } from '../../src/resolve/covenant-state.ts';

// 这两位训练场外援没有在正式棋子表中声明 diyTiers。
const trainingSupport = new Set(['char_1050_chen3', 'char_4182_oblvns']);
const supportSlots = [5, 6] as const;
export function supportTiers(id: string | null) {
  if (!id) return undefined;
  const tiers = getOperatorKit(id)?.diyTiers;
  return tiers?.length ? tiers : trainingSupport.has(id) ? supportSlots : undefined;
}

export const operators = store.allOperators();
export const covenants = store.allCovenants().filter((c) => c.id !== 'lateranoShip');

// 本季客户端的明确升档门槛，包括只影响调度中心或范围的效果。
export const covenantStackThresholds: Readonly<Record<string, readonly number[] | undefined>> = {
  swiftShip: [SWIFT_TEAM_STACKS], skillfulShip: [40], raidShip: [RAID_TEAM_STACKS],
  investShip: [100], miraShip: [100], visiShip: [80, 150],
};

export function covenantStage(state?: CovenantState): number {
  if (!state?.active) return 0;
  const stackThresholds = covenantStackThresholds[state.id];
  if (stackThresholds) return 1 + stackThresholds.filter((threshold) => state.stacks >= threshold).length;
  const [, second] = covenantTiers(state.id);
  const effective = state.activationCount ?? state.contributors;
  return second === undefined ? 0 : effective >= second ? 2 : 1;
}

// 本季 V3_1.effectInfoDataDict 的装备销毁效果。博士投影只用于晋升，普通档在下回合消耗。
const consumedGear = new Set([
  '盟约之币', '拟态物质', '人事部文档', '博士投影', '寻呼模块', '信标', '精打细算玩偶', '简易通讯机',
  '紧急调度券', '见钱眼开玩偶', '驮兽储蓄罐', '随身身份牌', '定期存折', '一次性促销券', '投机骰子', '人事部记录',
]);
export const equipment = store.allEquipment().filter(({ name }) => !consumedGear.has(name));
export const selectableGear = new Map(equipment.map((item) => [item.id, item]));

// 客户端 character_table 中不可获取、且本工作台只会按默认普攻结算的原型干员。
const unmodeledPrototypes = new Set([
  'char_610_acfend', 'char_615_acspec', 'char_614_acsupo', 'char_616_pithst',
  'char_600_cpione', 'char_601_cguard', 'char_617_sharp2',
]);
export const selectableOperators = operators.filter(({ id }) => !unmodeledPrototypes.has(id));
const selectableOperatorIds = new Set(selectableOperators.map(({ id }) => id));

export interface RecentGear {
  itemId: string;
  grade: 1 | 2;
}

export interface RecentOperator {
  operatorId: string;
  grade: 1 | 2;
}

export function loadRecentOperators(): RecentOperator[] {
  return loadLocal<unknown[]>('operators', []).flatMap((value) => {
    if (typeof value === 'string') return selectableOperatorIds.has(value) ? [{ operatorId: value, grade: 2 as const }] : [];
    if (!value || typeof value !== 'object') return [];
    const { operatorId, grade } = value as Partial<RecentOperator>;
    return typeof operatorId === 'string' && selectableOperatorIds.has(operatorId) && (grade === 1 || grade === 2)
      ? [{ operatorId, grade }] : [];
  });
}

export function loadRecentGear(): RecentGear[] {
  return loadLocal<unknown[]>('equipment', []).flatMap((value) => {
    if (typeof value === 'string') return selectableGear.has(value) ? [{ itemId: value, grade: 1 as const }] : [];
    if (!value || typeof value !== 'object') return [];
    const { itemId, grade } = value as Partial<RecentGear>;
    if (typeof itemId !== 'string' || !selectableGear.has(itemId) || (grade !== 1 && grade !== 2)) return [];
    const definition = store.getEquipment(itemId);
    return [{ itemId, grade: definition && !store.equipmentHasGrade(definition, grade) ? 1 : grade }];
  });
}

export const defaultScenarioSettings = (): ScenarioSettings => ({
  ...defaultSettings(), targetDef: 0, targetRes: 0,
  // 没有显式 Boss 偏好时默认是自定义木桩，不再隐式落到“假想敌：胄”。
  boss: undefined,
});

export const bondsByOperator = new Map(operators.map(({ id }) => [id, seasonCovenantIds(id)]));

/**
 * 用户显式选择的技能序号 / 模组等级覆盖默认值。
 *
 * `pickDefaultSkill` 与 `defaultProgress` 位于 `state/draft.ts`，
 * 所以偏好覆盖放在这一层：调用方传 `pref`，命中时用它代替推导出的默认值。
 */
function skillByIndex(operatorId: string | null, state: DraftMember['state'], index: 1 | 2 | 3): string | undefined {
  if (!operatorId) return undefined;
  return availableSkills(operatorId, state).find((skill) => skillIndexOf(skill.id) === index)?.id;
}

/**
 * 该干员「精锐」可用的最高模组档。无模组的干员（如塔露拉 `defaultModule: null`、
 * `modules` 为空）永远是 0 —— 不能把偏好里的档位硬套上去。
 */
/**
 * 某个模组可选到的最高档（1..3）；无模组返回 0。
 *
 * 注意：这里必须是「模组本身的档数」，**不能**用该干员的默认养成档 `kit.moduleStage`
 * （那是赛季默认档，往往只有 1）。旧实现直接返回 `kit.moduleStage`，会把换档 / 换人时
 * 的模组档位强行压回默认值 —— 表现为「普通切到金，模组还是默认档」。
 */
function maxModuleStage(operatorId: string | null, moduleId?: string | null): 0 | 1 | 2 | 3 {
  if (!operatorId) return 0;
  const kit = getOperatorKit(operatorId);
  if (!kit || !kit.defaultModule) return 0;
  const id = moduleId && kit.modules[moduleId] ? moduleId : kit.defaultModule;
  const stages = kit.modules[id]?.stages.length ?? 0;
  return (stages >= 1 ? Math.min(3, stages) : 0) as 0 | 1 | 2 | 3;
}

export function editMember(
  member: DraftMember,
  patch: Partial<DraftMember>,
  pref?: OperatorPref,
): DraftMember {
  const next = { ...member, ...patch };
  const switchedOperator = next.operatorId !== member.operatorId;
  if (patch.warnings === undefined && member.warnings.length > 0) {
    const stateChanged = next.state !== member.state;
    const clearTier = next.tier !== member.tier || next.moduleStage !== member.moduleStage || (stateChanged && next.state === 'normal');
    if (stateChanged || clearTier) {
      next.warnings = member.warnings.filter((warning) => {
        if (stateChanged && (warning.text.startsWith('稀有度未识别') || warning.text.startsWith('战斗截图'))) return false;
        if (clearTier && warning.text.startsWith('等阶未读出')) return false;
        return true;
      });
    }
  }
  if (switchedOperator) {
    delete next.egirTarget;
    delete next.egirNeighbors;
    if (pref?.params || patch.params) next.params = { ...pref?.params, ...patch.params };
    else delete next.params;
  } else if (patch.params) {
    next.params = { ...member.params, ...patch.params };
  }
  if (switchedOperator || next.state !== member.state || next.tier !== member.tier) {
    const tier = switchedOperator ? null : next.tier;
    const progress = defaultProgress(next.state, next.operatorId, tier);
    // 模组选择：用户偏好（moduleId）> 换人时默认 > 同人换档时沿用当前选择。
    // pref.moduleId === '' 表示显式选「无模组」；undefined 表示没有偏好（用默认）。
    const kit = next.operatorId ? getOperatorKit(next.operatorId) : undefined;
    const prefModule = next.state === 'golden' ? pref?.moduleId : undefined;
    const resolvedPref = prefModule === undefined
      ? undefined
      : prefModule === '' ? '' : (kit?.modules[prefModule] ? prefModule : undefined);
    const currentModule = switchedOperator ? undefined : next.modules[0];
    const chosenModule = resolvedPref ?? currentModule;
    const modules = resolvedPref !== undefined
      ? (resolvedPref === '' ? [] : [resolvedPref])
      : switchedOperator ? [] : next.modules;
    // 模组档上限：确认该干员/该模组真有档位；普通态恒为 0。
    const cap = next.state === 'golden' ? maxModuleStage(next.operatorId, chosenModule || undefined) : 0;
    // 用户显式选过的模组等级优先于默认推导值；等阶 V/VI 仍按赛季规则。
    const preferredStage = next.state === 'golden' ? pref?.moduleStage : undefined;
    const moduleStage = next.state !== 'golden' || chosenModule === ''
      ? 0
      : Math.min(tier != null ? progress.moduleStage : (preferredStage ?? progress.moduleStage), cap) as DraftMember['moduleStage'];
    const skillSlot = skillIndexOf(member.activeSkill);
    // 技能：同干员换养成档时沿用当前技能序号；换干员时再用该干员的本地偏好。
    const preferred = switchedOperator ? pref?.skill : skillSlot;
    const matchingSkill = preferred === undefined
      ? undefined
      : skillByIndex(next.operatorId, next.state, preferred);
    // 换人时优先恢复该干员保存的潜能/养成偏好；没有偏好才回默认。
    const maxPotential = next.operatorId ? (store.getPotential(next.operatorId)?.max ?? 0) : 0;
    const preferredPotential = switchedOperator ? pref?.potential : undefined;
    const potential = switchedOperator
      ? Math.max(0, Math.min(maxPotential, Math.floor(preferredPotential ?? 0)))
      : next.potential;
    const preferredCultivation = switchedOperator ? pref?.cultivationTier : undefined;
    const cultivationTier = switchedOperator
      ? (preferredCultivation === 0 || (preferredCultivation !== undefined &&
          store.cultivationTiers.some((tier) => tier.cultivateNum === preferredCultivation))
        ? preferredCultivation
        : defaultMemberCultivationTier(next.operatorId))
      : next.cultivationTier;
    return {
      ...next,
      ...progress,
      tier,
      moduleStage,
      modules,
      potential,
      cultivationTier,
      activeSkill: matchingSkill ?? pickDefaultSkill(next.operatorId, next.state),
    };
  }
  return next;
}

/** 把本机保存的全队潜能/养成偏好套到新草稿上；载入方案/分享时不要调用。 */
export function withPotentialPreference(draft: Draft, pref: TeamPotentialPref): Draft {
  return {
    ...draft,
    potentialMode: pref.mode,
    teamPotential: pref.potential,
    teamCultivationTier: pref.cultivationTier,
  };
}

export function chooseOperator(
  member: DraftMember,
  id: string,
  state = member.state,
  pref?: OperatorPref,
): DraftMember {
  const operator = store.getOperator(id)!;
  return editMember(member, {
    operatorId: id, operatorName: operator.name, state, confidence: 1, origin: 'manual',
    warnings: member.warnings.filter((warning) =>
      !warning.text.startsWith('干员')
      && !warning.text.startsWith('等阶未读出')
      && !warning.text.startsWith('稀有度未识别')
      && !warning.text.startsWith('战斗截图')),
  }, pref);
}

/**
 * 对整个草稿套用本地偏好。用于「截图识别」这种重新拿出干员的场景；
 * **不要**用于载入已保存配队或示例编队，那两种要原样保留配队里的技能。
 */
export function applyOperatorPrefs(draft: Draft, prefs: OperatorPrefs): Draft {
  if (!Object.keys(prefs).length) return draft;
  let changed = false;
  const members = draft.members.map((member) => {
    const pref = member.operatorId ? prefs[member.operatorId] : undefined;
    if (!member.operatorId || !pref) return member;
    // 技能沿用偏好。识图已读出的等阶决定本局模组档；模组选择按本地偏好恢复。
    const kit = member.operatorId ? getOperatorKit(member.operatorId) : undefined;
    const activeSkill = (pref.skill !== undefined
      ? skillByIndex(member.operatorId, member.state, pref.skill)
      : undefined) ?? member.activeSkill;
    let modules = member.modules;
    let moduleStage = member.moduleStage;
    const prefModule = member.state === 'golden' ? pref.moduleId : undefined;
    if (prefModule !== undefined) {
      if (prefModule === '') {
        modules = [];
        moduleStage = 0;
      } else if (kit?.modules[prefModule]) {
        modules = [prefModule];
        const cap = maxModuleStage(member.operatorId, prefModule);
        // 用户显式选过模组等级时优先于 CV 读出的 V/VI 默认档；只选模组未选档才沿用 CV 档。
        const wanted = pref.moduleStage !== undefined ? pref.moduleStage : member.moduleStage;
        moduleStage = Math.min(wanted, cap) as DraftMember['moduleStage'];
      }
    } else if (member.tier == null && pref.moduleStage !== undefined && member.state === 'golden') {
      const cap = maxModuleStage(member.operatorId, member.modules[0]);
      moduleStage = Math.min(pref.moduleStage, cap) as DraftMember['moduleStage'];
    }
    const modulesChanged = modules !== member.modules;
    // 潜能/养成偏好也随干员恢复；团队模式仍由 Draft 的全队配置覆盖。
    const maxPotential = member.operatorId ? (store.getPotential(member.operatorId)?.max ?? 0) : 0;
    const potential = pref.potential !== undefined
      ? Math.max(0, Math.min(maxPotential, Math.floor(pref.potential)))
      : member.potential;
    const prefCultivation = pref.cultivationTier;
    const cultivationTier = prefCultivation !== undefined &&
      (prefCultivation === 0 || store.cultivationTiers.some((tier) => tier.cultivateNum === prefCultivation))
      ? prefCultivation
      : member.cultivationTier;
    const missingParams = Object.entries(pref.params ?? {}).filter(([key]) => member.params?.[key] === undefined);
    const params = missingParams.length ? { ...member.params, ...Object.fromEntries(missingParams) } : member.params;
    if (activeSkill === member.activeSkill && moduleStage === member.moduleStage &&
      !modulesChanged && potential === member.potential && cultivationTier === member.cultivationTier &&
      params === member.params) return member;
    changed = true;
    return { ...member, activeSkill, moduleStage, modules, potential, cultivationTier,
      ...(params !== undefined ? { params } : {}) };
  });
  return changed ? { ...draft, members } : draft;
}

function inferredCovenantLevel(state: CovenantState | undefined): DraftCovenant['level'] {
  if (!state?.active) return null;
  const second = covenantTiers(state.id)[1];
  if (second === undefined) return 1;
  const effective = state.activationCount ?? state.contributors;
  return effective >= second ? 2 : 1;
}

export function setMode(draft: Draft, mode: Draft['covenantMode']): Draft {
  if (mode === draft.covenantMode) return draft;
  if (mode === 'auto') return { ...draft, covenantMode: mode };
  const inferred = toCovenants(draft);
  const inferredById = new Map(inferred.map((state) => [state.id, state]));
  // 已配置的行也要跟随自动推导结果，否则切到手动后
  // level=null 会被 toCovenants 当成一级，出现二级盟约降回一级。
  const merged = draft.covenants.map((row) => {
    const state = inferredById.get(row.id);
    if (!state) return row;
    return { ...row, active: state.active, level: inferredCovenantLevel(state) };
  });
  const configured = new Set(merged.map((row) => row.id));
  return {
    ...draft,
    covenantMode: mode,
    covenants: [...merged, ...inferred.filter((c) => c.active && !configured.has(c.id)).map((c) =>
      makeCovenant(c.id, c.stacks, true, inferredCovenantLevel(c)))],
  };
}

export interface Plan {
  id: string;
  name: string;
  created: number;
  draft: Draft;
  settings: ScenarioSettings;
}

export function detachScreenshot(draft: Draft): Draft {
  const ids = new Map(draft.members.map(m => [m.slotId, newSlotId()]));
  return {
    ...draft,
    scene: null, imageSize: null, capturedAt: null,
    members: draft.members.map(({ egirTarget, egirNeighbors, ...m }) => ({
      ...m, slotId: ids.get(m.slotId)!, bbox: null,
      ...(egirTarget && ids.has(egirTarget) ? { egirTarget: ids.get(egirTarget)! } : {}),
      ...(egirNeighbors && { egirNeighbors: egirNeighbors.flatMap(id => ids.get(id) ?? []) }),
    })),
    covenants: draft.covenants.map((c) => ({ ...c, bbox: null })),
  };
}

export function loadLocal<T>(key: string, fallback: T): T {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`weishu.next.${key}`) ?? 'null');
    return Array.isArray(value) ? value as T : fallback;
  } catch {
    return fallback;
  }
}

export function storeLocal(key: string, value: unknown) {
  localStorage.setItem(`weishu.next.${key}`, JSON.stringify(value));
}

/** 全局难度偏好：所有 boss 共享同一份 mode/players。 */
export interface BossPreference {
  readonly modeId: string;
  readonly players?: number;
}

const singleLevelOf = (modeId: string): number | null => {
  const level = modeId.startsWith('mode_single_') ? Number(modeId.slice('mode_single_'.length)) : NaN;
  return Number.isInteger(level) && level >= 1 && level <= 20 ? level : null;
};

/** 把全局难度套到某个 boss 上；该 boss 没有这个档时选同 party 最接近的档。 */
export function applyBossPreference(bossId: string, preference?: BossPreference): BossSelection | undefined {
  const modes = modesForBoss(bossId);
  if (!modes.length) return undefined;
  const preferred = preference?.modeId;
  const party: BossParty = preferred?.startsWith('mode_multi_') ? 'multi'
    : preferred?.startsWith('mode_single_') ? 'single' : 'multi';
  const exact = modes.find((mode) => mode.id === preferred);
  const sameParty = modes.filter((mode) => mode.party === party);
  let mode = exact ?? sameParty[0] ?? modes[0];
  if (!exact && party === 'single') {
    const level = singleLevelOf(preferred ?? '');
    if (level !== null) {
      mode = [...sameParty].sort((a, b) =>
        Math.abs((singleLevelOf(a.id) ?? level) - level) - Math.abs((singleLevelOf(b.id) ?? level) - level))[0] ?? mode;
    }
  }
  return { bossId, modeId: mode!.id, players: preference?.players ?? 4 };
}

/** 读取全局难度偏好；旧的 boss 对象格式也兼容。 */
export function loadBossPreference(): BossPreference | undefined {
  try {
    const storedMode = localStorage.getItem('weishu.next.bossMode');
    const storedBoss = localStorage.getItem('weishu.next.boss');
    const raw = JSON.parse((storedMode && storedMode !== 'null' ? storedMode : storedBoss) ?? 'null') as Partial<BossPreference> | null;
    if (!raw || typeof raw.modeId !== 'string') return undefined;
    if (!bosses.some((boss) => modesForBoss(boss.id).some((mode) => mode.id === raw.modeId))) return undefined;
    const players = typeof raw.players === 'number' ? Math.max(1, Math.min(4, Math.floor(raw.players))) : undefined;
    return { modeId: raw.modeId, ...(players !== undefined ? { players } : {}) };
  } catch {
    return undefined;
  }
}

/** 上次选择的具体 boss；null 表示显式选择了自定义木桩，undefined 表示没有记录。 */
export function loadLastBossId(): string | null | undefined {
  try {
    const stored = localStorage.getItem('weishu.next.boss');
    if (stored === null) return undefined;
    const raw = JSON.parse(stored) as { bossId?: unknown } | null;
    // 旧版本把自定义木桩写成 null；保留兼容。
    if (raw === null) return null;
    if (typeof raw !== 'object') return undefined;
    if (raw.bossId === null) return null;
    return typeof raw.bossId === 'string' && bosses.some((boss) => boss.id === raw.bossId)
      ? raw.bossId : undefined;
  } catch {
    return undefined;
  }
}

export function storeBossPreference(selection?: BossSelection) {
  try {
    if (!selection) {
      // 自定义木桩也要记住；保留 bossMode，方便切回 boss 时沿用难度/人数。
      storeLocal('boss', { bossId: null });
      return;
    }
    // 难度/人数全局共享；bossId 单独存，避免“换个 boss 难度就变”。
    storeLocal('bossMode', { modeId: selection.modeId, players: selection.players });
    storeLocal('boss', { bossId: selection.bossId });
  } catch {
    // 隐私模式 / 配额满：偏好写不进去不影响当前会话。
  }
}

/**
 * 统一“载入场景时”的 Boss 优先级：
 * 全局 Boss 偏好优先于方案里保存的 boss；没有偏好时回退自定义木桩。
 */
export function withBossPreference(base: ScenarioSettings): ScenarioSettings {
  const lastBoss = loadLastBossId();
  if (!lastBoss) return { ...base, boss: undefined };
  return { ...base, boss: applyBossPreference(lastBoss, loadBossPreference()) };
}

export function demoLineup() {
  const builds = [
    ['char_1046_sbell2', '谢拉格不融冰', '维式重锤'],
    ['char_4133_logos', '奥术法阵'],
    ['char_4179_monstr', '聚合急救箱'],
    ['char_4134_cetsyr', '可靠怀表'],
  ];
  return {
    draft: {
      ...emptyDraft(),
      members: builds.map(([id, ...items]) => ({
        ...chooseOperator(emptyMember(), id!),
        equipment: items.map((name, i) => ({ itemId: `gear_${name}`, grade: i ? 1 as const : 2 as const, source: 'slot' as const })),
      })),
    },
    settings: defaultScenarioSettings(),
  };
}

/**
 * 草稿模型：CV 识别结果 → 用户可编辑的中间态。
 *
 * 设计原则：
 *   - CV 给什么就填什么，缺的一律留空 + 一条 warning，绝不用猜测填死
 *   - 用户改完之后才进入 calculate()
 */
import * as store from '../../../src/data/store.ts';
import { getOperatorKit } from '../../../src/data/kits.ts';
import type { CovenantMode } from '../../../src/domain/build.ts';
import type { DamageType } from '../../../src/domain/damage.ts';
import type { CvCard, CvCardTier, CvCovenant, CvEquipmentItem, CvResponse, CvTeam } from '../api/cv.ts';
import { defaultValueFor, presetOf, supportsFlat } from '../buff-presets.ts';

export interface DraftEquipment {
  itemId: string;
  grade: 1 | 2;
  source: 'slot' | 'shadow' | 'covenant' | 'strategy';
}

export type DraftWarning = { level: 'warn' | 'info'; text: string };

export interface DraftMember {
  slotId: string;
  /** 阿戈尔空间关系引用槽位，避免同名干员、重排或替换时错位。 */
  egirTarget?: string;
  /** 未指定按理想覆盖，空数组仅覆盖自身。 */
  egirNeighbors?: string[];
  operatorId: string | null;
  operatorName: string | null;
  state: 'normal' | 'golden';
  tier?: CvCardTier | null;
  level: number;
  elite: 0 | 1 | 2;
  moduleStage: 0 | 1 | 2 | 3;
  modules: string[];
  potential: number;
  /** 自持有养成档位的 cultivateNum（per 模式使用；缺省 = 最高档）。 */
  cultivationTier: number;
  equipment: DraftEquipment[];
  activeSkill: string | null;
  /** 干员的可调建模参数（如维什戴尔的余震段数）；缺省走模型默认值 */
  params?: Record<string, number | string>;
  /** 干员识别置信度 0..1 */
  confidence: number;
  stateConfidence: number;
  equipmentConfidence: number[];
  warnings: DraftWarning[];
  /** CV 给出的原图 bbox，用于在图上高亮 */
  bbox: readonly [number, number, number, number] | null;
  origin: 'cv' | 'manual';
  /** 暂时离场：不参与战斗/伤害，但仍计入盟约人数。缺省 = 在阵（false）。 */
  away?: boolean;
}

export interface DraftCovenant {
  id: string;
  name: string;
  stacks: number;
  active: boolean;
  level: 1 | 2 | null;
  confidence: number;
  warnings: DraftWarning[];
  bbox: readonly [number, number, number, number] | null;
}

/** 一条用户自定义 Buff：模板 id + 数值 + 作用范围。 */
export type DraftBuffScope =
  | { mode: 'all' }
  // 新代码统一用上阵位编号，区分同名干员（见 memberKeyOf / memberLabels）
  | { mode: 'members'; memberKeys: string[] }
  // 上一版已保存的方案仍可能带 operators，读取时映射到 slots
  | { mode: 'operators'; operatorIds: string[] };

export interface DraftBuff {
  id: string;
  presetId: string;
  value: number;
  /** 百分比 / 固定值；缺省视为 percent。 */
  valueMode?: 'percent' | 'flat';
  /** 固定值加算位置：base = 加在白值（乘区前，缺省），final = 最终加算（乘区后）。 */
  flatStage?: 'base' | 'final';
  /** 额外伤害（extraDamage）专用：伤害类型；缺省 = 未选，视为无效。 */
  damageType?: DamageType;
  /** 额外伤害形态：direct = 直伤（缺省），hit = 独立命中。 */
  extraMode?: 'direct' | 'hit';
  // 注意：额外伤害掷出的命中不会再触发另一个额外伤害 Buff（引擎铁律），
  // 因此模型里不再有 propagate 选项，行为恒为「不递归」。
  scope: DraftBuffScope;
  enabled: boolean;
}

export interface Draft {
  scene: string | null;
  imageSize: readonly [number, number] | null;
  members: DraftMember[];
  covenants: DraftCovenant[];
  covenantMode: CovenantMode;
  unassigned: DraftEquipment[];
  capturedAt: number | null;
  /** 旧方案可能没有这个字段，读取处一律用 `draft.buffs ?? []`。 */
  buffs: DraftBuff[];
  /**
   * 潜力生效方式：`team` = 全队统一 `teamPotential`；`per` = 各成员自己的
   * `DraftMember.potential`。旧方案缺省按 `team`。
   */
  potentialMode?: 'team' | 'per';
  /** team 模式下全队潜力 0–5；缺省 0。 */
  teamPotential?: number;
  /** team 模式下全队自持有养成档 cultivateNum；缺省 = 最高档。 */
  teamCultivationTier?: number;
}

export function makeCovenant(id = '', stacks = 0, active = true, level: DraftCovenant['level'] = null): DraftCovenant {
  return {
    id,
    name: store.getCovenant(id)?.name ?? '',
    // 没有层数概念的盟约强制归零，避免脏值流进引擎或 UI。
    stacks: id && !store.covenantUsesStacks(id) ? 0 : stacks,
    active,
    level,
    confidence: id ? 1 : 0,
    warnings: [],
    bbox: null,
  };
}

let slotCounter = 0;
export const newSlotId = (): string => `slot_${++slotCounter}`;

/**
 * 载入外部编队（本地方案 / 分享链接 / 比较快照）后，把自增计数器推到已有编号之后。
 * 否则新加的成员会重新从 slot_1 开始，和载入的成员撞 id。
 */
export function reserveSlotIds(members: readonly DraftMember[]): void {
  for (const member of members) {
    const match = /^slot_(\d+)$/.exec(member.slotId);
    if (match) slotCounter = Math.max(slotCounter, Number(match[1]));
  }
}

/** 默认自持有养成档 cultivateNum（客户端最高档，与旧 +10% 等价）。 */
export const defaultCultivationNum = (): number => store.defaultCultivationTier().cultivateNum;

/** 取某成员的默认养成档：原型干员（ownCultivation:none）为 0，其余为最高档。 */
export function defaultMemberCultivationTier(operatorId: string | null): number {
  if (!operatorId) return defaultCultivationNum();
  return getOperatorKit(operatorId)?.ownCultivation === 'none' ? 0 : defaultCultivationNum();
}

/**
 * 用 UUID 而不是进程内自增：读取旧方案后新增 Buff 时，自增计数会从 1 重新开始，
 * 容易和方案里已有的 buff_1 撞 key。
 */
export const newBuffId = (): string => `buff_${crypto.randomUUID()}`;

/** 按模板新建一条 Buff：默认全队、启用、数值取模板默认值。 */
export function makeBuff(presetId: string): DraftBuff {
  const preset = presetOf(presetId);
  const mode: 'percent' | 'flat' = preset && supportsFlat(preset) && preset.valueModes?.[0] === 'flat'
    ? 'flat' : 'percent';
  return {
    id: newBuffId(),
    presetId,
    value: preset ? defaultValueFor(preset, mode) : 0,
    ...(preset && supportsFlat(preset) ? { valueMode: mode } : {}),
    // 额外伤害：默认直伤；伤害类型留空，交由对话框/卡片强制选择。
    ...(preset?.extra ? { extraMode: 'direct' as const } : {}),
    scope: { mode: 'all' },
    enabled: true,
  };
}

/**
 * 上阵位编号：`${operatorId}#${n}`，n 是同一 operatorId 在 members 里的 1-based 序号。
 * 用它区分同名干员，同时保持稳定（同一编队里不会随顺序抖动）。
 */
export function memberKeyOf(member: DraftMember, members: DraftMember[]): string {
  const operatorId = member.operatorId ?? member.slotId;
  let occurrence = 0;
  for (const candidate of members) {
    if ((candidate.operatorId ?? candidate.slotId) !== operatorId) continue;
    occurrence += 1;
    if (candidate.slotId === member.slotId) break;
  }
  return `${operatorId}#${occurrence}`;
}

export interface MemberLabel {
  key: string;
  label: string;
  /** 同 operatorId 出现多次时才给编号，便于区分。 */
  duplicateIndex?: number;
}

/**
 * 返回 slotId -> { key, label, duplicateIndex }。
 * 仅当同 operatorId 出现多次时，label 才加 ` #n`（如 `能天使 #1`）。
 */
export function memberLabels(members: DraftMember[]): Map<string, MemberLabel> {
  const totals = new Map<string, number>();
  for (const member of members) {
    if (!member.operatorId) continue;
    totals.set(member.operatorId, (totals.get(member.operatorId) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  const out = new Map<string, MemberLabel>();
  for (const member of members) {
    const key = memberKeyOf(member, members);
    const operatorId = member.operatorId;
    if (!operatorId) { out.set(member.slotId, { key, label: member.operatorName ?? '待选择干员' }); continue; }
    const index = (seen.get(operatorId) ?? 0) + 1;
    seen.set(operatorId, index);
    const duplicate = (totals.get(operatorId) ?? 1) > 1;
    const name = member.operatorName ?? store.getOperator(operatorId)?.name ?? operatorId;
    out.set(member.slotId, {
      key,
      label: duplicate ? `${name} #${index}` : name,
      ...(duplicate ? { duplicateIndex: index } : {}),
    });
  }
  return out;
}

/**
 * 更新编队成员列表并同步重映射跨成员引用：
 * - 同名干员删掉靠前的槽位后，存活槽位的 `memberKey`（`op#2 → op#1`）同步更新；
 * - 被删除或更换干员的槽位从指定 Buff 中移除，不回退到全队；
 * - 指向已删除槽位的队友引用参数（如帕拉斯 S3）与阿戈尔关系一并清理。
 */
export function updateDraftMembers(draft: Draft, nextMembers: DraftMember[]): Draft {
  const oldLabels = memberLabels(draft.members);
  const newLabels = memberLabels(nextMembers);
  const oldBySlot = new Map(draft.members.map((member) => [member.slotId, member]));
  const nextSlotIds = new Set(nextMembers.map((member) => member.slotId));
  const keyRemap = new Map<string, string>();
  for (const member of nextMembers) {
    const previous = oldBySlot.get(member.slotId);
    if (!previous || previous.operatorId !== member.operatorId) continue;
    const oldKey = oldLabels.get(member.slotId)?.key;
    const newKey = newLabels.get(member.slotId)?.key;
    if (oldKey && newKey) keyRemap.set(oldKey, newKey);
  }
  const cleanedMembers = nextMembers.map((member) => {
    let changed = false;
    let egirTarget = member.egirTarget;
    if (egirTarget && (!nextSlotIds.has(egirTarget) || egirTarget === member.slotId)) {
      egirTarget = undefined;
      changed = true;
    }
    let egirNeighbors = member.egirNeighbors;
    if (egirNeighbors) {
      const filtered = egirNeighbors.filter((id) => nextSlotIds.has(id) && id !== member.slotId);
      if (filtered.length !== egirNeighbors.length) {
        egirNeighbors = filtered.length ? filtered : undefined;
        changed = true;
      }
    }
    let params = member.params;
    if (params) {
      const entries = Object.entries(params);
      const kept = entries.filter(([, value]) =>
        typeof value !== 'string' || value === 'self' || !oldBySlot.has(value) || nextSlotIds.has(value));
      if (kept.length !== entries.length) {
        params = kept.length ? Object.fromEntries(kept) : undefined;
        changed = true;
      }
    }
    return changed ? { ...member, egirTarget, egirNeighbors, params } : member;
  });
  const buffs = draft.buffs?.map((buff) => {
    if (buff.scope.mode !== 'members') return buff;
    const prevKeys = buff.scope.memberKeys;
    const nextKeys = [...new Set(prevKeys.flatMap((key) => {
      const mapped = keyRemap.get(key);
      return mapped ? [mapped] : [];
    }))];
    if (nextKeys.length === prevKeys.length && nextKeys.every((key, i) => key === prevKeys[i])) {
      return buff;
    }
    return { ...buff, scope: { mode: 'members' as const, memberKeys: nextKeys } };
  });
  return { ...draft, members: cleanedMembers, ...(buffs !== undefined ? { buffs } : {}) };
}

/** 卫戍协议只有两档养成，先用默认值占位，warning 提醒用户核对 */
export function defaultProgress(state: 'normal' | 'golden', operatorId?: string | null, tier?: CvCardTier | null): {
  level: number;
  elite: 0 | 1 | 2;
  moduleStage: 0 | 1 | 2 | 3;
} {
  const kit = operatorId ? getOperatorKit(operatorId) : undefined;
  const progress = kit?.progress?.[state];
  let moduleStage: DraftMember['moduleStage'] = 0;
  if (state === 'golden') {
    if (kit?.defaultModule) {
      const stages = kit.modules[kit.defaultModule]?.stages.length ?? 0;
      // V3_1 外援槽 chess_char_{5,6}_diy*_b 的 equipLevel 分别是 1 和 3。
      moduleStage = tier == null ? kit.moduleStage : Math.min(tier === 5 ? 1 : 3, stages) as DraftMember['moduleStage'];
    } else if (!kit) {
      moduleStage = 1;
    }
  }
  return { ...(progress ?? { level: state === 'golden' ? 60 : 1, elite: 2 }), moduleStage };
}

/** 某干员在当前养成档下可选的技能绑定 id（形如 sbell2.s3.r7） */
export function availableSkills(
  operatorId: string | null,
  state: 'normal' | 'golden',
): { id: string; label: string; icon?: string }[] {
  if (!operatorId) return [];
  // 棋子配装与模拟使用同一份技能顺序。
  const kit = getOperatorKit(operatorId);
  if (kit) {
    const short = operatorId.split('_').at(-1)!;
    const rank = state === 'golden' ? 7 : 4;
    const idx = state === 'golden' ? 1 : 0;
    const out: { id: string; label: string; icon?: string }[] = [];
    kit.skills.forEach((pair, i) => {
      const skill = pair[idx];
      if (skill) out.push({
        id: `${short}.s${i + 1}.r${rank}`,
        label: `${skill.name}（Rank${rank}）`,
        // 客户端图标名不一定等于 `skchr_<短id>_<sN>`：通用技能是 skcom_*，个别干员的编号也不同。
        icon: skill.skillId,
      });
    });
    return out;
  }
  const rank = state === 'golden' ? 7 : 4;
  return store
    .skillsForOperator(operatorId)
    .filter((s) => s.rank === rank)
    .map((s) => ({ id: s.id, label: `${s.name}（Rank${s.rank}）` }));
}

export function pickDefaultSkill(operatorId: string | null, state: 'normal' | 'golden'): string | null {
  const list = availableSkills(operatorId, state);
  const kit = operatorId ? getOperatorKit(operatorId) : undefined;
  if (kit) return list[kit.defaultSkill - 1]?.id ?? null;
  return list.length ? (list[list.length - 1]?.id ?? null) : null;
}

export function emptyMember(): DraftMember {
  const progress = defaultProgress('golden');
  return {
    slotId: newSlotId(),
    operatorId: null,
    operatorName: null,
    state: 'golden',
    ...progress,
    modules: [],
    potential: 0,
    cultivationTier: defaultCultivationNum(),
    equipment: [],
    activeSkill: null,
    confidence: 0,
    stateConfidence: 0,
    equipmentConfidence: [],
    warnings: [],
    bbox: null,
    origin: 'manual',
  };
}

export function emptyDraft(): Draft {
  return {
    scene: null,
    imageSize: null,
    members: [],
    covenants: [],
    covenantMode: 'auto',
    unassigned: [],
    capturedAt: null,
    buffs: [],
    potentialMode: 'team',
    teamPotential: 0,
    teamCultivationTier: defaultCultivationNum(),
  };
}

function toDraftEquipment(item: CvEquipmentItem): DraftEquipment | null {
  if (!item.equipment_id) return null;
  return { itemId: item.equipment_id, grade: item.grade ?? 1, source: 'slot' };
}

function cardToMember(card: CvCard): DraftMember {
  const warnings: DraftWarning[] = [];
  const isBattleSprite = card.state_evidence?.source === 'battle_sprite';
  const topCandidate = card.operator_candidates?.[0];
  const rawOperatorId = card.operator_id;
  let operatorId = rawOperatorId;
  let uncatalogedReason: 'missing' | 'rotated' | null = null;
  if (operatorId) {
    const operator = store.getOperator(operatorId);
    if (!operator) {
      operatorId = null;
      uncatalogedReason = 'missing';
    } else if (operator.rotatedOut) {
      operatorId = null;
      uncatalogedReason = 'rotated';
    }
  }

  const confidence = card.operator_id
    ? (card.operator_candidates?.[0]?.score ?? card.detection_score ?? 0)
    : (topCandidate?.score ?? 0);

  const candidateHint = (card.operator_candidates ?? [])
    .slice(0, 3)
    .map((candidate) => `${candidate.name} ${(candidate.score * 100).toFixed(0)}%`)
    .join(' / ');
  const isPortraitV1 = topCandidate?.['source'] === 'portrait_v1';
  const secondCandidate = card.operator_candidates?.[1];
  const candidateMargin = secondCandidate ? confidence - secondCandidate.score : 1;

  if (!card.operator_id) {
    warnings.push({
      level: 'warn',
      text: candidateHint
        ? `干员置信度不足，请手动选择（候选：${candidateHint}）`
        : '干员未识别，请手动选择',
    });
  } else if (uncatalogedReason === 'rotated') {
    const name = card.operator_name ?? rawOperatorId ?? '';
    warnings.push({ level: 'warn', text: `干员「${name}」当前赛季已轮换退环境，请手动选择或移除` });
  } else if (uncatalogedReason === 'missing') {
    const name = card.operator_name ?? rawOperatorId ?? '';
    warnings.push({ level: 'warn', text: `干员「${name}」暂未收录到计算器数据，请手动选择或移除` });
  } else if (isBattleSprite) {
    if (confidence > 0 && confidence < 0.46) {
      warnings.push({
        level: 'warn',
        text: candidateHint
          ? `干员识别置信度偏低（${Math.floor(confidence * 100)}%，候选：${candidateHint}）`
          : `干员识别置信度偏低（${Math.floor(confidence * 100)}%）`,
      });
    }
  } else if (confidence > 0 && (isPortraitV1 ? (confidence < 0.68 && candidateMargin < 0.06) : confidence < 0.75)) {
    warnings.push({ level: 'warn', text: `干员识别置信度偏低（${Math.floor(confidence * 100)}%）` });
  }

  const state: 'normal' | 'golden' = card.state ?? 'golden';
  const rawGoldScore = isBattleSprite ? card.state_evidence?.gold_score : undefined;
  const goldScore = typeof rawGoldScore === 'number' && Number.isFinite(rawGoldScore) ? rawGoldScore : null;
  if (!card.state) {
    warnings.push(isBattleSprite
      ? { level: 'info', text: '战斗截图不含精锐标记，默认按精锐处理' }
      : { level: 'warn', text: '稀有度未识别，默认按精锐处理' });
  } else if (goldScore !== null) {
    const pct = Math.round(goldScore * 100);
    warnings.push({
      level: 'info',
      text: state === 'golden'
        ? `战斗截图按金光推定为精锐（${pct}%），请按需核对`
        : `战斗截图按金光推定为普通（金光 ${pct}%），请按需核对`,
    });
  }
  const levelScore = card.state_evidence?.source === 'web_level' ? card.state_evidence.score : null;
  const goldConfidence = goldScore !== null
    ? Math.round((state === 'golden' ? goldScore : 1 - goldScore) * 10000) / 10000
    : null;

  const tier = card.tier === 5 || card.tier === 6 ? card.tier : null;
  const progress = defaultProgress(state, operatorId, tier);
  warnings.push({
    level: 'info',
    text: tier === null ? '等级、精英化和模组档按干员默认值填入' : '等级与精英化按赛季规则填入',
  });
  const kit = operatorId ? getOperatorKit(operatorId) : undefined;
  if (!isBattleSprite && tier === null && state === 'golden' && kit?.defaultModule && kit.tier >= 5) {
    warnings.push({ level: 'warn', text: '等阶未读出，模组档按干员默认值填入，请核对' });
  }

  const equipment: DraftEquipment[] = [];
  const equipmentConfidence: number[] = [];
  let unidentifiedGear = 0;
  for (const slot of card.slots ?? []) {
    const draftItem = toDraftEquipment(slot);
    if (!draftItem) {
      if (slot.occupied) unidentifiedGear += 1;
      continue;
    }
    equipment.push(draftItem);
    equipmentConfidence.push(slot.equipment_candidates?.[0]?.score ?? slot.detection_score ?? 0);
    if (slot.source !== 'yolo') {
      warnings.push({ level: 'info', text: `装备来自补检（${slot.source}）` });
    }
  }
  if (unidentifiedGear > 0) {
    warnings.push({
      level: 'warn',
      text: unidentifiedGear === 1
        ? '有装备槽已占用但未识别出装备'
        : `有 ${unidentifiedGear} 个装备槽已占用但未识别出装备`,
    });
  }

  return {
    slotId: newSlotId(),
    operatorId,
    operatorName: operatorId
      ? (store.getOperator(operatorId)?.name ?? card.operator_name)
      : (card.operator_id ? card.operator_name : null),
    state,
    tier,
    ...progress,
    modules: [],
    potential: 0,
    cultivationTier: defaultMemberCultivationTier(operatorId),
    equipment,
    activeSkill: pickDefaultSkill(operatorId, state),
    confidence,
    stateConfidence: typeof levelScore === 'number'
      ? levelScore
      : (goldConfidence !== null ? goldConfidence : (card.state ? card.detection_score ?? 0 : 0)),
    equipmentConfidence,
    warnings,
    bbox: card.bbox,
    origin: 'cv',
  };
}

function covenantToDraft(c: CvCovenant): DraftCovenant | null {
  if (!c.id || !store.getCovenant(c.id)) {
    if (c.name) {
      return {
        id: '',
        name: c.name,
        stacks: c.stacks ?? 0,
        active: c.active ?? true,
        level: c.level,
        confidence: c.icon_candidates?.[0]?.score ?? 0,
        warnings: [{ level: 'warn', text: '盟约未匹配到内置数据，请手动选择' }],
        bbox: c.bbox,
      };
    }
    return null;
  }
  const usesStacks = store.covenantUsesStacks(c.id);
  const warnings: DraftWarning[] = [];
  // 没有层数概念的盟约：CV 读不到层数是正常的，不该报 warning，层数也不该带进草稿。
  if (usesStacks && c.stacks_status !== 'read') {
    warnings.push({ level: 'warn', text: `层数识别状态：${c.stacks_status}` });
  }
  return {
    id: c.id,
    name: c.name ?? store.getCovenant(c.id)?.name ?? c.id,
    stacks: usesStacks ? c.stacks ?? 0 : 0,
    active: c.active ?? true,
    level: c.level,
    confidence: c.icon_candidates?.[0]?.score ?? c.detection_score ?? 0,
    warnings,
    bbox: c.bbox,
  };
}

function isBetterDraftCovenant(candidate: DraftCovenant, current: DraftCovenant): boolean {
  if (candidate.warnings.length !== current.warnings.length) return candidate.warnings.length < current.warnings.length;
  const candLevel = candidate.level !== null ? 1 : 0;
  const currLevel = current.level !== null ? 1 : 0;
  if (candLevel !== currLevel) return candLevel > currLevel;
  const candStacks = candidate.stacks > 0 ? 1 : 0;
  const currStacks = current.stacks > 0 ? 1 : 0;
  if (candStacks !== currStacks) return candStacks > currStacks;
  return candidate.confidence > current.confidence;
}

function dedupDraftCovenants(rows: DraftCovenant[]): DraftCovenant[] {
  const kept: DraftCovenant[] = [];
  const indexByKey = new Map<string, number>();
  for (const row of rows) {
    const key = row.id || `unmatched:${row.name}`;
    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      indexByKey.set(key, kept.length);
      kept.push(row);
    } else if (isBetterDraftCovenant(row, kept[existingIdx]!)) {
      kept[existingIdx] = row;
    }
  }
  return kept;
}

export function fromCv(res: CvResponse): Draft {
  return {
    scene: res.scene,
    imageSize: res.image_size,
    members: (res.cards ?? []).map(cardToMember),
    covenants: dedupDraftCovenants((res.covenants ?? []).map(covenantToDraft).filter((c): c is DraftCovenant => c !== null)),
    covenantMode: 'auto',
    unassigned: (res.unassigned_equipment ?? [])
      .map(toDraftEquipment)
      .filter((e): e is DraftEquipment => e !== null),
    capturedAt: Date.now(),
    buffs: [],
    potentialMode: 'team',
    teamPotential: 0,
    teamCultivationTier: defaultCultivationNum(),
  };
}

export function fromCvTeam(res: CvResponse, team: CvTeam): Draft {
  return fromCv({
    ...res,
    covenants: team.covenants,
    cards: team.cards,
    inventory: [],
    unassigned_equipment: [],
  });
}

export function mergePartialCvDraft(current: Draft, incoming: Draft, section: 'members' | 'covenants'): Draft {
  if (section === 'members') {
    return {
      ...incoming,
      covenantMode: current.covenantMode,
      covenants: current.covenants.map((row) => row.bbox ? { ...row, bbox: null } : row),
    };
  }
  return {
    ...current,
    scene: incoming.scene,
    imageSize: incoming.imageSize,
    capturedAt: incoming.capturedAt,
    members: current.members.map((member) => member.bbox ? { ...member, bbox: null } : member),
    covenants: incoming.covenants,
    covenantMode: 'manual',
  };
}

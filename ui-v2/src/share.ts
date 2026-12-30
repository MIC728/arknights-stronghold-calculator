/**
 * 分享链接：Draft + 场景设置 ↔ 紧凑二进制载荷 + URL 辅助。
 *
 * 只序列化「会影响计算结果」的字段：干员养成、装备、技能、可调参数，
 * 盟约、盟约模式、待分配装备，以及全部场景 / Boss 设置。
 * CV 相关的置信度、warning、bbox、origin 等一律丢弃，载入时重置。
 *
 * 新版链接用二进制 + 表下标（见 share-binary.ts / share-tables.ts）大幅缩短长度；
 * 旧版字符串载荷（z/j 前缀）仍可解码，保持向后兼容。
 */
import type { Draft, DraftBuff, DraftBuffScope, DraftCovenant, DraftEquipment } from './state/draft.ts';
import { defaultCultivationNum, defaultMemberCultivationTier, emptyDraft, emptyMember, makeCovenant, newBuffId } from './state/draft.ts';
import type { ScenarioSettings } from './api/engine.ts';
import { toCovenants } from './api/engine.ts';
import { defaultScenarioSettings } from './lineup.ts';
import * as store from '../../src/data/store.ts';
import { SPECIAL_HEAVY_HAMMERS } from '../../src/domain/equipment.ts';
import { getOperatorKit } from '../../src/data/kits.ts';
import { packJson, unpackJson, packBinary, unpackBinary } from './share-codec.ts';
import { presetOf } from './buff-presets.ts';
import { SHARE_TABLE, SHARE_TABLE_VERSION, operatorIndex, equipmentIndex, covenantIndex, moduleIndex, bossIndex, modeIndex } from './share-tables.ts';
import type { ShareTable } from './share-tables.ts';
import type { Ref8, RefVar, ShareBinary, BinMember, BinCovenant, BinEquip, BinBuff } from './share-binary.ts';
import { encodeShareBinary, decodeShareBinary, REF8_MAX_INDEX } from './share-binary.ts';

const SOURCES = ['slot', 'shadow', 'covenant', 'strategy'] as const;

export interface ShareSnapshot {
  draft: Draft;
  settings: ScenarioSettings;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* ------------------------------------------------------------------ *
 * 旧版 v1 字符串载荷解码（仅供已发出的 z/j 链接兼容）
 * ------------------------------------------------------------------ */

type EquipWire = [itemId: string, grade: 1 | 2, sourceIdx: number];
type MemberWire = [
  operatorId: string | null, stateIdx: 0 | 1, level: number, elite: 0 | 1 | 2, moduleStage: 0 | 1 | 2 | 3,
  modules: string[], potential: number, equipment: EquipWire[], activeSkill: string | null,
  params: Record<string, number | string> | null,
];
type CovenantWire = [id: string, stacks: number, active: 0 | 1, level: 1 | 2 | null, name: string];
type BossWire = [bossId: string, modeId: string, players: number | null, condition: boolean | null];
type SettingsWire = [
  phaseIdx: 0 | 1, duration: number, targetDef: number, targetRes: number, targetHp: number, boss: BossWire | null,
  ursusKills: number, ursusStacksPerKill: number | null, steadfastUptime: number | null, elementBurstCoverage: number | null,
  abnormalCoverage: number | null, paralysisCoverage: number | null, lethania6Aspd: number | null,
  indomKnockoutInterval?: number | null,
];

function fromEquipWire([itemId, grade, src]: EquipWire): DraftEquipment {
  return { itemId, grade, source: SOURCES[src] ?? 'slot' };
}

function fromPayloadV1(raw: unknown): ShareSnapshot {
  if (!isObject(raw) || raw.v !== 1) throw new Error('不支持的分享链接格式');
  const d = raw.d;
  const s = raw.s;
  if (!isObject(d) || !Array.isArray(d.m) || !Array.isArray(d.c) || !Array.isArray(d.u)) {
    throw new Error('分享链接缺少编队数据');
  }
  if (!Array.isArray(s) || s.length < 13) throw new Error('分享链接缺少场景数据');

  const members = (d.m as MemberWire[]).map((wire) => {
    const [operatorId, stateIdx, level, elite, moduleStage, modules, potential, equipment, activeSkill, params] = wire;
    const m = emptyMember();
    m.operatorId = operatorId;
    m.operatorName = operatorId ? (store.getOperator(operatorId)?.name ?? null) : null;
    m.state = stateIdx === 1 ? 'golden' : 'normal';
    m.level = level;
    m.elite = elite;
    m.moduleStage = moduleStage;
    m.modules = [...modules];
    m.potential = potential;
    // v1 无养成档字段：按干员默认（原型 0 / 其余最高）。
    m.cultivationTier = defaultMemberCultivationTier(operatorId);
    m.equipment = equipment.map(fromEquipWire);
    m.activeSkill = activeSkill;
    if (params) m.params = { ...params };
    m.confidence = 1;
    m.stateConfidence = 1;
    m.equipmentConfidence = m.equipment.map(() => 1);
    m.warnings = [];
    m.bbox = null;
    m.origin = 'manual';
    return m;
  });

  const covenants = (d.c as CovenantWire[]).map(([id, stacks, active, level, name]) => {
    const covenant = makeCovenant(id, stacks, active === 1, level);
    if (name) covenant.name = name;
    return covenant;
  });

  const unassigned = (d.u as EquipWire[]).map(fromEquipWire);

  const draft = emptyDraft();
  draft.members = members;
  draft.covenants = covenants;
  draft.covenantMode = d.k === 'manual' ? 'manual' : 'auto';
  draft.unassigned = unassigned;

  const [phaseIdx, duration, targetDef, targetRes, targetHp, boss, ursusKills, ursusStacksPerKill,
    steadfastUptime, elementBurstCoverage, abnormalCoverage, paralysisCoverage, lethania6Aspd] =
    s as unknown as SettingsWire;
  // v1 追加字段：旧链接没有第 14 项，按关闭处理。
  const indomKnockoutInterval = typeof s[13] === 'number' ? s[13] : null;

  const base = defaultScenarioSettings();
  const settings: ScenarioSettings = {
    ...base,
    phase: phaseIdx === 0 ? 'boss' : 'wave',
    duration,
    targetDef,
    targetRes,
    targetHp,
    boss: boss
      ? {
        bossId: boss[0],
        modeId: boss[1],
        ...(boss[2] !== null ? { players: boss[2] } : {}),
        ...(boss[3] !== null ? { condition: boss[3] } : {}),
      }
      : undefined,
    ursusKills,
    ursusStacksPerKill,
    steadfastUptime,
    elementBurstCoverage,
    abnormalCoverage,
    paralysisCoverage,
    lethania6Aspd,
    indomKnockoutInterval,
  };

  return { draft, settings };
}

/* ------------------------------------------------------------------ *
 * 新版：Snapshot ↔ 二进制载荷
 * ------------------------------------------------------------------ */

/** 表内能查到下标就用下标；否则内联原字符串，保证跨版本也能还原。 */
function ref8Of(map: Map<string, number>, id: string): Ref8 {
  const i = map.get(id);
  return i === undefined || i > REF8_MAX_INDEX ? id : i;
}

function refVarOf(map: Map<string, number>, id: string | null): RefVar {
  return id ? (map.get(id) ?? id) : null;
}

const SKILL_SLOT_RE = /\.s([123])(?:\.r[47])?$/;

function toBinEquip(item: DraftEquipment): BinEquip {
  const idx = SOURCES.indexOf(item.source);
  return {
    itemId: ref8Of(equipmentIndex, item.itemId),
    grade: item.grade,
    source: (idx >= 0 ? idx : 0) as BinEquip['source'],
  };
}

/** 伤害类型 ↔ 二进制码：0 未选 / 1 物理 / 2 法术 / 3 真实 / 4 元素。 */
const DAMAGE_TYPE_CODES = ['physical', 'arts', 'true', 'element'] as const;
const damageTypeCodeOf = (type: DraftBuff['damageType']): 0 | 1 | 2 | 3 | 4 => {
  const i = type ? DAMAGE_TYPE_CODES.indexOf(type) : -1;
  return (i >= 0 ? i + 1 : 0) as 0 | 1 | 2 | 3 | 4;
};
const damageTypeFromCode = (code: number): DraftBuff['damageType'] =>
  code >= 1 && code <= 4 ? DAMAGE_TYPE_CODES[code - 1] : undefined;

/** 自定义 Buff ↔ 二进制：作用范围用枚举 + 字符串键（memberKey / operatorId）。 */
function toBinBuff(buff: DraftBuff): BinBuff {
  const scope = buff.scope;
  return {
    presetId: buff.presetId,
    value: buff.value,
    valueMode: buff.valueMode === 'flat' ? (buff.flatStage === 'final' ? 2 : 1) : 0,
    scopeMode: scope.mode === 'members' ? 1 : scope.mode === 'operators' ? 2 : 0,
    keys: scope.mode === 'members' ? [...scope.memberKeys] : scope.mode === 'operators' ? [...scope.operatorIds] : [],
    enabled: buff.enabled ? 1 : 0,
    // v5：额外伤害配置（其它模板写 0）。
    damageTypeCode: damageTypeCodeOf(buff.damageType),
    extraMode: buff.extraMode === 'hit' ? 1 : 0,
    // 递归字段仅为旧数据兼容保留；新 UI 恒为不递归，写死 0。
    propagate: 0,
  };
}

function fromBinBuff(bin: BinBuff): DraftBuff {
  const scope: DraftBuffScope = bin.scopeMode === 1
    ? { mode: 'members', memberKeys: [...bin.keys] }
    : bin.scopeMode === 2
      ? { mode: 'operators', operatorIds: [...bin.keys] }
      : { mode: 'all' };
  const damageType = damageTypeFromCode(bin.damageTypeCode ?? 0);
  // 额外伤害与合并后的「造成伤害提升」(dmg_up) 才回填 damageType；
  // 旧的分类模板自带固定类型（damageType 由 preset 决定），不写进 DraftBuff。
  const preset = presetOf(bin.presetId);
  const isExtra = preset?.kind === 'extraDamage';
  const isDmgUp = Boolean(preset?.selectableDamageTypes);
  const isFlat = bin.valueMode === 1 || bin.valueMode === 2;
  const flatStage = bin.valueMode === 2 && preset?.flatFinalKind ? 'final' as const : undefined;
  return {
    id: newBuffId(),
    presetId: bin.presetId,
    value: bin.value,
    valueMode: isFlat ? 'flat' : 'percent',
    ...(flatStage ? { flatStage } : {}),
    scope,
    enabled: bin.enabled === 1,
    ...((isExtra || isDmgUp) && damageType ? { damageType } : {}),
    ...(isExtra ? { extraMode: bin.extraMode === 1 ? 'hit' as const : 'direct' as const } : {}),
    // 旧链接里的 propagate 会被忽略：UI 模型不再有该字段，恒按不递归结算。
  };
}

function toBinary({ draft, settings }: ShareSnapshot): ShareBinary {
  const indices = new Map(draft.members.map((m, i) => [m.slotId, i]));
  const usesSampling = toCovenants(draft).some(s => s.active &&
    (s.id === 'swiftShip' || (s.id === 'yanShip' && (s.activationCount ?? s.contributors) >= 6)));
  const members: BinMember[] = draft.members.map((member, memberIndex) => {
    let skill: BinMember['skill'] = 0;
    if (member.activeSkill) {
      const match = getOperatorKit(member.operatorId ?? '') ? SKILL_SLOT_RE.exec(member.activeSkill) : null;
      const slot = match ? Number(match[1]) : 0;
      skill = slot === 1 || slot === 2 || slot === 3 ? slot : member.activeSkill;
    }
    const memberParams = Object.entries(member.params ?? {}).flatMap(([key, value]): [string, number][] => {
      if (typeof value !== 'string' || value === 'self') return [];
      const targetIndex = indices.get(value);
      return targetIndex !== undefined && targetIndex !== memberIndex ? [[key, targetIndex]] : [];
    });
    return {
      operatorId: refVarOf(operatorIndex, member.operatorId),
      ...(member.egirTarget && { egirTarget: indices.get(member.egirTarget) }),
      ...(member.egirNeighbors && { egirNeighbors: member.egirNeighbors.flatMap(id => indices.get(id) ?? []).slice(0, 4) }),
      ...(memberParams.length ? { memberParams } : {}),
      state: member.state === 'golden' ? 1 : 0,
      level: member.level,
      elite: member.elite,
      moduleStage: member.moduleStage,
      tier: member.tier === 5 || member.tier === 6 ? member.tier : 0,
      potential: member.potential,
      modules: member.modules.map((id) => ref8Of(moduleIndex, id)),
      equipment: member.equipment.map(toBinEquip),
      skill,
      params: Object.entries(member.params ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === 'number'),
      away: member.away === true ? 1 : 0,
      cultivationTier: member.cultivationTier ?? defaultCultivationNum(),
    };
  });

  const covenants: BinCovenant[] = draft.covenants.map((row) => {
    const id = ref8Of(covenantIndex, row.id);
    return {
      id,
      stacks: row.stacks,
      active: row.active ? 1 : 0,
      level: row.level ?? 0,
      // 仅当 id 需内联时保留名字，表内 id 的名字可随时从数据源取回。
      name: typeof id === 'string' ? row.name : '',
    };
  });

  const unassigned: BinEquip[] = draft.unassigned.map(toBinEquip);

  const boss = settings.boss;
  return {
    members,
    covenants,
    covenantMode: draft.covenantMode === 'manual' ? 1 : 0,
    unassigned,
    buffs: (draft.buffs ?? []).map(toBinBuff),
    // v7 全队潜力 / 养成配置（team 模式）。
    potentialMode: (draft.potentialMode ?? 'team') === 'per' ? 1 : 0,
    teamPotential: draft.teamPotential ?? 0,
    teamCultivationTier: draft.teamCultivationTier ?? defaultCultivationNum(),
    settings: {
      phase: settings.phase === 'boss' ? 0 : 1,
      duration: settings.duration,
      targetDef: settings.targetDef,
      targetRes: settings.targetRes,
      targetHp: settings.targetHp,
      boss: boss
        ? {
          bossId: ref8Of(bossIndex, boss.bossId),
          modeId: ref8Of(modeIndex, boss.modeId),
          players: boss.players ?? null,
          condition: boss.condition ?? null,
        }
        : null,
      ursusKills: settings.ursusKills,
      ursusStacksPerKill: settings.ursusStacksPerKill,
      steadfastUptime: settings.steadfastUptime,
      elementBurstCoverage: settings.elementBurstCoverage,
      abnormalCoverage: settings.abnormalCoverage,
      paralysisCoverage: settings.paralysisCoverage,
      lethania6Aspd: settings.lethania6Aspd,
      indomKnockoutInterval: settings.indomKnockoutInterval,
      ...(usesSampling && { sampling: settings.sampling ?? 'off' }),
      ...(settings.damageCapZero && { damageCapZero: true }),
      kazimierzExtraDeployments: settings.kazimierzExtraDeployments,
      terminalHammerMode: settings.terminalHammerMode === 'manual' ? 1 : 0,
      terminalHammerMask: SPECIAL_HEAVY_HAMMERS.reduce((mask, itemId, index) =>
        settings.terminalHammers?.includes(itemId) ? mask | (1 << index) : mask, 0),
    },
  };
}

function resolve8(ref: Ref8, list: readonly string[]): string | null {
  if (typeof ref === 'string') return ref || null;
  if (typeof ref === 'number') return list[ref] ?? null;
  return null;
}

function resolveVar(ref: Ref8, list: readonly string[]): string | null {
  return resolve8(ref, list);
}

function fromEquipBin(bin: BinEquip): DraftEquipment | null {
  const itemId = resolve8(bin.itemId, SHARE_TABLE.equipment);
  if (!itemId) return null;
  return { itemId, grade: bin.grade, source: SOURCES[bin.source] ?? 'slot' };
}

function fromBinary(result: { payload: ShareBinary; tableVersion: number }): ShareSnapshot {
  const { payload, tableVersion } = result;
  if (!(typeof tableVersion === 'number' && tableVersion >= 1 && tableVersion <= SHARE_TABLE_VERSION)) {
    throw new Error('分享链接来自更新版本，请刷新页面');
  }
  const table: ShareTable = SHARE_TABLE;

  const members = payload.members.map((bin) => {
    const m = emptyMember();
    const operatorId = resolveVar(bin.operatorId, table.operators);
    m.operatorId = operatorId;
    m.operatorName = operatorId ? (store.getOperator(operatorId)?.name ?? null) : null;
    m.state = bin.state === 1 ? 'golden' : 'normal';
    m.level = bin.level;
    m.elite = bin.elite;
    m.moduleStage = bin.moduleStage;
    m.tier = bin.tier === 5 || bin.tier === 6 ? bin.tier : null;
    m.potential = bin.potential;
    m.modules = bin.modules
      .map((ref) => resolve8(ref, table.modules))
      .filter((id): id is string => !!id);
    m.equipment = bin.equipment
      .map(fromEquipBin)
      .filter((e): e is DraftEquipment => e !== null);
    if (bin.skill === 0) {
      m.activeSkill = null;
    } else if (typeof bin.skill === 'number') {
      const short = operatorId ? operatorId.split('_').at(-1) : null;
      const rank = m.state === 'golden' ? 7 : 4;
      m.activeSkill = short ? `${short}.s${bin.skill}.r${rank}` : null;
    } else {
      m.activeSkill = bin.skill;
    }
    if (bin.params.length) m.params = Object.fromEntries(bin.params);
    // 旧链接（v2–v5）没有 away 字段，解码端已补 0；只有 true 时写入，保持数据干净。
    if (bin.away === 1) m.away = true;
    // v7 养成档；旧链接为 -1，回退到该成员默认档（原型 0 / 其余最高）。
    m.cultivationTier = bin.cultivationTier !== undefined && bin.cultivationTier >= 0
      ? bin.cultivationTier
      : defaultMemberCultivationTier(operatorId);
    m.confidence = 1;
    m.stateConfidence = 1;
    m.equipmentConfidence = m.equipment.map(() => 1);
    m.warnings = [];
    m.bbox = null;
    m.origin = 'manual';
    return m;
  });

  payload.members.forEach((bin, i) => {
    if (bin.egirTarget != null) members[i]!.egirTarget = members[bin.egirTarget]!.slotId;
    if (bin.egirNeighbors) members[i]!.egirNeighbors = bin.egirNeighbors.map(j => members[j]!.slotId);
    if (bin.memberParams?.length) {
      const next = { ...(members[i]!.params ?? {}) };
      for (const [key, targetIndex] of bin.memberParams) {
        const target = members[targetIndex];
        if (target) next[key] = target.slotId;
      }
      members[i]!.params = next;
    }
  });
  const covenants: DraftCovenant[] = payload.covenants.map((bin) => {
    const id = resolve8(bin.id, table.covenants) ?? '';
    const level = bin.level === 1 || bin.level === 2 ? bin.level : null;
    const covenant = makeCovenant(id, bin.stacks, bin.active === 1, level);
    if (bin.name) covenant.name = bin.name;
    return covenant;
  });

  const unassigned = payload.unassigned
    .map(fromEquipBin)
    .filter((e): e is DraftEquipment => e !== null);

  const draft = emptyDraft();
  draft.members = members;
  draft.covenants = covenants;
  draft.covenantMode = payload.covenantMode === 1 ? 'manual' : 'auto';
  draft.unassigned = unassigned;
  draft.buffs = payload.buffs.map(fromBinBuff);
  // v7+ 全队潜力 / 养成配置；旧链接缺省 team 模式、潜力 0、最高养成档。
  draft.potentialMode = payload.potentialMode === 1 ? 'per' : 'team';
  draft.teamPotential = payload.teamPotential ?? 0;
  draft.teamCultivationTier = payload.teamCultivationTier !== undefined && payload.teamCultivationTier >= 0
    ? payload.teamCultivationTier
    : defaultCultivationNum();

  const s = payload.settings;
  const boss = s.boss;
  const bossId = boss ? resolve8(boss.bossId, table.bosses) : null;
  const modeId = boss ? resolve8(boss.modeId, table.modes) : null;
  const base = defaultScenarioSettings();
  const settings: ScenarioSettings = {
    ...base,
    phase: s.phase === 0 ? 'boss' : 'wave',
    duration: s.duration,
    targetDef: s.targetDef,
    targetRes: s.targetRes,
    targetHp: s.targetHp,
    boss: boss && bossId && modeId
      ? {
        bossId,
        modeId,
        ...(boss.players !== null ? { players: boss.players } : {}),
        ...(boss.condition !== null ? { condition: boss.condition } : {}),
      }
      : undefined,
    ursusKills: s.ursusKills,
    ursusStacksPerKill: s.ursusStacksPerKill,
    steadfastUptime: s.steadfastUptime,
    elementBurstCoverage: s.elementBurstCoverage,
    abnormalCoverage: s.abnormalCoverage,
    paralysisCoverage: s.paralysisCoverage,
    lethania6Aspd: s.lethania6Aspd,
    indomKnockoutInterval: s.indomKnockoutInterval ?? null,
    ...(s.sampling && { sampling: s.sampling }),
    ...(s.damageCapZero && { damageCapZero: true }),
    ...(s.kazimierzExtraDeployments !== undefined ? { kazimierzExtraDeployments: s.kazimierzExtraDeployments } : {}),
    terminalHammerMode: s.terminalHammerMode === 1 ? 'manual' : 'auto',
    terminalHammers: s.terminalHammerMode === 1
      ? SPECIAL_HEAVY_HAMMERS.filter((_, index) => ((s.terminalHammerMask ?? 0) & (1 << index)) !== 0)
      : [...SPECIAL_HEAVY_HAMMERS],
  };

  return { draft, settings };
}

/* ------------------------------------------------------------------ *
 * 对外 API
 * ------------------------------------------------------------------ */

export async function encodeShare(snapshot: ShareSnapshot): Promise<string> {
  return packBinary(encodeShareBinary(toBinary(snapshot), SHARE_TABLE_VERSION));
}

export async function decodeShare(token: string): Promise<ShareSnapshot> {
  const prefix = token.charAt(0);
  if (prefix === 'b' || prefix === 'x') {
    return fromBinary(decodeShareBinary(await unpackBinary(token)));
  }
  return fromPayloadV1(await unpackJson(token));
}

export function buildShareUrl(token: string): string {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('s', token);
  return url.href;
}

export function readShareToken(): string | null {
  return new URLSearchParams(location.search).get('s') || null;
}

export function clearShareToken(): void {
  const url = new URL(location.href);
  if (!url.searchParams.has('s')) return;
  url.searchParams.delete('s');
  history.replaceState(null, '', url.href);
}

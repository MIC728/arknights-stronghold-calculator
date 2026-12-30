/**
 * 自定义 Buff 模板 + 显示文案。
 *
 * UI 只让用户挑模板、填数值、选作用范围；这里把模板翻成引擎认识的
 * `CustomBuffInput` 形状（kind / damageType / targetStat / targetMode / extraMode）。
 * 数值单位保持「玩家看到的单位」：
 *   - 百分比：20 = +20%（damageMult 同类会转成 ×1.2）
 *   - 点数：攻速 30 = 攻速 +30，技力点/秒
 *   - switch：弱点伤害这种纯开关，value 忽略
 */
import type { CustomBuffKind } from '../../src/domain/custom-buff.ts';
import type { DamageType } from '../../src/domain/damage.ts';

/** extraDamage（额外伤害）的子选项；只有它需要额外配置。 */
export interface BuffPresetExtra {
  /** 需要用户选伤害类型（物理/法术/真实/元素），未选则视为无效、不入计算。 */
  needsDamageType: boolean;
  /** 直伤 / 独立命中切换。 */
  modes: readonly ('direct' | 'hit')[];
}

export interface BuffPreset {
  id: string;
  label: string;
  kind: CustomBuffKind;
  unit: 'percent' | 'points' | 'switch';
  group?: string;
  damageType?: DamageType;
  targetStat?: 'def' | 'res';
  /** 目标侧减益：天然全队生效，UI 不显示范围选择 */
  global?: boolean;
  hint?: string;
  defaultValue?: number;
  /** 可在「百分比 / 固定值」之间切换；缺省 = 单一单位（看 unit）。 */
  valueModes?: readonly ('percent' | 'flat')[];
  /** flat 模式替换成的 kind（攻击力固定值加在白值走 atkAdd）。 */
  flatKind?: CustomBuffKind;
  /** flat 模式选「最终加算」时替换成的 kind（攻击力最终加算走 atkFinalAdd）。 */
  flatFinalKind?: CustomBuffKind;
  flatDefaultValue?: number;
  /** 是否为特殊 Buff（无视防御/法抗、额外伤害）；用于卡片摘要与对话框附加控件。 */
  extra?: BuffPresetExtra;
  /**
   * 可选伤害类型（用于 `dmg_up` 的「通用/物理/法术/真实/元素」合并选择）。
   * 提供该字段即表示模板允许用户在选择器里挑类型；缺省 = 固定类型或与类型无关。
   */
  selectableDamageTypes?: readonly (DamageType | 'general')[];
}

export const BUFF_PRESETS: readonly BuffPreset[] = [
  // 属性
  { id: 'atk_pct', label: '攻击力提升', kind: 'atkPct', unit: 'percent',
    valueModes: ['percent', 'flat'], flatKind: 'atkAdd', flatFinalKind: 'atkFinalAdd', defaultValue: 20, flatDefaultValue: 30,
    hint: '百分比为加算桶；固定值可选加在白值（乘区前）或最终加算（乘区后）' },
  { id: 'aspd', label: '攻击速度提升', kind: 'aspd', unit: 'points',
    hint: '按攻速点数结算（30 = 攻速 130），多条相加' },
  // 伤害
  // dmg_up 合并了原本的「物理/法术/真实/元素伤害提升」四个模板：伤害类型在对话框/卡片里选。
  { id: 'dmg_up', label: '造成伤害提升', kind: 'damageMult', unit: 'percent', group: 'dmg_up',
    selectableDamageTypes: ['general', 'physical', 'arts', 'true', 'element'],
    hint: '只有百分比；同类型（含通用不同的类型）只取最高，不同类型相乘' },
  // 以下四个是旧模板，仅为旧方案/旧链接兼容保留（presetOf 可解析），不再出现在选择器里。
  { id: 'phys_dmg_up', label: '物理伤害提升', kind: 'damageMult', unit: 'percent', damageType: 'physical', group: 'phys_dmg_up',
    hint: '只有百分比，只对物理伤害生效；同模板只取最高，不同模板相乘' },
  { id: 'arts_dmg_up', label: '法术伤害提升', kind: 'damageMult', unit: 'percent', damageType: 'arts', group: 'arts_dmg_up',
    hint: '只有百分比，只对法术伤害生效；同模板只取最高，不同模板相乘' },
  { id: 'true_dmg_up', label: '真实伤害提升', kind: 'damageMult', unit: 'percent', damageType: 'true', group: 'true_dmg_up',
    hint: '只有百分比，只对真实伤害生效；同模板只取最高，不同模板相乘' },
  { id: 'element_dmg_up', label: '元素伤害提升', kind: 'damageMult', unit: 'percent', damageType: 'element', group: 'element_dmg_up',
    hint: '只有百分比，只对元素伤害生效；同模板只取最高，不同模板相乘' },
  { id: 'independent_mult', label: '独立乘区', kind: 'damageMultIndependent', unit: 'percent',
    hint: '只有百分比；不参与同名取最高，每条独立相乘' },
  // 目标
  { id: 'def_shred', label: '防御力降低', kind: 'targetShred', unit: 'percent', targetStat: 'def', global: true,
    valueModes: ['percent', 'flat'], defaultValue: 20, flatDefaultValue: 30,
    hint: '作用于目标防御，全队共享；百分比或固定点数，多条相加' },
  { id: 'res_shred', label: '法术抗性降低', kind: 'targetShred', unit: 'percent', targetStat: 'res', global: true,
    valueModes: ['percent', 'flat'], defaultValue: 20, flatDefaultValue: 30,
    hint: '作用于目标法术抗性，全队共享；百分比或固定点数，多条相加' },
  // 技力
  { id: 'fragility', label: '脆弱', kind: 'fragility', unit: 'percent', global: true,
    defaultValue: 20, selectableDamageTypes: ['general', 'physical', 'arts', 'element'],
    hint: '同类脆弱取最高。通用作用于物理、法术和真实伤害，与物理或法术脆弱按倍率相乘。元素脆弱只作用于元素伤害。' },
  { id: 'sp_per_sec', label: '每秒回复技力', kind: 'spPerSecond', unit: 'points', defaultValue: 0.25,
    hint: '只影响技力循环，不直接加伤；技能期间不回复' },
  { id: 'initial_sp', label: '初始技力提升', kind: 'initialSp', unit: 'points', defaultValue: 30,
    hint: '一次性；战斗开始时加，实际不超过技能技力槽' },
  // 特殊
  { id: 'weakness', label: '弱点伤害', kind: 'weakness', unit: 'switch',
    hint: '按物理/法术理论值取高结算，不是额外增伤' },
  { id: 'ignore_def', label: '无视防御', kind: 'ignoreDef', unit: 'percent',
    valueModes: ['percent', 'flat'], defaultValue: 30, flatDefaultValue: 100,
    hint: '攻击方无视目标防御（减免前先扣除），不是对目标的减防，只对被加成的干员生效。百分比或固定点数。' },
  { id: 'ignore_res', label: '无视法术抗性', kind: 'ignoreRes', unit: 'percent',
    valueModes: ['percent', 'flat'], defaultValue: 30, flatDefaultValue: 30,
    hint: '攻击方无视目标法术抗性（减免前先扣除），不是对目标的减抗，只对法术命中生效。百分比或固定点数。' },
  { id: 'extra_damage', label: '额外伤害倍率', kind: 'extraDamage', unit: 'percent',
    defaultValue: 30,
    hint: '直伤给所选类型的原命中加攻击倍率百分点，再一起结算减伤。独立命中仅在非附加命中造成伤害时触发，以最终攻击力乘配置百分比，按所选类型单独结算。',
    extra: { needsDamageType: true, modes: ['direct', 'hit'] } },
];

/** 额外伤害可选伤害类型（对话框与卡片共用）。 */
export const EXTRA_DAMAGE_TYPES: readonly { value: DamageType; label: string }[] = [
  { value: 'physical', label: '物理' },
  { value: 'arts', label: '法术' },
  { value: 'true', label: '真实' },
  { value: 'element', label: '元素' },
];

export const DAMAGE_TYPE_LABEL: Record<DamageType, string> = {
  physical: '物理',
  arts: '法术',
  true: '真实',
  element: '元素',
};

export interface BuffPresetGroup {
  id: string;
  label: string;
  presetIds: readonly string[];
}

export const BUFF_PRESET_GROUPS: readonly BuffPresetGroup[] = [
  { id: 'stats', label: '属性', presetIds: ['atk_pct', 'aspd'] },
  // 伤害组只列「造成伤害提升」+「独立乘区」；旧的四个分类模板已并入 dmg_up，不再列出。
  { id: 'damage', label: '伤害', presetIds: ['dmg_up', 'independent_mult'] },
  { id: 'target', label: '目标', presetIds: ['def_shred', 'res_shred', 'fragility'] },
  { id: 'sp', label: '技力', presetIds: ['sp_per_sec', 'initial_sp'] },
  { id: 'special', label: '特殊', presetIds: ['weakness', 'ignore_def', 'ignore_res', 'extra_damage'] },
];

const PRESET_BY_ID = new Map(BUFF_PRESETS.map((preset) => [preset.id, preset]));

export const presetOf = (id: string): BuffPreset | undefined => PRESET_BY_ID.get(id);

/** 需要的额外配置项（没有就不用于 UI）。 */
export const extraConfigOf = (preset: BuffPreset): BuffPresetExtra | undefined => preset.extra;

export const defaultValue = (preset: Pick<BuffPreset, 'unit'>): number =>
  preset.unit === 'percent' ? 20 : preset.unit === 'points' ? 30 : 0;

/** 模板在某个数值形态下的默认值：flat 取 flatDefaultValue，否则取 defaultValue。 */
export const defaultValueFor = (preset: BuffPreset, mode: 'percent' | 'flat'): number =>
  mode === 'flat'
    ? preset.flatDefaultValue ?? 30
    : preset.defaultValue ?? defaultValue(preset);

/** 该模板是否提供「百分比 / 固定值」切换。 */
export const supportsFlat = (preset: BuffPreset): boolean =>
  Boolean(preset.valueModes && preset.valueModes.includes('flat') && preset.valueModes.includes('percent'));

/** 该模板在固定值模式下是否提供「加在白值 / 最终加算」切换。 */
export const supportsFlatStage = (preset: BuffPreset): boolean => Boolean(preset.flatFinalKind);

/** 数值单位文案：percent → %，flat/攻速 → 点，技力 → 点/秒，开关无。 */
export const unitText = (preset: BuffPreset, mode: 'percent' | 'flat'): string => {
  if (preset.unit === 'switch') return '';
  if (preset.kind === 'spPerSecond') return '点/秒';
  if (mode === 'flat' || preset.unit === 'points') return '点';
  return '%';
};

/** 合并后的「造成伤害提升」伤害类型选项：通用（默认）/ 物理 / 法术 / 真实 / 元素。 */
export const DMG_UP_TYPE_OPTIONS: readonly { value: DamageType | 'general'; label: string }[] = [
  { value: 'general', label: '通用' },
  { value: 'physical', label: '物理' },
  { value: 'arts', label: '法术' },
  { value: 'true', label: '真实' },
  { value: 'element', label: '元素' },
];

export const FRAGILITY_TYPE_OPTIONS: readonly { value: DamageType | 'general'; label: string }[] = [
  { value: 'general', label: '通用' },
  { value: 'physical', label: '物理' },
  { value: 'arts', label: '法术' },
  { value: 'element', label: '元素' },
];

/**
 * 「造成伤害提升」(dmg_up) 的伤害类型 → 引擎分组键。
 * 与旧模板保持一致：通用 = dmg_up，物理 = phys_dmg_up … 元素 = element_dmg_up。
 */
export const dmgUpGroupFor = (damageType?: DamageType): string => {
  switch (damageType) {
    case 'physical': return 'phys_dmg_up';
    case 'arts': return 'arts_dmg_up';
    case 'true': return 'true_dmg_up';
    case 'element': return 'element_dmg_up';
    default: return 'dmg_up';
  }
};

/** dmg_up 卡片摘要用的类型文案；通用返回 null（不额外显示徽标）。 */
export const dmgUpTypeLabel = (damageType?: DamageType): string | null =>
  damageType ? DAMAGE_TYPE_LABEL[damageType] : null;

/**
 * 额外伤害配置摘要，例如「元素 · 独立命中」。
 * 仅在额外伤害模板、且已选伤害类型时返回；否则 null。
 */
export const extraSummary = (
  preset: BuffPreset,
  cfg: { damageType?: DamageType; extraMode?: 'direct' | 'hit' },
): string | null => {
  if (!preset.extra?.needsDamageType || !cfg.damageType) return null;
  const mode = cfg.extraMode === 'hit' ? '独立命中' : '直伤';
  return `${DAMAGE_TYPE_LABEL[cfg.damageType]} · ${mode}`;
};

/**
 * 是否有多个「生效中」的额外伤害 Buff。引擎铁律：额外伤害掷出的命中
 * 不会再触发另一个额外伤害 Buff，只从干员原始命中各结算一次；多个同时存在时
 * UI 需要给出明确提示。入参是任意带 presetId/enabled 的 Buff 列表。
 */
export const countEnabledExtraDamage = (
  buffs: readonly { presetId: string; enabled?: boolean }[],
): number => buffs.filter((buff) => buff.enabled !== false && presetOf(buff.presetId)?.kind === 'extraDamage').length;

/** 多额外伤害提示文案；仅当 ≥2 个生效中的额外伤害 Buff 时返回。 */
export const MULTI_EXTRA_DAMAGE_NOTE = '多个额外伤害 Buff 不会互相触发；只从干员原始命中各结算一次。';
export const multiExtraDamageNote = (
  buffs: readonly { presetId: string; enabled?: boolean }[],
): string | null => (countEnabledExtraDamage(buffs) >= 2 ? MULTI_EXTRA_DAMAGE_NOTE : null);

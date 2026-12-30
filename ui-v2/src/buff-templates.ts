/**
 * 「常用模版」：把一组自定义 Buff 命名为 Buff 组，方便一键复用。
 *
 * 只保存在 localStorage，**绝不写入分享链接**（share 只序列化 draft / settings）。
 * 应用模版时把每条模版缓冲克隆成新的 DraftBuff（新 id），追加到当前 buffs；
 * 模版本身不修改当前 buff。
 *
 * 读取容错：坏 JSON、非数组、缺字段、未知 presetId 一律丢弃，不让坏数据崩页面。
 */
import { presetOf } from './buff-presets.ts';
import { newBuffId } from './state/draft.ts';
import type { DraftBuff, DraftBuffScope } from './state/draft.ts';
import type { DamageType } from '../../src/domain/damage.ts';

/** 模版里的一条缓冲：DraftBuff 去掉 id（应用时再生成）。 */
export interface BuffTemplateBuff {
  presetId: string;
  value: number;
  valueMode?: 'percent' | 'flat';
  flatStage?: 'base' | 'final';
  damageType?: DamageType;
  extraMode?: 'direct' | 'hit';
  scope: DraftBuffScope;
  enabled: boolean;
}

export interface BuffTemplate {
  /** 稳定唯一 id；内置固定前缀 `builtin:`，自定义 `tpl_<uuid>`。 */
  id: string;
  name: string;
  /** 内置常用 Buff 组不可删除/覆盖。 */
  builtin?: boolean;
  buffs: BuffTemplateBuff[];
}

const STORAGE_KEY = 'weishu.next.buff-templates';

/** 内置常用 Buff 组。 */
export const BUILTIN_BUFF_TEMPLATES: readonly BuffTemplate[] = [
  {
    id: 'builtin:originium-floor',
    name: '源石地板',
    builtin: true,
    buffs: [
      { presetId: 'atk_pct', value: 20, valueMode: 'percent', scope: { mode: 'all' }, enabled: true },
      { presetId: 'aspd', value: 20, scope: { mode: 'all' }, enabled: true },
    ],
  },
  {
    id: 'builtin:speed-floor',
    name: '加速地板',
    builtin: true,
    buffs: [
      // 攻速 +30 点为该组的默认数值，可直接应用或在应用后调整。
      { presetId: 'aspd', value: 30, scope: { mode: 'all' }, enabled: true },
    ],
  },
  {
    id: 'builtin:zero-start',
    name: '0s初动',
    builtin: true,
    buffs: [
      { presetId: 'initial_sp', value: 99, scope: { mode: 'all' }, enabled: true },
    ],
  },
];

const storageKey = (): string => STORAGE_KEY;

/* ---------------- 校验 / 归一 ---------------- */

function asScope(value: unknown): DraftBuffScope {
  if (!value || typeof value !== 'object') return { mode: 'all' };
  const raw = value as { mode?: unknown; memberKeys?: unknown; operatorIds?: unknown };
  if (raw.mode === 'members' && Array.isArray(raw.memberKeys)) {
    const memberKeys = raw.memberKeys.filter((k): k is string => typeof k === 'string');
    return { mode: 'members', memberKeys };
  }
  if (raw.mode === 'operators' && Array.isArray(raw.operatorIds)) {
    const operatorIds = raw.operatorIds.filter((k): k is string => typeof k === 'string');
    return { mode: 'operators', operatorIds };
  }
  return { mode: 'all' };
}

const DAMAGE_TYPES = new Set<DamageType>(['physical', 'arts', 'true', 'element']);

/** 把任意输入归一成一条合法模版缓冲；presetId 非法返回 null。 */
function toTemplateBuff(value: unknown): BuffTemplateBuff | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.presetId !== 'string' || !presetOf(raw.presetId)) return null;
  const value0 = typeof raw.value === 'number' && Number.isFinite(raw.value) ? raw.value : 0;
  const out: BuffTemplateBuff = {
    presetId: raw.presetId,
    value: value0,
    scope: asScope(raw.scope),
    enabled: raw.enabled !== false,
  };
  if (raw.valueMode === 'flat' || raw.valueMode === 'percent') out.valueMode = raw.valueMode;
  if (raw.flatStage === 'base' || raw.flatStage === 'final') out.flatStage = raw.flatStage;
  if (typeof raw.damageType === 'string' && DAMAGE_TYPES.has(raw.damageType as DamageType)) {
    out.damageType = raw.damageType as DamageType;
  }
  if (raw.extraMode === 'direct' || raw.extraMode === 'hit') out.extraMode = raw.extraMode;
  return out;
}

/** 把任意输入归一成一个合法模版；非法 id/名称/空 buffs 返回 null。 */
function toTemplate(value: unknown): BuffTemplate | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null;
  if (!Array.isArray(raw.buffs)) return null;
  const buffs = raw.buffs.map(toTemplateBuff).filter((b): b is BuffTemplateBuff => b !== null);
  if (!buffs.length) return null;
  return { id: raw.id, name: raw.name.trim().slice(0, 60), buffs };
}

/* ---------------- localStorage ---------------- */

/** 读取用户自定义模版；任何异常都返回空数组。 */
export function loadCustomBuffTemplates(): BuffTemplate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(localStorage.getItem(storageKey()) ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: BuffTemplate[] = [];
  for (const entry of parsed) {
    const tpl = toTemplate(entry);
    if (!tpl || seen.has(tpl.id)) continue;
    seen.add(tpl.id);
    out.push(tpl);
  }
  return out;
}

function saveCustomBuffTemplates(templates: readonly BuffTemplate[]): boolean {
  try {
    // 只持久化必要字段，去掉 builtin 标记（自定义一律非内置）。
    const payload = templates.map(({ id, name, buffs }) => ({ id, name, buffs }));
    localStorage.setItem(storageKey(), JSON.stringify(payload));
    return true;
  } catch {
    // 隐私模式 / 配额满：写不进去不影响当前会话。
    return false;
  }
}

/** 从当前全部 buffs 生成一条自定义模版对象（不落盘）。 */
export function createTemplateFromBuffs(name: string, buffs: readonly DraftBuff[]): BuffTemplate | null {
  const cleaned = buffs.map(templateBuffFromDraft).filter((b): b is BuffTemplateBuff => b !== null);
  if (!cleaned.length) return null;
  return {
    id: `tpl_${crypto.randomUUID()}`,
    name: name.trim().slice(0, 60),
    buffs: cleaned,
  };
}

/** 保存（追加）一条自定义模版；返回写入后的完整列表（已落盘）。 */
export function addCustomBuffTemplate(template: BuffTemplate): BuffTemplate[] {
  const next = [...loadCustomBuffTemplates(), template];
  saveCustomBuffTemplates(next);
  return next;
}

/** 删除一条自定义模版；返回移除后的完整列表（已落盘）。 */
export function deleteCustomBuffTemplate(id: string): BuffTemplate[] {
  const next = loadCustomBuffTemplates().filter((tpl) => tpl.id !== id);
  saveCustomBuffTemplates(next);
  return next;
}

/* ---------------- DraftBuff ↔ 模版缓冲 ---------------- */

/** 把当前 DraftBuff 转成模版缓冲（去掉 id；scope 深拷贝）。 */
export function templateBuffFromDraft(buff: DraftBuff): BuffTemplateBuff | null {
  if (!presetOf(buff.presetId)) return null;
  const out: BuffTemplateBuff = {
    presetId: buff.presetId,
    value: Number.isFinite(buff.value) ? buff.value : 0,
    scope: cloneScope(buff.scope),
    enabled: buff.enabled !== false,
  };
  if (buff.valueMode) out.valueMode = buff.valueMode;
  if (buff.flatStage) out.flatStage = buff.flatStage;
  if (buff.damageType) out.damageType = buff.damageType;
  if (buff.extraMode) out.extraMode = buff.extraMode;
  return out;
}

function cloneScope(scope: DraftBuffScope): DraftBuffScope {
  if (scope.mode === 'members') return { mode: 'members', memberKeys: [...scope.memberKeys] };
  if (scope.mode === 'operators') return { mode: 'operators', operatorIds: [...scope.operatorIds] };
  return { mode: 'all' };
}

/**
 * 从模版生成一批新的 DraftBuff：新 id、深拷贝 scope，追加到当前 buffs。
 * 保留 presetId / value / valueMode / damageType / extraMode / enabled / scope。
 */
export function draftBuffsFromTemplate(template: BuffTemplate): DraftBuff[] {
  return template.buffs.map((b) => ({
    id: newBuffId(),
    presetId: b.presetId,
    value: b.value,
    ...(b.valueMode ? { valueMode: b.valueMode } : {}),
    ...(b.flatStage ? { flatStage: b.flatStage } : {}),
    ...(b.damageType ? { damageType: b.damageType } : {}),
    ...(b.extraMode ? { extraMode: b.extraMode } : {}),
    scope: cloneScope(b.scope),
    enabled: b.enabled,
  }));
}

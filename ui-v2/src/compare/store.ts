/**
 * 比较快照的 localStorage 持久化。
 *
 * - 读取时丢弃版本不符 / 缺少关键字段的脏数据，绝不抛异常。
 * - 写入前先序列化到临时 key 验证配额，失败时不动既有数据。
 */
import { loadLocal } from '../lineup.ts';
import { COMPARE_SNAPSHOT_VERSION } from './types.ts';
import type { CompareSnapshot } from './types.ts';

export const COMPARE_MAX_SNAPSHOTS = 12;

const KEY = 'compare-snapshots';
const STORAGE_KEY = `weishu.next.${KEY}`;

function isTrend(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const t = value as Record<string, unknown>;
  return typeof t.step === 'number'
    && typeof t.start === 'number'
    && typeof t.end === 'number'
    && Array.isArray(t.dps)
    && t.dps.every((v) => typeof v === 'number');
}

function isSnapshot(value: unknown): value is CompareSnapshot {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return s.version === COMPARE_SNAPSHOT_VERSION
    && typeof s.id === 'string'
    && typeof s.slotId === 'string'
    && typeof s.curve === 'object' && s.curve !== null
    && isTrend(s.trend)
    && typeof s.metrics === 'object' && s.metrics !== null
    && typeof s.draft === 'object' && s.draft !== null
    && typeof s.settings === 'object' && s.settings !== null;
}

export function loadSnapshots(): CompareSnapshot[] {
  const raw = loadLocal<unknown[]>(KEY, []);
  if (!Array.isArray(raw)) return [];
  try {
    return raw.filter(isSnapshot);
  } catch {
    return [];
  }
}

/** 把列表写回存储，配额/可用性问题时返回错误字符串而不破坏既有数据。 */
function persist(list: readonly CompareSnapshot[]): string | undefined {
  const json = JSON.stringify(list);
  try {
    // 先写临时 key 验证配额，成功后再提交到正式 key。
    localStorage.setItem(`${STORAGE_KEY}.tmp`, json);
    localStorage.setItem(STORAGE_KEY, json);
    localStorage.removeItem(`${STORAGE_KEY}.tmp`);
    return undefined;
  } catch (error) {
    try {
      localStorage.removeItem(`${STORAGE_KEY}.tmp`);
    } catch {
      /* ignore */
    }
    const name = error instanceof Error ? error.name : '';
    if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') {
      return '存储空间不足，未能保存比较快照，请删除旧快照后重试。';
    }
    return '无法访问本地存储，未能保存比较快照。';
  }
}

export function addSnapshots(next: readonly CompareSnapshot[]): { added: number; dropped: CompareSnapshot[]; error?: string } {
  const existing = loadSnapshots();
  const combined = [...existing, ...next];
  const overflow = Math.max(0, combined.length - COMPARE_MAX_SNAPSHOTS);
  const dropped = overflow > 0 ? combined.slice(0, overflow) : [];
  const kept = overflow > 0 ? combined.slice(overflow) : combined;

  const error = persist(kept);
  if (error) {
    return { added: 0, dropped: [], error };
  }
  return { added: next.length, dropped };
}

export function removeSnapshot(id: string): CompareSnapshot[] {
  const next = loadSnapshots().filter((s) => s.id !== id);
  persist(next);
  return next;
}

export function renameSnapshot(id: string, label: string): CompareSnapshot[] {
  const next = loadSnapshots().map((s) => (s.id === id ? { ...s, label } : s));
  persist(next);
  return next;
}

/** 原位替换同 id 快照并持久化；找不到该 id 时原样返回，不追加。 */
export function replaceSnapshot(next: CompareSnapshot): CompareSnapshot[] {
  const current = loadSnapshots();
  if (!current.some((s) => s.id === next.id)) return current;
  const updated = current.map((s) => (s.id === next.id ? next : s));
  persist(updated);
  return updated;
}

/**
 * 按给定 id 顺序重排并持久化。缺失的 id 忽略，没提到的快照按原相对顺序补到末尾，
 * 因此不会因为一次排序丢掉任何一条。
 */
export function reorderSnapshots(order: readonly string[]): CompareSnapshot[] {
  const current = loadSnapshots();
  const pending = new Map(current.map((s) => [s.id, s]));
  const next: CompareSnapshot[] = [];
  for (const id of order) {
    const item = pending.get(id);
    if (!item) continue;
    next.push(item);
    pending.delete(id);
  }
  for (const item of pending.values()) next.push(item);
  persist(next);
  return next;
}

export function clearSnapshots(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(`${STORAGE_KEY}.tmp`);
  } catch {
    /* storage unavailable */
  }
}

/**
 * 分享链接的版本化查找表。
 *
 * 表中数组遵循「只追加、不改序」策略：已发布的下标永远指向同一 id，
 * 这样旧分享链接（更小下标）在新版本下仍能正确解析。
 * 表版本通过 `share-tables.vN.json` 文件与 `SHARE_TABLE_VERSION` 同步。
 *
 * 注意：本模块导出的 `equipmentIndex` 等与 `data/store.ts` 的同名导出无冲突
 * （分属不同模块），仅用于分享编解码把字符串 id 换成紧凑数字下标。
 */
import table from './share-tables.v1.json' with { type: 'json' };

export const SHARE_TABLE_VERSION = 1;

export interface ShareTable {
  operators: readonly string[];
  equipment: readonly string[];
  covenants: readonly string[];
  modules: readonly string[];
  bosses: readonly string[];
  modes: readonly string[];
}

const raw = table as unknown as ShareTable & { version: number };

export const SHARE_TABLE: ShareTable = raw;

const indexOf = (ids: readonly string[]) => new Map(ids.map((id, i) => [id, i] as const));

export const operatorIndex = indexOf(raw.operators);
export const equipmentIndex = indexOf(raw.equipment);
export const covenantIndex = indexOf(raw.covenants);
export const moduleIndex = indexOf(raw.modules);
export const bossIndex = indexOf(raw.bosses);
export const modeIndex = indexOf(raw.modes);

/**
 * 快照的显示名。
 *
 * 数据层的默认标签就是干员名（不再追加人数）。同一干员出现多份快照时，
 * 在加入顺序上给「默认标签」的那几份加 `#1`、`#2`… 后缀；
 * 用户自己改过标签的保持原文、不加后缀（改过的标签本身就是用户给的区分方式）。
 */
import type { CompareSnapshot } from '../../compare/types.ts';

export interface SnapshotName {
  /** 主读：标签原文 */
  name: string;
  /** 去重后缀（如 `#1`）；不需要时为 null */
  suffix: string | null;
  /** 用户是否改过标签 */
  renamed: boolean;
}

/** `#n` 后缀的含义：挂在后缀的悬浮提示上，不占屏幕。 */
export const SUFFIX_HINT = '同一干员的多份快照，按加入顺序编号';

/** 标签是不是数据层自动生成的（= 干员名）。 */
export const isAutoLabel = (snapshot: CompareSnapshot): boolean =>
  snapshot.label === snapshot.operatorName;

/**
 * 按加入顺序给每个快照算显示名。
 * 只有「同一干员名下的默认标签 ≥ 2 份」时才编号，编号只数默认标签那几份。
 */
export function snapshotNames(snapshots: readonly CompareSnapshot[]): Map<string, SnapshotName> {
  const keyOf = (snapshot: CompareSnapshot) => snapshot.operatorName || snapshot.label;
  const autoCount = new Map<string, number>();
  for (const snapshot of snapshots) {
    if (!isAutoLabel(snapshot)) continue;
    const key = keyOf(snapshot);
    autoCount.set(key, (autoCount.get(key) ?? 0) + 1);
  }
  const used = new Map<string, number>();
  const out = new Map<string, SnapshotName>();
  for (const snapshot of snapshots) {
    const auto = isAutoLabel(snapshot);
    const key = keyOf(snapshot);
    let suffix: string | null = null;
    if (auto && (autoCount.get(key) ?? 0) > 1) {
      const index = (used.get(key) ?? 0) + 1;
      used.set(key, index);
      suffix = `#${index}`;
    }
    out.set(snapshot.id, { name: snapshot.label, suffix, renamed: !auto });
  }
  return out;
}

/** 纯文本形式（悬浮框标题、aria-label 用）。 */
export const plainName = (entry: SnapshotName | undefined, fallback: string): string =>
  entry ? (entry.suffix ? `${entry.name} ${entry.suffix}` : entry.name) : fallback;

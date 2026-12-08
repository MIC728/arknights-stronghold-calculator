/**
 * 快照配色：与主时间轴共用 chart-theme 的序列色（深色画布专用）。
 *
 * 颜色按快照 id 哈希分配，并在同一页内去重：同一个快照在三张图和表格里永远是同一个颜色，
 * 删掉别的快照也不会让它换色。
 */
import { SERIES_COLORS } from '../chart-theme.ts';

export const COMPARE_COLORS = SERIES_COLORS;

function hashId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * 给一批快照分配颜色。首选槽位 = id 哈希；被占就往后找第一个空位，
 * 所以一页之内不会出现两个同色快照（上限 12 个，正好 12 色）。
 */
export function assignColors(snapshots: readonly { id: string }[]): Map<string, string> {
  const used = new Set<number>();
  const out = new Map<string, string>();
  for (const snapshot of snapshots) {
    let slot = hashId(snapshot.id) % COMPARE_COLORS.length;
    for (let guard = 0; used.has(slot) && guard < COMPARE_COLORS.length; guard++) {
      slot = (slot + 1) % COMPARE_COLORS.length;
    }
    used.add(slot);
    out.set(snapshot.id, COMPARE_COLORS[slot]!);
  }
  return out;
}

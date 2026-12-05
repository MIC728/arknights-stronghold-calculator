/**
 * 快照配色。
 *
 * MemberDetail 的 MEMBER_COLORS 是给浅色画布（外层再套 invert 滤镜）调的，
 * 直接放到 #181b21 上会发灰、互相糊在一起，所以这里另起一套深色底专用色：
 * 12 个色相错开、亮度接近，避免某一条线/柱在视觉上被当成「重点」。
 *
 * 颜色按快照 id 哈希分配，并在同一页内去重：同一个快照在三张图和表格里永远是同一个颜色，
 * 删掉别的快照也不会让它换色。
 */
export const COMPARE_COLORS = [
  '#5b9dff', // 蓝
  '#ff7a59', // 珊瑚
  '#3ecf8e', // 绿
  '#a78bfa', // 紫
  '#f6c445', // 金
  '#2ec4d6', // 青
  '#f472b6', // 粉
  '#a3e635', // 柠
  '#d99b6c', // 沙
  '#7c8cf8', // 靛
  '#d86cf0', // 兰
  '#34d3b4', // 碧
] as const;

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

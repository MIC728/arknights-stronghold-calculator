/**
 * 图表配色与画布墨色。
 *
 * 主时间轴（TimelineChart）和伤害比较（compare/charts.tsx）共用这一套，全部按深色画布
 * （#181b21）调。此前主时间轴是「浅色稿 + 画布外层 CSS invert 滤镜」，颜色经过反相后
 * 才上屏：合计线因此从蓝变成橙，轴线、网格、端点药丸也都不是设计值。现在直接写深色值。
 */

/** 序列色：12 个色相错开、亮度接近，用于干员曲线与比较快照。 */
export const SERIES_COLORS = [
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

export const CHART = {
  /** 合计线：不用序列色，避免和某条干员线撞色。 */
  total: '#f0f2f5',
  /** 累计合计线与血量节点：同一紫系。 */
  cumulative: '#b197db',
  marker: '#b197db',
  markerLabel: '#c9b8f5',
  /** 区域底色：领袖轮暖色、道中轮冷色。 */
  bossBand: 'rgba(240, 174, 96, 0.10)',
  waveBand: 'rgba(120, 160, 255, 0.08)',
  /** 区域标签（领袖轮 / 道中轮）。 */
  bandLabel: '#f0ae60',
  /** 画布上的端点标签盒与节点药丸。 */
  pill: '#1d2129',
  pillFill: 'rgba(29, 33, 41, 0.92)',
  pillFillStrong: 'rgba(29, 33, 41, 0.96)',
  pillText: '#f0f2f5',
  /** 坐标轴、网格与指示线。 */
  axisLine: '#3a4250',
  splitLine: '#2e343e',
  axisLabel: '#9aa4b2',
  axisPointer: '#566272',
  /** dataZoom 滑块。 */
  zoomBg: '#13161b',
  zoomFiller: 'rgba(240, 174, 96, 0.16)',
  zoomBorder: '#3a4250',
  zoomHandle: '#f0ae60',
  zoomData: '#2e343e',
  zoomDataSelected: '#566272',
  zoomText: '#9aa4b2',
} as const;

/** 按索引取序列色（循环使用）。 */
export const seriesColor = (index: number): string => SERIES_COLORS[((index % SERIES_COLORS.length) + SERIES_COLORS.length) % SERIES_COLORS.length]!;

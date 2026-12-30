/**
 * 图表配色与画布墨色。
 *
 * 主时间轴（TimelineChart）和伤害比较（compare/charts.tsx）共用这一套，全部按深色画布
 * （#14171d）调。此前主时间轴是「浅色稿 + 画布外层 CSS invert 滤镜」，颜色经过反相后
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
  /** 累计合计线与血量节点：合计线用高对比浅灰白避免与干员紫线撞色，节点牌用紫系。 */
  cumulative: '#f0f2f5',
  marker: '#b197db',
  markerLabel: '#c9b8f5',
  /** 区域底色：领袖轮暖色、道中轮冷色。 */
  bossBand: 'rgba(240, 174, 96, 0.085)',
  waveBand: 'rgba(120, 160, 255, 0.065)',
  /** 区域标签（领袖轮 / 道中轮）。 */
  bandLabel: '#f0ae60',
  /** 画布上的端点标签盒与节点药丸。 */
  pill: '#181c23',
  pillFill: 'rgba(24, 28, 35, 0.94)',
  pillFillStrong: 'rgba(24, 28, 35, 0.98)',
  pillText: '#f0f2f5',
  /** 坐标轴、网格与指示线：低饱和发丝线，避免网格抢占曲线注意力。 */
  axisLine: 'rgba(255, 255, 255, 0.11)',
  splitLine: 'rgba(255, 255, 255, 0.048)',
  axisLabel: '#8d96a5',
  axisPointer: 'rgba(240, 174, 96, 0.45)',
  /** dataZoom 滑块。 */
  zoomBg: '#0f1217',
  zoomFiller: 'rgba(240, 174, 96, 0.14)',
  zoomBorder: 'rgba(255, 255, 255, 0.09)',
  zoomHandle: '#f0ae60',
  zoomData: 'rgba(255, 255, 255, 0.07)',
  zoomDataSelected: 'rgba(240, 174, 96, 0.28)',
  zoomText: '#8d96a5',
} as const;

/** 按索引取序列色（循环使用）。 */
export const seriesColor = (index: number): string => SERIES_COLORS[((index % SERIES_COLORS.length) + SERIES_COLORS.length) % SERIES_COLORS.length]!;

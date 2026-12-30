import { useEffect, useMemo, useRef, useState } from 'react';
import { init, use } from 'echarts/core';
import { BarChart, CustomChart, LineChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent, LegendComponent as Legend, MarkAreaComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { ECharts, ComposeOption } from 'echarts/core';
import type { BarSeriesOption, CustomSeriesOption, LineSeriesOption } from 'echarts/charts';
import type {
  DataZoomComponentOption,
  GridComponentOption,
  LegendComponentOption,
  MarkAreaComponentOption,
  TooltipComponentOption,
} from 'echarts/components';
import { DAMAGE_WINDOWS } from '../api/engine.ts';
import type { ChartPoint, ChartView, DamageWindow, PhaseBand } from '../api/engine.ts';
import { displayDps, timeNumber } from '../time-display.ts';
import type { TimeDisplay } from '../time-display.ts';
import { CHART } from './chart-theme.ts';
import { Segmented } from './Segmented.tsx';

use([BarChart, CustomChart, LineChart, DataZoomComponent, GridComponent, Legend, MarkAreaComponent, TooltipComponent, CanvasRenderer]);

/** 累计曲线的血量节点：pct 为 0–1，value 为该节点的累计伤害，time 为达成时刻（秒）。 */
export interface ChartMarker {
  pct: number;
  /** 该交点对应的累计伤害（= 总血量 × pct）。 */
  value: number;
  time: number;
}

export interface ChartSeries {
  id: string;
  name: string;
  color: string;
  points: readonly ChartPoint[];
  /** 合计线：主色、加粗、置于最上层 */
  total?: boolean;
}

type ChartOption = ComposeOption<
  BarSeriesOption | CustomSeriesOption | LineSeriesOption | GridComponentOption | MarkAreaComponentOption
  | TooltipComponentOption | DataZoomComponentOption | LegendComponentOption
>;

const BOSS_BG = CHART.bossBand;
const WAVE_BG = CHART.waveBand;
const AMBER = CHART.bandLabel;
/** 血量节点：与累计合计线同色系的紫。 */
const MARKER_COLOR = CHART.marker;
const MARKER_LABEL_COLOR = CHART.markerLabel;

/** 合计曲线（累计视图）与端点/标签提示卡都直接用深色值，不再依赖外层反色滤镜。 */
const CUMULATIVE_TOTAL = CHART.cumulative;
/** 端点/标签提示卡底色，同时用作端点点描边（把彩色线段与标签隔开）。 */
const PILL_RING = CHART.pill;
/** 端点标签盒的右内边距（像素，同时也是标签列距画布右缘的留白）。 */
const END_LABEL_PAD = 6;

const CUMULATIVE_POINTS = 900;

/** 取曲线在时刻 t 的累计值：points 以 t 升序，找到包含 t 的段线性插值。 */
function valueAt(points: readonly ChartPoint[], t: number): number {
  if (!points.length) return 0;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (t <= first.t) return first.v;
  if (t >= last.t) return last.v;
  // 线性扫描（points 已被抽稀到 ~900 个，端点查询足够快）。
  for (let i = 1; i < points.length; i++) {
    const next = points[i]!;
    if (next.t >= t) {
      const prev = points[i - 1]!;
      const span = next.t - prev.t;
      return span > 0 ? prev.v + ((t - prev.t) / span) * (next.v - prev.v) : next.v;
    }
  }
  return last.v;
}

/** 估一条文字标签的像素宽度（11px 混排中英文，保守取值）。 */
function measureText(text: string): number {
  let w = 0;
  for (const ch of text) w += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 11.5 : 6.6;
  return w;
}

/** 标签盒总宽（像素）：色标(6) + 间距 + 文字 + 内边距，与 labelBox 绘制一致。 */
const LABEL_BOX_TEXT_PAD = 6 + 4 + 10; // 左内边距 + 色标 + 间距
/** 端点占比标签盒的固定高度。 */
const END_LABEL_H = 16;
/** 端点标签盒的总宽（像素，含文字、色标、左右内边距）。 */
function labelBoxWidth(textWidth: number): number {
  return textWidth + LABEL_BOX_TEXT_PAD + END_LABEL_PAD;
}

/**
 * 端点标签避让（右栏纵向 dodge）：给定每个标签的自然高度（像素，自上而下），算出最终的
 * 标签列基线 y。标签列统一左对齐到右栏，各自尽量贴近端点高度；相邻过近就往下推，
 * 整列越界时再均匀收拢到 [top, bottom]。返回与输入同序的 y 数组。
 */
function dodgeEndLabels(naturalYs: readonly number[], top: number, bottom: number): number[] {
  const n = naturalYs.length;
  if (!n) return [];
  const V_GAP = 3;
  const PITCH = END_LABEL_H + V_GAP;
  const ys = naturalYs.slice();
  for (let i = 1; i < n; i++) ys[i] = Math.max(ys[i]!, ys[i - 1]! + PITCH);
  for (let i = n - 2; i >= 0; i--) ys[i] = Math.min(ys[i]!, ys[i + 1]! - PITCH);
  const first = ys[0]!;
  const last = ys[n - 1]!;
  if (first < top || last > bottom) {
    const span = Math.max(last - first, (n - 1) * PITCH);
    const use = Math.min(span, Math.max(0, bottom - top));
    const startY = Math.max(top, Math.min(bottom - use, first - (use - (last - first)) / 2));
    const step = n > 1 ? use / (n - 1) : 0;
    for (let i = 0; i < n; i++) ys[i] = startY + i * step;
  }
  return ys;
}

/** zrender 自定义图形的最小形状：只需 type 为字面量，其余字段原样透传。 */
type El = { type: 'group'; children: El[] } | { type: string; [key: string]: unknown };

/** 一个预演好的端点标签落位（按图宽/高缓存，resize 后自动重建）。 */
interface EndLayoutEntry {
  /** 线尾锚点（像素，来自 api.coord）。 */
  anchorX: number;
  anchorY: number;
  /** 标签盒左边缘（像素）。 */
  labelX: number;
  /** 标签盒中线 y（像素）。 */
  lineY: number;
  text: string;
  width: number;
  color: string;
}

/** 整齐的单行标签盒：左侧彩色小方块作色标 + 右侧「干员名 xx%」。 */
function labelBox(left: number, lineY: number, entry: EndLayoutEntry, font: string): El {
  const top = lineY - END_LABEL_H / 2;
  const boxW = labelBoxWidth(entry.width);
  return {
    type: 'group',
    children: [
      // 提示卡底：与面板同色系的近黑，保证标签在背景与曲线上都可读。
      { type: 'rect', shape: { x: left, y: top, width: boxW, height: END_LABEL_H, r: 3 },
        style: { fill: CHART.pillFill, stroke: entry.color, lineWidth: 0.75 } },
      // 色标方块，对应用户上方干员 chip 的颜色（不另加图例）。
      { type: 'rect', shape: { x: left + 6, y: top + (END_LABEL_H - 6) / 2, width: 6, height: 6, r: 1 },
        style: { fill: entry.color } },
      { type: 'text', style: {
        text: entry.text, x: left + LABEL_BOX_TEXT_PAD, y: lineY,
        fill: CHART.pillText, font,
        align: 'left', verticalAlign: 'middle',
      } },
    ],
  };
}

/** 端点标签：在线尾画一颗实心点 + 一抹细连线指向右栏的「干员名 xx%」标签。 */
function renderEndLabel(entry: EndLayoutEntry, font: string): El {
  // 连线：从线尾的点拉到标签左侧中点。标签在别的行时，这条细线能说清「哪个标签是这条线的」。
  return {
    type: 'group',
    children: [
      { type: 'path',
        shape: { pathData: `M ${entry.anchorX} ${entry.anchorY} L ${entry.anchorX + 6} ${entry.lineY} L ${entry.labelX} ${entry.lineY}` },
        style: { stroke: entry.color, lineWidth: 1, fill: 'none', opacity: 0.5 } },
      { type: 'circle', shape: { cx: entry.anchorX, cy: entry.anchorY, r: 3 },
        style: { fill: entry.color, stroke: PILL_RING, lineWidth: 1.4 } },
      labelBox(entry.labelX, entry.lineY, entry, font),
    ],
  };
}

/**
 * 血量节点牌：交点 → 底边的虚线射线 + 实心端点 + 贴在合计线附近的「20% · 79.8s」药丸。
 * zrender 的 text 不支持 backgroundColor/padding，这里用显式 rect + text 叠出一枚真正的药丸。
 */
function renderMarkerPill(
  api: CoordApi,
  datum: MarkerDatum,
  font: string,
  text: (d: MarkerDatum) => string,
  plotRight: number,
): El {
  const point = api.coord([datum.time, datum.value]);
  const base = api.coord([datum.time, 0]);
  const x = Number.isFinite(point[0]) ? point[0]! : 0;
  const y = Number.isFinite(point[1]) ? point[1]! : 0;
  const yBottom = Number.isFinite(base[1]) ? base[1]! : y;
  const label = text(datum);
  const chW = api.getWidth();
  const chH = api.getHeight();

  const w = measureText(label);
  const boxW = w + 12; // 左右各 6px 内边距
  const boxH = 16;
  // 药丸默认放在交点上方；靠顶部（会碰到「领袖轮/道中轮」区域标签）时翻到下方，避免出界或压字。
  const above = y - boxH - 12 > 34;
  // 横向对齐：把「线尾锚点」放在药丸的左端 / 右端 / 正上方，靠边时翻转，并夹在画布内。
  let left: number;
  if (x > plotRight - 8) left = x - boxW - 2;       // 右侧靠近留白带：整体放到锚点左侧
  else if (x < 60) left = x + 2;                     // 左侧贴近 y 轴：右移一点
  else left = x - boxW / 2;                          // 居中
  left = Math.max(4, Math.min(chW - boxW - 4, left));
  const top = Math.max(4, Math.min(chH - boxH - 4, above ? y - boxH - 12 : y + 12));
  const midY = top + boxH / 2;

  return {
    type: 'group',
    children: [
      { type: 'line', shape: { x1: x, y1: y, x2: x, y2: yBottom },
        style: { stroke: MARKER_COLOR, lineWidth: 1, lineDash: [3, 3], opacity: 0.55 } },
      { type: 'circle', shape: { cx: x, cy: y, r: 4 },
        style: { fill: MARKER_COLOR, stroke: PILL_RING, lineWidth: 1.5 } },
      // 药丸底：与面板同色系的近黑，边框用节点紫。
      { type: 'rect', shape: { x: left, y: top, width: boxW, height: boxH, r: 3 },
        style: { fill: CHART.pillFillStrong, stroke: MARKER_COLOR, lineWidth: 0.75 } },
      { type: 'text', style: {
        text: label, x: left + boxW / 2, y: midY,
        fill: MARKER_LABEL_COLOR, font,
        align: 'center', verticalAlign: 'middle',
      } },
    ],
  };
}

/** 均匀间隔抽稀，但保证保留最后一个点（曲线不收尾是视觉 bug） */
function downsample<T>(arr: readonly T[], maxPoints: number): T[] {
  if (arr.length <= maxPoints) return arr as T[];
  const step = arr.length / maxPoints;
  const out: T[] = [];
  for (let i = 0; i < maxPoints; i++) out.push(arr[Math.floor(i * step)]!);
  const last = arr[arr.length - 1]!;
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

const VIEWS: { key: ChartView; label: string }[] = [
  { key: 'trend', label: 'DPS 趋势' },
  { key: 'windowDamage', label: '区间伤害' },
  { key: 'cumulative', label: '累计伤害' },
];

const VIEW_HINT: Record<ChartView, string> = {
  trend: '用相互重叠的短窗口估计 DPS，保留技能起落。',
  windowDamage: '每根柱是这个区间的总伤害，颜色区分干员。',
  cumulative: '每条线是可见干员从开战到当前时刻的累计伤害；线尾标签是该干员累计伤害占当前可见全队合计的百分比。',
};
const CUMULATIVE_BOSS_HINT = '每条线是可见干员从开战到当前时刻的累计伤害；线尾标签是该干员累计伤害占目标总血量的百分比，节点牌是合计伤害达到目标血量的进度。';

/** 累计线末端的占比标签（该干员累计伤害 / 目标总血量；无目标血量时退回同一时刻合计伤害）。 */
interface ShareLabel {
  /** 对齐到哪条干员线（= ChartSeries.id）。 */
  seriesId: string;
  name: string;
  color: string;
  /** 该干员在终点时刻的累计伤害占目标总血量的比例（0–1）；目标血量未知时是占合计伤害。 */
  share: number;
}

/** 端点标签 / 节点牌的自定义数据。像素位置在绘制时由坐标轴换算，避免与真实图宽脱节。 */
interface EndLabelDatum {
  kind: 'end';
  label: ShareLabel;
  time: number;
  value: number;
}
interface MarkerDatum {
  kind: 'marker';
  pct: number;
  time: number;
  value: number;
}
type OverlayDatum = EndLabelDatum | MarkerDatum;

/** renderItem 里用到的坐标系接口子集（结构类型，避免耦合 echarts 的深层类型）。 */
interface CoordApi {
  coord(data: number[]): number[];
  getWidth(): number;
  getHeight(): number;
}

export function TimelineChart({
  lines,
  bands,
  timeDisplay,
  view,
  onViewChange,
  damageWindow,
  onDamageWindowChange,
  valueFormat,
  markers,
  targetHp,
  height = 300,
  emptyText = '尚无数据',
}: {
  lines: readonly ChartSeries[];
  bands: readonly PhaseBand[];
  timeDisplay: TimeDisplay;
  view: ChartView;
  onViewChange: (v: ChartView) => void;
  damageWindow: DamageWindow;
  onDamageWindowChange: (seconds: DamageWindow) => void;
  valueFormat: (v: number) => string;
  /** 仅在累计视图下，在合计线上画血量节点竖线。 */
  markers?: readonly ChartMarker[];
  /** 目标总血量：累计视图里把当前合计伤害折算成「占总血量 xx.x%」。<=0 时不显示。 */
  targetHp?: number;
  /** 画布高度：数值按像素，字符串按 CSS 尺寸（窄屏用 clamp 在极窄/极矮时仍可读）。 */
  height?: number | string;
  emptyText?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ECharts | null>(null);
  const isWindowDamage = view === 'windowDamage';
  const isCumulative = view === 'cumulative';
  const hasPoints = lines.some((line) => line.points.length);
  const unit = view === 'trend' ? 'DPS' : '伤害';
  // 窄屏：端点标签 + 血量节点牌会挤满画布（曲线上留给数据的宽度所剩无几），
  // 这里改成「只画线、不画浮动标签」，占比/节点信息仍可在提示框里看到。
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 640px)').matches : false,
  );
  useEffect(() => {
    const media = window.matchMedia('(max-width: 640px)');
    const sync = () => setNarrow(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!hostRef.current) return;
    const chart = init(hostRef.current, undefined, { renderer: 'canvas' });
    chartRef.current = chart;
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(hostRef.current);
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', onResize);
      chart.dispose();
      chartRef.current = null;
    };
  }, [hasPoints]);

  const display = useMemo(
    () => isCumulative ? lines.map((l) => ({ ...l, points: downsample(l.points, CUMULATIVE_POINTS) })) : lines,
    [isCumulative, lines],
  );
  const lastWindowData = useRef<typeof display>();
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const total = bands.at(-1)?.end ?? display[0]?.points.at(-1)?.t ?? 0;
    const barLabels = isWindowDamage ? display[0]?.points.map(({ t }) => String(t)) ?? [] : [];
    const windowStart = (t: number) => Math.floor(t / damageWindow) * damageWindow;

    const areaPoint = (xAxis: number, extra?: Record<string, unknown>) => ({ xAxis, ...extra });
    const markAreas: [Record<string, unknown>, Record<string, unknown>][] = bands.map((b) => [
      areaPoint(b.start, {
        itemStyle: { color: b.kind === 'boss' ? BOSS_BG : WAVE_BG },
        label: { formatter: b.kind === 'boss' ? '领袖轮' : '道中轮' },
      }),
      areaPoint(b.end),
    ]);
    // 区域标签放在左上角，避开合计线在顶部的节点牌（否则 100% 牌会和居中的「领袖轮」叠字）。
    const markArea: LineSeriesOption['markArea'] = {
      silent: true,
      itemStyle: { opacity: 1 },
      label: {
        show: true, position: 'insideTopLeft', distance: 6, fontSize: 10.5, color: AMBER, fontWeight: 600,
        padding: [0, 0, 0, 4],
      },
      data: markAreas,
    };

    // 窄屏（≤ 640）下端点占比标签与节点牌会占掉大半画布，只保留曲线本身。
    // 累计视图：合计曲线首次达到 20/50/80/100% 总血量的交点（阈值/时刻由 ResultView 算好，这里只负责画）。
    const markerList = isCumulative && !narrow ? markers ?? [] : [];

    // 合计线置于最上层，各干员线在下；面积只给「单线」时画（多线叠面积会糊）
    const ordered = [...display].sort((a, b) => Number(!!a.total) - Number(!!b.total));
    const single = display.length === 1;
    const totalLine = display.find((l) => l.total);

    // 同一时刻合计的累计值，用于把「已打出伤害」折算成占比。合计可能被隐藏，所以按各线求和。
    const sumAt = (t: number): number => {
      if (totalLine) return valueAt(totalLine.points, t);
      return display.reduce((sum, l) => sum + valueAt(l.points, t), 0);
    };

    // 累计视图：每条线（含合计线）末端挂「名称 xx%」标签，xx% = 累计伤害 / 目标总血量（未知时占合计伤害）。
    const wantEndLabels = isCumulative && !narrow && display.some((l) => !l.total) && display.length >= 2;
    const shareLabels: ShareLabel[] = wantEndLabels ? display.map((l) => {
      const end = l.points.at(-1);
      const t = end?.t ?? 0;
      const denom = sumAt(t);
      const value = end?.v ?? 0;
      return {
        seriesId: l.id,
        name: l.name,
        color: l.total ? CUMULATIVE_TOTAL : l.color,
        share: targetHp && targetHp > 0 ? value / targetHp : denom > 0 ? value / denom : 0,
      };
    }) : [];

    // 窄屏没有端点标签位，改用图例（放在视图切换下方）承接「哪个颜色是谁」。
    const legendOption: ChartOption['legend'] | undefined = narrow && isCumulative
      ? {
          show: true,
          type: 'scroll',
          // 画布顶部有「领袖轮 / 道中轮」区域标签，图例放到曲线下方的空白（gridBottom 已留出 62）。
          top: 'auto',
          bottom: 4,
          left: 0,
          right: 0,
          icon: 'circle',
          itemWidth: 8,
          itemHeight: 8,
          itemGap: 10,
          textStyle: { color: CHART.axisLabel, fontSize: 11 },
          pageTextStyle: { color: CHART.axisLabel },
          pageIconColor: CHART.zoomHandle,
          pageIconInactiveColor: CHART.axisLine,
          data: display
            .filter((l) => !l.total)
            .map((l) => ({ name: l.name, itemStyle: { color: l.color } })),
        }
      : undefined;

    const series: (BarSeriesOption | LineSeriesOption)[] = ordered.map((l) => {
      if (isWindowDamage) {
        return {
          id: l.id,
          name: l.name,
          type: 'bar',
          stack: 'window-damage',
          encode: { x: 0, y: 1 },
          barMaxWidth: 28,
          barCategoryGap: '24%',
          barMinWidth: 0.5,
          itemStyle: { color: l.color },
          emphasis: { focus: 'series', itemStyle: { color: l.color } },
          data: l.points.map(({ t, v }) => [String(t), v]),
        };
      }
      const color = isCumulative && l.total ? CUMULATIVE_TOTAL : l.color;
      if (isCumulative) {
        // 累计视图：干员线细、半透明地压在合计线下。不做 hover 聚焦/压暗（避免其它线忽明忽暗地闪）。
        return {
          id: l.id,
          name: l.name,
          type: 'line',
          showSymbol: false,
          smooth: false,
          z: l.total ? 5 : 2,
          lineStyle: { width: l.total ? 2.2 : 1.4, color, opacity: l.total ? 1 : 0.78 },
          itemStyle: { color },
          data: l.points.map((p) => [p.t, p.v]),
          markArea: l.total ? markArea : undefined,
        };
      }
      return {
        id: l.id,
        name: l.name,
        type: 'line',
        showSymbol: false,
        smooth: false,
        z: l.total ? 5 : 2,
        lineStyle: { width: l.total ? 2 : 1.2, color, opacity: l.total ? 1 : 0.85 },
        itemStyle: { color },
        emphasis: { focus: 'series' },
        areaStyle: !(l.total || single)
          ? {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: `${color}33` },
                  { offset: 1, color: `${color}05` },
                ],
              },
            }
          : undefined,
        data: l.points.map(({ t, v }) => [t, displayDps(v, timeDisplay)]),
        markArea: l.total ? markArea : undefined,
      };
    });

    // ── 角落标签：全部放在同一个 custom series 里，统一处理避让 ──
    // 占比标签贴在各自线的末端（右侧留白带），合计线的血量节点牌贴在合计线上。
    const labelFont = "600 11px 'IBM Plex Mono', 'IBM Plex Sans', sans-serif";
    const shareText = (s: ShareLabel) => `${s.name} ${Math.round(s.share * 100)}%`;
    const markerText = (d: MarkerDatum) => `${Math.round(d.pct * 100)}% · ${timeNumber(d.time, timeDisplay, 1)}s`;

    // 右栏宽度：容得下最宽的「长名 100%」标签盒，避免标签左溢压到曲线上。
    const widestShare = shareLabels.reduce(
      (w, label) => Math.max(w, measureText(`${label.name} 100%`)),
      0,
    );
    const gridRight = isCumulative && !narrow
      ? Math.max(96, Math.ceil(labelBoxWidth(widestShare) + END_LABEL_PAD + 2))
      : 18;
    const gridLeft = narrow ? 44 : 58;
    const gridTop = narrow ? 28 : 35;
    const gridBottom = narrow ? (isWindowDamage ? 63 : 62) : isWindowDamage ? 63 : 36;

    const overlayData: OverlayDatum[] = [];
    for (const label of shareLabels) {
      const line = display.find((l) => l.id === label.seriesId);
      const end = line?.points.at(-1);
      overlayData.push({ kind: 'end', label, time: end?.t ?? 0, value: end?.v ?? 0 });
    }
    // 节点的像素位置在 renderItem 里用真实坐标换算，这里只携带语义数据。
    for (const marker of markerList) {
      overlayData.push({ kind: 'marker', pct: marker.pct, time: marker.time, value: marker.value });
    }

    // 端点标签的像素布局依赖当前画布宽高——必须每帧在 renderItem 里按 api 尺寸现算（并缓存），
    // 否则 window/容器 resize 之后 labelX 会停在旧宽度上，标签被挤出画布。缓存以 w×h 为键。
    let cachedSize = '';
    let cachedLayout = new Map<string, EndLayoutEntry>();
    const buildEndLayout = (api: CoordApi): Map<string, EndLayoutEntry> => {
      const w = api.getWidth();
      const h = api.getHeight();
      const size = `${Math.round(w)}x${Math.round(h)}`;
      if (size === cachedSize) return cachedLayout;

      const entries: { seriesId: string; entry: EndLayoutEntry }[] = [];
      for (const datum of overlayData) {
        if (datum.kind !== 'end') continue;
        const point = api.coord([datum.time, datum.value]);
        const anchorX = Number.isFinite(point[0]) ? point[0]! : w;
        const anchorY = Number.isFinite(point[1]) ? point[1]! : h / 2;
        const text = shareText(datum.label);
        entries.push({
          seriesId: datum.label.seriesId,
          entry: {
            anchorX,
            anchorY,
            labelX: 0,
            lineY: 0,
            text,
            width: measureText(text),
            color: datum.label.color,
          },
        });
      }

      // 标签列统一贴到右栏：盒右边缘留 END_LABEL_PAD；列左边缘 = 右边缘 - 最宽盒宽。
      const maxBox = entries.reduce((m, e) => Math.max(m, labelBoxWidth(e.entry.width)), 0);
      const colX = Math.max(END_LABEL_PAD, w - END_LABEL_PAD - maxBox);
      // 按锚点自然高度排序后做纵向避让，避免标签互相压住或贴底裁切。
      const order = [...entries].sort((a, b) => a.entry.anchorY - b.entry.anchorY);
      const labelTop = Math.max(gridTop, 10 + END_LABEL_H / 2);
      const labelBottom = Math.max(labelTop, h - gridBottom + 2 - END_LABEL_H / 2);
      const placedYs = dodgeEndLabels(order.map((o) => o.entry.anchorY), labelTop, labelBottom);
      const layout = new Map<string, EndLayoutEntry>();
      order.forEach((o, i) => {
        o.entry.labelX = colX;
        o.entry.lineY = placedYs[i]!;
        layout.set(o.seriesId, o.entry);
      });

      cachedSize = size;
      cachedLayout = layout;
      return layout;
    };

    const renderItem = (params: { dataIndex: number }, api: CoordApi): El | null => {
      const datum = overlayData[params.dataIndex];
      if (!datum) return null;
      if (datum.kind === 'end') {
        const entry = buildEndLayout(api).get(datum.label.seriesId);
        return entry ? renderEndLabel(entry, labelFont) : null;
      }
      return renderMarkerPill(api, datum, labelFont, markerText, api.getWidth() - gridRight);
    };

    // zrender 文字/图形选项与 echarts 的 CustomSeriesOption 在类型层有已知的不一致，
    // 这里用一个窄化的断言把自定义图形对象交给 ECharts（运行时字段完全一致）。
    const overlaySeries: CustomSeriesOption | undefined = overlayData.length ? {
      id: 'cumulative-overlay',
      type: 'custom',
      z: 9,
      silent: true,
      animation: false,
      encode: { x: [0], y: [1] },
      tooltip: { show: false },
      data: overlayData.map((d) => [d.time, d.value]),
      renderItem,
    } as unknown as CustomSeriesOption : undefined;

    const option: ChartOption = {
      animation: !isWindowDamage,
      animationDuration: 380,
      animationEasing: 'cubicOut',
      textStyle: {
        fontFamily: "'IBM Plex Sans', -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif",
      },
      grid: {
        // 累计视图右侧留出「干员名 xx%」标签带（宽度随最长名字自适应），其它视图不变。
        left: gridLeft, right: gridRight, top: gridTop, bottom: gridBottom,
        show: isWindowDamage,
        backgroundColor: bands[0]?.kind === 'wave' ? WAVE_BG : BOSS_BG,
        borderWidth: 0,
      },
      dataZoom: isWindowDamage ? [
        { type: 'slider', xAxisIndex: 0, bottom: 9, height: 20, minValueSpan: 1, filterMode: 'filter',
          showDetail: false, backgroundColor: CHART.zoomBg, borderColor: CHART.zoomBorder, fillerColor: CHART.zoomFiller,
          handleStyle: { color: CHART.zoomHandle, borderColor: CHART.zoomHandle },
          dataBackground: { lineStyle: { color: CHART.zoomData }, areaStyle: { color: CHART.zoomData } },
          selectedDataBackground: { lineStyle: { color: CHART.zoomDataSelected }, areaStyle: { color: CHART.zoomDataSelected } },
          textStyle: { color: CHART.zoomText } },
        { type: 'inside', xAxisIndex: 0, minValueSpan: 1, zoomOnMouseWheel: 'ctrl', filterMode: 'filter' },
      ] : [],
      tooltip: {
        trigger: 'axis',
        confine: true,
        axisPointer: { type: 'line', lineStyle: { color: CHART.axisPointer, width: 1 } },
        backgroundColor: 'rgba(28,33,39,0.94)',
        borderWidth: 0,
        padding: [8, 10],
        textStyle: { color: '#e9ebee', fontSize: 12 },
        formatter: (params: unknown) => {
          const arr = (Array.isArray(params) ? params : [params]) as {
            axisValue?: number | string;
            seriesId?: string;
            seriesName?: string;
            value?: [number | string, number];
            marker?: string;
          }[];
          if (!arr.length) return '';
          const t = Number(arr[0]?.value?.[0] ?? arr[0]?.axisValue ?? 0);
          const start = windowStart(t);
          const label = isWindowDamage
            ? `${timeNumber(start, timeDisplay)}–${timeNumber(Math.min(total, start + damageWindow), timeDisplay)}s · 区间伤害`
            : `${timeNumber(t, timeDisplay)}s · ${unit}`;
          const values = arr.filter((p) => p.value && (!isWindowDamage || p.value[1] > 0));

          if (isCumulative) {
            // 每行：干员累计 + 此刻占目标总血量的百分比；合计行压底。
            const operators = values
              .filter((p) => p.seriesId !== 'total')
              .map((p) => ({ name: p.seriesName ?? '', v: Number(p.value![1]), marker: p.marker ?? '' }));
            const totalEntry = values.find((p) => p.seriesId === 'total');
            const sum = totalEntry ? Number(totalEntry.value![1]) : operators.reduce((n, p) => n + p.v, 0);
            const shareCell = (v: number) =>
              targetHp && targetHp > 0
                ? `<span style="font-family:Inter,'Microsoft YaHei UI','PingFang SC',sans-serif;color:#8f97a1;margin-left:10px;min-width:46px;text-align:right">占总血量 ${((v / targetHp) * 100).toFixed(1)}%</span>`
                : sum > 0
                  ? `<span style="font-family:Inter,'Microsoft YaHei UI','PingFang SC',sans-serif;color:#8f97a1;margin-left:10px;min-width:46px;text-align:right">占比 ${((v / sum) * 100).toFixed(1)}%</span>`
                  : '';
            // 窄屏提示框（≤ 640）里「干员 + 数值 + 占比」一行放不下，让干员名换行而不是把提示框撑出屏幕。
            const rowStyle = narrow
              ? 'display:flex;align-items:center;gap:4px;justify-content:space-between;margin-top:3px;flex-wrap:wrap'
              : 'display:flex;align-items:center;gap:4px;justify-content:space-between;margin-top:3px';
            const opRows = operators
              .sort((a, b) => b.v - a.v)
              .map(
                (p) =>
                  `<div style="${rowStyle}">` +
                  `<span style="color:#c7cbd1;min-width:0;overflow-wrap:anywhere">${p.marker}${p.name}</span>` +
                  `<span style="display:inline-flex;align-items:baseline">` +
                  `<span style="font-family:Inter,'Microsoft YaHei UI','PingFang SC',sans-serif;color:#fff">${valueFormat(p.v)}</span>` +
                  shareCell(p.v) +
                  `</span></div>`,
              )
              .join('');
            const totalRow =
              operators.length >= 1
                ? `<div style="display:flex;align-items:baseline;justify-content:space-between;margin-top:5px;padding-top:5px;border-top:1px solid #3a4048">` +
                  `<span style="color:#e9ebee;font-weight:600">合计</span>` +
                  `<span style="font-family:Inter,'Microsoft YaHei UI','PingFang SC',sans-serif;color:#fff;font-weight:600">${valueFormat(sum)}</span></div>`
                : '';
            // 顶部把「当前合计伤害」再折算成占总血量的百分比（目标血量 >0 时才加）。
            const hpSuffix = targetHp && targetHp > 0
              ? ` · 占总血量 ${((sum / targetHp) * 100).toFixed(1)}%`
              : '';
            return `<div style="font-size:11px;color:#9aa0a6;margin-bottom:3px">${label}${hpSuffix}</div>${opRows}${totalRow}`;
          }

          const rows = values
            .map(
              (p) =>
                `<div style="display:flex;align-items:center;gap:6px;justify-content:space-between;min-width:${narrow ? 0 : 180}px;margin-top:2px">` +
                `<span style="color:#c7cbd1;min-width:0;overflow-wrap:anywhere">${p.marker ?? ''}${p.seriesName ?? ''}</span>` +
                `<span style="font-family:Inter,'Microsoft YaHei UI','PingFang SC',sans-serif;color:#fff">${valueFormat(Number(p.value![1]))}</span>` +
                `</div>`,
            )
            .join('');
          const sum = isWindowDamage ? ` · 合计 ${valueFormat(values.reduce((n, p) => n + p.value![1], 0))}` : '';
          return `<div style="font-size:11px;color:#9aa0a6;margin-bottom:3px">${label}${sum}</div>${rows}`;
        },
      },
      xAxis: isWindowDamage ? {
        type: 'category',
        data: barLabels,
        axisLine: { lineStyle: { color: CHART.axisLine } },
        axisTick: { show: false },
        axisLabel: { color: CHART.axisLabel, fontSize: 11, formatter: (v: string) => `${timeNumber(windowStart(Number(v)), timeDisplay)}s` },
      } : {
        type: 'value',
        min: 0,
        max: total || undefined,
        splitNumber: 6,
        axisLine: { lineStyle: { color: CHART.axisLine } },
        axisTick: { show: false },
        axisLabel: { color: CHART.axisLabel, fontSize: 11, formatter: (v: number) => `${timeNumber(v, timeDisplay)}s` },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value',
        name: unit,
        nameTextStyle: { color: CHART.axisLabel, fontSize: 11 },
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: CHART.axisLabel,
          fontSize: 11,
          formatter: (v: number) => {
            if (isCumulative) {
              if (v >= 1e8) return `${(v / 1e8).toFixed(1)}亿`;
              if (v >= 1e4) return `${(v / 1e4).toFixed(0)}万`;
              return `${v}`;
            }
            return v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `${v}`;
          },
        },
        splitLine: { lineStyle: { color: CHART.splitLine, type: 'solid' } },
      },
      series: overlaySeries ? [...series, overlaySeries] : series,
      ...(legendOption ? { legend: legendOption } : {}),
    };

    // Reuse the current zoom when only the window labels have changed.
    const keepZoom = isWindowDamage && lastWindowData.current === display;
    lastWindowData.current = isWindowDamage ? display : undefined;
    chart.setOption(option, !keepZoom);
  }, [display, bands, unit, valueFormat, damageWindow, isCumulative, isWindowDamage, markers, targetHp, timeDisplay, narrow]);

  return (
    <div className="timeline">
      <div
        className="timeline-toolbar"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          marginBottom: 8,
          flexWrap: 'wrap',
        }}
      >
        <Segmented role="group" aria-label="图表视图">
          {VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={view === v.key}
              onClick={() => onViewChange(v.key)}
            >
              {v.label}
            </button>
          ))}
        </Segmented>
        {isWindowDamage && (
          <label className="timeline-window" style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--c-ink-3)', fontSize: 11.5 }}>
            柱宽
            <select className="ctl" value={damageWindow}
              onChange={(event) => onDamageWindowChange(Number(event.target.value) as DamageWindow)}>
              {DAMAGE_WINDOWS.map((seconds) => <option key={seconds} value={seconds}>{timeNumber(seconds, timeDisplay)} 秒</option>)}
            </select>
          </label>
        )}
      </div>

      <div
        className="timeline-hint"
        style={{
          fontSize: 11.5,
          color: 'var(--c-ink-3)',
          lineHeight: 1.6,
          marginBottom: 6,
        }}
      >
        {isCumulative && targetHp && targetHp > 0 ? CUMULATIVE_BOSS_HINT : VIEW_HINT[view]}
      </div>

      {!hasPoints ? (
        <div
          style={{
            height,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--c-ink-3)',
            fontSize: 12.5,
            border: '1px dashed var(--c-line)',
            borderRadius: 8,
          }}
        >
          {emptyText}
        </div>
      ) : (
        <div ref={hostRef} style={{ height, width: '100%' }} />
      )}
    </div>
  );
}

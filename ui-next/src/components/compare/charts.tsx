/**
 * 比较页专用图表。
 *
 * 不复用 TimelineChart：那份图表写死了一支队伍的语义（total 合计线、堆叠的窗口伤害柱、
 * 逐干员端点标签），而且配色是给「浅色画布 + invert 滤镜」准备的。这里重新写一套精简的：
 * 深色原生配色，直接画在 #181b21 上，**不要**包在 `.report` 里（那里的 canvas 会被反相）。
 *
 * 初始化 / resize / dispose 沿用 TimelineChart 的写法（ResizeObserver + window resize + dispose）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { init, use } from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { ECharts, ComposeOption } from 'echarts/core';
import type { BarSeriesOption, LineSeriesOption } from 'echarts/charts';
import type { GridComponentOption, TooltipComponentOption } from 'echarts/components';
import { esc, fmt, fmtAxis } from './format.ts';

use([BarChart, LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

type ChartOption = ComposeOption<
  BarSeriesOption | LineSeriesOption | GridComponentOption | TooltipComponentOption
>;

const INK = '#f0f2f5';
const INK_2 = '#bdc3cc';
const INK_3 = '#9aa4b2';
const GRID_LINE = '#2e343e';
const AXIS_LINE = '#3a4250';
const FONT = "'Inter', 'Segoe UI', 'Microsoft YaHei UI', 'PingFang SC', sans-serif";
const MONO = "'IBM Plex Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace";

const tooltipStyle = {
  confine: true,
  backgroundColor: 'rgba(28,33,39,.96)',
  borderColor: AXIS_LINE,
  borderWidth: 1,
  padding: [8, 10] as [number, number],
  textStyle: { color: '#e9ebee', fontSize: 12, fontFamily: FONT },
  extraCssText: 'box-shadow:0 8px 24px rgba(0,0,0,.45);border-radius:6px;',
};

/** ≤640px：标签换行、左右留白收窄，图表在手机上仍然读得出来。 */
export function useCompact(): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 640px)');
    const sync = () => setCompact(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return compact;
}

/** 图表宿主：初始化、随尺寸变化 resize、卸载时 dispose（不会泄漏 ECharts 实例）。 */
function useChart(option: ChartOption) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const instance = init(element, undefined, { renderer: 'canvas' });
    chart.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(element);
    const onResize = () => instance.resize();
    window.addEventListener('resize', onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', onResize);
      instance.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    // notMerge：类目会随快照增删变化，整份替换最稳。
    chart.current?.setOption(option, true);
  }, [option]);

  return host;
}

export interface CompareBarRow {
  id: string;
  /** 纵轴标签（快照标签） */
  name: string;
  /** 同名干员的去重后缀（`#1`），在标签里用小一号、淡一号的字跟在名字后面 */
  suffix?: string | null;
  color: string;
  value: number;
  valueText: string;
  /** 条形末端的补充说明（窗口长度等）；没有就不显示。 */
  note?: string;
  /** 悬浮框正文，每行一段纯文本。 */
  detail: readonly string[];
  /**
   * 「不能直接横比」的样本：虚线描边 + 降透明度。
   * 周期图里是固定窗口回退（非真实技能轮次），峰值图里是窗口不足（曲线比窗口短）。
   */
  fallback?: boolean;
}

/** 富文本里的花括号会被当成样式标记；标签是用户可改写的，先换成圆括号。 */
const richSafe = (text: string) => text.replace(/[{}]/g, (ch) => (ch === '{' ? '(' : ')'));

/**
 * 横向条形图：一个快照一根条。横向是为了让中文标签不用旋转，
 * 也给「数值 + 窗口长度」留出同一行的位置。
 */
export function CompareBarChart({ rows, compact = false }: { rows: readonly CompareBarRow[]; compact?: boolean }) {
  const rowHeight = compact ? 38 : 36;
  const height = Math.max(compact ? 150 : 190, rows.length * rowHeight + 38);
  const left = compact ? 84 : 148;
  const right = compact ? 60 : 136;
  const max = rows.reduce((best, row) => Math.max(best, row.value), 0);

  const option = useMemo<ChartOption>(() => ({
    animation: true,
    animationDuration: 320,
    animationEasing: 'cubicOut',
    textStyle: { fontFamily: FONT },
    grid: { left, right, top: 4, bottom: 26 },
    tooltip: {
      ...tooltipStyle,
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(240,174,96,.07)' } },
      formatter: (params: unknown) => {
        const list = (Array.isArray(params) ? params : [params]) as { dataIndex?: number }[];
        const row = rows[list[0]?.dataIndex ?? -1];
        if (!row) return '';
        const head = `<div style="display:flex;align-items:center;gap:6px;font-weight:600;margin-bottom:4px">`
          + `<i style="width:8px;height:8px;border-radius:50%;background:${row.color};display:inline-block;flex:none"></i>`
          + `<span style="overflow-wrap:anywhere">${esc(row.name)}`
          + (row.suffix ? `<span style="color:#9aa4b2;font-weight:400;margin-left:4px">${esc(row.suffix)}</span>` : '')
          + `</span></div>`;
        return head + row.detail.map((line) => `<div style="color:#c7cbd1;line-height:1.65">${esc(line)}</div>`).join('');
      },
    },
    xAxis: {
      type: 'value',
      min: 0,
      max: max > 0 ? undefined : 1,
      splitNumber: compact ? 3 : 5,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: INK_3, fontSize: 11, fontFamily: MONO, formatter: (v: number) => fmtAxis(v) },
      splitLine: { lineStyle: { color: GRID_LINE } },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      // 类目用快照 id 保证唯一（同名快照的标签可能完全一样），显示交给 formatter。
      data: rows.map((row) => row.id),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        fontFamily: FONT,
        width: left - 16,
        overflow: 'truncate',
        formatter: (value: string) => {
          // 按类目值（快照 id）找行，不依赖下标——轴反转时刻度顺序会变。
          const row = rows.find((item) => item.id === value);
          if (!row) return '';
          return row.suffix ? `{n|${richSafe(row.name)}}{s|${row.suffix}}` : `{n|${richSafe(row.name)}}`;
        },
        rich: {
          n: { color: INK_2, fontSize: compact ? 11 : 12, fontFamily: FONT },
          // 去重后缀：小一号、淡一号，只是区分用，不是名字的一部分
          s: { color: INK_3, fontSize: compact ? 10 : 10.5, fontFamily: MONO, padding: [0, 0, 0, 4] },
        },
      },
    },
    series: [{
      type: 'bar',
      barMaxWidth: compact ? 16 : 24,
      data: rows.map((row) => ({
        value: row.value,
        itemStyle: {
          color: row.color,
          borderRadius: [0, 3, 3, 0] as [number, number, number, number],
          ...(row.fallback
            ? { borderColor: INK_3, borderWidth: 1.5, borderType: 'dashed' as const, opacity: 0.55 }
            : {}),
        },
      })),
      label: {
        show: true,
        position: 'right',
        distance: 6,
        formatter: (params: unknown) => {
          const { dataIndex } = params as { dataIndex: number };
          const row = rows[dataIndex];
          if (!row) return '';
          if (!row.note) return `{v|${row.valueText}}`;
          return compact ? `{v|${row.valueText}}\n{w|${row.note}}` : `{v|${row.valueText}} {w|${row.note}}`;
        },
        rich: {
          v: { color: INK, fontFamily: MONO, fontSize: compact ? 11 : 12, fontWeight: 600, lineHeight: 15 },
          w: { color: INK_3, fontFamily: MONO, fontSize: compact ? 10 : 11, lineHeight: 15 },
        },
      },
    }],
  }), [rows, compact, left, right, max]);

  const host = useChart(option);
  return <div ref={host} className="cmp-chart-host" style={{ height }} />;
}

export interface CompareLineSeries {
  id: string;
  name: string;
  /** 同名干员的去重后缀（`#1`），在提示框里跟在名字后面 */
  suffix?: string | null;
  color: string;
  points: readonly { t: number; v: number }[];
}

/** 时间轴刻度：与编队配置页时间轴一致（最多 2 位小数，去掉多余的 0）。 */
const fmtTime = (seconds: number) => String(Number(seconds.toFixed(2)));

/**
 * 多条 DPS 趋势叠加。画法和编队配置页的 DPS 趋势保持一致：
 * 细线（1.2px）、不做阶梯插值、轴上用 k 缩写、提示框用千分位 + 1 位小数。
 * 十字准线一次读出同一时刻所有可见快照。
 */
export function CompareLineChart({
  series,
  height = 330,
  compact = false,
}: {
  series: readonly CompareLineSeries[];
  /** 画布高度：数值按像素，字符串按 CSS 尺寸（让曲线吃满主栏高度）。 */
  height?: number | string;
  compact?: boolean;
}) {
  const option = useMemo<ChartOption>(() => {
    const lastT = series.reduce((best, item) => Math.max(best, item.points.at(-1)?.t ?? 0), 0);
    return {
      animation: false,
      textStyle: { fontFamily: FONT },
      grid: { left: compact ? 46 : 58, right: compact ? 14 : 70, top: compact ? 28 : 35, bottom: compact ? 30 : 36 },
      tooltip: {
        ...tooltipStyle,
        trigger: 'axis',
        axisPointer: {
          type: 'cross',
          lineStyle: { color: INK_3, width: 1 },
          crossStyle: { color: INK_3, width: 1 },
          label: { show: false },
        },
        formatter: (params: unknown) => {
          const list = (Array.isArray(params) ? params : [params]) as {
            seriesIndex?: number;
            seriesName?: string;
            color?: string;
            marker?: string;
            value?: number[];
          }[];
          const rows = list
            .map((item) => {
              const source = series[item.seriesIndex ?? -1];
              return {
                name: item.seriesName ?? '',
                suffix: source?.suffix ?? null,
                color: item.color ?? INK_2,
                marker: item.marker ?? `<i style="width:8px;height:8px;border-radius:50%;background:${item.color ?? INK_2};display:inline-block"></i>`,
                v: Number(item.value?.[1] ?? NaN),
              };
            })
            .filter((row) => Number.isFinite(row.v))
            .sort((a, b) => b.v - a.v);
          if (!rows.length) return '';
          const t = Number(list[0]?.value?.[0] ?? 0);
          const head = `<div style="font-size:11px;color:#9aa0a6;margin-bottom:3px">${fmtTime(t)}s · DPS</div>`;
          const body = rows.map((row) => (
            `<div style="display:flex;align-items:center;gap:6px;justify-content:space-between;min-width:${compact ? 0 : 180}px;margin-top:2px">`
            + `<span style="color:#c7cbd1;min-width:0;overflow-wrap:anywhere">${row.marker}${esc(row.name)}`
            + (row.suffix ? `<span style="color:#9aa4b2;margin-left:4px">${esc(row.suffix)}</span>` : '')
            + `</span>`
            + `<span style="font-family:${MONO};color:#fff">${fmt(row.v)}</span></div>`
          )).join('');
          return head + body;
        },
      },
      xAxis: {
        type: 'value',
        min: 0,
        max: lastT > 0 ? lastT : undefined,
        splitNumber: compact ? 4 : 6,
        axisLine: { lineStyle: { color: AXIS_LINE } },
        axisTick: { show: false },
        axisLabel: { color: INK_3, fontSize: 11, fontFamily: MONO, formatter: (v: number) => `${fmtTime(v)}s` },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value',
        name: 'DPS',
        nameTextStyle: { color: INK_3, fontSize: 11, fontFamily: FONT },
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        // 与编队配置页时间轴同一套刻度缩写
        axisLabel: {
          color: INK_3,
          fontSize: 11,
          fontFamily: MONO,
          formatter: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `${v}`),
        },
        splitLine: { lineStyle: { color: GRID_LINE } },
      },
      series: series.map((item) => ({
        name: item.name,
        type: 'line' as const,
        showSymbol: false,
        smooth: false,
        lineStyle: { width: 1.2, color: item.color, opacity: 0.85 },
        itemStyle: { color: item.color },
        emphasis: { focus: 'series' as const },
        // 线尾标出终点 DPS；窄屏和编队配置页一样不画浮动标签。
        endLabel: compact ? { show: false } : {
          show: true,
          distance: 4,
          formatter: (params: unknown) => fmt(Number((params as { value?: number[] }).value?.[1] ?? 0)),
          color: item.color,
          opacity: 0.8,
          fontFamily: MONO,
          fontSize: 11,
        },
        labelLayout: { moveOverlap: 'shiftY' as const },
        data: item.points.map((point) => [point.t, point.v]),
      })),
    };
  }, [series, compact]);

  const host = useChart(option);
  return <div ref={host} className="cmp-chart-host" style={{ height }} />;
}

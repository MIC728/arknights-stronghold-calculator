/**
 * 比较页的数值格式与几个小判断。
 *
 * 刻意复制 ResultView 的口径（DPS = 千分位 + 固定 1 位小数；大数伤害用 亿/万），
 * 不从 ResultView import：那份文件是 lazy 拆分的报告 chunk，静态引用会把它拉回主包。
 */
import type { PeakSample } from '../../compare/types.ts';

/** 峰值样本被截短时用的标签；首轮输出的同类标签是「回退」。 */
export const CLAMPED_PEAK_TAG = '窗口不足';

/**
 * 峰值样本的窗口不足：存的曲线比请求的窗口短（战斗提前结束 / 时长太短）。
 * `seconds` 仍是请求的窗口长度（选择样本就靠它），但 end - start 更短，
 * DPS 是按实际窗口算的，不能和正常样本直接横比。
 */
export const isClampedPeak = (peak: Pick<PeakSample, 'seconds' | 'start' | 'end'>): boolean =>
  peak.end - peak.start < peak.seconds - 0.05;

const dpsNumber = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** DPS 统一格式：千分位 + 固定 1 位小数（minimumFractionDigits 必须保留，避免 5762.0 掉成 5762）。 */
export const fmt = (n: number): string => (Number.isFinite(n) ? dpsNumber.format(n) : '0.0');

/** 大数伤害：亿 / 万。 */
export function fmtBig(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2)} 亿`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(2)} 万`;
  return n.toFixed(0);
}

/** 秒：最多 1 位小数，去掉多余的 0（12.0 → 12）。 */
export function fmtSeconds(n: number): string {
  if (!Number.isFinite(n)) return '—';
  return String(Number(n.toFixed(1)));
}

/** 覆盖率 0..1 → 整数百分比。 */
export function fmtPercent(ratio: number): string {
  if (!Number.isFinite(ratio)) return '—';
  return `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
}

/** 坐标轴刻度：按量级缩写，避免长数字把刻度挤满。 */
export function fmtAxis(n: number): string {
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  if (abs >= 1e8) return `${Number((n / 1e8).toFixed(1))}亿`;
  if (abs >= 1e4) return `${Number((n / 1e4).toFixed(1))}万`;
  return Math.round(n).toLocaleString('zh-CN');
}

/** 悬浮框用 HTML 字符串拼装，快照标签是用户可改写的，必须转义。 */
export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => (
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  ));
}

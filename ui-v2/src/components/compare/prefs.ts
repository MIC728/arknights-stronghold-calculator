/**
 * 伤害比较页自己的界面状态：页签、首轮输出的口径、峰值窗口、隐藏的快照。
 *
 * 存在 localStorage 里，切去编队配置再回来、甚至刷新页面都保持原样。
 * 读取时逐字段校验，任何脏值都退回默认值。
 */
import { COMPARE_PEAK_SECONDS } from '../../compare/types.ts';
import type { ComparePeakSeconds } from '../../compare/types.ts';

export const COMPARE_TAB_KEYS = ['first', 'peak', 'curve', 'table'] as const;
export type CompareTab = (typeof COMPARE_TAB_KEYS)[number];

export type FirstMetric = 'damage' | 'dps';

export interface ComparePrefs {
  tab: CompareTab;
  firstMetric: FirstMetric;
  peakSeconds: ComparePeakSeconds;
  hidden: string[];
  baseline?: string;
}

const KEY = 'weishu.next.compare-prefs';

export const DEFAULT_COMPARE_PREFS: ComparePrefs = {
  tab: 'table',
  // 默认看 DPS：伤害要连窗口长度一起看，DPS 才是同一把尺子。
  firstMetric: 'dps',
  peakSeconds: 3,
  hidden: [],
};

export function loadComparePrefs(): ComparePrefs {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_COMPARE_PREFS };
    const value = raw as Record<string, unknown>;
    const tab = COMPARE_TAB_KEYS.find((key) => key === value.tab) ?? DEFAULT_COMPARE_PREFS.tab;
    const firstMetric = value.firstMetric === 'damage' || value.firstMetric === 'dps'
      ? value.firstMetric
      : DEFAULT_COMPARE_PREFS.firstMetric;
    const peakSeconds = COMPARE_PEAK_SECONDS.find((seconds) => seconds === value.peakSeconds)
      ?? DEFAULT_COMPARE_PREFS.peakSeconds;
    const hidden = Array.isArray(value.hidden)
      ? value.hidden.filter((id): id is string => typeof id === 'string')
      : [];
    return { tab, firstMetric, peakSeconds, hidden, baseline: typeof value.baseline === 'string' ? value.baseline : undefined };
  } catch {
    return { ...DEFAULT_COMPARE_PREFS };
  }
}

export function saveComparePrefs(prefs: ComparePrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* 存储不可用时只是不记忆，不影响本次会话。 */
  }
}

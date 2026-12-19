/**
 * 伤害比较页。
 *
 * 数据来自已保存的快照；从比较页「返回编辑」改完再回来时，Dashboard 会用当前
 * 工作区重算对应快照并原位写回，这一页只负责展示。
 * 主栏一次只显示一个视图（首轮输出 / 峰值 DPS / DPS 曲线 / 数据表），
 * 左侧快照栏始终在，既是图例也是选择面：显隐 / 重命名 / 移除 / 返回编辑。
 * 所有视图都按加入顺序排列，共用同一套快照颜色；时间一律按帧时间显示。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ArrowLeftOutlined, BarChartOutlined, LineChartOutlined, TableOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { COMPARE_MAX_SNAPSHOTS } from '../../compare/store.ts';
import { trendPoints } from '../../compare/snapshot.ts';
import { COMPARE_PEAK_SECONDS } from '../../compare/types.ts';
import type { ComparePeakSeconds, CompareSnapshot, FirstCycleKind } from '../../compare/types.ts';
import { assignColors } from './palette.ts';
import { CLAMPED_PEAK_TAG, fmt, fmtBig, fmtSeconds, isClampedPeak } from './format.ts';
import { snapshotNames, SUFFIX_HINT } from './names.ts';
import { loadComparePrefs, saveComparePrefs } from './prefs.ts';
import type { CompareTab, FirstMetric } from './prefs.ts';
import { CompareBarChart, CompareLineChart, useCompact } from './charts.tsx';
import type { CompareBarRow, CompareLineSeries } from './charts.tsx';
import { SnapshotRail } from './SnapshotRail.tsx';
import { Segmented, useSlidingIndicator } from '../Segmented.tsx';
import { MetricTable } from './MetricTable.tsx';

const TABS: readonly { key: CompareTab; label: string }[] = [
  { key: 'table', label: '指标对比' },
  { key: 'first', label: '首轮输出' },
  { key: 'peak', label: '峰值 DPS' },
  { key: 'curve', label: 'DPS 曲线' },
];

const KIND_LABEL: Record<FirstCycleKind, string> = {
  complete: '技能完整释放一轮',
  partial: '技能被战斗时长截断',
  sustained: '持续型技能，没有明确轮次',
  window: '固定窗口回退',
};

const peakOf = (snapshot: CompareSnapshot, seconds: number) =>
  snapshot.metrics.peaks.find((peak) => peak.seconds === seconds) ?? snapshot.metrics.peaks[0];

export default function CompareView({
  snapshots,
  onBack,
  onEdit,
  onRename,
  onRemove,
  onReorder,
  syncingId,
}: {
  snapshots: readonly CompareSnapshot[];
  /** 空状态里的「去编队配置」。 */
  onBack: () => void;
  onEdit: (snapshot: CompareSnapshot) => void;
  onRename: (id: string, label: string) => void;
  onRemove: (id: string) => void;
  /** 快照栏拖动 / 键盘调整后的顺序（id 列表）。 */
  onReorder: (order: readonly string[]) => void;
  /** 正在用当前工作区重算的快照 id。 */
  syncingId?: string | null;
}) {
  const compact = useCompact();
  // 页签 / 口径 / 峰值窗口 / 隐藏项跨页面切换与刷新保持（见 prefs.ts）。
  const [initialPrefs] = useState(loadComparePrefs);
  const [baselineId, setBaselineId] = useState(initialPrefs.baseline);
  const [tab, setTab] = useState<CompareTab>(initialPrefs.tab);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set(initialPrefs.hidden));
  const [firstMetric, setFirstMetric] = useState<FirstMetric>(initialPrefs.firstMetric);
  const [peakSeconds, setPeakSeconds] = useState<ComparePeakSeconds>(initialPrefs.peakSeconds);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const tabsBarRef = useRef<HTMLDivElement>(null);
  const tabSlider = useSlidingIndicator(tabsBarRef, 'button[aria-selected="true"]', 10);

  useEffect(() => {
    // 快照被移除后，不把它的 id 留在偏好里。
    const alive = new Set(snapshots.map((snapshot) => snapshot.id));
    saveComparePrefs({ baseline: baselineId && alive.has(baselineId) ? baselineId : undefined, tab, firstMetric, peakSeconds, hidden: [...hidden].filter((id) => alive.has(id)) });
  }, [tab, firstMetric, peakSeconds, hidden, snapshots, baselineId]);

  // 顶栏高度会随断点变化（窄屏换行），吸顶的页签用实测值定位。
  useEffect(() => {
    const bar = document.querySelector('.topbar');
    if (!bar) return;
    const apply = () => document.documentElement.style.setProperty('--topbar-h', `${bar.getBoundingClientRect().height}px`);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('--topbar-h');
    };
  }, []);

  const colors = useMemo(() => assignColors(snapshots), [snapshots]);
  const names = useMemo(() => snapshotNames(snapshots), [snapshots]);
  // 快照被移除后，别让隐藏集合里留着它的 id。
  const validHidden = useMemo(() => new Set([...hidden].filter((id) => snapshots.some((item) => item.id === id))),
    [hidden, snapshots]);
  // 加入顺序：所有视图（两张柱状图、曲线、数据表）和快照栏一致。
  const visible = useMemo(() => snapshots.filter((snapshot) => !validHidden.has(snapshot.id)), [snapshots, validHidden]);

  const firstRows = useMemo<CompareBarRow[]>(() => visible.map((snapshot) => {
    const color = colors.get(snapshot.id) ?? '#9aa4b2';
    const entry = names.get(snapshot.id);
    const name = entry?.name ?? snapshot.label;
    const suffix = entry?.suffix ?? null;
    const first = snapshot.metrics.firstCycle;
    if (!first) {
      return { id: snapshot.id, name, suffix, color, value: 0, valueText: '—', note: '无周期数据',
        detail: ['这个快照没有首轮输出数据。'] };
    }
    const span = first.end - first.start;
    const tag = first.fallback ? '回退' : first.kind === 'sustained' ? '持续' : first.kind === 'partial' ? '截断' : '';
    const value = firstMetric === 'damage' ? first.damage : first.dps ?? 0;
    return {
      id: snapshot.id,
      name,
      suffix,
      color,
      value,
      valueText: firstMetric === 'damage' ? fmtBig(first.damage) : first.dps === null ? '—' : fmt(first.dps),
      note: `${fmtSeconds(span)}s${tag ? ` · ${tag}` : ''}`,
      fallback: first.fallback,
      detail: [
        `伤害 ${fmtBig(first.damage)}`,
        first.dps === null ? 'DPS 瞬发（窗口长度为 0）' : `DPS ${fmt(first.dps)}`,
        `窗口 ${fmtSeconds(first.start)}–${fmtSeconds(first.end)}s（${fmtSeconds(span)}s）`,
        `类型 ${KIND_LABEL[first.kind]}`,
        ...(first.fallback ? ['注意：这不是真实技能轮次。引擎没有给出技能轮次数据，这里用固定窗口从曲线回退计算。'] : []),
      ],
    };
  }), [visible, colors, names, firstMetric]);

  const peakRows = useMemo<CompareBarRow[]>(() => visible.map((snapshot) => {
    const color = colors.get(snapshot.id) ?? '#9aa4b2';
    const entry = names.get(snapshot.id);
    const name = entry?.name ?? snapshot.label;
    const suffix = entry?.suffix ?? null;
    const peak = peakOf(snapshot, peakSeconds);
    if (!peak) {
      return { id: snapshot.id, name, suffix, color, value: 0, valueText: '—', detail: ['这个快照没有峰值数据。'] };
    }
    const start = fmtSeconds(peak.start);
    const end = fmtSeconds(peak.end);
    const clamped = isClampedPeak(peak);
    return {
      id: snapshot.id,
      name,
      suffix,
      color,
      value: peak.dps,
      valueText: fmt(peak.dps),
      // 窗口不足的样本和周期回退样本同一套处理：虚线描边 + 降透明度 + 标签。
      fallback: clamped,
      note: `${start}–${end}s${clamped ? ` · ${CLAMPED_PEAK_TAG}` : ''}`,
      detail: [
        ...(clamped
          ? [`实际窗口 ${fmtSeconds(peak.end - peak.start)}s（不足 ${peakSeconds}s），DPS 按实际窗口计算`]
          : []),
        `${peakSeconds} 秒窗口峰值 DPS ${fmt(peak.dps)}`,
        `窗口伤害 ${fmtBig(peak.damage)}`,
        `窗口位置 ${start}–${end}s`,
      ],
    };
  }), [visible, colors, names, peakSeconds]);

  // 趋势线直接用快照里存好的平滑序列（和编队配置页同一算法），不画 0.1s 原始采样。
  const lineSeries = useMemo<CompareLineSeries[]>(() => visible.flatMap((snapshot) => {
    const points = trendPoints(snapshot);
    if (!points.length) return [];
    const entry = names.get(snapshot.id);
    return [{
      id: snapshot.id,
      name: entry?.name ?? snapshot.label,
      suffix: entry?.suffix ?? null,
      color: colors.get(snapshot.id) ?? '#9aa4b2',
      points,
    }];
  }), [visible, colors, names]);

  function toggleHidden(id: string) {
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** 页签：左右方向键 / Home / End 移动焦点并直接切视图（roving tabindex）。 */
  function onTabKeyDown(event: KeyboardEvent, index: number) {
    const last = TABS.length - 1;
    let next: number;
    if (event.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    else if (event.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else return;
    event.preventDefault();
    setTab(TABS[next]!.key);
    tabRefs.current[next]?.focus();
  }

  const baseline = visible.find((item) => item.id === baselineId) ?? visible[0];
  const conditions = visible.map(({ settings: cfg }) => {
    const boss = cfg.phase === 'boss' ? cfg.boss : undefined;
    return {
      相位: cfg.phase, 时长: cfg.duration, 目标: boss?.bossId, 模式: boss?.modeId,
      人数: boss?.players, 特殊条件: !!boss?.condition, 限伤清零: !!cfg.damageCapZero,
      随机效果采样: cfg.sampling ?? 'off',
      防御: boss ? null : cfg.targetDef, 法抗: boss ? null : cfg.targetRes, 生命: boss ? null : cfg.targetHp,
    };
  });
  const differing = (Object.keys(conditions[0] ?? {}) as (keyof typeof conditions[number])[])
    .filter((key) => conditions.some((item) => item[key] !== conditions[0]![key]));
  const hiddenAll = snapshots.length > 0 && visible.length === 0;

  return <main className="compare-page">
    <header className="cmp-head">
      <div>
        <h1>伤害比较 <span className="count">{snapshots.length} / {COMPARE_MAX_SNAPSHOTS}</span></h1>
      </div>
    </header>

    {!snapshots.length ? <section className="panel cmp-empty">
      <strong>还没有快照</strong>
      <p>先在编队配置里配好编队，点「加入伤害比较」选主C。</p>
      <button type="button" className="action primary" onClick={onBack}><ArrowLeftOutlined /> 去编队配置</button>
    </section> : <div className="cmp-layout">
      <SnapshotRail baselineId={baseline?.id} onBaseline={setBaselineId} snapshots={snapshots} colors={colors} names={names} hidden={validHidden} peakSeconds={peakSeconds}
        syncingId={syncingId}
        onToggle={toggleHidden} onRename={onRename} onRemove={onRemove} onEdit={onEdit} onReorder={onReorder} />

      <div className="cmp-main">
        <div className="cmp-tabs has-tab-slider" role="tablist" aria-label="比较视图" ref={tabsBarRef}>
          {tabSlider.style && <span className="cmp-tab-slider" aria-hidden="true"
            data-animated={tabSlider.animated || undefined}
            style={{ width: tabSlider.style.width, transform: tabSlider.style.transform }} />}
          {TABS.map((item, index) => <button key={item.key} type="button" role="tab" id={`cmp-tab-${item.key}`}
            ref={(node) => { tabRefs.current[index] = node; }}
            aria-selected={tab === item.key} aria-controls={`cmp-panel-${item.key}`} tabIndex={tab === item.key ? 0 : -1}
            className="cmp-tab" onClick={() => setTab(item.key)} onKeyDown={(event) => onTabKeyDown(event, index)}>
            {item.label}
          </button>)}
        </div>

        {differing.length > 0 && <p className="cmp-conditions" role="status">
          场景条件不同（{differing.join('、')}），差值包含场景影响。
        </p>}
        {hiddenAll && <p className="cmp-hidden-note" role="status">全部快照都已隐藏</p>}

        {!hiddenAll && tab === 'first' && <section className="panel rise" role="tabpanel" id="cmp-panel-first" aria-labelledby="cmp-tab-first">
          <header className="panel-heading">
            <h2><ThunderboltOutlined /> 首轮输出 <small className="cmp-head-hint">取第一个技能窗口</small></h2>
            <div className="panel-controls">
              <Segmented role="group" aria-label="首轮输出口径">
                <button type="button" aria-pressed={firstMetric === 'damage'}
                  onClick={() => setFirstMetric('damage')}>伤害</button>
                <button type="button" aria-pressed={firstMetric === 'dps'}
                  onClick={() => setFirstMetric('dps')}>DPS</button>
              </Segmented>
            </div>
          </header>
          <div className="cmp-chart">
            <CompareBarChart rows={firstRows} compact={compact} />
          </div>
        </section>}

        {!hiddenAll && tab === 'peak' && <section className="panel rise" role="tabpanel" id="cmp-panel-peak" aria-labelledby="cmp-tab-peak">
          <header className="panel-heading">
            <h2><BarChartOutlined /> 峰值 DPS（{peakSeconds} 秒窗口）</h2>
            <div className="panel-controls">
              <Segmented role="group" aria-label="峰值窗口">
                {COMPARE_PEAK_SECONDS.map((seconds) => <button key={seconds} type="button"
                  aria-pressed={peakSeconds === seconds} onClick={() => setPeakSeconds(seconds)}>{seconds}s</button>)}
              </Segmented>
            </div>
          </header>
          <div className="cmp-chart">
            <CompareBarChart rows={peakRows} compact={compact} />
          </div>
        </section>}

        {!hiddenAll && tab === 'curve' && <section className="panel rise" role="tabpanel" id="cmp-panel-curve" aria-labelledby="cmp-tab-curve">
          <header className="panel-heading">
            <h2><LineChartOutlined /> DPS 曲线</h2>
          </header>
          {lineSeries.length > 0 && <div className="cmp-legend" aria-label="曲线图例">
            {lineSeries.map((item) => <span key={item.id}>
              <i style={{ background: item.color }} />{item.name}
              {item.suffix && <small title={SUFFIX_HINT}>{item.suffix}</small>}
            </span>)}
          </div>}
          <div className="cmp-chart">
            {lineSeries.length
              ? <CompareLineChart series={lineSeries} compact={compact} height="clamp(360px, 58vh, 640px)" />
              : <p className="cmp-chart-empty">这些快照没有可用的曲线数据。</p>}
          </div>
        </section>}

        {!hiddenAll && tab === 'table' && <section className="panel rise" role="tabpanel" id="cmp-panel-table" aria-labelledby="cmp-tab-table">
          <header className="panel-heading">
            <h2><TableOutlined /> 主 C 与全队</h2>
            <Segmented role="group" aria-label="表格峰值窗口">
              {COMPARE_PEAK_SECONDS.map((seconds) => <button key={seconds} type="button"
                aria-pressed={peakSeconds === seconds} onClick={() => setPeakSeconds(seconds)}>{seconds}s</button>)}
            </Segmented>
          </header>
          <MetricTable baseline={baseline} rows={visible.map((snapshot) => ({ snapshot, color: colors.get(snapshot.id) ?? '#9aa4b2' }))}
            names={names} peakSeconds={peakSeconds} />
        </section>}
      </div>
    </div>}

    <footer className="workspace-foot">
      <a className="site-info-link" href="./about/" target="_blank" rel="noopener">关于本站</a>
    </footer>
  </main>;
}

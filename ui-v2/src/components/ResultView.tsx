import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { TeamPeak } from '../../../src/domain/report.ts';
import type { ChartView, DamageWindow, EvaluateResult, PeakWindow, PhaseBand, ScenarioSettings } from '../api/engine.ts';
import { buildCurves, PEAK_WINDOWS, selectedBoss } from '../api/engine.ts';
import { memberLabels, type Draft } from '../state/draft.ts';
import { TimelineChart } from './TimelineChart.tsx';
import type { ChartMarker, ChartSeries } from './TimelineChart.tsx';
import { colorForIndex, sourceLabel } from './MemberDetail.tsx';
import { CHART, seriesColor } from './chart-theme.ts';
import { Tip } from './Tooltip.tsx';
import { SectionLabel } from './SectionLabel.tsx';
import { MetricNumber } from './MetricNumber.tsx';
import { displayDps, timeNumber } from '../time-display.ts';
import type { TimeDisplay } from '../time-display.ts';

type MemberSortKey = 'battleDamage' | 'steadyDps' | 'peakDps' | 'uptime';

export function ResultView({
  result,
  draft,
  settings,
  bands,
  timeDisplay,
  peak,
  peakWindow,
  onPeakWindowChange,
  hiddenSlots,
  onToggleSlot,
  onSetHidden,
  inspectSlotId,
  onInspectSlot,
}: {
  result: EvaluateResult;
  draft: Draft;
  /** 计算时的场景设置，用于展示伤害口径。 */
  settings: ScenarioSettings;
  bands: readonly PhaseBand[];
  timeDisplay: TimeDisplay;
  peak: TeamPeak | undefined;
  peakWindow: PeakWindow;
  onPeakWindowChange: (seconds: PeakWindow) => void;
  hiddenSlots: ReadonlySet<string>;
  onToggleSlot: (slotId: string) => void;
  onSetHidden: (slots: Set<string>) => void;
  inspectSlotId?: string | null;
  onInspectSlot?: (slotId: string) => void;
}) {
  const [sortBy, setSortBy] = useState<MemberSortKey>('battleDamage');
  const [view, setView] = useState<ChartView>('trend');
  const [damageWindow, setDamageWindow] = useState<DamageWindow>(1);

  const { totals, sampling } = result;
  const fmtDps = (dps: number) => fmt(displayDps(dps, timeDisplay));
  const combatTimeLabel = timeNumber(result.combatDuration, timeDisplay, 6);
  const peakWindowLabel = peak ? `${timeNumber(peak.start, timeDisplay)}–${timeNumber(peak.end, timeDisplay)}s` : null;
  const maxHitDetail = totals.maxHitDetail;
  const warnCount = result.members.reduce((acc, m) => acc + m.report.warnings.length, 0);
  const frameCount = result.frameCount;

  // 只保留仍在结果里的成员的隐藏集，避免删除成员后残留
  const validHidden = useMemo(() => {
    const ids = new Set(result.members.map((m) => m.slotId));
    return new Set([...hiddenSlots].filter((id) => ids.has(id)));
  }, [hiddenSlots, result.members]);

  // 颜色按成员在结果里的稳定索引分配
  const colorOf = useMemo(() => {
    const map = new Map<string, string>();
    result.members.forEach((m, i) => map.set(m.slotId, colorForIndex(i)));
    return map;
  }, [result.members]);

  // 同名干员编号：与顶部编队卡共用 memberLabels，仅在同 operatorId 出现多次时带 #n。
  const labelOf = useMemo(() => memberLabels(draft.members), [draft.members]);

  const sortedMembers = useMemo(() => {
    const peakOf = (slotId: string) => (peak ? (peak.damageBySlot[slotId] ?? 0) / peak.seconds : 0);
    const dmgOf = (m: EvaluateResult['members'][number]) => m.report.sampling?.member.battleDamage ?? m.report.metrics.battleDamage;
    const dpsOf = (m: EvaluateResult['members'][number]) => m.report.sampling?.member.steadyDps ?? m.report.metrics.steadyDps;
    return [...result.members].sort((a, b) => {
      if (sortBy === 'steadyDps') return dpsOf(b) - dpsOf(a) || a.slotId.localeCompare(b.slotId);
      if (sortBy === 'peakDps') return peakOf(b.slotId) - peakOf(a.slotId) || a.slotId.localeCompare(b.slotId);
      if (sortBy === 'uptime') return b.report.overall.skillUptime - a.report.overall.skillUptime || a.slotId.localeCompare(b.slotId);
      return dmgOf(b) - dmgOf(a) || a.slotId.localeCompare(b.slotId);
    });
  }, [result.members, sortBy, peak]);

  const lines = useMemo<ChartSeries[]>(() => {
    const curves = buildCurves(result.members, view, validHidden, damageWindow);
    const per: ChartSeries[] = curves.perMember.filter((m) => m.points.length).map((m) => {
      const dup = labelOf.get(m.slotId)?.duplicateIndex;
      return {
        id: m.slotId,
        name: dup ? `${m.name} #${dup}` : m.name,
        color: colorOf.get(m.slotId) ?? seriesColor(0),
        points: m.points,
      };
    });
    if (curves.total.length) per.push({ id: 'total', name: '合计', color: CHART.total, points: curves.total, total: true });
    return per;
  }, [result.members, validHidden, view, colorOf, damageWindow, labelOf]);

  const allHidden = result.members.length > 0 && result.members.every((m) => validHidden.has(m.slotId));
  const visibleCount = result.members.length - validHidden.size;

  // 累计伤害的合计线：仅在选定具体 Boss 时用目标总血量算血量节点与「占总血量」，自定义木桩下按全队合计伤害算百分比。
  const cumulativeTotal = useMemo(() => lines.find((line) => line.total)?.points ?? [], [lines]);
  const targetHp = useMemo(() => selectedBoss(settings)?.target.hp, [settings]);
  const hpMarkers = useMemo<ChartMarker[]>(() => {
    if (!targetHp || !(targetHp > 0) || cumulativeTotal.length < 2) return [];
    return [0.2, 0.5, 0.8, 1].flatMap((pct) => {
      const goal = targetHp * pct;
      // 合计曲线单调不减：找到首个 v >= goal 的点，在前一段之间线性插值出时刻。
      const index = cumulativeTotal.findIndex((point) => point.v >= goal);
      if (index === 0) return [{ pct, value: goal, time: cumulativeTotal[0]!.t }];
      if (index < 0) return [];
      const prev = cumulativeTotal[index - 1]!;
      const next = cumulativeTotal[index]!;
      const span = next.v - prev.v;
      const time = span > 0 ? prev.t + ((goal - prev.v) / span) * (next.t - prev.t) : next.t;
      return [{ pct, value: goal, time }];
    });
  }, [cumulativeTotal, targetHp]);

  return (
    <div className="rise">
      {sampling ? (
        <div className="sampling-strip">
          <div className="sampling-strip-left">
            <span className="sampling-badge is-stat">概率统计</span>
            <span className="sampling-meta">
              {sampling.method === 'exact' ? '精确枚举' : '分层 MC'} · <span className="mono">{sampling.samples}</span> 路径 ·{' '}
              预演中 <span className="mono">{sampling.effectiveDraws}</span> 次随机判定
            </span>
          </div>
          <div className="sampling-strip-right mono">
            <span>击破率 {(sampling.clearProbability * 100).toFixed(1)}%</span>
            {sampling.meanClearDuration != null ? (
              <span>成功均时 {timeNumber(sampling.meanClearDuration, timeDisplay)}s</span>
            ) : null}
            <span>平均交战 {combatTimeLabel}s</span>
          </div>
        </div>
      ) : null}

      {/* 指标卡（全员统计，不随曲线显隐变化） */}
      <div className="result-metrics">
        <Metric
          primary
          label="稳态 DPS 合计"
          value={<MetricNumber value={displayDps(totals.steadyDps, timeDisplay)} format={fmt} />}
          hint={sampling
            ? '概率统计平均：全队平均伤害除以平均交战时长（未击破样本同样计入）。'
            : '本场交战平均。全队整场伤害除以下方显示的交战时长。击破时取击破时刻，未击破时取完整相位时长。'}
          detail={sampling ? `概率统计 · 平均交战 ${combatTimeLabel}s` : `交战 ${combatTimeLabel}s`}
        />
        <Metric
          label="全队峰值 DPS"
          value={<MetricNumber value={peak ? displayDps(peak.dps, timeDisplay) : null} format={fmt} />}
          hint="在当前相位的耐久木桩预演中，找出全队伤害最高的一段窗口并除以窗口时长。预演沿用目标防御和法抗，击破后仍可继续统计爆发。"
          detail={peakWindowLabel && peak && peak.damage > 0 ? `木桩 · ${peakWindowLabel}` : '耐久木桩'}
          control={(
            <select
              aria-label="全队峰值 DPS 窗口"
              className="ctl peak-window-select"
              style={{ width: 'auto', height: 22, flexShrink: 0, fontSize: 11, padding: '0 16px 0 6px', backgroundPosition: 'right 4px center' }}
              value={peakWindow}
              onChange={(event) => onPeakWindowChange(Number(event.currentTarget.value) as PeakWindow)}
            >
              {PEAK_WINDOWS.map((seconds) => <option key={seconds} value={seconds}>{timeNumber(seconds, timeDisplay)} 秒</option>)}
            </select>
          )}
        />
        <Metric
          label="最强一击"
          value={<MetricNumber value={totals.maxHit} format={fmtFull} />}
          hint={sampling
            ? '来自代表战斗：全队单次命中的最高伤害，按 1 hit 计算；同一事件的多段伤害不合并。点击可查看该干员明细。'
            : '全队单次命中的最高伤害，按 1 hit 计算；同一事件的多段伤害不合并。点击可查看该干员明细。'}
          detail={maxHitDetail ? (() => {
            const dup = labelOf.get(maxHitDetail.slotId)?.duplicateIndex;
            const who = dup ? `${maxHitDetail.name} #${dup}` : maxHitDetail.name;
            return `${who} · ${sourceLabel(maxHitDetail.modelId, maxHitDetail.skillName)} · ${timeNumber(maxHitDetail.t, timeDisplay)}s`;
          })() : undefined}
          onClick={maxHitDetail && onInspectSlot ? () => onInspectSlot(maxHitDetail.slotId) : undefined}
        />
        <Metric
          label="整场伤害"
          value={<MetricNumber value={totals.battleDamage} format={fmtBig} />}
          hint={sampling
            ? `概率统计平均总伤害（${sampling.method === 'exact' ? '精确枚举' : '分层 MC'}，${sampling.samples} 路径）`
            : `本相位累计伤害，共 ${frameCount.toLocaleString()} 帧`}
          detail={sampling
            ? `击破率 ${(sampling.clearProbability * 100).toFixed(1)}%${sampling.meanClearDuration != null ? ` · 均 ${timeNumber(sampling.meanClearDuration, timeDisplay)}s` : ''}`
            : undefined}
        />
      </div>

      {result.errors.length > 0 ? (
        <div
          style={{
            margin: '14px 16px 0',
            padding: '10px 12px',
            borderRadius: 6,
            background: 'var(--c-danger-soft)',
            border: '1px solid var(--c-danger-soft)',
            fontSize: 12.5,
            color: 'var(--c-danger)',
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{result.errors.length} 名干员计算失败</div>
          {result.errors.map((e) => (
            <div key={e.slotId} style={{ fontSize: 11.5, lineHeight: 1.6 }}>
              {e.slotId} · {e.message}
            </div>
          ))}
        </div>
      ) : null}

      {/* 伤害时间轴（紧接 KPI 下方） */}
      <div className="report-timeline" style={{ padding: '14px 16px 8px' }}>
        <SectionLabel
          extra={sampling ? (
            <div className="sampling-rep-meta">
              <span className="sampling-badge is-rep">代表战斗 #{sampling.representativeIndex + 1}</span>
              <span className="mono">本场伤害 {fmtBig(sampling.representativeDamage)}</span>
              <span className="mono">本场交战 {timeNumber(sampling.representativeDuration, timeDisplay)}s</span>
              {sampling.representativeCleared ? (
                <span className="sampling-cleared-tag">已击破</span>
              ) : null}
            </div>
          ) : undefined}
        >
          伤害时间轴
        </SectionLabel>

        {/* 干员曲线开关 */}
        <div
          className="series-toggle"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
            marginBottom: 10,
          }}
        >
          {result.members.map((m) => {
            const on = !validHidden.has(m.slotId);
            const color = colorOf.get(m.slotId) ?? 'var(--c-accent)';
            const dup = labelOf.get(m.slotId)?.duplicateIndex;
            return (
              <div key={m.slotId} className="series-item" style={{ display: 'inline-flex', alignItems: 'center' }}>
                <button
                  type="button"
                  className="series-chip"
                  data-on={on}
                  onClick={() => onToggleSlot(m.slotId)}
                  title={on ? '点击隐藏该干员' : '点击显示该干员'}
                >
                  <span
                    className="series-dot"
                    style={{ background: on ? color : 'var(--c-line-strong)' }}
                  />
                  {m.name}
                  {dup ? <DupBadge index={dup} /> : null}
                </button>
              </div>
            );
          })}
          <span style={{ width: 1, height: 16, background: 'var(--c-line)', margin: '0 4px' }} />
          <button type="button" className="action subtle sm" onClick={() => onSetHidden(new Set())}>
            全选
          </button>
          <button
            type="button"
            className="action subtle sm"
            onClick={() => onSetHidden(new Set(result.members.map((m) => m.slotId)))}
          >
            全不选
          </button>
        </div>

        {validHidden.size > 0 ? (
          <div
            style={{
              fontSize: 11.5,
              color: 'var(--c-ink-3)',
              lineHeight: 1.6,
              marginBottom: 8,
              padding: '6px 10px',
              background: 'var(--surface)',
              border: '1px solid var(--c-line-soft)',
              borderRadius: 6,
            }}
          >
            已隐藏 {validHidden.size} 人，合计曲线按剩余的 {visibleCount} 人重算。
            <b style={{ color: 'var(--c-ink-2)' }}>上方指标卡仍是全员统计，不随显隐变化。</b>
            {allHidden ? '（当前全部隐藏，图表为空）' : ''}
          </div>
        ) : null}

        <TimelineChart
          timeDisplay={timeDisplay}
          lines={lines}
          bands={bands}
          view={view}
          onViewChange={setView}
          damageWindow={damageWindow}
          onDamageWindowChange={setDamageWindow}
          valueFormat={view === 'cumulative' ? fmtBig : fmt}
          markers={view === 'cumulative' ? hpMarkers : undefined}
          targetHp={targetHp}
          height="clamp(300px, 34vh, 360px)"
          emptyText={allHidden ? '全部干员已隐藏，点上面的标签重新显示' : '尚无数据'}
        />
      </div>

      {/* 分干员紧凑高密度总览表（点击任意行在右侧抽屉查看明细） */}
      <div style={{ padding: '8px 16px 18px' }}>
        <SectionLabel
          extra={
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {sampling ? <span className="sampling-badge is-stat">概率统计</span> : null}
              {warnCount > 0 ? (
                <span style={{ fontSize: 11.5, color: 'var(--c-warn)' }}>{warnCount} 条运行警告</span>
              ) : (
                <span style={{ fontSize: 11.5, color: 'var(--c-ok)' }}>无运行警告</span>
              )}
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--c-ink-3)' }}>
                排序
                <select
                  aria-label="干员排序方式"
                  className="ctl"
                  style={{ width: 'auto', height: 24, fontSize: 11.5, padding: '0 22px 0 7px', backgroundPosition: 'right 6px center' }}
                  value={sortBy}
                  onChange={(e) => setSortBy(e.currentTarget.value as MemberSortKey)}
                >
                  <option value="battleDamage">整场伤害</option>
                  <option value="steadyDps">稳态 DPS</option>
                  <option value="peakDps">峰值 DPS</option>
                  <option value="uptime">技能覆盖</option>
                </select>
              </label>
            </div>
          }
        >
          分干员
        </SectionLabel>

        <div style={{ border: '1px solid var(--c-line)', borderRadius: 8, overflow: 'hidden' }}>
          <div style={{ overflowX: 'auto' }} data-mobile-scroll>
            <table className="member-summary-table" style={{ width: '100%', minWidth: 880, borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr>
                  {[
                    ['#', 'center'],
                    ['干员', 'left'],
                    ['占比', 'right'],
                    ['稳态 DPS', 'right'],
                    [`峰值 DPS（${timeNumber(peakWindow, timeDisplay)}s）`, 'right'],
                    ['木桩首轮', 'right'],
                    ['技能覆盖', 'right'],
                    ['周期', 'right'],
                    ['整场伤害', 'right'],
                    ['状态', 'right'],
                  ].map(([label, align], i) => (
                    <th
                      key={i}
                      style={{
                        textAlign: align as 'left' | 'right' | 'center',
                        padding: '8px 10px',
                        fontSize: 11,
                        fontWeight: 600,
                        letterSpacing: '0.04em',
                        color: 'var(--c-ink-3)',
                        background: 'var(--surface)',
                        borderBottom: '1px solid var(--c-line)',
                        whiteSpace: 'nowrap',
                        width: i === 0 ? 34 : undefined,
                      }}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedMembers.map((m, idx) => {
                  const mt = m.report.metrics;
                  const sampled = m.report.sampling?.member;
                  const memberDamage = sampled?.battleDamage ?? mt.battleDamage;
                  const memberSteadyDps = sampled?.steadyDps ?? mt.steadyDps;
                  const memberByModel = sampled?.byModel ?? m.report.byModel;
                  const warnLen = m.report.warnings.length;
                  const isInspected = inspectSlotId === m.slotId;
                  const color = colorOf.get(m.slotId) ?? 'var(--c-accent)';
                  const dup = labelOf.get(m.slotId)?.duplicateIndex;
                  const firstRound = m.report.skillRounds?.[0];
                  const sharePct = sampled
                    ? Math.max(0, Math.min(100, sampled.share * 100))
                    : totals.battleDamage > 0 ? Math.max(0, Math.min(100, (memberDamage / totals.battleDamage) * 100)) : 0;
                  return (
                    <tr
                      key={m.slotId}
                      className="member-summary-row"
                      data-active={isInspected || undefined}
                      onClick={() => onInspectSlot?.(m.slotId)}
                      title="点击在右侧抽屉查看该干员完整明细"
                      style={{
                        borderBottom: idx === sortedMembers.length - 1 ? 'none' : '1px solid var(--c-line)',
                        cursor: onInspectSlot ? 'pointer' : undefined,
                      }}
                    >
                      <td style={{ padding: '7px 6px', textAlign: 'center', fontSize: 11, color: 'var(--c-ink-3)' }} className="mono">
                        {idx + 1}
                      </td>
                      <td style={{ padding: '7px 10px', fontWeight: 500 }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span
                            style={{
                              display: 'inline-block',
                              width: 7,
                              height: 7,
                              borderRadius: '50%',
                              background: color,
                              flexShrink: 0,
                            }}
                          />
                          <span>{m.name}</span>
                          {dup ? <DupBadge index={dup} /> : null}
                        </div>
                        <PrimarySource byModel={memberByModel} />
                      </td>
                      <td style={num}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
                          <span style={{ width: 28, height: 4, background: 'var(--surface-raised)', overflow: 'hidden', display: 'inline-block' }}>
                            <span style={{ display: 'block', height: '100%', width: `${sharePct}%`, background: color }} />
                          </span>
                          <span style={{ minWidth: 38, textAlign: 'right' }}>{sharePct.toFixed(1)}%</span>
                        </span>
                      </td>
                      <td
                        style={{ ...num, fontWeight: 600, color: 'var(--c-ink)' }}
                        title={sampled
                          ? `概率统计：本干员平均伤害 ÷ 平均交战 ${combatTimeLabel}s`
                          : `本干员整场伤害 ÷ 全队交战 ${combatTimeLabel}s`}
                      >
                        {fmtDps(memberSteadyDps)}
                      </td>
                      <td style={num} title={peakWindowLabel ? `本干员在全队峰值窗口 ${peakWindowLabel} 的平均 DPS` : '当前相位不足一个峰值窗口'}>
                        {peak ? fmtDps((peak.damageBySlot[m.slotId] ?? 0) / peak.seconds) : '—'}
                      </td>
                      <td
                        style={num}
                        title={firstRound?.kind === 'complete'
                          ? `耐久木桩 · ${timeNumber(firstRound.start, timeDisplay)}–${timeNumber(firstRound.end, timeDisplay)}s`
                          : firstRound ? '本相位木桩中未观察到完整的首轮技能' : '本相位木桩中未开技'}
                      >
                        {firstRound?.kind === 'complete'
                          ? firstRound.dps === null ? `单次 ${fmtBig(firstRound.damage)}` : fmtDps(firstRound.dps)
                          : '—'}
                      </td>
                      <td style={num}>
                        <Uptime value={m.report.overall.skillUptime} />
                      </td>
                      <td style={num}>{Number.isFinite(mt.period) ? `${timeNumber(mt.period, timeDisplay)}s` : '∞'}</td>
                      <td style={num} title={memberDamage.toFixed(6)}>{fmtBig(memberDamage)}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {warnLen > 0 ? (
                            <span className="member-rank-warn" title={`${warnLen} 条运行警告`}>! {warnLen}</span>
                          ) : null}
                          <span className="member-row-detail-hint">明细 ›</span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {result.members.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: 'var(--c-ink-3)' }}>
            本次没有成功计算的干员
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** memberDetail 需要完整 settings；这里直接接收计算口径快照 */

const num = {
  padding: '8px 12px',
  textAlign: 'right' as const,
  fontFamily: 'var(--mono)',
  fontVariantNumeric: 'tabular-nums',
  color: 'var(--c-ink-2)',
};

/** 同名干员编号徽标；复用编队卡的 .member-dup 样式，inline-block 避免继承划掉的隐藏态。 */
function DupBadge({ index }: { index: number }) {
  return (
    <span className="member-dup" style={{ display: 'inline-block' }}>
      #{index}
    </span>
  );
}

function Metric({
  label,
  value,
  hint,
  primary,
  control,
  detail,
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint: string;
  primary?: boolean;
  control?: ReactNode;
  detail?: string;
  onClick?: () => void;
}) {
  return (
    <div
      className={`metric${primary ? ' is-primary' : ''}${onClick ? ' is-clickable' : ''}`}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } : undefined}
    >
      <div className="metric-head">
        <Tip content={hint}>
          <span className="metric-label">{label}</span>
        </Tip>
        {control}
      </div>
      <div className="metric-value mono">{value}</div>
      {detail && <div className="metric-detail" title={detail}>{detail}</div>}
    </div>
  );
}

/**
 * 折叠行里的「主来源」提示：取伤害最高的产出模型，显示友好标签与占比。
 * 只作概览，完整拆分在展开后的「伤害来源」表里。
 */
function PrimarySource({
  byModel,
}: {
  byModel: readonly { modelId: string; damage: number; share: number }[];
}) {
  if (byModel.length === 0) return null;
  const sorted = [...byModel].sort(
    (a, b) => b.damage - a.damage || (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0),
  );
  const top = sorted[0]!;
  if (!(top.damage > 0)) return null;
  const label = sourceLabel(top.modelId, null);
  const pct = (top.share * 100).toFixed(1);
  const more = sorted.length > 1 ? `等 ${sorted.length} 种` : '';
  return (
    <div
      style={{
        fontSize: 10.5,
        fontWeight: 400,
        color: 'var(--c-ink-3)',
        lineHeight: 1.5,
        marginTop: 2,
        whiteSpace: 'nowrap',
      }}
    >
      主来源{' '}
      <span style={{ color: 'var(--c-ink-2)' }}>
        {label} {pct}%
      </span>
      {more ? <span style={{ marginLeft: 4 }}>{more}</span> : null}
    </div>
  );
}

function Uptime({ value }: { value: number }) {  const pct = Math.max(0, Math.min(1, value));
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
      <span style={{ position: 'relative', width: 32, height: 4, background: 'var(--surface-raised)', borderRadius: 2 }}>
        <span
          style={{
            position: 'absolute',
            inset: 0,
            width: `${pct * 100}%`,
            background: pct >= 0.999 ? 'var(--c-ok)' : 'var(--c-accent)',
            borderRadius: 2,
          }}
        />
      </span>
      <span style={{ width: 38, textAlign: 'right' }}>{(pct * 100).toFixed(0)}%</span>
    </span>
  );
}

/** 全站 DPS 统一格式：千分位 + 固定 1 位小数（minimumFractionDigits 必须保留，避免 5762.0 掉成 5762）。 */
const dpsNumber = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const fmt = (n: number) => (Number.isFinite(n) ? dpsNumber.format(n) : '0.0');

export function fmtBig(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2)} 亿`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(2)} 万`;
  return n.toFixed(0);
}

/** 最强一击等需要完整数值的指标：不用万/亿缩写，只加千位分隔。 */
function fmtFull(n: number): string {
  if (!Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('zh-CN');
}

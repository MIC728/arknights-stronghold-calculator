import { Fragment, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { TeamPeak } from '../../../src/domain/report.ts';
import type { ChartView, DamageWindow, EvaluateResult, PeakWindow, PhaseBand, ScenarioSettings } from '../api/engine.ts';
import { buildCurves, memberDetail, PEAK_WINDOWS, phaseLabel, selectedBoss } from '../api/engine.ts';
import { memberLabels, type Draft } from '../state/draft.ts';
import { TimelineChart } from './TimelineChart.tsx';
import type { ChartMarker, ChartSeries } from './TimelineChart.tsx';
import { MemberDetailPanel, colorForIndex, sourceLabel } from './MemberDetail.tsx';
import { Tip } from './Tooltip.tsx';
import { SectionLabel } from './SectionLabel.tsx';
import { displayDps, displaySeconds, timeNumber } from '../time-display.ts';
import type { TimeDisplay } from '../time-display.ts';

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
}) {
  const [openWarn, setOpenWarn] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [view, setView] = useState<ChartView>('trend');
  const [damageWindow, setDamageWindow] = useState<DamageWindow>(1);

  const { totals } = result;
  const fmtDps = (dps: number) => fmt(displayDps(dps, timeDisplay));
  const combatTimeLabel = timeNumber(result.combatDuration, timeDisplay, 6);
  const peakWindowLabel = peak ? `${timeNumber(peak.start, timeDisplay)}–${timeNumber(peak.end, timeDisplay)}s` : null;
  const warnCount = result.members.reduce((acc, m) => acc + m.report.warnings.length, 0);
  const frameCount = result.frameCount;
  const fps = Math.round(1 / result.frameSeconds);
  const phase = bands[0]?.kind ?? 'boss';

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

  const lines = useMemo<ChartSeries[]>(() => {
    const curves = buildCurves(result.members, view, validHidden, damageWindow);
    const per: ChartSeries[] = curves.perMember.filter((m) => m.points.length).map((m) => {
      const dup = labelOf.get(m.slotId)?.duplicateIndex;
      return {
        id: m.slotId,
        name: dup ? `${m.name} #${dup}` : m.name,
        color: colorOf.get(m.slotId) ?? '#2f6fed',
        points: m.points,
      };
    });
    if (curves.total.length) per.push({ id: 'total', name: '合计', color: '#2f6fed', points: curves.total, total: true });
    return per;
  }, [result.members, validHidden, view, colorOf, damageWindow, labelOf]);

  const allHidden = result.members.length > 0 && result.members.every((m) => validHidden.has(m.slotId));
  const visibleCount = result.members.length - validHidden.size;

  // 累计伤害的合计线：总血量取当前 boss 的目标生命（多人已乘人数），木桩则用输入的生命。
  const cumulativeTotal = useMemo(() => lines.find((line) => line.total)?.points ?? [], [lines]);
  // 目标总血量：节点牌与「占总血量」都基于这个值。
  const targetHp = useMemo(() => selectedBoss(settings)?.target.hp ?? settings.targetHp, [settings]);
  const hpMarkers = useMemo<ChartMarker[]>(() => {
    if (!(targetHp > 0) || cumulativeTotal.length < 2) return [];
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

  const toggleWarn = (slotId: string, has: boolean) =>
    setOpenWarn((prev) => {
      const next = new Set(prev);
      if (has) next.delete(slotId);
      else next.add(slotId);
      return next;
    });

  const toggleExpand = (slotId: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(slotId)) next.delete(slotId);
      else next.add(slotId);
      return next;
    });

  function showOnly(slotId: string) {
    onSetHidden(new Set(result.members.filter((m) => m.slotId !== slotId).map((m) => m.slotId)));
  }

  return (
    <div className="rise">
      {/* 指标卡（全员统计，不随曲线显隐变化） */}
      <div className="result-metrics">
        <Metric
          primary
          label="稳态 DPS 合计"
          value={fmtDps(totals.steadyDps)}
          hint="本场交战平均。全队整场伤害除以下方显示的交战时长。击破时取击破时刻，未击破时取完整相位时长。"
          detail={`交战 ${combatTimeLabel}s`}
        />
        <Metric
          label="全队峰值 DPS"
          value={peak ? fmtDps(peak.dps) : '—'}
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
          value={fmtFull(totals.maxHit)}
          hint="全队单次命中的最高伤害，按 1 hit 计算；同一事件的多段伤害不合并。"
        />
        <Metric
          label="整场伤害"
          value={fmtBig(totals.battleDamage)}
          hint={`本相位累计伤害，共 ${frameCount.toLocaleString()} 帧`}
        />
      </div>

      {/* 场景说明条 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
          padding: '9px 16px',
          borderBottom: '1px solid var(--c-line-soft)',
          fontSize: 11.5,
          color: 'var(--c-ink-3)',
          background: '#fbfcfd',
        }}
      >
        <span className="chip accent" style={{ height: 20 }}>
          {phaseLabel(phase)}
        </span>
        <span className="mono">
          {timeNumber(result.duration, timeDisplay)}s / 模拟 {fps}fps / {frameCount.toLocaleString()} 帧
        </span>
        <span className="jp-sep" style={{ color: 'var(--c-line)' }}>·</span>
        <span className="jp-frame mono">一帧 {fmtMs(displaySeconds(result.frameSeconds, timeDisplay))}ms</span>
        <span style={{ flex: 1 }} />
        <Tip content="每个回合都是独立的一场战斗，本结果只算单段相位，从 t = 0 开始。">
          <span style={{ borderBottom: '1px dotted var(--c-line)', cursor: 'help' }}>单段相位口径</span>
        </Tip>
      </div>

      {result.errors.length > 0 ? (
        <div
          style={{
            margin: '14px 16px 0',
            padding: '10px 12px',
            borderRadius: 6,
            background: 'var(--c-danger-soft)',
            border: '1px solid #6a3a3f',
            fontSize: 12.5,
            color: '#8f2727',
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{result.errors.length} 名干员计算失败</div>
          {result.errors.map((e) => (
            <div key={e.slotId} className="mono" style={{ fontSize: 11.5, lineHeight: 1.6 }}>
              {e.slotId} · {e.message}
            </div>
          ))}
        </div>
      ) : null}

      <div className="report-timeline" style={{ padding: '16px 16px 8px' }}>
        <SectionLabel>伤害时间轴</SectionLabel>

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
              <div key={m.slotId} style={{ display: 'inline-flex', alignItems: 'center' }}>
                <button
                  type="button"
                  className="series-chip"
                  onClick={() => onToggleSlot(m.slotId)}
                  title={on ? '点击隐藏该干员' : '点击显示该干员'}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    height: 24,
                    padding: '0 9px',
                    fontSize: 11.5,
                    borderRadius: 12,
                    cursor: 'pointer',
                    border: '1px solid',
                    borderColor: on ? 'var(--c-line)' : 'transparent',
                    background: on ? '#fff' : '#f0f2f5',
                    color: on ? 'var(--c-ink)' : 'var(--c-ink-3)',
                    textDecoration: on ? 'none' : 'line-through',
                    lineHeight: 1,
                  }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: on ? color : '#c3c8d0',
                    }}
                  />
                  {m.name}
                  {dup ? <DupBadge index={dup} /> : null}
                </button>
                <button
                  type="button"
                  className="series-only"
                  onClick={() => showOnly(m.slotId)}
                  title="只显示此人"
                  style={{
                    border: 0,
                    background: 'transparent',
                    cursor: 'pointer',
                    color: 'var(--c-ink-3)',
                    fontSize: 10.5,
                    padding: '0 2px',
                  }}
                >
                  仅
                </button>
              </div>
            );
          })}
          <span style={{ width: 1, height: 16, background: 'var(--c-line)', margin: '0 4px' }} />
          <button type="button" className="btn ghost sm" onClick={() => onSetHidden(new Set())}>
            全选
          </button>
          <button
            type="button"
            className="btn ghost sm"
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
              background: '#fbfcfd',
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

      <div style={{ padding: '8px 16px 18px' }}>
        <SectionLabel
          extra={
            warnCount > 0 ? (
              <span style={{ fontSize: 11.5, color: 'var(--c-ink-3)' }}>{warnCount} 条运行警告</span>
            ) : (
              <span style={{ fontSize: 11.5, color: 'var(--c-ok)' }}>无运行警告</span>
            )
          }
        >
          分干员
        </SectionLabel>

        <div style={{ border: '1px solid var(--c-line)', borderRadius: 8, overflow: 'hidden' }}>
          <div style={{ overflowX: 'auto' }} data-mobile-scroll>
            <table style={{ width: '100%', minWidth: 880, borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr>
                  {[
                    ['', 'left'],
                    ['干员', 'left'],
                    ['木桩首轮 DPS', 'right'],
                    ['稳态 DPS', 'right'],
                    [`峰值 DPS（${timeNumber(peakWindow, timeDisplay)}s）`, 'right'],
                    ['本相位技能覆盖', 'right'],
                    ['周期', 'right'],
                    ['整场伤害', 'right'],
                    ['警告', 'left'],
                  ].map(([label, align], i) => (
                    <th
                      key={i}
                      style={{
                        textAlign: align as 'left' | 'right',
                        padding: '8px 12px',
                        fontSize: 11,
                        fontWeight: 600,
                        letterSpacing: '0.04em',
                        color: 'var(--c-ink-3)',
                        background: '#fbfcfd',
                        borderBottom: '1px solid var(--c-line)',
                        whiteSpace: 'nowrap',
                        width: i === 0 ? 30 : undefined,
                      }}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...result.members]
                  .sort(
                    (a, b) =>
                      b.report.metrics.battleDamage - a.report.metrics.battleDamage ||
                      a.slotId.localeCompare(b.slotId),
                  )
                  .map((m, idx) => {
                  const mt = m.report.metrics;
                  const open = openWarn.has(m.slotId);
                  const has = m.report.warnings.length > 0;
                  const isOpen = expanded.has(m.slotId);
                  const color = colorOf.get(m.slotId) ?? 'var(--c-accent)';
                  const dup = labelOf.get(m.slotId)?.duplicateIndex;
                  const detail = isOpen ? memberDetail(draft, m) : null;
                  const firstRound = m.report.skillRounds?.[0];
                  return (
                    <Fragment key={m.slotId}>
                      <tr
                        style={{
                          borderBottom: isOpen ? 'none' : '1px solid var(--c-line)',
                          background: isOpen ? '#f7f9fc' : undefined,
                        }}
                      >
                        <td style={{ padding: '8px 4px 8px 8px', textAlign: 'center' }}>
                          <button
                            type="button"
                            className="row-expand"
                            onClick={() => toggleExpand(m.slotId)}
                            aria-label={isOpen ? '收起明细' : '展开明细'}
                            style={{
                              width: 18,
                              height: 18,
                              border: 0,
                              background: 'transparent',
                              cursor: 'pointer',
                              color: isOpen ? 'var(--c-accent)' : 'var(--c-ink-3)',
                              fontSize: 10,
                              transition: 'transform .12s',
                              transform: isOpen ? 'rotate(90deg)' : 'none',
                            }}
                          >
                            ▶
                          </button>
                        </td>
                        <td style={{ padding: '8px 12px', fontWeight: 500 }}>
                          <button
                            type="button"
                            className="row-expand-name"
                            onClick={() => toggleExpand(m.slotId)}
                            aria-label={isOpen ? '收起明细' : '展开明细'}
                            aria-expanded={isOpen}
                            title={isOpen ? '收起明细' : '展开伤害来源明细'}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 8,
                              padding: 0,
                              border: 0,
                              background: 'transparent',
                              cursor: 'pointer',
                              color: 'inherit',
                              font: 'inherit',
                              fontWeight: 500,
                              textAlign: 'left',
                            }}
                          >
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                              }}
                            >
                              <span
                                style={{
                                  display: 'inline-block',
                                  width: 7,
                                  height: 7,
                                  borderRadius: '50%',
                                  background: color,
                                  verticalAlign: 'middle',
                                }}
                              />
                              {m.name}
                              {dup ? <DupBadge index={dup} /> : null}
                            </span>
                            <span
                              style={{
                                fontSize: 10.5,
                                color: 'var(--c-ink-3)',
                                fontWeight: 400,
                              }}
                            >
                              role-{idx + 1}
                            </span>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                fontSize: 10.5,
                                fontWeight: 500,
                                color: isOpen ? 'var(--c-accent)' : 'var(--c-ink-3)',
                                border: '1px solid',
                                borderColor: isOpen ? '#5c4532' : 'var(--c-line)',
                                background: isOpen ? 'var(--c-accent-soft)' : '#fbfcfd',
                                borderRadius: 10,
                                padding: '1px 7px',
                                lineHeight: 1.4,
                              }}
                            >
                              明细
                              <span
                                style={{
                                  display: 'inline-block',
                                  transition: 'transform .12s',
                                  transform: isOpen ? 'rotate(90deg)' : 'none',
                                }}
                              >
                                ▸
                              </span>
                            </span>
                          </button>
                          <PrimarySource byModel={m.report.byModel} />
                        </td>
                        <td style={num} title={firstRound?.kind === 'complete'
                          ? `耐久木桩 · ${timeNumber(firstRound.start, timeDisplay)}–${timeNumber(firstRound.end, timeDisplay)}s`
                          : firstRound ? '本相位木桩中未观察到完整的首轮技能' : '本相位木桩中未开技'}>
                          {firstRound?.kind === 'complete'
                            ? firstRound.dps === null ? `总伤 ${fmtBig(firstRound.damage)}` : fmtDps(firstRound.dps)
                            : '—'}
                        </td>
                        <td style={{ ...num, fontWeight: 600, color: 'var(--c-ink)' }}
                          title={`本干员整场伤害 ÷ 全队交战 ${combatTimeLabel}s`}>
                          {fmtDps(mt.steadyDps)}
                        </td>
                        <td style={num} title={peakWindowLabel ? `本干员在全队峰值窗口 ${peakWindowLabel} 的平均 DPS` : '当前相位不足一个峰值窗口'}>
                          {peak ? fmtDps((peak.damageBySlot[m.slotId] ?? 0) / peak.seconds) : '—'}
                        </td>
                        <td style={num}>
                          <Uptime value={m.report.overall.skillUptime} />
                        </td>
                        <td style={num}>{Number.isFinite(mt.period) ? `${timeNumber(mt.period, timeDisplay)}s` : '∞'}</td>
                        <td style={num} title={mt.battleDamage.toFixed(6)}>{fmtBig(mt.battleDamage)}</td>
                        <td style={{ padding: '6px 12px' }}>
                          {has ? (
                            <button
                              type="button"
                              className="btn sm"
                              onClick={() => toggleWarn(m.slotId, open)}
                              style={{
                                gap: 6,
                                color: open ? 'var(--c-accent)' : 'var(--c-warn)',
                                borderColor: open ? '#5c4532' : '#6b5038',
                                background: open ? 'var(--c-accent-soft)' : 'var(--c-warn-soft)',
                              }}
                            >
                              {open ? '▾' : '▸'} {m.report.warnings.length} 条
                            </button>
                          ) : (
                            <span style={{ color: 'var(--c-ink-3)', fontSize: 12 }}>—</span>
                          )}
                        </td>
                      </tr>
                      {has && open ? (
                        <tr>
                          <td colSpan={9} style={{ padding: 0, background: '#fbfaf7' }}>
                            <div
                              style={{
                                padding: '6px 12px 8px 34px',
                                borderBottom: '1px solid var(--c-line)',
                              }}
                            >
                              {m.report.warnings.map((w, i) => (
                                <div
                                  key={i}
                                  style={{
                                    display: 'flex',
                                    gap: 8,
                                    fontSize: 12,
                                    lineHeight: 1.7,
                                    color: 'var(--c-ink-2)',
                                  }}
                                >
                                  <span style={{ color: 'var(--c-warn)', width: 12, flexShrink: 0 }}>!</span>
                                  <span>{w}</span>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ) : null}
                      {isOpen ? (
                        <tr>
                          <td colSpan={9} style={{ padding: 0 }}>
                            {detail ? (
                              <MemberDetailPanel detail={detail} accent={color} timeDisplay={timeDisplay} />
                            ) : (
                              <div style={{ padding: 12, color: 'var(--c-ink-3)', fontSize: 12 }}>
                                无法生成明细
                              </div>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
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
}: {
  label: string;
  value: string;
  hint: string;
  primary?: boolean;
  control?: ReactNode;
  detail?: string;
}) {
  return (
    <div className="metric" style={{ padding: '14px 16px', borderRight: '1px solid var(--c-line)', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '2px 6px' }}>
        <Tip content={hint}>
          <span
            style={{
              fontSize: 11,
              letterSpacing: '0.03em',
              display: 'block',
              lineHeight: 1.4,
              color: primary ? 'var(--c-accent)' : 'var(--c-ink-3)',
              fontWeight: primary ? 600 : 400,
              borderBottom: '1px dashed',
              borderColor: 'var(--c-line)',
              paddingBottom: 1,
            }}
          >
            {label}
          </span>
        </Tip>
        {control}
      </div>
      <div
        className="mono"
        style={{
          marginTop: 6,
          fontSize: primary ? 26 : 21,
          fontWeight: primary ? 600 : 500,
          lineHeight: 1.1,
          color: primary ? 'var(--c-accent)' : 'var(--c-ink)',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {value}
      </div>
      {detail && <div className="mono" style={{ marginTop: 4, fontSize: 10.5, color: 'var(--c-ink-3)' }}>{detail}</div>}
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
      <span style={{ position: 'relative', width: 32, height: 4, background: '#eef0f3', borderRadius: 2 }}>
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

function fmtMs(sec: number): string {
  const ms = sec * 1000;
  return ms >= 10 ? ms.toFixed(0) : ms.toFixed(1);
}

function fmtBig(n: number): string {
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

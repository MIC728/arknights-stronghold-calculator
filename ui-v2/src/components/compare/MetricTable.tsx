/**
 * 指标表：每个快照一行，每列标出最高值。
 *
 * 「技能周期」不标最高：周期短只说明技能转得快，单轮伤害可能更低，标了会误导。
 * 「峰值 DPS」里窗口不足的样本也不参与最高值：它按更短的窗口平均，和别人不是同一把尺子。
 * 时间一律按帧时间显示；标签的含义挂在悬浮提示上，不占屏幕。
 */
import type { CompareSnapshot } from '../../compare/types.ts';
import { relativeChange } from '../DpsChange.tsx';
import { Portrait } from '../../visuals.tsx';
import { CLAMPED_PEAK_TAG, fmt, fmtBig, fmtPercent, fmtSeconds, isClampedPeak } from './format.ts';
import { SUFFIX_HINT } from './names.ts';
import type { SnapshotName } from './names.ts';

/** 标签的含义：只挂在悬浮提示上。 */
const FALLBACK_HINT = '不是真实技能轮次：引擎没有给出技能轮次数据，这里用固定窗口从曲线回退计算。';
const KIND_HINT = {
  complete: '技能完整释放一轮',
  partial: '技能被战斗时长截断',
  sustained: '持续型技能，没有明确轮次',
  window: '固定窗口回退',
} as const;

function peakOf(snapshot: CompareSnapshot, seconds: number) {
  return snapshot.metrics.peaks.find((peak) => peak.seconds === seconds) ?? snapshot.metrics.peaks[0];
}

/** 该列最大值；全为 0 / 无数据时返回 null（不标最高）。 */
function bestOf(values: readonly (number | null)[]): number | null {
  let best: number | null = null;
  for (const value of values) {
    if (value === null || !Number.isFinite(value) || value <= 0) continue;
    if (best === null || value > best) best = value;
  }
  return best;
}

const isBest = (value: number | null, best: number | null) =>
  value !== null && best !== null && value === best;

export function MetricTable({
  baseline, rows,
  names,
  peakSeconds,
}: {
  baseline?: CompareSnapshot;
  rows: readonly { snapshot: CompareSnapshot; color: string }[];
  names: ReadonlyMap<string, SnapshotName>;
  peakSeconds: number;
}) {
  const best = {
    steady: bestOf(rows.map(({ snapshot }) => snapshot.metrics.steadyDps)),
    coverage: bestOf(rows.map(({ snapshot }) => snapshot.metrics.coverage)),
    first: bestOf(rows.map(({ snapshot }) => snapshot.metrics.firstCycle?.damage ?? null)),
    // 窗口不足的峰值不参与最高值评选。
    peak: bestOf(rows.map(({ snapshot }) => {
      const peak = peakOf(snapshot, peakSeconds);
      return peak && !isClampedPeak(peak) ? peak.dps : null;
    })),
    team: bestOf(rows.map(({ snapshot }) => snapshot.metrics.teamSteadyDps)),
  };

  return <div className="cmp-table-wrap">
    <table className="cmp-table">
      <thead>
        <tr>
          <th>快照</th>
          <th>主 C 稳态 DPS</th>
          <th>较基准</th>
          <th>技能周期</th>
          <th>覆盖率</th>
          <th>首轮输出</th>
          <th>峰值 DPS（{peakSeconds}s）</th>
          <th>全队稳态 DPS</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ snapshot, color }) => {
          const { metrics } = snapshot;
          const peak = peakOf(snapshot, peakSeconds);
          const clamped = peak ? isClampedPeak(peak) : false;
          const entry = names.get(snapshot.id);
          const first = metrics.firstCycle;
          const member = snapshot.draft.members.find((item) => item.slotId === snapshot.slotId);
          const firstTag = first
            ? (first.fallback ? '回退' : first.kind === 'sustained' ? '持续' : first.kind === 'partial' ? '截断' : '')
            : '';
          return <tr key={snapshot.id}>
            <td>
              <div className="cmp-cell-id">
                <span className="cmp-swatch" style={{ background: color }} />
                <Portrait id={snapshot.operatorId} golden={member?.state === 'golden'} />
                <div>
                  <strong>{entry?.name ?? snapshot.label}
                    {entry?.suffix && <small className="cmp-cell-suffix" title={SUFFIX_HINT}>{entry.suffix}</small>}
                  </strong>
                  {/* 默认标签就是干员名，这里只在用户改过标签时补上干员名 */}
                  <small>{entry?.renamed ? `${snapshot.operatorName} · ` : ''}{snapshot.draft.members.filter((item) => item.operatorId).length} 人队</small>
                </div>
              </div>
            </td>
            <td className={isBest(metrics.steadyDps, best.steady) ? 'is-best' : undefined}
              title="该主C整场伤害除以交战时长">
              {fmt(metrics.steadyDps)}
            </td>
            <td data-gain={!baseline || !baseline.metrics.steadyDps || metrics.steadyDps === baseline.metrics.steadyDps
              ? undefined : metrics.steadyDps > baseline.metrics.steadyDps}>
              {baseline?.id === snapshot.id ? '基准' : relativeChange(metrics.steadyDps, baseline?.metrics.steadyDps ?? 0)}
            </td>
            <td title={metrics.cyclePeriod === null ? '持续型技能，没有固定周期' : '两次技能之间的间隔'}>
              {metrics.cyclePeriod === null ? '持续' : `${fmtSeconds(metrics.cyclePeriod)}s`}
            </td>
            <td className={isBest(metrics.coverage, best.coverage) ? 'is-best' : undefined}
              title="技能生效时间占整场的比例">
              {fmtPercent(metrics.coverage)}
            </td>
            <td className={isBest(first?.damage ?? null, best.first) ? 'is-best' : undefined}
              title={first
                ? `窗口 ${fmtSeconds(first.start)}–${fmtSeconds(first.end)}s`
                  + (first.dps === null ? ' · 瞬发，没有 DPS' : ` · DPS ${fmt(first.dps)}`)
                  + ` · ${KIND_HINT[first.kind]}`
                  + (first.fallback ? ` · ${FALLBACK_HINT}` : '')
                : '这个快照没有首轮输出数据'}>
              {first ? <>
                {fmtBig(first.damage)}
                <small>{fmtSeconds(first.end - first.start)}s{firstTag ? ` · ${firstTag}` : ''}</small>
              </> : '—'}
            </td>
            <td className={!clamped && isBest(peak?.dps ?? null, best.peak) ? 'is-best' : undefined}
              title={peak
                ? `窗口 ${fmtSeconds(peak.start)}–${fmtSeconds(peak.end)}s，伤害 ${fmtBig(peak.damage)}`
                  + (clamped
                    ? ` · 实际窗口 ${fmtSeconds(peak.end - peak.start)}s（不足 ${peakSeconds}s），DPS 按实际窗口计算，不参与最高值评选`
                    : '')
                : undefined}>
              {peak ? <>
                {fmt(peak.dps)}
                <small>{fmtSeconds(peak.start)}–{fmtSeconds(peak.end)}s{clamped ? ` · ${CLAMPED_PEAK_TAG}` : ''}</small>
              </> : '—'}
            </td>
            <td className={isBest(metrics.teamSteadyDps, best.team) ? 'is-best' : undefined}
              title="这支队伍全队的稳态 DPS">
              {fmt(metrics.teamSteadyDps)}
            </td>
          </tr>;
        })}
      </tbody>
    </table>
  </div>;
}

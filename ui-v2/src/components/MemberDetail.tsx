import { useMemo, useState } from 'react';
import type { MemberDetail, PanelSnapshot } from '../api/engine.ts';
import type { DpsBucket, ModelBreakdown, SkillBuffCoverage } from '../../../src/domain/report.ts';
import { describeModel, describeSource } from '../../../src/data/source-labels.ts';
import { displayDps, timeNumber } from '../time-display.ts';
import type { TimeDisplay } from '../time-display.ts';
import { SERIES_COLORS, seriesColor } from './chart-theme.ts';

/** 稳定的颜色分配：按成员在结果里的索引取色，slotId 变动不影响同位置的色相。 */
export const MEMBER_COLORS = SERIES_COLORS;
export const colorForIndex = (i: number): string => seriesColor(i);

const DMG_LABEL: Record<string, string> = {
  physical: '物理',
  arts: '法术',
  true: '真实',
  element: '元素',
  heal: '治疗',
};

const fmtF = (n: number | null | undefined, d = 1): string =>
  n == null || !Number.isFinite(n) ? '—' : n.toFixed(d);
const fmtInt = (n: number | null | undefined): string =>
  n == null || !Number.isFinite(n) ? '—' : Math.round(n).toLocaleString();
/** 命中数：整数原样显示，带小数时保留一位（期望结算）。 */
const fmtHits = (n: number | null | undefined): string =>
  n == null || !Number.isFinite(n) ? '—' : Number.isInteger(n) ? String(n) : n.toFixed(1);
const fmtBig = (n: number): string => {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2)} 亿`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(2)} 万`;
  return n.toFixed(0);
};

/**
 * 单人分析抽屉主面板：
 * 1. 折叠计算备注 + 最高单段来源胶囊
 * 2. 伤害构成（逐轮技能 / 整场实战共用一张表 + 横向堆叠占比条）
 * 3. 本轮输出曲线 × 敌我状态同步时间轨（悬停/点选联动）
 * 4. 开场 → 开技面板对比卡 + 技能参数卡 + 折叠加成明细
 */
export function MemberDetailPanel({
  detail,
  accent,
  timeDisplay,
}: {
  detail: MemberDetail;
  accent: string;
  timeDisplay: TimeDisplay;
}) {
  const [castIndex, setCastIndex] = useState(0);
  const [sourceScope, setSourceScope] = useState<'round' | 'battle'>('round');
  const [showWarnings, setShowWarnings] = useState(false);
  const [showBonuses, setShowBonuses] = useState(false);
  const rounds = detail.observedSkillRounds;
  const sample = rounds.find((round) => round.castIndex === castIndex) ?? rounds[0];
  const effectiveScope: 'round' | 'battle' = sourceScope === 'round' && sample ? 'round' : 'battle';
  const start = detail.panelAtStart;
  const skill = detail.skill;
  const shown = sample?.panel ?? start;
  const secondsText = (seconds: number) => `${timeNumber(seconds, timeDisplay)}s`;
  const columnLabel = sample?.panel ? `开技 ${secondsText(sample.panel.at)}` : '开场';
  const mods = (shown?.modifiers ?? []).filter(({ k }) => Object.hasOwn(MOD_KEY_LABEL, k));
  const sampleLabel = sample?.dps === null ? '单次触发总伤' : '区间总伤';
  const allWarnings = [...new Set([...detail.warnings, ...(start?.warnings ?? [])])];
  const roundStatus = [
    sample && sample.end > sample.start ? `${secondsText(sample.start)}–${secondsText(sample.end)}` : null,
    sample?.endedByClear ? '击破' : sample?.kind === 'partial' ? '未完成' : sample?.kind === 'sustained' ? '持续观察' : null,
  ].filter(Boolean).join(' · ');

  const sampling = detail.sampling;
  const activeModels = effectiveScope === 'round' && sample
    ? sample.byModel
    : (sampling?.member.byModel ?? detail.battleByModel);
  const activeDamage = effectiveScope === 'round' && sample
    ? sample.damage
    : (sampling?.member.battleDamage ?? detail.metrics.battleDamage);
  const peakHit = detail.maxHitDetail;

  return (
    <div
      className="member-detail-panel"
      style={{
        padding: '12px 14px 18px',
        background: 'var(--surface)',
        borderLeft: `3px solid ${accent}`,
        display: 'grid',
        gap: 14,
        minWidth: 0,
      }}
    >
      {allWarnings.length > 0 ? (
        <div className="detail-warn-bar">
          <button
            type="button"
            className="detail-warn-toggle"
            aria-expanded={showWarnings}
            onClick={() => setShowWarnings((v) => !v)}
          >
            <span>⚠ {allWarnings.length} 条计算备注</span>
            <span className="detail-warn-action">{showWarnings ? '收起 ▴' : '展开 ▾'}</span>
          </button>
          {showWarnings ? (
            <div className="detail-warn-body">
              {allWarnings.map((w, i) => (
                <div key={i} className="detail-warn-item">· {w}</div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {peakHit ? (
        <div className="detail-peak-strip">
          <span className="detail-peak-tag">{sampling ? '代表战斗 · 最高单段' : '最高单段'}</span>
          <strong className="mono detail-peak-val">{fmtInt(peakHit.amount)}</strong>
          <span className="detail-peak-meta">
            {sourceLabel(peakHit.modelId, skill?.name ?? null)}
            {' · '}
            {DMG_LABEL[peakHit.damageType] ?? peakHit.damageType}
            {' · '}
            <span className="mono">{secondsText(peakHit.t)}</span>
          </span>
        </div>
      ) : null}

      <div className="detail-card">
        <div className="detail-card-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
            <span className="detail-card-title">伤害构成</span>
            {sampling ? (
              <span className={`sampling-badge ${effectiveScope === 'battle' ? 'is-stat' : 'is-rep'}`}>
                {effectiveScope === 'battle' ? '概率统计' : '代表战斗'}
              </span>
            ) : null}
          </div>
          <div className="detail-seg" role="tablist" aria-label="伤害构成范围">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveScope === 'round'}
              className={effectiveScope === 'round' ? 'is-on' : undefined}
              onClick={() => setSourceScope('round')}
              disabled={!sample}
            >
              逐轮技能
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveScope === 'battle'}
              className={effectiveScope === 'battle' ? 'is-on' : undefined}
              onClick={() => setSourceScope('battle')}
            >
              整场实战
            </button>
          </div>
        </div>

        {effectiveScope === 'round' && sample ? (
          <div className="detail-round-bar">
            <div className="detail-round-pick">
              {rounds.length > 1 ? (
                <select
                  aria-label={`${detail.name}技能轮次`}
                  className="ctl"
                  style={{ width: 'auto', height: 26, fontSize: 12 }}
                  value={sample.castIndex}
                  onChange={(event) => setCastIndex(Number(event.currentTarget.value))}
                >
                  {rounds.map((round) => (
                    <option key={round.castIndex} value={round.castIndex}>
                      第 {round.castIndex + 1} 次 · {secondsText(round.start)}
                    </option>
                  ))}
                </select>
              ) : (
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-ink-2)' }}>
                  第 {sample.castIndex + 1} 次 · {secondsText(sample.start)}
                </span>
              )}
              {roundStatus ? <span className="detail-muted-inline">{roundStatus}</span> : null}
            </div>
            <div className="detail-round-kpis">
              {sample.dps === null ? null : (
                <Stat label={sample.kind === 'complete' ? '本轮 DPS' : '观察区间 DPS'} value={fmtF(displayDps(sample.dps, timeDisplay))} emphasis />
              )}
              <Stat label="技能内 DPH" value={fmtF(sample.dph)} sub={sample.dph === null ? '无主攻击命中' : '主攻击均值'} />
              <Stat label={sampleLabel} value={fmtBig(sample.damage)} emphasis={sample.dps === null} />
              {sample.tailDamage > 0 ? <Stat label="窗口外尾伤" value={fmtBig(sample.tailDamage)} /> : null}
            </div>
          </div>
        ) : null}

        {activeModels.length > 0 ? (
          <>
            <DamageShareBar models={activeModels} skillName={skill?.name ?? null} />
            <DamageSourceTable models={activeModels} damage={activeDamage} skillName={skill?.name ?? null} />
          </>
        ) : (
          <Muted>{effectiveScope === 'round' ? '本轮暂无伤害记录。' : '暂无伤害记录。'}</Muted>
        )}
      </div>

      {sample && sample.end > sample.start ? (
        <div className="detail-card">
          <div className="detail-card-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
              <span className="detail-card-title">输出与状态同步时间轨</span>
              {sampling ? <span className="sampling-badge is-rep">代表战斗</span> : null}
              <span className="detail-muted-inline">{roundStatus}</span>
            </div>
            {rounds.length > 1 ? (
              <select
                aria-label={`${detail.name}时间轨轮次`}
                className="ctl"
                style={{ width: 'auto', height: 24, fontSize: 11.5 }}
                value={sample.castIndex}
                onChange={(event) => setCastIndex(Number(event.currentTarget.value))}
              >
                {rounds.map((round) => (
                  <option key={round.castIndex} value={round.castIndex}>
                    第 {round.castIndex + 1} 次 · {secondsText(round.start)}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <SyncedRoundTimeline
            start={sample.start}
            end={sample.end}
            series={detail.series}
            buffs={sample.buffs}
            targetDebuffs={sample.targetDebuffs ?? []}
            accent={accent}
            timeDisplay={timeDisplay}
          />
        </div>
      ) : null}

      <div className="detail-card">
        <div className="detail-card-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
            <span className="detail-card-title">攻防面板</span>
            {sampling ? <span className="sampling-badge is-rep">代表战斗</span> : null}
          </div>
          {shown ? (
            <span className="detail-muted-inline">
              {start && shown !== start ? `开场 → ${columnLabel}` : columnLabel} · {Math.round(shown.final.tickRate)}fps
            </span>
          ) : null}
        </div>
        {shown ? (
          <PanelCompareCard
            panel={shown}
            startPanel={start}
            detail={detail}
            sample={sample}
            timeDisplay={timeDisplay}
          />
        ) : (
          <Muted>无面板快照（该干员未成功解析）</Muted>
        )}
      </div>

      {skill ? (
        <div className="detail-card">
          <div className="detail-card-head">
            <span className="detail-card-title">{skill.name}</span>
            <span className="detail-muted-inline">Rank {skill.rank} · {DMG_LABEL[skill.damageType] ?? skill.damageType}</span>
          </div>
          <KVGrid rows={[
            ['初始 / 消耗技力', `${skill.initSp} / ${skill.spCost}`],
            ...(skill.duration !== 0 ? [['持续', skill.duration < 0 ? '持续至结束' : secondsText(skill.duration)] as [string, string]] : []),
            ...(skill.atkPct ? [['攻击力', `${fmtSigned(skill.atkPct)}%`] as [string, string]] : []),
            ...(skill.atkScale !== 1 && skill.atkScale > 0 ? [['技能倍率', `${fmtF(skill.atkScale, 2)}×`] as [string, string]] : []),
            ...(skill.aspd ? [['攻速', fmtSigned(skill.aspd)] as [string, string]] : []),
            ...(skill.resPenFlat ? [['法穿', String(skill.resPenFlat)] as [string, string]] : []),
          ]} />
        </div>
      ) : null}

      <div className="detail-fold">
        <button
          type="button"
          className="detail-fold-toggle"
          aria-expanded={showBonuses}
          onClick={() => setShowBonuses((v) => !v)}
        >
          <span>{showBonuses ? '▾' : '▸'} 输出加成与计算说明</span>
          <span className="mono detail-fold-count">{mods.length} 条加成</span>
        </button>
        {showBonuses ? (
          <div style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', gap: '6px 16px', flexWrap: 'wrap', marginBottom: 8, fontSize: 12 }}>
              {detail.target ? (
                <span>
                  <Tag>目标初值</Tag> DEF {fmtInt(detail.target.def)} · RES {fmtInt(detail.target.res)} · 脆弱{' '}
                  {fmtF(detail.target.fragility.physical, 0)}/
                  {fmtF(detail.target.fragility.arts, 0)}/
                  {fmtF(detail.target.fragility.true, 0)}%
                </span>
              ) : null}
              {detail.battle ? (
                <span style={{ lineHeight: 1.7 }}>
                  <Tag>技能</Tag> 窗口 {detail.battle.skillWindows?.length ?? 0} · 释放{' '}
                  {detail.battle.skillCasts?.length ?? 0} 次
                  {detail.battle.ursusTemporaryStacks
                    ? ` · 乌萨斯临时层 ${detail.battle.ursusTemporaryStacks}`
                    : ''}
                  {Object.keys(detail.battle.covenantStacks ?? {}).length > 0 ? (
                    <>
                      {' · '}
                      <Tag>盟约层</Tag>
                      {Object.entries(detail.battle.covenantStacks).map(([id, n]) => `${id}×${n}`).join('，')}
                    </>
                  ) : null}
                </span>
              ) : null}
            </div>

            {mods.length > 0 ? (
              <ModifierGroups
                mods={mods}
                atkPctTotal={shown?.final.atkPctTotal ?? null}
                timeDisplay={timeDisplay}
              />
            ) : <Muted>无额外攻击方修饰。</Muted>}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DamageShareBar({
  models,
  skillName,
}: {
  models: readonly ModelBreakdown[];
  skillName: string | null;
}) {
  const rows = [...models]
    .filter((m) => m.share > 0)
    .sort((a, b) => b.damage - a.damage || (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0));
  if (!rows.length) return null;
  return (
    <div className="detail-share-wrap">
      <div className="detail-share-bar" role="img" aria-label="伤害来源占比">
        {rows.map((m, i) => (
          <span
            key={m.modelId}
            className="detail-share-seg"
            style={{
              width: `${Math.max(1.5, m.share * 100)}%`,
              background: seriesColor(i),
            }}
            title={`${sourceLabel(m.modelId, skillName)} ${(m.share * 100).toFixed(1)}%`}
          />
        ))}
      </div>
      <div className="detail-share-legend">
        {rows.slice(0, 5).map((m, i) => (
          <span key={m.modelId} className="detail-share-item">
            <span className="detail-share-dot" style={{ background: seriesColor(i) }} />
            <span>{sourceLabel(m.modelId, skillName)}</span>
            <span className="mono">{(m.share * 100).toFixed(1)}%</span>
          </span>
        ))}
      </div>
    </div>
  );
}

const SURVIVAL_MOD_KEYS = new Set([
  'defPct', 'defBaseMult', 'defFinalAdd', 'hpPct', 'hpAdd', 'hpBaseMult', 'hpFinalAdd', 'healPct',
]);

function buffRelevanceRank(item: SkillBuffCoverage): number {
  let rank = 0;
  // 动态波动（非 100% 覆盖）的增益最值得关注，排在最前。
  if (item.coverage < 0.999) rank -= 40;
  if (item.k === 'damageMult' || item.k === 'damageMultIndependent') rank -= 20;
  else if (item.k.startsWith('ignore') || item.k === 'penPct') rank -= 15;
  else if (item.k === 'atkPct' || item.k === 'atkAdd' || item.k === 'atkFinalAdd' || item.k === 'aspd') rank -= 10;
  else if (item.k === 'atkBaseMult') rank += 15;
  if (item.src.includes('cultivation') || item.src === 'self') rank += 25;
  return rank;
}

/** 本轮输出曲线 × 敌我状态同步时间轨：共享时间轴与悬停游标，直观看到 Buff/Debuff 开关与输出起伏的因果关系。 */
function SyncedRoundTimeline({
  start,
  end,
  series,
  buffs,
  targetDebuffs,
  accent,
  timeDisplay,
}: {
  start: number;
  end: number;
  series: readonly DpsBucket[] | undefined;
  buffs: readonly SkillBuffCoverage[];
  targetDebuffs: readonly SkillBuffCoverage[];
  accent: string;
  timeDisplay: TimeDisplay;
}) {
  const spanDuration = Math.max(1e-6, end - start);
  const offensiveBuffs = useMemo(
    () => buffs
      .filter((b) => !SURVIVAL_MOD_KEYS.has(b.k))
      .sort((a, b) => buffRelevanceRank(a) - buffRelevanceRank(b)),
    [buffs],
  );
  const sortedDebuffs = useMemo(
    () => [...targetDebuffs].sort((a, b) => (a.coverage < 0.999 ? -1 : 0) - (b.coverage < 0.999 ? -1 : 0)),
    [targetDebuffs],
  );
  const [expandChips, setExpandChips] = useState(false);
  const points = useMemo(() => {
    const raw = (series ?? []).filter((b) => b.end > start && b.start < end);
    if (!raw.length) return [];
    // 若桶数过多（如 20fps × 60s = 1200 帧），按等宽聚合到 <= 96 个点，既保留阶跃又渲染丝滑。
    const step = Math.max(1, Math.ceil(raw.length / 96));
    const out: { t: number; dps: number }[] = [];
    for (let i = 0; i < raw.length; i += step) {
      const slice = raw.slice(i, i + step);
      let dmg = 0;
      let dur = 0;
      for (const b of slice) {
        const bStart = Math.max(start, b.start);
        const bEnd = Math.min(end, b.end);
        const w = Math.max(0, bEnd - bStart);
        const fullW = Math.max(1e-6, b.end - b.start);
        dmg += b.damage * (w / fullW);
        dur += w;
      }
      const mid = (Math.max(start, slice[0]!.start) + Math.min(end, slice[slice.length - 1]!.end)) / 2;
      out.push({ t: mid, dps: dur > 0 ? displayDps(dmg / dur, timeDisplay) : 0 });
    }
    return out;
  }, [series, start, end, timeDisplay]);

  const peakPoint = useMemo(() => {
    let best: { t: number; dps: number } | null = null;
    for (const p of points) {
      if (!best || p.dps > best.dps) best = p;
    }
    return best;
  }, [points]);

  const [hoverT, setHoverT] = useState<number | null>(null);
  const cursorT = hoverT ?? peakPoint?.t ?? start;
  const cursorPct = Math.max(0, Math.min(100, ((cursorT - start) / spanDuration) * 100));

  const cursorDps = useMemo(() => {
    if (!points.length) return null;
    let nearest = points[0]!;
    let bestDist = Math.abs(nearest.t - cursorT);
    for (const p of points) {
      const dist = Math.abs(p.t - cursorT);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = p;
      }
    }
    return nearest.dps;
  }, [points, cursorT]);

  const activeAtCursor = (items: readonly SkillBuffCoverage[]) =>
    items.flatMap((item) => {
      const hit = item.spans.find((s) => cursorT >= s.start - 1e-4 && cursorT <= s.end + 1e-4);
      if (!hit) return [];
      const label = MOD_KEY_LABEL[item.k] ?? TARGET_DEBUFF_LABEL[item.k] ?? item.k;
      const val = formatEffectValue(item.k, hit.v, timeDisplay);
      return [{ id: `${item.src}|${item.k}`, text: `${modSourceLabel(item.src)} ${label}${val}` }];
    });

  const liveBuffs = useMemo(() => activeAtCursor(offensiveBuffs), [offensiveBuffs, cursorT, timeDisplay]);
  const liveDebuffs = useMemo(() => activeAtCursor(sortedDebuffs), [sortedDebuffs, cursorT, timeDisplay]);
  const allLiveChips = useMemo(
    () => [
      ...liveDebuffs.map((d) => ({ ...d, tone: 'debuff' as const })),
      ...liveBuffs.map((b) => ({ ...b, tone: 'buff' as const })),
    ],
    [liveBuffs, liveDebuffs],
  );
  const visibleChips = expandChips ? allLiveChips : allLiveChips.slice(0, 5);
  const hiddenChipCount = Math.max(0, allLiveChips.length - visibleChips.length);

  const maxDps = Math.max(1, ...points.map((p) => p.dps));
  const W = 520;
  const H = 82;
  const PAD_T = 8;
  const PAD_B = 6;
  const plotH = H - PAD_T - PAD_B;
  const xOf = (t: number) => ((Math.max(start, Math.min(end, t)) - start) / spanDuration) * W;
  const yOf = (dps: number) => PAD_T + plotH * (1 - Math.max(0, dps) / maxDps);

  const linePath = points.length
    ? points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(p.t).toFixed(1)} ${yOf(p.dps).toFixed(1)}`).join(' ')
    : '';
  const areaPath = points.length
    ? `${linePath} L ${xOf(points[points.length - 1]!.t).toFixed(1)} ${(H - PAD_B).toFixed(1)} L ${xOf(points[0]!.t).toFixed(1)} ${(H - PAD_B).toFixed(1)} Z`
    : '';

  const updateCursorFromClientX = (clientX: number, rect: DOMRect) => {
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setHoverT(start + ratio * spanDuration);
  };

  const renderTrackGroup = (title: string, items: readonly SkillBuffCoverage[], tone: 'buff' | 'debuff') => (
    <div className="sync-group">
      <div className="sync-group-title">
        <span className={`sync-group-dot is-${tone}`} />
        <span>{title}</span>
        <span className="mono">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <div className="sync-empty">{tone === 'buff' ? '本轮无额外我方增益' : '本轮无敌方减益生效'}</div>
      ) : (
        <div className="sync-rows">
          {items.map(({ src, k, coverage, spans }) => {
            const label = MOD_KEY_LABEL[k] ?? TARGET_DEBUFF_LABEL[k] ?? k;
            const values = spans.map(({ v }) => v);
            const low = Math.min(...values);
            const high = Math.max(...values);
            const valText = low === high
              ? formatEffectValue(k, low, timeDisplay)
              : `${formatEffectValue(k, low, timeDisplay)}~${formatEffectValue(k, high, timeDisplay)}`;
            return (
              <div key={`${src}|${k}`} className="sync-row">
                <div className="sync-row-label" title={`${modSourceLabel(src)} · ${label} ${valText}`}>
                  <span className="sync-row-src">{modSourceLabel(src)}</span>
                  <span className="sync-row-eff">{label} {valText}</span>
                </div>
                <div
                  className="sync-track"
                  onMouseMove={(e) => updateCursorFromClientX(e.clientX, e.currentTarget.getBoundingClientRect())}
                  onMouseLeave={() => setHoverT(null)}
                  onClick={(e) => updateCursorFromClientX(e.clientX, e.currentTarget.getBoundingClientRect())}
                >
                  {spans.map((s, idx) => {
                    const left = Math.max(0, Math.min(100, ((s.start - start) / spanDuration) * 100));
                    const width = Math.max(0.8, Math.min(100 - left, ((s.end - s.start) / spanDuration) * 100));
                    return (
                      <span
                        key={idx}
                        className={`sync-span is-${tone}`}
                        style={{ left: `${left}%`, width: `${width}%` }}
                      />
                    );
                  })}
                  <span className="sync-cursor-line" style={{ left: `${cursorPct}%` }} />
                </div>
                <span className="sync-row-pct mono">{(coverage * 100).toFixed(0)}%</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="synced-timeline">
      <div className="sync-readout">
        <span className="mono sync-readout-time">
          {hoverT === null ? '峰值' : '时刻'} {timeNumber(cursorT, timeDisplay)}s
        </span>
        {cursorDps !== null ? (
          <span className="mono sync-readout-dps">瞬时 DPS {fmtF(cursorDps)}</span>
        ) : null}
        <div className="sync-readout-chips">
          {visibleChips.map((c) => (
            <span key={c.id} className={`sync-chip is-${c.tone}`} title={c.text}>{c.text}</span>
          ))}
          {hiddenChipCount > 0 ? (
            <button
              type="button"
              className="sync-chip sync-chip-toggle"
              onClick={() => setExpandChips(true)}
            >
              +{hiddenChipCount} 展开
            </button>
          ) : expandChips && allLiveChips.length > 5 ? (
            <button
              type="button"
              className="sync-chip sync-chip-toggle"
              onClick={() => setExpandChips(false)}
            >
              收起
            </button>
          ) : null}
        </div>
      </div>

      {points.length > 0 ? (
        <div className="sync-row is-curve">
          <div className="sync-row-label">
            <span className="sync-row-src">本轮输出</span>
            <span className="sync-row-eff mono">峰 {fmtBig(maxDps)}</span>
          </div>
          <div
            className="sync-curve-box"
            onMouseMove={(e) => updateCursorFromClientX(e.clientX, e.currentTarget.getBoundingClientRect())}
            onMouseLeave={() => setHoverT(null)}
            onClick={(e) => updateCursorFromClientX(e.clientX, e.currentTarget.getBoundingClientRect())}
          >
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="sync-curve-svg" aria-label="本轮输出曲线">
              <line x1="0" y1={PAD_T + plotH * 0.5} x2={W} y2={PAD_T + plotH * 0.5} stroke="var(--c-line)" strokeDasharray="3 4" strokeWidth="1" />
              <path d={areaPath} fill={accent} fillOpacity="0.16" />
              <path d={linePath} fill="none" stroke={accent} strokeWidth="2" vectorEffect="non-scaling-stroke" />
              <line
                x1={(cursorPct / 100) * W}
                y1={0}
                x2={(cursorPct / 100) * W}
                y2={H}
                stroke="var(--c-accent)"
                strokeDasharray="3 3"
                strokeWidth="1.2"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            <div className="sync-axis-ticks mono">
              <span>{timeNumber(start, timeDisplay)}s</span>
              <span>{timeNumber((start + end) / 2, timeDisplay)}s</span>
              <span>{timeNumber(end, timeDisplay)}s</span>
            </div>
          </div>
          <span className="sync-row-pct">DPS</span>
        </div>
      ) : null}

      {renderTrackGroup('我方输出增益', offensiveBuffs, 'buff')}
      {renderTrackGroup('敌方减益', sortedDebuffs, 'debuff')}
    </div>
  );
}

/** 用实际模拟帧换算秒数。 */
function intervalText(panel: PanelSnapshot['final'], mode: TimeDisplay): string {
  const { intervalFrames, tickRate } = panel;
  if (intervalFrames === null) return '—';
  return `${timeNumber(intervalFrames / tickRate, mode)}s / ${intervalFrames}帧`;
}

/** 双列底边线攻防面板：去掉嵌套卡片框与进度条，同屏集中呈现面板演进、循环命中与目标防抗。 */
function PanelCompareCard({
  panel,
  startPanel,
  detail,
  sample,
  timeDisplay,
}: {
  panel: PanelSnapshot;
  startPanel: PanelSnapshot | null;
  detail: MemberDetail;
  sample: MemberDetail['observedSkillRounds'][number] | undefined;
  timeDisplay: TimeDisplay;
}) {
  const fin = panel.final;
  const base = panel.base ?? startPanel?.base ?? null;
  const startFin = startPanel && panel !== startPanel ? startPanel.final : null;
  const secondsText = (s: number) => `${timeNumber(s, timeDisplay)}s`;

  type StatCell = {
    label: string;
    value: string;
    sub?: string;
    delta?: string;
    accent?: boolean;
  };

  // 1. 局内攻击力
  const atkStart = startFin?.atk;
  const atkChanged = atkStart !== undefined && Math.abs(fin.atk - atkStart) >= 0.5;
  const atkSubParts: string[] = [];
  if (base) atkSubParts.push(`白值 ${fmtInt(base.atk)}`);
  if (atkChanged) atkSubParts.push(`开场 ${fmtInt(atkStart)}`);
  else if (fin.atkPctTotal !== 0) atkSubParts.push(`攻击力 ${fmtSigned(fin.atkPctTotal)}%`);

  // 2. 攻击间隔
  const startInt = startFin ? intervalText(startFin, timeDisplay) : undefined;
  const curInt = intervalText(fin, timeDisplay);
  const intChanged = startInt !== undefined && startInt !== curInt;
  const intSubParts: string[] = [];
  if (base) intSubParts.push(`基础 ${secondsText(base.interval)}`);
  if (intChanged) intSubParts.push(`开场 ${startInt}`);
  else intSubParts.push(`逻辑帧率 ${Math.round(fin.tickRate)} 帧/秒`);

  // 3. 局内攻速
  const aspdStart = startFin?.aspd;
  const aspdChanged = aspdStart !== undefined && Math.abs(fin.aspd - aspdStart) >= 0.1;
  const aspdSub = aspdChanged
    ? `基础 100 · 开场 ${fmtF(aspdStart)}`
    : '基础 100';

  // 4. 伤害倍率 / 暴击
  const multChanged = startFin != null && Math.abs(fin.damageMult - startFin.damageMult) >= 0.001;
  const multSubParts: string[] = [];
  if (multChanged) multSubParts.push(`开场 ${fmtF(startFin!.damageMult, 3)}×`);
  if (fin.critRate > 0) {
    multSubParts.push(
      fin.critDmg > 0
        ? `暴击 ${fmtF(fin.critRate, 1)}% / 暴伤 ${fmtF(fin.critDmg, 0)}%`
        : `暴击 ${fmtF(fin.critRate, 1)}%`,
    );
  }
  if (!multSubParts.length) multSubParts.push('无额外暴击乘区');

  // 5. 穿透 / 无视防抗
  const penParts = [
    fin.ignoreDefPct > 0 ? `无视 ${fmtF(fin.ignoreDefPct, 0)}%` : null,
    fin.penPhys > 0 ? `物穿 ${fmtInt(fin.penPhys)}` : null,
    fin.penArts > 0 ? `法穿 ${fmtInt(fin.penArts)}` : null,
  ].filter((x): x is string => x !== null);

  // 6. 技能循环
  const castCount = detail.battle?.skillCasts?.length ?? 0;
  const covText = `${(detail.metrics.coverage * 100).toFixed(1)}%`;
  const periodText = detail.metrics.period > 0 && Number.isFinite(detail.metrics.period)
    ? secondsText(detail.metrics.period)
    : '—';
  const combatDurText = detail.battle ? secondsText(detail.battle.combatDuration) : '—';

  // 7. 整场 / 本轮命中
  const battleHits = detail.battleByModel.reduce((s, m) => s + m.hits, 0);
  const roundHits = sample ? sample.byModel.reduce((s, m) => s + m.hits, 0) : null;
  const hitsVal = roundHits !== null
    ? `整场 ${fmtHits(battleHits)} · 本轮 ${fmtHits(roundHits)} 段`
    : `整场 ${fmtHits(battleHits)} 段`;
  const hitsSub = sample?.dph != null
    ? `本轮主攻 DPH ${fmtF(sample.dph)}`
    : '含概率期望折算';

  // 8. 目标防御 / 法抗初值
  const target = detail.target;
  const frag = target?.fragility;
  const hasFrag = frag != null && (frag.physical !== 0 || frag.arts !== 0 || frag.true !== 0);
  const targetSub = !target
    ? '无目标快照'
    : hasFrag
      ? `初始脆弱 物${fmtF(frag!.physical, 0)}% · 法${fmtF(frag!.arts, 0)}% · 真${fmtF(frag!.true, 0)}%`
      : '无初始脆弱（动态减益见上方时间轨）';

  const cells: StatCell[] = [
    {
      label: '局内攻击力',
      value: fmtInt(fin.atk),
      sub: atkSubParts.join(' · ') || undefined,
      delta: atkChanged && atkStart! > 0
        ? `${fin.atk >= atkStart! ? '+' : ''}${(((fin.atk - atkStart!) / atkStart!) * 100).toFixed(1)}%`
        : undefined,
      accent: atkChanged,
    },
    {
      label: '攻击间隔',
      value: curInt,
      sub: intSubParts.join(' · '),
      accent: intChanged,
    },
    {
      label: '局内攻速',
      value: fmtF(fin.aspd),
      sub: aspdSub,
      delta: aspdChanged
        ? `${fin.aspd >= aspdStart! ? '+' : ''}${(fin.aspd - aspdStart!).toFixed(1)}`
        : undefined,
      accent: aspdChanged,
    },
    {
      label: '伤害倍率 / 暴击',
      value: `${fmtF(fin.damageMult, 3)}×`,
      sub: multSubParts.join(' · '),
      accent: multChanged,
    },
    {
      label: '穿透 / 无视防抗',
      value: penParts.length ? penParts.join(' · ') : '—',
      sub: penParts.length ? '攻击侧穿防与无视防抗' : '无攻击侧穿透',
    },
    {
      label: '技能循环',
      value: detail.battle ? `释放 ${castCount} 次 · 覆盖 ${covText}` : '—',
      sub: `周期 ${periodText} · 实战 ${combatDurText}`,
    },
    {
      label: '命中段数',
      value: hitsVal,
      sub: hitsSub,
    },
    {
      label: '目标防御 / 法抗',
      value: target ? `${fmtInt(target.def)} / ${fmtInt(target.res)}` : '—',
      sub: targetSub,
    },
  ];

  return (
    <div className="panel-kpi-grid">
      {cells.map((c) => (
        <div key={c.label} className="panel-kpi-cell">
          <div className="panel-kpi-head">
            <span className="panel-kpi-label">{c.label}</span>
            {c.delta ? <span className="panel-compare-delta mono">{c.delta}</span> : null}
          </div>
          <div className={`panel-kpi-val mono${c.accent ? ' is-accent' : ''}`}>{c.value}</div>
          {c.sub ? <div className="panel-kpi-sub mono">{c.sub}</div> : null}
        </div>
      ))}
    </div>
  );
}

/** modelId → 统一中文描述；技能类带上当前技能名。 */
export function sourceLabel(modelId: string, skillName: string | null): string {
  return describeModel(modelId, skillName);
}

/** 按当前技能样本的伤害排序。 */
function DamageSourceTable({
  models,
  damage,
  skillName,
}: {
  models: readonly ModelBreakdown[];
  damage: number;
  skillName: string | null;
}) {
  const rows = [...models].sort(
    (a, b) => b.damage - a.damage || (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0),
  );
  const hitsTotal = models.reduce((s, m) => s + m.hits, 0);
  const headCells = [
    ['来源', 'left', undefined],
    ['伤害', 'right', undefined],
    ['命中段数', 'right', '含概率触发折算的期望命中段数'],
    ['占比', 'left', undefined],
  ] as const;
  return (
    <div style={{ border: '1px solid var(--c-line)', borderRadius: 6, overflowX: 'auto' }}>
      <table style={{ width: '100%', minWidth: 440, borderCollapse: 'collapse', fontSize: 12 }} className="mono">
        <thead>
          <tr style={{ background: 'var(--surface)' }}>
            {headCells.map(([h, align, tip]) => (
              <th
                key={h}
                title={tip}
                style={{
                  textAlign: align,
                  padding: '6px 10px',
                  fontWeight: 600,
                  fontSize: 11,
                  color: 'var(--c-ink-3)',
                  whiteSpace: 'nowrap',
                  fontFamily: 'var(--font)',
                  cursor: tip ? 'help' : undefined,
                }}
              >
                {h}
                {tip ? <span style={{ marginLeft: 3, opacity: 0.65 }}>?</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((m, idx) => (
            <tr key={m.modelId} style={{ borderTop: '1px solid var(--c-line)' }}>
              <td title={m.modelId} style={{ padding: '5px 10px', fontFamily: 'var(--font)', fontWeight: 500 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="detail-share-dot" style={{ background: seriesColor(idx) }} />
                  <span>{sourceLabel(m.modelId, skillName)}</span>
                </span>
              </td>
              <td style={right}>{fmtInt(m.damage)}</td>
              <td style={right}>{fmtHits(m.hits)}</td>
              <td style={{ padding: '5px 10px', whiteSpace: 'nowrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: 'var(--c-ink-2)', fontVariantNumeric: 'tabular-nums', minWidth: 36 }}>
                    {(m.share * 100).toFixed(1)}%
                  </span>
                  <span
                    style={{
                      width: 56,
                      height: 4,
                      borderRadius: 2,
                      background: 'var(--c-line-soft)',
                      overflow: 'hidden',
                      flexShrink: 0,
                    }}
                  >
                    <span
                      style={{
                        display: 'block',
                        height: '100%',
                        width: `${Math.max(0, Math.min(100, m.share * 100))}%`,
                        background: 'var(--c-accent)',
                        borderRadius: 2,
                      }}
                    />
                  </span>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr style={{ borderTop: '1px solid var(--c-line)', background: 'var(--surface)' }}>
            <td style={{ padding: '6px 10px', fontWeight: 600, color: 'var(--c-ink)', fontFamily: 'var(--font)' }}>
              合计
            </td>
            <td style={right}>{fmtInt(damage)}</td>
            <td style={right}>{fmtHits(hitsTotal)}</td>
            <td style={{ padding: '6px 10px', color: 'var(--c-ink-3)', whiteSpace: 'nowrap' }}>{damage > 0 ? '100.0%' : '—'}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** 目标侧减益 key → 中文标签。 */
const TARGET_DEBUFF_LABEL: Record<string, string> = {
  defShred: '减防%',
  defShredFlat: '减防',
  resShred: '减法抗%',
  resShredFlat: '减法抗',
  defScale: '防御倍率',
  resScale: '法抗倍率',
  fragility: '脆弱',
  physicalFragility: '物理脆弱',
  artsFragility: '法术脆弱',
  elementFragility: '元素脆弱',
  damageScale: '易伤倍率',
  physicalDamageScale: '物理易伤',
  artsDamageScale: '法术易伤',
  elementDamageScale: '元素易伤',
  trueDamageScale: '真伤易伤',
  artsFlatDamage: '法术附伤',
};

const TARGET_MULT_KEYS = new Set([
  'defScale', 'resScale', 'damageScale', 'physicalDamageScale', 'artsDamageScale', 'elementDamageScale', 'trueDamageScale',
]);
const TARGET_PCT_KEYS = new Set([
  'defShred', 'resShred', 'fragility', 'physicalFragility', 'artsFragility', 'elementFragility',
]);
const TARGET_MINUS_KEYS = new Set(['defShred', 'defShredFlat', 'resShred', 'resShredFlat']);

function formatEffectValue(k: string, v: number, timeDisplay: TimeDisplay): string {
  if (TARGET_MULT_KEYS.has(k)) return `×${v.toFixed(2)}`;
  if (TARGET_MINUS_KEYS.has(k)) {
    const abs = Math.abs(v);
    const num = Number.isInteger(abs) ? `${abs}` : abs.toFixed(1);
    return `-${num}${TARGET_PCT_KEYS.has(k) ? '%' : ''}`;
  }
  if (TARGET_PCT_KEYS.has(k)) return `${fmtSigned(v)}%`;
  return modValueText(k, MULT_KEYS.has(k), v, timeDisplay);
}

/** 修饰符 key → 中文标签。 */
const MOD_KEY_LABEL: Record<string, string> = {
  atkPct: '攻击力%',
  atkBaseMult: '战前攻击乘算',
  atkAdd: '攻击加算',
  atkFinalAdd: '最终加攻',
  aspd: '攻速',
  intervalAdd: '攻击间隔',
  intervalMult: '间隔乘算',
  damageMult: '伤害乘区',
  damageMultIndependent: '独立伤害乘区',
  penPct: '穿透%',
  ignoreDefPct: '无视防御/法抗%',
  ignoreResPct: '无视法术抗性%',
  ignoreDefFlat: '无视防御',
  ignoreResFlat: '无视法术抗性',
  critRate: '暴击率',
  critDmg: '暴击伤害',
  defPct: '防御力%',
  defBaseMult: '战前防御乘算',
  defFinalAdd: '最终加防',
  hpPct: '生命上限%',
  hpAdd: '生命上限加算',
  hpBaseMult: '战前生命乘算',
  hpFinalAdd: '生命上限最终加算',
  healPct: '治疗量%',
};

const MULT_KEYS = new Set(['damageMult', 'damageMultIndependent', 'intervalMult', 'atkBaseMult', 'defBaseMult', 'hpBaseMult']);
/** 百分比型 key（值按 % 显示）；固定点数（*Flat）不得放进来，否则会误加 %。 */
const PCT_KEYS = new Set([
  'atkPct',
  'penPct',
  'ignoreDefPct',
  'ignoreResPct',
  'critRate',
  'critDmg',
  'defPct',
  'hpPct',
  'healPct',
]);

/** buff 来源 → 统一中文描述；未知来源由描述层显式标出。 */
function modSourceLabel(src: string): string {
  return describeSource(src);
}

/** 单个修饰符值的显示单位：乘区 ×N、间隔 -0.60s、其余带符号。 */
function modValueText(k: string, mult: boolean, v: number, timeDisplay: TimeDisplay): string {
  if (mult) return `×${v.toFixed(2)}`;
  if (k === 'intervalAdd') return `${v >= 0 ? '+' : ''}${timeNumber(v, timeDisplay)}s`;
  if (PCT_KEYS.has(k)) return `${fmtSigned(v)}%`;
  if (k === 'aspd') return fmtSigned(v);
  // 攻击力加算。
  const s = Number.isInteger(v) ? `${v}` : v.toFixed(1);
  return v >= 0 ? `+${s}` : s;
}

/** 分组头部的合计：乘区 ×N、其余带符号加总。 */
function modTotalText(k: string, mult: boolean, v: number, timeDisplay: TimeDisplay): string {
  if (mult) return `×${v.toFixed(3)}`;
  if (k === 'intervalAdd') return modValueText(k, false, v, timeDisplay);
  return `${fmtSigned(v)}${PCT_KEYS.has(k) ? '%' : ''}`;
}

/** 按 k 分组合计并列出各来源；用于对齐 final.atkPctTotal 等总数。 */
function ModifierGroups({
  mods,
  atkPctTotal,
  timeDisplay,
}: {
  mods: readonly { k: string; v: number; src: string }[];
  atkPctTotal: number | null;
  timeDisplay: TimeDisplay;
}) {
  // 分组：保留首次出现顺序。
  // 乘区：多条之间是连乘，绝不能求和。
  // 6 个狙击镜按 +1.3 求和会显示成 7.8，而引擎里实际是 1.3^6 = 4.83。
  // damageMult 也在内 —— 本项目 DEFAULT_FORMULA.damageBucket === 'multiplicative'。
  const groups = new Map<string, { mult: boolean; value: number; items: { v: number; src: string }[] }>();
  for (const m of mods) {
    const mult = MULT_KEYS.has(m.k);
    const g = groups.get(m.k) ?? { mult, value: mult ? 1 : 0, items: [] };
    g.value = mult ? g.value * m.v : g.value + m.v;
    g.items.push({ v: m.v, src: m.src });
    groups.set(m.k, g);
  }
  const entries = [...groups.entries()];
  const totalItems = mods.length;

  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 11.5, color: 'var(--c-ink-3)', marginBottom: 4 }}>
        输出加成 <span className="mono">{totalItems}</span> 条
      </div>
      <div style={{ display: 'grid', gap: 4 }}>
        {entries.map(([k, g]) => {
          // 攻击力% 的总和必须能对上面板的 atkPctTotal；能对上就打个 ✓
          const checksAtk = k === 'atkPct' && atkPctTotal != null && Math.abs(g.value - atkPctTotal) < 0.5;
          return (
            <div
              key={k}
              style={{
                display: 'grid',
                gridTemplateColumns: '112px 1fr',
                gap: 8,
                alignItems: 'baseline',
                padding: '4px 8px',
                borderRadius: 5,
                background: 'var(--surface)',
                border: checksAtk ? '1px solid var(--c-ok-soft)' : '1px solid var(--c-line-soft)',
              }}
            >
              <span
                title={`k = ${k}`}
                style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--c-ink)' }}
              >
                {MOD_KEY_LABEL[k] ?? k}
                <span className="mono" style={{ marginLeft: 6, color: 'var(--c-accent)' }}>
                  {modTotalText(k, g.mult, g.value, timeDisplay)}
                </span>
                {checksAtk ? (
                  <span title="与面板攻击力%一致" style={{ color: 'var(--c-ok)', marginLeft: 4, fontSize: 10 }}>
                    ✓
                  </span>
                ) : null}
              </span>
              <span style={{ fontSize: 11, color: 'var(--c-ink-3)', lineHeight: 1.6, wordBreak: 'break-word' }}>
                {g.items.map((it, i) => {
                  const label = modSourceLabel(it.src);
                  return (
                    <span key={i} title={`src = ${it.src}`}>
                      {i > 0 ? ' · ' : ''}
                      {label ?? it.src}{' '}
                      <span className="mono" style={{ color: 'var(--c-ink-2)' }}>
                        {modValueText(k, g.mult, it.v, timeDisplay)}
                      </span>
                    </span>
                  );
                })}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 带符号的数值，整数不带小数，其余保留 2 位 */
function fmtSigned(v: number): string {
  const s = Number.isInteger(v) ? `${v}` : v.toFixed(2);
  return v >= 0 ? `+${s}` : s;
}

const right: React.CSSProperties = {
  padding: '5px 10px',
  textAlign: 'right',
  fontFamily: 'var(--mono)',
  fontVariantNumeric: 'tabular-nums',
};

function KVGrid({ rows }: { rows: [string, string][] }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 18px', fontSize: 12 }}>
      {rows.map(([k, v]) => (
        <span key={k}>
          <span style={{ color: 'var(--c-ink-3)' }}>{k} </span>
          <span className="mono">{v}</span>
        </span>
      ))}
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  emphasis,
}: {
  label: string;
  value: string;
  sub?: string;
  emphasis?: boolean;
}) {
  return (
    <div>
      <div style={{ fontSize: 11, color: emphasis ? 'var(--c-accent)' : 'var(--c-ink-3)', fontWeight: emphasis ? 600 : 400 }}>
        {label}
      </div>
      <div
        className="mono"
        style={{ fontSize: emphasis ? 18 : 15, fontWeight: 600, color: emphasis ? 'var(--c-accent)' : undefined }}
      >
        {value}
      </div>
      {sub ? (
        <div
          style={{
            fontSize: 10,
            color: 'var(--c-ink-3)',
            marginTop: 1,
            maxWidth: 200,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={sub}
        >
          {sub}
        </div>
      ) : null}
    </div>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 12, color: 'var(--c-ink-3)' }}>{children}</div>;
}

function Tag({ children }: { children: React.ReactNode }) {
  return (
    <span
      style={{
        fontSize: 10.5,
        fontWeight: 600,
        color: 'var(--c-ink-3)',
        background: 'var(--surface-raised)',
        padding: '1px 6px',
        borderRadius: 4,
        marginRight: 4,
      }}
    >
      {children}
    </span>
  );
}

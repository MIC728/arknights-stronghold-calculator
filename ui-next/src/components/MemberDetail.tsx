import { useState } from 'react';
import type { MemberDetail, PanelSnapshot } from '../api/engine.ts';
import type { ModelBreakdown, SkillBuffCoverage } from '../../../src/domain/report.ts';
import { describeModel, describeSource } from '../../../src/data/source-labels.ts';
import { displayDps, timeNumber } from '../time-display.ts';
import type { TimeDisplay } from '../time-display.ts';

/** 稳定的颜色分配：按成员在结果里的索引取色，slotId 变动不影响同位置的色相。 */
export const MEMBER_COLORS = [
  '#2f6fed',
  '#e8833a',
  '#2aa876',
  '#9b5de5',
  '#d6457a',
  '#0e9aa7',
  '#c99a06',
  '#5a7fb5',
  '#8b5a2b',
  '#3f7d3f',
];
export const colorForIndex = (i: number): string => MEMBER_COLORS[i % MEMBER_COLORS.length]!;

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
 * 分干员行的展开明细。4 块：面板 / 技能 / 伤害来源 / 口径与告警。
 * 用细线分隔 + 小字号双列，不做大卡片。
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
  const rounds = detail.observedSkillRounds;
  const sample = rounds.find((round) => round.castIndex === castIndex) ?? rounds[0];
  const start = detail.panelAtStart;
  const skill = detail.skill;
  const shown = sample?.panel ?? start;
  const secondsText = (seconds: number) => `${timeNumber(seconds, timeDisplay)}s`;
  const columnLabel = sample?.panel ? `开技 ${secondsText(sample.panel.at)}` : '开场';
  const mods = (shown?.modifiers ?? []).filter(({ k }) => Object.hasOwn(MOD_KEY_LABEL, k));
  const sampleLabel = sample?.dps === null ? '单次触发总伤' : '区间总伤';

  return (
    <div
      style={{
        padding: '4px 16px 16px 34px',
        background: '#fcfdfe',
        borderLeft: `3px solid ${accent}`,
        display: 'grid',
        gap: 14,
      }}
    >
      <Block title="逐轮技能">
        {sample ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              {rounds.length > 1 ? (
                <select aria-label={`${detail.name}技能轮次`} className="ctl" style={{ width: 'auto' }}
                  value={sample.castIndex} onChange={(event) => setCastIndex(Number(event.currentTarget.value))}>
                  {rounds.map((round) => (
                    <option key={round.castIndex} value={round.castIndex}>
                      第 {round.castIndex + 1} 次 · {secondsText(round.start)}
                    </option>
                  ))}
                </select>
              ) : <span>第 {sample.castIndex + 1} 次</span>}
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--c-ink-3)' }}>
                {sample.start === sample.end ? secondsText(sample.start)
                  : `${secondsText(sample.start)}–${secondsText(sample.end)}`}
                {sample.endedByClear ? ' · 击破' : sample.kind === 'partial' ? ' · 未完成' : sample.kind === 'sustained' ? ' · 持续观察' : ''}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 8 }}>
              {sample.dps === null ? null : (
                <Stat label={sample.kind === 'complete' ? '本轮 DPS' : '观察区间 DPS'} value={fmtF(displayDps(sample.dps, timeDisplay))} emphasis />
              )}
              <Stat label="技能内 DPH" value={fmtF(sample.dph)} sub={sample.dph === null ? '区间内无主攻击命中' : '主攻击单次命中均值'} />
              <Stat label={sampleLabel} value={fmtBig(sample.damage)} emphasis={sample.dps === null}
                sub={sample.dps === null ? undefined : '按命中时间统计，含开技前出手、区间内落地的伤害'} />
              {sample.tailDamage > 0 ? <Stat label="窗口外尾伤" value={fmtBig(sample.tailDamage)} /> : null}
            </div>
            {sample.byModel.length > 0 && <DamageSourceTable models={sample.byModel} damage={sample.damage}
              skillName={skill?.name ?? null} />}
          </>
        ) : <Muted>本场实战未开技。</Muted>}
      </Block>

      {detail.battleByModel.length > 0 ? (
        <details>
          <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--c-ink-2)', marginBottom: 6 }}>实战整场伤害来源</summary>
          <DamageSourceTable models={detail.battleByModel} damage={detail.metrics.battleDamage} skillName={skill?.name ?? null} />
        </details>
      ) : null}

      <Block title="输出面板">
        {shown ? (
          <PanelTable panel={shown} startPanel={start} columnLabel={columnLabel} timeDisplay={timeDisplay} />
        ) : (
          <Muted>无面板快照（该干员未成功解析）</Muted>
        )}
      </Block>

      {skill && (
        <Block title={skill.name} hint={`Rank ${skill.rank} · ${DMG_LABEL[skill.damageType] ?? skill.damageType}`}>
          <KVGrid rows={[
            ['初始 / 消耗技力', `${skill.initSp} / ${skill.spCost}`],
            ...(skill.duration !== 0 ? [['持续', skill.duration < 0 ? '持续至结束' : secondsText(skill.duration)] as [string, string]] : []),
            ...(skill.atkPct ? [['攻击力', `${fmtSigned(skill.atkPct)}%`] as [string, string]] : []),
            ...(skill.atkScale !== 1 && skill.atkScale > 0 ? [['技能倍率', `${fmtF(skill.atkScale, 2)}×`] as [string, string]] : []),
            ...(skill.aspd ? [['攻速', fmtSigned(skill.aspd)] as [string, string]] : []),
            ...(skill.resPenFlat ? [['法穿', String(skill.resPenFlat)] as [string, string]] : []),
          ]} />
        </Block>
      )}

      <details>
        <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--c-ink-2)', marginBottom: 6 }}>输出加成与计算说明</summary>
        <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', marginBottom: 8, fontSize: 12 }}>
          {detail.target ? (
            <span>
              <Tag>目标</Tag> DEF {fmtInt(detail.target.def)} · RES {fmtInt(detail.target.res)} · 脆弱{' '}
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
        ) : null}

        {(detail.warnings.length > 0 || (start?.warnings.length ?? 0) > 0) ? (
          <div
            style={{
              padding: '8px 10px',
              background: 'var(--c-warn-soft)',
              border: '1px solid #6b5038',
              borderRadius: 6,
              display: 'grid',
              gap: 3,
            }}
          >
            {[...new Set([...detail.warnings, ...(start?.warnings ?? [])])].map((w, i) => (
              <div key={i} style={{ fontSize: 11.5, color: '#8a5a1f', lineHeight: 1.5 }}>
                · {w}
              </div>
            ))}
          </div>
        ) : (
          <Muted>无告警。</Muted>
        )}
      </details>
      {sample && sample.end > sample.start ? (
        <Block title="本轮 Buff 覆盖" hint="攻击方修饰">
          <RoundBuffTable buffs={sample.buffs} timeDisplay={timeDisplay} />
        </Block>
      ) : null}
    </div>
  );
}

function RoundBuffTable({ buffs, timeDisplay }: { buffs: readonly SkillBuffCoverage[]; timeDisplay: TimeDisplay }) {
  if (!buffs.length) return <Muted>这段时间没有生效的攻击方修饰。</Muted>;
  return (
    <div style={{ overflowX: 'auto' }} data-mobile-scroll>
      <table style={{ borderCollapse: 'collapse', width: 'auto', maxWidth: '100%', fontSize: 11.5 }}>
        <thead>
          <tr style={{ color: 'var(--c-ink-3)' }}>
            <th style={thLeft}>来源</th>
            <th style={thLeft}>效果</th>
            <th style={{ ...thRight, whiteSpace: 'nowrap' }}>覆盖率</th>
          </tr>
        </thead>
        <tbody>
          {buffs.map(({ src, k, coverage, spans }) => {
            const valueText = (value: number) => modValueText(k, MULT_KEYS.has(k), value, timeDisplay);
            const label = MOD_KEY_LABEL[k] ?? k;
            const values = spans.map(({ v }) => v);
            const low = Math.min(...values);
            const high = Math.max(...values);
            return (
              <tr key={JSON.stringify([src, k])} style={{ borderTop: '1px solid var(--c-line)' }}>
                <td style={{ padding: '5px 12px 5px 0', overflowWrap: 'anywhere' }}>{modSourceLabel(src)}</td>
                <td style={{ padding: '5px 12px 5px 0', overflowWrap: 'anywhere' }}>
                  {label}{' '}
                  <span className="mono">{low === high ? valueText(low) : `${valueText(low)} 至 ${valueText(high)}`}</span>
                </td>
                <td style={{ ...rightCell, whiteSpace: 'nowrap' }} className="mono">{(coverage * 100).toFixed(1)}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 用实际模拟帧换算秒数。 */
function intervalText(panel: PanelSnapshot['final'], mode: TimeDisplay): string {
  const { intervalFrames, tickRate } = panel;
  if (intervalFrames === null) return '—';
  return `${timeNumber(intervalFrames / tickRate, mode)}s / ${intervalFrames}帧`;
}

function PanelTable({
  panel,
  startPanel,
  columnLabel,
  timeDisplay,
}: {
  panel: PanelSnapshot;
  startPanel: PanelSnapshot | null;
  columnLabel: string;
  timeDisplay: TimeDisplay;
}) {
  const fin = panel.final;
  const startFin = startPanel && panel !== startPanel ? startPanel.final : null;
  const fps = Math.round(fin.tickRate);

  const startInterval = startFin ? intervalText(startFin, timeDisplay) : null;
  const targetInterval = intervalText(fin, timeDisplay);

  // 每行：label + 基础字符串（可选）+ 目标（技能中 / 常态）字符串
  type Row = { label: string; base?: string; value: string; strong?: boolean };
  const rows: Row[] = [
    { label: '攻击力', base: startFin ? fmtInt(startFin.atk) : undefined, value: fmtInt(fin.atk) },
    {
      label: '攻击间隔',
      base: startInterval ?? undefined,
      value: targetInterval,
      strong: true,
    },
  ];
  if (fin.aspd !== 100 || (startFin && startFin.aspd !== 100)) {
    rows.push({ label: '攻速', base: startFin ? fmtF(startFin.aspd) : undefined, value: fmtF(fin.aspd) });
  }
  if (fin.damageMult !== 1 || (startFin && startFin.damageMult !== 1)) {
    rows.push({ label: '伤害倍率', base: startFin ? `${fmtF(startFin.damageMult, 3)}×` : undefined,
      value: `${fmtF(fin.damageMult, 3)}×` });
  }
  const showBase = startFin !== null;
  return (
    <div>
      <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 340 }}>
        <thead>
          <tr style={{ color: 'var(--c-ink-3)', fontSize: 11 }}>
            <th style={thLeft}>属性</th>
            {showBase ? <th style={thRight}>开场</th> : null}
            <th style={thRight}>
              {columnLabel}
              <span style={{ fontWeight: 400, marginLeft: 6, fontFamily: 'var(--mono)' }}>模拟 {fps}fps</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const changed = r.base != null && r.base !== r.value;
            return (
              <tr key={r.label} style={{ borderTop: '1px solid var(--c-line)' }}>
                <td
                  style={{
                    padding: '3px 12px 3px 0',
                    color: r.strong ? 'var(--c-ink)' : 'var(--c-ink-2)',
                    fontWeight: r.strong ? 600 : 400,
                  }}
                >
                  {r.label}
                </td>
                {showBase ? (
                  <td style={{ ...rightCell, color: 'var(--c-ink-3)' }} className="mono">
                    {r.base ?? '—'}
                  </td>
                ) : null}
                <td style={{ ...rightCell, fontWeight: 600 }} className="mono">
                  {changed ? <span style={{ color: 'var(--c-accent)' }}>{r.value}</span> : r.value}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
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
    ['来源', 'left'],
    ['伤害', 'right'],
    ['命中段数', 'right'],
    ['占比', 'left'],
  ] as const;
  return (
    <div style={{ border: '1px solid var(--c-line)', borderRadius: 6, overflowX: 'auto' }}>
      <table style={{ width: '100%', minWidth: 520, borderCollapse: 'collapse', fontSize: 12 }} className="mono">
        <thead>
          <tr style={{ background: '#f6f8fa' }}>
            {headCells.map(([h, align]) => (
              <th
                key={h}
                style={{
                  textAlign: align,
                  padding: '6px 10px',
                  fontWeight: 600,
                  fontSize: 11,
                  color: 'var(--c-ink-3)',
                  whiteSpace: 'nowrap',
                  fontFamily: 'var(--font)',
                }}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.modelId} style={{ borderTop: '1px solid var(--c-line)' }}>
              <td title={m.modelId} style={{ padding: '5px 10px', fontFamily: 'var(--font)', fontWeight: 500 }}>
                {sourceLabel(m.modelId, skillName)}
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
          <tr style={{ borderTop: '1px solid var(--c-line)', background: '#fafbfc' }}>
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
                background: '#f6f8fa',
                border: checksAtk ? '1px solid #cfe6d8' : '1px solid var(--c-line-soft)',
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

const thLeft = { textAlign: 'left' as const, padding: '4px 12px 4px 0', fontWeight: 600 };
const thRight = { textAlign: 'right' as const, padding: '4px 0', fontWeight: 600 };
const right: React.CSSProperties = {
  padding: '5px 10px',
  textAlign: 'right',
  fontFamily: 'var(--mono)',
  fontVariantNumeric: 'tabular-nums',
};
const rightCell: React.CSSProperties = { padding: '3px 0 3px 14px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

function Block({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-ink)' }}>{title}</span>
        {hint ? <span style={{ fontSize: 11, color: 'var(--c-ink-3)' }}>{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}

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
        background: '#eef0f3',
        padding: '1px 6px',
        borderRadius: 4,
        marginRight: 4,
      }}
    >
      {children}
    </span>
  );
}

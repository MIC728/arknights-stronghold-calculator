/**
 * 快照栏：每个快照一张卡片，带稳定颜色、干员头像、关键指标，
 * 以及显隐 / 重命名 / 移除 / 返回编辑。
 */
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { DeleteOutlined, EditOutlined, EyeInvisibleOutlined, EyeOutlined, RollbackOutlined } from '@ant-design/icons';
import type { CompareSnapshot } from '../../compare/types.ts';
import { Portrait } from '../../visuals.tsx';
import { CLAMPED_PEAK_TAG, fmt, isClampedPeak } from './format.ts';
import { plainName, SUFFIX_HINT } from './names.ts';
import type { SnapshotName } from './names.ts';

function peakOf(snapshot: CompareSnapshot, seconds: number) {
  return snapshot.metrics.peaks.find((peak) => peak.seconds === seconds) ?? snapshot.metrics.peaks[0];
}

export function SnapshotRail({
  snapshots,
  colors,
  names,
  hidden,
  peakSeconds,
  syncingId,
  onToggle,
  onRename,
  onRemove,
  onEdit,
}: {
  snapshots: readonly CompareSnapshot[];
  colors: ReadonlyMap<string, string>;
  names: ReadonlyMap<string, SnapshotName>;
  hidden: ReadonlySet<string>;
  peakSeconds: number;
  syncingId?: string | null;
  onToggle: (id: string) => void;
  onRename: (id: string, label: string) => void;
  onRemove: (id: string) => void;
  onEdit: (snapshot: CompareSnapshot) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');

  function startRename(snapshot: CompareSnapshot) {
    setEditing(snapshot.id);
    setDraftLabel(snapshot.label);
  }

  function commitRename(snapshot: CompareSnapshot) {
    const next = draftLabel.trim();
    setEditing(null);
    // 留空就当作没改：标签是这张快照在图上的名字，清空会让它变成空条。
    if (next && next !== snapshot.label) onRename(snapshot.id, next);
  }

  return <div className="cmp-rail" aria-label="已加入比较的快照">
    {snapshots.map((snapshot) => {
      const isHidden = hidden.has(snapshot.id);
      const color = colors.get(snapshot.id) ?? 'var(--c-line)';
      const entry = names.get(snapshot.id);
      const name = entry?.name ?? snapshot.label;
      const spoken = plainName(entry, snapshot.label);
      const member = snapshot.draft.members.find((item) => item.slotId === snapshot.slotId);
      const peak = peakOf(snapshot, peakSeconds);
      return <article className="cmp-card" key={snapshot.id} data-hidden={isHidden}
        style={{ '--cmp-color': color } as CSSProperties}>
        <Portrait id={snapshot.operatorId} golden={member?.state === 'golden'} />
        <div className="cmp-card-body">
          {editing === snapshot.id
            ? <input className="ctl cmp-card-input" value={draftLabel} autoFocus maxLength={40}
              aria-label={`重命名 ${spoken}`}
              onChange={(event) => setDraftLabel(event.currentTarget.value)}
              onBlur={() => commitRename(snapshot)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') { event.preventDefault(); commitRename(snapshot); }
                if (event.key === 'Escape') { event.preventDefault(); setEditing(null); }
              }} />
            : <button type="button" className="cmp-card-name" title={`${spoken}（点击重命名）`}
              onClick={() => startRename(snapshot)}>
              {name}
              {entry?.suffix && <small title={SUFFIX_HINT}>{entry.suffix}</small>}
            </button>}
          <div className="cmp-card-metrics">
            <span>稳态 <b>{fmt(snapshot.metrics.steadyDps)}</b></span>
            <span>{peakSeconds}s 峰值 <b>{peak ? fmt(peak.dps) : '—'}</b>
              {peak && isClampedPeak(peak) && <i className="cmp-card-flag"
                title={`曲线比 ${peakSeconds}s 窗口短，这个 DPS 按实际窗口计算`}>{CLAMPED_PEAK_TAG}</i>}
            </span>
          </div>
          {syncingId === snapshot.id && <div className="cmp-card-sync" role="status">更新中…</div>}
          <div className="cmp-card-time" title="加入比较的时间">{new Date(snapshot.createdAt).toLocaleString('zh-CN', {
            month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
          })} 加入</div>
        </div>
        <div className="cmp-card-foot">
          <div className="cmp-card-actions">
            <button type="button" className="icon-control" aria-pressed={isHidden}
              aria-label={isHidden ? `显示 ${spoken}` : `隐藏 ${spoken}`}
              title={isHidden ? '显示' : '隐藏'} onClick={() => onToggle(snapshot.id)}>
              {isHidden ? <EyeInvisibleOutlined /> : <EyeOutlined />}
            </button>
            <button type="button" className="icon-control" aria-label={`重命名 ${spoken}`} title="重命名"
              onClick={() => startRename(snapshot)}><EditOutlined /></button>
            <button type="button" className="icon-control remove-control" aria-label={`移除 ${spoken}`} title="移除"
              onClick={() => onRemove(snapshot.id)}><DeleteOutlined /></button>
          </div>
          <button type="button" className="action cmp-card-edit" onClick={() => onEdit(snapshot)}
            title="把这份快照的完整配置载回编队配置（潜能、干员、装备、Buff、Boss、假设参数全部保留）">
            <RollbackOutlined /> 返回编辑
          </button>
        </div>
      </article>;
    })}
  </div>;
}

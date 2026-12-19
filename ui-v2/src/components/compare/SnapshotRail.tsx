/**
 * 快照栏：每个快照一张卡片，带稳定颜色、干员头像、关键指标，
 * 以及显隐 / 重命名 / 移除 / 返回编辑。
 */
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { DeleteOutlined, EditOutlined, EyeInvisibleOutlined, EyeOutlined, HolderOutlined, RollbackOutlined } from '@ant-design/icons';
import type { CompareSnapshot } from '../../compare/types.ts';
import { skillOptions, operatorModules } from '../LoadoutFields.ts';
import { LoadoutSummary } from '../LoadoutPickers.tsx';
import { store } from '../../api/engine.ts';
import { Portrait, ItemArt } from '../../visuals.tsx';
import { CLAMPED_PEAK_TAG, fmt, isClampedPeak } from './format.ts';
import { plainName, SUFFIX_HINT } from './names.ts';
import type { SnapshotName } from './names.ts';

function peakOf(snapshot: CompareSnapshot, seconds: number) {
  return snapshot.metrics.peaks.find((peak) => peak.seconds === seconds) ?? snapshot.metrics.peaks[0];
}

export function SnapshotRail({
  baselineId, onBaseline, snapshots,
  colors,
  names,
  hidden,
  peakSeconds,
  syncingId,
  onToggle,
  onRename,
  onRemove,
  onEdit,
  onReorder,
}: {
  baselineId?: string;
  onBaseline: (id: string) => void;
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
  /** 新顺序的 id 列表（拖动或键盘调整后）。 */
  onReorder: (order: readonly string[]) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  /** 把 id 挪到 targetIndex。拖动落点和键盘 ↑/↓ 共用同一套顺序计算。 */
  function moveTo(id: string, targetIndex: number) {
    const order = snapshots.map((item) => item.id);
    const from = order.indexOf(id);
    const to = Math.max(0, Math.min(order.length - 1, targetIndex));
    if (from < 0 || from === to) return;
    order.splice(from, 1);
    order.splice(to, 0, id);
    onReorder(order);
  }

  function dropOn(targetId: string) {
    const id = dragId;
    setDragId(null);
    setOverId(null);
    if (!id || id === targetId) return;
    const targetIndex = snapshots.findIndex((item) => item.id === targetId);
    if (targetIndex >= 0) moveTo(id, targetIndex);
  }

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
      return <article data-base={baselineId === snapshot.id} className="cmp-card" key={snapshot.id} data-hidden={isHidden}
        data-dragging={dragId === snapshot.id} data-over={overId === snapshot.id && dragId !== snapshot.id}
        draggable={editing !== snapshot.id}
        onDragStart={(event) => {
          setDragId(snapshot.id);
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', snapshot.id);
          }
        }}
        onDragOver={(event) => {
          if (!dragId) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
          setOverId(snapshot.id);
        }}
        onDragLeave={() => setOverId((current) => (current === snapshot.id ? null : current))}
        onDrop={(event) => { event.preventDefault(); dropOn(snapshot.id); }}
        onDragEnd={() => { setDragId(null); setOverId(null); }}
        style={{ '--cmp-color': color } as CSSProperties}>
        <button type="button" className="cmp-card-grip" title="拖动排序（聚焦后按 ↑ ↓ 也可移动）"
          aria-label={`调整 ${spoken} 的顺序`}
          onKeyDown={(event) => {
            const index = snapshots.findIndex((item) => item.id === snapshot.id);
            if (event.key === 'ArrowUp') { event.preventDefault(); moveTo(snapshot.id, index - 1); }
            else if (event.key === 'ArrowDown') { event.preventDefault(); moveTo(snapshot.id, index + 1); }
          }}><HolderOutlined /></button>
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
          <div className="cmp-kit">
            {member && <LoadoutSummary member={member} skills={skillOptions(member)} modules={operatorModules(member.operatorId)} />}
            {member?.equipment.map((item, i) => {
              const label = store.getEquipment(item.itemId)?.name ?? item.itemId;
              return <span key={i} data-grade={item.grade} title={label + (item.grade === 2 ? '（金色）' : '（普通）')}>
                <ItemArt kind="equipment" name={label} />
              </span>;
            })}
            <button type="button" className="baseline-button" disabled={isHidden}
              aria-pressed={baselineId === snapshot.id} onClick={() => onBaseline(snapshot.id)}>
              {baselineId === snapshot.id ? '当前基准' : '设为基准'}
            </button>
          </div>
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

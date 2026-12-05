/**
 * 「加入伤害比较」弹窗内容。
 *
 * 一支队伍可以贡献多个主C，所以这里是多选：每个被选中的成员各生成一份快照。
 * 加入时按当前编队重新结算一次（可能需要几秒），把曲线 + 指标 + 完整配置一起冻结。
 * 成功即关闭并用提示条汇报结果；失败留在弹窗里显示原因，不静默关掉。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import type { EvaluateResult, ScenarioSettings } from '../../api/engine.ts';
import { memberLabels } from '../../state/draft.ts';
import type { Draft } from '../../state/draft.ts';
import { evaluateOnce } from '../../compare/evaluate.ts';
import { buildSnapshots } from '../../compare/snapshot.ts';
import { addSnapshots } from '../../compare/store.ts';
import { Portrait } from '../../visuals.tsx';
import { fmt } from './format.ts';

export function AddToCompareDialog({
  draft,
  settings,
  result,
  stale,
  existingCount,
  maxCount,
  onBusyChange,
  onClose,
  onAdded,
}: {
  draft: Draft;
  settings: ScenarioSettings;
  /** 当前工作区的结算结果（用于显示各成员稳态 DPS）；没有就不显示数字。 */
  result?: EvaluateResult;
  /** 结果落后于当前配置时为 true，数字仅供参考。 */
  stale?: boolean;
  existingCount: number;
  maxCount: number;
  /** 结算中 / 结算结束，父组件据此锁住弹窗的关闭入口。 */
  onBusyChange?: (busy: boolean) => void;
  onClose: () => void;
  /** 写入存储后回调，父组件据此刷新快照列表。 */
  onAdded: () => void;
}) {
  const { message } = AntApp.useApp();
  const labels = useMemo(() => memberLabels(draft.members), [draft.members]);
  const candidates = useMemo(() => draft.members.filter((member) => member.operatorId), [draft.members]);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const reasonOf = (slotId: string): string | null => {
    const member = draft.members.find((item) => item.slotId === slotId);
    if (member?.away) return '暂离，不参与战斗';
    return result?.errors.find((item) => item.slotId === slotId)?.message ?? null;
  };
  const selectable = candidates.filter((member) => !reasonOf(member.slotId));

  function toggle(slotId: string) {
    setSelected((current) => current.includes(slotId)
      ? current.filter((id) => id !== slotId)
      : [...current, slotId]);
  }

  async function confirm() {
    if (!selected.length || busy) return;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      const evaluated = await evaluateOnce(draft, settings);
      const trimmed = label.trim();
      const built = buildSnapshots({ draft, settings, result: evaluated, slotIds: selected, label: trimmed || undefined });
      if (!built.length) {
        if (alive.current) setError('所选干员没有可用的结算结果，请检查编队后重试。');
        else message.error('所选干员没有可用的结算结果，快照没有加入。');
        return;
      }
      // 一个标签配多个主C时把干员名接在后面，否则几张快照会同名、图上分不清。
      // 用编队里的成员标签：同一干员在队里出现多次时它自带 `#n`，所以不会撞名；
      // 这些是用户给过标签的快照，比较页不会再给它们加 `#n` 后缀。
      const labelled = trimmed && built.length > 1
        ? built.map((snapshot) => ({
          ...snapshot,
          label: `${trimmed} · ${labels.get(snapshot.slotId)?.label ?? snapshot.operatorName}`,
        }))
        : built;
      const outcome = addSnapshots(labelled);
      onAdded();
      // 存储写入失败：快照没存进去，留在弹窗里说清楚原因。
      if (outcome.error) {
        if (alive.current) setError(outcome.error);
        else message.error(outcome.error);
        return;
      }
      message.success(outcome.dropped.length
        ? `已加入 ${outcome.added} 个快照；超过上限 ${maxCount} 个，移除了最早的 ${outcome.dropped.length} 个`
        : `已加入 ${outcome.added} 个快照`);
      onClose();
    } catch (failure) {
      // 失败必须让用户看到：弹窗里留一行错误；弹窗已经关掉时退回到全局提示。
      const text = failure instanceof Error ? failure.message : String(failure);
      if (alive.current) setError(text);
      else message.error(`加入比较失败：${text}`);
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  // 默认标签就是干员名（数据层不再追加人数）；同一干员的多份快照由比较页加 `#n` 区分。
  const autoLabel = selected.length === 1
    ? draft.members.find((member) => member.slotId === selected[0])?.operatorName
      ?? labels.get(selected[0]!)?.label ?? '干员名'
    : '留空则各自用干员名';

  return <div className="cmp-add">
    <div className="cmp-add-head">
      <span>当前已有 {existingCount} / {maxCount} 个</span>
      <div className="cmp-add-links">
        <button type="button" className="action subtle" disabled={!selectable.length}
          onClick={() => setSelected(selectable.map((member) => member.slotId))}>全选</button>
        <button type="button" className="action subtle" disabled={!selected.length}
          onClick={() => setSelected([])}>清空</button>
      </div>
    </div>

    <div className="cmp-add-list" role="group" aria-label="选择主C">
      {candidates.map((member) => {
        const reason = reasonOf(member.slotId);
        const on = selected.includes(member.slotId);
        const steady = result?.members.find((item) => item.slotId === member.slotId)?.report.metrics.steadyDps;
        return <label className="cmp-add-row" key={member.slotId} data-on={on} data-disabled={Boolean(reason)}
          title={reason ?? undefined}>
          <input type="checkbox" checked={on} disabled={Boolean(reason)} onChange={() => toggle(member.slotId)} />
          <Portrait id={member.operatorId} golden={member.state === 'golden'} />
          <span className="cmp-add-name">
            <strong>{labels.get(member.slotId)?.label ?? member.operatorName ?? '待核对干员'}</strong>
            {reason && <small className="cmp-add-reason">{reason}</small>}
          </span>
          <span className="cmp-add-dps">
            {steady === undefined ? '—' : fmt(steady)}
            <small>{stale ? '上次结算' : '稳态 DPS'}</small>
          </span>
        </label>;
      })}
      {!candidates.length && <p className="cmp-add-empty">当前编队里还没有干员。</p>}
    </div>

    <label className="cmp-add-field">
      标签（可选）
      <input className="ctl" value={label} maxLength={40} placeholder={autoLabel}
        onChange={(event) => setLabel(event.currentTarget.value)} />
    </label>

    {error && <p className="cmp-add-error" role="alert">{error}</p>}

    <div className="cmp-add-actions">
      {busy && <span className="cmp-add-busy" role="status"><i className="cmp-spin" /> 正在结算当前编队…</span>}
      <button type="button" className="action" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className="action primary" disabled={!selected.length || busy} onClick={() => void confirm()}>
        {busy ? null : <PlusOutlined />} 加入比较（{selected.length}）
      </button>
    </div>
  </div>;
}

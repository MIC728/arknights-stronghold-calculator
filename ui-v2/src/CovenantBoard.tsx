import { CloseOutlined, SwapOutlined, WarningOutlined } from '@ant-design/icons';
import { Segmented } from './components/Segmented.tsx';
import { IconCovenant, IconPlus } from './components/TacticalIcons.tsx';
import type { CovenantState } from '../../src/domain/build.ts';
import { canDevour, covenantTiers, store } from './api/engine.ts';
import { Tip } from './components/Tooltip.tsx';
import { SubPanel } from './components/SubPanel.tsx';
import { makeCovenant, memberLabels } from './state/draft.ts';
import type { Draft, DraftCovenant, DraftMember } from './state/draft.ts';
import { covenants, covenantStage, covenantStackThresholds } from './lineup.ts';
import { ItemArt, Portrait } from './visuals.tsx';

const stageNames = ['关闭', '一级', '二级', '三级'];

type MemberPatch = (slotId: string, patch: Partial<DraftMember>) => void;

function EgirSetup({ draft, state, patch }: { draft: Draft; state: CovenantState; patch: MemberPatch }) {
  const present = draft.members.filter(m => m.operatorId && !m.away);
  const sources = present.filter(m => canDevour(m, state));
  if (!sources.length || present.length < 2) return null;
  const labels = memberLabels(draft.members);
  const label = (m: DraftMember) => labels.get(m.slotId)!.label;
  const selected = sources.filter(m => present.some(t => t.slotId === m.egirTarget));
  return <details className="egir-setup">
    <summary>阿戈尔吞噬与四邻<span>{selected.length ? `已设 ${selected.length} 个身前目标` : '未指定吞噬'}</span></summary>
    <p>按编队顺序沿身前目标传递。吞噬获得目标的基础攻击力，目标每次流失 5000 生命。层数使用输入值，暂不继承阻挡数。</p>
    {sources.map(m => {
      const peers = present.filter(t => t !== m);
      const target = peers.find(t => t.slotId === m.egirTarget);
      const neighbors = m.egirNeighbors?.filter(id => peers.some(t => t.slotId === id));
      const aura = m.operatorId === 'char_4145_ulpia' ? '加攻' : m.operatorId === 'char_4137_udflow' ? '加攻速' : null;
      return <div className="egir-row" key={m.slotId}>
        <label className="egir-pair">
          <Portrait id={m.operatorId} golden={m.state === 'golden'} />
          <strong>{label(m)}</strong><span>身前</span>
          <select className="ctl" aria-label={label(m) + '身前干员'} value={target?.slotId ?? ''}
            onChange={event => patch(m.slotId, { egirTarget: event.target.value || undefined })}>
            <option value="">不吞噬</option>
            {peers.map(t => <option key={t.slotId} value={t.slotId}>{label(t)}</option>)}
          </select>
        </label>
        {aura && <details className="egir-range">
          <summary>四邻{aura} · {neighbors ? (neighbors.length ? `自身及 ${neighbors.length} 人` : '仅自身') : '理想全覆盖'}</summary>
          <div className="egir-choices" role="group" aria-label={label(m) + '四邻'}>
            <button type="button" aria-pressed={!neighbors} onClick={() => patch(m.slotId, { egirNeighbors: undefined })}>全覆盖</button>
            <button type="button" aria-pressed={neighbors?.length === 0} onClick={() => patch(m.slotId, { egirNeighbors: [] })}>仅自身</button>
            {peers.map(t => {
              const chosen = neighbors?.includes(t.slotId) ?? false;
              return <button type="button" key={t.slotId} aria-pressed={chosen} disabled={!chosen && neighbors?.length === 4}
                onClick={() => patch(m.slotId, { egirNeighbors: chosen ? neighbors!.filter(id => id !== t.slotId)
                  : [...(neighbors ?? []), t.slotId] })}>{label(t)}</button>;
            })}
          </div>
        </details>}
      </div>;
    })}
  </details>;
}

export function CovenantBoard({ draft, states, onMode, onPick, onEdit, onRemove, onClear, patchMember }: {
  patchMember: MemberPatch;
  draft: Draft; states: CovenantState[]; onMode: (mode: Draft['covenantMode']) => void; onPick: (index?: number) => void;
  onEdit: (row: DraftCovenant, index: number) => void; onRemove: (index: number) => void; onClear: () => void;
}) {
  const manual = draft.covenantMode === 'manual';
  const byId = new Map(states.map((state) => [state.id, state]));
  const egir = byId.get('egirShip');
  const rows = draft.covenants.flatMap((row, index) => manual || byId.get(row.id)?.active ? [{ row, index }] : []);
  if (!manual) {
    for (const state of states) {
      if (state.active && !rows.some(({ row }) => row.id === state.id)) {
        rows.push({ row: makeCovenant(state.id, state.stacks), index: -1 });
      }
    }
  }
  // 保持用户的添加顺序展示，不再按层数排序。
  return <SubPanel id="covenants" title="盟约" icon={<IconCovenant />} empty={!rows.length}
    count={<span className="count">{rows.length}</span>}
    controls={<>
      <Segmented aria-label="盟约模式" role="group">
        <button type="button" aria-pressed={!manual} title="同名干员对各盟约只计一人，绝技按每个精锐上阵位计数。" onClick={() => onMode('auto')}>自动推导</button>
        <button type="button" aria-pressed={manual} onClick={() => onMode('manual')}>手动指定</button>
      </Segmented><button type="button" className="action sub-clear" disabled={!rows.length && !draft.covenants.length}
        title="清空当前盟约并进入手动指定" onClick={onClear}>清空盟约</button>
        <button type="button" className="action" onClick={() => onPick()}><IconPlus /> 添加盟约</button>
    </>}>
    {rows.length ? <div className="bond-grid">{rows.map(({ row, index }) => {
      const definition = store.getCovenant(row.id);
      const state = byId.get(row.id);
      const tiers = covenantTiers(row.id);
      const active = state?.active === true;
      const tier = covenantStage(state);
      const stackThresholds = covenantStackThresholds[row.id];
      const toggleOnly = tiers.length === 1;
      const choices = toggleOnly ? ['关闭', '启用'] : stageNames.slice(0, tiers.length + 1);
      const effective = state ? (state.activationCount ?? state.contributors) : 0;
      const harmony = Boolean(state && effective > state.contributors);
      const contributors = !manual && state
        ? row.id === 'suntShip'
          ? `${effective} 名精锐（按上阵位计）${harmony ? '（调和 +1）' : ''}`
          : `${effective} 名不同干员${harmony ? '（调和 +1）' : ''}`
        : undefined;
      const rankHint = stackThresholds && state ? `${state.stacks} 层 · ${stackThresholds.join(' / ')} 层升档` : contributors;
      const name = definition?.name ?? (row.name || '待匹配盟约');
      // 只有客户端语义上真的按层数结算的盟约才显示层数框；未匹配盟约一律不显示。
      const usesStacks = Boolean(definition && store.covenantUsesStacks(definition.id));
      const redeploy = definition && usesStacks && row.id === 'indomShip'
        ? `再部署 ${Math.min(100, 18 + 0.4 * row.stacks).toFixed(1)}%`
        : null;
      // 无层数概念的盟约不该带层数相关 warning（CV 读不到层数是正常的）。
      const warnings = usesStacks ? row.warnings
        : row.warnings.filter((w) => !w.text.startsWith('层数识别状态'));
      // key 不能拼 index：自动模式的行 index 是 -1，编辑后会变成真实下标，
      // 若把 index 拼进 key 会导致 React 重建 DOM、输入框失焦。
      const key = row.id || `unmatched:${name}`;
      return <article className="bond-card" key={key} data-active={active} data-manual={manual || undefined}
        data-has-stacks={usesStacks || undefined} id={index >= 0 ? `cov-${index}` : undefined}>
        <div className="bond-main">
          <ItemArt kind="covenants" name={row.id} />
          <div className="bond-name"><strong title={contributors}>{name}</strong>{tier > 0 && <span className="bond-rank" title={[rankHint, redeploy].filter(Boolean).join(' · ')} aria-label={stageNames[tier]}>{'I'.repeat(tier)}</span>}</div>
          {warnings.length > 0 && <Tip content={warnings.map((w) => w.text).join(' · ')}>
            <span tabIndex={0} className="cv-warning"><WarningOutlined /></span>
          </Tip>}
          {definition && usesStacks && <label className="stack-field" title={`${name}层数`}>
            <span className="stack-label">层数</span>
            <input className="ctl" type="number" min={0} step={1}
              aria-label={`${name}盟约层数`} value={row.stacks || ''} placeholder="0" onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => onEdit({ ...row, stacks: Math.max(0, Math.floor(e.target.valueAsNumber || 0)) }, index)} />
          </label>}
          <div className="bond-actions">
            {index >= 0 && definition && <button className="icon-control" type="button" aria-label={`替换${name}盟约`} title="替换盟约" onClick={() => onPick(index)}><SwapOutlined /></button>}
            {index >= 0 && <button className="icon-control remove-control" type="button" aria-label={`移除${name}盟约`} onClick={() => onRemove(index)}><CloseOutlined /></button>}
          </div>
        </div>
        {!definition && <button className="action sm" type="button" onClick={() => onPick(index)}>匹配盟约</button>}
        {definition && manual && <div className="bond-sub">
          <Segmented aria-label={`${name}盟约${toggleOnly ? '状态' : '档位'}`} role="group">
            {choices.map((label, rank) =>
              <button type="button" key={label} aria-pressed={(toggleOnly ? Number(active) : tier) === rank}
                title={rank === 0 ? '不生效' : toggleOnly ? undefined : `${tiers[rank - 1]} 人档`}
                onClick={() => onEdit({ ...row, active: rank > 0, level: rank === 2 ? 2 : rank === 1 ? 1 : null }, index)}>{label}</button>)}
          </Segmented>
        </div>}
      </article>;
    })}</div> : <p className="bond-empty">{manual ? '选择盟约后可指定档位和层数。' : '当前编队没有激活盟约。'}</p>}
    {egir?.active && <EgirSetup draft={draft} state={egir} patch={patchMember} />}
  </SubPanel>;
}

export function CovenantCatalog({ configured, select }: { configured: Set<string>; select: (id: string) => void }) {
  return <div className="bond-catalog">{(['core', 'extra'] as const).map((category) => <section key={category}>
    <h3>{category === 'core' ? '核心盟约' : '扩展盟约'}</h3>
    <div className="bond-picker-grid">{covenants.filter((c) => c.category === category).map((c) => <button type="button" className="bond-picker-tile"
      key={c.id} disabled={configured.has(c.id)} onClick={() => select(c.id)}>
      <ItemArt kind="covenants" name={c.id} /><strong>{c.name}</strong>
      <small>{configured.has(c.id) ? '已配置' : `${covenantTiers(c.id).join(' / ')} 人`}</small>
    </button>)}</div>
  </section>)}</div>;
}

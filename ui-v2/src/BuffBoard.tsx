import { CloseOutlined, ProfileOutlined } from '@ant-design/icons';
import { Segmented } from './components/Segmented.tsx';
import { IconBuff, IconPlus } from './components/TacticalIcons.tsx';
import { useState } from 'react';
import type { DamageType } from '../../src/domain/damage.ts';
import { DAMAGE_TYPE_LABEL, DMG_UP_TYPE_OPTIONS, EXTRA_DAMAGE_TYPES, FRAGILITY_TYPE_OPTIONS, defaultValueFor, extraSummary, multiExtraDamageNote, presetOf, supportsFlat, supportsFlatStage, unitText } from './buff-presets.ts';
import type { BuffPreset } from './buff-presets.ts';
import { Tip } from './components/Tooltip.tsx';
import { SubPanel } from './components/SubPanel.tsx';
import { memberLabels } from './state/draft.ts';
import type { Draft, DraftBuff, DraftBuffScope } from './state/draft.ts';

/**
 * 数值输入：局部 state 承接每次按键，onBlur（或 Enter）才提交。
 * 避免输入过程触发整份 draft 重建 / 重算，也不会丢焦点。
 */
export function BuffValueInput({ preset, valueMode, value, onCommit }: {
  preset: BuffPreset; valueMode: 'percent' | 'flat'; value: number; onCommit: (value: number) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const unit = unitText(preset, valueMode);
  const integer = valueMode === 'flat' || preset.unit === 'points';
  return <label className="buff-field buff-value">
    <span className="buff-field-label">数值<em className="buff-unit">{unit}</em></span>
    <input className="ctl" type="number" step={integer ? (preset.kind === 'spPerSecond' ? 0.05 : 1) : 'any'}
      aria-label={`${preset.label}数值${unit}`} value={editing ?? String(value)}
      onFocus={(event) => { setEditing(String(value)); event.currentTarget.select(); }}
      onChange={(event) => setEditing(event.currentTarget.value)}
      onBlur={(event) => {
        if (editing === null) return;
        const next = event.currentTarget.valueAsNumber;
        if (Number.isFinite(next) && next !== value) onCommit(next);
        setEditing(null);
      }}
      onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
  </label>;
}

/** 百分比 / 固定值切换，只给支持两种形态的模板用。 */
export function ValueModeSwitch({ preset, valueMode, onChange }: {
  preset: BuffPreset; valueMode: 'percent' | 'flat'; onChange: (mode: 'percent' | 'flat') => void;
}) {
  if (!supportsFlat(preset)) return null;
  return <div className="buff-mode">
    <span className="buff-field-label">单位</span>
    <Segmented role="group" aria-label="数值单位">
      <button type="button" aria-pressed={valueMode === 'percent'} onClick={() => onChange('percent')}>百分比</button>
      <button type="button" aria-pressed={valueMode === 'flat'} onClick={() => onChange('flat')}>固定值</button>
    </Segmented>
  </div>;
}

/** 固定值加算位置切换：加在白值（乘区前）/ 最终加算（乘区后）。 */
export function FlatStageSwitch({ preset, valueMode, flatStage, onChange }: {
  preset: BuffPreset; valueMode: 'percent' | 'flat'; flatStage: 'base' | 'final'; onChange: (stage: 'base' | 'final') => void;
}) {
  if (valueMode !== 'flat' || !supportsFlatStage(preset)) return null;
  return <div className="buff-mode">
    <span className="buff-field-label">方式</span>
    <Segmented role="group" aria-label="固定值加算位置">
      <button type="button" aria-pressed={flatStage === 'base'} onClick={() => onChange('base')}>加在白值</button>
      <button type="button" aria-pressed={flatStage === 'final'} onClick={() => onChange('final')}>最终加算</button>
    </Segmented>
  </div>;
}

/**
 * 额外伤害的公共配置：伤害类型 + 直伤/独立命中。
 * 对话框与卡片复用同一套控件，保持一致。
 * 额外伤害掷出的命中不会再触发另一个额外伤害 Buff（引擎铁律），故不提供递归选项。
 */
export function ExtraConfigEditor({ damageType, extraMode, onChangeDamageType, onChangeMode }: {
  damageType: DamageType | '';
  extraMode: 'direct' | 'hit';
  onChangeDamageType: (type: DamageType | '') => void;
  onChangeMode: (mode: 'direct' | 'hit') => void;
}) {
  return <div className="buff-extra">
    <label className="buff-field">
      <span className="buff-field-label">伤害类型</span>
      <select className="ctl" aria-label="额外伤害的伤害类型" value={damageType}
        onChange={(event) => onChangeDamageType(event.currentTarget.value as DamageType | '')}>
        <option value="" disabled>请选择</option>
        {EXTRA_DAMAGE_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
      </select>
    </label>
    <div className="buff-mode">
      <span className="buff-field-label">形态</span>
      <Segmented role="group" aria-label="额外伤害形态">
        <button type="button" aria-pressed={extraMode === 'direct'} onClick={() => onChangeMode('direct')}>直伤</button>
        <button type="button" aria-pressed={extraMode === 'hit'} onClick={() => onChangeMode('hit')}>独立命中</button>
      </Segmented>
    </div>
    {damageType && <span className="buff-scope-badge buff-extra-summary">
      {DAMAGE_TYPE_LABEL[damageType]} · {extraMode === 'hit' ? '独立命中' : '直伤'}
    </span>}
  </div>;
}

/**
 * 「造成伤害提升」(dmg_up) 的伤害类型选择：通用 / 物理 / 法术 / 真实 / 元素。
 * 对话框与卡片复用。通用不传 damageType（undefined）。
 */
export function DamageMultTypeEditor({ damageType, onChange, options = DMG_UP_TYPE_OPTIONS,
  ariaLabel = '造成伤害提升的伤害类型' }: {
  damageType?: DamageType;
  onChange: (type: DamageType | undefined) => void;
  options?: readonly { value: DamageType | 'general'; label: string }[];
  ariaLabel?: string;
}) {
  return <div className="buff-mode buff-dmg-type">
    <span className="buff-field-label">伤害类型</span>
    <Segmented role="group" aria-label={ariaLabel}>
      {options.map((opt) => (
        <button key={opt.value} type="button"
          aria-pressed={(opt.value === 'general' ? !damageType : damageType === opt.value)}
          onClick={() => onChange(opt.value === 'general' ? undefined : opt.value)}>
          {opt.label}
        </button>
      ))}
    </Segmented>
  </div>;
}

/**
 * 作用范围选择：列出每个上阵位，用 memberKey（operatorId#序号）区分同名干员。
 * `scope` 里的范围同时兼容新的 members 与旧的 operators。
 */
export function ScopeEditor({ draft, scope, onChange }: {
  draft: Draft; scope: DraftBuffScope; onChange: (scope: DraftBuffScope) => void;
}) {
  const labels = memberLabels(draft.members);
  // 只列有干员的上阵位。
  const entries = draft.members.flatMap((member) => {
    if (!member.operatorId) return [];
    const info = labels.get(member.slotId);
    return info ? [{ slotId: member.slotId, key: info.key, label: info.label }] : [];
  });
  const specific = scope.mode === 'members' || scope.mode === 'operators';
  // 旧 operators scope 映射到当前 memberKey；新 members 直接用。
  const selected = new Set<string>(scope.mode === 'members' ? scope.memberKeys
    : scope.mode === 'operators'
      ? entries.filter((entry) => scope.operatorIds.includes(entry.key.split('#')[0]!)).map((entry) => entry.key)
      : []);

  function pick(key: string, checked: boolean) {
    const next = new Set(selected);
    if (checked) next.add(key);
    else next.delete(key);
    // 保持指定干员模式：清空目标后暂不生效，不静默回退到全队。
    onChange({ mode: 'members', memberKeys: [...next] });
  }

  return <div className="buff-scope">
    <div className="buff-scope-head">
      <div className="switch" role="group" aria-label="作用范围">
        <button type="button" aria-pressed={!specific} onClick={() => onChange({ mode: 'all' })}>全部干员</button>
        <button type="button" aria-pressed={specific} disabled={!entries.length}
          title={entries.length ? undefined : '先在编队里放入干员'} onClick={() => onChange({ mode: 'members', memberKeys: [] })}>指定干员</button>
      </div>
    </div>
    {specific && (entries.length
      ? <div className="buff-members">
        {entries.map((entry) => <label className="buff-member" key={entry.slotId}>
          <input type="checkbox" checked={selected.has(entry.key)}
            onChange={(event) => pick(entry.key, event.currentTarget.checked)} />
          <span>{entry.label}</span>
        </label>)}
        {!selected.size && <span className="buff-scope-note">未选择干员，当前不生效。</span>}
      </div>
      : <span className="buff-scope-note">当前编队没有可选干员。</span>)}
  </div>;
}

/** 作用范围摘要，给卡片上「指定干员」一个一眼能看懂的状态。 */
export function scopeSummaryOf(buff: DraftBuff): string | null {
  const preset = presetOf(buff.presetId);
  if (preset?.global) return null;
  if (buff.scope.mode === 'members') return buff.scope.memberKeys.length ? `指定 ${buff.scope.memberKeys.length} 名干员` : '未指定干员（不生效）';
  if (buff.scope.mode === 'operators') return buff.scope.operatorIds.length ? `指定 ${buff.scope.operatorIds.length} 名干员` : '未指定干员（不生效）';
  return null;
}

function BuffCard({ draft, buff, onEdit, onRemove }: {
  draft: Draft; buff: DraftBuff; onEdit: (buff: DraftBuff) => void; onRemove: () => void;
}) {
  const preset = presetOf(buff.presetId);
  const title = preset?.label ?? '未知 Buff';
  const isExtra = Boolean(preset?.extra);
  // 合并后的「造成伤害提升」可在卡片上切换伤害类型（通用/物理/法术/真实/元素）。
  const hasDmgTypePicker = Boolean(preset?.selectableDamageTypes);
  const scopeSummary = scopeSummaryOf(buff);
  // 额外伤害卡片用「元素 · 独立命中」这类摘要替代干员范围摘要。
  const extraText = preset ? extraSummary(preset, buff) : null;
  const valueMode = buff.valueMode
    ?? (preset && supportsFlat(preset) ? preset.valueModes?.[0] ?? 'percent' : 'percent');
  const flatStage: 'base' | 'final' = buff.flatStage === 'final' ? 'final' : 'base';
  const flatStageBadge = preset && supportsFlatStage(preset) && valueMode === 'flat'
    ? (flatStage === 'final' ? '最终加算' : '加在白值') : null;

  return <article className="bond-card buff-card" data-active={buff.enabled}>
    <div className="bond-head">
      <div className="bond-name">
        {preset?.hint
          ? <Tip content={preset.hint}><strong tabIndex={0}>{title}</strong></Tip>
          : <strong>{title}</strong>}
        {flatStageBadge && <span className="buff-scope-badge">{flatStageBadge}</span>}
        {extraText && <span className="buff-scope-badge">{extraText}</span>}
        {hasDmgTypePicker && buff.damageType && <span className="buff-scope-badge">{DAMAGE_TYPE_LABEL[buff.damageType]}</span>}
        {!isExtra && !hasDmgTypePicker && scopeSummary && <span className="buff-scope-badge">{scopeSummary}</span>}
      </div>
      <label className="buff-enable" title={buff.enabled ? '点击停用' : '点击启用'}>
        <input type="checkbox" checked={buff.enabled} aria-label={`启用${title}`}
          onChange={(event) => onEdit({ ...buff, enabled: event.currentTarget.checked })} />
        <span>{buff.enabled ? '已启用' : '已停用'}</span>
      </label>
      <button className="icon-control remove-control" type="button" aria-label={`移除${title}`}
        title="移除" onClick={onRemove}><CloseOutlined /></button>
    </div>

    {preset && <div className="buff-controls">
      {preset.unit === 'switch'
        ? <span className="buff-switch-note">开关型 Buff，按结算规则生效。</span>
        : <>
          <ValueModeSwitch preset={preset} valueMode={valueMode}
            onChange={(mode) => {
              if (mode === valueMode) return;
              // 切到百分比用百分比默认值，切到固定值用固定值默认值。
              onEdit({ ...buff, valueMode: mode, value: defaultValueFor(preset, mode) });
            }} />
          <BuffValueInput preset={preset} valueMode={valueMode} value={buff.value}
            onCommit={(value) => onEdit({ ...buff, value })} />
          <FlatStageSwitch preset={preset} valueMode={valueMode} flatStage={flatStage}
            onChange={(next) => onEdit({ ...buff, flatStage: next })} />
        </>}
    </div>}

    {hasDmgTypePicker && <div className="buff-controls">
      <DamageMultTypeEditor damageType={buff.damageType}
        options={preset?.kind === 'fragility' ? FRAGILITY_TYPE_OPTIONS : undefined}
        ariaLabel={preset?.kind === 'fragility' ? '脆弱类型' : undefined}
        onChange={(next) => onEdit({ ...buff, ...(next ? { damageType: next } : { damageType: undefined }) })} />
    </div>}

    {preset?.extra && <ExtraConfigEditor
      damageType={buff.damageType ?? ''}
      extraMode={buff.extraMode ?? 'direct'}
      onChangeDamageType={(next: DamageType | '') => onEdit({ ...buff, ...(next ? { damageType: next } : { damageType: undefined }) })}
      onChangeMode={(mode) => onEdit({ ...buff, extraMode: mode })} />}

    {preset && (preset.global
      ? <p className="buff-global">全队生效（目标侧）</p>
      : <ScopeEditor draft={draft} scope={buff.scope} onChange={(scope) => onEdit({ ...buff, scope })} />)}
  </article>;
}

export function BuffBoard({ draft, onAdd, onOpenTemplates, onEdit, onRemove, onClear }: {
  draft: Draft;
  onAdd: () => void;
  onOpenTemplates: () => void;
  onEdit: (buff: DraftBuff, index: number) => void;
  onRemove: (index: number) => void;
  onClear: () => void;
}) {
  const buffs = draft.buffs ?? [];
  const enabledCount = buffs.filter((buff) => buff.enabled).length;
  // 多个生效中的额外伤害 Buff：提示「不互相触发，只从原始命中各结算一次」。
  const multiExtraNote = multiExtraDamageNote(buffs);
  return <SubPanel id="buffs" title="自定义 Buff" icon={<IconBuff />} empty={!buffs.length}
    count={buffs.length > 0 ? <span className="count">{enabledCount}/{buffs.length}</span> : null}
    controls={<>
      {buffs.length > 0 && <button type="button" className="action sub-clear" onClick={onClear}>清空 Buff</button>}
      <button type="button" className="action sub-templates" onClick={onOpenTemplates}><ProfileOutlined /> 常用模板</button>
      <button type="button" className="action" onClick={onAdd}><IconPlus /> 添加 Buff</button>
    </>}>
    {multiExtraNote && <p className="buff-notice" role="status">
      <IconBuff /> {multiExtraNote}
    </p>}
    {buffs.length
      ? <div className="buff-list">{buffs.map((buff, index) => <BuffCard key={buff.id} draft={draft} buff={buff}
        onEdit={(next) => onEdit(next, index)} onRemove={() => onRemove(index)} />)}</div>
      : <p className="bond-empty">还没有自定义 Buff，选择模板添加。</p>}
  </SubPanel>;
}

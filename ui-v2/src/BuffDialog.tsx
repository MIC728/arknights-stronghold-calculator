import { PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useState } from 'react';
import type { DamageType } from '../../src/domain/damage.ts';
import { BUFF_PRESET_GROUPS, BUFF_PRESETS, FRAGILITY_TYPE_OPTIONS, defaultValueFor, multiExtraDamageNote, presetOf, supportsFlat, supportsFlatStage } from './buff-presets.ts';
import { BuffValueInput, DamageMultTypeEditor, ExtraConfigEditor, FlatStageSwitch, ScopeEditor, ValueModeSwitch } from './BuffBoard.tsx';
import type { Draft, DraftBuff, DraftBuffScope } from './state/draft.ts';
import { newBuffId } from './state/draft.ts';

const firstPreset = BUFF_PRESETS[0]!.id;

/**
 * 添加自定义 Buff 的弹窗内容：选模板 → 配数值/单位/范围/启用 → 确认。
 * 额外伤害额外配置：伤害类型、直伤/独立命中（不提供递归：引擎铁律为不互相触发）。
 * 卡片里仍可继续调整，这里只负责第一次创建。
 */
export function BuffDialog({ draft, onConfirm, onCancel }: {
  draft: Draft;
  onConfirm: (buff: DraftBuff) => void;
  onCancel: () => void;
}) {
  const [presetId, setPresetId] = useState(firstPreset);
  const preset = presetOf(presetId) ?? presetOf(firstPreset)!;
  const isExtra = Boolean(preset.extra);
  const isFragility = preset.kind === 'fragility';
  // 「造成伤害提升」/dmg_up 或脆弱可选类型（通用 = undefined）。
  const hasDmgTypePicker = Boolean(preset.selectableDamageTypes);
  const [dmgUpType, setDmgUpType] = useState<DamageType | undefined>(undefined);

  const initialMode: 'percent' | 'flat' = supportsFlat(preset) ? preset.valueModes?.[0] ?? 'percent' : 'percent';
  const [valueMode, setValueMode] = useState<'percent' | 'flat'>(initialMode);
  const [flatStage, setFlatStage] = useState<'base' | 'final'>('base');
  const [value, setValue] = useState<number>(defaultValueFor(preset, initialMode));
  const [scope, setScope] = useState<DraftBuffScope>({ mode: 'all' });
  const [enabled, setEnabled] = useState(true);
  // 额外伤害专用状态：默认直伤、伤害类型未选（必须选择）。
  const [damageType, setDamageType] = useState<DamageType | ''>('');
  const [extraMode, setExtraMode] = useState<'direct' | 'hit'>('direct');

  function changePreset(id: string) {
    const next = presetOf(id);
    if (!next) return;
    setPresetId(id);
    const mode: 'percent' | 'flat' = supportsFlat(next) ? next.valueModes?.[0] ?? 'percent' : 'percent';
    setValueMode(mode);
    setFlatStage('base');
    setValue(defaultValueFor(next, mode));
    // 切到额外伤害模板时重置其专用状态；dmg_up 默认回到「通用」。
    if (next.extra) {
      setDamageType('');
      setExtraMode('direct');
    }
    setDmgUpType(undefined);
  }

  function changeMode(mode: 'percent' | 'flat') {
    if (mode === valueMode) return;
    setValueMode(mode);
    // 切到固定值时换成固定值默认值，避免把 20% 当成 20 点。
    setValue(defaultValueFor(preset, mode));
  }

  // 额外伤害没选伤害类型时视为无效，禁止提交。
  const missingDamageType = isExtra && damageType === '';
  const canSubmit = !missingDamageType;
  // 正在添加的额外伤害 + 已有的生效额外伤害，合计 ≥2 时提示不互相触发。
  const multiExtraNote = isExtra
    ? multiExtraDamageNote([...(draft.buffs ?? []), { presetId, enabled }])
    : null;

  function confirm() {
    if (!canSubmit) return;
    onConfirm({
      id: newBuffId(),
      presetId,
      value: preset.unit === 'switch' ? 0 : value,
      ...(supportsFlat(preset) ? { valueMode } : {}),
      ...(supportsFlatStage(preset) && valueMode === 'flat' ? { flatStage } : {}),
      ...(isExtra ? { damageType: damageType as DamageType, extraMode } : {}),
      ...(hasDmgTypePicker && dmgUpType ? { damageType: dmgUpType } : {}),
      scope: preset.global ? { mode: 'all' } : scope,
      enabled,
    });
  }

  return <form className="buff-dialog" onSubmit={(event) => { event.preventDefault(); confirm(); }}>
    <label className="buff-dialog-field">模板
      <select className="ctl" autoFocus value={presetId} onChange={(event) => changePreset(event.currentTarget.value)}>
        {BUFF_PRESET_GROUPS.map((group) => <optgroup key={group.id} label={group.label}>
          {group.presetIds.map((id) => {
            const option = presetOf(id);
            return option ? <option key={id} value={id}>{option.label}</option> : null;
          })}
        </optgroup>)}
      </select>
    </label>
    {preset.hint && <p className="buff-dialog-hint">{preset.hint}</p>}

    {preset.unit === 'switch'
      ? <p className="buff-dialog-note">开关型 Buff，添加后按结算规则生效。</p>
      : <div className="buff-dialog-row">
        <ValueModeSwitch preset={preset} valueMode={valueMode} onChange={changeMode} />
        <BuffValueInput preset={preset} valueMode={valueMode} value={value} onCommit={setValue} />
        <FlatStageSwitch preset={preset} valueMode={valueMode} flatStage={flatStage} onChange={setFlatStage} />
      </div>}

    {hasDmgTypePicker && <DamageMultTypeEditor damageType={dmgUpType} onChange={setDmgUpType}
      options={isFragility ? FRAGILITY_TYPE_OPTIONS : undefined}
      ariaLabel={isFragility ? '脆弱类型' : undefined} />}

    {isExtra && <ExtraConfigEditor
      damageType={damageType} extraMode={extraMode}
      onChangeDamageType={setDamageType} onChangeMode={setExtraMode} />}

    {multiExtraNote && <p className="buff-notice" role="status">
      <ThunderboltOutlined aria-hidden="true" /> {multiExtraNote}
    </p>}

    {preset.global
      ? <p className="buff-global">全队生效（目标侧）</p>
      : <ScopeEditor draft={draft} scope={scope} onChange={setScope} />}

    <label className="buff-enable buff-dialog-enable">
      <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.currentTarget.checked)} />
      <span>创建后启用</span>
    </label>

    <div className="buff-dialog-actions">
      {missingDamageType && <p className="buff-dialog-note" role="status">请先选择伤害类型</p>}
      <button type="button" className="action subtle" onClick={onCancel}>取消</button>
      <button type="submit" className="action primary" disabled={!canSubmit}><PlusOutlined /> 添加</button>
    </div>
  </form>;
}

import { AppstoreOutlined, BarChartOutlined, BgColorsOutlined, CloseOutlined, DeleteOutlined, EllipsisOutlined, InfoOutlined, LoginOutlined, LogoutOutlined, PlusOutlined, SwapOutlined, TeamOutlined, WarningOutlined } from '@ant-design/icons';
import { Dropdown, Popover } from 'antd';
import { useState } from 'react';
import { useHoverCapable } from './components/HoverCapable.tsx';
import type { ParamSpec } from '../../src/attack/builtin/operators/types.ts';
import { getOperatorKit } from '../../src/data/kits.ts';
import { store } from './api/engine.ts';
import { memberParamOptions, operatorModules, operatorParams, paramMemberValue, paramValue, skillHint, skillOptions } from './components/LoadoutFields.ts';
import { LoadoutSummary, ModulePicker, SkillPicker } from './components/LoadoutPickers.tsx';
import { Tip } from './components/Tooltip.tsx';
import { defaultProgress, type DraftMember } from './state/draft.ts';
import { GradeSwitch } from './Catalog.tsx';
import { bondsByOperator, supportTiers } from './lineup.ts';
import { renderRichText, stripRichText } from './richText.tsx';
import { GearGradeBadge, ItemArt, Portrait } from './visuals.tsx';

function SupportTier({ member, name, patch }: {
  member: DraftMember;
  name: string;
  patch: (patch: Partial<DraftMember>) => void;
}) {
  const tiers = supportTiers(member.operatorId);
  if (!tiers) return member.tier ? <span className="bond-tag">{member.tier === 5 ? 'Ⅴ' : 'Ⅵ'} 阶</span> : null;
  const current = member.tier ?? (member.moduleStage === 1 ? 5 : member.moduleStage === 3 ? 6 : null);
  return <div className="support-tier" role="group" aria-label={`${name}外援等阶`}>
    {tiers.map(tier => <button key={tier} type="button" aria-pressed={current === tier}
      title={tier === 5 ? '选择五阶，精锐默认模组一级' : '选择六阶，精锐默认模组三级'}
      onClick={() => patch({ tier })}>{tier === 5 ? 'Ⅴ阶' : 'Ⅵ阶'}</button>)}
  </div>;
}

function NumericParamInput({ spec, value, onCommit }: {
  spec: ParamSpec; value: number; onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input className="ctl" type="number" min={spec.min} max={spec.max} step={spec.step ?? 'any'}
    value={draft ?? value} onChange={(e) => setDraft(e.currentTarget.value)}
    onBlur={(e) => {
      if (draft === null) return;
      onCommit(paramValue(spec, e.currentTarget.valueAsNumber));
      setDraft(null);
    }}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

/** 已装备格的悬浮卡：与装备目录同一份游戏内描述。 */
function EquippedTip({ itemId, grade }: { itemId: string; grade: 1 | 2 }) {
  const def = store.getEquipment(itemId);
  const name = def?.name ?? itemId;
  const desc = grade === 2 ? def?.desc?.gold ?? def?.desc?.basic : def?.desc?.basic ?? def?.desc?.gold;
  return <div className="gear-tip">
    <div className="gear-tip-head">
      <strong>{name}</strong>
      <span className="gear-tip-grade" data-grade={grade}>{grade === 2 ? '金色' : '普通'}</span>
    </div>
    {desc
      ? <p className="gear-tip-desc">{renderRichText(desc)}</p>
      : <p className="gear-tip-desc gear-tip-none">（该装备无游戏内描述）</p>}
  </div>;
}

/**
 * 紧凑干员卡：头像、名字、普通/精锐、技能、装备。
 * 模组等级、建模参数、识别详情等低频内容在编辑弹窗里。
 */
function canSwitchGrade(def: ReturnType<typeof store.getEquipment>) {
  return !!def && store.equipmentHasGrade(def, 1) && store.equipmentHasGrade(def, 2);
}

const dpsFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
function MemberDps({ value, onInspect }: { value?: number; onInspect?: () => void }) {
  if (onInspect && value != null) {
    return (
      <button
        type="button"
        className="member-dps member-dps-btn mono"
        title="查看该干员伤害明细"
        aria-label="查看该干员伤害明细"
        onClick={onInspect}
      >
        {dpsFormatter.format(value)}<small>DPS</small>
      </button>
    );
  }
  return <span className="member-dps mono">{value == null ? '—' : dpsFormatter.format(value)}<small>DPS</small></span>;
}

export function MemberCard({ dps, member: m, duplicateIndex, editing, patch, pickGear, setGearGrade, removeGear, remove, openEditor, onInspect }: {
  dps?: number;
  member: DraftMember; duplicateIndex?: number; editing: boolean;
  patch: (patch: Partial<DraftMember>) => void;
  pickGear: (index: number) => void;
  setGearGrade: (index: number, grade: 1 | 2) => void;
  removeGear: (index: number) => void;
  remove: () => void;
  openEditor: () => void;
  onInspect?: () => void;
}) {  const operator = m.operatorId ? store.getOperator(m.operatorId) : undefined;
  const kit = m.operatorId ? getOperatorKit(m.operatorId) : undefined;
  const name = operator?.name ?? m.operatorName ?? '待选择干员';
  const skills = skillOptions(m);
  const modules = operatorModules(m.operatorId);
  const warnings = m.warnings.filter((warning) => warning.level === 'warn');
  const away = m.away === true;
  const [openGear, setOpenGear] = useState<number | null>(null);
  const changeModule = (id: string) => {
    const mod = modules.find((candidate) => candidate.id === id);
    const stage = m.moduleStage || defaultProgress(m.state, m.operatorId, m.tier).moduleStage;
    patch(mod ? { modules: [mod.id], moduleStage: Math.min(mod.stages, stage) as DraftMember['moduleStage'] }
      : { modules: [], moduleStage: 0 });
  };

  return <article className="member-card" data-golden={m.state === 'golden'} data-away={away}
    data-editing={editing || undefined} id={`member-${m.slotId}`}>
    <header className="member-head">
      <button type="button" className="member-identity" onClick={openEditor}
        title="编辑干员" aria-label={`编辑干员 · ${name}`}>
        <span className="portrait-wrap">
          <Portrait id={m.operatorId} golden={m.state === 'golden'} />
        </span>
        <span className="member-name">
          <strong>{name}</strong>
          {duplicateIndex ? <span className="member-dup" title="同名干员编号">#{duplicateIndex}</span> : null}
          {away && <span className="member-flag away" title="暂离：不参与战斗，仍计入盟约人数">暂离</span>}
        </span>
      </button>
      {warnings.length > 0 && <Tip content={
        <div><div>干员 {Math.round(m.confidence * 100)}%{m.stateConfidence > 0 ? ` · 档位 ${Math.round(m.stateConfidence * 100)}%` : ''}</div>
          {m.equipmentConfidence.map((value, i) => <div key={i}>装备 {i + 1} · {Math.round(value * 100)}%</div>)}
          {warnings.map((warning) => <div key={warning.text}>{warning.text}</div>)}
        </div>
      }><span className="member-flag-warn" aria-label={`${warnings.length} 条识别告警`}>
        <WarningOutlined /></span></Tip>}
      {!away && <MemberDps value={dps} onInspect={onInspect} />}
      <Dropdown trigger={['click']} placement="bottomRight" menu={{
        items: [
          ...(onInspect ? [{ key: 'inspect', icon: <BarChartOutlined />, label: '伤害明细', onClick: onInspect }] : []),
          { key: 'away', icon: away ? <LoginOutlined /> : <LogoutOutlined />, label: away ? '归队' : '暂离', onClick: () => patch({ away: !away }) },
          { key: 'remove', icon: <DeleteOutlined />, label: '移除干员', danger: true, onClick: remove },
        ],
        className: 'mobile-member-menu',
      }}>
        <button type="button" className="mobile-member-more" aria-label={`${name}更多操作`} aria-haspopup="menu">
          <EllipsisOutlined />
        </button>
      </Dropdown>
      <div className="member-quick-actions">
        {onInspect && (
          <button type="button" className="icon-control inspect-control"
            title="查看伤害明细" aria-label={`查看${name}伤害明细`} onClick={onInspect}>
            <BarChartOutlined />
          </button>
        )}
        <button type="button" className="icon-control away-control" data-away={away}
          title={away ? '归队' : '暂离'}
          aria-label={away ? `${name}归队` : `${name}暂离`}
          aria-pressed={away}
          onClick={() => patch({ away: !away })}>
          {away ? <LoginOutlined /> : <LogoutOutlined />}
        </button>
        <button type="button" className="icon-control remove-control" title="移除干员"
          aria-label={`移除${name}`} onClick={remove}><CloseOutlined /></button>
      </div>
    </header>
    <div className="compact-kit">
      <LoadoutSummary member={m} skills={skills} modules={modules} size="sm"
        onSkillChange={(id) => patch({ activeSkill: id })} onModuleChange={changeModule} />
      <GradeSwitch grade={m.state === 'golden' ? 2 : 1} onChange={(grade) => patch({ state: grade === 2 ? 'golden' : 'normal' })}
        label={`${name}档位`} className="card-grade" goldenLabel="精锐" normalLabel="普通" />
    </div>
    <div className="member-gear" aria-label={`${name}的装备`}>
      {m.equipment.map((item, index) => {
        const def = store.getEquipment(item.itemId);
        const title = def?.name ?? item.itemId;
        const menu = <div className="gear-menu" role="menu" aria-label={`${title}操作`}>
          <div className="gear-menu-head">
            <strong>{title}</strong>
            <span data-grade={item.grade}>{item.grade === 2 ? '金色' : '普通'}</span>
          </div>
          <button type="button" role="menuitem" onClick={() => { setOpenGear(null); pickGear(index); }}>
            <SwapOutlined aria-hidden="true" />更换装备
          </button>
          {canSwitchGrade(def) && <button type="button" role="menuitem" onClick={() => {
            setOpenGear(null);
            setGearGrade(index, item.grade === 2 ? 1 : 2);
          }}>
            <BgColorsOutlined aria-hidden="true" />切换为{item.grade === 2 ? '普通' : '金色'}
          </button>}
          <button type="button" role="menuitem" className="danger" onClick={() => {
            setOpenGear(null);
            removeGear(index);
          }}>
            <DeleteOutlined aria-hidden="true" />删除装备
          </button>
        </div>;
        // 点击装备弹出操作菜单：更换 / 切换品质 / 删除，和展开版一致。
        return <Popover key={index} content={menu} placement="top" trigger="click"
          open={openGear === index} onOpenChange={(open) => setOpenGear(open ? index : null)}
          overlayClassName="gear-popover gear-menu-popover" destroyOnHidden>
          <button type="button" className="gear-slot" data-grade={item.grade}
            aria-haspopup="menu" aria-expanded={openGear === index} title={`${title} · ${item.grade === 2 ? '金色' : '普通'}`}
            aria-label={`${title} · ${item.grade === 2 ? '金色' : '普通'}，点击选择更换、切换品质或删除`}>
            <span className="gear-slot-box" data-grade={item.grade}>
              <ItemArt kind="equipment" name={title} />
              <GearGradeBadge grade={item.grade} />
            </span>
          </button>
        </Popover>;
      })}
      <button className="gear-add" type="button" title="添加装备" aria-label="添加装备" onClick={() => pickGear(m.equipment.length)}>
        <span className="gear-slot-box"><PlusOutlined aria-hidden="true" /></span>
      </button>
      {!away && <MemberDps value={dps} onInspect={onInspect} />}
    </div>
  </article>;
}

/**
 * 展开版干员卡：完整配装卡布局。
 * 头像 / 名字打开编辑弹窗，右侧 ⇄ 直接替换干员。
 */
export function ExpandedMemberCard({ dps, member: m, team, duplicateIndex, editing, patch, pickOperator, pickGear, setGearGrade, remove, openEditor, onInspect }: {
  dps?: number; member: DraftMember; team: readonly DraftMember[]; duplicateIndex?: number; editing: boolean;
  patch: (patch: Partial<DraftMember>) => void;
  pickOperator: () => void; pickGear: (index: number) => void;
  setGearGrade: (index: number, grade: 1 | 2) => void; remove: () => void; openEditor: () => void;
  onInspect?: () => void;
}) {
  const operator = m.operatorId ? store.getOperator(m.operatorId) : undefined;
  const name = operator?.name ?? m.operatorName ?? '待选择干员';
  const bonds = m.operatorId ? bondsByOperator.get(m.operatorId) ?? [] : [];
  const skills = skillOptions(m);
  const hint = skillHint(m);
  const modules = operatorModules(m.operatorId);
  const params = operatorParams(m);
  const kit = m.operatorId ? getOperatorKit(m.operatorId) : undefined;
  const moduleId = m.modules[0] ?? kit?.defaultModule ?? '';
  const selectedModule = m.moduleStage === 0 ? '' : moduleId;
  const maxStage = modules.find((mod) => mod.id === moduleId)?.stages ?? 3;
  const warnings = m.warnings.filter((warning) => warning.level === 'warn');
  const away = m.away === true;
  const hoverCapable = useHoverCapable();

  return <article className="member-card is-expanded" data-golden={m.state === 'golden'} data-away={away}
    data-editing={editing || undefined} id={`member-${m.slotId}`}>
    <header className="member-head">
      <button type="button" className="member-identity" onClick={openEditor}
        title="编辑干员" aria-label={`编辑干员 · ${name}`}>
        <span className="portrait-wrap">
          <Portrait id={m.operatorId} golden={m.state === 'golden'} />
        </span>
        <span className="member-name">
          <strong>{name}</strong>
          {duplicateIndex ? <span className="member-dup" title="同名干员编号">#{duplicateIndex}</span> : null}
        </span>
      </button>
      <GradeSwitch grade={m.state === 'golden' ? 2 : 1}
        onChange={(grade) => patch({ state: grade === 2 ? 'golden' : 'normal' })}
        label={`${name}档位`} goldenLabel="精锐" />
      <div className="member-actions">
        {onInspect && (
          <button type="button" className="icon-control inspect-control"
            aria-label={`查看${name}伤害明细`} title="查看伤害明细" onClick={onInspect}><BarChartOutlined /></button>
        )}
        <button type="button" className="icon-control member-replace"
          aria-label={`替换干员 · ${name}`} title="替换干员" onClick={pickOperator}><SwapOutlined /></button>
        <button type="button" className="icon-control away-control" data-away={away}
          title={away ? '归队' : '暂离'}
          aria-label={away ? `${name}归队` : `${name}暂离`}
          aria-pressed={away}
          onClick={() => patch({ away: !away })}>
          {away ? <LoginOutlined /> : <LogoutOutlined />}
        </button>
        <button type="button" className="icon-control remove-control" title="移除干员"
          aria-label={`移除${name}`} onClick={remove}><CloseOutlined /></button>
      </div>
    </header>
    <div className="member-summary">
      <div className="member-bonds">
      {away && <span className="bond-tag member-away-tag" title="暂离：不参与战斗，仍计入盟约人数">暂离</span>}
      <SupportTier member={m} name={name} patch={patch} />
      {bonds.map((id) => <span className="bond-tag" key={id}>
        <ItemArt kind="covenants" name={id} />{store.getCovenant(id)?.name ?? id}</span>)}
      {(warnings.length > 0 || m.origin === 'cv') && <Tip content={
        <div><div>干员 {Math.round(m.confidence * 100)}%{m.stateConfidence > 0 ? ` · 档位 ${Math.round(m.stateConfidence * 100)}%` : ''}</div>
          {m.equipmentConfidence.map((value, i) => <div key={i}>装备 {i + 1} · {Math.round(value * 100)}%</div>)}
          {warnings.map((warning) => <div key={warning.text}>{warning.text}</div>)}
        </div>
      }><span tabIndex={0} className={warnings.length ? 'cv-warning' : 'cv-confidence'}>
        {warnings.length ? <><WarningOutlined /> 核对</> : '已识别'}
      </span></Tip>}
      </div>
      {!away && <MemberDps value={dps} onInspect={onInspect} />}
    </div>
    <div className="build-fields loadout-fields">
      <div className="build-field skill-field">
        <span>技能</span>
        <SkillPicker size="md" options={skills} value={m.activeSkill}
          onChange={(id) => patch({ activeSkill: id })} />
      </div>
      <div className="module-group">
      <div className="build-field module-field">
        <span>模组</span>
        <ModulePicker size="md" options={modules} value={selectedModule}
          disabled={m.state !== 'golden'} onChange={(id) => {
            const mod = modules.find((candidate) => candidate.id === id);
            const stage = m.moduleStage || defaultProgress(m.state, m.operatorId, m.tier).moduleStage;
            patch(mod ? { modules: [mod.id], moduleStage: Math.min(mod.stages, stage) as DraftMember['moduleStage'] }
              : { modules: [], moduleStage: 0 });
          }} />
      </div>
      {modules.length > 0 && <label className="stage-field">等级<select className="ctl" value={m.moduleStage}
        disabled={m.state !== 'golden'}
        onChange={(e) => patch({ moduleStage: Number(e.target.value) as DraftMember['moduleStage'] })}>
        {['无', 'I', 'II', 'III'].map((text, index) => <option key={text} value={index} disabled={index > maxStage}>{text}</option>)}
      </select></label>}
      </div>
    </div>
    {params.length > 0 && <div className="build-fields param-fields">
      {params.map((spec) => {
        if (spec.kind === 'member') {
          const raw = m.params?.[spec.key];
          const value = paramMemberValue(spec, typeof raw === 'string' ? raw : undefined, m.slotId);
          const options = memberParamOptions(team, m.slotId);
          return <label key={spec.key} title={spec.note ?? spec.label}>
            {spec.label}
            <select className="ctl" value={value}
              onChange={(e) => patch({ params: { ...m.params, [spec.key]: e.target.value } })}>
              {options.map((option) => <option key={option.slotId} value={option.slotId}>{option.label}</option>)}
            </select>
          </label>;
        }
        const rawNum = typeof m.params?.[spec.key] === 'number' ? m.params[spec.key] as number : undefined;
        const value = paramValue(spec, rawNum);
        const onCommit = (next: number) => patch({ params: { ...m.params, [spec.key]: next } });
        if (spec.input === 'number') {
          return <label key={spec.key} title={spec.note ?? spec.label}>
            {spec.label}
            <NumericParamInput spec={spec} value={value} onCommit={onCommit} />
          </label>;
        }
        const step = spec.step ?? 1;
        const min = typeof spec.min === 'number' ? spec.min : 0;
        const max = typeof spec.max === 'number' ? spec.max : min;
        const options = Array.from({ length: (max - min) / step + 1 }, (_, i) => min + i * step);
        if (options.length === 2 && spec.optionLabels?.[min] === '否' && spec.optionLabels?.[max] === '是') {
          return <div className="param-toggle" key={spec.key} title={spec.note ?? spec.label}>
            {spec.label}
            <button type="button" role="switch" className="grade-switch" aria-label={spec.label}
              aria-checked={value === max} onClick={() => onCommit(value === max ? min : max)}>
              <span className="grade-track" />{value === max ? '是' : '否'}
            </button>
          </div>;
        }
        return <label key={spec.key} title={spec.note ?? spec.label}>
          {spec.label}
          <select className="ctl" value={value} onChange={(e) => onCommit(Number(e.target.value))}>
            {options.map((value) => <option key={value} value={value}>{spec.optionLabels?.[value] ?? value}</option>)}
          </select>
        </label>;
      })}
    </div>}
    {m.operatorId && hint.note && <p className="build-note">{hint.note}</p>}
    <div className="expanded-gear" aria-label={`${name}的装备`}>
      {m.equipment.map((item, index) => {
        const def = store.getEquipment(item.itemId);
        const title = def?.name ?? item.itemId;
        const desc = item.grade === 2 ? def?.desc?.gold ?? def?.desc?.basic : def?.desc?.basic ?? def?.desc?.gold;
        const tip = <EquippedTip itemId={item.itemId} grade={item.grade} />;
        const art = <>
          <span className="gear-slot-box" data-grade={item.grade}>
            <ItemArt kind="equipment" name={title} />
            <GearGradeBadge grade={item.grade} />
          </span>
          <span className="gear-slot-name" title={title}>{title}</span>
        </>;
        return <div key={index} className="equipped" data-grade={item.grade}>
          {hoverCapable ? (
            <Popover content={tip} placement="right" mouseEnterDelay={0.25}
              overlayClassName="gear-popover" destroyOnHidden>
              <button type="button" className="equipped-art"
                aria-label={desc ? `更换装备 · ${title}：${stripRichText(desc)}` : `更换装备 · ${title}`}
                onClick={() => pickGear(index)}>
                {art}
              </button>
            </Popover>
          ) : (
            <>
              <button type="button" className="equipped-art"
                aria-label={desc ? `更换装备 · ${title}：${stripRichText(desc)}` : `更换装备 · ${title}`}
                onClick={() => pickGear(index)}>
                {art}
              </button>
              <Popover content={tip} trigger="click" placement="right"
                overlayClassName="gear-popover" destroyOnHidden>
                <button type="button" className="equipped-info" aria-label={`查看${title}说明`}
                  title="装备说明" onClick={(event) => event.stopPropagation()}>
                  <InfoOutlined aria-hidden="true" />
                </button>
              </Popover>
            </>
          )}
          {canSwitchGrade(def)
            ? <GradeSwitch grade={item.grade} label={`${title}金色品质`} className="equipment-grade"
                onChange={(grade) => setGearGrade(index, grade)} />
            : <span className="fixed-grade">{item.grade === 2 ? '金色' : '普通'}</span>}
        </div>;
      })}
      <button className="expanded-gear-add" type="button" title="添加装备" aria-label="添加装备"
        onClick={() => pickGear(m.equipment.length)}>
        <PlusOutlined />
      </button>
    </div>
  </article>;
}

/**
 * 干员编辑弹窗内容：完整配装 + 识别信息。
 * 换人沿用同一个「选择干员」弹窗，改完立刻回到当前工作区重算。
 */
export function MemberEditor({ dps, member: m, team, duplicateIndex, patch, pickOperator, pickGear, setGearGrade, removeGear, remove, onInspect }: {
  dps?: number; member: DraftMember; team: readonly DraftMember[]; duplicateIndex?: number;
  patch: (patch: Partial<DraftMember>) => void;
  pickOperator: () => void; pickGear: (index: number) => void;
  setGearGrade: (index: number, grade: 1 | 2) => void; removeGear: (index: number) => void;
  remove: () => void;
  onInspect?: () => void;
}) {
  const operator = m.operatorId ? store.getOperator(m.operatorId) : undefined;
  const name = operator?.name ?? m.operatorName ?? '待选择干员';
  const bonds = m.operatorId ? bondsByOperator.get(m.operatorId) ?? [] : [];
  const skills = skillOptions(m);
  const hint = skillHint(m);
  const modules = operatorModules(m.operatorId);
  const params = operatorParams(m);
  const kit = m.operatorId ? getOperatorKit(m.operatorId) : undefined;
  const moduleId = m.modules[0] ?? kit?.defaultModule ?? '';
  const selectedModule = m.moduleStage === 0 ? '' : moduleId;
  const maxStage = modules.find((mod) => mod.id === moduleId)?.stages ?? 3;
  const warnings = m.warnings.filter((warning) => warning.level === 'warn');
  const away = m.away === true;

  return <aside className="member-editor" id="member-editor" aria-label={`编辑 ${name}`}>
    <header className="me-head">
      <button type="button" className="me-identity" onClick={pickOperator} title="更换干员">
        <Portrait id={m.operatorId} golden={m.state === 'golden'} />
        <span className="me-name">
          <strong>{name}{duplicateIndex ? <span className="member-dup">#{duplicateIndex}</span> : null}</strong>
          <small><SwapOutlined aria-hidden="true" /> 更换干员</small>
        </span>
      </button>
      {!away && <MemberDps value={dps} onInspect={onInspect} />}
      <GradeSwitch grade={m.state === 'golden' ? 2 : 1}
        onChange={(grade) => patch({ state: grade === 2 ? 'golden' : 'normal' })}
        label={`${name}档位`} className="card-grade" goldenLabel="精锐" />
    </header>
    <div className="me-scroll">
      <div className="me-actions">
        <div className="me-actions-group">
          <button type="button" className="text-action" onClick={() => patch({ away: !away })}>
            {away ? <><LoginOutlined /> 归队</> : <><LogoutOutlined /> 暂离</>}
          </button>
          {onInspect && <button type="button" className="text-action" onClick={onInspect}
            title="查看伤害明细" aria-label={`查看${name}伤害明细`}>
            <BarChartOutlined /> 伤害明细
          </button>}
        </div>
        <button type="button" className="text-action danger" onClick={remove}><DeleteOutlined /> 移除干员</button>
      </div>

      {(bonds.length > 0 || m.tier || supportTiers(m.operatorId) || warnings.length > 0) && <div className="me-tags">
        <SupportTier member={m} name={name} patch={patch} />
        {bonds.map((id) => <span className="bond-tag" key={id}>
          <ItemArt kind="covenants" name={id} />{store.getCovenant(id)?.name ?? id}</span>)}
        {warnings.length > 0 && <span className="bond-tag me-warn-tag"><WarningOutlined /> {warnings.length} 条告警</span>}
      </div>}

      <div className="me-sections">
      <section className="me-section">
        <h3>技能</h3>
        <SkillPicker size="lg" showLabels options={skills} value={m.activeSkill}
          onChange={(id) => patch({ activeSkill: id })} />
        {hint.note && <p className="me-hint warn">{hint.note}</p>}
      </section>

      <section className="me-section">
        <h3>模组</h3>
        <div className="me-fields">
          <ModulePicker size="lg" showLabels options={modules} value={selectedModule}
            disabled={m.state !== 'golden'} onChange={(id) => {
              const mod = modules.find((candidate) => candidate.id === id);
              const stage = m.moduleStage || defaultProgress(m.state, m.operatorId, m.tier).moduleStage;
              patch(mod ? { modules: [mod.id], moduleStage: Math.min(mod.stages, stage) as DraftMember['moduleStage'] }
                : { modules: [], moduleStage: 0 });
            }} />
          {m.state === 'golden' && modules.length > 0 && <label>等级<select className="ctl" value={m.moduleStage}
            onChange={(e) => patch({ moduleStage: Number(e.target.value) as DraftMember['moduleStage'] })}>
            {['无', 'I', 'II', 'III'].map((text, index) => <option key={text} value={index} disabled={index > maxStage}>{text}</option>)}
          </select></label>}
        </div>
        {m.state !== 'golden' && <p className="me-hint">精锐后可装备模组。</p>}
        {m.state === 'golden' && kit && modules.length === 0 && <p className="me-hint">该干员没有可选模组。</p>}
      </section>

      {params.length > 0 && <section className="me-section">
        <h3>建模参数</h3>
        <div className="me-fields param-fields">
          {params.map((spec) => {
            if (spec.kind === 'member') {
              const raw = m.params?.[spec.key];
              const value = paramMemberValue(spec, typeof raw === 'string' ? raw : undefined, m.slotId);
              const options = memberParamOptions(team, m.slotId);
              return <label key={spec.key} title={spec.note ?? spec.label}>
                {spec.label}
                <select className="ctl" value={value}
                  onChange={(e) => patch({ params: { ...m.params, [spec.key]: e.target.value } })}>
                  {options.map((option) => <option key={option.slotId} value={option.slotId}>{option.label}</option>)}
                </select>
              </label>;
            }
            const rawNum = typeof m.params?.[spec.key] === 'number' ? m.params[spec.key] as number : undefined;
            const value = paramValue(spec, rawNum);
            const onCommit = (next: number) => patch({ params: { ...m.params, [spec.key]: next } });
            if (spec.input === 'number') {
              return <label key={spec.key} title={spec.note ?? spec.label}>
                {spec.label}
                <NumericParamInput spec={spec} value={value} onCommit={onCommit} />
              </label>;
            }
            const step = spec.step ?? 1;
            const min = typeof spec.min === 'number' ? spec.min : 0;
            const max = typeof spec.max === 'number' ? spec.max : min;
            const options = Array.from({ length: (max - min) / step + 1 }, (_, i) => min + i * step);
            return <label key={spec.key} title={spec.note ?? spec.label}>
              {spec.label}
              <select className="ctl" value={value} onChange={(e) => onCommit(Number(e.target.value))}>
                {options.map((value) => <option key={value} value={value}>{spec.optionLabels?.[value] ?? value}</option>)}
              </select>
            </label>;
          })}
        </div>
      </section>}

      <section className="me-section">
        <h3>装备 <span>图标更换 · 开关切品质</span></h3>
        <div className="gear-edit-list">
          {m.equipment.map((item, index) => {
            const def = store.getEquipment(item.itemId);
            const title = def?.name ?? item.itemId;
            return <div className="gear-edit-row" data-grade={item.grade} key={index}>
              <button type="button" className="gear-edit-main" title={`更换装备：${title}`} onClick={() => pickGear(index)}>
                <ItemArt kind="equipment" name={title} />
                <span className="gear-edit-name"><strong>{title}</strong></span>
                <SwapOutlined className="gear-edit-swap" aria-hidden="true" />
              </button>
              {canSwitchGrade(def)
                ? <GradeSwitch grade={item.grade} label={`${title}金色品质`} className="gear-edit-grade"
                    onChange={(grade) => setGearGrade(index, grade)} />
                : <span className="fixed-grade">{item.grade === 2 ? '金色' : '普通'}</span>}
              <button type="button" className="icon-control gear-edit-remove" aria-label={`移除${title}`} title="移除装备"
                onClick={() => removeGear(index)}><DeleteOutlined /></button>
            </div>;
          })}
          <button type="button" className="gear-edit-add" onClick={() => pickGear(m.equipment.length)}>
            <PlusOutlined /> 添加装备
          </button>
        </div>
      </section>

      {(warnings.length > 0 || m.origin === 'cv') && <section className="me-section">
        <h3>识别信息</h3>
        <div className="me-confidence">
          <span>干员 {Math.round(m.confidence * 100)}%</span>
          {m.stateConfidence > 0 && <span>档位 {Math.round(m.stateConfidence * 100)}%</span>}
          {m.equipment.map((_, i) => <span key={i}>装备 {i + 1} {Math.round((m.equipmentConfidence[i] ?? 0) * 100)}%</span>)}
        </div>
        {warnings.length > 0 && <ul className="me-warnings">
          {warnings.map((warning) => <li key={warning.text}>{warning.text}</li>)}
        </ul>}
      </section>}
      </div>
    </div>
  </aside>;
}

export function EmptyLineup({ add, demo }: { add: () => void; demo: () => void }) {
  return <div className="empty-lineup">
    <div className="empty-lineup-art" aria-hidden="true"><span><AppstoreOutlined /></span><span><TeamOutlined /></span><span><AppstoreOutlined /></span></div>
    <strong>编队尚未配置</strong>
    <p>从干员库选择头像，拖入战报截图，或按 Ctrl+V 粘贴。</p>
    <div><button type="button" className="action primary" onClick={add}><PlusOutlined /> 添加干员</button>
      <button type="button" className="action" onClick={demo}>载入示例</button></div>
  </div>;
}

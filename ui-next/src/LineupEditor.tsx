import { AppstoreOutlined, InfoOutlined, LoginOutlined, LogoutOutlined, PlusOutlined, SwapOutlined, TeamOutlined, WarningOutlined, CloseOutlined } from '@ant-design/icons';
import { Popover } from 'antd';
import { useState } from 'react';
import { useHoverCapable } from './components/HoverCapable.tsx';
import type { ParamSpec } from '../../src/attack/builtin/operators/types.ts';
import { getOperatorKit } from '../../src/data/kits.ts';
import { store } from './api/engine.ts';
import { memberParamOptions, operatorModules, operatorParams, paramMemberValue, paramValue, skillHint, skillOptions } from './components/LoadoutFields.ts';
import { Tip } from './components/Tooltip.tsx';
import { defaultProgress, type DraftMember } from './state/draft.ts';
import { GradeSwitch } from './Catalog.tsx';
import { bondsByOperator } from './lineup.ts';
import { renderRichText, stripRichText } from './richText.tsx';
import { ItemArt, Portrait } from './visuals.tsx';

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

export function MemberCard({ member: m, team, duplicateIndex, patch, pickOperator, pickGear, setGearGrade, remove }: {
  member: DraftMember; team: readonly DraftMember[]; duplicateIndex?: number; patch: (patch: Partial<DraftMember>) => void;
  pickOperator: () => void; pickGear: (index: number) => void;
  setGearGrade: (index: number, grade: 1 | 2) => void; remove: () => void;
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
  const maxStage = modules.find((mod) => mod.id === moduleId)?.stages ?? 3;
  const warnings = m.warnings.filter((warning) => warning.level === 'warn');
  const away = m.away === true;
  // 精细指针（鼠标）才走 hover 浮层；触屏用点击浮层，避免一次点按同时开选择器和描述。
  const hoverCapable = useHoverCapable();

  return <article className="member-card" data-golden={m.state === 'golden'} data-away={away} id={`member-${m.slotId}`}>
    <header className="member-head">
      <button type="button" className="member-identity" onClick={pickOperator} aria-label={`选择干员 · ${name}`}>
        <Portrait id={m.operatorId} golden={m.state === 'golden'} />
        <span className="member-name"><strong>{name}</strong>{duplicateIndex ? <span className="member-dup" title="同名干员编号">#{duplicateIndex}</span> : null}<SwapOutlined aria-hidden="true" /></span>
      </button>
      <GradeSwitch grade={m.state === 'golden' ? 2 : 1} onChange={(grade) => patch({ state: grade === 2 ? 'golden' : 'normal' })}
        label={`${name}档位`} />
      <button type="button" className="icon-control away-control" data-away={away}
        title={away ? '归队' : '暂离'}
        aria-label={away ? `${name}归队` : `${name}暂离`}
        aria-pressed={away}
        onClick={() => patch({ away: !away })}>
        {away ? <LoginOutlined /> : <LogoutOutlined />}
      </button>
      <button type="button" className="icon-control remove-control" title="移除干员" aria-label={`移除${name}`} onClick={remove}><CloseOutlined /></button>
    </header>
    {(away || m.tier || bonds.length > 0 || warnings.length > 0 || m.origin === 'cv') && <div className="member-bonds">
      {away && <span className="bond-tag member-away-tag" title="暂离：不参与战斗，仍计入盟约人数">暂离</span>}
      {m.tier && <span className="bond-tag">{m.tier === 5 ? 'V' : 'VI'} 阶</span>}
      {bonds.map((id) => <span className="bond-tag" key={id}><ItemArt kind="covenants" name={id} />{store.getCovenant(id)?.name ?? id}</span>)}
      {(warnings.length > 0 || m.origin === 'cv') && <Tip content={
        <div><div>干员 {Math.round(m.confidence * 100)}% · 档位 {Math.round(m.stateConfidence * 100)}%</div>
          {m.equipmentConfidence.map((value, i) => <div key={i}>装备 {i + 1} · {Math.round(value * 100)}%</div>)}
          {warnings.map((warning) => <div key={warning.text}>{warning.text}</div>)}
        </div>
      }><span tabIndex={0} className={warnings.length ? 'cv-warning' : 'cv-confidence'}>
        {warnings.length ? <><WarningOutlined /> 核对</> : '已识别'}
      </span></Tip>}
    </div>}
    <div className="build-fields">
      {kit?.diyTiers && <label>等阶<select className="ctl"
        value={m.tier ?? ''} onChange={(event) => patch({ tier: event.target.value === '5' ? 5 : 6 })}>
        {m.tier == null && <option value="" disabled>按模组等级</option>}
        {kit.diyTiers.map((tier) => <option key={tier} value={tier}>{tier === 5 ? 'Ⅴ' : 'Ⅵ'} 阶</option>)}
      </select></label>}
      <label className="skill-field">技能<select className="ctl" value={m.activeSkill ?? ''} onChange={(e) => patch({ activeSkill: e.target.value || null })}>
        <option value="">默认技能</option>
        {skills.map((skill) => <option key={skill.id} value={skill.id}>{skill.label}</option>)}
      </select></label>
      {kit && modules.length > 0 && <label>模组<select className="ctl" disabled={m.state !== 'golden'}
        value={m.moduleStage === 0 ? '' : moduleId} onChange={(e) => {
          const mod = modules.find((candidate) => candidate.id === e.target.value);
          const stage = m.moduleStage || defaultProgress(m.state, m.operatorId, m.tier).moduleStage;
          patch(mod ? { modules: [mod.id], moduleStage: Math.min(mod.stages, stage) as DraftMember['moduleStage'] }
            : { modules: [], moduleStage: 0 });
        }}>
        <option value="">无模组</option>{modules.map((mod) => <option key={mod.id} value={mod.id}>{mod.type} · {mod.name}</option>)}
      </select></label>}
      <label className="stage-field">模组等级<select className="ctl" value={m.moduleStage}
        disabled={m.state !== 'golden' || !m.operatorId || (kit !== undefined && modules.length === 0)}
        onChange={(e) => patch({ moduleStage: Number(e.target.value) as DraftMember['moduleStage'] })}>
        {['无', 'I', 'II', 'III'].map((text, index) => <option key={text} value={index} disabled={index > maxStage}>{text}</option>)}
      </select></label>
    </div>
    {params.length > 0 && <div className="build-fields param-fields">
      {params.map((spec) => {
        if (spec.kind === 'member') {
          const raw = m.params?.[spec.key];
          const options = memberParamOptions(team, m.slotId);
          const value = paramMemberValue(spec, typeof raw === 'string' ? raw : undefined, m.slotId,
            options.map((option) => option.slotId));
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
    </div>}
    {m.operatorId && hint.note && <p className="build-note">{hint.note}</p>}
    <div className="member-gear" aria-label={`${name}的装备`}>
      {m.equipment.map((item, index) => {
        const def = store.getEquipment(item.itemId);
        const title = def?.name ?? item.itemId;
        const desc = item.grade === 2 ? def?.desc?.gold ?? def?.desc?.basic : def?.desc?.basic ?? def?.desc?.gold;
        const tip = <EquippedTip itemId={item.itemId} grade={item.grade} />;
        return <div key={index} className="equipped" data-grade={item.grade}>
          {hoverCapable ? (
            // 鼠标：悬停看描述，点击打开选择器（保持原有行为）。
            <Popover content={tip} placement="right"
              mouseEnterDelay={0.25} overlayClassName="gear-popover" destroyTooltipOnHide>
              <button type="button" className="equipped-art"
                aria-label={desc ? `更换装备 · ${title}：${stripRichText(desc)}` : `更换装备 · ${title}`}
                onClick={() => pickGear(index)}>
                <ItemArt kind="equipment" name={title} /><span>{title}</span>
              </button>
            </Popover>
          ) : (
            // 触屏：点装备只打开选择器；描述改由角落的信息按钮按需查看。
            <>
              <button type="button" className="equipped-art"
                aria-label={desc ? `更换装备 · ${title}：${stripRichText(desc)}` : `更换装备 · ${title}`}
                onClick={() => pickGear(index)}>
                <ItemArt kind="equipment" name={title} /><span>{title}</span>
              </button>
              <Popover content={tip} trigger="click" placement="right"
                overlayClassName="gear-popover" destroyTooltipOnHide>
                <button type="button" className="equipped-info" aria-label={`查看${title}说明`}
                  title="装备说明"
                  onClick={(event) => event.stopPropagation()}>
                  <InfoOutlined aria-hidden="true" />
                </button>
              </Popover>
            </>
          )}
          <GradeSwitch grade={item.grade} label={`${title}金色品质`} className="equipment-grade"
            onChange={(grade) => setGearGrade(index, grade)} />
        </div>;
      })}
      <button className="gear-add" type="button" onClick={() => pickGear(m.equipment.length)}><PlusOutlined /><span>装备</span></button>
    </div>
  </article>;
}

export function EmptyLineup({ add, demo }: { add: () => void; demo: () => void }) {
  return <div className="empty-lineup">
    <div className="empty-lineup-art" aria-hidden="true"><span><AppstoreOutlined /></span><span><TeamOutlined /></span><span><AppstoreOutlined /></span></div>
    <strong>队伍尚未配置</strong>
    <p>从干员库选择头像，或载入示例编队。</p>
    <div><button type="button" className="action primary" onClick={add}><PlusOutlined /> 添加干员</button>
      <button type="button" className="action" onClick={demo}>载入示例</button></div>
  </div>;
}

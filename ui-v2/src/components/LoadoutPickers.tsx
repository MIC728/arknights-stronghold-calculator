import loadoutTiles from '../art/loadout-tiles.json';
import { getOperatorKit } from '../../../src/data/kits.ts';
import type { DraftMember } from '../state/draft.ts';
import { LoadoutIcon } from '../visuals.tsx';
import type { ModulePick } from './LoadoutFields.ts';

const moduleMeta = (loadoutTiles as {
  moduleMeta?: Record<string, { icon: string; color: string; type: string }>;
}).moduleMeta ?? {};

/** UI 里的技能 id 是 `tocka.s1.r7`，客户端图标名是 `skchr_tocka_1`。 */
function skillIconId(id: string): string {
  const parts = id.split('.');
  if (parts.length !== 3 || !parts[1]?.startsWith('s')) return id;
  return `skchr_${parts[0]}_${parts[1].slice(1)}`;
}

function skillShortLabel(label: string): string {
  return label.replace(/（[^）]*）$/, '');
}

/** 卡片上的配装摘要：只显示当前技能和当前模组，单独一行；点击直接切下一个。 */
export function LoadoutSummary({ member, skills, modules, size = 'sm', onSkillChange, onModuleChange }: {
  member: DraftMember;
  skills: readonly { id: string; label: string; icon?: string }[];
  modules: readonly ModulePick[];
  size?: 'sm' | 'md';
  onSkillChange?: (id: string) => void;
  onModuleChange?: (id: string) => void;
}) {
  const kit = member.operatorId ? getOperatorKit(member.operatorId) : undefined;
  const defaultIndex = Math.max(0, (kit?.defaultSkill ?? 1) - 1);
  const selectedSkill = skills.find((skill) => skill.id === member.activeSkill)
    ?? skills[defaultIndex] ?? skills[0];
  const skillIndex = selectedSkill ? skills.findIndex((skill) => skill.id === selectedSkill.id) + 1 : 0;
  const selectedModuleId = member.moduleStage === 0 ? '' : (member.modules[0] ?? kit?.defaultModule ?? '');
  const module = modules.find((candidate) => candidate.id === selectedModuleId);
  const meta = module ? moduleMeta[module.id] : undefined;
  const typeText = meta?.type || module?.type || '';
  const moduleText = module ? (typeText ? `${typeText}模` : '模组') : '无模';
  const skillTitle = selectedSkill ? `技能 ${selectedSkill.label}` : '技能未选择';
  const moduleTitle = module ? `模组 ${module.name}` : '无模组';

  const skillHint = onSkillChange ? skillTitle + ' · 点击切换技能' : skillTitle;
  const moduleHint = onModuleChange ? moduleTitle + ' · 点击切换模组' : moduleTitle;
  const nextSkill = () => {
    if (!onSkillChange || !skills.length) return;
    const index = selectedSkill ? skills.findIndex((skill) => skill.id === selectedSkill.id) : -1;
    const next = skills[(index + 1) % skills.length];
    if (next) onSkillChange(next.id);
  };
  const nextModule = () => {
    if (!onModuleChange) return;
    const ids = ['', ...modules.map((candidate) => candidate.id)];
    const index = ids.indexOf(selectedModuleId);
    onModuleChange(ids[(index + 1) % ids.length] ?? '');
  };

  return <div className={`loadout-summary ${size}`}>
    <button type="button" className="loadout-summary-item" disabled={!onSkillChange || !skills.length}
      title={skillHint} aria-label={skillHint} onClick={nextSkill}>
      {selectedSkill
        ? <LoadoutIcon kind="skill" id={selectedSkill.icon ?? skillIconId(selectedSkill.id)} />
        : <span className="loadout-mini-empty" aria-hidden="true" />}
      <span className="loadout-summary-text">{selectedSkill ? `S${skillIndex}` : '无技'}</span>
    </button>
    <span className="loadout-summary-divider" aria-hidden="true" />
    <button type="button" className="loadout-summary-item" disabled={!onModuleChange || !modules.length}
      title={moduleHint} aria-label={moduleHint} onClick={nextModule}>
      {module
        ? <span className="loadout-summary-module"><LoadoutIcon kind="module-type" id={meta?.icon ?? ''} /></span>
        : <span className="loadout-mini-empty" aria-hidden="true" />}
      <span className="loadout-summary-text">{moduleText}</span>
    </button>
  </div>;
}

export function SkillPicker({ options, value, onChange, size = 'md', showLabels = false }: {
  options: readonly { id: string; label: string; icon?: string }[];
  value: string | null;
  onChange: (id: string) => void;
  size?: 'sm' | 'md' | 'lg';
  showLabels?: boolean;
}) {
  return <div className={`loadout-picker ${size}${showLabels ? ' show-labels' : ''}`} role="group" aria-label="技能">
    {options.map((skill) => <button type="button" className="loadout-tile skill-tile"
      key={skill.id} aria-pressed={value === skill.id} title={skill.label} aria-label={skill.label}
      onClick={() => onChange(skill.id)}>
      <LoadoutIcon kind="skill" id={skill.icon ?? skillIconId(skill.id)} />
      {showLabels && <span className="loadout-tile-label">{skillShortLabel(skill.label)}</span>}
    </button>)}
  </div>;
}

export function ModulePicker({ options, value, onChange, size = 'md', showLabels = false, disabled = false }: {
  options: readonly ModulePick[];
  value: string;
  onChange: (id: string) => void;
  size?: 'sm' | 'md' | 'lg';
  showLabels?: boolean;
  disabled?: boolean;
}) {
  // 固定顺序：按数据里的模组顺序展示，无模组空槽固定在最后；不随选择重排。
  return <div className={`loadout-picker ${size}${showLabels ? ' show-labels' : ''}`} role="group" aria-label="模组">
    {options.map((module) => {
      const meta = moduleMeta[module.id] ?? { icon: '', color: 'grey', type: module.type };
      const label = meta.type ? `${meta.type} · ${module.name}` : module.name;
      return <button type="button" className="loadout-tile module-tile"
        key={module.id} data-type={meta.type} data-color={meta.color} aria-pressed={value === module.id}
        title={label} aria-label={label} disabled={disabled} onClick={() => onChange(module.id)}>
        <LoadoutIcon kind="module-type" id={meta.icon} />
        {showLabels && <span className="loadout-tile-label">{module.name}</span>}
      </button>;
    })}
    <button type="button" className="loadout-tile module-tile is-empty" aria-pressed={value === ''}
      title="无模组" aria-label="无模组" disabled={disabled} onClick={() => onChange('')}>
      <span className="loadout-empty" aria-hidden="true" />
      {showLabels && <span className="loadout-tile-label">无模组</span>}
    </button>
  </div>;
}

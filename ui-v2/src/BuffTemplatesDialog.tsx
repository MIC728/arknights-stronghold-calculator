import { useMemo, useState } from 'react';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { presetOf, supportsFlatStage, unitText } from './buff-presets.ts';
import type { BuffTemplate, BuffTemplateBuff } from './buff-templates.ts';
import {
  BUILTIN_BUFF_TEMPLATES, addCustomBuffTemplate, createTemplateFromBuffs, deleteCustomBuffTemplate,
  draftBuffsFromTemplate, loadCustomBuffTemplates, templateBuffFromDraft,
} from './buff-templates.ts';
import type { Draft, DraftBuff } from './state/draft.ts';

/** 一条模版缓冲 → 简短可读摘要：`攻击力提升 +20%`。 */
function buffSummary(buff: BuffTemplateBuff): string {
  const preset = presetOf(buff.presetId);
  if (!preset) return buff.presetId;
  const mode: 'percent' | 'flat' = buff.valueMode ?? 'percent';
  const unit = unitText(preset, mode);
  const value = preset.unit === 'switch' ? '' : `${buff.value}${unit}`;
  const stage = mode === 'flat' && supportsFlatStage(preset)
    ? (buff.flatStage === 'final' ? '·最终加算' : '·加在白值') : '';
  return value ? `${preset.label} +${value}${stage}` : preset.label;
}

function TemplateCard({ template, onApply, onDelete }: {
  template: BuffTemplate;
  onApply: (template: BuffTemplate) => void;
  onDelete?: (id: string) => void;
}) {
  // 摘要压成一行（紧凑换行），不再逐条带项目符号。
  const summary = template.buffs.map(buffSummary).join(' · ');
  return <article className="buff-template-card" data-builtin={template.builtin || undefined}>
    <div className="buff-template-head">
      <strong className="buff-template-title" title={template.name}>{template.name}</strong>
      <div className="buff-template-actions">
        <button type="button" className="action" onClick={() => onApply(template)}><PlusOutlined /> 应用</button>
        {onDelete && <button type="button" className="icon-control remove-control" aria-label={`删除模板 ${template.name}`}
          title="删除模板" onClick={() => onDelete(template.id)}><DeleteOutlined /></button>}
      </div>
    </div>
    <p className="buff-template-summary" title={summary}>{summary}</p>
  </article>;
}

/**
 * 常用模版弹窗：内置 Buff 组 + 用户自定义 Buff 组。
 * 应用模版只把克隆出来的新 buff 追加到当前编队，不替换现有 buff；
 * 自定义模版只存 localStorage，从不进入分享链接。
 */
export function BuffTemplatesDialog({ draft, onApply, onClose }: {
  draft: Draft;
  onApply: (buffs: DraftBuff[]) => void;
  onClose: () => void;
}) {
  const [custom, setCustom] = useState<BuffTemplate[]>(() => loadCustomBuffTemplates());
  const [name, setName] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const currentBuffs = draft.buffs ?? [];
  // 至少一条合法缓冲才允许「保存当前为模版」。
  const canSave = currentBuffs.some((b) => templateBuffFromDraft(b) !== null);
  const builtin = useMemo(() => BUILTIN_BUFF_TEMPLATES, []);

  function handleApply(template: BuffTemplate) {
    const fresh = draftBuffsFromTemplate(template);
    if (!fresh.length) return;
    onApply(fresh);
    setMessage(`已应用「${template.name}」· 追加 ${fresh.length} 条 Buff`);
  }

  function handleSave() {
    const trimmed = name.trim();
    if (!trimmed || !canSave) return;
    const template = createTemplateFromBuffs(trimmed, currentBuffs);
    if (!template) return;
    setCustom(addCustomBuffTemplate(template));
    setName('');
    setMessage(`已保存模板「${template.name}」`);
  }

  function handleDelete(id: string) {
    setCustom(deleteCustomBuffTemplate(id));
  }

  return <div className="buff-templates">
    <section className="buff-templates-section" aria-label="内置 Buff 组">
      <h3 className="buff-templates-section-title">内置 Buff 组</h3>
      <div className="buff-template-grid">{builtin.map((template) => <TemplateCard key={template.id} template={template} onApply={handleApply} />)}</div>
    </section>

    <section className="buff-templates-section" aria-label="我的 Buff 组">
      <h3 className="buff-templates-section-title">我的 Buff 组 <span>{custom.length}</span></h3>
      {custom.length
        ? <div className="buff-template-grid">{custom.map((template) => <TemplateCard key={template.id} template={template}
          onApply={handleApply} onDelete={handleDelete} />)}</div>
        : <p className="buff-template-empty">还没有自定义 Buff 组。把当前 Buff 存成一组即可。</p>}

      <div className="buff-template-save">
        <input className="ctl" type="text" placeholder="给这组 Buff 命名" value={name}
          maxLength={60} aria-label="自定义模板名称" onChange={(event) => setName(event.currentTarget.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); handleSave(); } }} />
        <button type="button" className="action" disabled={!canSave || !name.trim()} onClick={handleSave}>保存当前 Buff</button>
      </div>
      {!canSave && <p className="buff-template-note">当前没有可保存的 Buff。</p>}
    </section>

    {message && <p className="buff-templates-status" role="status">{message}</p>}

    <div className="buff-dialog-actions">
      <button type="button" className="action primary" onClick={onClose}>完成</button>
    </div>
  </div>;
}

import { getOperatorKit } from '../../src/data/kits.ts';
import type { PotentialStats } from '../../src/data/types.ts';
import { store } from './api/engine.ts';
import { Portrait } from './visuals.tsx';
import { defaultMemberCultivationTier } from './state/draft.ts';
import type { Draft, DraftMember } from './state/draft.ts';

/** 潜力统计 → 非零条目摘要，例如「攻击 +32 · 攻速 +7」。 */
function potentialEffectsText(stats: PotentialStats | undefined): string {
  if (!stats) return '';
  const parts: string[] = [];
  if (stats.atk) parts.push(`攻击 +${stats.atk}`);
  if (stats.hp) parts.push(`生命 +${stats.hp}`);
  if (stats.def) parts.push(`防御 +${stats.def}`);
  if (stats.res) parts.push(`法抗 +${stats.res}`);
  if (stats.aspd) parts.push(`攻速 +${stats.aspd}`);
  return parts.join(' · ');
}

/** 某干员在潜力 p 档的累计白值；缺数据/超范围时返回 undefined。 */
function potentialStatsOf(operatorId: string | null, potential: number): PotentialStats | undefined {
  if (!operatorId) return undefined;
  const entry = store.getPotential(operatorId);
  if (!entry) return undefined;
  const p = Math.max(0, Math.min(entry.max, potential));
  return entry.stats[p];
}

/** 某干员最高潜力（原型/暴躁铁皮等为 0）。 */
function potentialMaxOf(operatorId: string | null): number {
  if (!operatorId) return 0;
  return store.getPotential(operatorId)?.max ?? 0;
}

/**
 * 游戏内显示潜能1–6；内部 potential 0–5，0 = 潜能1（无提升），5 = 潜能6（满潜）。
 * 分享/存档继续使用内部 0–5，不能把显示值直接写回。
 */
function potentialLabel(potential: number): string {
  const level = Math.max(1, Math.min(6, Math.floor(potential) + 1));
  if (level === 1) return '1 潜（无提升）';
  if (level === 6) return '6 潜（满潜）';
  return `${level} 潜`;
}

/** 自有养成档位标签，如「最高 · 攻10/防10/血10%」。 */
function tierLabel(cultivateNum: number): string {
  const tier = store.cultivationTiers.find((t) => t.cultivateNum === cultivateNum);
  if (!tier) return '无加成 · 0%';
  if (tier.atkPer === 0 && tier.defPer === 0 && tier.hpPer === 0 && cultivateNum === store.cultivationTiers.at(-1)?.cultivateNum) {
    return '无加成 · 0%';
  }
  const top = store.defaultCultivationTier().cultivateNum;
  const prefix = cultivateNum === top ? '最高' : cultivateNum === 2001 ? 'E2 1级' : cultivateNum === 1001 ? 'E1 1级' : `档 ${cultivateNum}`;
  return `${prefix} · 攻${tier.atkPer}/防${tier.defPer}/血${tier.hpPer}%`;
}

function isAcrbot(operatorId: string | null): boolean {
  return Boolean(operatorId && (operatorId === 'char_618_acrbot' || store.getPotential(operatorId)?.max === 0));
}

/** 该干员是否无自有养成（acrbot 等）。 */
function ownCultivationNone(operatorId: string | null): boolean {
  if (!operatorId) return false;
  return getOperatorKit(operatorId)?.ownCultivation === 'none';
}

export function PotentialDialog({ draft, onTeamPatch, onMemberPatch, onClose }: {
  draft: Draft;
  onTeamPatch: (patch: Partial<Pick<Draft, 'potentialMode' | 'teamPotential' | 'teamCultivationTier'>>) => void;
  onMemberPatch: (slotId: string, patch: Partial<DraftMember>) => void;
  onClose: () => void;
}) {
  const mode = draft.potentialMode ?? 'team';
  const teamPotential = draft.teamPotential ?? 0;
  const teamTier = draft.teamCultivationTier ?? store.defaultCultivationTier().cultivateNum;
  const members = draft.members.filter((m) => m.operatorId);

  return <div className="potential-dialog">
    <div className="potential-mode" role="group" aria-label="潜能配置模式">
      <button type="button" className="seg-btn" aria-pressed={mode === 'team'}
        onClick={() => onTeamPatch({ potentialMode: 'team' })}>全队统一</button>
      <button type="button" className="seg-btn" aria-pressed={mode === 'per'}
        onClick={() => onTeamPatch({ potentialMode: 'per' })}>逐个配置</button>
    </div>

    {mode === 'team'
      ? <div className="potential-team">
        <label className="potential-field">
          <span className="potential-field-label">全队潜能</span>
          <select className="ctl" value={teamPotential}
            onChange={(event) => onTeamPatch({ teamPotential: Number(event.target.value) })}>
            {Array.from({ length: 6 }, (_, p) => p).map((p) => <option key={p} value={p}>{potentialLabel(p)}</option>)}
          </select>
        </label>
        <label className="potential-field">
          <span className="potential-field-label">自有养成</span>
          <select className="ctl" value={teamTier}
            onChange={(event) => onTeamPatch({ teamCultivationTier: Number(event.target.value) })}>
            {store.cultivationTiers.map((tier) => <option key={tier.cultivateNum} value={tier.cultivateNum}>{tierLabel(tier.cultivateNum)}</option>)}
          </select>
        </label>
        <p className="potential-note">
          逐位应用潜能与养成，各干员仍受自身最高潜能限制（例如原型与暴躁铁皮最高 1 潜（无提升））。
          <br />暴躁铁皮（char_618_acrbot）不适用：无养成、无潜能。
        </p>
        <p className="potential-note potential-note-muted">
          全队默认：{potentialLabel(teamPotential)} · {tierLabel(teamTier)}。切换到「逐个配置」可为每个干员单独设置。
          设置会自动保存到本机偏好，并随分享链接一起发送。
        </p>
      </div>
      : <div className="potential-per">
        {!members.length && <p className="potential-empty">编队里还没有可配置的干员。</p>}
        {members.map((m) => {
          const max = potentialMaxOf(m.operatorId);
          const acrbot = isAcrbot(m.operatorId);
          const noOwn = ownCultivationNone(m.operatorId);
          const p = Math.max(0, Math.min(max, m.potential ?? 0));
          const cultivation = m.cultivationTier ?? defaultMemberCultivationTier(m.operatorId);
          const effects = potentialEffectsText(potentialStatsOf(m.operatorId, p));
          return <div className="potential-row" key={m.slotId}>
            <div className="potential-row-id">
              <Portrait id={m.operatorId} golden={m.state === 'golden'} />
              <span className="potential-row-name">
                <strong>{m.operatorName ?? store.getOperator(m.operatorId!)?.name ?? m.operatorId}</strong>
                {effects && <small>{effects}</small>}
              </span>
            </div>
            <label className="potential-row-field">
              <span>潜能</span>
              {acrbot
                ? <span className="potential-disabled" aria-label="潜能不适用">不适用</span>
                : <select className="ctl" disabled={max === 0} value={p}
                    aria-label="潜能"
                    onChange={(event) => onMemberPatch(m.slotId, { potential: Number(event.target.value) })}>
                    {Array.from({ length: max + 1 }, (_, i) => i).map((i) => <option key={i} value={i}>{potentialLabel(i)}</option>)}
                  </select>}
            </label>
            <label className="potential-row-field">
              <span>自有养成</span>
              {noOwn
                ? <span className="potential-disabled" aria-label="自有养成不适用">不适用</span>
                : <select className="ctl" value={cultivation}
                    aria-label="自有养成"
                    onChange={(event) => onMemberPatch(m.slotId, { cultivationTier: Number(event.target.value) })}>
                    {store.cultivationTiers.map((tier) => <option key={tier.cultivateNum} value={tier.cultivateNum}>{tierLabel(tier.cultivateNum)}</option>)}
                  </select>}
            </label>
          </div>;
        })}
      </div>}

    <div className="potential-actions">
      <button type="button" className="action primary" onClick={onClose}>完成</button>
    </div>
  </div>;
}

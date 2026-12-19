import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { bossImmunityLabels, bosses, modesForBoss, MAX_DURATION, MIN_DURATION, phaseLabel, selectedBoss, store } from './api/engine.ts';
import type { PhaseKind, ScenarioSettings, TargetDefense } from './api/engine.ts';
import { SPECIAL_HEAVY_HAMMERS } from '../../src/domain/equipment.ts';
import type { BossParty, BossSelection } from '../../src/data/bosses.ts';
import { applyBossPreference, loadBossPreference } from './lineup.ts';
import { Tip } from './components/Tooltip.tsx';

const defaultDurations = { boss: 240, wave: 55 };

/** 多人保留标准 / 险境 / 绝境 / 终极四档；单人只留规程等级 1–20（不含极速模拟）。 */
const MULTI_MODES = [
  { id: 'mode_multi_funny', name: '标准' },
  { id: 'mode_multi_normal', name: '险境' },
  { id: 'mode_multi_hard', name: '绝境' },
  { id: 'mode_multi_abyss', name: '终极' },
] as const;
const DEFAULT_PARTY: BossParty = 'multi';
const DEFAULT_MULTI_MODE = 'mode_multi_abyss';
const DEFAULT_SINGLE_MODE = 'mode_single_8';
const DEFAULT_PLAYERS = 4;
const DEFAULT_SINGLE_LEVEL = 8;
const MIN_SINGLE_LEVEL = 1;
const MAX_SINGLE_LEVEL = 20;

const singleLevelOf = (modeId: string): number | null => {
  const level = modeId.startsWith('mode_single_') ? Number(modeId.slice('mode_single_'.length)) : NaN;
  return Number.isInteger(level) && level >= MIN_SINGLE_LEVEL && level <= MAX_SINGLE_LEVEL ? level : null;
};

/** 当前选中的档位；拿不到时按 party 回退，保证多人默认终极、单人默认规程等级 8。 */
const partyOf = (selection: BossSelection | undefined): BossParty =>
  selection && modesForBoss(selection.bossId).find((mode) => mode.id === selection.modeId)?.party || DEFAULT_PARTY;

const playersOf = (selection: BossSelection | undefined): number =>
  Math.max(1, Math.min(4, Math.floor(selection?.players ?? DEFAULT_PLAYERS)));
const formatNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const formatPercent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });

function describeDefense(rule: TargetDefense): string {
  const trigger = rule.trigger;
  const when = !trigger ? '' : 'below' in trigger ? `生命低于 ${formatPercent.format(trigger.below)}时，`
    : `每次跌破 ${trigger.crossings.map((p) => formatPercent.format(p)).join('、')} 生命后 ${trigger.seconds} 秒内，`;
  const types = rule.types ? '物理和法术' : '全部';
  const effects = [
    ...(rule.dodge ? [`${types}闪避 ${formatPercent.format(rule.dodge)}`] : []),
    ...(rule.damageScale !== undefined ? [`${types}减伤 ${formatPercent.format(1 - rule.damageScale)}`] : []),
    ...(rule.defScale ? [`防御 +${formatPercent.format(rule.defScale - 1)}`] : []),
    ...(rule.resFlat ? [`法抗 +${rule.resFlat}`] : []),
  ];
  return when + effects.join('，');
}

/** 可被自动隐藏 / 记住「改过」的假设参数。相位、时长、目标防御、目标法抗是核心字段，不在此列。 */
export type ScenarioFieldKey =
  | 'elementBurstCoverage' | 'abnormalCoverage' | 'paralysisCoverage' | 'lethania6Aspd'
  | 'ursusKills' | 'ursusStacksPerKill' | 'steadfastUptime' | 'kazimierzExtraDeployments'
  | 'indomKnockoutInterval';

/** 当前编队里哪些假设参数会参与结算，由 Dashboard 按编队即时计算后传入。 */
export type ScenarioRelevance = Record<ScenarioFieldKey, boolean> & {
  /** 终极维式重锤是否在场；它不是数字字段，单独控制显隐。 */
  terminalHammer?: boolean;
};

/** 各假设参数的默认值：null 字段默认 null，乌萨斯击倒数默认 0。 */
const DEFAULT_SCENARIO_VALUES: Record<ScenarioFieldKey, number | null> = {
  elementBurstCoverage: null, abnormalCoverage: null, paralysisCoverage: null, lethania6Aspd: null,
  ursusKills: 0, ursusStacksPerKill: null, steadfastUptime: null,
  kazimierzExtraDeployments: null,
  indomKnockoutInterval: null,
};

/** 当前值是否偏离默认。可见性以此为准：恢复默认值后就自动收起（含载入的方案）。 */
const isNonDefault = (key: ScenarioFieldKey, settings: ScenarioSettings) =>
  (settings[key] ?? DEFAULT_SCENARIO_VALUES[key]) !== DEFAULT_SCENARIO_VALUES[key];

export function ScenarioControls({ settings, update, showUrsus, showSteadfast, relevance, showAll, onShowAll }: {
  settings: ScenarioSettings; update: (patch: Partial<ScenarioSettings>) => void; showUrsus: boolean; showSteadfast: boolean;
  relevance?: Partial<ScenarioRelevance>; showAll?: boolean; onShowAll?: (show: boolean) => void;
}) {
  const durations = useRef<Partial<Record<PhaseKind, number>>>({});
  function changePhase(phase: PhaseKind) {
    if (phase === settings.phase) return;
    durations.current[settings.phase] = settings.duration;
    update({ phase, duration: durations.current[phase] ?? defaultDurations[phase] });
  }

  // 假设参数只有在「与编队相关」「当前值偏离默认」或手动展开全部时才露出来，避免默认平铺一屏用不上的输入框。
  // 恢复默认值后即使改过也会自动收起（不再靠「改过」永久显示）。
  // 乌萨斯 / 三坚守相关度已并入 relevance（含 activationCount 调和），可见性不再单独看 showUrsus / showSteadfast。
  const relevant = (key: ScenarioFieldKey) => Boolean(relevance?.[key]) || (key.startsWith('ursus') && showUrsus)
    || (key === 'steadfastUptime' && showSteadfast);
  const visible = (key: ScenarioFieldKey) =>
    Boolean(showAll) || relevant(key) || isNonDefault(key, settings);
  const field = (key: ScenarioFieldKey, node: ReactNode) =>
    visible(key) ? <div className="scenario-slot" data-relevant={relevant(key)}>{node}</div> : null;
  const optionalKeys: ScenarioFieldKey[] = ['elementBurstCoverage', 'abnormalCoverage', 'paralysisCoverage', 'lethania6Aspd',
    'ursusKills', 'ursusStacksPerKill', 'steadfastUptime', 'kazimierzExtraDeployments', 'indomKnockoutInterval'];
  const hiddenCount = optionalKeys.filter((key) => !visible(key)).length;
  const selection = selectedBoss(settings);
  const boss = settings.boss;
  const terminalHammers = settings.terminalHammers ?? [...SPECIAL_HEAVY_HAMMERS];
  const selectedHammers = new Set(terminalHammers);
  const toggleHammer = (itemId: string) => {
    const next = new Set(selectedHammers);
    if (next.has(itemId)) next.delete(itemId); else next.add(itemId);
    update({ terminalHammers: [...next] });
  };
  const showTerminalHammer = Boolean(showAll || relevance?.terminalHammer || settings.terminalHammerMode === 'manual');
  const party = partyOf(boss);
  const players = playersOf(boss);
  const singleLevel = boss ? singleLevelOf(boss.modeId) ?? DEFAULT_SINGLE_LEVEL : DEFAULT_SINGLE_LEVEL;

  // 切换敌人时套用全局难度/人数偏好，而不是每个 boss 各记一套。
  function chooseBoss(bossId: string) {
    if (!bossId) { update({ boss: undefined }); return; }
    const preference = loadBossPreference();
    const next = applyBossPreference(bossId, {
      modeId: boss?.modeId ?? preference?.modeId ?? DEFAULT_MULTI_MODE,
      players: boss?.players ?? preference?.players ?? DEFAULT_PLAYERS,
    });
    if (next) update({ boss: { ...next, ...(boss?.condition !== undefined ? { condition: boss.condition } : {}) } });
  }

  function chooseParty(next: BossParty) {
    if (!boss || next === party) return;
    const available = modesForBoss(boss.bossId);
    // 切换 party 时同一档位没有对应 id，就用该 party 的默认档。
    const nextMode = next === 'multi' ? DEFAULT_MULTI_MODE : `mode_single_${singleLevel}`;
    const fallback = next === 'multi' ? DEFAULT_MULTI_MODE : DEFAULT_SINGLE_MODE;
    const modeId = available.some((mode) => mode.id === nextMode) ? nextMode : fallback;
    update({ boss: { bossId: boss.bossId, modeId, players, condition: boss.condition } });
  }

  function chooseLevel(level: number) {
    if (!boss) return;
    const id = `mode_single_${level}`;
    if (!modesForBoss(boss.bossId).some((mode) => mode.id === id)) return;
    update({ boss: { bossId: boss.bossId, modeId: id, players, condition: boss.condition } });
  }

  function choosePlayers(next: number) {
    if (!boss) return;
    update({ boss: { bossId: boss.bossId, modeId: boss.modeId, players: next, condition: boss.condition } });
  }

  return <>
    <div className="scenario-fields">
      <div className="scenario-field"><span>战斗相位</span><div className="switch" role="group" aria-label="战斗相位">
        {(['boss', 'wave'] as const).map((phase) => <button type="button" key={phase} aria-pressed={settings.phase === phase}
          onClick={() => changePhase(phase)}>{phaseLabel(phase)}</button>)}
      </div></div>
      <NumberField key={settings.phase} label="模拟时长" unit="秒" hint="用帧时间填写这场战斗的结算时长，从 t = 0 开始。"
        value={settings.duration} min={MIN_DURATION} max={MAX_DURATION} change={(duration) => update({ duration: duration ?? MIN_DURATION })} />
      {settings.phase === 'boss' && <div className="scenario-duel">
        <div className="scenario-duel-head"><span>对手设置</span>
          {boss && <span className="scenario-duel-note">{party === 'multi' ? `多人 · ${players} 人` : `单人 · 规程等级 ${singleLevel}`}</span>}
        </div>
        <div className="scenario-duel-controls">
          <div className="scenario-field"><span>敌方队伍</span>
            <div className="switch scenario-party" role="group" aria-label="敌方队伍模式">
              {([['multi', '多人'], ['single', '单人']] as const).map(([value, label]) =>
                <button type="button" key={value} aria-pressed={Boolean(boss) && party === value} disabled={!boss}
                  onClick={() => chooseParty(value)}>{label}</button>)}
            </div>
          </div>
          <label className="scenario-field"><span>敌人</span>
            <select className="ctl" value={boss?.bossId ?? ''} onChange={(event) => chooseBoss(event.target.value)}>
              <option value="">自定义木桩</option>
              {[false, true].map((hidden) => <optgroup key={String(hidden)} label={hidden ? '隐秘核心' : '普通领袖'}>
                {bosses.filter((item) => item.hidden === hidden).map((item) =>
                  <option key={item.id} value={item.id}>{item.name}（{hidden ? '隐秘' : '普通'}）</option>)}
              </optgroup>)}
            </select>
          </label>
          {party === 'multi' ? <>
            <label className="scenario-field"><span>难度</span>
              <select className="ctl" value={boss ? boss.modeId : ''} disabled={!boss}
                onChange={(event) => update({ boss: { bossId: boss!.bossId, modeId: event.target.value, players, condition: boss!.condition } })}>
                {!boss && <option value="" disabled>选择敌人后可用</option>}
                {MULTI_MODES.map((mode) => <option key={mode.id} value={mode.id} disabled={boss ? !modesForBoss(boss.bossId).some((m) => m.id === mode.id) : false}>
                  {mode.name}</option>)}
              </select>
            </label>
            <label className="scenario-field"><span>人数</span>
              <select className="ctl" value={boss ? players : ''} disabled={!boss}
                onChange={(event) => choosePlayers(Number(event.target.value))}>
                {!boss && <option value="" disabled>选择敌人后可用</option>}
                {[1, 2, 3, 4].map((count) => <option key={count} value={count}>{count} 人</option>)}
              </select>
            </label>
          </> : <label className="scenario-field"><span>规程等级</span>
            <select className="ctl" value={boss ? singleLevel : ''} disabled={!boss}
              onChange={(event) => chooseLevel(Number(event.target.value))}>
              {!boss && <option value="" disabled>选择敌人后可用</option>}
              {Array.from({ length: MAX_SINGLE_LEVEL - MIN_SINGLE_LEVEL + 1 }, (_, index) => index + MIN_SINGLE_LEVEL).map((level) =>
                <option key={level} value={level} disabled={boss ? !modesForBoss(boss.bossId).some((mode) => mode.id === `mode_single_${level}`) : false}>
                  {level}</option>)}
            </select>
          </label>}
        </div>
      </div>}
      {!selection && <>
        <NumberField label="目标防御" hint="物理伤害按目标防御及穿防结算。"
          value={settings.targetDef} change={(targetDef) => update({ targetDef: targetDef ?? 0 })} />
        <NumberField label="目标法抗" hint="法术伤害按目标法抗及穿抗结算。"
          value={settings.targetRes} change={(targetRes) => update({ targetRes: targetRes ?? 0 })} />
        <NumberField label="目标生命" min={1} hint="目标生命耗尽后，后续命中停止结算。"
          value={settings.targetHp} change={(targetHp) => update({ targetHp: targetHp ?? 1 })} />
      </>}
      {selection && <div className="boss-profile">
        <dl>
          {([['生命', selection.target.hp], ['防御', selection.target.def], ['法抗', selection.target.res],
            ['元素抗性', selection.variant.elementRes]] as const).map(([label, value]) =>
            <div key={label}><dt>{label}</dt><dd>{formatNumber.format(value)}</dd></div>)}
        </dl>
        {selection.mode.party === 'multi' && <div className="boss-multi-note">生命已按 {players} 人合计（×{players}）</div>}
        <div>免疫 {selection.variant.immunities.map((id) => bossImmunityLabels[id]).join('、') || '无'}</div>
        {selection.variant.condition && <label className="boss-stance">
          <input type="checkbox" checked={selection.condition ?? false}
            onChange={(event) => update({ boss: { ...settings.boss!, condition: event.target.checked } })} />
          {selection.variant.condition.label}
        </label>}
        {selection.target.defenses?.map((rule) => <div key={describeDefense(rule)}>{describeDefense(rule)}</div>)}
        {selection.target.modelNotes?.map((note) => <div key={note} className="boss-note">{note}</div>)}
      </div>}

      {field('elementBurstCoverage',
        <NumberField label="元素爆发覆盖率" unit="%" fallback="100" fieldKey="elementBurstCoverage" max={100}
          hint="目标处于元素爆发状态的时间占比。作用于瓶装烈性反应等「对元素爆发目标增伤」：覆盖率 50% 时，×1.3 只按 ×1.15 计入。空 = 100%。"
          value={settings.elementBurstCoverage} change={(elementBurstCoverage) => update({ elementBurstCoverage })} />)}
      {field('abnormalCoverage',
        <NumberField label="异常状态覆盖率" unit="%" fallback="100" fieldKey="abnormalCoverage" max={100}
          hint="目标处于晕眩 / 冻结 / 恐惧等异常状态的时间占比。作用于驱逐者警棍、驱逐者防暴装备的异常增伤，按覆盖率线性折算。空 = 100%。"
          value={settings.abnormalCoverage} change={(abnormalCoverage) => update({ abnormalCoverage })} />)}
      {field('paralysisCoverage',
        <NumberField label="麻痹覆盖率" unit="%" fallback="100" fieldKey="paralysisCoverage" max={100}
          hint="目标处于麻痹状态的时间占比。电流维式重锤「对麻痹目标无视 30% 防御 / 法抗」按此覆盖率线性折算。空 = 100%。"
          value={settings.paralysisCoverage} change={(paralysisCoverage) => update({ paralysisCoverage })} />)}
      {field('lethania6Aspd',
        <NumberField label="莱塔尼亚 6 人攻速" fallback="100" fieldKey="lethania6Aspd" max={400}
          hint="只对莱塔尼亚干员生效：队伍中有 6 名不同的莱塔尼亚干员时计入。默认 100，上限 400。"
          value={settings.lethania6Aspd} change={(lethania6Aspd) => update({ lethania6Aspd })} />)}

      {field('kazimierzExtraDeployments',
        <NumberField label="卡西米尔部署次数" unit="次" fallback="自动" fieldKey="kazimierzExtraDeployments" integer
          hint="留空时按开场上场人数计算。填写数字后采用该次数，整场固定。每次提供 20% 攻击力，受盟约层数上限约束。"
          value={settings.kazimierzExtraDeployments ?? null}
          change={(kazimierzExtraDeployments) => update({ kazimierzExtraDeployments: kazimierzExtraDeployments ?? undefined })} />)}

      {showTerminalHammer && <div className="scenario-slot scenario-hammer-setting" data-relevant="true">
        <div className="scenario-field">
          <span className="scenario-label"><span className="scenario-label-text">终极维式重锤</span></span>
          <div className="switch" role="group" aria-label="终极维式重锤组合">
            {([['auto', '自动识别'], ['manual', '默认组合']] as const).map(([mode, label]) =>
              <button type="button" key={mode} aria-pressed={settings.terminalHammerMode === mode}
                onClick={() => update({ terminalHammerMode: mode })}>{label}</button>)}
          </div>
        </div>
        {settings.terminalHammerMode === 'manual' ? <>
          <div className="scenario-hammer-list">
            {SPECIAL_HEAVY_HAMMERS.map((itemId) => <label key={itemId} className="scenario-hammer-item">
              <input type="checkbox" checked={selectedHammers.has(itemId)} onChange={() => toggleHammer(itemId)} />
              <span>{store.getEquipment(itemId)?.name ?? itemId}</span>
            </label>)}
          </div>
          <p className="scenario-hammer-note">已选 {selectedHammers.size} 种特殊锤：攻击力 +{selectedHammers.size * 20}%。</p>
        </> : <p className="scenario-hammer-note">按场上实际装备识别其他维式重锤；普通维式重锤不计特殊效果，每种特殊锤 +20% 攻击。</p>}
      </div>}

      {field('ursusKills',
        <NumberField label="乌萨斯击倒数" fieldKey="ursusKills"
          hint="本场预计击败的敌人数，用于估算乌萨斯的临时层数。仅在乌萨斯盟约激活时使用。"
          value={settings.ursusKills} change={(ursusKills) => update({ ursusKills: ursusKills ?? 0 })} />)}
      {field('ursusStacksPerKill',
        <NumberField label="每次临时层数" fallback="自动" fieldKey="ursusStacksPerKill"
          hint="每次击倒折算的乌萨斯临时层数。留空则按引擎自动推算。仅在乌萨斯盟约激活时使用。"
          value={settings.ursusStacksPerKill} change={(ursusStacksPerKill) => update({ ursusStacksPerKill })} />)}
      {field('steadfastUptime',
        <NumberField label="三坚守脆弱覆盖率" unit="%" fallback="100" fieldKey="steadfastUptime" max={100}
          hint="没有受击事件时，三坚守的 40% 脆弱按此覆盖率折算计入。空 = 100%。"
          value={settings.steadfastUptime} change={(steadfastUptime) => update({ steadfastUptime })} />)}
      {field('indomKnockoutInterval',
        <NumberField label="不屈地面击倒间隔" unit="秒" fallback="关闭" fieldKey="indomKnockoutInterval" max={60}
          hint="仅不屈 3 人档：按该周期近似「地面干员被击倒」，给全队 +5 技力（阵亡者不吃、开技中不回）。默认关闭；场景已有 knockout 事件时以事件为准。"
          value={settings.indomKnockoutInterval} change={(indomKnockoutInterval) => update({ indomKnockoutInterval })} />)}
      <div className="scenario-field scenario-field-wide">
        <span className="scenario-label">
          <Tip content="六炎逐次抽取五种元素，和迅捷一起用分层蒙特卡洛估算均值与击破率。仅有少量迅捷判定时精确枚举。时间轴展示一场代表战斗。关闭时六炎只模拟固定的一场，迅捷取平均回技。">
            <span className="scenario-label-text">随机效果采样</span>
          </Tip>
        </span>
        <div className="switch" role="group" aria-label="随机效果采样精度">
          {([
            ['off', '关闭'],
            ['low', '快速'],
            ['medium', '均衡'],
            ['high', '高精度'],
          ] as const).map(([val, label]) => (
            <button
              type="button"
              key={val}
              aria-pressed={(settings.sampling ?? 'off') === val}
              onClick={() => update({ sampling: val })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="scenario-field">
        <span className="scenario-label">
          <Tip content="临时模式：单发伤害超过 30 万时整段清 0；期望命中按加权前的单发伤害判定（10% 概率造成 100 万按 0 计，而非期望 10 万）。">
            <span className="scenario-label-text">限伤清0</span>
          </Tip>
        </span>
        <div className="switch" role="group" aria-label="限伤清0">
          {([[false, '关闭'], [true, '开启']] as const).map(([val, label]) => (
            <button
              type="button"
              key={String(val)}
              aria-pressed={(settings.damageCapZero === true) === val}
              onClick={() => update({ damageCapZero: val })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
    {onShowAll && <div className="scenario-assumptions">
      <span className="scenario-assumptions-text">{hiddenCount > 0
        ? `按当前编队收起了 ${hiddenCount} 项暂时用不到的假设参数；改过的参数在恢复默认后会自动收起。`
        : showAll ? '正在显示全部假设参数。' : '当前编队用得到的假设参数都已显示。'}</span>
      <button type="button" className="action sm scenario-toggle" aria-pressed={Boolean(showAll)} onClick={() => onShowAll(!showAll)}>
        {showAll ? '只看相关参数' : '显示全部假设参数'}
      </button>
    </div>}
  </>;
}

function NumberField({ label, unit, hint, value, min = 0, max, fallback, fieldKey, change, integer = false }: {
  label: string; unit?: string; hint: ReactNode; value: number | null; min?: number; max?: number;
  fallback?: string; fieldKey?: ScenarioFieldKey; change: (value: number | null) => void; integer?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  // 只有偏离默认值时才给「重置」，避免默认状态就挂一个无意义的按钮。
  const resettable = Boolean(fieldKey) && value !== DEFAULT_SCENARIO_VALUES[fieldKey!];
  const reset = () => {
    const input = document.getElementById(`${fieldKey}-input`) as HTMLInputElement | null;
    if (input) input.value = '';
    change(null);
  };
  return <label className="scenario-field" data-editing={editing || undefined}>
    <span className="scenario-label">
      <Tip content={hint}><span className="scenario-label-text">{label}{unit && <em className="scenario-unit">{unit}</em>}</span></Tip>
      {resettable && <button type="button" className="scenario-reset" title={`重置为默认（${fallback ?? '0'}）`}
        aria-label={`重置${label}为默认（${fallback ?? '0'}）`} onClick={reset}>重置</button>}
    </span>
    <input className="ctl" type="number" id={fieldKey ? `${fieldKey}-input` : undefined}
      defaultValue={value ?? ''} min={min} max={max} placeholder={fallback}
      onFocus={(e) => { setEditing(true); e.currentTarget.select(); }}
      onChange={(e) => {
        const next = e.currentTarget.valueAsNumber;
        if (Number.isFinite(next) && (!integer || Number.isSafeInteger(next)) && next >= min &&
          (max === undefined || next <= max)) change(next);
        else if (fallback && e.currentTarget.value === '') change(null);
      }} onBlur={(e) => {
        setEditing(false);
        const next = e.currentTarget.valueAsNumber;
        if (!Number.isFinite(next)) {
          e.currentTarget.value = value?.toString() ?? '';
          return;
        }
        const bounded = Math.max(min, Math.min(max ?? (integer ? Number.MAX_SAFE_INTEGER : Infinity),
          integer ? Math.trunc(next) : next));
        e.currentTarget.value = String(bounded);
        if (value !== bounded) change(bounded);
      }} />
  </label>;
}

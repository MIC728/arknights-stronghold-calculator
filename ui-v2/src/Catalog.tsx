import { useEffect, useRef, useState } from 'react';
import { AppstoreOutlined, CheckOutlined, ClockCircleOutlined, FilterOutlined, InfoOutlined, SearchOutlined, TeamOutlined } from '@ant-design/icons';
import { Popover } from 'antd';
import { getOperatorKit } from '../../src/data/kits.ts';
import { equipmentHasGrade } from '../../src/data/store.ts';
import type { EquipmentDef, OperatorDef } from '../../src/data/types.ts';
import { useHoverCapable } from './components/HoverCapable.tsx';
import { bondsByOperator, covenants, equipment, selectableGear, selectableOperators, supportTiers } from './lineup.ts';
import type { RecentGear, RecentOperator } from './lineup.ts';
import { renderRichText, stripRichText } from './richText.tsx';
import { ItemArt, Portrait, TierBadge } from './visuals.tsx';

const rarityTier = (operator: OperatorDef) => Number(operator.rarity?.match(/TIER_(\d)/)?.[1]) || 0;
const isExternal = (operator: OperatorDef) => Boolean(supportTiers(operator.id));
/** 等阶用与编队卡一致的数据（kit.tier），无档案时回退稀有度。 */
const operatorTier = (operator: OperatorDef) => getOperatorKit(operator.id)?.tier ?? rarityTier(operator);
const roster = [...selectableOperators].sort((a, b) => {
  // 外援置顶；其余按等阶从高到低，同阶按名称稳定排序。
  const aExternal = isExternal(a);
  const bExternal = isExternal(b);
  if (aExternal !== bExternal) return aExternal ? -1 : 1;
  const tierDiff = operatorTier(b) - operatorTier(a);
  if (tierDiff !== 0) return tierDiff;
  return a.name.localeCompare(b.name, 'zh-CN');
});
const bondFilters = covenants.filter((c) => roster.some((operator) => bondsByOperator.get(operator.id)?.includes(c.id)));

function Search({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return <label className="catalog-search"><SearchOutlined aria-hidden="true" />
    <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} />
  </label>;
}

/** 单档装备没有进阶；把目录里残留的 grade:2 收回 1。 */
const availableGrade = (item: EquipmentDef, grade: 1 | 2): 1 | 2 =>
  grade === 2 && !equipmentHasGrade(item, 2) ? 1 : grade;

function OperatorTile({ operator, grade, current, select }: {
  operator: OperatorDef; grade: 1 | 2; current: boolean; select: (id: string, grade: 1 | 2) => void;
}) {
  const quality = grade === 2 ? '精锐' : '普通';
  const kit = getOperatorKit(operator.id);
  const tier = kit?.tier ?? (Number(operator.rarity?.match(/TIER_(\d)/)?.[1]) || null);
  const external = isExternal(operator);
  const [added, setAdded] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);
  const handleSelect = () => {
    select(operator.id, grade);
    setAdded(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setAdded(false), 380);
  };
  return <button className="operator-tile" type="button" data-current={current} data-grade={grade}
    data-added={added || undefined}
    onClick={handleSelect} title={`${operator.name} · ${quality}`} aria-label={`${operator.name} · ${quality}`}>
    <span className="operator-face"><Portrait id={operator.id} golden={grade === 2} />
      {external ? null : <TierBadge tier={tier} />}
    </span>
    <span className="operator-name">{operator.name}</span>
  </button>;
}

export function OperatorCatalog({ recent, select, selected, initialGrade = 2, replacing = false }: {
  recent: RecentOperator[]; select: (id: string, grade: 1 | 2) => void;
  selected?: string | null; initialGrade?: 1 | 2; replacing?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [grade, setGrade] = useState(initialGrade);
  const [filter, setFilter] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const filterMenu = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const term = query.trim().toLowerCase();
  const matches = roster.filter((op) => (!filter || bondsByOperator.get(op.id)?.includes(filter)) &&
    [op.name, op.id, ...op.aliases].some((value) => value.toLowerCase().includes(term)));
  const matchingIds = new Map(matches.map((operator) => [operator.id, operator]));
  const recentMatches = recent.flatMap(({ operatorId, grade }) => {
    const operator = matchingIds.get(operatorId);
    return operator ? [{ operator, grade }] : [];
  }).slice(0, 8);
  const selectedBond = bondFilters.find((c) => c.id === filter);
  const chooseFilter = (id: string | null) => {
    setFilter(id);
    setFiltersOpen(false);
    trigger.current?.focus();
  };

  useEffect(() => { list.current?.scrollTo(0, 0); }, [filter, query]);

  const options = <div className="operator-filter-menu" ref={filterMenu} aria-label="按盟约筛选干员" onKeyDown={(event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      setFiltersOpen(false);
      trigger.current?.focus();
    }
  }}>
    <button type="button" className="action sm bond-filter" aria-pressed={!filter} onClick={() => chooseFilter(null)}>
      <TeamOutlined aria-hidden="true" /> 全部干员
    </button>
    {(['core', 'extra'] as const).map((category) => <div key={category}>
      <h3>{category === 'core' ? '核心盟约' : '扩展盟约'}</h3>
      <div className="operator-filter-grid">{bondFilters.filter((c) => c.category === category).map((c) =>
        <button type="button" className="action sm bond-filter" key={c.id} aria-pressed={filter === c.id} onClick={() => chooseFilter(c.id)}>
          <ItemArt kind="covenants" name={c.id} />{c.name}
        </button>)}</div>
    </div>)}
  </div>;

  return <div className="catalog operator-catalog">
    <div className="operator-searchbar">
      <Search value={query} onChange={setQuery} label="搜索干员名称" />
      <Popover open={filtersOpen} onOpenChange={setFiltersOpen} trigger="click" placement="bottomRight" content={options}
        afterOpenChange={(open) => { if (open) filterMenu.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus(); }}
        getPopupContainer={(element) => element.closest('.ant-modal-content') ?? document.body}>
        <button className="action operator-filter-trigger" type="button" ref={trigger}
          aria-expanded={filtersOpen} aria-label={selectedBond ? `盟约筛选，当前${selectedBond.name}` : '盟约筛选'}>
          {selectedBond ? <ItemArt kind="covenants" name={selectedBond.id} /> : <FilterOutlined aria-hidden="true" />}
          {selectedBond?.name ?? '盟约'}
        </button>
      </Popover>
    </div>
    <div className="catalog-scroll operator-scroll" ref={list}>
      {recentMatches.length > 0 && <section className="catalog-section catalog-recent" aria-label="最近使用的干员">
        <h3 className="catalog-section-title"><ClockCircleOutlined aria-hidden="true" /> 最近使用</h3>
        <div className="catalog-grid operator-grid">{recentMatches.map(({ operator, grade: usedGrade }) =>
          <OperatorTile key={`${operator.id}:${usedGrade}`} operator={operator} grade={usedGrade}
            current={operator.id === selected && usedGrade === initialGrade} select={select} />)}</div>
      </section>}
      <section className="catalog-section" aria-label="干员头像列表">
        <div className="catalog-section-bar"><h3 className="catalog-section-title">{selectedBond?.name ?? '全部干员'} <span>{matches.length}</span></h3>
          <GradeSwitch grade={grade} onChange={setGrade} label="干员池精锐档位" goldenLabel="精锐" />
        </div>
        <div className="catalog-grid operator-grid">
          {matches.map((operator) => <OperatorTile key={operator.id} operator={operator} grade={grade}
            current={operator.id === selected && grade === initialGrade} select={select} />)}
          {matches.length === 0 && <div className="catalog-empty">没有匹配的干员</div>}
        </div>
      </section>
    </div>
    <footer className="catalog-foot"><TeamOutlined /> <span>{replacing ? '点击头像替换' : '点击头像加入编队'}</span></footer>
  </div>;
}

/** 装备悬浮卡：游戏内描述原文（按当前选中档取基本/金色）。 */
function GearTip({ item, grade }: { item: EquipmentDef; grade: 1 | 2 }) {
  const desc = grade === 2 ? item.desc?.gold ?? item.desc?.basic : item.desc?.basic ?? item.desc?.gold;
  return <div className="gear-tip">
    <div className="gear-tip-head">
      <strong>{item.name}</strong>
      <span className="gear-tip-grade" data-grade={grade}>{grade === 2 ? '金色' : '普通'}</span>
    </div>
    {desc
      ? <p className="gear-tip-desc">{renderRichText(desc)}</p>
      : <p className="gear-tip-desc gear-tip-none">（该装备无游戏内描述）</p>}
  </div>;
}

function GearTile({ item, grade, current, select }: {
  item: EquipmentDef; grade: 1 | 2; current: boolean; select: (id: string, grade: 1 | 2) => void;
}) {
  const quality = grade === 2 ? '金色' : '普通';
  const desc = grade === 2 ? item.desc?.gold ?? item.desc?.basic : item.desc?.basic ?? item.desc?.gold;
  const hoverCapable = useHoverCapable();
  // 只用 Popover 显示描述：不要再加原生 title，否则会和 Popover 同时弹出、互相遮挡。
  const tile = <button type="button" className="gear-tile" data-grade={grade} data-current={current}
    onClick={() => select(item.id, grade)}
    aria-label={desc ? `${item.name} · ${quality}：${stripRichText(desc)}` : `${item.name} · ${quality}`}>
    <span className="gear-tile-quality" aria-hidden="true">{quality}</span>
    {current && <CheckOutlined className="gear-tile-check" aria-hidden="true" />}
    <ItemArt kind="equipment" name={item.name} /><span>{item.name}</span>
  </button>;
  if (hoverCapable) {
    // 鼠标：悬停看描述，点击穿透浮层避免挡住后续装备。
    return <Popover content={<GearTip item={item} grade={grade} />} placement="top" mouseEnterDelay={0.35}
      overlayClassName="gear-popover" overlayStyle={{ pointerEvents: 'none' }} destroyOnHidden>{tile}</Popover>;
  }
  // 触屏：点击只选中；描述交给角落信息按钮（点击浮层，且不触发选中）。
  return <div className="gear-tile-wrap">
    {tile}
    <Popover content={<GearTip item={item} grade={grade} />} trigger="click" placement="right"
      overlayClassName="gear-popover" destroyOnHidden>
      <button type="button" className="gear-tile-info" aria-label={`查看${item.name}说明`} title="装备说明"
        onClick={(event) => event.stopPropagation()}>
        <InfoOutlined aria-hidden="true" />
      </button>
    </Popover>
  </div>;
}

/** 官方商店等阶（itemLevel 1–6），用于同分组内按等阶升序排列。 */
const GEAR_TIER: Readonly<Record<string, number>> = {
  维式重锤: 1, 坚守盾牌: 1, 源石溶剂: 1, 虹彩活血饮料: 1, 雪祀之衣: 1,
  不屈弹射器: 2, 战栗维式重锤: 2, 萨尔贡浓茶: 2, 卫戍推荐信: 2, 聚合急救箱: 2, 灵巧涡轮手套: 2,
  叙拉古正装: 3, 精准狙击镜: 3, 炎国短刀: 3, 迅捷作战粮: 3, 歌利亚头盔: 3, 阿戈尔重刃: 3, 奥术法阵: 3,
  坚固维式重锤: 3, 加速维式重锤: 3, 突袭手雷: 3, 乌萨斯呼吸器: 3, 多功能补剂: 3, 伊比利亚骨刺刀: 3, 不退者之盾: 3,
  蜂鸣器: 4, 伪装服: 4, 卡西米尔竞技旗: 4, 灼燃维式重锤: 4, 护盾无人机: 4, M3茧甲: 4, 莱塔尼亚小鼓: 4,
  谢拉格不融冰: 4, 可靠怀表: 4, 驱逐者警棍: 4, 动能单手弩: 4, 汲取者之喙: 4,
  双模机械臂: 5, 天马之盔: 5, 电流维式重锤: 5, 佣兵名牌: 5, 瓶装烈性反应: 5, 不退者力场: 5, 驱逐者瓦斯: 5,
  天马之枪: 6, 变形同构体: 6, 动能加速器: 6, 汲取者之心: 6, 终极维式重锤: 6,
  不退者卫护系统: 6, 动能轰击弩: 6, 汲取者之镰: 6, 驱逐者防暴装备: 6, 天马之耀: 6,
};
const SYNTH_PARTS = new Set([
  '不退者之盾', '驱逐者警棍', '动能单手弩', '汲取者之喙', '天马之盔',
  '不退者力场', '驱逐者瓦斯', '天马之枪', '动能加速器', '汲取者之心',
]);
const SYNTH_RESULTS = new Set([
  '不退者卫护系统', '动能轰击弩', '汲取者之镰', '驱逐者防暴装备', '天马之耀',
]);
const NON_DPS_GEAR = new Set([
  '虹彩活血饮料', '雪祀之衣', '卫戍推荐信', '歌利亚头盔', '多功能补剂',
  '蜂鸣器', '伪装服', '护盾无人机', 'M3茧甲',
]);

/**
 * 装备目录排序分组：
 *   0 变形同构体 → 1 一般转职用装备 → 2 维式重锤 → 3 其他 DPS 装备
 *   → 4 非 DPS 装备（生存/叠层） → 5 合成元件 → 6 合成成品
 */
function gearGroup(item: EquipmentDef): number {
  if (item.name === '变形同构体') return 0;
  if (SYNTH_PARTS.has(item.name)) return 5;
  if (SYNTH_RESULTS.has(item.name)) return 6;
  if (item.name.endsWith('维式重锤')) return 2;
  if (item.bondId) return 1;
  if (NON_DPS_GEAR.has(item.name)) return 4;
  return 3;
}

const sortedEquipment = [...equipment].sort((a, b) => {
  const groupDiff = gearGroup(a) - gearGroup(b);
  if (groupDiff !== 0) return groupDiff;
  const tierDiff = (GEAR_TIER[a.name] ?? 99) - (GEAR_TIER[b.name] ?? 99);
  if (tierDiff !== 0) return tierDiff;
  return a.name.localeCompare(b.name, 'zh-CN');
});

export function EquipmentCatalog({ recent, initialGrade, selected, select, remove }: {
  recent: RecentGear[]; initialGrade: 1 | 2; selected?: string; select: (id: string, grade: 1 | 2) => void; remove?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [grade, setGrade] = useState(initialGrade);
  const list = useRef<HTMLDivElement>(null);
  const term = query.trim().toLowerCase();
  const matches = sortedEquipment.filter((item) => [item.name, item.id].some((value) => value.toLowerCase().includes(term)));
  const recentMatches = recent.flatMap(({ itemId, grade }) => {
    const item = selectableGear.get(itemId);
    return item && matches.includes(item) ? [{ item, grade }] : [];
  });
  useEffect(() => { list.current?.scrollTo(0, 0); }, [query]);

  return <div className="catalog gear-catalog">
    <Search value={query} onChange={setQuery} label="搜索装备名称" />
    <div className="catalog-scroll gear-scroll" ref={list}>
      {recentMatches.length > 0 && <section className="catalog-section catalog-recent" aria-label="最近使用的装备">
        <h3 className="catalog-section-title"><ClockCircleOutlined aria-hidden="true" /> 最近使用</h3>
        <div className="catalog-grid gear-grid">{recentMatches.map(({ item, grade: usedGrade }) =>
          <GearTile key={`${item.id}:${usedGrade}`} item={item} grade={availableGrade(item, usedGrade)}
            current={item.id === selected && availableGrade(item, usedGrade) === availableGrade(item, initialGrade)} select={select} />)}</div>
      </section>}
      <section className="catalog-section" aria-label="全部装备">
        <div className="catalog-section-bar"><h3 className="catalog-section-title">全部装备 <span>{matches.length}</span></h3>
          <GradeSwitch grade={grade} onChange={setGrade} label="全部装备的金色品质" />
        </div>
        <div className="catalog-grid gear-grid" role="region" aria-label="装备图标列表">
          {matches.map((item) => <GearTile key={item.id} item={item} grade={availableGrade(item, grade)}
            current={item.id === selected && availableGrade(item, grade) === availableGrade(item, initialGrade)} select={select} />)}
          {matches.length === 0 && <div className="catalog-empty">没有匹配的装备</div>}
        </div>
      </section>
    </div>
    <footer className="catalog-foot"><AppstoreOutlined /> <span>点击图标装备</span>
      {remove && <button className="action text-danger" type="button" onClick={remove}>卸下当前装备</button>}
    </footer>
  </div>;
}

export function GradeSwitch({ grade, onChange, label, className = '', goldenLabel = '金色', normalLabel = '普通' }: {
  grade: 1 | 2; onChange: (value: 1 | 2) => void; label: string; className?: string;
  /** 精锐干员和金色装备共用同一套开关，仅文案不同。 */
  goldenLabel?: string; normalLabel?: string;
}) {
  const golden = grade === 2;
  return <button type="button" className={`grade-switch ${className}`} role="switch" aria-checked={golden}
    aria-label={label} title={golden ? `切换为${normalLabel}` : `切换为${goldenLabel}`}
    onClick={() => onChange(golden ? 1 : 2)}>
    <span className="grade-track" aria-hidden="true" /><span>{golden ? goldenLabel : normalLabel}</span>
  </button>;
}

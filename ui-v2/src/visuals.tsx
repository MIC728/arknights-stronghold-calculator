import { AppstoreOutlined, SafetyOutlined, ThunderboltOutlined, UserOutlined } from '@ant-design/icons';
import type { CSSProperties } from 'react';
import portraitMeta from '../../assets/operators/pack/meta.json';
import loadoutTiles from './art/loadout-tiles.json';
import tiles from './art/tiles.json';
import { localAssets } from './local-assets.ts';
import { IconTarget } from './components/TacticalIcons.tsx';

const faces = new Map<string, { base?: number; elite_2?: number }>();
for (const { i, op, form } of portraitMeta.entries) {
  const id = portraitMeta.operators[op]?.id;
  if (!id || (form !== 'base' && form !== 'elite_2')) continue;
  faces.set(id, { ...faces.get(id), [form]: i });
}

function tileStyle(url: string, index: number, columns: number, rows: number): CSSProperties {
  return {
    backgroundImage: `url(${url})`,
    backgroundSize: `${columns * 100}% ${rows * 100}%`,
    backgroundPosition: `${index % columns * 100 / (columns - 1)}% ${Math.floor(index / columns) * 100 / (rows - 1)}%`,
  };
}

export function Portrait({ id, golden = false }: { id?: string | null; golden?: boolean }) {
  const face = id ? faces.get(id) : undefined;
  const index = golden ? face?.elite_2 ?? face?.base : face?.base ?? face?.elite_2;
  const columns = 16;
  const rows = Math.ceil(portraitMeta.entries.length / columns);
  const atlas = localAssets.art.operators;
  return <span className="portrait" aria-hidden="true">
    {index === undefined || !atlas
      ? <span className="portrait-art portrait-fallback"><UserOutlined /></span>
      // 背景画在内层：外层负责尺寸/边框/圆角并 overflow:hidden，内层轻微 overscan，
      // 把图集边缘相邻立绘的 1px 串色像素挤出裁剪区，避免卡片边缘出现彩色细线。
      : <span className="portrait-art" style={tileStyle(atlas, index, columns, rows)} />}
  </span>;
}

export function ItemArt({ kind, name }: { kind: 'equipment' | 'covenants'; name: string }) {
  const sheet = tiles[kind];
  const index = sheet.names.indexOf(name);
  const atlas = localAssets.art[kind];
  const hasTile = atlas && index >= 0;
  return <span className={`tile ${kind === 'equipment' ? 'gear-art' : 'bond-art'}`} aria-hidden="true"
    style={hasTile ? tileStyle(atlas, index, sheet.columns, sheet.rows) : undefined}>
    {!hasTile && (kind === 'equipment' ? <AppstoreOutlined /> : <SafetyOutlined />)}
  </span>;
}

interface LoadoutSheet {
  columns: number;
  rows: number;
  names: string[];
  aliases?: Record<string, string>;
}

/** 客户端里的模组类型符号 / 技能方形图标；缺图时回落到通用图标。 */
export function LoadoutIcon({ kind, id, className = '' }: {
  kind: 'module' | 'module-type' | 'skill'; id: string; className?: string;
}) {
  const sheetKey = kind === 'module' ? 'modules' : kind === 'module-type' ? 'moduleTypes' : 'skills';
  const sheet = (loadoutTiles as Record<'modules' | 'moduleTypes' | 'skills', LoadoutSheet>)[sheetKey];
  const name = sheet.names.includes(id) ? id : sheet.aliases?.[id] ?? id;
  const index = sheet.names.indexOf(name);
  const atlas = kind === 'module' ? localAssets.art.modules
    : kind === 'module-type' ? localAssets.art['module-types'] : localAssets.art.skills;
  return <span className={`tile loadout-art ${kind}-art ${className}`.trim()} aria-hidden="true"
    style={atlas && index >= 0 ? tileStyle(atlas, index, sheet.columns, sheet.rows) : undefined}>
    {(!atlas || index < 0) && (kind === 'skill' ? <ThunderboltOutlined /> : <AppstoreOutlined />)}
  </span>;
}

export function Insignia() {
  return <span className="insignia" aria-hidden="true"><i /><i /><i /></span>;
}

const ROMAN_TIERS: Record<number, string> = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V', 6: 'VI' };

/**
 * 干员等阶角标（只显示等阶，不显示等级）。
 * 若对接者在 public/ui-art/tiers/ 下放置 tier-{1..6}.(webp|png|svg)，自动显示解包图片，否则回退为纯直角罗马数字徽标。
 */
export function TierBadge({ tier }: { tier?: number | null }) {
  if (!tier || !(tier in ROMAN_TIERS)) return null;
  const imgUrl = localAssets.tiers?.[`tier-${tier}`] ?? localAssets.tiers?.[String(tier)];
  const label = ROMAN_TIERS[tier];
  return <span className="tier-badge" data-tier={tier} aria-hidden="true">
    {imgUrl ? <img className="tier-badge-img" src={imgUrl} alt="" /> : label}
  </span>;
}

export function GearGradeBadge({ grade }: { grade: 1 | 2 }) {
  return (
    <span className="gear-slot-grade" data-grade={grade} aria-hidden="true">
      <svg viewBox="0 0 28 20" width="18" height="13">
        {grade === 2 ? (
          <>
            <path d="M7.5 9.5 L14 3 L20.5 9.5" fill="none" stroke="currentColor" strokeWidth="3.1" strokeLinejoin="miter" />
            <rect x="2.2" y="7.2" width="3.2" height="3.2" transform="rotate(45 3.8 8.8)" fill="currentColor" />
            <rect x="22.6" y="7.2" width="3.2" height="3.2" transform="rotate(45 24.2 8.8)" fill="currentColor" />
            <path d="M7.5 16.5 L14 10 L20.5 16.5" fill="none" stroke="currentColor" strokeWidth="3.1" strokeLinejoin="miter" />
            <rect x="2.2" y="14.2" width="3.2" height="3.2" transform="rotate(45 3.8 15.8)" fill="currentColor" />
            <rect x="22.6" y="14.2" width="3.2" height="3.2" transform="rotate(45 24.2 15.8)" fill="currentColor" />
          </>
        ) : (
          <>
            <path d="M7.5 15.5 L14 9 L20.5 15.5" fill="none" stroke="currentColor" strokeWidth="3.1" strokeLinejoin="miter" />
            <rect x="2.2" y="13.2" width="3.2" height="3.2" transform="rotate(45 3.8 14.8)" fill="currentColor" />
            <rect x="22.6" y="13.2" width="3.2" height="3.2" transform="rotate(45 24.2 14.8)" fill="currentColor" />
          </>
        )}
      </svg>
    </span>
  );
}

/**
 * 目标 Boss 头像（用于顶部 KPI 栏与伤害分析标题栏）。
 * 若对接者在 public/ui-art/bosses/ 下放置 <bossId>.(webp|png|svg)（或 dummy.*），自动渲染头像，否则回退为几何靶心图标。
 */
export function BossAvatar({ bossId, name }: { bossId?: string | null; name?: string }) {
  const url = (bossId && localAssets.bosses?.[bossId]) || (!bossId ? localAssets.bosses?.dummy : undefined);
  return <span className="boss-avatar" data-has-img={Boolean(url) || undefined} aria-hidden="true" title={name}>
    {url ? <img src={url} alt="" /> : <IconTarget className="boss-avatar-fallback" />}
  </span>;
}

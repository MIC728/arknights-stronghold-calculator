import { AppstoreOutlined, SafetyOutlined, UserOutlined } from '@ant-design/icons';
import type { CSSProperties } from 'react';
import portraitMeta from '../../assets/operators/pack/meta.json';
import tiles from './art/tiles.json';
import { localAssets } from './local-assets.ts';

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

export function Insignia() {
  return <span className="insignia" aria-hidden="true"><i /><i /><i /></span>;
}

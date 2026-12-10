/**
 * Browser loaders for the generated CV assets under `public/cv/packs/...`
 * (built by `scripts/build-cv-web-assets.py`).
 *
 * Mirrors the relevant Python loaders:
 *   - `screenshot_identity.operator_pack`   (operators + optional skins)
 *   - `equipment_pack.read_equipment_pack`  (equipment bank + `rank`)
 *   - `screenshot_identity.catalog_index`   (name/alias → unique id)
 *
 * WebP atlases are decoded once via `fetch` → `createImageBitmap` →
 * `OffscreenCanvas.getImageData`, cached in module state. Tiles are exposed as
 * RGBA `ImageData` slices (copies, so the canvas can be reused).
 */
import operatorsJson from '../../../src/data/json/operators.json' with { type: 'json' };
import equipmentJson from '../../../src/data/json/equipment.json' with { type: 'json' };
import { cheap, cheapInt8, innerEquipment } from './descriptor.ts';
import { int8ToNormalizedFloat32, normalizeRows, parseNpy } from './npy.ts';
import type { Cv } from './opencv.ts';
import { cvPackUrl } from './version.ts';

const PACK_ROOT = '/cv/packs';

// ────────────────────────────── helpers ──────────────────────────────

function fetchJson<T>(path: string): Promise<T>;
function fetchJson<T>(path: string, optional: true): Promise<T | null>;
async function fetchJson<T>(path: string, optional = false): Promise<T | null> {
  const res = await fetch(cvPackUrl(path));
  if (optional && res.status === 404) return null;
  if (!res.ok) throw new Error(`fetch ${path}: ${res.status}`);
  return (await res.json()) as T;
}

async function fetchNpy(path: string) {
  const res = await fetch(cvPackUrl(path));
  if (!res.ok) throw new Error(`fetch ${path}: ${res.status}`);
  return parseNpy(await res.arrayBuffer());
}

/** Decode a webp/http image to RGBA pixels (no Worker required). */
async function decodeImageData(url: string): Promise<ImageData> {
  const res = await fetch(cvPackUrl(url));
  if (!res.ok) throw new Error(`fetch ${url}: ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob());
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('OffscreenCanvas 2D unavailable');
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

/** Copy a `tile×tile` RGBA sub-rectangle out of a full-image atlas. */
function tileSlice(atlas: ImageData, x: number, y: number, tile: number): ImageData {
  const out = new Uint8ClampedArray(tile * tile * 4);
  for (let row = 0; row < tile; row++) {
    const srcStart = ((y + row) * atlas.width + x) * 4;
    out.set(atlas.data.subarray(srcStart, srcStart + tile * 4), row * tile * 4);
  }
  return new ImageData(out, tile, tile);
}

// ────────────────────────────── catalog ──────────────────────────────

interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly aliases?: readonly string[];
}

/**
 * `catalog_index(path, key)`: collect name + aliases per id; keep only names
 * that map to exactly one id. Reads the engine catalog JSON via static import
 * (bundler-friendly; matches `../../../src/data/json/...` from `src/cv/`).
 */
function catalogIndex(key: 'operators' | 'equipment'): Map<string, string> {
  const source = (key === 'operators' ? operatorsJson : equipmentJson) as {
    readonly operators?: readonly CatalogEntry[];
    readonly equipment?: readonly CatalogEntry[];
  };
  const entries = (key === 'operators' ? source.operators : source.equipment) ?? [];
  const byName = new Map<string, Set<string>>();
  for (const entry of entries) {
    for (const name of [entry.name, ...(entry.aliases ?? [])]) {
      let ids = byName.get(name);
      if (!ids) {
        ids = new Set<string>();
        byName.set(name, ids);
      }
      ids.add(entry.id);
    }
  }
  const result = new Map<string, string>();
  for (const [name, ids] of byName) {
    if (ids.size === 1) result.set(name, ids.values().next().value as string);
  }
  return result;
}

let operatorIdsCache: Map<string, string> | null = null;
let equipmentIdsCache: Map<string, string> | null = null;

export function operatorCatalogIndex(): ReadonlyMap<string, string> {
  return (operatorIdsCache ??= catalogIndex('operators'));
}

export function equipmentCatalogIndex(): ReadonlyMap<string, string> {
  return (equipmentIdsCache ??= catalogIndex('equipment'));
}

// ────────────────────────────── operators ──────────────────────────────

/** One operator-portrait row: identity + a `tile×tile` RGBA sprite. */
export interface OperatorEntry {
  /** Resolved catalog id (falls back to the pack's `id`). */
  readonly key: string;
  readonly name: string;
  readonly id: string;
  readonly tile: ImageData;
}

export interface OperatorPack {
  /** L2-normalized, float32, shape [N, 176]. */
  readonly matrix: Float32Array;
  readonly entries: readonly OperatorEntry[];
  /** Row count (= entries.length). */
  readonly length: number;
}

interface OperatorMetaEntry {
  readonly i: number;
  readonly op: number;
}

interface OperatorMeta {
  readonly version: number;
  readonly dim: number;
  readonly thumb: number;
  readonly operators: readonly { readonly id: string; readonly name: string }[];
  readonly entries: readonly OperatorMetaEntry[];
}

let operatorPackCache: Promise<OperatorPack | null> | null = null;

/**
 * `screenshot_identity.operator_pack` (operators only; skins are a separate
 * optional pack). Resolves to `null` if the pack files are absent (404).
 */
export function loadOperatorPack(): Promise<OperatorPack | null> {
  if (!operatorPackCache) {
    operatorPackCache = (async () => {
      const meta = await fetchJson<OperatorMeta>(`${PACK_ROOT}/operators/meta.json`, true);
      if (!meta) return null;
      const ids = operatorCatalogIndex();
      const np = await fetchNpy(`${PACK_ROOT}/operators/desc.i8.npy`);
      if (!np.int8) throw new Error('operator pack: desc.i8.npy is not int8');
      if (meta.version !== 1 || np.shape.length !== 2 || np.shape[1] !== 176 || np.shape[0] !== meta.entries.length) {
        throw new Error('operator pack: unsupported dimensions');
      }
      const atlas = await decodeImageData(`${PACK_ROOT}/operators/thumbs.webp`);
      const tile = meta.thumb;
      const columns = Math.floor(atlas.width / tile);
      const entries: OperatorEntry[] = [];
      for (let i = 0; i < meta.entries.length; i++) {
        const info = meta.entries[i]!;
        if (i !== info.i) throw new Error('operator pack: entries are out of order');
        const op = meta.operators[info.op];
        if (!op) throw new Error(`operator pack: bad operator index ${info.op}`);
        const key = ids.get(op.name) ?? op.id;
        const x = (i % columns) * tile;
        const y = Math.floor(i / columns) * tile;
        entries.push({ key, name: op.name, id: op.id, tile: tileSlice(atlas, x, y, tile) });
      }
      const matrix = int8ToNormalizedFloat32(np.int8, np.shape);
      return { matrix, entries, length: entries.length };
    })().catch((error: unknown) => {
      operatorPackCache = null;
      throw error;
    });
  }
  return operatorPackCache;
}

// ────────────────────────────── skins (optional) ──────────────────────────────

export interface SkinEntry {
  readonly key: string;
  readonly name: string;
  readonly tile: ImageData;
}

export interface SkinPack {
  /** L2-normalized, float32, shape [N, 176]. */
  readonly matrix: Float32Array;
  readonly entries: readonly SkinEntry[];
}

interface SkinIndexEntry {
  readonly operator_id: string;
}

let skinPackCache: Promise<SkinPack | null> | null = null;

/**
 * `operator_skin_pack.read_skin_pack` (optional). Tile 64, 16 columns; rows are
 * `index.portraits`. Returns `null` when the pack is absent.
 */
export function loadSkinPack(): Promise<SkinPack | null> {
  if (!skinPackCache) {
    skinPackCache = (async () => {
      const index = await fetchJson<{ readonly tile?: number; readonly portraits: readonly SkinIndexEntry[] }>(
        `${PACK_ROOT}/skins/index.json`, true,
      );
      if (!index) return null;
      const np = await fetchNpy(`${PACK_ROOT}/skins/descriptors.npy`);
      if (!np.int8) throw new Error('skin pack: descriptors.npy is not int8');
      const tile = index.tile ?? 64;
      const columns = 16;
      const atlas = await decodeImageData(`${PACK_ROOT}/skins/thumbs.webp`);
      const entries: SkinEntry[] = index.portraits.map((portrait, i) => {
        const x = (i % columns) * tile;
        const y = Math.floor(i / columns) * tile;
        return { key: portrait.operator_id, name: portrait.operator_id, tile: tileSlice(atlas, x, y, tile) };
      });
      const matrix = int8ToNormalizedFloat32(np.int8, np.shape);
      return { matrix, entries };
    })().catch((error: unknown) => {
      skinPackCache = null;
      throw error;
    });
  }
  return skinPackCache;
}

// ────────────────────────────── equipment ──────────────────────────────

export const EQUIPMENT_ATLAS_COLUMNS = 10;
export const EQUIPMENT_THUMB_SIZE = 96;
/** Two backgrounds × four sprite sides (see `equipment_pack.SPRITE_SIDES`). */
export const EQUIPMENT_DESCRIPTORS_PER_ICON = 8;

export interface EquipmentPack {
  readonly names: readonly string[];
  /** L2-normalized, float32, shape [N, 8, 176]. */
  readonly matrix: Float32Array;
  /** Row-sliced atlas sprites in `names` order. */
  readonly sprites: readonly ImageData[];
}

interface EquipmentIndex {
  readonly version: number;
  readonly names: readonly string[];
}

let equipmentPackCache: Promise<EquipmentPack | null> | null = null;

/**
 * `equipment_pack.read_equipment_pack`. `descriptors.npy` is int8
 * [N, 8, 176]; each variant row is L2-normalized to float32. The atlas is
 * `icons.webp` (10 columns, 96 px tiles) in `names` order. Returns `null` if
 * the pack is absent.
 */
export function loadEquipmentPack(): Promise<EquipmentPack | null> {
  if (!equipmentPackCache) {
    equipmentPackCache = (async () => {
      const index = await fetchJson<EquipmentIndex>(`${PACK_ROOT}/equipment/index.json`, true);
      if (!index) return null;
      const names = index.names;
      const np = await fetchNpy(`${PACK_ROOT}/equipment/descriptors.npy`);
      if (!np.int8) throw new Error('equipment pack: descriptors.npy is not int8');
      const expected = [names.length, EQUIPMENT_DESCRIPTORS_PER_ICON, 176];
      if (np.shape.length !== 3 || np.shape.some((dim, i) => dim !== expected[i])) {
        throw new Error(`equipment pack: bad descriptor shape ${np.shape.join('×')}`);
      }
      // Normalize per variant row (norm over the last axis), keepdims semantics.
      const matrix = int8ToNormalizedFloat32(np.int8, np.shape);
      const atlas = await decodeImageData(`${PACK_ROOT}/equipment/icons.webp`);
      const sprites = names.map((_, i) => {
        const x = (i % EQUIPMENT_ATLAS_COLUMNS) * EQUIPMENT_THUMB_SIZE;
        const y = Math.floor(i / EQUIPMENT_ATLAS_COLUMNS) * EQUIPMENT_THUMB_SIZE;
        return tileSlice(atlas, x, y, EQUIPMENT_THUMB_SIZE);
      });
      return { names, matrix, sprites };
    })().catch((error: unknown) => {
      equipmentPackCache = null;
      throw error;
    });
  }
  return equipmentPackCache;
}

/** A ranked equipment candidate (name, descending score). */
export interface EquipmentRank {
  readonly name: string;
  readonly score: number;
}

/**
 * `EquipmentPack.rank(tile)` — the pack's coarse matcher.
 *
 * Python:
 *   image  = tile
 *   inner  = image.crop(6%..94% on each side, round())
 *   query  = stack([cheap(image), cheap(inner)])            # [2, 176]
 *   scores = einsum("nvd,qd->nvq", descriptors, query).max(axis=(1,2))
 *   return names[np.argsort(-scores)]
 *
 * Here `descriptors` is the already-normalized [N, 8, 176] matrix; the max is
 * taken over variants (8) and the two queries (original + inner crop). Results
 * are sorted by descending score (stable, matching `np.argsort` on ties only up
 * to equal scores).
 */
export function equipmentPackRank(cv: Cv, pack: EquipmentPack, tile: ImageData): EquipmentRank[] {
  const queries = [cheap(cv, tile), cheap(cv, innerEquipment(tile))];
  const { matrix, names } = pack;
  const variants = EQUIPMENT_DESCRIPTORS_PER_ICON;
  const dim = 176;
  const n = names.length;

  const scores = new Float64Array(n);
  for (let item = 0; item < n; item++) {
    let best = -Infinity;
    for (let v = 0; v < variants; v++) {
      const base = (item * variants + v) * dim;
      for (let q = 0; q < queries.length; q++) {
        const query = queries[q]!;
        let dot = 0;
        for (let d = 0; d < dim; d++) dot += matrix[base + d]! * query[d]!;
        if (dot > best) best = dot;
      }
    }
    scores[item] = best;
  }

  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[b]! - scores[a]!);
  return order.map((i) => ({ name: names[i]!, score: scores[i]! }));
}

/** Export a normalized matrix helper for callers that need it directly. */
export { normalizeRows };

// ────────────────────────────── covenants ──────────────────────────────

let covenantCache: Promise<Map<string, ImageData>> | null = null;

/** `packs/covenants/index.json` + one `<name>.png` per covenant. */
export function loadCovenants(): Promise<Map<string, ImageData>> {
  if (!covenantCache) {
    covenantCache = (async () => {
      const names = await fetchJson<readonly string[]>(`${PACK_ROOT}/covenants/index.json`);
      const icons = await Promise.all(names.map(async (name) =>
        [name, await decodeImageData(`${PACK_ROOT}/covenants/${name}.png`)] as const,
      ));
      return new Map(icons);
    })().catch((error: unknown) => {
      covenantCache = null;
      throw error;
    });
  }
  return covenantCache;
}

// ────────────────────────────── digits ──────────────────────────────

export interface DigitTemplates {
  readonly dim: number;
  readonly vectors: readonly (readonly number[])[];
  readonly labels: readonly number[];
  readonly ratios: readonly number[];
}

let digitsCache: Promise<DigitTemplates> | null = null;

/** `packs/digits.json` — precomputed digit OCR template bank. */
export function loadDigits(): Promise<DigitTemplates> {
  if (!digitsCache) {
    digitsCache = fetchJson<DigitTemplates>(`${PACK_ROOT}/digits.json`).catch((error: unknown) => {
      digitsCache = null;
      throw error;
    });
  }
  return digitsCache;
}

// ────────────────────────────── SIFT keypoint bank ──────────────────────────────

/** One offline SIFT bank row: keypoints + descriptors for one operator/skin form. */
export interface SiftBankRowData {
  /** Row index in meta (stable). */
  readonly i: number;
  /** Resolved operator key (`operatorRows`/`rankHeads` key semantics). */
  readonly key: string;
  readonly name: string;
  /** `base`, `elite_2`, or `skin:skinN`. */
  readonly form: string;
  readonly count: number;
  /** Interleaved `[x0,y0,x1,y1,...]` keypoint locations (length `count*2`). */
  readonly points: Float32Array;
  /** Row-major `count × 128` descriptors (length `count*128`). */
  readonly descriptors: Float32Array;
}

export interface SiftBank {
  readonly version: number;
  readonly side: number;
  readonly dim: number;
  readonly rows: readonly SiftBankRowData[];
}

/**
 * The offline SIFT bank (`packs/sift/*`) is not shipped in this release
 * candidate: tall/native identity now goes through the template/YOLO paths.
 * These loaders resolve to `null` without any request and are kept only for
 * type compatibility with callers.
 */
export function loadSharedSiftBank(): Promise<SiftBank | null> | undefined {
  return undefined;
}

/** Always `null` — the SIFT bank is no longer generated or fetched. */
export function loadSiftBank(): Promise<SiftBank | null> {
  return Promise.resolve(null);
}

/** Clear all module caches (dev/self-test convenience). */
export function clearAssetCaches(): void {
  operatorPackCache = null;
  skinPackCache = null;
  equipmentPackCache = null;
  covenantCache = null;
  digitsCache = null;
  operatorIdsCache = null;
  equipmentIdsCache = null;
}

/**
 * Browser port of `scripts/screenshot_identity.py` (564 lines) plus the coarse
 * `equipment_pack.rank` the matcher relies on (already `equipmentPackRank` in
 * `assets.ts`).
 *
 * The Python module is the source of truth. Every public function keeps its
 * Python name, argument order and return shape so the port can be audited
 * side-by-side. Numbers flow through Python-compatible `round()` (half-to-even).
 *
 * ── Deviations (documented) ─────────────────────────────────────────────────
 *  1. Native report portraits use masked template matching with independent
 *     horizontal and vertical scales to accommodate the card crop and badges.
 *  2. Image decoding goes through `ImageData` (canvas premultiplies alpha). Pack
 *     sprites decode the same way as `assets.ts`, so pack-vs-pack comparisons
 *     (equipment templates, detail references, colour references, hammer heads)
 *     stay mutually consistent.
 *
 * ── Memory model (OpenCV.js) ────────────────────────────────────────────────
 * Mats/MatVectors stay outside the JS heap. Every allocation in
 * this file is `.delete()`d in a `try/finally`. We never cache Mats: only raw
 * RGBA `ImageData` / byte buffers are cached and cheap Mats are rebuilt on
 * demand. Cache sizes mirror Python's `lru_cache`:
 *   thumbnailReference (1536) · colorReferences (96) · detailReference (1024)
 *   equipmentAsset/premultipliedEquipment (96)
 */
import type { Cv, CvMat } from './opencv.ts';
import {
  equipmentCatalogIndex,
  equipmentPackRank,
  loadEquipmentPack,
  loadOperatorPack,
  loadSkinPack,
} from './assets.ts';
import type { EquipmentPack, OperatorPack, SiftBank, SiftBankRowData } from './assets.ts';
import { cheap, DIM, inner } from './descriptor.ts';
import { logTiming, now } from './perf.ts';

// ────────────────────────────── constants ──────────────────────────────

export const SIDE = 80;
export const DETAIL_SIDE = 64;
export const PORTRAIT_FACE_REGIONS: readonly Region[] = [
  [0.4, 0.36, 0.8, 0.76],
  [0.36, 0.43, 0.91, 0.89],
];
export const HAMMER_HEAD_VARIANTS: readonly string[] = [
  '维式重锤',
  '加速维式重锤',
  '坚固维式重锤',
  '战栗维式重锤',
  '灼燃维式重锤',
  '电流维式重锤',
  '终极维式重锤',
];

const EPS = 1e-6;
const THUMB_CACHE = 1536;
const COLOR_CACHE = 96;
const DETAIL_CACHE = 1024;
const ASSET_CACHE = 96;

// `Cv` in `opencv.ts` is intentionally narrow. identity.ts needs the broader
// OpenCV.js surface, so we describe the slice we use here and cast once. This
// keeps call sites fully typed without `any`.
interface Roi {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
interface MatLike {
  readonly rows: number;
  readonly cols: number;
  readonly data: Uint8Array;
  readonly data32F?: Float32Array;
  readonly data64F?: Float64Array;
  type(): number;
  delete(): void;
  isDeleted?(): boolean;
}

// ── SIFT / BFMatcher surface (custom OpenCV.js build exposes SIFT) ──

/** A SIFT `KeyPoint` (`pt` is the keypoint location). */
interface KeyPointLike {
  readonly pt: { readonly x: number; readonly y: number };
  readonly size?: number;
  readonly angle?: number;
  readonly response?: number;
  readonly octave?: number;
  readonly class_id?: number;
}

interface KeyPointVectorLike {
  size(): number;
  get(i: number): KeyPointLike;
  delete(): void;
}

interface DMatchLike {
  readonly queryIdx: number;
  readonly trainIdx: number;
  readonly distance: number;
}

interface DMatchVectorLike {
  size(): number;
  get(i: number): DMatchLike;
  delete(): void;
}

interface DMatchVectorVectorLike {
  size(): number;
  get(i: number): DMatchVectorLike;
  delete(): void;
}

interface SiftLike {
  detectAndCompute(image: MatLike, mask: MatLike, keypoints: KeyPointVectorLike, descriptors: MatLike): void;
  delete(): void;
}

interface BFMatcherLike {
  knnMatch(
    queryDescriptors: MatLike,
    trainDescriptors: MatLike,
    matches: DMatchVectorVectorLike,
    k: number,
    mask?: MatLike,
    compactResult?: boolean,
  ): void;
  delete(): void;
}

interface CvExt {
  readonly Mat: {
    new (): MatLike;
    new (rows: number, cols: number, type: number): MatLike;
  };
  cv(v?: string): unknown;
  matFromImageData(imageData: ImageData): MatLike;
  cvtColor(src: MatLike, dst: MatLike, code: number, dstCn?: number): void;
  resize(src: MatLike, dst: MatLike, dsize: unknown, fx?: number, fy?: number, interpolation?: number): void;
  matchTemplate(image: MatLike, templ: MatLike, result: MatLike, method: number, mask?: MatLike): void;
  GaussianBlur(src: MatLike, dst: MatLike, ksize: unknown, sigmaX: number, sigmaY?: number, borderType?: number): void;
  warpAffine(src: MatLike, dst: MatLike, M: MatLike, dsize: unknown, flags?: number, borderMode?: number, borderValue?: unknown): void;
  noArray(): number;
  Size: new (width: number, height: number) => unknown;
  // ── SIFT / feature matching ──
  SIFT: new (nfeatures?: number, nOctaveLayers?: number, contrastThreshold?: number, edgeThreshold?: number, sigma?: number, enableRefresh?: boolean) => SiftLike;
  BFMatcher: new (normType?: number, crossCheck?: boolean) => BFMatcherLike;
  KeyPointVector: new () => KeyPointVectorLike;
  DMatchVectorVector: new () => DMatchVectorVectorLike;
  matFromArray(rows: number, cols: number, type: number, data: readonly number[] | Float32Array): MatLike;
  estimateAffine2D(
    from: MatLike,
    to: MatLike,
    inliers?: MatLike | null,
    method?: number,
    ransacReprojThreshold?: number,
    maxIters?: number,
    confidence?: number,
  ): MatLike;
  convexHull(points: MatLike, hull: MatLike, clockwise?: boolean, returnPoints?: boolean): void;
  contourArea(contour: MatLike, oriented?: boolean): number;
  NORM_L2: number;
  CV_32FC1: number;
  [key: string]: unknown;
}

function ext(cv: Cv): CvExt {
  return cv as unknown as CvExt;
}
function constant<T>(cv: Cv, name: string): T {
  const value = ext(cv)[name];
  if (value === undefined) throw new Error(`opencv: missing constant/function ${name}`);
  return value as T;
}

// ────────────────────────────── rounding ──────────────────────────────

/** Python `round(x)` (banker's rounding) for a double argument. */
function pyRound(x: number): number {
  if (!Number.isFinite(x)) return x;
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

function round3(v: number): number {
  return pyRound(v * 1000) / 1000;
}

// ────────────────────────────── types ──────────────────────────────

/** A Python-style crop box `(left, top, right, bottom)`; used as the resize region. */
export type Region = readonly [number, number, number, number];

export interface Template {
  readonly gray: Uint8Array;
  readonly mask: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
}

export interface MatchCandidate {
  id: string;
  name: string;
  score: number;
  [extra: string]: unknown;
}

export interface MatchResult {
  readonly top: MatchCandidate | null;
  readonly candidates: MatchCandidate[];
}

/** A bank row: resolved catalog id, display name and its preprocessed templates. */
export interface TemplateRow {
  readonly key: string;
  readonly name: string;
  readonly template: readonly Template[];
}

interface ThumbnailReference {
  readonly key: string;
  readonly name: string;
  readonly template: Template[];
}

// ────────────────────────────── ImageData helpers ──────────────────────────────

/** Python `a[y0:y1, x0:x1]` with clipping; returns a new `ImageData` (copy). */
function cropImageData(img: ImageData, left: number, top: number, right: number, bottom: number): ImageData {
  const x0 = Math.max(0, Math.min(img.width, left));
  const y0 = Math.max(0, Math.min(img.height, top));
  const x1 = Math.max(x0, Math.min(img.width, right));
  const y1 = Math.max(y0, Math.min(img.height, bottom));
  const w = x1 - x0;
  const h = y1 - y0;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcStart = ((y0 + y) * img.width + x0) * 4;
    out.set(img.data.subarray(srcStart, srcStart + w * 4), y * w * 4);
  }
  return new ImageData(out, w, h);
}

/**
 * Crop a detector box `[x0,y0,x1,y1]` out of an image, rounding to Python
 * `round()` and clipping to the image (`recognize_screenshot.cut`).
 */
export function cropRgba(imageData: ImageData, box: readonly [number, number, number, number]): ImageData {
  return cropImageData(imageData, pyRound(box[0]), pyRound(box[1]), pyRound(box[2]), pyRound(box[3]));
}

/** RGB-only copy (alpha forced opaque), for helpers that need `CV_8UC3`. */
function toRgb(img: ImageData): ImageData {
  const n = img.width * img.height;
  const out = new ImageData(img.width, img.height);
  for (let i = 0; i < n; i++) {
    out.data[i * 4] = img.data[i * 4]!;
    out.data[i * 4 + 1] = img.data[i * 4 + 1]!;
    out.data[i * 4 + 2] = img.data[i * 4 + 2]!;
    out.data[i * 4 + 3] = 255;
  }
  return out;
}

// ────────────────────────────── Mat helpers (every one is deleted by caller) ──────────────────────────────

function matFromImageData(cv: Cv, img: ImageData): CvMat {
  return ext(cv).matFromImageData(img);
}

function rgb3Mat(cv: Cv, rgb: ImageData): CvMat {
  const mat = new (ext(cv).Mat)(rgb.height, rgb.width, constant<number>(cv, 'CV_8UC3'));
  const pixels = mat.data;
  const n = rgb.width * rgb.height;
  for (let i = 0; i < n; i++) {
    pixels[i * 3] = rgb.data[i * 4]!;
    pixels[i * 3 + 1] = rgb.data[i * 4 + 1]!;
    pixels[i * 3 + 2] = rgb.data[i * 4 + 2]!;
  }
  return mat;
}

/** RGBA ImageData ->?CV_8UC1 gray Mat (COLOR_RGB2GRAY of its RGB channels). */
function grayMat(cv: Cv, img: ImageData): CvMat {
  const src = matFromImageData(cv, toRgb(img));
  const src3 = new (ext(cv).Mat)();
  const out = new (ext(cv).Mat)();
  try {
    ext(cv).cvtColor(src, src3, cv.COLOR_RGBA2RGB);
    ext(cv).cvtColor(src3, out, cv.COLOR_RGB2GRAY);
    return out;
  } catch (error) {
    out.delete();
    throw error;
  } finally {
    src3.delete();
    src.delete();
  }
}

function grayMatFromRGBMat(cv: Cv, rgbMat: CvMat): CvMat {
  const out = new (ext(cv).Mat)();
  ext(cv).cvtColor(rgbMat, out, cv.COLOR_RGB2GRAY);
  return out;
}

/** Resize any Mat to `w×h` with `interpolation`. */
function resizeMat(cv: Cv, src: CvMat, w: number, h: number, interpolation: number): CvMat {
  const out = new (ext(cv).Mat)();
  ext(cv).resize(src, out, new cv.Size(w, h), 0, 0, interpolation);
  return out;
}

/** Resize an RGBA ImageData to `w×h`, returning a fresh RGBA ImageData. */
function resizeRgba(cv: Cv, img: ImageData, w: number, h: number, interpolation: number): ImageData {
  const src = matFromImageData(cv, img);
  let dst: CvMat | null = null;
  try {
    dst = resizeMat(cv, src, w, h, interpolation);
    return matToImageData(dst);
  } finally {
    if (dst) dst.delete();
    src.delete();
  }
}

/** Resize an RGB ImageData to `w×h`, returning a fresh RGB ImageData. */
function resizeRgb(cv: Cv, img: ImageData, w: number, h: number, interpolation: number): ImageData {
  // Py: cv2.resize on an RGB ndarray; emulate with 3-channel Mat so a *float*
  // input (premultiplied) can be resized too via `resizeFloat`.
  const src = rgb3Mat(cv, img);
  let dst: CvMat | null = null;
  try {
    dst = resizeMat(cv, src, w, h, interpolation);
    return mat3ToRgb(dst);
  } finally {
    if (dst) dst.delete();
    src.delete();
  }
}

function mat3ToRgb(mat: CvMat): ImageData {
  const w = mat.cols;
  const h = mat.rows;
  const out = new ImageData(w, h);
  const pixels = mat.data;
  const n = w * h;
  for (let i = 0; i < n; i++) {
    out.data[i * 4] = pixels[i * 3]!;
    out.data[i * 4 + 1] = pixels[i * 3 + 1]!;
    out.data[i * 4 + 2] = pixels[i * 3 + 2]!;
    out.data[i * 4 + 3] = 255;
  }
  return out;
}

function matToImageData(mat: CvMat): ImageData {
  // matToImageData expects CV_8UC4. Grey Mats are stride-matched too.
  return new ImageData(new Uint8ClampedArray(mat.data), mat.cols, mat.rows);
}

/** Gray ImageData (its red channel) ->?CV_8UC1 Mat. */
function bytesToMat(cv: Cv, bytes: Uint8Array, w: number, h: number): CvMat {
  const mat = new (ext(cv).Mat)(h, w, constant<number>(cv, 'CV_8UC1'));
  mat.data.set(bytes.subarray(0, w * h));
  return mat;
}

/**
 * `ext(cv).matchTemplate(image, templ, result, method[, mask])` with
 * `nan_to_num(result, nan=-1, posinf=-1, neginf=-1)` applied.
 */
function runMatchTemplate(
  cv: Cv, image: CvMat, templ: CvMat, method: number, mask: CvMat | null,
): { rows: number; cols: number; data: Float32Array } {
  const result = new (ext(cv).Mat)();
  try {
    if (mask) ext(cv).matchTemplate(image, templ, result, method, mask);
    else ext(cv).matchTemplate(image, templ, result, method);
    const raw = result.data32F!;
    const data = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const v = raw[i]!;
      data[i] = Number.isFinite(v) ? v : -1;
    }
    return { rows: result.rows, cols: result.cols, data };
  } finally {
    result.delete();
  }
}

/** 3×2 affine matrix (row-major) ->?a `2×3` Mat. */
function affineMat(cv: Cv, m: readonly number[]): CvMat {
  const mat = new (ext(cv).Mat)(2, 3, constant<number>(cv, 'CV_32FC1'));
  mat.data32F!.set(m);
  return mat;
}

// ────────────────────────────── templates ──────────────────────────────

/**
 * `templates(rgba, scales, region, equipment=False)`: for each size, resample
 * to the requested size, take the core, mask `alpha>=155`,
 * optionally mask the two grade/enhancement corners, require `count>=80`, store
 * gray core + mask + centered search offsets.
 */
export function templates(
  cv: Cv, rgba: ImageData, scales: readonly (number | readonly [number, number])[], region: Region, equipment = false,
  searchSide = SIDE,
): Template[] {
  const result: Template[] = [];
  for (const size of scales) {
    const [width, height] = typeof size === 'number' ? [size, size] : size;
    const sprite = resizeRgba(cv, rgba, width, height, cv.INTER_AREA);
    const left = pyRound(region[0] * width);
    const top = pyRound(region[1] * height);
    const right = pyRound(region[2] * width);
    const bottom = pyRound(region[3] * height);
    const cw = right - left;
    const ch = bottom - top;
    if (cw <= 0 || ch <= 0) continue;
    const core = cropImageData(sprite, left, top, right, bottom);
    const mask = new Uint8Array(cw * ch);
    for (let i = 0; i < cw * ch; i++) mask[i] = core.data[i * 4 + 3]! >= 155 ? 1 : 0;
    if (equipment) applyCornerMask(mask, cw, ch);
    let count = 0;
    for (let i = 0; i < cw * ch; i++) if (mask[i]) count += 1;
    if (count < 80) continue;

    // gray core; crop ImageData is RGBA so `grayMat` converts the RGB channels.
    const gray = grayMat(cv, core);
    try {
      result.push({ gray: gray.data.slice(), mask, width: cw, height: ch,
        x: left + (searchSide - width) / 2, y: top + (searchSide - height) / 2 });
    } finally {
      gray.delete();
    }
  }
  return result;
}

// ────────────────────────────── thumbnail_reference ──────────────────────────────

// Each operator row's raw RGBA tile (operator pack + optional skins). We cache
// raw tiles only; `thumbnailReference` rebuilds the gray/mask Mats per request.
interface OperatorRow {
  readonly key: string;
  readonly name: string;
  readonly tile: ImageData;
}

let operatorRowsCache: OperatorRow[] | null = null;
let operatorRowsPromise: Promise<OperatorRow[] | null> | null = null;

async function operatorRows(): Promise<OperatorRow[] | null> {
  if (operatorRowsCache) return operatorRowsCache;
  if (!operatorRowsPromise) {
    operatorRowsPromise = (async () => {
      const pack = await loadOperatorPack();
      if (!pack) return null;
      const rows: OperatorRow[] = pack.entries.map((e) => ({ key: e.key, name: e.name, tile: e.tile }));
      const skins = await loadSkinPack();
      if (skins) {
        // `loadSkinPack` keys each skin by `operator_id`; the operator pack entry
        // carries that same id (distinct from the resolved catalog `key`).
        const byId = new Map<string, OperatorRow>();
        for (let i = 0; i < pack.entries.length; i++) byId.set(pack.entries[i]!.id, rows[i]!);
        for (const skin of skins.entries) {
          const op = byId.get(skin.key);
          if (!op) continue;
          rows.push({ key: op.key, name: op.name, tile: skin.tile });
        }
      }
      operatorRowsCache = rows;
      return rows;
    })().catch((error: unknown) => {
      operatorRowsPromise = null;
      throw error;
    });
  }
  return operatorRowsPromise;
}

let thumbnailCache = new Map<string, ThumbnailReference>();

/**
 * `thumbnail_reference(index, region=(0.37,0.20,0.89,0.86))` ->?`{key,name,template}`.
 * The RGB tile becomes RGBA via `alpha = 255 if max(R,G,B) > 20 else 0`.
 */
export async function thumbnailReference(
  cv: Cv, index: number, region: Region = [0.37, 0.2, 0.89, 0.86],
): Promise<ThumbnailReference | null> {
  const rows = await operatorRows();
  if (!rows || index < 0 || index >= rows.length) return null;
  const row = rows[index]!;
  const cacheKey = `${index}|${region.join(',')}`;
  const cached = thumbnailCache.get(cacheKey);
  if (cached) return cached;

  const rgba = portraitMask(row.tile);
  const faceRegion = PORTRAIT_FACE_REGIONS.some((r) => r[0] === region[0] && r[1] === region[1] && r[2] === region[2] && r[3] === region[3]);
  const scales = faceRegion ? [65, 70, 75, 80, 85, 90, 95] : [70, 75, 80, 85];
  const ref: ThumbnailReference = { key: row.key, name: row.name, template: templates(cv, rgba, scales, region) };
  putCache(thumbnailCache, cacheKey, ref, THUMB_CACHE);
  return ref;
}

function portraitMask(tile: ImageData): ImageData {
  const pixels = new Uint8ClampedArray(tile.data);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i + 3] = Math.max(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!) > 20 ? 255 : 0;
  }
  return new ImageData(pixels, tile.width, tile.height);
}

function putCache<K, V>(cache: Map<K, V>, key: K, value: V, maxsize: number): void {
  if (cache.size >= maxsize && !cache.has(key)) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

// ────────────────────────────── shortlist ──────────────────────────────

/**
 * `shortlist(crop, matrix, entries)` ->?3 `inner()` crops + 3 band crops, `cheap`
 * each, cosine against the normalized matrix, max over variants, top-24 unique
 * ids (first occurrence wins). Returns `Map<key, score>`.
 */
export function shortlist(cv: Cv, crop: ImageData, pack: OperatorPack): Map<string, number> {
  const w = crop.width;
  const h = crop.height;
  const variants: ImageData[] = [];
  for (const fraction of [0.74, 0.84, 0.94]) {
    const box = inner(crop, fraction);
    variants.push(new ImageData(new Uint8ClampedArray(box.data), box.width, box.height));
  }
  for (const [top, bottom] of [
    [0.02, 0.62],
    [0.04, 0.74],
    [0.08, 0.86],
  ] as const) {
    variants.push(cropImageData(crop, pyRound(w * 0.08), pyRound(h * top), pyRound(w * 0.92), pyRound(h * bottom)));
  }
  const queries = variants.map((v) => cheap(cv, v));

  const { matrix, entries } = pack;
  const dim = 176;
  const n = entries.length;
  const scores = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const base = i * dim;
    let best = -Infinity;
    for (const q of queries) {
      let dot = 0;
      for (let d = 0; d < dim; d++) dot += matrix[base + d]! * q[d]!;
      if (dot > best) best = dot;
    }
    scores[i] = best;
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[b]! - scores[a]!);
  const keys = new Map<string, number>();
  for (const index of order) {
    const key = entries[index]!.key;
    if (!keys.has(key)) keys.set(key, scores[index]!);
    if (keys.size === 24) break;
  }
  return keys;
}

const HEAD_REGIONS: readonly Region[] = [
  [0.18, 0.08, 0.92, 0.82],
  [0.25, 0.16, 0.98, 0.89],
  [0.07, 0.04, 0.97, 0.94],
];
const HEAD_PRIMARY_LIMIT = 6;
const HEAD_LIMIT = 24;
const HEAD_SEARCH_SIDE = 48;
const HEAD_DETAIL_REGION: Region = [0.26, 0.24, 0.80, 0.79];

function headReference(tile: ImageData, region: Region): ImageData {
  const [left, top, right, bottom] = region;
  return cropImageData(tile, pyRound(left * tile.width), pyRound(top * tile.height),
    pyRound(right * tile.width), pyRound(bottom * tile.height));
}

interface HeadDescriptorBank {
  readonly keys: readonly string[];
  readonly vectors: Float32Array;
}

export interface IdentityReferences {
  readonly heads?: HeadDescriptorBank;
  readonly sift?: SiftBank | null;
}

let headDescriptors: Promise<HeadDescriptorBank> | null = null;
let headTemplates = new WeakMap<OperatorRow, TemplateRow>();
let nativeFaceDescriptors: Promise<{ row: OperatorRow; vector: Float32Array }[]> | null = null;

export function loadHeadDescriptors(cv: Cv): Promise<HeadDescriptorBank> {
  headDescriptors ??= (async () => {
    const rows = await operatorRows() ?? [];
    const bytes = rows.length * HEAD_REGIONS.length * DIM * Float32Array.BYTES_PER_ELEMENT;
    const buffer = globalThis.crossOriginIsolated && typeof SharedArrayBuffer === 'function'
      ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);
    const vectors = new Float32Array(buffer);
    let offset = 0;
    for (const row of rows) {
      for (const region of HEAD_REGIONS) {
        vectors.set(cheap(cv, headReference(row.tile, region)), offset);
        offset += DIM;
      }
    }
    return { keys: rows.map(row => row.key), vectors };
  })().catch((error: unknown) => {
    headDescriptors = null;
    throw error;
  });
  return headDescriptors;
}

function grayFingerprint(cv: Cv, image: ImageData): Float32Array {
  const { data } = resizeRgba(cv, image, 14, 14, cv.INTER_AREA);
  const vector = new Float32Array(14 * 14);
  let mean = 0;
  for (let i = 0; i < vector.length; i++) {
    const offset = i * 4;
    vector[i] = .299 * data[offset]! + .587 * data[offset + 1]! + .114 * data[offset + 2]!;
    mean += vector[i]!;
  }
  mean /= vector.length;
  let squaredLength = 0;
  for (let i = 0; i < vector.length; i++) {
    vector[i] = vector[i]! - mean;
    squaredLength += vector[i]! ** 2;
  }
  const length = Math.sqrt(squaredLength) || 1;
  return vector.map(value => value / length);
}

/** Rank avatar templates against several plausible face positions in the native card. */
export async function rankNativeFaces(cv: Cv, frame: ImageData, limit = 24): Promise<string[]> {
  nativeFaceDescriptors ??= (async () => (await operatorRows() ?? []).map(row => ({
    row,
    vector: grayFingerprint(cv, headReference(row.tile, TALL_FACE_REGION)),
  })))();
  const queries = [];
  // Native reports stretch and shift the portrait within the card frame.
  for (const x of [.37, .45, .53, .61, .69]) {
    for (const y of [.38, .46, .54, .62, .70]) {
      for (const [w, h] of [[.36, .27], [.46, .34], [.40, .40]] as const) {
        queries.push(grayFingerprint(cv, headReference(frame, [x - w / 2, y - h / 2, x + w / 2, y + h / 2])));
      }
    }
  }
  const scores = new Map<string, number>();
  for (const { row, vector } of await nativeFaceDescriptors) {
    let best = scores.get(row.key) ?? -Infinity;
    for (const query of queries) {
      let dot = 0;
      for (let i = 0; i < vector.length; i++) dot += vector[i]! * query[i]!;
      best = Math.max(best, dot);
    }
    scores.set(row.key, best);
  }
  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([key]) => key);
}

async function rankHeads(cv: Cv, crop: ImageData, bank?: HeadDescriptorBank): Promise<Map<string, number>> {
  const query = [crop, inner(crop, 0.84)].map(region => cheap(cv, region));
  const { keys, vectors } = bank ?? await loadHeadDescriptors(cv);
  const scores = new Map<string, number>();
  let offset = 0;
  for (const key of keys) {
    let best = scores.get(key) ?? -Infinity;
    for (let region = 0; region < HEAD_REGIONS.length; region++) {
      for (const incoming of query) {
        let score = 0;
        for (let i = 0; i < DIM; i++) score += vectors[offset + i]! * incoming[i]!;
        best = Math.max(best, score);
      }
      offset += DIM;
    }
    scores.set(key, best);
  }
  return new Map([...scores].sort((a, b) => b[1] - a[1]));
}

/** Combine leading descriptor-ranked keys with optional embedding shortlist hints. */
export function expandPortraitCandidates(
  order: readonly string[], limit = HEAD_LIMIT, hints?: readonly string[],
): Set<string> {
  const expanded = new Set(order.slice(0, limit));
  for (const key of hints ?? []) expanded.add(key);
  return expanded;
}

/** Score all face descriptors, then verify only the leading distinct operators. */
export async function matchPortrait(
  cv: Cv, crop: ImageData, minScore: number, minMargin: number, frame?: ImageData, native = false,
  heads?: HeadDescriptorBank, candidateOrder?: readonly string[], hints?: readonly string[],
): Promise<MatchResult> {
  if (Math.min(crop.width, crop.height) < 16) return { top: null, candidates: [] };
  const order = candidateOrder ?? [...(await rankHeads(cv, crop, heads)).keys()];
  const rows = await operatorRows() ?? [];
  const reference = (row: OperatorRow) => {
    const cached = headTemplates.get(row);
    if (cached) return cached;
    const template = HEAD_REGIONS.slice(0, 2).flatMap(region =>
      templates(cv, portraitMask(headReference(row.tile, region)),
        [42, 48, 55, [49, 39]], HEAD_DETAIL_REGION, false, HEAD_SEARCH_SIDE));
    const result = { key: row.key, name: row.name, template };
    headTemplates.set(row, result);
    return result;
  };
  const keys = new Set(order.slice(0, HEAD_PRIMARY_LIMIT));
  const primary = match(cv, crop, rows.filter(row => keys.has(row.key)).map(reference),
    minScore, minMargin, 9, 3, HEAD_SEARCH_SIDE);
  const [best, next] = primary.candidates;
  if (primary.top && (best?.id === order[0] || (best && best.score >= minScore + .06))) return primary;
  if (best && next && best.id === order[0] && best.score >= minScore + .04 && best.score - next.score >= minMargin * .6) {
    return { top: best, candidates: primary.candidates };
  }
  const expanded = expandPortraitCandidates(order, HEAD_LIMIT, hints);
  if (frame && Math.min(frame.width, frame.height) >= 24) {
    if (!candidateOrder) {
      const pack = await loadOperatorPack();
      if (pack) {
        for (const key of [...shortlist(cv, frame, pack).keys()].slice(0, 8)) expanded.add(key);
      }
      if (native) {
        for (const key of await rankNativeFaces(cv, frame)) expanded.add(key);
      }
    }
    const verified = native
      ? await matchTallOperator(cv, frame, minScore, minMargin, expanded)
      : match(cv, frame, await bankForIndices(cv, rows.flatMap((row, i) => expanded.has(row.key) ? [i] : []),
        [0.37, 0.2, 0.89, 0.86]), minScore, minMargin, 12);
    if (verified.top) return verified;
  }
  return match(cv, crop, rows.filter(row => expanded.has(row.key)).map(reference),
    minScore, minMargin, 9, 3, HEAD_SEARCH_SIDE);
}

// ────────────────────────────── equipment asset / bank ──────────────────────────────

let equipmentPackCache: EquipmentPack | null = null;
let equipmentPackPromise: Promise<EquipmentPack | null> | null = null;
const equipmentAssetCache = new Map<string, ImageData>();
let equipmentNameToIndex: Map<string, number> | null = null;

async function ensureEquipmentPack(): Promise<EquipmentPack | null> {
  if (equipmentPackCache) return equipmentPackCache;
  if (!equipmentPackPromise) {
    equipmentPackPromise = (async () => {
      const pack = await loadEquipmentPack();
      equipmentPackCache = pack;
      if (pack) equipmentNameToIndex = new Map(pack.names.map((name, i) => [name, i] as const));
      return pack;
    })();
  }
  return equipmentPackPromise;
}

/** `equipment_asset(name)` ->?the loaded pack sprite (RGBA `ImageData`) or null. */
export async function equipmentAsset(name: string): Promise<ImageData | null> {
  const cached = equipmentAssetCache.get(name);
  if (cached) return cached;
  const pack = await ensureEquipmentPack();
  if (!pack || !equipmentNameToIndex) return null;
  const index = equipmentNameToIndex.get(name);
  if (index === undefined) return null;
  const tile = pack.sprites[index]!;
  putCache(equipmentAssetCache, name, tile, ASSET_CACHE);
  return tile;
}

const equipmentTemplates = new Map<string, TemplateRow | null>();

/**
 * `equipment_bank()` ->?`(id, name, templates)` rows in pack-name order, using
 * sides `(58,65,72,79)` over region `(0.08,0.08,0.92,0.91)` with `equipment`.
 */
export async function equipmentBank(cv: Cv, names?: ReadonlySet<string>): Promise<TemplateRow[]> {
  const pack = await ensureEquipmentPack();
  if (!pack) return [];
  const ids = equipmentCatalogIndex();
  const bank: TemplateRow[] = [];
  for (const name of pack.names) {
    if (names && !names.has(name)) continue;
    let row = equipmentTemplates.get(name);
    if (row === undefined) {
      const asset = await equipmentAsset(name);
      const template = asset ? templates(cv, asset, [58, 65, 72, 79], [0.08, 0.08, 0.92, 0.91], true) : [];
      row = template.length ? { key: ids.get(name) ?? name, name, template } : null;
      equipmentTemplates.set(name, row);
    }
    if (row) bank.push(row);
  }
  return bank;
}

// ────────────────────────────── match ──────────────────────────────

/**
 * Score one template against the gray square, in the search window
 * `[round(t.y-r), round(t.y+r)+h) × [round(t.x-r), round(t.x+r)+w)` (clipped).
 * Returns the masked `TM_CCOEFF_NORMED` maximum (with -1 for NaN/±inf).
 */
function templateScore(cv: Cv, gray: CvMat, t: Template, radius: number): number {
  const y = Math.max(0, pyRound(t.y - radius));
  const x = Math.max(0, pyRound(t.x - radius));
  const yEnd = Math.min(gray.rows, pyRound(t.y + radius) + t.height);
  const xEnd = Math.min(gray.cols, pyRound(t.x + radius) + t.width);
  const ah = yEnd - y;
  const aw = xEnd - x;
  if (ah < t.height || aw < t.width) return -1;
  // OpenCV.js has no `Mat(mat, rect)` constructor; use `roi` on the gray view.
  const area = (gray as unknown as { roi(rect: Roi): CvMat }).roi({ x, y, width: aw, height: ah });
  let templ: CvMat | null = null;
  let mask: CvMat | null = null;
  try {
    templ = bytesToMat(cv, t.gray, t.width, t.height);
    mask = bytesToMat(cv, t.mask, t.width, t.height);
    const res = runMatchTemplate(cv, area, templ, constant<number>(cv, 'TM_CCOEFF_NORMED'), mask);
    let best = -1;
    for (let i = 0; i < res.data.length; i++) if (res.data[i]! > best) best = res.data[i]!;
    return best;
  } finally {
    if (mask) mask.delete();
    if (templ) templ.delete();
    area.delete();
  }
}

/**
 * `match(crop, bank, min_score, min_margin, search_radius, limit=3)`.
 * Resize to SIDE×SIDE INTER_AREA, gray, best masked search per template, rank by
 * id; top only if score >= min_score AND margin to runner-up >= min_margin.
 */
export function match(
  cv: Cv,
  crop: ImageData,
  bank: readonly TemplateRow[],
  minScore: number,
  minMargin: number,
  searchRadius: number,
  limit = 3,
  searchSide = SIDE,
): MatchResult {
  if (Math.min(crop.width, crop.height) < 16 || bank.length === 0) return { top: null, candidates: [] };
  const square = resizeRgba(cv, crop, searchSide, searchSide, cv.INTER_AREA);
  const gray = grayMat(cv, square);
  try {
    const scores = new Map<string, { name: string; score: number }>();
    for (const row of bank) {
      let best = -1;
      for (const t of row.template) {
        const s = templateScore(cv, gray, t, searchRadius);
        if (s > best) best = s;
      }
      const current = scores.get(row.key);
      if (!current || best > current.score) scores.set(row.key, { name: row.name, score: best });
    }
    const ranked = [...scores.entries()].sort((a, b) => b[1].score - a[1].score);
    const candidates: MatchCandidate[] = [];
    for (const [key, { name, score }] of ranked.slice(0, limit)) {
      if (score >= 0) candidates.push({ id: key, name, score: round3(score) });
    }
    let top: MatchCandidate | null = null;
    if (
      ranked.length >= 2 &&
      ranked[0]![1].score >= minScore &&
      ranked[0]![1].score - ranked[1]![1].score >= minMargin
    ) {
      top = candidates[0] ?? { id: ranked[0]![0], name: ranked[0]![1].name, score: round3(ranked[0]![1].score) };
    }
    return { top, candidates };
  } finally {
    gray.delete();
  }
}

// ────────────────────────────── match_operator ──────────────────────────────

async function bankForPredicate(
  cv: Cv,
  total: number,
  predicate: (entryIndex: number) => boolean,
  region?: Region,
): Promise<TemplateRow[]> {
  const rows: TemplateRow[] = [];
  for (let i = 0; i < total; i++) {
    if (!predicate(i)) continue;
    const ref = await thumbnailReference(cv, i, region);
    if (ref) rows.push({ key: ref.key, name: ref.name, template: ref.template });
  }
  return rows;
}

/**
 * `match_operator(crop, min_score, min_margin)`. Shortlist ->?thumbnail bank ->? * `match(radius 12)`; fallback to the remaining tiles; then the two
 * `PORTRAIT_FACE_REGIONS` agreement path. Attaches `descriptor_score`.
 */
export async function matchOperator(
  cv: Cv, crop: ImageData, minScore: number, minMargin: number,
): Promise<MatchResult> {
  const pack = await loadOperatorPack();
  if (!pack || Math.min(crop.width, crop.height) < 16) return { top: null, candidates: [] };
  const descriptorScores = shortlist(cv, crop, pack);
  const total = pack.entries.length;

  const primary = await bankForPredicate(cv, total, (i) => descriptorScores.has(pack.entries[i]!.key));
  let result = match(cv, crop, primary, minScore, minMargin, 12);
  if (result.top === null) {
    // Native result cards can alter the background and change coarse ranks.
    const rest = await bankForPredicate(cv, total, (i) => !descriptorScores.has(pack.entries[i]!.key));
    result = match(cv, crop, [...primary, ...rest], minScore, minMargin, 12);
  }
  if (result.top === null) {
    // The badge and background can hide an operator from the visual shortlist.
    const keys = new Set<string>(descriptorScores.keys());
    for (const item of result.candidates) keys.add(item.id);
    const scoped = Array.from({ length: total }, (_, i) => i).filter((i) => keys.has(pack.entries[i]!.key));
    const all = Array.from({ length: total }, (_, i) => i);
    for (const pool of [scoped, all]) {
      const [firstRegion, secondRegion] = PORTRAIT_FACE_REGIONS as unknown as [Region, Region];
      const first = match(cv, crop, await bankForIndices(cv, pool, firstRegion), minScore, minMargin, 14);
      if (!first.top) continue;
      const second = match(cv, crop, await bankForIndices(cv, pool, secondRegion), minScore, minMargin, 14);
      if (second.top && first.top.id === second.top.id) {
        const top = { ...first.top, face_score: second.top.score };
        result = { top, candidates: [top, ...result.candidates.filter((item) => item.id !== top.id)].slice(0, 3) };
        break;
      }
    }
  }
  if (result.top) {
    for (const entry of result.candidates) {
      const s = descriptorScores.get(entry.id);
      if (s !== undefined) entry.descriptor_score = round3(s);
    }
  }
  return result;
}

async function bankForIndices(cv: Cv, indices: readonly number[], region: Region): Promise<TemplateRow[]> {
  const rows: TemplateRow[] = [];
  for (const i of indices) {
    const ref = await thumbnailReference(cv, i, region);
    if (ref) rows.push({ key: ref.key, name: ref.name, template: ref.template });
  }
  return rows;
}

// ────────────────────────────── native report portraits ──────────────────────────────

const TALL_FACE_WIDTHS = [76, 84, 92, 100, 108, 112];
const TALL_FACE_SCALES = TALL_FACE_WIDTHS.flatMap(width =>
  [68, 76, 84].map(height => [width, height] as const),
);
const TALL_UPPER_FACE_SCALES = TALL_FACE_WIDTHS.flatMap(width =>
  [68, 72, 76, 80, 84, 88].map(height => [width, height] as const),
);
const TALL_FACE_REGION: Region = [0.4, 0.36, 0.8, 0.76];
const TALL_UPPER_FACE_REGION: Region = [0.22, 0.32, 0.76, 0.66];
const TALL_COARSE_SIDE = 48;
const TALL_COARSE_SCALES = [76, 92, 108].flatMap(width => [68, 80].map(height => [
  pyRound(width * TALL_COARSE_SIDE / SIDE), pyRound(height * TALL_COARSE_SIDE / SIDE),
] as const));
let tallCoarseTemplates = new WeakMap<OperatorRow, TemplateRow>();
let tallFaceTemplates = new WeakMap<OperatorRow, TemplateRow>();

/** Match the central face of a native report card across horizontal and vertical scales. */
export async function matchTallOperator(
  cv: Cv, crop: ImageData, minScore: number, minMargin: number, candidates?: ReadonlySet<string>,
): Promise<MatchResult> {
  if (Math.min(crop.width, crop.height) < 24) return { top: null, candidates: [] };
  const rows = await operatorRows();
  if (!rows) return { top: null, candidates: [] };
  const bankCandidates = (candidates ? rows.filter(row => candidates.has(row.key)) : rows).map(row => {
    const cached = tallCoarseTemplates.get(row);
    if (cached) return cached;
    const reference = {
      key: row.key,
      name: row.name,
      template: templates(cv, portraitMask(row.tile), TALL_COARSE_SCALES, TALL_FACE_REGION, false, TALL_COARSE_SIDE),
    };
    tallCoarseTemplates.set(row, reference);
    return reference;
  });
  const coarse = match(cv, crop, bankCandidates, minScore, minMargin, 10, candidates ? 6 : 24, TALL_COARSE_SIDE);
  const shortlisted = new Set(coarse.candidates.map(candidate => candidate.id));
  const bank = rows.filter(row => shortlisted.has(row.key)).map(row => {
    const cached = tallFaceTemplates.get(row);
    if (cached) return cached;
    const ref = { key: row.key, name: row.name,
      template: templates(cv, portraitMask(row.tile), TALL_FACE_SCALES, TALL_FACE_REGION) };
    tallFaceTemplates.set(row, ref);
    return ref;
  });
  const primary = match(cv, crop, bank, minScore, minMargin, 17);
  const [best, next] = primary.candidates;
  if (primary.top || !best || !next || best.score < minScore - minMargin || best.score - next.score < minMargin / 2) {
    return primary;
  }

  // Some skins crop or shade the lower face. Verify the leading identity
  // against the higher patch, keeping the normal score and margin gates.
  const keys = new Set(primary.candidates.map(candidate => candidate.id));
  const upperBank = rows.filter(row => keys.has(row.key)).map(row => ({
    key: row.key,
    name: row.name,
    template: templates(cv, portraitMask(row.tile), TALL_UPPER_FACE_SCALES, TALL_UPPER_FACE_REGION),
  }));
  const upper = match(cv, crop, upperBank, minScore, minMargin, 17);
  if (upper.top?.id !== best.id) return primary;
  const top = { ...upper.top, face_score: best.score };
  return { top, candidates: [top, ...primary.candidates.slice(1)] };
}

// ────────────────────────────── SIFT keypoint identity ──────────────────────────────
//
// Port of `screenshot_identity.portrait_keypoints` / `operator_keypoint_bank` /
// `match_tall_operator`. SIFT is exposed by the project's custom OpenCV.js build.
// The offline bank (base + skins) holds typed arrays. Descriptor Mats are
// temporary because they are allocated in each worker's OpenCV heap.

interface SiftFeatures {
  /** Interleaved `[x0,y0,x1,y1,...]` keypoint locations (SIFT order). */
  readonly points: Float32Array;
  readonly count: number;
  /** CV_32F `count × 128` descriptors; caller owns (must `.delete()` unless cached). */
  readonly descriptors: CvMat | null;
}

const SIFT_SIGMA_QUERY = 200;
const SIFT_RATIO = 0.79;
const SIFT_MIN_KEYPOINTS = 8;
const SIFT_RESIDUAL = 4;
const SIFT_MIN_FRACTION = 0.55;
const SIFT_MIN_AREA = 850;
const SIFT_DESCRIPTOR_DIM = 128;
/** Unique coarse-ranked operator keys kept for SIFT (24 = accuracy ceiling). */
const SIFT_CANDIDATE_LIMIT = 24;

function newSift(cv: Cv): SiftLike {
  return new (ext(cv).SIFT)(150, 3, 0.02, 12, 1.6, false);
}

/**
 * SIFT keypoint identity is disabled in this release candidate: the offline
 * bank (`packs/sift/*`) is no longer shipped, so tall/native cards fall through
 * to the template + YOLO paths instead.
 */
export function siftAvailable(_cv: Cv): boolean {
  return false;
}

/**
 * `portrait_keypoints(rgb, side, interpolation, detector)`: RGB→GRAY, resize the
 * gray to `side×side`, then SIFT `detectAndCompute`. Caller owns descriptors.
 */
function siftFeatures(cv: Cv, rgb: ImageData, side: number, interpolation: number, detector: SiftLike): SiftFeatures {
  const gray = grayMat(cv, rgb);
  let view: CvMat | null = null;
  let keypoints: KeyPointVectorLike | null = null;
  let descriptors: CvMat | null = null;
  let mask: CvMat | null = null;
  try {
    view = resizeMat(cv, gray, side, side, interpolation);
    keypoints = new (ext(cv).KeyPointVector)();
    descriptors = new (ext(cv).Mat)();
    mask = new (ext(cv).Mat)();
    detector.detectAndCompute(view, mask, keypoints, descriptors);
    const count = keypoints.size();
    const points = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const kp = keypoints.get(i);
      points[i * 2] = kp.pt.x;
      points[i * 2 + 1] = kp.pt.y;
    }
    const hasDescriptors = descriptors.rows === count && count > 0 && descriptors.cols > 0;
    if (!hasDescriptors) {
      descriptors.delete();
      return { points, count, descriptors: null };
    }
    return { points, count, descriptors };
  } catch (error) {
    if (descriptors) descriptors.delete();
    throw error;
  } finally {
    if (mask) mask.delete();
    if (keypoints) keypoints.delete();
    if (view) view.delete();
    gray.delete();
  }
}

/**
 * Coarse shortlist from the offline bank: `rankHeads(coarse)` -> the top
 * `SIFT_CANDIDATE_LIMIT` unique keys -> every offline bank row (base / elite_2 /
 * skins) sharing those keys with `count > 0`.
 */
async function siftCandidateRows(
  cv: Cv, coarse: ImageData, bank: SiftBank | null, heads?: HeadDescriptorBank,
): Promise<SiftBankRowData[]> {
  if (!bank || bank.rows.length === 0) return [];
  const ranked = await rankHeads(cv, coarse, heads);
  const keys = new Set([...ranked.keys()].slice(0, SIFT_CANDIDATE_LIMIT));
  if (keys.size === 0) return [];
  return bank.rows.filter((row) => row.count > 0 && keys.has(row.key));
}

/**
 * `match_tall_operator(crop, min_score, min_margin)`: match stretched native
 * report portraits by consistent facial keypoints (SIFT + Lowe ratio + affine
 * RANSAC with manual inlier counting, since the JS binding returns no mask).
 *
 * `coarse` is a cheap top-square crop; when given, only its coarse-shortlisted
 * operator rows (top `SIFT_CANDIDATE_LIMIT` keys) are used as the SIFT bank,
 * which keeps the per-card cost to a handful of rows instead of all ~495.
 */
export async function matchTallOperatorKeypoints(
  cv: Cv, crop: ImageData, minScore: number, minMargin: number, coarse?: ImageData, references?: IdentityReferences,
): Promise<MatchResult> {
  // SIFT bank is not shipped; always defer to the caller's template fallbacks.
  if (!siftAvailable(cv)) return { top: null, candidates: [] };
  if (Math.min(crop.width, crop.height) < 24) return { top: null, candidates: [] };
  if (!coarse) return { top: null, candidates: [] };
  const tShortlist = now();
  const bank = references?.sift ?? null;
  const candidateRows = await siftCandidateRows(cv, coarse, bank, references?.heads);
  logTiming('identity.sift.shortlist', tShortlist, { candidates: candidateRows.length });
  if (candidateRows.length === 0) return { top: null, candidates: [] };

  const detector = newSift(cv);
  let query: SiftFeatures | null = null;
  let matcher: BFMatcherLike | null = null;
  try {
    query = siftFeatures(cv, crop, SIFT_SIGMA_QUERY, cv.INTER_AREA, detector);
    if (!query.descriptors || query.count < SIFT_MIN_KEYPOINTS) return { top: null, candidates: [] };

    matcher = new (ext(cv).BFMatcher)(ext(cv).NORM_L2, false);
    const byKey = new Map<string, { key: string; name: string; score: number; count: number }>();
    let bankCount = 0;

    for (const row of candidateRows) {
      if (row.count < SIFT_MIN_KEYPOINTS) continue;
      const goodRef: number[] = [];
      const goodQuery: number[] = [];
      let refDescriptors: CvMat | null = null;
      const pairs = new (ext(cv).DMatchVectorVector)();
      try {
        refDescriptors = ext(cv).matFromArray(row.count, SIFT_DESCRIPTOR_DIM, ext(cv).CV_32FC1, row.descriptors);
        matcher.knnMatch(refDescriptors, query.descriptors, pairs, 2);
        const n = pairs.size();
        for (let i = 0; i < n; i++) {
          const pair = pairs.get(i);
          try {
            if (pair.size() < 2) continue;
            const a = pair.get(0);
            const b = pair.get(1);
            if (a.distance < SIFT_RATIO * b.distance) {
              goodRef.push(a.queryIdx);
              goodQuery.push(a.trainIdx);
            }
          } finally {
            pair.delete();
          }
        }
      } finally {
        pairs.delete();
        if (refDescriptors) refDescriptors.delete();
      }
      if (goodRef.length < SIFT_MIN_KEYPOINTS) continue;
      bankCount += 1;

      const confirmed = fitKeypointTransform(cv, goodRef, goodQuery, row.points, query.points);
      if (!confirmed) continue;
      const { count, fraction } = confirmed;
      const score = Math.min(0.99, 0.76 + 0.012 * count + 0.03 * fraction);
      const current = byKey.get(row.key);
      if (!current || count > current.count) {
        byKey.set(row.key, { key: row.key, name: row.name, score, count });
      }
    }

    const ranked = [...byKey.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 3)
      .map((item) => ({
        id: item.key,
        name: item.name,
        score: round3(item.score),
        keypoint_matches: item.count,
      }) as MatchCandidate);

    if (ranked.length > 0) {
      console.info('[cv:perf] identity.sift', ranked.map((c) => ({
        id: c.id,
        score: c.score,
        kp: c.keypoint_matches,
      })), { candidates: candidateRows.length, bank: bankCount });
    } else {
      console.info('[cv:perf] identity.sift', [], { candidates: candidateRows.length, bank: bankCount });
    }

    const top = ranked[0];
    if (!top || (top.score as number) < minScore) return { top: null, candidates: [] };
    if (ranked.length > 1) {
      const count = top.keypoint_matches as number;
      const next = ranked[1]!.keypoint_matches as number;
      if (count - next < Math.max(3, count * minMargin)) return { top: null, candidates: [] };
    }
    return { top, candidates: ranked };
  } catch (error) {
    // Any missing/incompatible binding or runtime failure must not abort the
    // card — degrade to the caller's template fallbacks.
    console.warn('[cv:perf] identity.sift unavailable/failed', error);
    return { top: null, candidates: [] };
  } finally {
    if (query?.descriptors) query.descriptors.delete();
    if (matcher) matcher.delete();
    detector.delete();
  }
}

/**
 * Fit the affine transform `ref -> query` from the Lowe "good" matches, then
 * count inliers manually (the JS `estimateAffine2D` exposes no inlier mask) by
 * reprojection residual. Validates the transform like Python and returns the
 * confirmed count / fraction and convex-hull area gate.
 */
function fitKeypointTransform(
  cv: Cv,
  goodRef: readonly number[],
  goodQuery: readonly number[],
  refPoints: Float32Array,
  queryPoints: Float32Array,
): { count: number; fraction: number } | null {
  const n = goodRef.length;
  const srcData = new Float32Array(n * 2);
  const dstData = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const r = goodRef[i]!;
    const q = goodQuery[i]!;
    srcData[i * 2] = refPoints[r * 2]!;
    srcData[i * 2 + 1] = refPoints[r * 2 + 1]!;
    dstData[i * 2] = queryPoints[q * 2]!;
    dstData[i * 2 + 1] = queryPoints[q * 2 + 1]!;
  }

  const src = ext(cv).matFromArray(n, 2, ext(cv).CV_32FC1, srcData);
  const dst = ext(cv).matFromArray(n, 2, ext(cv).CV_32FC1, dstData);
  let transform: MatLike | null = null;
  try {
    transform = ext(cv).estimateAffine2D(src, dst);
    const m = transform.data64F;
    if (!m || m.length < 6) return null;
    const [a, b, c, d, e, f] = m as unknown as [number, number, number, number, number, number];
    const sx = a;
    const sy = e;
    if (
      !(0.55 <= sx && sx <= 2.5 && 0.55 <= sy && sy <= 2.5 && 0.75 <= sx / sy && sx / sy <= 1.9) ||
      Math.abs(b) > 0.16 * sx ||
      Math.abs(d) > 0.16 * sy
    ) {
      return null;
    }

    // Inliers = reference keypoints whose transformed point reprojects onto the
    // matched query keypoint within `SIFT_RESIDUAL`.
    const confirmed: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = srcData[i * 2]!;
      const y = srcData[i * 2 + 1]!;
      const px = a * x + b * y + c;
      const py = d * x + e * y + f;
      const dx = px - dstData[i * 2]!;
      const dy = py - dstData[i * 2 + 1]!;
      if (Math.sqrt(dx * dx + dy * dy) < SIFT_RESIDUAL) {
        confirmed.push(srcData[i * 2]!, srcData[i * 2 + 1]!);
      }
    }
    const count = confirmed.length / 2;
    const fraction = count / n;
    if (count < SIFT_MIN_KEYPOINTS || fraction < SIFT_MIN_FRACTION) return null;

    // `cv2.contourArea(cv2.convexHull(confirmed))` — computed JS-side (monotone
    // chain + shoelace) so it does not depend on the convexHull/contourArea
    // bindings; numerically identical to OpenCV for the same point set.
    if (convexHullArea(confirmed) < SIFT_MIN_AREA) return null;
    return { count, fraction };
  } finally {
    if (transform) transform.delete();
    dst.delete();
    src.delete();
  }
}

/**
 * Convex-hull area (shoelace) of interleaved `[x0,y0,...]` points. Matches
 * `cv2.contourArea(cv2.convexHull(points))` for the same closed polygon.
 */
function convexHullArea(interleaved: readonly number[]): number {
  const n = interleaved.length / 2;
  if (n < 3) return 0;
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) pts.push([interleaved[i * 2]!, interleaved[i * 2 + 1]!]);
  pts.sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  let area = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area) / 2;
}

// ────────────────────────────── HSV helpers ──────────────────────────────

/** `cv.COLOR_RGB2HSV` on an RGB image ->?3 interleaved `Uint8Array` planes. */
function hsvPlanes(cv: Cv, rgb: ImageData): { h: Uint8Array; s: Uint8Array; v: Uint8Array } {
  const src = rgb3Mat(cv, rgb);
  const hsv = new (ext(cv).Mat)();
  try {
    ext(cv).cvtColor(src, hsv, cv.COLOR_RGB2HSV);
    const pixels = hsv.data;
    const n = rgb.width * rgb.height;
    const h = new Uint8Array(n);
    const s = new Uint8Array(n);
    const v = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      h[i] = pixels[o]!;
      s[i] = pixels[o + 1]!;
      v[i] = pixels[o + 2]!;
    }
    return { h, s, v };
  } finally {
    hsv.delete();
    src.delete();
  }
}

// ────────────────────────────── equipment_tile ──────────────────────────────

/**
 * `equipment_tile(crop)` ->?find the inner white slot border without assuming a
 * tight YOLO crop. Returns the tile sub-ImageData (or the whole crop).
 */
export function equipmentTile(cv: Cv, crop: ImageData): ImageData {
  const h = crop.height;
  const w = crop.width;
  if (Math.min(h, w) < 16) return crop;
  const { s: sat, v: val } = hsvPlanes(cv, toRgb(crop));
  const white = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) white[i] = sat[i]! < 58 && val[i]! > 178 ? 1 : 0;

  // rows = white[:, round(w*.24):round(w*.80)].mean(axis=1)
  const rs = pyRound(w * 0.24);
  const re = pyRound(w * 0.8);
  const rows = new Float64Array(h);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = rs; x < re; x++) sum += white[y * w + x]!;
    rows[y] = re > rs ? sum / (re - rs) : 0;
  }
  // cols = white[round(h*.24):round(h*.82)].mean(axis=0)
  const cs = pyRound(h * 0.24);
  const ce = pyRound(h * 0.82);
  const cols = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = cs; y < ce; y++) sum += white[y * w + x]!;
    cols[x] = ce > cs ? sum / (ce - cs) : 0;
  }

  const tops = borderRuns(rows, 0, pyRound(h * 0.2));
  const bottoms = borderRuns(rows, pyRound(h * 0.8), h);
  const lefts = borderRuns(cols, 0, pyRound(w * 0.2));
  const rights = borderRuns(cols, pyRound(w * 0.8), w);
  if (!tops.length || !bottoms.length || !lefts.length || !rights.length) return crop;

  // When padding spills onto an adjacent slot's white border (or a bright icon
  // edge enters the search band), pick the most square border box, breaking
  // ties by total border coverage and proximity to the crop center.
  const cx = (w - 1) * 0.5;
  const cy = (h - 1) * 0.5;
  let top = tops[0]![0];
  let bottom = bottoms[0]![0];
  let left = lefts[0]![0];
  let right = rights[0]![0];
  let bestAspect = Infinity;
  let bestStrength = -Infinity;
  let bestCenter = Infinity;
  for (const [l, lv] of lefts) {
    for (const [r, rv] of rights) {
      const bw = r - l;
      if (bw <= 0) continue;
      for (const [t, tv] of tops) {
        for (const [b, bv] of bottoms) {
          const bh = b - t;
          if (bh <= 0) continue;
          const aspect = Math.abs(bw - bh);
          const strength = lv + rv + tv + bv;
          const center = Math.abs((l + r) * 0.5 - cx) + Math.abs((t + b) * 0.5 - cy);
          if (
            aspect < bestAspect ||
            (aspect === bestAspect && (strength > bestStrength || (strength === bestStrength && center < bestCenter)))
          ) {
            bestAspect = aspect;
            bestStrength = strength;
            bestCenter = center;
            left = l;
            right = r;
            top = t;
            bottom = b;
          }
        }
      }
    }
  }
  const margin = Math.max(1, pyRound(Math.min(h, w) * 0.021));
  return cropImageData(crop, left + margin, top + margin, right - margin + 1, bottom - margin + 1);
}

const BORDER_WHITE_THRESHOLD = 0.45;

/** Contiguous runs in `[start, end)` with value `>= 0.45`, each as `[peakIndex, peakValue]`. */
function borderRuns(arr: Float64Array, start: number, end: number): [number, number][] {
  const hi = Math.min(arr.length, end);
  const runs: [number, number][] = [];
  let i = Math.max(0, start);
  while (i < hi) {
    if (arr[i]! < BORDER_WHITE_THRESHOLD) {
      i += 1;
      continue;
    }
    let peakIndex = i;
    let peakValue = arr[i]!;
    i += 1;
    while (i < hi && arr[i]! >= BORDER_WHITE_THRESHOLD) {
      if (arr[i]! > peakValue) {
        peakValue = arr[i]!;
        peakIndex = i;
      }
      i += 1;
    }
    runs.push([peakIndex, peakValue]);
  }
  return runs.length > 4 ? runs.sort((a, b) => b[1] - a[1]).slice(0, 4) : runs;
}

// ────────────────────────────── equipment_grade ──────────────────────────────

export interface GradeEvidence {
  readonly gold_coverage: number;
  readonly white_coverage: number;
}

/**
 * `equipment_grade(tile)`. 80×80 INTER_AREA, HSV of `[59:77, 53:77]`, golden /
 * ordinary coverage rules. Returns `[grade, evidence]`.
 */
export function equipmentGrade(cv: Cv, tile: ImageData): [number | null, GradeEvidence | null] {
  if (Math.min(tile.width, tile.height) < 16) return [null, null];
  const square = resizeRgba(cv, tile, SIDE, SIDE, cv.INTER_AREA);
  // square[59:77, 53:77] ->?top=59, bottom=77, left=53, right=77
  const region = cropImageData(square, 53, 59, 77, 77);
  const { h: hue, s: sat, v: val } = hsvPlanes(cv, region);
  const n = hue.length;
  if (n === 0) return [null, { gold_coverage: 0, white_coverage: 0 }];
  let golden = 0;
  let ordinary = 0;
  for (let i = 0; i < n; i++) {
    if (hue[i]! > 12 && hue[i]! < 36 && sat[i]! > 70 && val[i]! > 170) golden += 1;
    if (sat[i]! < 48 && val[i]! > 175) ordinary += 1;
  }
  const gold = golden / n;
  const white = ordinary / n;
  let grade: number | null = null;
  if (gold >= 0.19 && gold >= 1.6 * white) grade = 2;
  else if (white >= 0.14 && white >= 1.6 * gold) grade = 1;
  return [grade, { gold_coverage: round3(gold), white_coverage: round3(white) }];
}

// ────────────────────────────── chroma / cool_channel ──────────────────────────────

/** `chroma(rgb)` ->?per-pixel `[R-G, B-G]` (2 floats/pixel). */
export function chroma(rgb: ImageData): Float32Array {
  const n = rgb.width * rgb.height;
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const r = rgb.data[i * 4]!;
    const g = rgb.data[i * 4 + 1]!;
    const b = rgb.data[i * 4 + 2]!;
    out[i * 2] = r - g;
    out[i * 2 + 1] = b - g;
  }
  return out;
}

/** `cool_channel(rgb)` ->?`clip(max(G,B) - R - 5, 0, 255)` as a gray RGBA image. */
export function coolChannel(rgb: ImageData): ImageData {
  const n = rgb.width * rgb.height;
  const out = new ImageData(rgb.width, rgb.height);
  for (let i = 0; i < n; i++) {
    const r = rgb.data[i * 4]!;
    const g = rgb.data[i * 4 + 1]!;
    const b = rgb.data[i * 4 + 2]!;
    const raw = Math.max(g, b) - r - 5;
    const v = raw < 0 ? 0 : raw > 255 ? 255 : raw;
    out.data[i * 4] = v;
    out.data[i * 4 + 1] = v;
    out.data[i * 4 + 2] = v;
    out.data[i * 4 + 3] = 255;
  }
  return out;
}

/** `mask[round(h*.72):, round(w*.73):] = 0; mask[:round(h*.20), :round(w*.20)] = 0`. */
function applyCornerMask(mask: Uint8Array, w: number, h: number): void {
  const rs = pyRound(h * 0.72);
  const cs = pyRound(w * 0.73);
  for (let y = rs; y < h; y++) for (let x = cs; x < w; x++) mask[y * w + x] = 0;
  const rt = pyRound(h * 0.2);
  const cl = pyRound(w * 0.2);
  for (let y = 0; y < rt; y++) for (let x = 0; x < cl; x++) mask[y * w + x] = 0;
}

// ────────────────────────────── color_references ──────────────────────────────

interface ColorReference {
  /** Measured central RGB region (opaque). */
  readonly sprite: ImageData;
  /** Measured region width/height. */
  readonly width: number;
  readonly height: number;
  /** Mask over the measured region (0/1). */
  readonly mask: Uint8Array;
  /** Measured pixel indices (row-major) used to gather query/reference colors. */
  readonly measured: Uint32Array;
  /** Reference chroma values for the measured pixels, interleaved `[RG, BG]`. */
  readonly referenceColors: Float32Array;
  /** Search offset `round(pad + (SIDE - side)/2)`. */
  readonly offset: number;
  /** Cool shape over the measured region (RGBA gray), or null. */
  readonly coolShape: ImageData | null;
}

let colorReferenceCache = new Map<string, ColorReference[]>();

/**
 * `color_references(name)` ->?sides 50..82 step 4; pad `round(side*0.07)`;
 * mask `alpha>=165` with corner masking; measured pixels in row-major order;
 * cool shape when `count(cool>=10) >= 170`. Returns one `ColorReference` per side.
 */
export async function colorReferences(cv: Cv, name: string): Promise<ColorReference[]> {
  const cached = colorReferenceCache.get(name);
  if (cached) return cached;
  const asset = await equipmentAsset(name);
  if (!asset) return [];
  const assetRgb = toRgb(asset);

  // Python: cool = (cool_channel(asset[:, :, :3]) * asset[:, :, 3] / 255) as uint8.
  const coolRaw = coolChannel(assetRgb);
  const cool = new ImageData(asset.width, asset.height);
  let coolPixels = 0;
  for (let i = 0; i < asset.width * asset.height; i++) {
    const v = (coolRaw.data[i * 4]! * asset.data[i * 4 + 3]!) / 255;
    const value = Math.trunc(v);
    cool.data[i * 4] = value;
    cool.data[i * 4 + 1] = value;
    cool.data[i * 4 + 2] = value;
    cool.data[i * 4 + 3] = 255;
    if (value >= 10) coolPixels += 1;
  }
  const hasCoolShape = coolPixels >= 170;

  const references: ColorReference[] = [];
  for (let side = 50; side <= 82; side += 4) {
    const rgba = resizeRgba(cv, asset, side, side, cv.INTER_AREA);
    const pad = pyRound(side * 0.07);
    const central = cropImageData(rgba, pad, pad, side - pad, side - pad);
    const w = central.width;
    const h = central.height;
    if (w <= 0 || h <= 0) continue;
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) mask[i] = central.data[i * 4 + 3]! >= 165 ? 1 : 0;
    applyCornerMask(mask, w, h);
    let count = 0;
    for (let i = 0; i < w * h; i++) if (mask[i]) count += 1;
    if (count < 80) continue;

    const rgbCentral = toRgb(central);
    const chromaAll = chroma(rgbCentral);
    const measured: number[] = [];
    const referenceColors: number[] = [];
    for (let i = 0; i < w * h; i++) {
      if (!mask[i]) continue;
      measured.push(i);
      referenceColors.push(chromaAll[i * 2]!, chromaAll[i * 2 + 1]!);
    }

    let coolShape: ImageData | null = null;
    if (hasCoolShape) {
      const scaled = resizeRgba(cv, cool, side, side, cv.INTER_AREA);
      const coolCentral = cropImageData(scaled, pad, pad, side - pad, side - pad);
      const out = new ImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        out.data[i * 4] = coolCentral.data[i * 4]!;
        out.data[i * 4 + 1] = coolCentral.data[i * 4 + 1]!;
        out.data[i * 4 + 2] = coolCentral.data[i * 4 + 2]!;
        out.data[i * 4 + 3] = coolCentral.data[i * 4 + 3]!;
      }
      // The cool shape is a 1-channel array in Python; corner masking sets it to 0.
      const coolMask = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) coolMask[i] = out.data[i * 4]!;
      applyCornerMask(coolMask, w, h);
      for (let i = 0; i < w * h; i++) {
        const v = coolMask[i]!;
        out.data[i * 4] = v;
        out.data[i * 4 + 1] = v;
        out.data[i * 4 + 2] = v;
        out.data[i * 4 + 3] = 255;
      }
      coolShape = out;
    }

    references.push({
      sprite: rgbCentral,
      width: w,
      height: h,
      mask,
      measured: Uint32Array.from(measured),
      referenceColors: Float32Array.from(referenceColors),
      offset: pyRound(pad + (SIDE - side) / 2),
      coolShape,
    });
  }
  putCache(colorReferenceCache, name, references, COLOR_CACHE);
  return references;
}

function colorReferenceMats(cv: Cv, ref: ColorReference): { rgb: CvMat; mask: CvMat } {
  const rgb = new (ext(cv).Mat)(ref.height, ref.width, constant<number>(cv, 'CV_8UC3'));
  const mask = new (ext(cv).Mat)(ref.height, ref.width, constant<number>(cv, 'CV_8UC1'));
  const rgbPixels = rgb.data;
  const maskPixels = mask.data;
  const n = ref.width * ref.height;
  for (let i = 0; i < n; i++) {
    rgbPixels[i * 3] = ref.sprite.data[i * 4]!;
    rgbPixels[i * 3 + 1] = ref.sprite.data[i * 4 + 1]!;
    rgbPixels[i * 3 + 2] = ref.sprite.data[i * 4 + 2]!;
    maskPixels[i] = ref.mask[i]! ? 255 : 0;
  }
  return { rgb, mask };
}

// ────────────────────────────── color_score ──────────────────────────────

/**
 * `color_score(square, query_colors, name)`. Masked `TM_CCOEFF_NORMED`, argmax,
 * mean color difference on measured pixels ->?penalty `/170`; score
 * `max over refs of (local - 0.60*penalty)`.
 */
export async function colorScore(
  cv: Cv, square: ImageData, queryColors: Float32Array, name: string,
): Promise<number> {
  const references = await colorReferences(cv, name);
  const squareRgb = toRgb(square);
  const sqMat = rgb3Mat(cv, squareRgb);
  const sqW = square.width;
  const sqH = square.height;
  let best = -1;
  try {
    for (const ref of references) {
      const h = ref.height;
      const w = ref.width;
      const start = Math.max(0, ref.offset - 8);
      const end = ref.offset + 9;
      // area = square[start:end+h-1, start:end+w-1] (Python slice semantics)
      const ax1 = Math.min(sqW, end + h - 1);
      const ay1 = Math.min(sqH, end + h - 1);
      const aw = ax1 - start;
      const ah = ay1 - start;
      if (aw < w || ah < h) continue;
      const area = (sqMat as unknown as { roi(rect: Roi): MatLike }).roi({ x: start, y: start, width: aw, height: ah }) as unknown as CvMat;
      const { rgb, mask } = colorReferenceMats(cv, ref);
      try {
        const res = runMatchTemplate(cv, area, rgb, constant<number>(cv, 'TM_CCOEFF_NORMED'), mask);
        let bestVal = -Infinity;
        let bestIdx = 0;
        for (let i = 0; i < res.data.length; i++) {
          if (res.data[i]! > bestVal) {
            bestVal = res.data[i]!;
            bestIdx = i;
          }
        }
        if (bestIdx < 0 || res.cols === 0) continue;
        const y = Math.floor(bestIdx / res.cols);
        const x = bestIdx % res.cols;
        // colors = query_colors[y+start:y+start+h, x+start:x+start+w][measured]
        let diffSum = 0;
        let n = 0;
        for (let k = 0; k < ref.measured.length; k++) {
          const idx = ref.measured[k]!;
          const py = y + start + Math.floor(idx / w);
          const px = x + start + (idx % w);
          if (py < 0 || py >= sqH || px < 0 || px >= sqW) continue;
          const qp = py * sqW + px;
          const qr = queryColors[qp * 2]!;
          const qb = queryColors[qp * 2 + 1]!;
          const rr = ref.referenceColors[k * 2]!;
          const rb = ref.referenceColors[k * 2 + 1]!;
          diffSum += Math.abs(qr - rr) + Math.abs(qb - rb);
          n += 2;
        }
        const penalty = n > 0 ? diffSum / n / 170 : 0;
        best = Math.max(best, bestVal - 0.6 * penalty);
      } finally {
        mask.delete();
        rgb.delete();
        area.delete();
      }
    }
  } finally {
    sqMat.delete();
  }
  return best;
}

// ────────────────────────────── cool_score ──────────────────────────────

/**
 * `cool_score(query, name)` ->?`TM_CCORR_NORMED` of the cool query vs each cool
 * reference, max within `[start:end, start:end]` where `start=offset-8`.
 */
export async function coolScore(cv: Cv, query: ImageData, name: string): Promise<number> {
  const references = await colorReferences(cv, name);
  const qMat = grayMat(cv, query);
  let best = 0;
  try {
    for (const ref of references) {
      if (!ref.coolShape) continue;
      const refMat = grayMat(cv, ref.coolShape);
      try {
        if (qMat.rows < refMat.rows || qMat.cols < refMat.cols) continue;
        const res = runMatchTemplate(cv, qMat, refMat, constant<number>(cv, 'TM_CCORR_NORMED'), null);
        const start = Math.max(0, ref.offset - 8);
        const end = ref.offset + 9;
        for (let y = start; y < Math.min(end, res.rows); y++) {
          for (let x = start; x < Math.min(end, res.cols); x++) {
            const v = res.data[y * res.cols + x]!;
            if (v > best) best = v;
          }
        }
      } finally {
        refMat.delete();
      }
    }
  } finally {
    qMat.delete();
  }
  return best;
}

// ────────────────────────────── premultiplied_equipment ──────────────────────────────

interface Premultiplied {
  /** Interleaved RGBA float32 in [0,1]; RGB premultiplied by alpha. */
  readonly rgba: Float32Array;
  readonly width: number;
  readonly height: number;
}

let premultipliedCache = new Map<string, Premultiplied>();

/** `premultiplied_equipment(name)` ->?asset/255 with RGB premultiplied by alpha. */
export async function premultipliedEquipment(name: string): Promise<Premultiplied | null> {
  const cached = premultipliedCache.get(name);
  if (cached) return cached;
  const asset = await equipmentAsset(name);
  if (!asset) return null;
  const n = asset.width * asset.height;
  const rgba = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const a = asset.data[i * 4 + 3]! / 255;
    rgba[i * 4] = (asset.data[i * 4]! / 255) * a;
    rgba[i * 4 + 1] = (asset.data[i * 4 + 1]! / 255) * a;
    rgba[i * 4 + 2] = (asset.data[i * 4 + 2]! / 255) * a;
    rgba[i * 4 + 3] = a;
  }
  const value: Premultiplied = { rgba, width: asset.width, height: asset.height };
  putCache(premultipliedCache, name, value, ASSET_CACHE);
  return value;
}

/** Build a float RGBA Mat (CV_32FC4) from interleaved values. */
function floatRgbaMat(cv: Cv, rgba: Float32Array, w: number, h: number): CvMat {
  const mat = new (ext(cv).Mat)(h, w, constant<number>(cv, 'CV_32FC4'));
  mat.data32F!.set(rgba);
  return mat;
}

// ────────────────────────────── detail_reference ──────────────────────────────

interface DetailReference {
  /** Un-premultiplied RGB, interleaved 3 floats/pixel (clipped to [0,1]). */
  readonly rgb: Float32Array;
  /** `clip((alpha-0.82)/0.18, 0, 1)` after badge masking. */
  readonly mask: Float32Array;
  readonly width: number;
  readonly height: number;
  /** `3 * sum(mask^2)` (after badge masking). */
  readonly support: number;
}

let detailReferenceCache = new Map<string, DetailReference>();

/**
 * `detail_reference(name, side, blur)`. Premultiplied RGBA ->?INTER_AREA ->? * GaussianBlur `(0,0),blur` ->?un-premultiplied RGB / `alpha`, feather mask
 * `clip((alpha-0.82)/0.18,0,1)`, punch out two badge regions, `support = 3*sum(mask²)`.
 */
export async function detailReference(cv: Cv, name: string, side: number, blur: number): Promise<DetailReference | null> {
  const cacheKey = `${name}|${side}|${blur}`;
  const cached = detailReferenceCache.get(cacheKey);
  if (cached) return cached;
  const premul = await premultipliedEquipment(name);
  if (!premul) return null;

  const src = floatRgbaMat(cv, premul.rgba, premul.width, premul.height);
  let resized: CvMat | null = null;
  let blurred: CvMat | null = null;
  try {
    resized = resizeMat(cv, src, side, side, cv.INTER_AREA);
    blurred = new (ext(cv).Mat)();
    ext(cv).GaussianBlur(resized, blurred, new cv.Size(0, 0), blur);
    const data = blurred.data32F!;
    const n = side * side;
    const rgb = new Float32Array(n * 3);
    const mask = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const alpha = data[i * 4 + 3]!;
      const denom = Math.max(alpha, EPS);
      rgb[i * 3] = data[i * 4]! / denom;
      rgb[i * 3 + 1] = data[i * 4 + 1]! / denom;
      rgb[i * 3 + 2] = data[i * 4 + 2]! / denom;
      const m = (alpha - 0.82) / 0.18;
      mask[i] = m < 0 ? 0 : m > 1 ? 1 : m;
    }
    // Python applies the badge masks BEFORE computing support? No: it returns
    // `3*sum(mask²)` over the badge-masked `mask`. We mutate `mask` first.
    const badge = pyRound(side * 0.23);
    for (let y = 0; y < badge && y < side; y++) for (let x = 0; x < badge && x < side; x++) mask[y * side + x] = 0;
    const rs = pyRound(side * 0.72);
    const cs = pyRound(side * 0.68);
    for (let y = rs; y < side; y++) for (let x = cs; x < side; x++) mask[y * side + x] = 0;
    let maskSumSq = 0;
    for (let i = 0; i < n; i++) maskSumSq += mask[i]! * mask[i]!;

    const ref: DetailReference = { rgb, mask, width: side, height: side, support: 3 * maskSumSq };
    putCache(detailReferenceCache, cacheKey, ref, DETAIL_CACHE);
    return ref;
  } finally {
    if (blurred) blurred.delete();
    if (resized) resized.delete();
    src.delete();
  }
}

// ────────────────────────────── detail_error ──────────────────────────────

/**
 * `detail_error(square, name, blur)` ->?min over candidate sides of
 * `sqrt(max(0, min(TM_SQDIFF))/support)`. `square` is DETAIL_SIDE² RGB float.
 */
export async function detailError(cv: Cv, square: Float32Array, name: string, blur: number): Promise<number> {
  const sqMat = new (ext(cv).Mat)(DETAIL_SIDE, DETAIL_SIDE, constant<number>(cv, 'CV_32FC3'));
  sqMat.data32F!.set(square);
  let best = 1;
  try {
    const radius = pyRound(DETAIL_SIDE * 0.09);
    const sideStart = pyRound(DETAIL_SIDE * 0.61);
    for (let side = sideStart; side <= DETAIL_SIDE; side++) {
      const ref = await detailReference(cv, name, side, blur);
      if (!ref || ref.support < 15) continue;
      const offset = pyRound((DETAIL_SIDE - side) / 2);
      const start = Math.max(0, offset - radius);
      const end = offset + radius + 1;
      if (DETAIL_SIDE < side) continue;
      const rgb = new (ext(cv).Mat)(ref.height, ref.width, constant<number>(cv, 'CV_32FC3'));
      const mask = new (ext(cv).Mat)(ref.height, ref.width, constant<number>(cv, 'CV_32FC1'));
      rgb.data32F!.set(ref.rgb);
      mask.data32F!.set(ref.mask);
      try {
        const res = runMatchTemplate(cv, sqMat, rgb, constant<number>(cv, 'TM_SQDIFF'), mask);
        let minErr = Infinity;
        for (let y = start; y < Math.min(end, res.rows); y++) {
          for (let x = start; x < Math.min(end, res.cols); x++) {
            const v = res.data[y * res.cols + x]!;
            if (v < minErr) minErr = v;
          }
        }
        if (minErr === Infinity) continue;
        best = Math.min(best, Math.sqrt(Math.max(0, minErr) / ref.support));
      } finally {
        mask.delete();
        rgb.delete();
      }
    }
  } finally {
    sqMat.delete();
  }
  return best;
}

// ────────────────────────────── match_equipment_detail ──────────────────────────────

/**
 * `match_equipment_detail(tile, color, min_score, min_margin)`. 64×64 (INTER_LINEAR
 * when min<64 else INTER_AREA), GaussianBlur 0.75, then gate on the smallest
 * detail error vs score/error/margin.
 */
export async function matchEquipmentDetail(
  cv: Cv,
  tile: ImageData,
  color: readonly (readonly [number, MatchCandidate])[],
  minScore: number,
  minMargin: number,
): Promise<MatchCandidate | null> {
  const minSide = Math.min(tile.width, tile.height);
  if (minSide < 24) return null;
  const interpolation = minSide < DETAIL_SIDE ? cv.INTER_LINEAR : cv.INTER_AREA;
  const resized = resizeRgba(cv, tile, DETAIL_SIDE, DETAIL_SIDE, interpolation);
  const blurred = gaussianBlurRgba(cv, resized, 0.75);
  const square = new Float32Array(DETAIL_SIDE * DETAIL_SIDE * 3);
  for (let i = 0; i < DETAIL_SIDE * DETAIL_SIDE; i++) {
    square[i * 3] = blurred.data[i * 4]! / 255;
    square[i * 3 + 1] = blurred.data[i * 4 + 1]! / 255;
    square[i * 3 + 2] = blurred.data[i * 4 + 2]! / 255;
  }

  const detail: [number, number][] = [];
  for (let i = 0; i < color.length; i++) {
    const err = await detailError(cv, square, color[i]![1].name, 0.75);
    detail.push([err, i]);
  }
  detail.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (detail.length === 0) return null;
  const [error, index] = detail[0]!;
  const [score, item] = color[index]!;
  const second = detail.length > 1 ? detail[1]![0] : Infinity;
  const itemScore = typeof item.score === 'number' ? item.score : 0;
  if (
    Math.max(score, itemScore) < minScore - 0.16 ||
    error > 0.12 ||
    second - error < Math.max(0.012, minMargin * 0.1, error * 0.18)
  ) {
    return null;
  }
  return { ...item, gray_score: item.score, score: round3(score), detail_error: round3(error) };
}

// ────────────────────────────── hammer head ──────────────────────────────

const HAMMER_BASE_NAME = '维式重锤';
const HAMMER_ACCEL_NAME = '加速维式重锤';
const HAMMER_TREMOR_NAME = '战栗维式重锤';
const HAMMER_RED_VARIANTS: readonly string[] = [
  '坚固维式重锤',
  '战栗维式重锤',
  '灼燃维式重锤',
  '电流维式重锤',
  '终极维式重锤',
];
const HAMMER_VARIANT_SET = new Set<string>(HAMMER_HEAD_VARIANTS);
const HAMMER_SCALES: readonly number[] = [56, 62, 68, 74, 80];
const HAMMER_SHIFTS: readonly number[] = [-8, -4, 0, 4, 8];
const HAMMER_RED_GRID = 16;
const HAMMER_RED_BLUR = 2.4;
const HAMMER_RED_THRESH = 20;
const HAMMER_RED_MIN_STRENGTH = 6.3;
const HAMMER_RED_MIN_COS = 0.78;
const HAMMER_RED_MIN_GAP = 0.08;
const HAMMER_RED_HIGH_COS = 0.84;
const HAMMER_RED_HIGH_GAP = 0.15;
const HAMMER_COARSE_DROP = 0.08;
const HAMMER_COARSE_DROP_HI = 0.14;
const HAMMER_TRUST_RED_COS = 0.85;
const HAMMER_TRUST_RED_GAP = 0.25;
const HAMMER_TRUST_RED_STRENGTH = 25;
const HAMMER_MIN_COARSE = 0.72;
const HAMMER_FAMILY_GAP = 0.04;
const HAMMER_BASE_MAX_STRENGTH = 5;
const HAMMER_STRAY_COS = 0.65;
const HAMMER_DETAIL_BLOCK_STRENGTH = 30;
const HAMMER_UP_SHIFT_RAD = 10;
const HAMMER_UP_OFFSETS: readonly number[] = [-1, 0, 1];
const HAMMER_UP_W_GRAY = 0.5;
const HAMMER_UP_W_FLAME = 0.4;
const HAMMER_UP_TREMOR_PENALTY = 0.06;
const HAMMER_UP_MIN_GAP = 0.06;
const HAMMER_UP_MIN_PEAK = 0.68;
const HAMMER_UP_AGREE_BASE_MAX = 0.015;
const HAMMER_UP_AGREE_ACCEL_MAX = 0.03;

function isHammerVariant(name: string): boolean {
  return HAMMER_VARIANT_SET.has(name);
}

function redAccent(r: number, g: number, b: number): number {
  return (r - g) - 0.4 * Math.max(g - b, 0);
}

/** Median matching `np.median` (averages the two middle elements when even). */
function medianValue(values: number[]): number {
  values.sort((a, b) => a - b);
  const mid = values.length >> 1;
  return values.length % 2 === 1 ? values[mid]! : (values[mid - 1]! + values[mid]!) * 0.5;
}

/** Median background red-accent offset sampled from outer non-hammer margins. */
function hammerBackgroundOffset(rgb: ImageData): number {
  const { width, data } = rgb;
  const samples: number[] = [];
  const push = (x0: number, x1: number, y0: number, y1: number) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        samples.push(redAccent(data[i]!, data[i + 1]!, data[i + 2]!));
      }
    }
  };
  push(0, 4, 0, 4);
  push(SIDE - 4, SIDE, 0, 4);
  push(0, 6, 25, 45);
  push(SIDE - 6, SIDE, 25, 45);
  return samples.length > 0 ? medianValue(samples) : 0;
}

/** Pool an 80×80 float32 red-accent map onto 16×16 via GaussianBlur + 5×5 box average. */
function poolRedGrid(cv: Cv, srcMat: MatLike, blMat: MatLike, ra80: Float32Array, ksize: unknown): Float32Array {
  srcMat.data32F!.set(ra80);
  ext(cv).GaussianBlur(srcMat, blMat, ksize, HAMMER_RED_BLUR);
  const blurred = blMat.data32F!;
  const out = new Float32Array(HAMMER_RED_GRID * HAMMER_RED_GRID);
  const cell = SIDE / HAMMER_RED_GRID; // 5 (matches INTER_AREA for 80 -> 16)
  const invArea = 1 / (cell * cell);
  for (let gy = 0; gy < HAMMER_RED_GRID; gy++) {
    const y0 = gy * cell;
    for (let gx = 0; gx < HAMMER_RED_GRID; gx++) {
      const x0 = gx * cell;
      let sum = 0;
      for (let dy = 0; dy < cell; dy++) {
        const row = (y0 + dy) * SIDE + x0;
        for (let dx = 0; dx < cell; dx++) sum += blurred[row + dx]!;
      }
      out[gy * HAMMER_RED_GRID + gx] = sum * invArea;
    }
  }
  return out;
}

/**
 * Full-tile (8×8 cells of 10×10 px on an 80×80 RGB tile) pooled yellow-suppressed
 * red-accent map (`max((R-G) - 0.4*max(G-B, 0) - bg - 20, 0)`, `mean + 0.18*max`),
 * masking the bottom-right grade badge (`y >= 58, x >= 52`). Retained for tests.
 */
export function pooledHammerHead(rgb: ImageData, subtractBackground = false): Float32Array {
  const offset = subtractBackground ? hammerBackgroundOffset(rgb) : 0;
  const grid = 8;
  const cell = SIDE / grid; // 10
  const out = new Float32Array(grid * grid);
  const { width, data } = rgb;
  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      let sum = 0;
      let max = 0;
      const y0 = gy * cell;
      const x0 = gx * cell;
      for (let dy = 0; dy < cell; dy++) {
        const y = y0 + dy;
        for (let dx = 0; dx < cell; dx++) {
          const x = x0 + dx;
          if (y >= 58 && x >= 52) continue;
          const i = (y * width + x) * 4;
          const v = redAccent(data[i]!, data[i + 1]!, data[i + 2]!) - offset - HAMMER_RED_THRESH;
          if (v > 0) {
            sum += v;
            if (v > max) max = v;
          }
        }
      }
      out[gy * grid + gx] = sum / (cell * cell) + 0.18 * max;
    }
  }
  return out;
}

interface HammerProfile {
  readonly name: string;
  /** L2-normalized 256-vectors aligned to `HAMMER_SCALES × HAMMER_SHIFTS × HAMMER_SHIFTS`. */
  readonly variants: readonly Float32Array[];
  /** Contiguous backing buffer (`125 * 256`) for cache-friendly shared-pose scoring. */
  readonly flat: Float32Array;
}

let hammerHeadProfilesCache: HammerProfile[] | null = null;
let hammerHeadProfilesPromise: Promise<HammerProfile[]> | null = null;

/**
 * Build shared-pose 16×16 blurred red-accent templates for the 5 red-accented
 * hammer variants across 5 scales × 5×5 shifts (125 poses covering ±8 px).
 * Stores only JS TypedArrays (no cached OpenCV Mats).
 */
export function hammerHeadProfiles(cv: Cv): Promise<HammerProfile[]> {
  if (hammerHeadProfilesCache) return Promise.resolve(hammerHeadProfilesCache);
  if (!hammerHeadProfilesPromise) {
    hammerHeadProfilesPromise = (async () => {
      const dim = HAMMER_RED_GRID * HAMMER_RED_GRID;
      const poseCount = HAMMER_SCALES.length * HAMMER_SHIFTS.length * HAMMER_SHIFTS.length;
      const srcMat = new (ext(cv).Mat)(SIDE, SIDE, constant<number>(cv, 'CV_32FC1'));
      const blMat = new (ext(cv).Mat)();
      const ksize = new cv.Size(0, 0);
      const buf = new Float32Array(SIDE * SIDE);
      const profiles: HammerProfile[] = [];
      try {
        for (const name of HAMMER_RED_VARIANTS) {
          const premul = await premultipliedEquipment(name);
          if (!premul) continue;
          const assetRgb = new ImageData(premul.width, premul.height);
          for (let i = 0; i < premul.width * premul.height; i++) {
            assetRgb.data[i * 4] = premul.rgba[i * 4]! * 255;
            assetRgb.data[i * 4 + 1] = premul.rgba[i * 4 + 1]! * 255;
            assetRgb.data[i * 4 + 2] = premul.rgba[i * 4 + 2]! * 255;
            assetRgb.data[i * 4 + 3] = 255;
          }
          const flat = new Float32Array(poseCount * dim);
          const variants: Float32Array[] = [];
          let poseIdx = 0;
          for (const side of HAMMER_SCALES) {
            const art = resizeRgb(cv, assetRgb, side, side, cv.INTER_AREA);
            const ra0 = new Float32Array(side * side);
            for (let i = 0; i < side * side; i++) {
              const v = redAccent(art.data[i * 4]!, art.data[i * 4 + 1]!, art.data[i * 4 + 2]!) - HAMMER_RED_THRESH;
              if (v > 0) ra0[i] = v;
            }
            const center = Math.trunc((SIDE - side) / 2);
            for (const dy of HAMMER_SHIFTS) {
              for (const dx of HAMMER_SHIFTS) {
                buf.fill(0);
                const x0 = center + dx;
                const y0 = center + dy;
                const sx0 = Math.max(0, -x0);
                const sy0 = Math.max(0, -y0);
                const dx0 = Math.max(0, x0);
                const dy0 = Math.max(0, y0);
                const cw = Math.min(side - sx0, SIDE - dx0);
                const ch = Math.min(side - sy0, SIDE - dy0);
                for (let ry = 0; ry < ch; ry++) {
                  const dstRow = (dy0 + ry) * SIDE + dx0;
                  const srcRow = (sy0 + ry) * side + sx0;
                  for (let rx = 0; rx < cw; rx++) buf[dstRow + rx] = ra0[srcRow + rx]!;
                }
                for (let y = 58; y < SIDE; y++) {
                  for (let x = 52; x < SIDE; x++) buf[y * SIDE + x] = 0;
                }
                const feat = poolRedGrid(cv, srcMat, blMat, buf, ksize);
                let normSq = 0;
                for (let i = 0; i < dim; i++) normSq += feat[i]! * feat[i]!;
                const invNorm = 1 / Math.max(EPS, Math.sqrt(normSq));
                const off = poseIdx * dim;
                for (let i = 0; i < dim; i++) flat[off + i] = feat[i]! * invNorm;
                variants.push(flat.subarray(off, off + dim));
                poseIdx += 1;
              }
            }
          }
          profiles.push({ name, variants, flat });
        }
      } finally {
        blMat.delete();
        srcMat.delete();
      }
      hammerHeadProfilesCache = profiles;
      return profiles;
    })();
  }
  return hammerHeadProfilesPromise;
}

interface RedMatchResult {
  readonly strength: number;
  readonly bestScore: number;
  readonly bestName: string | null;
  readonly gap: number;
}

async function matchRedShared(cv: Cv, squareRgb: ImageData): Promise<RedMatchResult> {
  const offset = hammerBackgroundOffset(squareRgb);
  const ra = new Float32Array(SIDE * SIDE);
  const { width, data } = squareRgb;
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      if (y >= 58 && x >= 52) continue;
      const i = (y * width + x) * 4;
      const v = redAccent(data[i]!, data[i + 1]!, data[i + 2]!) - offset - HAMMER_RED_THRESH;
      if (v > 0) ra[y * SIDE + x] = v;
    }
  }
  const srcMat = new (ext(cv).Mat)(SIDE, SIDE, constant<number>(cv, 'CV_32FC1'));
  const blMat = new (ext(cv).Mat)();
  let feat: Float32Array;
  try {
    feat = poolRedGrid(cv, srcMat, blMat, ra, new cv.Size(0, 0));
  } finally {
    blMat.delete();
    srcMat.delete();
  }
  const dim = HAMMER_RED_GRID * HAMMER_RED_GRID;
  let normSq = 0;
  for (let i = 0; i < dim; i++) normSq += feat[i]! * feat[i]!;
  const strength = Math.sqrt(normSq);
  if (strength < EPS) return { strength, bestScore: 0, bestName: null, gap: 0 };
  const inv = 1 / strength;
  for (let i = 0; i < dim; i++) feat[i] = feat[i]! * inv;

  const profiles = await hammerHeadProfiles(cv);
  let bestScore = -Infinity;
  let bestProf = -1;
  let bestPose = 0;
  for (let p = 0; p < profiles.length; p++) {
    const prof = profiles[p]!;
    const count = prof.variants.length;
    const flat = prof.flat;
    for (let k = 0; k < count; k++) {
      const off = k * dim;
      let dot = 0;
      for (let i = 0; i < dim; i++) dot += flat[off + i]! * feat[i]!;
      if (dot > bestScore) {
        bestScore = dot;
        bestProf = p;
        bestPose = k;
      }
    }
  }
  if (bestProf < 0) return { strength, bestScore: 0, bestName: null, gap: 0 };
  // Evaluate the runner-up strictly at the winning pose (shared-pose rel_tol = 0)
  // so 灼燃 cannot slide onto 电流's jagged lightning silhouette.
  let secondScore = -Infinity;
  const winOff = bestPose * dim;
  for (let p = 0; p < profiles.length; p++) {
    if (p === bestProf) continue;
    const flat = profiles[p]!.flat;
    let dot = 0;
    for (let i = 0; i < dim; i++) dot += flat[winOff + i]! * feat[i]!;
    if (dot > secondScore) secondScore = dot;
  }
  const gap = secondScore > -Infinity ? bestScore - secondScore : bestScore;
  return { strength, bestScore, bestName: profiles[bestProf]!.name, gap };
}

interface HammerUpperTemplate {
  readonly side: number;
  readonly bgU8: Uint8Array;
  readonly coreMask: Uint8Array;
  readonly upperX: Uint16Array;
  readonly upperY: Uint16Array;
  readonly bPm: Float32Array;
  readonly bInvA: Float32Array;
  readonly aPm: Float32Array;
  readonly aInvA: Float32Array;
  readonly zPm: Float32Array;
  readonly zInvA: Float32Array;
  readonly bgRingX: Uint16Array;
  readonly bgRingY: Uint16Array;
  readonly flameX: Uint16Array;
  readonly flameY: Uint16Array;
  readonly flameW: Float32Array;
}

let hammerUpperTemplatesCache: HammerUpperTemplate[] | null = null;
let hammerUpperTemplatesPromise: Promise<HammerUpperTemplate[]> | null = null;

function hammerUpperTemplates(cv: Cv): Promise<HammerUpperTemplate[]> {
  if (hammerUpperTemplatesCache) return Promise.resolve(hammerUpperTemplatesCache);
  if (!hammerUpperTemplatesPromise) {
    hammerUpperTemplatesPromise = (async () => {
      const [basePm, accelPm, tremorPm] = await Promise.all([
        premultipliedEquipment(HAMMER_BASE_NAME),
        premultipliedEquipment(HAMMER_ACCEL_NAME),
        premultipliedEquipment(HAMMER_TREMOR_NAME),
      ]);
      if (!basePm || !accelPm || !tremorPm) return [];
      const prep = (pm: Premultiplied, side: number): { rgb: Float32Array; a: Float32Array } => {
        const src = floatRgbaMat(cv, pm.rgba, pm.width, pm.height);
        let resized: CvMat | null = null;
        let blurred: MatLike | null = null;
        try {
          resized = resizeMat(cv, src, side, side, cv.INTER_AREA);
          blurred = new (ext(cv).Mat)();
          ext(cv).GaussianBlur(resized as unknown as MatLike, blurred, new cv.Size(0, 0), 0.6);
          const data = blurred.data32F!;
          const n = side * side;
          const rgb = new Float32Array(n * 3);
          const a = new Float32Array(n);
          for (let i = 0; i < n; i++) {
            rgb[i * 3] = data[i * 4]!;
            rgb[i * 3 + 1] = data[i * 4 + 1]!;
            rgb[i * 3 + 2] = data[i * 4 + 2]!;
            const av = data[i * 4 + 3]!;
            a[i] = av < 0 ? 0 : av > 1 ? 1 : av;
          }
          return { rgb, a };
        } finally {
          if (blurred) blurred.delete();
          if (resized) resized.delete();
          src.delete();
        }
      };
      const list: HammerUpperTemplate[] = [];
      for (const side of HAMMER_SCALES) {
        const b = prep(basePm, side);
        const a = prep(accelPm, side);
        const z = prep(tremorPm, side);
        const n = side * side;
        const bgU8 = new Uint8Array(n);
        const coreMask = new Uint8Array(n);
        const brY = pyRound(side * 0.72);
        const brX = pyRound(side * 0.68);
        const tlY = pyRound(side * 0.18);
        const tlX = pyRound(side * 0.18);
        const upperEnd = pyRound(side * 0.52);
        const ringMaxX = pyRound(side * 0.88);
        const uX: number[] = [];
        const uY: number[] = [];
        const rX: number[] = [];
        const rY: number[] = [];
        const fX: number[] = [];
        const fY: number[] = [];
        const fW: number[] = [];
        for (let y = 0; y < side; y++) {
          for (let x = 0; x < side; x++) {
            const i = y * side + x;
            const ba = b.a[i]!;
            const aa = a.a[i]!;
            const za = z.a[i]!;
            const bl = 0.299 * b.rgb[i * 3]! + 0.587 * b.rgb[i * 3 + 1]! + 0.114 * b.rgb[i * 3 + 2]!;
            const bv = (bl / Math.max(ba, EPS)) * 255;
            bgU8[i] = bv <= 0 ? 0 : bv >= 255 ? 255 : Math.trunc(bv);
            if (ba > 0.55 && aa > 0.55 && za > 0.55 && !(y >= brY && x >= brX) && !(y < tlY && x < tlX)) {
              coreMask[i] = 255;
            }
            if (y < upperEnd) {
              if (ba > 0.15 || aa > 0.15 || za > 0.15) {
                uX.push(x);
                uY.push(y);
              } else if (ba < 0.05 && aa < 0.05 && za < 0.05 && x < ringMaxX) {
                rX.push(x);
                rY.push(y);
              }
              const fw = (a.rgb[i * 3]! - a.rgb[i * 3 + 2]!) - (b.rgb[i * 3]! - b.rgb[i * 3 + 2]!) - 0.12;
              if (fw > 0) {
                fX.push(x);
                fY.push(y);
                fW.push(fw > 1 ? 1 : fw);
              }
            }
          }
        }
        const uLen = uX.length;
        const bPm = new Float32Array(uLen * 3);
        const bInvA = new Float32Array(uLen);
        const aPm = new Float32Array(uLen * 3);
        const aInvA = new Float32Array(uLen);
        const zPm = new Float32Array(uLen * 3);
        const zInvA = new Float32Array(uLen);
        for (let k = 0; k < uLen; k++) {
          const i = uY[k]! * side + uX[k]!;
          bPm[k * 3] = b.rgb[i * 3]!;
          bPm[k * 3 + 1] = b.rgb[i * 3 + 1]!;
          bPm[k * 3 + 2] = b.rgb[i * 3 + 2]!;
          bInvA[k] = 1 - b.a[i]!;
          aPm[k * 3] = a.rgb[i * 3]!;
          aPm[k * 3 + 1] = a.rgb[i * 3 + 1]!;
          aPm[k * 3 + 2] = a.rgb[i * 3 + 2]!;
          aInvA[k] = 1 - a.a[i]!;
          zPm[k * 3] = z.rgb[i * 3]!;
          zPm[k * 3 + 1] = z.rgb[i * 3 + 1]!;
          zPm[k * 3 + 2] = z.rgb[i * 3 + 2]!;
          zInvA[k] = 1 - z.a[i]!;
        }
        list.push({
          side,
          bgU8,
          coreMask,
          upperX: Uint16Array.from(uX),
          upperY: Uint16Array.from(uY),
          bPm,
          bInvA,
          aPm,
          aInvA,
          zPm,
          zInvA,
          bgRingX: Uint16Array.from(rX),
          bgRingY: Uint16Array.from(rY),
          flameX: Uint16Array.from(fX),
          flameY: Uint16Array.from(fY),
          flameW: Float32Array.from(fW),
        });
      }
      hammerUpperTemplatesCache = list;
      return list;
    })();
  }
  return hammerUpperTemplatesPromise;
}

async function findCorePose(
  cv: Cv,
  squareRgb: ImageData,
): Promise<{ readonly template: HammerUpperTemplate; readonly dx: number; readonly dy: number; readonly sqBl: ImageData } | null> {
  const tpls = await hammerUpperTemplates(cv);
  if (tpls.length === 0) return null;
  const sqBl = gaussianBlurRgba(cv, squareRgb, 0.6);
  const gray = grayMat(cv, sqBl);
  const pad = HAMMER_UP_SHIFT_RAD + 2;
  const pSide = SIDE + pad * 2;
  const padMat = new (ext(cv).Mat)(pSide, pSide, constant<number>(cv, 'CV_8UC1'));
  let bestVal = -1;
  let bestTpl = tpls[2] ?? tpls[0]!;
  let bestDx = 0;
  let bestDy = 0;
  try {
    const gData = (gray as unknown as MatLike).data;
    const pData = padMat.data;
    for (let y = 0; y < pSide; y++) {
      const sy = y < pad ? 0 : y >= pad + SIDE ? SIDE - 1 : y - pad;
      const sRow = sy * SIDE;
      const dRow = y * pSide;
      for (let x = 0; x < pSide; x++) {
        const sx = x < pad ? 0 : x >= pad + SIDE ? SIDE - 1 : x - pad;
        pData[dRow + x] = gData[sRow + sx]!;
      }
    }
    const method = constant<number>(cv, 'TM_CCOEFF_NORMED');
    for (const tpl of tpls) {
      const s = tpl.side;
      const c0 = pad + Math.trunc((SIDE - s) / 2);
      const roi = (padMat as unknown as { roi(rect: Roi): CvMat }).roi({
        x: c0 - HAMMER_UP_SHIFT_RAD,
        y: c0 - HAMMER_UP_SHIFT_RAD,
        width: s + HAMMER_UP_SHIFT_RAD * 2,
        height: s + HAMMER_UP_SHIFT_RAD * 2,
      });
      const tMat = bytesToMat(cv, tpl.bgU8, s, s);
      const mMat = bytesToMat(cv, tpl.coreMask, s, s);
      try {
        const res = runMatchTemplate(cv, roi, tMat, method, mMat);
        let localBest = -Infinity;
        let localIdx = 0;
        for (let i = 0; i < res.data.length; i++) {
          const v = res.data[i]!;
          if (v > localBest) {
            localBest = v;
            localIdx = i;
          }
        }
        if (localBest > bestVal && res.cols > 0) {
          bestVal = localBest;
          bestTpl = tpl;
          bestDx = (localIdx % res.cols) - HAMMER_UP_SHIFT_RAD;
          bestDy = Math.floor(localIdx / res.cols) - HAMMER_UP_SHIFT_RAD;
        }
      } finally {
        mMat.delete();
        tMat.delete();
        roi.delete();
      }
    }
  } finally {
    padMat.delete();
    gray.delete();
  }
  return { template: bestTpl, dx: bestDx, dy: bestDy, sqBl };
}

function scoreUpper3WayRgb(
  sqBl: ImageData,
  tpl: HammerUpperTemplate,
  dx: number,
  dy: number,
): { readonly sb: number; readonly sa: number; readonly sz: number; readonly flame: number } {
  const data = sqBl.data;
  const cx = Math.trunc((SIDE - tpl.side) / 2) + dx;
  const cy = Math.trunc((SIDE - tpl.side) / 2) + dy;
  const allR: number[] = [];
  const allG: number[] = [];
  const allB: number[] = [];
  const okR: number[] = [];
  const okG: number[] = [];
  const okB: number[] = [];
  for (let i = 0; i < tpl.bgRingX.length; i++) {
    const px = cx + tpl.bgRingX[i]!;
    const py = cy + tpl.bgRingY[i]!;
    if (px < 0 || px >= SIDE || py < 0 || py >= SIDE) continue;
    const qi = (py * SIDE + px) * 4;
    const r = data[qi]! / 255;
    const g = data[qi + 1]! / 255;
    const b = data[qi + 2]! / 255;
    allR.push(r);
    allG.push(g);
    allB.push(b);
    const lm = (r + g + b) / 3;
    if (lm > 0.1 && lm < 0.72) {
      okR.push(r);
      okG.push(g);
      okB.push(b);
    }
  }
  let bgR = 0.28;
  let bgG = 0.28;
  let bgB = 0.28;
  if (allR.length >= 15) {
    const useOk = okR.length >= 10;
    bgR = medianValue(useOk ? okR : allR);
    bgG = medianValue(useOk ? okG : allG);
    bgB = medianValue(useOk ? okB : allB);
  }
  const bgRb = bgR - bgB;

  // Pre-composite upper-half templates onto the estimated local plate color.
  const uLen = tpl.upperX.length;
  const buildChannels = (pm: Float32Array, invA: Float32Array): Float32Array => {
    const out = new Float32Array(uLen * 3);
    for (let i = 0; i < uLen; i++) {
      const ia = invA[i]!;
      const r = pm[i * 3]! + ia * bgR;
      const g = pm[i * 3 + 1]! + ia * bgG;
      const b = pm[i * 3 + 2]! + ia * bgB;
      out[i * 3] = (r + g + b) / 3;
      out[i * 3 + 1] = r - g;
      out[i * 3 + 2] = r - b;
    }
    return out;
  };
  const cb = buildChannels(tpl.bPm, tpl.bInvA);
  const ca = buildChannels(tpl.aPm, tpl.aInvA);
  const cz = buildChannels(tpl.zPm, tpl.zInvA);
  const ux = tpl.upperX;
  const uy = tpl.upperY;

  let bestPeak = -Infinity;
  let bestB = 0;
  let bestA = 0;
  let bestZ = 0;
  let bestFl = 0;
  const inv255 = 1 / 255;
  for (const oy of HAMMER_UP_OFFSETS) {
    const by = cy + oy;
    for (const ox of HAMMER_UP_OFFSETS) {
      const bx = cx + ox;
      let n = 0;
      let sql = 0, sqrg = 0, sqrb = 0, sqll = 0, sqrgg = 0, sqrbb = 0;
      let sbl = 0, sbrg = 0, sbrb = 0, sbll = 0, sbrgg = 0, sbrbb = 0, cbl = 0, cbrg = 0, cbrb = 0;
      let sal = 0, sarg = 0, sarb = 0, sall = 0, sargg = 0, sarbb = 0, cal = 0, carg = 0, carb = 0;
      let szl = 0, szrg = 0, szrb = 0, szll = 0, szrgg = 0, szrbb = 0, czl = 0, czrg = 0, czrb = 0;
      for (let i = 0; i < uLen; i++) {
        const px = bx + ux[i]!;
        const py = by + uy[i]!;
        if (px < 0 || px >= SIDE || py < 0 || py >= SIDE) continue;
        const qi = (py * SIDE + px) * 4;
        const r = data[qi]! * inv255;
        const g = data[qi + 1]! * inv255;
        const b = data[qi + 2]! * inv255;
        const ql = (r + g + b) / 3;
        const qrg = r - g;
        const qrb = r - b;
        n += 1;
        sql += ql; sqrg += qrg; sqrb += qrb;
        sqll += ql * ql; sqrgg += qrg * qrg; sqrbb += qrb * qrb;
        const ti = i * 3;
        const bl = cb[ti]!, brg = cb[ti + 1]!, brb = cb[ti + 2]!;
        sbl += bl; sbrg += brg; sbrb += brb;
        sbll += bl * bl; sbrgg += brg * brg; sbrbb += brb * brb;
        cbl += ql * bl; cbrg += qrg * brg; cbrb += qrb * brb;
        const al = ca[ti]!, arg = ca[ti + 1]!, arb = ca[ti + 2]!;
        sal += al; sarg += arg; sarb += arb;
        sall += al * al; sargg += arg * arg; sarbb += arb * arb;
        cal += ql * al; carg += qrg * arg; carb += qrb * arb;
        const zl = cz[ti]!, zrg = cz[ti + 1]!, zrb = cz[ti + 2]!;
        szl += zl; szrg += zrg; szrb += zrb;
        szll += zl * zl; szrgg += zrg * zrg; szrbb += zrb * zrb;
        czl += ql * zl; czrg += qrg * zrg; czrb += qrb * zrb;
      }
      if (n < 40) continue;
      const invN = 1 / n;
      const vql = Math.max(0, sqll - sql * sql * invN);
      const vqrg = Math.max(0, sqrgg - sqrg * sqrg * invN);
      const vqrb = Math.max(0, sqrbb - sqrb * sqrb * invN);
      const zncc3 = (
        sl: number, srg: number, srb: number,
        sll: number, srgg: number, srbb: number,
        cl: number, crg: number, crb: number,
      ): number => {
        const vtl = Math.max(0, sll - sl * sl * invN);
        const vtrg = Math.max(0, srgg - srg * srg * invN);
        const vtrb = Math.max(0, srbb - srb * srb * invN);
        return (
          0.5 * ((cl - sql * sl * invN) / Math.max(EPS, Math.sqrt(vql * vtl))) +
          0.25 * ((crg - sqrg * srg * invN) / Math.max(EPS, Math.sqrt(vqrg * vtrg))) +
          0.25 * ((crb - sqrb * srb * invN) / Math.max(EPS, Math.sqrt(vqrb * vtrb)))
        );
      };
      const sb = zncc3(sbl, sbrg, sbrb, sbll, sbrgg, sbrbb, cbl, cbrg, cbrb);
      const sa = zncc3(sal, sarg, sarb, sall, sargg, sarbb, cal, carg, carb);
      const sz = zncc3(szl, szrg, szrb, szll, szrgg, szrbb, czl, czrg, czrb);
      const pk = Math.max(sb, sa, sz);
      if (pk > bestPeak) {
        bestPeak = pk;
        bestB = sb;
        bestA = sa;
        bestZ = sz;
        let fwSum = 0;
        let flNum = 0;
        for (let i = 0; i < tpl.flameX.length; i++) {
          const px = bx + tpl.flameX[i]!;
          const py = by + tpl.flameY[i]!;
          if (px < 0 || px >= SIDE || py < 0 || py >= SIDE) continue;
          const w = tpl.flameW[i]!;
          const qi = (py * SIDE + px) * 4;
          fwSum += w;
          flNum += w * ((data[qi]! - data[qi + 2]!) * inv255 - bgRb);
        }
        bestFl = fwSum > 1.5 ? flNum / fwSum : 0;
      }
    }
  }
  return { sb: bestB, sa: bestA, sz: bestZ, flame: bestFl };
}

interface HammerResolution {
  readonly candidate: MatchCandidate | null;
  /** `-1` when red-accent matching was not evaluated yet. */
  readonly redStrength: number;
}

async function resolveHammerVariant(
  cv: Cv,
  squareRgb: ImageData,
  coarse: readonly MatchCandidate[],
  tileWidth: number,
  tileHeight: number,
): Promise<HammerResolution> {
  const top = coarse[0];
  if (!top || !isHammerVariant(top.name)) return { candidate: null, redStrength: -1 };
  const topScore = typeof top.score === 'number' ? top.score : 0;
  let nonHammerBest = 0;
  for (const item of coarse) {
    if (!isHammerVariant(item.name) && item.score > nonHammerBest) nonHammerBest = item.score;
  }
  if (topScore < HAMMER_MIN_COARSE || (nonHammerBest > 0 && topScore - nonHammerBest < HAMMER_FAMILY_GAP)) {
    return { candidate: null, redStrength: -1 };
  }

  const byName = new Map<string, MatchCandidate>();
  for (const item of coarse) if (!byName.has(item.name)) byName.set(item.name, item);

  const red = await matchRedShared(cv, squareRgb);
  if (
    red.bestName &&
    red.strength >= HAMMER_RED_MIN_STRENGTH &&
    red.bestScore >= HAMMER_RED_MIN_COS &&
    red.gap >= HAMMER_RED_MIN_GAP
  ) {
    const cDrop =
      red.bestScore >= HAMMER_RED_HIGH_COS && red.gap >= HAMMER_RED_HIGH_GAP
        ? HAMMER_COARSE_DROP_HI
        : HAMMER_COARSE_DROP;
    const matched = byName.get(red.bestName);
    const cs = matched ? matched.score : 0;
    const trustStrong =
      red.bestScore >= HAMMER_TRUST_RED_COS &&
      red.gap >= HAMMER_TRUST_RED_GAP &&
      red.strength >= HAMMER_TRUST_RED_STRENGTH;
    if (cs >= Math.max(HAMMER_MIN_COARSE - 0.06, topScore - cDrop) || trustStrong) {
      const baseItem: MatchCandidate = matched ?? {
        id: equipmentCatalogIndex().get(red.bestName) ?? red.bestName,
        name: red.bestName,
        score: round3(cs),
      };
      return {
        candidate: { ...baseItem, gray_score: baseItem.score, hammer_head_score: round3(red.bestScore) },
        redStrength: red.strength,
      };
    }
  }

  // Low-red branch: core-aligned upper-half 3-way {维式重锤, 加速, 战栗} ZNCC.
  if (red.strength < HAMMER_BASE_MAX_STRENGTH || red.bestScore < HAMMER_STRAY_COS) {
    const pose = await findCorePose(cv, squareRgb);
    if (pose) {
      const u3 = scoreUpper3WayRgb(pose.sqBl, pose.template, pose.dx, pose.dy);
      const candB = byName.get(HAMMER_BASE_NAME);
      const candA = byName.get(HAMMER_ACCEL_NAME);
      const candZ = byName.get(HAMMER_TREMOR_NAME);
      const gb = candB ? candB.score : 0;
      const ga = candA ? candA.score : 0;
      const gz = candZ ? candZ.score : 0;
      const isCropped = Math.min(tileWidth, tileHeight) / Math.max(1, tileWidth, tileHeight) < 0.88;
      const ranked = [
        { u: u3.sb + HAMMER_UP_W_GRAY * gb, name: HAMMER_BASE_NAME, l: u3.sb, g: gb, cand: candB },
        { u: u3.sa + HAMMER_UP_W_GRAY * ga + HAMMER_UP_W_FLAME * u3.flame, name: HAMMER_ACCEL_NAME, l: u3.sa, g: ga, cand: candA },
        { u: u3.sz + HAMMER_UP_W_GRAY * gz - (isCropped ? 0 : HAMMER_UP_TREMOR_PENALTY), name: HAMMER_TREMOR_NAME, l: u3.sz, g: gz, cand: candZ },
      ].sort((x, y) => y.u - x.u);
      const first = ranked[0]!;
      const second = ranked[1]!;
      const agreeOk =
        !(first.name === HAMMER_BASE_NAME && ga - gb > HAMMER_UP_AGREE_BASE_MAX) &&
        !(first.name === HAMMER_ACCEL_NAME && gb - ga > HAMMER_UP_AGREE_ACCEL_MAX);
      if (agreeOk && first.cand && first.u - second.u >= HAMMER_UP_MIN_GAP && Math.max(first.l, first.g) >= HAMMER_UP_MIN_PEAK) {
        if (!(first.name === HAMMER_TREMOR_NAME && !isCropped && (u3.sz - u3.sb < 0.08 || red.strength < 1))) {
          return {
            candidate: { ...first.cand, gray_score: first.cand.score, hammer_head_score: round3(first.l) },
            redStrength: red.strength,
          };
        }
      }
    }
  }
  return { candidate: null, redStrength: red.strength };
}

/**
 * Resolve any 维式重锤 variant via shared-pose 16×16 blurred red-accent matching
 * over the 5 red-accented hammers, falling back to core-aligned upper-half
 * 3-way `{维式重锤, 加速维式重锤, 战栗维式重锤}` ZNCC when red accent is weak.
 */
export async function matchHammerHead(
  cv: Cv,
  square: ImageData,
  coarse: readonly MatchCandidate[],
  _minScore: number,
  tileWidth = SIDE,
  tileHeight = SIDE,
): Promise<MatchCandidate | null> {
  const { candidate } = await resolveHammerVariant(cv, square, coarse, tileWidth, tileHeight);
  return candidate;
}

// ────────────────────────────── verify_equipment_tile ──────────────────────────────

/**
 * `verify_equipment_tile(tile, coarse, min_score, min_margin, grade)`. Branch
 * order: hammer head ->?colour ->?corroborated ->?cool foreground (grade 1/2) ->? * detail. Returns `{ top, candidates }`.
 */
function toEquipmentSquareRgb(cv: Cv, tile: ImageData): ImageData {
  const interp = Math.min(tile.width, tile.height) < SIDE ? cv.INTER_LINEAR : cv.INTER_AREA;
  return toRgb(resizeRgba(cv, tile, SIDE, SIDE, interp));
}

function wrapHammerResult(variant: MatchCandidate, coarse: readonly MatchCandidate[]): MatchResult {
  return { top: variant, candidates: [variant, ...coarse.filter((item) => item.id !== variant.id)].slice(0, 3) };
}

async function verifyEquipmentFallback(
  cv: Cv,
  tile: ImageData,
  squareRgb: ImageData,
  coarse: readonly MatchCandidate[],
  minScore: number,
  minMargin: number,
  grade: number | null,
  redStrength: number,
): Promise<MatchResult> {
  const queryColors = chroma(squareRgb);
  const color: [number, MatchCandidate][] = [];
  for (const item of coarse) {
    color.push([await colorScore(cv, squareRgb, queryColors, item.name), item]);
  }
  color.sort((a, b) => b[0] - a[0] || 0);
  if (color.length < 2) {
    const candidates = color.slice(0, 3).map(([s, it]) => projectColor(s, it));
    return { top: null, candidates };
  }
  const candidates = color.slice(0, 3).map(([s, it]) => projectColor(s, it));
  const [score, top] = color[0]!;
  const colorMargin = score - color[1]![0];
  const agrees = top.id === coarse[0]!.id;
  if (score >= minScore && colorMargin >= minMargin) {
    if (agrees || (score >= minScore + 0.1 && colorMargin >= minMargin + 0.07)) {
      return { top: candidates[0]!, candidates };
    }
  }
  // Corroborated crops with a weak absolute score or a close-looking runner-up.
  const grayGap = (coarse[0]!.score as number) - (coarse[1]!.score as number);
  if (
    agrees &&
    Math.min(score, top.score as number) >= Math.max(0, minScore - 0.07) &&
    colorMargin * 0.7 + grayGap * 0.3 >= minMargin * 0.65 &&
    colorMargin > 0
  ) {
    return { top: candidates[0]!, candidates };
  }
  // Slot artwork on dark, cool-colored equipment: require cool support.
  if (
    (grade === 1 || grade === 2) &&
    agrees &&
    Math.min(score, top.score as number) >= Math.max(0, minScore - 0.16) &&
    grayGap >= 0.75 * minMargin &&
    colorMargin >= minMargin
  ) {
    const query = coolChannel(squareRgb);
    const foreground = await coolScore(cv, query, top.name);
    candidates[0]!.foreground_score = round3(foreground);
    let below = true;
    for (const item of coarse.slice(1)) {
      const s = await coolScore(cv, query, item.name);
      if (!(foreground - s >= 0.07)) {
        below = false;
        break;
      }
    }
    if (foreground >= 0.8 && below) return { top: candidates[0]!, candidates };
  }
  const detail = await matchEquipmentDetail(cv, tile, color, minScore, minMargin);
  if (detail) {
    if (
      (detail.name === HAMMER_BASE_NAME || detail.name === HAMMER_ACCEL_NAME) &&
      coarse[0] &&
      isHammerVariant(coarse[0].name)
    ) {
      const st = redStrength >= 0 ? redStrength : (await matchRedShared(cv, squareRgb)).strength;
      if (st >= HAMMER_DETAIL_BLOCK_STRENGTH) return { top: null, candidates };
    }
    return { top: detail, candidates: [detail, ...candidates.filter((entry) => entry.id !== detail.id)].slice(0, 3) };
  }
  return { top: null, candidates };
}

export async function verifyEquipmentTile(
  cv: Cv,
  tile: ImageData,
  coarse: readonly MatchCandidate[],
  minScore: number,
  minMargin: number,
  grade: number | null,
): Promise<MatchResult> {
  const squareRgb = toEquipmentSquareRgb(cv, tile);
  const { candidate, redStrength } = await resolveHammerVariant(cv, squareRgb, coarse, tile.width, tile.height);
  if (candidate) return wrapHammerResult(candidate, coarse);
  return verifyEquipmentFallback(cv, tile, squareRgb, coarse.slice(0, 8), minScore, minMargin, grade, redStrength);
}

function projectColor(score: number, item: MatchCandidate): MatchCandidate {
  return { ...item, gray_score: item.score, score: round3(score) };
}

// ────────────────────────────── verify_equipment_candidates ──────────────────────────────

/**
 * `verify_equipment_candidates(crop, tile, alternate_tile, grade, bank, ->?`.
 * Coarse `match(radius 8, limit 8)` then verify; if no identity and an alternate
 * tile exists, verify it and accept only when it agrees on the top id.
 */
export async function verifyEquipmentCandidates(
  cv: Cv,
  crop: ImageData,
  tile: ImageData,
  alternateTile: ImageData | null,
  grade: number | null,
  bank: readonly TemplateRow[],
  minScore: number,
  minMargin: number,
  hasHammer = false,
): Promise<MatchResult> {
  const { candidates: coarse } = match(cv, crop, bank, minScore, minMargin, hasHammer ? 10 : 8, hasHammer ? 12 : 8);
  if (coarse.length < 2) return { top: null, candidates: coarse };
  const topCoarse = coarse[0]!;
  const tileSq = toEquipmentSquareRgb(cv, tile);
  const primaryHammer = await resolveHammerVariant(cv, tileSq, coarse, tile.width, tile.height);
  if (primaryHammer.candidate) return wrapHammerResult(primaryHammer.candidate, coarse);

  // Try the cheap hammer matcher on `alternateTile` before launching `colorScore`/`detailError`
  // on `tile`, avoiding ~450 ms of fallback work when `alternateTile` resolves directly.
  let altSq: ImageData | null = null;
  let altRedStrength = -1;
  if (alternateTile !== null && isHammerVariant(topCoarse.name)) {
    altSq = toEquipmentSquareRgb(cv, alternateTile);
    const altHammer = await resolveHammerVariant(cv, altSq, coarse, alternateTile.width, alternateTile.height);
    altRedStrength = altHammer.redStrength;
    if (altHammer.candidate && altHammer.candidate.id === topCoarse.id) {
      return wrapHammerResult(altHammer.candidate, coarse);
    }
  }

  // Cap expensive color/detail verification at top-8 so `hasHammer` rank-12 only widens hammer checks.
  const fallbackCoarse = coarse.slice(0, 8);
  const verified = await verifyEquipmentFallback(cv, tile, tileSq, fallbackCoarse, minScore, minMargin, grade, primaryHammer.redStrength);
  if (verified.top || alternateTile === null) return verified;
  if (altSq === null) altSq = toEquipmentSquareRgb(cv, alternateTile);
  const alternate = await verifyEquipmentFallback(cv, alternateTile, altSq, fallbackCoarse, minScore, minMargin, grade, altRedStrength);
  if (alternate.top && alternate.top.id === topCoarse.id) return alternate;
  return { top: null, candidates: verified.candidates };
}

// ────────────────────────────── match_equipment ──────────────────────────────

export interface MatchEquipmentOptions {
  /** Pre-computed tile (from `recognize_screenshot.read_equipment_identity`). */
  readonly tile?: ImageData;
  readonly grade?: number | null;
}

function imageDataEqual(a: ImageData, b: ImageData): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}

/** Compare the opaque artwork at a fixed position in the border-aligned slot. */
async function alignedEquipmentScore(
  cv: Cv, square: Uint8ClampedArray, name: string,
): Promise<number> {
  let best = 0;
  for (let side = 40; side <= DETAIL_SIDE; side += 4) {
    const ref = await detailReference(cv, name, side, 0.75);
    if (!ref || ref.support < 15) continue;
    const offset = (DETAIL_SIDE - side) / 2;
    let residual = 0;
    let queryMean = 0, artMean = 0, queryEnergy = 0, artEnergy = 0, cross = 0;
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const pixel = y * side + x;
        const weight = ref.mask[pixel]! ** 2;
        if (!weight) continue;
        const query = ((y + offset) * DETAIL_SIDE + x + offset) * 4;
        const reference = pixel * 3;
        const qr = square[query]! / 255, qg = square[query + 1]! / 255, qb = square[query + 2]! / 255;
        const ar = ref.rgb[reference]!, ag = ref.rgb[reference + 1]!, ab = ref.rgb[reference + 2]!;
        const dr = qr - ar, dg = qg - ag, db = qb - ab;
        residual += weight * (dr * dr + dg * dg + db * db);
        const q = qr * 0.299 + qg * 0.587 + qb * 0.114;
        const a = ar * 0.299 + ag * 0.587 + ab * 0.114;
        queryMean += q * weight;
        artMean += a * weight;
        queryEnergy += q * q * weight;
        artEnergy += a * a * weight;
        cross += q * a * weight;
      }
    }
    const pixels = ref.support / 3;
    const queryVariance = Math.max(0, queryEnergy - queryMean * queryMean / pixels);
    const artVariance = Math.max(0, artEnergy - artMean * artMean / pixels);
    const correlation = (cross - queryMean * artMean / pixels) / Math.max(EPS, Math.sqrt(queryVariance * artVariance));
    const colorAgreement = Math.max(0, 1 - 3 * Math.sqrt(residual / ref.support));
    best = Math.max(best, 0.65 * correlation + 0.35 * colorAgreement);
  }
  return best;
}

async function matchAlignedEquipment(
  cv: Cv, tile: ImageData, rankedNames: readonly string[], minScore: number, minMargin: number, borderAligned: boolean,
): Promise<MatchResult | null> {
  const interpolation = Math.min(tile.width, tile.height) < DETAIL_SIDE ? cv.INTER_LINEAR : cv.INTER_AREA;
  const square = gaussianBlurRgba(cv, resizeRgba(cv, tile, DETAIL_SIDE, DETAIL_SIDE, interpolation), 0.75);
  const ranked: { name: string; score: number }[] = [];
  for (const name of rankedNames) ranked.push({ name, score: await alignedEquipmentScore(cv, square.data, name) });
  ranked.sort((a, b) => b.score - a.score);
  const [best, runnerUp] = ranked;
  // A detected border supplies the alignment, so a darker tile can pass with
  // a lower absolute score when the nearest alternative is clearly worse.
  const scoreFloor = borderAligned ? minScore - 0.08 : minScore;
  const margin = minMargin * (borderAligned ? 0.35 : 0.55);
  if (!best || !runnerUp || best.score < scoreFloor || best.score - runnerUp.score < margin) {
    return null;
  }
  const ids = equipmentCatalogIndex();
  const candidates = ranked.slice(0, 3).map(({ name, score }) => ({
    id: ids.get(name) ?? name,
    name,
    score: round3(score),
    aligned: true,
  }));
  return { top: candidates[0]!, candidates };
}

/** Compare centered equipment artwork, then verify ambiguous crops within the shortlist. */
export async function matchEquipment(
  cv: Cv,
  crop: ImageData,
  minScore: number,
  minMargin: number,
  options: MatchEquipmentOptions = {},
): Promise<MatchResult> {
  if (Math.min(crop.width, crop.height) < 16) return { top: null, candidates: [] };
  const pack = await ensureEquipmentPack();
  if (!pack) return { top: null, candidates: [] };
  const tile = options.tile ?? equipmentTile(cv, crop);
  const ranking = equipmentPackRank(cv, pack, tile);
  const hammerFamily = ranking.slice(0, 4).some(r => r.name.endsWith('维式重锤'))
    ? ranking.filter(r => r.name.endsWith('维式重锤')).map(r => r.name) : [];
  const alignedNames = [...new Set([...ranking.slice(0, 12).map(r => r.name), ...hammerFamily])];
  const aligned = await matchAlignedEquipment(cv, tile, alignedNames, minScore, minMargin, tile !== crop);
  if (aligned && (!aligned.top || !isHammerVariant(aligned.top.name))) return aligned;

  const originalTile = options.tile ? equipmentTile(cv, crop) : tile;
  const alternate = imageDataEqual(originalTile, tile) ? null : originalTile;
  const grade = options.grade ?? null;
  let pending: MatchResult = { top: null, candidates: [] };
  for (const size of [4, 12]) {
    const names = new Set([...ranking.slice(0, size).map(row => row.name), ...hammerFamily]);
    const selected = await equipmentBank(cv, names);
    const tVerify = now();
    const result = await verifyEquipmentCandidates(cv, crop, tile, alternate, grade, selected, minScore, minMargin, hammerFamily.length > 0);
    logTiming('identity.equipment.verify', tVerify, { shortlist: size, templates: selected.length, id: result.top?.id ?? '-' });
    if (result.top) return result;
    pending = result;
  }
  return pending;
}

// ────────────────────────────── gaussian helper ──────────────────────────────

/** `ext(cv).GaussianBlur(src, (0,0), sigma)` on an RGBA image. */
function gaussianBlurRgba(cv: Cv, img: ImageData, sigma: number): ImageData {
  const src = matFromImageData(cv, img);
  const dst = new (ext(cv).Mat)();
  try {
    ext(cv).GaussianBlur(src, dst, new cv.Size(0, 0), sigma);
    return matToImageData(dst);
  } finally {
    dst.delete();
    src.delete();
  }
}

// ────────────────────────────── cache control ──────────────────────────────

/** Clear every module-level cache (tests/dev only). */
export function clearIdentityCaches(): void {
  thumbnailCache = new Map();
  colorReferenceCache = new Map();
  detailReferenceCache = new Map();
  premultipliedCache = new Map();
  equipmentAssetCache.clear();
  operatorRowsCache = null;
  operatorRowsPromise = null;
  equipmentTemplates.clear();
  hammerHeadProfilesCache = null;
  hammerHeadProfilesPromise = null;
  hammerUpperTemplatesCache = null;
  hammerUpperTemplatesPromise = null;
  headDescriptors = null;
  nativeFaceDescriptors = null;
  headTemplates = new WeakMap();
  tallCoarseTemplates = new WeakMap();
  tallFaceTemplates = new WeakMap();
  // The offline SIFT bank holds plain `Float32Array` views (no Mats); its
  // fetch cache is owned by `assets.ts` (`clearAssetCaches`).
}

/**
 * Browser port of `scripts/recognize_screenshot.py` (all functions except
 * `load_detector` / `main`).
 *
 * The Python module is the source of truth for control flow, thresholds and the
 * Chinese error strings. Identity matching is delegated to `identity.ts`; the
 * detector to `detector.ts`. This file adds the report/HUD field extraction,
 * covenant matching, digit OCR and slot assembly on top of them.
 *
 * ── Deviations (documented) ─────────────────────────────────────────────────
 *  1. `detect()` already performs the ultralytics NMS + same-kind merge inside
 *     `detector.ts`; here we only map its output to a local `Detection`.
 *  2. The detector (`detector.ts`) only emits `equip` (never `equip_empty`); the
 *     local `Detection.kind` still allows `equip_empty` so the filters match the
 *     Python source verbatim.
 *  3. `digit_templates()` is precomputed as `packs/digits.json` (`loadDigits`).
 *     `cooldown`/font generation is not ported (it is build-time only).
 *  4. Identity work uses a Web Worker pool, with a serial path for small jobs
 *     and worker failures.
 *  5. `recover_roster_cards` returns a `Map<Detection, Partial<CvCard>>`; Python
 *     keys the dict by the `Detection` namedtuple (hashable), and we preserve
 *     that by returning the recovered cards themselves.
 *
 * ── Memory ──────────────────────────────────────────────────────────────────
 * Every Mat / MatLike created here is `.delete()`d in a `try/finally`. Only raw
 * pixel buffers (icon templates, digit vectors) are cached; Mats are rebuilt
 * on demand.
 */
import operatorKits from '../../../src/data/json/operator-kits.json';
import type {
  CvCandidate,
  CvCard,
  CvCovenant,
  CvEquipmentItem,
  CvResponse,
  CvScene,
  CvTeam,
} from '../api/cv.ts';
import type { Cv } from './opencv.ts';
import { loadOpenCv } from './opencv.ts';
import { detect, detectWithPortraitFeatures, loadDetector, usesPortraitDetector, WIDE_SPRITE_INPUT } from './detector.ts';
import { logTiming, now } from './perf.ts';
import type { DetectOptions, DetectionKind, PortraitFeatureMap } from './detector.ts';
import { loadCovenants, loadDigits, loadEquipmentPack, loadOperatorPack, loadSharedSiftBank } from './assets.ts';
import type { DigitTemplates } from './assets.ts';
import { getIdentityPool, MIN_PARALLEL_TASKS } from './identity-pool.ts';
import type { IdentityReferences } from './identity.ts';
import {
  cropRgba,
  equipmentGrade,
  equipmentTile,
  loadHeadDescriptors,
  matchEquipment,
  matchOperator,
  matchPortrait,
  matchTallOperator,
  matchTallOperatorKeypoints,
  rankNativeFaces,
  siftAvailable,
} from './identity.ts';
import { matchBattleSprites } from './sprite-id.ts';
import { matchPortraitVectors, prewarmPortraitVectors } from './portrait-v1.ts';
import {
  extractMultiplayerRows,
  iconSweepCoarseSteps,
  iconSweepTailSteps,
  partitionReportCards,
  shouldAcceptHintPortrait,
  shouldPreloadHeadDescriptors,
  shouldStopIconSweep,
  shouldWarmIdentityPool,
} from './report-schedule.ts';
import { dedupCovenantBoxes, dedupCovenantResults } from './covenant-dedup.ts';
import { cardFrameBottom, tallNativeCard } from './card-frame.ts';

// ────────────────────────────── constants ──────────────────────────────

export const COVENANT_NAMES: Readonly<Record<string, string>> = {
  yanShip: '炎', sargonShip: '萨尔贡', victoriaShip: '维多利亚',
  kjeragShip: '谢拉格', lateranoShip: '拉特兰', egirShip: '阿戈尔',
  siracusaShip: '叙拉古', kazimierzShip: '卡西米尔', ursusShip: '乌萨斯', iberiaShip: '伊比利亚',
  lethaniaShip: '莱塔尼亚', investShip: '投资人',
  visiShip: '远见', maniShip: '调和', preciShip: '精准',
  steadShip: '坚守', raidShip: '突袭', miraShip: '奇迹',
  indomShip: '不屈', swiftShip: '迅捷', deputShip: '助力',
  skillfulShip: '灵巧', emptyShip: '协防干员', soloShip: '独行',
  suntShip: '绝技', arcaneShip: '奥术', docShip: '聚合',
};
const NO_BATTLE_COUNTER = new Set<string>(['maniShip', 'emptyShip', 'suntShip', 'soloShip']);
const DEFAULT_DETECTION_CONF = 0.3;
const CARD_CANDIDATE_CONF = 0.045;

// ────────────────────────────── error type ──────────────────────────────

/** The screenshot does not provide a single report to export. */
export class UnsupportedScreenshot extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedScreenshot';
  }
}

// ────────────────────────────── config ──────────────────────────────

export interface Config {
  readonly scene: 'auto' | 'report' | 'battle';
  readonly detection_conf: number | null;
  readonly imgsz: number | null;
  readonly icon_score: number;
  readonly icon_margin: number;
  readonly digit_score: number;
  readonly digit_margin: number;
  readonly operator_score: number;
  readonly operator_margin: number;
  readonly equipment_score: number;
  readonly equipment_margin: number;
  readonly slot_conf: number | null;
  readonly identity_workers: number;
  readonly portrait_matcher: 'default' | 'yolo-art' | 'yolo-template';
}

export const DEFAULT_CONFIG: Config = {
  scene: 'auto',
  detection_conf: null,
  imgsz: null,
  icon_score: 0.55,
  icon_margin: 0.09,
  digit_score: 0.74,
  digit_margin: 0.045,
  operator_score: 0.84,
  operator_margin: 0.1,
  equipment_score: 0.7,
  equipment_margin: 0.14,
  slot_conf: null,
  identity_workers: 4,
  portrait_matcher: 'default',
};

// ────────────────────────────── geometry / types ──────────────────────────────

export type Box = readonly [number, number, number, number];
type Kind = DetectionKind | 'equip_empty';
export type Source = 'yolo' | 'yolo_960' | 'yolo_crop';

export interface Detection {
  kind: Kind;
  xyxy: Box;
  score: number;
  source: Source;
}

/** A mutable card/equipment record while the report is being assembled. */
export interface CardItem {
  bbox: Box;
  detection_score: number;
  operator_id: string | null;
  operator_name?: string | null;
  operator_candidates?: CvCandidate[];
  state: 'golden' | 'normal' | null;
  state_evidence: Record<string, unknown> | null;
  tier?: number | null;
  level?: number | null;
  detected_equipment_count: number;
  slots: EquipmentItem[];
  portrait?: Box;
  portraitOrder?: readonly string[];
  portraitHints?: readonly string[];
}

type CovenantText = Partial<Record<'covenant_level' | 'covenant_stacks', Detection>>;

export interface EquipmentItem {
  bbox: Box;
  detection_score: number;
  source: Source;
  occupied: boolean;
  slot_index?: number;
  equipment_id: string | null;
  equipment_name?: string | null;
  grade: number | null;
  grade_evidence: Record<string, number> | null;
  equipment_candidates: CvCandidate[];
}

interface CovenantFields {
  bbox: number[];
  detection_score: number;
  id: string | null;
  name: string | null;
  active: boolean | null;
  level: number | null;
  active_status: 'read' | 'not_displayed' | 'uncertain';
  level_status: 'read' | 'not_displayed' | 'uncertain';
  stacks: number | null;
  stacks_status: 'read' | 'partial' | 'unreadable' | 'uncertain' | 'not_displayed';
  stacks_score: number | null;
  icon_candidates: { id: string; score: number }[];
}

// ────────────────────────────── rounding / math ──────────────────────────────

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

function median(values: readonly number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function midpoint(box: Box): [number, number] {
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
}

function iou(first: Box, second: Box): number {
  const [a, b, c, d] = first;
  const [x, y, r, s] = second;
  const shared = Math.max(0, Math.min(c, r) - Math.max(a, x)) * Math.max(0, Math.min(d, s) - Math.max(b, y));
  return shared / Math.max(1, (c - a) * (d - b) + (r - x) * (s - y) - shared);
}

/** Python `cut(image, x0, y0, x1, y1)` — matches `cropRgba` (round + clip). */
function cut(img: ImageData, x0: number, y0: number, x1: number, y1: number): ImageData {
  return cropRgba(img, [x0, y0, x1, y1]);
}

// ────────────────────────────── OpenCV ext slice ──────────────────────────────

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
  readonly data32S?: Int32Array;
  type(): number;
  roi(rect: Roi): MatLike;
  delete(): void;
  isDeleted?(): boolean;
}
interface CvExt {
  readonly Mat: {
    new (): MatLike;
    new (rows: number, cols: number, type: number): MatLike;
    new (roi: MatLike, rect: Roi): MatLike;
  };
  matFromImageData(imageData: ImageData): MatLike;
  cvtColor(src: MatLike, dst: MatLike, code: number, dstCn?: number): void;
  resize(src: MatLike, dst: MatLike, dsize: unknown, fx?: number, fy?: number, interpolation?: number): void;
  matchTemplate(image: MatLike, templ: MatLike, result: MatLike, method: number, mask?: MatLike): void;
  medianBlur(src: MatLike, dst: MatLike, ksize: number): void;
  connectedComponentsWithStats(
    image: MatLike, labels: MatLike, stats: MatLike, centroids: MatLike, connectivity?: number, ltype?: number,
  ): number;
  HoughCircles(
    image: MatLike, circles: MatLike, method: number, dp: number, minDist: number,
    param1?: number, param2?: number, minRadius?: number, maxRadius?: number,
  ): void;
  Size: new (width: number, height: number) => unknown;
  [key: string]: unknown;
}

function ext(cv: Cv): CvExt {
  return cv as unknown as CvExt;
}
function konst<T>(cv: Cv, name: string): T {
  const value = ext(cv)[name];
  if (value === undefined) throw new Error(`opencv: missing constant/function ${name}`);
  return value as T;
}

function deleteQuietly(m: { isDeleted?(): boolean; delete(): void } | null | undefined): void {
  if (!m) return;
  try {
    if (m.isDeleted?.()) return;
    m.delete();
  } catch {
    /* already freed */
  }
}

/** RGBA ImageData -> CV_8UC3 RGB Mat. */
function rgb3Mat(cv: Cv, rgb: ImageData): MatLike {
  const mat = new (ext(cv).Mat)(rgb.height, rgb.width, konst<number>(cv, 'CV_8UC3'));
  const pixels = mat.data;
  const n = rgb.width * rgb.height;
  for (let i = 0; i < n; i++) {
    pixels[i * 3] = rgb.data[i * 4]!;
    pixels[i * 3 + 1] = rgb.data[i * 4 + 1]!;
    pixels[i * 3 + 2] = rgb.data[i * 4 + 2]!;
  }
  return mat;
}

/** RGBA ImageData -> CV_8UC1 gray Mat (COLOR_RGB2GRAY of the RGB channels). */
function grayMat(cv: Cv, img: ImageData): MatLike {
  const src = ext(cv).matFromImageData(new ImageData(rgbaOpaque(img).data, img.width, img.height));
  const src3 = new (ext(cv).Mat)();
  const out = new (ext(cv).Mat)();
  try {
    ext(cv).cvtColor(src, src3, konst<number>(cv, 'COLOR_RGBA2RGB'));
    ext(cv).cvtColor(src3, out, konst<number>(cv, 'COLOR_RGB2GRAY'));
    return out;
  } catch (error) {
    deleteQuietly(out);
    throw error;
  } finally {
    deleteQuietly(src3);
    deleteQuietly(src);
  }
}

function rgbaOpaque(img: ImageData): ImageData {
  const out = new ImageData(img.width, img.height);
  const n = img.width * img.height;
  for (let i = 0; i < n; i++) {
    out.data[i * 4] = img.data[i * 4]!;
    out.data[i * 4 + 1] = img.data[i * 4 + 1]!;
    out.data[i * 4 + 2] = img.data[i * 4 + 2]!;
    out.data[i * 4 + 3] = 255;
  }
  return out;
}

function resizeMat(cv: Cv, src: MatLike, w: number, h: number, interpolation: number): MatLike {
  const out = new (ext(cv).Mat)();
  ext(cv).resize(src, out, new (cv.Size)(w, h), 0, 0, interpolation);
  return out;
}

/** `cv2.cvtColor(rgb, COLOR_RGB2HSV)` → interleaved H,S,V planes. */
function hsvPlanes(cv: Cv, rgb: ImageData): { h: Uint8Array; s: Uint8Array; v: Uint8Array } {
  const src = rgb3Mat(cv, rgb);
  const hsv = new (ext(cv).Mat)();
  try {
    ext(cv).cvtColor(src, hsv, konst<number>(cv, 'COLOR_RGB2HSV'));
    const pixels = hsv.data;
    const n = rgb.width * rgb.height;
    const h = new Uint8Array(n);
    const s = new Uint8Array(n);
    const v = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      h[i] = pixels[i * 3]!;
      s[i] = pixels[i * 3 + 1]!;
      v[i] = pixels[i * 3 + 2]!;
    }
    return { h, s, v };
  } finally {
    deleteQuietly(hsv);
    deleteQuietly(src);
  }
}

/** Connected components on a 0/1 mask; returns stats `[left,top,w,h,area]` per label. */
interface Components {
  readonly count: number;
  readonly labels: Int32Array;
  readonly width: number;
  readonly height: number;
  /** `[left, top, width, height, area]` per label (0 = background). */
  readonly stats: Int32Array;
}

function connectedComponents(cv: Cv, mask: Uint8Array, w: number, h: number, connectivity = 8): Components {
  const src = new (ext(cv).Mat)(h, w, konst<number>(cv, 'CV_8UC1'));
  src.data.set(mask.subarray(0, w * h));
  const labels = new (ext(cv).Mat)();
  const stats = new (ext(cv).Mat)();
  const centroids = new (ext(cv).Mat)();
  try {
    const count = ext(cv).connectedComponentsWithStats(
      src, labels, stats, centroids, connectivity, konst<number>(cv, 'CV_32S'),
    );
    return {
      count,
      labels: labels.data32S ? new Int32Array(labels.data32S.subarray(0, w * h)) : new Int32Array(w * h),
      width: w,
      height: h,
      stats: stats.data32S ? new Int32Array(stats.data32S) : new Int32Array(count * 5),
    };
  } finally {
    deleteQuietly(centroids);
    deleteQuietly(stats);
    deleteQuietly(labels);
    deleteQuietly(src);
  }
}

// ────────────────────────────── icon templates ──────────────────────────────

interface IconTemplate {
  readonly pixels: Uint8Array;
  readonly width: number;
  readonly height: number;
}

let iconTemplateCache: Map<string, IconTemplate[]> | null = null;
let iconTemplatePromise: Promise<Map<string, IconTemplate[]>> | null = null;

/**
 * `icon_templates()` — for each covenant icon, the alpha (>36) bounding box,
 * resized to sizes (40,46,52,58,64,69) preserving aspect (INTER_AREA), stored as
 * raw single-channel bytes. Loaded from `packs/covenants/*.png`.
 */
function iconTemplates(cv: Cv): Promise<Map<string, IconTemplate[]>> {
  if (iconTemplateCache) return Promise.resolve(iconTemplateCache);
  if (!iconTemplatePromise) {
    iconTemplatePromise = (async () => {
      const covenants = await loadCovenants();
      const result = new Map<string, IconTemplate[]>();
      for (const [name, image] of covenants) {
        const bounds = alphaBounds(image);
        if (!bounds) continue;
        const { pixels, width: bw, height: bh } = bounds;
        const maxSide = Math.max(bh, bw);
        const scales: IconTemplate[] = [];
        for (const size of [40, 46, 52, 58, 64, 69]) {
          const tw = Math.max(1, pyRound((size * bw) / maxSide));
          const th = Math.max(1, pyRound((size * bh) / maxSide));
          const mat = new (ext(cv).Mat)(bh, bw, konst<number>(cv, 'CV_8UC1'));
          mat.data.set(pixels);
          let resized: MatLike | null = null;
          try {
            resized = resizeMat(cv, mat, tw, th, cv.INTER_AREA);
            scales.push({ pixels: new Uint8Array(resized.data), width: resized.cols, height: resized.rows });
          } finally {
            deleteQuietly(resized);
            deleteQuietly(mat);
          }
        }
        result.set(name, scales);
      }
      if (result.size === 0) throw new Error('no covenant icons found in packs/covenants');
      iconTemplateCache = result;
      return result;
    })().catch((error: unknown) => {
      iconTemplatePromise = null;
      throw error;
    });
  }
  return iconTemplatePromise;
}

/** `alpha_bounds(image)` → cropped alpha channel where `alpha > 36`, or null. */
function alphaBounds(image: ImageData): { pixels: Uint8Array; width: number; height: number } | null {
  const w = image.width;
  const h = image.height;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (image.data[(y * w + x) * 4 + 3]! > 36) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const pixels = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      pixels[y * bw + x] = image.data[((minY + y) * w + (minX + x)) * 4 + 3]!;
    }
  }
  return { pixels, width: bw, height: bh };
}

// ────────────────────────────── match_icon ──────────────────────────────

/**
 * Built template `Mat`s for one covenant icon (all sizes), cached per OpenCV instance.
 */
interface TemplateMats {
  readonly name: string;
  readonly mats: MatLike[];
}

const iconTemplateMatsCache = new WeakMap<object, TemplateMats[]>();

async function iconTemplateMats(cv: Cv): Promise<readonly TemplateMats[]> {
  const key = cv as unknown as object;
  const cached = iconTemplateMatsCache.get(key);
  if (cached) return cached;
  const defs = await iconTemplates(cv);
  const existing = iconTemplateMatsCache.get(key);
  if (existing) return existing;
  const built: TemplateMats[] = [];
  const matCtor = ext(cv).Mat;
  const matType = konst<number>(cv, 'CV_8UC1');
  try {
    for (const [name, scales] of defs) {
      const mats: MatLike[] = [];
      built.push({ name, mats });
      for (const t of scales) {
        const mat = new matCtor(t.height, t.width, matType);
        mat.data.set(t.pixels);
        mats.push(mat);
      }
    }
  } catch (error) {
    for (const { mats } of built) for (const mat of mats) deleteQuietly(mat);
    throw error;
  }
  iconTemplateMatsCache.set(key, built);
  return built;
}

/** Max |TM_CCOEFF_NORMED| for every icon at one patch center (per-name best); returns pass max. */
function scorePatch(
  cv: Cv,
  resizedGray: MatLike,
  templates: readonly TemplateMats[],
  out: Map<string, number>,
): number {
  const result = new (ext(cv).Mat)();
  const areas = new Map<number, MatLike>();
  const TM = konst<number>(cv, 'TM_CCOEFF_NORMED');
  let passMax = 0;
  try {
    for (const { name, mats } of templates) {
      let best = out.get(name) ?? 0;
      for (const tpl of mats) {
        const height = 80 - tpl.rows + 1;
        const width = 80 - tpl.cols + 1;
        if (height <= 0 || width <= 0) continue;
        const xStart = Math.max(0, Math.floor(width / 2) - 8);
        const xEnd = Math.min(width, Math.floor(width / 2) + 9);
        const yStart = Math.max(0, Math.floor(height / 2) - 8);
        const yEnd = Math.min(height, Math.floor(height / 2) + 9);
        const key = tpl.rows * 80 + tpl.cols;
        let area = areas.get(key);
        if (!area) {
          // Cover exactly the source pixels needed by the existing result window.
          area = resizedGray.roi({
            x: xStart, y: yStart, width: xEnd - xStart + tpl.cols - 1, height: yEnd - yStart + tpl.rows - 1,
          });
          areas.set(key, area);
        }
        ext(cv).matchTemplate(area, tpl, result, TM);
        const data = result.data32F;
        if (!data) continue;
        let tplBest = 0;
        for (let i = 0; i < data.length; i++) {
          const score = Math.abs(data[i]!);
          if (score > tplBest) tplBest = score;
        }
        if (tplBest > passMax) passMax = tplBest;
        if (tplBest > best) best = tplBest;
      }
      out.set(name, best);
    }
  } finally {
    for (const area of areas.values()) deleteQuietly(area);
    deleteQuietly(result);
  }
  return passMax;
}

/** RGBA patch at `(cx, cy)±radius` → 80×80 gray Mat (caller owns), or null if tiny. */
function patchGray(cv: Cv, rgb: ImageData, cx: number, cy: number, radius: number): MatLike | null {
  const left = cx - radius;
  const top = cy - radius;
  const right = cx + radius;
  const bottom = cy + radius;
  let patch: ImageData;
  if (left >= 0 && top >= 0 && right <= rgb.width && bottom <= rgb.height) {
    patch = cut(rgb, left, top, right, bottom);
  } else {
    // Replicate border pixels when reconstructing a slightly top-clipped icon circle.
    const x0 = Math.round(left);
    const y0 = Math.round(top);
    const pw = Math.round(right) - x0;
    const ph = Math.round(bottom) - y0;
    if (Math.min(pw, ph) < 10) return null;
    const out = new Uint8ClampedArray(pw * ph * 4);
    const src = rgb.data;
    const maxX = rgb.width - 1;
    const maxY = rgb.height - 1;
    for (let dy = 0; dy < ph; dy++) {
      const sy = y0 + dy < 0 ? 0 : y0 + dy > maxY ? maxY : y0 + dy;
      for (let dx = 0; dx < pw; dx++) {
        const sx = x0 + dx < 0 ? 0 : x0 + dx > maxX ? maxX : x0 + dx;
        const si = (sy * rgb.width + sx) * 4;
        const di = (dy * pw + dx) * 4;
        out[di] = src[si]!;
        out[di + 1] = src[si + 1]!;
        out[di + 2] = src[si + 2]!;
        out[di + 3] = 255;
      }
    }
    patch = new ImageData(out, pw, ph);
  }
  if (Math.min(patch.width, patch.height) < 10) return null;
  const gray = grayMat(cv, patch);
  try {
    return resizeMat(cv, gray, 80, 80, cv.INTER_LINEAR);
  } finally {
    gray.delete();
  }
}

/** A confident-enough primary match skips the vertical search (bytes parity). */
const ICON_PRIMARY_OK = 0.8;

/**
 * Match a complete covenant icon.
 *
 * The Python detector's covenant boxes are reliably a few pixels taller than the
 * browser's INT8 detector boxes, and `TM_CCOEFF_NORMED` on a sharp icon collapses
 * from ~0.9 to ~0.5 under a ~5px vertical shift of the patch center. When the
 * patch at the box center scores below `ICON_PRIMARY_OK`, we sweep the patch
 * center vertically (±`ICON_DY_SEARCH`) and keep each icon's best score. This is
 * still the same `match_icon` metric; it just evaluates the template window at
 * several vertical centers and takes the maximum, which subsumes Python's single
 * center and recovers the same identity. Well-placed boxes skip the sweep.
 */
async function matchIcon(
  cv: Cv, rgb: ImageData, box: Box,
): Promise<{ name: string; score: number }[]> {
  const [x0, y0, x1, y1] = box;
  const [x, y] = midpoint(box);
  const radius = Math.min(x1 - x0, y1 - y0) * 0.37;

  const probe = patchGray(cv, rgb, x, y, radius);
  if (!probe) return [];

  const templates = await iconTemplateMats(cv);
  const scores = new Map<string, number>();
  try {
    // Primary pass at the box center.
    const primary = scorePatch(cv, probe, templates, scores);

    if (primary < ICON_PRIMARY_OK) {
      const maxSide = Math.max(x1 - x0, y1 - y0);
      let bestBase = primary;
      let bestDy = 0;
      const visitedDy = new Set<number>([0]);
      const runSteps = (steps: ReturnType<typeof iconSweepCoarseSteps>): boolean => {
        for (const step of steps) {
          if (step.trackDy) visitedDy.add(step.dy);
          const grays = patchGray(cv, rgb, x, y + step.dy, step.radius);
          if (!grays) continue;
          let passMax = 0;
          try {
            passMax = scorePatch(cv, grays, templates, scores);
          } finally {
            grays.delete();
          }
          if (step.trackDy && passMax > bestBase) {
            bestBase = passMax;
            bestDy = step.dy;
          }
          if (shouldStopIconSweep(scores.values())) return true;
        }
        return false;
      };
      // Coarse-to-fine outward sweep + wide center passes with early exit.
      if (!runSteps(iconSweepCoarseSteps(radius, maxSide))) {
        runSteps(iconSweepTailSteps(radius, maxSide, bestDy, visitedDy));
      }
    }
  } finally {
    deleteQuietly(probe);
  }

  const ranked = [...scores.entries()].map(([name, score]) => ({ name, score }));
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

// ────────────────────────────── activation ──────────────────────────────

function activation(cv: Cv, rgb: ImageData, box: Box, level: number | null): boolean | null {
  const patch = cut(rgb, box[0], box[1], box[2], box[3]);
  if (Math.min(patch.width, patch.height) < 12) return null;
  const resized = resizeImgData(cv, patch, 64, 64, cv.INTER_LINEAR);
  const { v } = hsvPlanes(cv, resized);
  // radial = hypot(xs, ys) / 32 on a 64x64 grid with coords -31.5..32.5.
  const fill: number[] = [];
  const ring: number[] = [];
  for (let yy = 0; yy < 64; yy++) {
    for (let xx = 0; xx < 64; xx++) {
      const xs = xx - 31.5;
      const ys = yy - 31.5;
      const radial = Math.hypot(xs, ys) / 32;
      const value = v[yy * 64 + xx]!;
      if (radial < 0.55) fill.push(value);
      else if (radial > 0.75 && radial < 0.97) ring.push(value);
    }
  }
  const centerLight = median(fill);
  const ringLight = median(ring);
  const brightFraction = ring.length ? ring.filter((x) => x > 125).length / ring.length : 0;
  if (level !== null || (centerLight >= 105 && ringLight >= 115)) return true;
  if (brightFraction >= 0.68 && quantile(fill, 0.9) >= 155) return true;
  if (centerLight < 82 && ringLight < 105 && brightFraction < 0.55) return false;
  return null;
}

/** numpy `np.quantile(a, q)` (linear interpolation) for q in [0,1]. */
function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

function resizeImgData(cv: Cv, img: ImageData, w: number, h: number, interpolation: number): ImageData {
  const src = ext(cv).matFromImageData(rgbaOpaque(img));
  let dst: MatLike | null = null;
  try {
    dst = resizeMat(cv, src, w, h, interpolation);
    return new ImageData(new Uint8ClampedArray(dst.data), dst.cols, dst.rows);
  } finally {
    deleteQuietly(dst);
    deleteQuietly(src);
  }
}

// ────────────────────────────── read_roman / v_glyph / read_card_tier ──────────────────────────────

function readRoman(cv: Cv, rgb: ImageData, box: Box): number | null {
  if (box[1] <= 2 && box[3] - box[1] < (box[2] - box[0]) * 0.84) return null;
  const x = midpoint(box)[0];
  const h = box[3] - box[1];
  const top = box[1];
  const crop = cut(rgb, x - h * 0.16, top - h * 0.1, x + h * 0.16, top + h * 0.17);
  if (Math.min(crop.width, crop.height) < 6) return null;
  const { v, s } = hsvPlanes(cv, crop);
  const n = crop.width * crop.height;
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = v[i]! >= 193 && s[i]! <= 69 ? 1 : 0;
  const comp = connectedComponents(cv, mask, crop.width, crop.height, 8);

  type Stroke = { left: number; y: number; width: number; height: number };
  const strokes: Stroke[] = [];
  for (let label = 1; label < comp.count; label++) {
    const off = label * 5;
    const left = comp.stats[off]!;
    const y = comp.stats[off + 1]!;
    const width = comp.stats[off + 2]!;
    const height = comp.stats[off + 3]!;
    const area = comp.stats[off + 4]!;
    if (
      h * 0.105 <= height && height <= h * 0.27 &&
      h * 0.019 <= width && width <= h * 0.082 && height >= 2.15 * width &&
      area >= width * height * 0.68 && y <= h * 0.14
    ) {
      strokes.push({ left, y, width, height });
    }
  }
  strokes.sort((a, b) => a.left - b.left);
  if (strokes.length === 1) {
    const s0 = strokes[0]!;
    return Math.abs(s0.left + s0.width / 2 - crop.width / 2) <= h * 0.037 ? 1 : null;
  }
  if (strokes.length === 2) {
    const [left, right] = strokes as [Stroke, Stroke];
    const center = (left.left + right.left + right.width) / 2;
    if (
      Math.abs(left.y - right.y) <= h * 0.035 &&
      Math.abs(left.height - right.height) <= h * 0.045 &&
      h * 0.01 <= right.left - left.left - left.width && right.left - left.left - left.width <= h * 0.095 &&
      Math.abs(center - crop.width / 2) <= h * 0.045
    ) {
      return 2;
    }
  }
  return null;
}

/** `v_glyph(component)` — `component` is a 0/1 mask of one glyph. */
function vGlyph(mask: Uint8Array, width: number, height: number, value: number): boolean {
  const columnAny = (from: number, to: number): Uint8Array => {
    const out = new Uint8Array(width);
    for (let x = 0; x < width; x++) {
      let any = 0;
      for (let y = from; y < to; y++) if (mask[y * width + x] === value) { any = 1; break; }
      out[x] = any;
    }
    return out;
  };
  // upper = component[height//8 : height//3].any(axis=0)
  const upper = columnAny(Math.floor(height / 8), Math.floor(height / 3));
  // lower = component[height*3//4 :].any(axis=0)
  const lower = columnAny(Math.floor((height * 3) / 4), height);
  const left = Math.floor((width * 2) / 5);
  const right = Math.floor((width * 3 + 4) / 5);
  const upperLeftMean = meanBool(upper, 0, left);
  const upperRightMean = meanBool(upper, right, width);
  const upperMiddleAny = anyBool(upper, left, right);
  let lowerSum = 0;
  for (let x = 0; x < width; x++) lowerSum += lower[x]!;
  const lowerLeftEdge = anyBool(lower, 0, Math.floor(width / 8));
  const lowerRightEdge = anyBool(lower, width - Math.floor(width / 8), width);
  return (
    upperLeftMean >= 0.45 && upperRightMean >= 0.45 && !upperMiddleAny &&
    lowerSum > 0 && lowerSum <= 0.68 * width && !lowerLeftEdge && !lowerRightEdge
  );
}

function meanBool(arr: Uint8Array, from: number, to: number): number {
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += arr[i]! ? 1 : 0;
  return sum / (to - from);
}
function anyBool(arr: Uint8Array, from: number, to: number): boolean {
  for (let i = Math.max(0, from); i < Math.min(arr.length, to); i++) if (arr[i]) return true;
  return false;
}

function readCardTier(cv: Cv, rgb: ImageData, box: Box, nativeSideBadge: boolean): number | null {
  const x0 = box[0];
  const y0 = box[1];
  const x1 = box[2];
  const side = x1 - x0;
  const left = Math.max(0, pyRound(x0 - (nativeSideBadge ? 0.22 : 0.16) * side));
  const minGlyphX = nativeSideBadge ? -0.19 : -0.12;
  const top = Math.max(0, pyRound(y0 - 0.16 * side));
  const patch = cut(rgb, left, top, x0 + 0.39 * side, y0 + 0.32 * side);
  if (Math.min(patch.width, patch.height) < 12) return null;
  const { h: hue, s: sat, v: val } = hsvPlanes(cv, patch);
  const n = patch.width * patch.height;
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = hue[i]! >= 4 && hue[i]! <= 38 && sat[i]! >= 85 && val[i]! >= 140 ? 1 : 0;
  const comp = connectedComponents(cv, mask, patch.width, patch.height, 8);
  // glyphs = (i, x, y, w, h, area) for components matching size/baseline.
  type Glyph = { i: number; x: number; y: number; w: number; h: number; area: number };
  const glyphs: Glyph[] = [];
  for (let label = 1; label < comp.count; label++) {
    const off = label * 5;
    const x = comp.stats[off]!;
    const y = comp.stats[off + 1]!;
    const w = comp.stats[off + 2]!;
    const h = comp.stats[off + 3]!;
    const area = comp.stats[off + 4]!;
    const baseline = top + y - y0;
    if (Math.max(7, 0.075 * side) <= h && h <= 0.23 * side && -0.115 * side <= baseline && baseline <= 0.16 * side) {
      glyphs.push({ i: label, x, y, w, h, area });
    }
  }
  const tiers = new Set<number>();
  for (const g of glyphs) {
    if (!(minGlyphX * side <= left + g.x - x0 && left + g.x - x0 <= 0.16 * side && 0.67 * g.h <= g.w && g.w <= 1.21 * g.h)) continue;
    // component mask labels[y:y+h, x:x+w] == i
    const compMask = new Uint8Array(g.w * g.h);
    for (let yy = 0; yy < g.h; yy++) {
      for (let xx = 0; xx < g.w; xx++) {
        compMask[yy * g.w + xx] = comp.labels[(g.y + yy) * comp.width + (g.x + xx)]! === g.i ? 1 : 0;
      }
    }
    if (!vGlyph(compMask, g.w, g.h, 1)) continue;
    const tint = medianOfLabel(hue, comp.labels, comp.width, g.i, n);
    const hasI = glyphs.some((j) => {
      const dx = j.x - (g.x + g.w);
      return (
        dx > 0 && dx <= 0.26 * g.h &&
        Math.abs(j.y - g.y) <= 0.17 * g.h &&
        Math.abs(j.h - g.h) <= 0.16 * g.h &&
        0.1 * g.h <= j.w && j.w <= 0.4 * g.h &&
        j.area >= 0.73 * j.w * j.h &&
        Math.abs(medianOfLabel(hue, comp.labels, comp.width, j.i, n) - tint) <= 5
      );
    });
    if (hasI && tint <= 19) tiers.add(6);
    else if (!hasI && tint >= 20) tiers.add(5);
  }
  return tiers.size === 1 ? [...tiers][0]! : null;
}

/** median of `plane` over pixels where `labels[idx] == label`. */
function medianOfLabel(plane: Uint8Array, labels: Int32Array, width: number, label: number, total: number): number {
  void width;
  const values: number[] = [];
  for (let i = 0; i < total; i++) if (labels[i] === label) values.push(plane[i]!);
  return median(values);
}

// ────────────────────────────── digit OCR ──────────────────────────────

interface DigitBank {
  readonly templates: readonly (readonly number[])[];
  readonly labels: readonly number[];
  readonly ratios: readonly number[];
}

let digitBankPromise: Promise<DigitBank> | null = null;

function digitBank(): Promise<DigitBank> {
  if (!digitBankPromise) {
    digitBankPromise = (async () => {
      const digits: DigitTemplates = await loadDigits();
      return { templates: digits.vectors, labels: digits.labels, ratios: digits.ratios };
    })().catch((error: unknown) => {
      digitBankPromise = null;
      throw error;
    });
  }
  return digitBankPromise;
}

/** `digit_vector(mask)` — resize 0/1 mask to 20×28 (INTER_AREA) and L2-normalize. */
function digitVector(cv: Cv, mask: Uint8Array, width: number, height: number): Float32Array {
  const src = new (ext(cv).Mat)(height, width, konst<number>(cv, 'CV_32FC1'));
  const f = src.data32F!;
  for (let i = 0; i < width * height; i++) f[i] = mask[i]!;
  let resized: MatLike | null = null;
  try {
    resized = resizeMat(cv, src, 20, 28, cv.INTER_AREA);
    const out = new Float32Array(20 * 28);
    const data = resized.data32F!;
    let sum = 0;
    for (let i = 0; i < out.length; i++) {
      out[i] = data[i]!;
      sum += out[i]! * out[i]!;
    }
    const norm = Math.sqrt(sum) + 1e-6;
    for (let i = 0; i < out.length; i++) out[i] = out[i]! / norm;
    return out;
  } finally {
    deleteQuietly(resized);
    deleteQuietly(src);
  }
}

async function classifyDigit(
  cv: Cv, mask: Uint8Array, width: number, height: number, config: Config,
): Promise<[number, number] | null> {
  const { templates, labels, ratios } = await digitBank();
  const ratio = width / height;
  const vec = digitVector(cv, mask, width, height);
  const scores = new Float64Array(labels.length);
  for (let t = 0; t < labels.length; t++) {
    const row = templates[t]!;
    let dot = 0;
    for (let d = 0; d < row.length; d++) dot += row[d]! * vec[d]!;
    scores[t] = dot - 0.16 * Math.abs(Math.log(ratio / (ratios[t] ?? ratio)));
  }

  // Preserve counters of 0/6/8/9: pad ~mask (background) and count interior holes.
  const pw = width + 2;
  const ph = height + 2;
  const background = new Uint8Array(pw * ph).fill(1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) background[(y + 1) * pw + (x + 1)] = mask[y * width + x] ? 0 : 1;
  }
  const comp = connectedComponents(cv, background, pw, ph, 4);
  const outside = comp.labels[0]!;
  const maskSize = width * height;
  let count = 0;
  for (let label = 0; label < comp.count; label++) {
    const area = comp.stats[label * 5 + 4]!;
    if (label !== 0 && label !== outside && area > Math.max(2, maskSize * 0.017)) count += 1;
  }
  if (count) {
    const minor = new Set([1, 2, 3, 5, 7]);
    for (let t = 0; t < labels.length; t++) if (minor.has(labels[t]!)) scores[t] = scores[t]! - 0.19;
    if (count === 1) {
      for (let t = 0; t < labels.length; t++) if (labels[t]! === 8) scores[t] = scores[t]! - 0.09;
    } else {
      const wide = new Set([0, 4, 6, 9]);
      for (let t = 0; t < labels.length; t++) if (wide.has(labels[t]!)) scores[t] = scores[t]! - 0.11;
    }
  }

  const perDigit: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    let best = -Infinity;
    for (let t = 0; t < labels.length; t++) if (labels[t]! === i && scores[t]! > best) best = scores[t]!;
    perDigit.push([best, i]);
  }
  perDigit.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const [score, symbol] = perDigit[0]!;
  if (score < config.digit_score || score - perDigit[1]![0] < config.digit_margin) return null;
  return [symbol, score];
}

interface LinePart {
  label: number;
  left: number;
  top: number;
  width: number;
  height: number;
  area: number;
}

type DigitReadings = Map<string, [number, number] | null>;

interface NumberMask {
  readonly saturation: number;
  readonly thresholds: readonly [first: number, last: number, step: number];
  readonly minSpan?: number;
  readonly trimTrailing?: boolean;
}

/** Use the intact digits to bound a trailing glyph that touches the pointer. */
function trimTrailingDigit(parts: readonly LinePart[], overflow: readonly LinePart[], diameter: number): LinePart | null {
  for (const part of overflow) {
    const [last, previous] = parts
      .filter(p => p.left < part.left && Math.abs(p.top - part.top) <= diameter * 0.043)
      .sort((a, b) => b.left - a.left);
    if (!last || !previous) continue;
    const gap = part.left - last.left - last.width;
    const previousGap = last.left - previous.left - previous.width;
    if (gap < -2 || gap > diameter * 0.1 || previousGap < -2 || previousGap > diameter * 0.1) continue;
    if (Math.abs(last.height - previous.height) > diameter * 0.04) continue;

    const height = Math.max(last.top + last.height, previous.top + previous.height) - part.top;
    // Keep the core of the stem and leave out the outer edge where the
    // pointer widens as it extends below the row.
    const width = Math.round(0.8 * Math.max(last.width, previous.width));
    if (part.height - height < diameter * 0.06 || part.width <= width * 1.3) continue;
    return { ...part, width, height };
  }
  return null;
}

async function digitLine(
  cv: Cv, hsv: { v: Uint8Array; s: Uint8Array }, width: number, height: number,
  threshold: number, options: NumberMask, diameter: number, config: Config, cache: DigitReadings,
): Promise<[number, string, number] | null> {
  const { saturation, minSpan = 0, trimTrailing = false } = options;
  const n = width * height;
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = hsv.v[i]! >= threshold && hsv.s[i]! <= saturation ? 1 : 0;
  const comp = connectedComponents(cv, mask, width, height, 8);
  const parts: LinePart[] = [];
  const overflow: LinePart[] = [];
  for (let label = 1; label < comp.count; label++) {
    const off = label * 5;
    const w = comp.stats[off + 2]!;
    const h = comp.stats[off + 3]!;
    const area = comp.stats[off + 4]!;
    if (diameter * 0.12 <= h && h <= diameter * 0.31 && diameter * 0.025 <= w && w <= diameter * 0.255 && area >= 8) {
      parts.push({ label, left: comp.stats[off]!, top: comp.stats[off + 1]!, width: w, height: h, area });
    } else if (trimTrailing && h > diameter * 0.31 && w > diameter * 0.255) {
      overflow.push({ label, left: comp.stats[off]!, top: comp.stats[off + 1]!, width: w, height: h, area });
    }
  }
  if (trimTrailing) {
    const trimmed = trimTrailingDigit(parts, overflow, diameter);
    if (trimmed) parts.push(trimmed);
  }

  let best: [number, string, number] | null = null;
  const seenLines = new Set<string>();
  for (const anchor of parts) {
    const ay = anchor.top;
    const aheight = anchor.height;
    const line = parts
      .filter((p) => Math.abs(p.top - ay) <= diameter * 0.043 && Math.abs(p.height - aheight) <= diameter * 0.06)
      .sort((a, b) => a.left - b.left);
    if (line.length > 5) continue;
    const first = line[0]!;
    const last = line[line.length - 1]!;
    const leftPos = first.left;
    const rightPos = last.left + last.width;
    if (rightPos - leftPos < minSpan) continue;
    if (Math.abs((leftPos + rightPos) / 2 - width / 2) > diameter * 0.13) continue;
    let gapOk = true;
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i]!;
      const b = line[i + 1]!;
      const gap = b.left - (a.left + a.width);
      if (!(gap >= -2 && gap <= diameter * 0.1)) { gapOk = false; break; }
    }
    if (!gapOk) continue;

    // Several anchors in a row can select the same set of components.
    const lineKey = line.map(part => part.label).join(',');
    if (seenLines.has(lineKey)) continue;
    seenLines.add(lineKey);

    const readings: ([number, number] | null)[] = [];
    for (const part of line) {
      const compMask = new Uint8Array(part.width * part.height);
      // Adjacent brightness thresholds often produce the same glyph. Reuse its
      // template scores while keeping every threshold's vote.
      let key = `${part.width}/${part.height}/`;
      for (let yy = 0; yy < part.height; yy++) {
        for (let xx = 0; xx < part.width; xx++) {
          const pixel = comp.labels[(part.top + yy) * width + (part.left + xx)]! === part.label ? 1 : 0;
          compMask[yy * part.width + xx] = pixel;
          key += pixel;
        }
      }
      let reading = cache.get(key);
      if (reading === undefined) {
        reading = await classifyDigit(cv, compMask, part.width, part.height, config);
        cache.set(key, reading);
      }
      readings.push(reading);
    }
    if (readings.some((r) => r === null)) continue;
    const text = readings.map((r) => String(r![0])).join('');
    if (text.length > 1 && text.startsWith('0')) continue;
    const strength = Math.min(...readings.map((r) => r![1]));
    const quality = strength + 0.035 * text.length - 0.002 * Math.abs((leftPos + rightPos) / 2 - width / 2);
    if (best === null || quality > best[0]) best = [quality, text, strength];
  }
  return best;
}

type NumberReading = [number | null, number | null, 'read' | 'unreadable' | 'uncertain'];

const BATTLE_NUMBER_MASK: NumberMask = { saturation: 70, thresholds: [100, 230, 10] };
const REPORT_NUMBER_MASK: NumberMask = { saturation: 70, thresholds: [155, 235, 10] };
const TINTED_BATTLE_NUMBER_MASK: NumberMask = { saturation: 140, thresholds: [160, 200, 5] };

async function readNumberMask(
  cv: Cv, crop: ImageData, hsv: { v: Uint8Array; s: Uint8Array }, diameter: number, config: Config,
  options: NumberMask, digitCache: DigitReadings,
): Promise<NumberReading> {
  const [first, last, step] = options.thresholds;
  const readings: [number, string, number][] = [];
  for (let threshold = first; threshold <= last; threshold += step) {
    let line: [number, string, number] | null;
    try {
      line = await digitLine(cv, hsv, crop.width, crop.height, threshold, options, diameter, config, digitCache);
    } catch {
      line = null;
    }
    if (line) readings.push(line);
  }
  if (readings.length === 0) return [null, null, 'unreadable'];
  const quality = (r: [number, string, number]) =>
    r[0] + 0.015 * readings.filter((other) => other[1] === r[1]).length;
  const best = readings.reduce((a, b) => (quality(b) > quality(a) ? b : a));
  const agreeing = readings.filter((r) => r[1] === best[1]);
  if (agreeing.length < 2 || readings.some((r) => r[1] !== best[1] && r[0] > best[0] + 0.02)) {
    return [null, null, 'uncertain'];
  }
  return [parseInt(best[1], 10), round3(best[2]), 'read'];
}

async function readNumberCrop(
  cv: Cv, crop: ImageData, diameter: number, scene: string, config: Config, counterWidth?: number,
): Promise<NumberReading> {
  const hsv = hsvPlanes(cv, crop);
  const cache: DigitReadings = new Map();
  const mask = scene === 'battle' ? BATTLE_NUMBER_MASK : REPORT_NUMBER_MASK;
  const neutral = await readNumberMask(cv, crop, hsv, diameter, config, mask, cache);
  if (counterWidth === undefined) return neutral;
  if (scene === 'game_report' && counterWidth >= diameter * 0.7 && (neutral[0] === null || neutral[0] < 100)) {
    // The scrolling report strip can fade leading digits or place a pointer
    // over the last digit. Check that the recovered line fills the text box.
    const recovered = await readNumberMask(cv, crop, hsv, diameter, config, {
      saturation: 70, thresholds: [55, 110, 5], minSpan: counterWidth * 0.66, trimTrailing: true,
    }, cache);
    if (recovered[0] !== null) {
      const text = String(recovered[0]);
      const previous = String(neutral[0]);
      if (neutral[0] === null || (text.length > previous.length && text.includes(previous))) return recovered;
    }
  }
  if (neutral[0] !== null || scene !== 'battle') return neutral;

  // The translucent battle HUD can tint digit strokes blue. Only relax the
  // color filter inside a detected number window, where icon art is limited.
  const tinted = await readNumberMask(cv, crop, hsv, diameter, config, TINTED_BATTLE_NUMBER_MASK, cache);
  return tinted[0] !== null ? tinted : neutral;
}

// Blue HUD icons sit behind both white and gold counters. Suppress the blue
// channel and require a full line so a single surviving digit cannot win.
async function recoverBattleCounter(cv: Cv, rgb: ImageData, box: Box, config: Config, wide: boolean): Promise<NumberReading> {
  const [x] = midpoint(box);
  const d = box[3] - box[1];
  const crop = cut(rgb, x - d * 0.4, box[1] + d * 0.7, x + d * 0.4, box[1] + d * 1.08);
  const image = resizeImgData(cv, crop, crop.width * 2, crop.height * 2, cv.INTER_CUBIC);
  const v = new Uint8Array(image.width * image.height);
  for (let i = 0; i < v.length; i++) {
    const red = image.data[4 * i]!, green = image.data[4 * i + 1]!, blue = image.data[4 * i + 2]!;
    v[i] = wide ? (red + green) / 2 : Math.max(0, Math.min(255, red + green - blue));
  }
  return readNumberMask(cv, image, { v, s: new Uint8Array(v.length) }, d * 2,
    wide ? { ...config, digit_score: config.digit_score - 0.09, digit_margin: config.digit_margin * 0.25 } : config,
    { saturation: 255, thresholds: [90, 210, 2], minSpan: d * 2 * (wide ? 0.42 : 0.24) }, new Map());
}

async function readStacks(
  cv: Cv, rgb: ImageData, box: Box, scene: string, config: Config,
): Promise<NumberReading> {
  const x = midpoint(box)[0];
  const top = box[1];
  const diameter = box[3] - top;
  const [start, end] = scene === 'battle' ? [0.72, 1.105] : [0.82, 1.38];
  const crop = cut(
    rgb, x - diameter * 0.44, top + diameter * start, x + diameter * 0.44, top + diameter * end,
  );
  if (Math.min(crop.width, crop.height) < 8) return [null, null, 'uncertain'];
  const original = await readNumberCrop(cv, crop, diameter, scene, config);
  if (original[0] !== null || diameter > 120) return original;
  const enlarged = resizeImgData(cv, crop, crop.width * 2, crop.height * 2, cv.INTER_CUBIC);
  const fallback = await readNumberCrop(cv, enlarged, diameter * 2, scene, config);
  return fallback[0] !== null ? fallback : original;
}

async function readWebCardLevel(
  cv: Cv, rgb: ImageData, box: Box, config: Config,
): Promise<[number | null, number | null]> {
  const [x, y, right] = box;
  const side = right - x;
  const digits = cut(rgb, x - 0.027 * side, y + 0.56 * side, x + 0.29 * side, y + 0.83 * side);
  if (Math.min(digits.width, digits.height) < 8) return [null, null];
  let [level, score] = await readNumberCrop(cv, digits, 0.84 * side, 'report', config);
  const visibleLevels = new Set([1, 50, 55, 60]);
  if (level === null || !visibleLevels.has(level)) {
    const enlarged = resizeImgData(cv, digits, digits.width * 2, digits.height * 2, cv.INTER_CUBIC);
    [level, score] = await readNumberCrop(cv, enlarged, 1.68 * side, 'report', config);
  }
  return level !== null && visibleLevels.has(level) ? [level, score] : [null, null];
}

// ────────────────────────────── high tier ids ──────────────────────────────

let highTierCache: Set<string> | null = null;

function highTierLevelIds(): Set<string> {
  if (highTierCache) return highTierCache;
  const kits = (operatorKits as { operators?: Record<string, unknown> }).operators ?? {};
  const ids = new Set<string>();
  for (const [key, raw] of Object.entries(kits)) {
    const kit = raw as {
      tier?: number;
      progress?: { normal?: { level?: number }; golden?: { level?: number } };
    };
    const normal = kit.progress?.normal?.level;
    const golden = kit.progress?.golden?.level;
    if ((kit.tier === 5 || kit.tier === 6) && normal === 1 && golden === 60) ids.add(key);
  }
  highTierCache = ids;
  return ids;
}

// ────────────────────────────── covenant fields ──────────────────────────────

function unclippedTopBox(box: Box): Box {
  const [x0, y0, x1, y1] = box;
  const width = x1 - x0;
  const height = y1 - y0;
  return y0 <= 2 && height < width * 0.9 ? [x0, y1 - width, x1, y1] : box;
}

function isClippedCovenant(box: Box, image: ImageData): boolean {
  const [x0, y0, x1, y1] = box;
  const width = x1 - x0;
  const height = y1 - y0;
  // Report strips can end slightly inside the right or left edge of the screenshot.
  const sideClipped = width < height * 0.84 && (x0 <= image.width * 0.06 || x1 >= image.width * 0.94);
  // Allow slight top-edge clipping on battle HUD circles; inner glyph remains readable.
  const topClipped = y0 <= 2 && height < width * 0.6;
  const bottomClipped = y1 >= image.height - 2 && height < width * 0.84;
  return sideClipped || topClipped || bottomClipped;
}

function evidence(detection: Detection): { bbox: number[]; detection_score: number } {
  return {
    bbox: [pyRound(detection.xyxy[0]), pyRound(detection.xyxy[1]), pyRound(detection.xyxy[2]), pyRound(detection.xyxy[3])],
    detection_score: round3(detection.score),
  };
}

async function covenantFields(
  cv: Cv, rgb: ImageData, detection: Detection, scene: CvScene, config: Config, text?: CovenantText,
): Promise<CovenantFields> {
  const box = detection.xyxy;
  const fullBox = unclippedTopBox(box);
  const topClipped = fullBox !== box;
  const ranked = await matchIcon(cv, rgb, fullBox);
  let id: string | null = null;
  if (ranked.length >= 2 && ranked[0]!.score >= config.icon_score && ranked[0]!.score - ranked[1]!.score >= config.icon_margin) {
    id = ranked[0]!.name;
  }
  const level = id !== null && !topClipped && (scene === 'battle' || text?.covenant_level) ? readRoman(cv, rgb, box) : null;
  const active = scene === 'battle' && id !== null ? activation(cv, rgb, fullBox, level) : null;

  let stacks: number | null = null;
  let stackScore: number | null = null;
  let stackStatus: CovenantFields['stacks_status'] = 'uncertain';
  if (id !== null && ((scene === 'battle' && NO_BATTLE_COUNTER.has(id)) || id === 'maniShip' || id === 'emptyShip')) {
    stackStatus = 'not_displayed';
  } else if (id !== null) {
    const mark = text?.covenant_stacks;
    const diameter = fullBox[3] - fullBox[1];
    let r: NumberReading = [null, null, 'uncertain'];
    if (mark) {
      const [left, top, right, bottom] = mark.xyxy;
      const pad = Math.max(2, Math.round(diameter * 0.04));
      const region = cut(rgb, left - pad, top - pad, right + pad, bottom + pad);
      r = await readNumberCrop(cv, region, diameter, scene, config, right - left);
    }
    if (r[0] === null) r = await readStacks(cv, rgb, fullBox, scene, config);
    const partial = r[0] !== null && r[0] < 10 && mark && mark.xyxy[2] - mark.xyxy[0] > diameter * 0.42;
    const weakPair = r[0] !== null && r[0] >= 10 && r[0] < 100 && (r[1] ?? 0) < 0.77;
    if (scene === 'battle' && (r[0] === null || partial || weakPair)) {
      const wide = !weakPair;
      const recovered = await recoverBattleCounter(cv, rgb, fullBox, config, wide);
      if (recovered[0] !== null && (wide ? recovered[0] >= 100 : recovered[0] >= 10 && recovered[1]! > r[1]!)) {
        r = recovered;
      }
    }
    [stacks, stackScore, stackStatus] = r;
  }
  return {
    ...evidence(detection),
    id,
    name: id !== null ? COVENANT_NAMES[id] ?? null : null,
    active,
    level,
    active_status: active !== null ? 'read' : scene !== 'battle' ? 'not_displayed' : 'uncertain',
    level_status: level !== null ? 'read' : id === null ? 'uncertain' : 'not_displayed',
    stacks,
    stacks_status: stackStatus,
    stacks_score: stackScore,
    icon_candidates: ranked.slice(0, 3).map((r) => ({ id: r.name, score: round3(r.score) })),
  };
}

// ────────────────────────────── slot candidates ──────────────────────────────

type PortraitSlots = ReadonlyMap<Detection, { card: Detection; position: 0 | 1 }>;

function cardFrames(
  portraits: Detection[], equipment: Detection[], layout: CvScene,
): { cards: Detection[]; owners: PortraitSlots; heads: ReadonlyMap<Detection, Box> } {
  const slots = new Map<Detection, [Detection?, Detection?]>();
  const owners = new Map<Detection, { card: Detection; position: 0 | 1 }>();
  const heads = new Map<Detection, Box>();
  for (const item of equipment) {
    const [x, y] = midpoint(item.xyxy);
    const size = item.xyxy[2] - item.xyxy[0];
    let best: { portrait: Detection; cost: number; position: 0 | 1 } | undefined;
    for (const portrait of portraits) {
      const [cx, cy] = midpoint(portrait.xyxy);
      const side = portrait.xyxy[2] - portrait.xyxy[0];
      const dx = (x - cx) / side, dy = (y - cy) / side;
      const position = dx < -0.13 ? 0 : 1;
      if (Math.abs(dx) > 0.67 || dy < 0.65 || dy > 1.43 || size < 0.43 * side || size > 0.77 * side) continue;
      const cost = Math.abs(dx - (position === 0 ? -0.38 : 0.22)) + Math.abs(dy - 1.08);
      if (!best || cost < best.cost) best = { portrait, position, cost };
    }
    if (!best) continue;
    const owned = slots.get(best.portrait) ?? [];
    if ((owned[best.position]?.score ?? 0) < item.score) owned[best.position] = item;
    slots.set(best.portrait, owned);
  }
  // On the native results screen the player and boss can also look like
  // portraits. Keep unpaired faces near the roster, including missing slots.
  let roster = portraits;
  if (layout === 'game_report' && slots.size >= 3) {
    const anchored = [...slots.keys()];
    const side = median(anchored.map(p => p.xyxy[2] - p.xyxy[0]));
    const left = Math.min(...anchored.map(p => midpoint(p.xyxy)[0]));
    const right = Math.max(...anchored.map(p => midpoint(p.xyxy)[0]));
    roster = portraits.filter(p => {
      const [x] = midpoint(p.xyxy);
      return x >= left - 2 * side && x <= right + 2 * side;
    });
  }
  const cards = detectionRows(roster).flatMap(row => {
    const side = median(row.map(portrait => portrait.xyxy[2] - portrait.xyxy[0]));
    const tileSizes = row.flatMap(portrait => (slots.get(portrait) ?? []).flatMap(tile =>
      tile ? [tile.xyxy[2] - tile.xyxy[0]] : []));
    const width = tileSizes.length ? median(tileSizes) * (layout === 'game_report' ? 2.30 : 2.15) : side / 0.72;
    const centersY = row.flatMap(portrait => (slots.get(portrait) ?? []).flatMap(tile => tile ? [midpoint(tile.xyxy)[1]] : []));
    const slotTop = centersY.length
      ? median(centersY) - (layout === 'game_report' ? 1.32 : 1.29) * width
      : median(row.map(portrait => midpoint(portrait.xyxy)[1])) - 0.57 * width;
    const headTop = median(row.map(portrait => portrait.xyxy[1]));
    // Close-ups preserve the tall art above the face. On regular reports the
    // slot row already anchors the card near the expected top.
    const top = layout === 'game_report' && headTop - slotTop < 0.17 * width
      ? headTop - 0.34 * width : slotTop;
    return row.map(portrait => {
      const [x] = midpoint(portrait.xyxy);
      const [left, right] = slots.get(portrait) ?? [];
      const estimatedLeft = left && right ? (left.xyxy[0] + right.xyxy[2] - width) / 2
        : left ? midpoint(left.xyxy)[0] - 0.28 * width
        : right ? midpoint(right.xyxy)[0] - 0.76 * width : x - 0.60 * width;
      const x0 = Math.max(0, estimatedLeft);
      const y0 = Math.max(0, top);
      const bottom = cardFrameBottom(
        layout, y0, width, (left ?? right)?.xyxy[1], centersY.length ? median(centersY) : undefined,
      );
      const card: Detection = { ...portrait, kind: 'card', xyxy: [x0, y0, x0 + width, bottom] };
      if (left) owners.set(left, { card, position: 0 });
      if (right) owners.set(right, { card, position: 1 });
      heads.set(card, portrait.xyxy);
      return card;
    });
  });
  return { cards, owners, heads };
}

function slotCandidate(card: Detection, item: Detection): [number, number] | null {
  const x0 = card.xyxy[0];
  const y0 = card.xyxy[1];
  const x1 = card.xyxy[2];
  const width = x1 - x0;
  const [a, b, c, d] = item.xyxy;
  const [x, y] = midpoint(item.xyxy);
  const relativeX = (x - x0) / width;
  const relativeY = (y - y0) / width;
  const slot = relativeX >= 0.53 ? 1 : 0;
  const target = slot === 0 ? 0.28 : 0.76;
  const dx = Math.abs(relativeX - target);
  const dy = Math.abs(relativeY - 1.28);
  if (
    0.24 * width <= c - a && c - a <= 0.64 * width &&
    0.24 * width <= d - b && d - b <= 0.64 * width &&
    dx <= 0.18 && dy <= 0.27
  ) {
    return [dx + dy, slot];
  }
  return null;
}

function equipmentData(item: Detection): EquipmentItem {
  return {
    ...evidence(item),
    source: item.source,
    occupied: item.kind === 'equip',
    equipment_id: null,
    grade: null,
    grade_evidence: null,
    equipment_candidates: [],
  } as unknown as EquipmentItem;
}

function attachSlots(
  cards: Detection[], equipment: Detection[], covenants: Detection[], layout: string, owners?: PortraitSlots,
): { cardData: CardItem[]; inventory: EquipmentItem[] } {
  const cardResults: CardItem[] = cards.map((card) => ({
    ...evidence(card),
    operator_id: null,
    slots: [],
    state: null,
    state_evidence: null,
    detected_equipment_count: 0,
  } as unknown as CardItem));

  const inventory: { item: Detection; data: EquipmentItem }[] = [];
  const starts: number[] = [];
  for (const c of covenants) starts.push(c.xyxy[3]);
  for (const c of cards) starts.push(c.xyxy[1] + 1.58 * (c.xyxy[2] - c.xyxy[0]));
  const inventoryStart = starts.length ? Math.max(...starts) : Infinity;

  const sorted = [...equipment].sort((a, b) => b.score - a.score);
  for (const item of sorted) {
    const choices: [number, number, number][] = [];
    if (owners) {
      const owner = owners.get(item);
      if (owner) choices.push([0, cards.indexOf(owner.card), owner.position]);
    } else {
      cards.forEach((card, idx) => {
        const fit = slotCandidate(card, item);
        if (fit) choices.push([fit[0], idx, fit[1]]);
      });
    }
    const data = equipmentData(item);
    if (choices.length) {
      choices.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
      const [, idx, slot] = choices[0]!;
      const card = cardResults[idx]!;
      if (!card.slots.some((existing) => existing.slot_index === slot)) {
        card.slots.push({ ...data, slot_index: slot });
      }
    } else if (layout === 'game_report' && item.kind === 'equip' && item.xyxy[1] > inventoryStart) {
      const [x0, y0, x1, y1] = item.xyxy;
      const ratio = (x1 - x0) / Math.max(1, y1 - y0);
      if (ratio >= 0.75 && ratio <= 1.32) inventory.push({ item, data });
    }
  }
  for (const card of cardResults) {
    card.slots.sort((a, b) => a.bbox[0]! - b.bbox[0]!);
  }
  const ordered = readingOrder(inventory.map((pair) => pair.item));
  const orderIndex = new Map<Detection, number>();
  ordered.forEach((d, i) => orderIndex.set(d, i));
  const sortedInventory = [...inventory].sort(
    (a, b) => (orderIndex.get(a.item) ?? 0) - (orderIndex.get(b.item) ?? 0),
  );
  return { cardData: cardResults, inventory: sortedInventory.map((pair) => pair.data) };
}

// ────────────────────────────── detection rows / reading order ──────────────────────────────

function detectionRows(detections: Detection[]): Detection[][] {
  if (detections.length === 0) return [];
  const rowTolerance = 0.4 * median(detections.map((d) => d.xyxy[3] - d.xyxy[1]));
  const rows: { y: number; items: Detection[] }[] = [];
  for (const det of [...detections].sort((a, b) => midpoint(a.xyxy)[1] - midpoint(b.xyxy)[1])) {
    const y = midpoint(det.xyxy)[1];
    if (rows.length === 0 || y - rows[rows.length - 1]!.y > rowTolerance) {
      rows.push({ y, items: [] });
    }
    rows[rows.length - 1]!.items.push(det);
  }
  return rows.map((row) => [...row.items].sort((a, b) => midpoint(a.xyxy)[0] - midpoint(b.xyxy)[0]));
}

function readingOrder(detections: Detection[]): Detection[] {
  return detectionRows(detections).flat();
}

// ────────────────────────────── identity readers ──────────────────────────────

function portraitTemplateFrame(rgb: ImageData, box: Box, tallNative: boolean): ImageData {
  const [x0, y0, x1, y1] = box;
  const width = x1 - x0;
  return tallNative
    ? cut(rgb, x0 - 0.14 * width, y0 - 0.06 * width, x1, y1 + 0.03 * width)
    : cut(rgb, x0, y0, x1, y0 + width);
}

export async function readOperatorIdentity(
  cv: Cv, rgb: ImageData, card: CardItem, layout: string, config: Config, references?: IdentityReferences,
): Promise<void> {
  const [x0, y0, x1, y1] = card.bbox;
  if (!card.operator_id) {
    let identity: { id: string; name: string } | null = null;
    let candidates: CvCandidate[] = [];
    const tallNative = layout === 'game_report' && tallNativeCard(card.bbox);
    const scope = card.portraitOrder;
    if (tallNative && !scope) {
      const tSift = now();
      // SIFT keypoint matching on the full card crop runs first (Python order);
      // fall through to the template paths only when it finds nothing. The cheap
      // top-square crop shortlists the SIFT candidate rows.
      const coarse = cut(rgb, x0, y0, x1, y0 + (x1 - x0));
      const sift = await matchTallOperatorKeypoints(
        cv, cut(rgb, x0, y0, x1, y1), config.operator_score, config.operator_margin, coarse, references,
      );
      logTiming('identity.card.sift', tSift, { bbox: card.bbox.join(','), id: sift.top?.id ?? '-' });
      identity = sift.top; candidates = sift.candidates;
    }
    const usedTemplates = identity === null;
    const tTemplates = now();
    if (identity === null && card.portrait) {
      const frame = portraitTemplateFrame(rgb, card.bbox, tallNative);
      const crop = cropRgba(rgb, card.portrait);
      const width = x1 - x0;
      let adjusted: ImageData | undefined;
      if (card.portraitHints && card.portraitHints.length >= 2 && !scope) {
        // Verify the embedding shortlist first so confident template hits skip the
        // full 503-row descriptor/native-face scans. Rejections fall through unchanged.
        const hintMatch = await matchPortrait(
          cv, crop, config.operator_score, config.operator_margin, frame, tallNative, undefined, card.portraitHints,
        );
        if (shouldAcceptHintPortrait(hintMatch, config.operator_score, config.operator_margin)) {
          identity = hintMatch.top; candidates = hintMatch.candidates;
        } else if (tallNative) {
          adjusted = cut(rgb, x0 - 0.08 * width, y0 + 0.08 * width, x1 + 0.035 * width, y1 + 0.03 * width);
          const hintRetry = await matchTallOperator(
            cv, adjusted, config.operator_score, config.operator_margin, new Set(card.portraitHints),
          );
          if (shouldAcceptHintPortrait(hintRetry, config.operator_score, config.operator_margin)) {
            identity = hintRetry.top; candidates = hintRetry.candidates;
          }
        }
      }
      if (identity === null) {
        const r = await matchPortrait(cv, crop, config.operator_score, config.operator_margin,
          frame, tallNative, references?.heads, scope, card.portraitHints);
        identity = r.top; candidates = r.candidates;
        if (identity === null && tallNative) {
          // A tall card can shift the face within the reconstructed frame.
          // Re-anchor the native search below the top edge for unresolved faces.
          adjusted ??= cut(rgb, x0 - 0.08 * width, y0 + 0.08 * width, x1 + 0.035 * width, y1 + 0.03 * width);
          const keys = new Set(scope?.slice(0, 24) ?? await rankNativeFaces(cv, adjusted, 48));
          for (const candidate of candidates) keys.add(candidate.id);
          for (const hint of card.portraitHints ?? []) keys.add(hint);
          const retry = await matchTallOperator(cv, adjusted, config.operator_score, config.operator_margin, keys);
          if (retry.top) {
            identity = retry.top;
            candidates = retry.candidates;
          }
        }
      }
    } else if (identity === null && tallNative && !scope) {
      const r = await matchTallOperator(cv, cut(rgb, x0, y0, x1, y1), config.operator_score, config.operator_margin);
      identity = r.top; candidates = r.candidates;
    }
    if (usedTemplates) logTiming('identity.card.templates', tTemplates, { bbox: card.bbox.join(','), id: identity?.id ?? '-' });
    if (identity === null && !card.portrait && !scope) {
      const portrait = cut(rgb, x0, y0, x1, y0 + x1 - x0);
      const r = await matchOperator(cv, portrait, config.operator_score, config.operator_margin);
      identity = r.top; candidates = r.candidates;
    }
    card.operator_id = identity ? identity.id : null;
    card.operator_name = identity ? identity.name : null;
    card.operator_candidates = candidates;
  }
  await readOperatorFields(cv, rgb, card, layout, config);
}

async function readOperatorFields(cv: Cv, rgb: ImageData, card: CardItem, layout: string, config: Config): Promise<void> {
  const [state, stateEvidence] = readCardState(cv, rgb, card.bbox, layout);
  card.state = state;
  card.state_evidence = stateEvidence;
  card.tier = readCardTier(cv, rgb, card.bbox, stateEvidence?.dark_coverage !== undefined);
  card.level = null;
  if (layout === 'web_report') {
    const [level, score] = await readWebCardLevel(cv, rgb, card.bbox, config);
    card.level = level;
    const highTier = card.operator_id !== null && highTierLevelIds().has(card.operator_id);
    if ((level === 1 || level === 60) && ((card.tier === 5 || card.tier === 6) || highTier)) {
      card.state_evidence = { source: 'web_level', level, score, frame_state: card.state };
      card.state = level === 60 ? 'golden' : 'normal';
    }
  }
}

export async function readEquipmentIdentity(
  cv: Cv, rgb: ImageData, item: EquipmentItem, config: Config, inSlot: boolean,
): Promise<void> {
  const [x0, y0, x1, y1] = item.bbox;
  const icon = cut(rgb, x0, y0, x1, y1);
  const side = Math.min(icon.width, icon.height);
  const padding = side * 0.08;
  const expanded = cut(rgb, x0 - padding, y0 - padding, x1 + padding, y1 + padding);
  let tile = equipmentTile(cv, expanded);
  const th = tile.height;
  const tw = tile.width;
  if (
    tile === expanded ||
    !(0.74 * side <= Math.min(th, tw) && Math.max(th, tw) <= 1.16 * side && Math.max(th, tw) <= 1.14 * Math.min(th, tw))
  ) {
    tile = equipmentTile(cv, icon);
  }
  const [grade, gradeEvidence] = equipmentGrade(cv, tile);
  item.grade = grade;
  item.grade_evidence = gradeEvidence ? { ...gradeEvidence } : null;
  const result = await matchEquipment(cv, icon, config.equipment_score, config.equipment_margin, { tile, grade });
  let candidates = result.candidates;
  // Empty slots can show a portrait or a NO INFO placeholder in the crop.
  if (inSlot && side >= 40 && tile === icon && result.top === null && grade === null) {
    item.occupied = false;
    candidates = [];
  }
  item.equipment_id = result.top ? result.top.id : null;
  item.equipment_name = result.top ? result.top.name : null;
  item.equipment_candidates = candidates;
}

// ────────────────────────────── card state ──────────────────────────────

function readNativeSideBadge(
  cv: Cv, rgb: ImageData, x: number, y: number, side: number,
): ['golden' | 'normal' | null, Record<string, unknown> | null] {
  // Native report cards have a dark capsule centered slightly outside the
  // left edge of the art. Sample its emblem above the level number.
  const badge = cut(rgb, x - side * 0.15, y + side * 0.44, x + side * 0.08, y + side * 0.70);
  if (Math.min(badge.width, badge.height) < 10) return [null, null];
  const { h: hue, s: sat, v: val } = hsvPlanes(cv, badge);
  let gold = 0;
  let neutral = 0;
  let dark = 0;
  let bright = 0;
  for (let i = 0; i < val.length; i++) {
    const value = val[i]!;
    if (value <= 55) dark++;
    if (value >= 65 && sat[i]! <= 75) neutral++;
    if (value < 140) continue;
    bright++;
    if (hue[i]! >= 12 && hue[i]! <= 38 && sat[i]! >= 35) gold++;
  }
  const count = val.length;
  const evidence = {
    source: 'native_badge', gold_coverage: round3(gold / count),
    neutral_coverage: round3(neutral / count), dark_coverage: round3(dark / count),
  };
  if (dark >= 0.3 * count && gold >= 0.12 * count && gold >= 0.65 * bright) return ['golden', evidence];
  if (dark >= 0.53 * count && gold <= 0.025 * count && neutral >= 0.07 * count && bright <= 0.17 * count) {
    return ['normal', evidence];
  }
  return [null, evidence];
}

function readNativeCardState(
  cv: Cv, rgb: ImageData, x: number, y: number, side: number,
): ['golden' | 'normal' | null, { source: string; gold_coverage: number } | null] {
  const badge = cut(rgb, x + side * 0.04, y + side * 0.3, x + side * 0.24, y + side * 0.53);
  if (Math.min(badge.width, badge.height) < 10) return [null, null];
  const { h: hue, s: sat, v: val } = hsvPlanes(cv, badge);
  const n = badge.width * badge.height;
  let goldCount = 0;
  let brightCount = 0;
  for (let i = 0; i < n; i++) {
    if (hue[i]! >= 12 && hue[i]! <= 38 && sat[i]! >= 35 && val[i]! >= 155) goldCount += 1;
    if (val[i]! >= 165) brightCount += 1;
  }
  const coverage = goldCount / n;
  const brightCoverage = brightCount / n;
  let state: 'golden' | 'normal' | null;
  if (coverage >= 0.09 && coverage >= 0.45 * brightCoverage) state = 'golden';
  else if (coverage <= 0.035 && brightCoverage < 0.1) state = 'normal';
  else state = null;
  return [state, { source: 'native_badge', gold_coverage: round3(coverage) }];
}

function readCardState(
  cv: Cv, rgb: ImageData, box: Box, layout: string,
): ['golden' | 'normal' | null, Record<string, unknown> | null] {
  const x0 = box[0];
  const y0 = box[1];
  const x1 = box[2];
  const side = x1 - x0;
  if (layout === 'game_report') {
    const sideBadge = readNativeSideBadge(cv, rgb, x0, y0, side);
    if (sideBadge[0] !== null) return sideBadge;
    const [state, evidence] = readNativeCardState(cv, rgb, x0, y0, side);
    if (state === null) {
      const [shifted, shiftedEvidence] = readNativeCardState(cv, rgb, x0 - side * 0.1, y0, side);
      if (shifted !== null) return [shifted, shiftedEvidence];
    }
    return [state, evidence];
  }
  if (layout !== 'web_report') return [null, null];
  const patch = cut(rgb, x0 - side * 0.07, y0 - side * 0.06, x1 + side * 0.07, y0 + side * 1.1);
  if (Math.min(patch.width, patch.height) < 24) return [null, null];
  const { h: hue, s: sat, v: val } = hsvPlanes(cv, patch);
  const height = patch.height;
  const width = patch.width;
  const gold = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    gold[i] = hue[i]! >= 13 && hue[i]! <= 34 && sat[i]! >= 65 && val[i]! >= 155 ? 1 : 0;
  }
  const top = rowMeanMax(gold, width, height, 0, pyRound(height * 0.16), pyRound(width * 0.37), pyRound(width * 0.94));
  const bottom = rowMeanMax(gold, width, height, pyRound(height * 0.78), height, pyRound(width * 0.14), pyRound(width * 0.94));
  const right = colMeanMax(gold, width, height, pyRound(height * 0.27), pyRound(height * 0.89), pyRound(width * 0.83), width);
  const support = [top, bottom, right].sort((a, b) => a - b)[1]!;
  const state: 'golden' | 'normal' | null = support >= 0.62 ? 'golden' : support < 0.3 ? 'normal' : null;
  return [state, { source: 'gold_frame', gold_frame_support: round3(support) }];
}

/** max over rows of the row-mean of `mask[y0:y1, x0:x1]`. */
function rowMeanMax(mask: Uint8Array, width: number, height: number, y0: number, y1: number, x0: number, x1: number): number {
  let best = 0;
  const xs = Math.max(0, x0);
  const xe = Math.min(width, x1);
  const ys = Math.max(0, y0);
  const ye = Math.min(height, y1);
  if (xe <= xs) return best;
  for (let y = ys; y < ye; y++) {
    let sum = 0;
    for (let x = xs; x < xe; x++) sum += mask[y * width + x]!;
    best = Math.max(best, sum / (xe - xs));
  }
  return best;
}

/** max over columns of the column-mean of `mask[y0:y1, x0:x1]`. */
function colMeanMax(mask: Uint8Array, width: number, height: number, y0: number, y1: number, x0: number, x1: number): number {
  let best = 0;
  const ys = Math.max(0, y0);
  const ye = Math.min(height, y1);
  const xs = Math.max(0, x0);
  const xe = Math.min(width, x1);
  if (ye <= ys) return best;
  for (let x = xs; x < xe; x++) {
    let sum = 0;
    for (let y = ys; y < ye; y++) sum += mask[y * width + x]!;
    best = Math.max(best, sum / (ye - ys));
  }
  return best;
}

// ────────────────────────────── roster recovery / multi-player / layout ──────────────────────────────

async function recoverRosterCards(
  cv: Cv, rgb: ImageData, cards: Detection[], candidates: Detection[], config: Config,
): Promise<Map<Detection, Partial<CardItem>>> {
  const rows = detectionRows(cards).filter((row) => row.length >= 2);
  const recovered = new Map<Detection, Partial<CardItem>>();
  for (const card of candidates) {
    const [x0, y0, x1, y1] = card.xyxy;
    const width = x1 - x0;
    const height = y1 - y0;
    const [x, y] = midpoint(card.xyxy);
    const pool = [...cards, ...recovered.keys()];
    if (pool.some((item) => iou(card.xyxy, item.xyxy) > 0.18)) continue;
    for (const row of rows) {
      const centers = row.map((d) => midpoint(d.xyxy));
      const pitches: number[] = [];
      for (let i = 0; i < centers.length - 1; i++) pitches.push(centers[i + 1]![0] - centers[i]![0]);
      const pitch = median(pitches);
      const rowWidth = median(row.map((d) => d.xyxy[2] - d.xyxy[0]));
      const rowHeight = median(row.map((d) => d.xyxy[3] - d.xyxy[1]));
      const minDx = Math.min(...centers.map((c) => Math.abs(x - c[0])));
      const medianCy = median(centers.map((c) => c[1]));
      if (
        !(0.68 * rowWidth <= width && width <= 1.3 * rowWidth &&
          0.8 * rowHeight <= height && height <= 1.24 * rowHeight &&
          Math.abs(y - medianCy) <= 0.18 * rowHeight &&
          0.75 * pitch <= minDx && minDx <= 1.25 * pitch)
      ) {
        continue;
      }
      const r = await matchTallOperator(cv, cut(rgb, x0, y0, x1, y1), config.operator_score, config.operator_margin);
      if (r.top) {
        recovered.set(card, {
          operator_id: r.top.id,
          operator_name: r.top.name,
          operator_candidates: r.candidates,
        });
      }
      break;
    }
  }
  return recovered;
}

function hasBattleTierBadges(cv: Cv, rgb: ImageData, row: Detection[]): boolean {
  let count = 0;
  for (const d of row) if (readRoman(cv, rgb, d.xyxy) !== null) count += 1;
  return count >= 2;
}

function reportLayout(
  cv: Cv, rgb: ImageData, cards: Detection[], covenants: Detection[], equipment: Detection[], scene: string,
  spriteCount = 0,
): CvScene {
  const height = rgb.height;
  const width = rgb.width;
  if (scene === 'battle') return 'battle';
  if (cards.length === 0) {
    if (scene === 'auto' && spriteCount > 0 && (equipment.length === 0 || (spriteCount >= 2 && equipment.length <= 4))) return 'battle';
    if (covenants.length === 0) return 'report';
    if (scene === 'auto' && width >= height * 1.22 && detectionRows(covenants).length === 1) {
      const center = median(covenants.map((c) => midpoint(c.xyxy)[1]));
      if (center < 0.42 * height || hasBattleTierBadges(cv, rgb, covenants)) return 'battle';
    }
    const end = Math.max(...covenants.map((c) => c.xyxy[3]));
    return equipment.some((item) => item.xyxy[1] > end) ? 'game_report' : 'report';
  }
  if (covenants.length) {
    const native = Math.min(...covenants.map((c) => c.xyxy[1])) > Math.min(...cards.map((c) => c.xyxy[1]));
    return native ? 'game_report' : 'web_report';
  }
  // In a cropped roster, elongated native cards and the gold badge are visible.
  if (cards.some((card) => readCardState(cv, rgb, card.xyxy, 'web_report')[0] === 'golden')) return 'web_report';
  if (median(cards.map((c) => (c.xyxy[3] - c.xyxy[1]) / (c.xyxy[2] - c.xyxy[0]))) > 1.12) return 'game_report';
  if (cards.some((card) => readCardState(cv, rgb, card.xyxy, 'game_report')[0] === 'golden')) return 'game_report';
  return 'web_report';
}

// ────────────────────────────── covenant refinement ──────────────────────────────

function linkCovenantText(icons: Detection[], detections: Detection[]): Map<Detection, CovenantText> {
  const links: { icon: Detection; mark: Detection; role: keyof CovenantText; cost: number }[] = [];
  for (const mark of detections) {
    const role = mark.kind;
    if (role !== 'covenant_level' && role !== 'covenant_stacks') continue;
    const [x, y] = midpoint(mark.xyxy);
    const [min, max, target] = role === 'covenant_level' ? [-0.24, 0.27, 0.04] : [0.55, 1.55, 1];
    for (const icon of icons) {
      const refBox = unclippedTopBox(icon.xyxy);
      const diameter = refBox[3] - refBox[1];
      const dx = Math.abs(x - midpoint(refBox)[0]) / diameter;
      const dy = (y - refBox[1]) / diameter;
      if (dx <= 0.4 && dy >= min && dy <= max) {
        links.push({ icon, mark, role, cost: 2 * dx + Math.abs(dy - target) - 0.08 * mark.score });
      }
    }
  }
  const result = new Map<Detection, CovenantText>();
  const used = new Set<Detection>();
  for (const { icon, mark, role } of links.sort((a, b) => a.cost - b.cost)) {
    const text = result.get(icon) ?? {};
    if (text[role] || used.has(mark)) continue;
    text[role] = mark;
    result.set(icon, text);
    used.add(mark);
  }
  return result;
}

function refineCovenant(cv: Cv, rgb: ImageData, candidate: Detection, row: Detection[]): Detection {
  const diameter = Math.min(candidate.xyxy[2] - candidate.xyxy[0], candidate.xyxy[3] - candidate.xyxy[1]);
  const peers = row.filter((other) => other !== candidate).map((d) => d.xyxy[3] - d.xyxy[1]);
  if (peers.length === 0 || diameter < 1.35 * median(peers)) return candidate;
  const scale = median(peers);
  const crop = cut(rgb, candidate.xyxy[0], candidate.xyxy[1], candidate.xyxy[2], candidate.xyxy[3]);
  if (Math.min(crop.width, crop.height) < 20) return candidate;

  const gray = grayMat(cv, crop);
  const blurred = new (ext(cv).Mat)();
  const circles = new (ext(cv).Mat)();
  try {
    ext(cv).medianBlur(gray, blurred, 5);
    ext(cv).HoughCircles(
      blurred, circles, konst<number>(cv, 'HOUGH_GRADIENT'), 1, scale * 0.45,
      100, 30, pyRound(scale * 0.38), pyRound(scale * 0.61),
    );
    const circles32 = circles.data32F;
    if (!circles32 || circles32.length < 3) return candidate;
    const cx = circles32[0]!;
    const cy = circles32[1]!;
    const radius = circles32[2]!;
    const left = pyRound(candidate.xyxy[0]);
    const top = pyRound(candidate.xyxy[1]);
    return {
      ...candidate,
      xyxy: [left + cx - radius, top + cy - radius, left + cx + radius, top + cy + radius],
    };
  } finally {
    deleteQuietly(circles);
    deleteQuietly(blurred);
    deleteQuietly(gray);
  }
}

async function reportCovenants(
  cv: Cv, rgb: ImageData, candidates: Detection[], layout: CvScene, config: Config,
  text: ReadonlyMap<Detection, CovenantText>,
): Promise<[Detection, CovenantFields][]> {
  let rows = detectionRows(candidates);
  if (layout === 'battle' && rows.length) {
    const hudRows = rows.filter((row) => hasBattleTierBadges(cv, rgb, row));
    let eligible = hudRows;
    if (hudRows.length === 0) eligible = rows.filter((row) => midpoint(row[0]!.xyxy)[1] < 0.55 * rgb.height);
    if (eligible.length) {
      let best = eligible[0]!;
      let bestKey: [number, number] = [best.length, best.reduce((a, d) => a + d.score, 0)];
      for (const row of eligible.slice(1)) {
        const key: [number, number] = [row.length, row.reduce((a, d) => a + d.score, 0)];
        if (key[0] > bestKey[0] || (key[0] === bestKey[0] && key[1] > bestKey[1])) {
          best = row; bestKey = key;
        }
      }
      rows = [best];
    } else {
      rows = [];
    }
  }
  const accepted: [Detection, CovenantFields][] = [];
  for (const row of rows) {
    const pairs: [Detection, CovenantFields][] = [];
    for (const d of row) {
      const tField = now();
      let refined = refineCovenant(cv, rgb, d, row);
      let fields = await covenantFields(cv, rgb, refined, layout, config, text.get(d));
      if (refined !== d && fields.id === null) {
        fields = await covenantFields(cv, rgb, d, layout, config, text.get(d));
        refined = d;
      }
      logTiming('covenant.field', tField, { id: fields.id ?? '-', score: fields.icon_candidates[0]?.score ?? 0 });
      // A scrolling HUD can clip its last icon well inside a letterboxed frame.
      const [x0, y0, x1, y1] = refined.xyxy;
      if (layout === 'battle' && fields.id === null && x1 - x0 < (y1 - y0) * 0.75) continue;
      pairs.push([refined, fields]);
    }
    if (pairs.some(([, fields]) => fields.id !== null)) accepted.push(...pairs);
  }
  return dedupCovenantResults(accepted);
}

// ────────────────────────────── supplement_slots ──────────────────────────────

async function supplementSlots(
  bitmap: ImageBitmap, image: { width: number; height: number }, cards: Detection[], cardData: CardItem[], layout: CvScene, config: Config,
): Promise<void> {
  if (
    cards.length === 0 ||
    (layout !== 'web_report' && layout !== 'game_report') ||
    cardData.every((c) => c.slots.length === 2)
  ) {
    return;
  }
  const fullConf = config.detection_conf !== null ? config.detection_conf : 0.3;
  const confidence = config.slot_conf !== null ? config.slot_conf : fullConf;
  const widths = cards.map((card) => card.xyxy[2] - card.xyxy[0]);
  const margin = median(widths) * 0.14;
  const left = Math.max(0, pyRound(Math.min(...cards.map((c) => c.xyxy[0])) - margin));
  const top = Math.max(0, pyRound(Math.min(...cards.map((c) => c.xyxy[1])) - margin));
  const right = Math.min(image.width, pyRound(Math.max(...cards.map((c) => c.xyxy[2])) + margin));
  const bottom = Math.min(
    image.height,
    pyRound(Math.max(...cards.map((c, i) => Math.max(c.xyxy[3], c.xyxy[1] + 1.55 * widths[i]!))) + margin),
  );
  if (Math.min(right - left, bottom - top) < 16) return;

  // Crop the roster region out of the full bitmap, detect on it, add the offset.
  const cropped = await createImageBitmap(await cropBitmapToData(bitmap, left, top, right, bottom));
  let detections: Detection[] = [];
  try {
    const options: DetectOptions = {
      scene: config.scene,
      conf: confidence,
      source: 'yolo_crop',
      offset: [left, top],
    };
    if (config.imgsz !== null) options.imgsz = config.imgsz;
    const raw = await detect(cropped, options);
    detections = raw
      // Python also allows `equip_empty`; the browser detector only emits `equip`.
      .filter((d) => d.kind === 'equip')
      .map((d) => ({ kind: d.kind as Kind, xyxy: d.box, score: d.score, source: d.source as Source }));
  } finally {
    cropped.close();
  }
  const { cardData: proposed } = attachSlots(cards, detections, [], layout);
  cardData.forEach((current, i) => {
    const candidate = proposed[i];
    if (!candidate) return;
    const seen = new Set(current.slots.map((slot) => slot.slot_index));
    for (const s of candidate.slots) if (!seen.has(s.slot_index)) current.slots.push(s);
    current.slots.sort((a, b) => (a.slot_index ?? 0) - (b.slot_index ?? 0));
  });
}

/** Copy a rectangular region of a bitmap into a new ImageBitmap source (ImageData). */
async function cropBitmapToData(
  bitmap: ImageBitmap, left: number, top: number, right: number, bottom: number,
): Promise<ImageData> {
  const w = right - left;
  const h = bottom - top;
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('OffscreenCanvas 2D unavailable');
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(left, top, w, h);
}

// ────────────────────────────── recognize ──────────────────────────────

async function drawBitmap(bitmap: ImageBitmap): Promise<{ rgb: ImageData; width: number; height: number }> {
  const width = bitmap.width;
  const height = bitmap.height;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('OffscreenCanvas 2D unavailable');
  ctx.drawImage(bitmap, 0, 0);
  const rgb = ctx.getImageData(0, 0, width, height);
  return { rgb, width, height };
}

/** Convert detector output to the local `Detection` (box ↔ xyxy, source). */
function toDetections(raw: readonly { kind: DetectionKind; box: Box; score: number; source: string }[]): Detection[] {
  return raw.map(d => ({ kind: d.kind, xyxy: d.box, score: d.score, source: d.source as Source }));
}

function resolveConfig(config: Partial<Config> | undefined): Config {
  if (!config) return { ...DEFAULT_CONFIG };
  return { ...DEFAULT_CONFIG, ...config };
}

/**
 * `recognize(image, config)` — draw, detect, then run the report/HUD pipeline.
 * Throws `UnsupportedScreenshot` for multi-player panels and empty results.
 */
async function loadIdentityReferences(cv: Cv, nativeReport: boolean): Promise<IdentityReferences> {
  const [heads, sift] = await Promise.all([
    loadHeadDescriptors(cv).catch(() => undefined),
    nativeReport && siftAvailable(cv) ? loadSharedSiftBank()?.catch(() => undefined) : undefined,
  ]);
  return { heads, sift };
}

/** Prime the caches used by the first import without running inference. */
export async function prewarmRecognition(canPreparePortraits: () => boolean): Promise<void> {
  const start = now();
  const cvReady = loadOpenCv();
  const detectorReady = loadDetector();
  const [detector, cv] = await Promise.allSettled([
    detectorReady,
    cvReady,
    digitBank(),
    cvReady.then(iconTemplateMats),
    detectorReady.then(() => {
      // Warm the shared embedding model + portrait gallery instead of the rare
      // 503-row template descriptor bank (which now loads lazily on miss).
      if (canPreparePortraits()) return prewarmPortraitVectors();
    }),
  ]);
  if (detector.status === 'rejected') throw detector.reason;
  if (cv.status === 'rejected') throw cv.reason;
  logTiming('recognize.prewarm', start);
}

export async function recognize(bitmap: ImageBitmap, config?: Partial<Config>): Promise<CvResponse> {
  const tTotal = now();
  const cfg = resolveConfig(config);
  // Covenant templates and digit OCR are lazily built on the first covenant
  // field. Warm both while detect runs so that first field is not the ~0.9s
  // template-build spike.
  void digitBank().catch(() => {});
  const tDraw = now();
  const { rgb, width, height } = await drawBitmap(bitmap);
  logTiming('recognize.drawBitmap', tDraw, { width, height });
  console.info('[cv] bitmap', width, height);

  const tCv = now();
  const cvReady = loadOpenCv().then((cv) => {
    logTiming('recognize.loadOpenCv', tCv);
    void iconTemplateMats(cv).catch(() => {});
    return cv;
  });

  const detectOptions: DetectOptions = { scene: cfg.scene };
  if (cfg.detection_conf !== null) detectOptions.conf = cfg.detection_conf;
  if (cfg.imgsz !== null) detectOptions.imgsz = cfg.imgsz;
  const tDetect = now();
  // ORT detection and OpenCV initialization use independent runtimes.
  const detection = cfg.portrait_matcher !== 'default'
    ? detectWithPortraitFeatures(bitmap, detectOptions).then(({ detections, features }) => ({
      raw: detections, portraitModel: true, features,
    }))
    : Promise.all([detect(bitmap, detectOptions), usesPortraitDetector()]).then(([raw, portraitModel]) => ({
      raw, portraitModel, features: undefined,
    }));
  const detected = detection.then(({ raw, portraitModel, features }) => {
    logTiming('recognize.detect', tDetect, { detections: raw.length, portrait: portraitModel });
    return { raw, portraitModel, features };
  });
  const [cv, { raw, portraitModel, features }] = await Promise.all([cvReady, detected]);
  const detections = toDetections(raw);
  console.info('[cv] detect', detections.length);

  const covenants = readingOrder(dedupCovenantBoxes(
    detections.filter(d => d.kind === 'covenant' && !isClippedCovenant(d.xyxy, rgb)),
  ));
  const text = linkCovenantText(covenants, detections);
  const confidence = cfg.detection_conf !== null ? cfg.detection_conf : DEFAULT_DETECTION_CONF;
  const portraits = readingOrder(detections.filter(d => d.kind === 'portrait'));
  let cards = portraitModel ? portraits : readingOrder(detections.filter((d) => d.kind === 'card' && d.score >= confidence));
  let equipment = readingOrder(detections.filter((d) => d.kind === 'equip' || d.kind === 'equip_empty'));
  const sprites = detections.filter((d) => d.kind === 'sprite');

  const multiRows = extractMultiplayerRows(cards, covenants);
  if (multiRows.length >= 2) {
    const multiLayout: CvScene = 'report';
    const allRowCovenants = multiRows.flatMap((row) => row.covenants);
    const tCov = now();
    const multiCovResults = await reportCovenants(cv, rgb, allRowCovenants, multiLayout, cfg, text);
    logTiming('recognize.covenants', tCov, { count: multiCovResults.length, layout: multiLayout, teams: multiRows.length });
    const covByDetection = new Map<Detection, CvCovenant>();
    for (const [det, fields] of multiCovResults) {
      covByDetection.set(det, fields as unknown as CvCovenant);
    }
    const teamCards: CardItem[][] = multiRows.map((row) =>
      row.cards.map((det) => ({
        ...evidence(det),
        operator_id: null,
        slots: [],
        state: null,
        state_evidence: null,
        detected_equipment_count: 0,
        portrait: det.xyxy,
      } as unknown as CardItem)),
    );
    const allCards = teamCards.flat();
    const tIdentity = now();
    await readReportIdentities(cv, rgb, allCards, [], multiLayout, cfg, portraitModel, features);
    logTiming('recognize.identity', tIdentity, { cards: allCards.length, teams: multiRows.length });
    const teams: CvTeam[] = multiRows.map((row, idx) => ({
      index: row.index,
      covenants: row.covenants
        .map((det) => covByDetection.get(det))
        .filter((item): item is CvCovenant => item !== undefined),
      cards: teamCards[idx]!.map(
        ({ portrait: _portrait, portraitOrder: _portraitOrder, portraitHints: _portraitHints, ...card }) =>
          card as unknown as CvCard,
      ),
    }));
    logTiming('recognize.total', tTotal, { scene: multiLayout, width, height, teams: teams.length });
    return {
      schema_version: 1,
      scene: multiLayout,
      image_size: [width, height],
      covenants: teams[0]?.covenants ?? [],
      cards: teams[0]?.cards ?? [],
      inventory: [],
      unassigned_equipment: [],
      teams,
    };
  }

  const tLayout = now();
  let layout = reportLayout(cv, rgb, cards, covenants, equipment, cfg.scene, sprites.length);
  const startBattleSprites = (): Promise<CvCard[] | null> => (async () => {
    let spriteInputs = sprites;
    // Keep the primary 960px pass for covenants/equipment, then run a 768px
    // rectangular sprite pass on widescreen battles to recover occluded units.
    if (portraitModel && width >= height * 1.4 && height >= 240 && cfg.imgsz === null) {
      try {
        const passOpts: DetectOptions = { scene: 'battle', imgsz: WIDE_SPRITE_INPUT, rect: true };
        if (cfg.detection_conf !== null) passOpts.conf = cfg.detection_conf;
        const refined = toDetections(await detect(bitmap, passOpts)).filter((d) => d.kind === 'sprite');
        if (refined.length > 0) {
          const supplemental = sprites.filter(
            (s) => s.score >= 0.50 && refined.every((r) => iou(s.xyxy, r.xyxy) < 0.30),
          );
          spriteInputs = supplemental.length > 0 ? [...refined, ...supplemental] : refined;
        }
      } catch (error) {
        console.warn('[cv] wide battle sprite pass failed, reusing primary detections', error);
      }
    }
    return matchBattleSprites(rgb, spriteInputs);
  })().catch((error) => {
    console.warn('[cv] battle sprite matching failed', error);
    return null;
  });
  let battleSpritesPromise: Promise<CvCard[] | null> | undefined = layout === 'battle'
    ? startBattleSprites()
    : undefined;
  // Allocate the matching workers early only when equipment or web-report level
  // OCR already guarantees enough work for the pool. Head descriptors are built
  // lazily after `matchPortraitVectors` only if an unresolved card lacks hints.
  if (shouldWarmIdentityPool(layout, cards.length, equipment.length, MIN_PARALLEL_TASKS)) {
    void getIdentityPool().warm().catch(() => {});
  }
  logTiming('recognize.layout', tLayout, { layout, cards: cards.length, equipment: equipment.length });
  console.info('[cv] layout', layout, 'cards', cards.length, 'equipment', equipment.length);
  const tCov = now();
  const maxCardBottom = layout === 'web_report' && cards.length > 0
    ? Math.max(...cards.map((c) => c.xyxy[3]))
    : Infinity;
  const layoutCovenants = Number.isFinite(maxCardBottom)
    ? covenants.filter((c) => midpoint(c.xyxy)[1] <= maxCardBottom)
    : covenants;
  let covenantResults = await reportCovenants(cv, rgb, layoutCovenants, layout, cfg, text);
  logTiming('recognize.covenants', tCov, { count: covenantResults.length, layout });
  console.info('[cv] covenants', covenantResults.length);
  let confirmedCovenants = covenantResults.map(([d]) => d);
  if (layout !== 'battle' && confirmedCovenants.length < covenants.length) {
    layout = reportLayout(cv, rgb, cards, confirmedCovenants, equipment, cfg.scene, sprites.length);
    if (layout === 'battle') {
      battleSpritesPromise ??= startBattleSprites();
      const tCov2 = now();
      covenantResults = await reportCovenants(cv, rgb, confirmedCovenants, layout, cfg, text);
      logTiming('recognize.covenants.second', tCov2, { count: covenantResults.length, layout });
      confirmedCovenants = covenantResults.map(([d]) => d);
    }
  }
  if (layout === 'battle') {
    const battleCards = (await (battleSpritesPromise ?? startBattleSprites())) ?? [];
    if (battleCards.length === 0 && covenantResults.length === 0) {
      throw new UnsupportedScreenshot('未识别到可导出的盟约或干员。请上传带有盟约或干员的单人截图。');
    }
    logTiming('recognize.total', tTotal, { scene: layout, width, height });
    return {
      schema_version: 1,
      scene: layout,
      image_size: [width, height],
      covenants: covenantResults.map(([, fields]) => fields as unknown as CvCovenant),
      cards: battleCards,
      inventory: [],
      unassigned_equipment: [],
    };
  }
  const framed = portraitModel && cards.length ? cardFrames(portraits, equipment, layout) : null;
  if (framed) cards = framed.cards;
  if (cards.length === 0 && covenantResults.length === 0) {
    throw new UnsupportedScreenshot('未识别到可导出的盟约或干员。请上传带有盟约或干员的单人截图。');
  }

  let recovered = new Map<Detection, Partial<CardItem>>();
  if (!portraitModel && layout === 'game_report') {
    const tRecover = now();
    const weakCards = detections.filter((d) => d.kind === 'card' && d.score < confidence);
    recovered = await recoverRosterCards(cv, rgb, cards, weakCards, cfg);
    logTiming('recognize.recoverRoster', tRecover, { candidates: weakCards.length, recovered: recovered.size });
    if (recovered.size) cards = readingOrder([...cards, ...recovered.keys()]);
  }

  const { cardData, inventory } = attachSlots(cards, equipment, confirmedCovenants, layout, framed?.owners);
  console.info('[cv] slots', cardData.length, inventory.length);
  cards.forEach((detection, i) => {
    const fields = cardData[i];
    const patch = recovered.get(detection);
    if (fields && patch) Object.assign(fields, patch);
    if (fields) fields.portrait = framed?.heads.get(detection);
  });

  console.info('[cv] supplement start');
  const tSupplement = now();
  if (!portraitModel) await supplementSlots(bitmap, { width, height }, cards, cardData, layout, cfg);
  if (!portraitModel) logTiming('recognize.supplementSlots', tSupplement);
  console.info('[cv] supplement done');

  // Identity matching reads from the full-image `rgb` ImageData.
  console.info('[cv] identity start');
  const tIdentity = now();
  await readReportIdentities(cv, rgb, cardData, inventory, layout, cfg, portraitModel, features);
  logTiming('recognize.identity', tIdentity, { cards: cardData.length, inventory: inventory.length });
  console.info('[cv] identity done');

  logTiming('recognize.total', tTotal, { scene: layout, width, height });
  return {
    schema_version: 1,
    scene: layout,
    image_size: [width, height],
    covenants: covenantResults.map(([, fields]) => fields as unknown as CvCovenant),
    cards: cardData.map(({ portrait: _portrait, portraitOrder: _portraitOrder, portraitHints: _portraitHints, ...card }) => card as unknown as CvCard),
    inventory: inventory as unknown as CvEquipmentItem[],
    unassigned_equipment: [],
  };
}

/** `read_report_identities(rgb, cards, inventory, layout, config)`. */
async function readReportIdentities(
  cv: Cv, rgb: ImageData, cards: CardItem[], inventory: EquipmentItem[], layout: CvScene, config: Config,
  portraitModel = false, features?: PortraitFeatureMap,
): Promise<void> {
  const slots = cards.flatMap((card) => card.slots);
  const equipment = [...slots, ...inventory].filter((item) => item.occupied);
  const slotSet = new Set(slots);

  const fullArt = config.portrait_matcher === 'yolo-art';
  // Preserve custom matching thresholds and experimental matchers. The normal
  // identity path still reads tier/state and resolves every unassigned card.
  if (config.portrait_matcher === 'default' &&
      config.operator_score === DEFAULT_CONFIG.operator_score &&
      config.operator_margin === DEFAULT_CONFIG.operator_margin) {
    const start = now();
    try {
      await matchPortraitVectors(rgb, cards);
      logTiming('identity.vectors', start, { accepted: cards.filter(c => c.operator_id).length });
    } catch (error) {
      console.warn('[cv] portrait vectors unavailable, using native matching', error);
    }
  }
  if (features && cards.length) {
    const matcher = await import('./portrait-yolo.ts');
    if (fullArt) {
      for (const card of cards) {
        const start = now();
        if (card.portrait) {
          const result = await matcher.matchYoloPortrait(cv, cropRgba(rgb, card.portrait), card.portrait, features);
          card.operator_id = result.top?.id ?? null;
          card.operator_name = result.top?.name ?? null;
          card.operator_candidates = result.candidates;
        }
        await readOperatorFields(cv, rgb, card, layout, config);
        logTiming('identity.card.yoloArt', start, { id: card.operator_id ?? '-' });
      }
    } else {
      // Send only candidate IDs to the pool. The YOLO feature map stays here.
      await Promise.all(cards.map(async card => {
        card.portraitOrder = card.portrait ? await matcher.rankYoloPortraitKeys(features, card.portrait) : [];
      }));
    }
  }

  const { localCards, poolCards } = partitionReportCards(cards, fullArt, layout);
  const unresolvedCards = poolCards.filter((card) => !card.operator_id);
  let localDone = false;
  const runLocalCards = async (): Promise<void> => {
    if (localDone || localCards.length === 0) {
      localDone = true;
      return;
    }
    const tLocal = now();
    for (const card of localCards) {
      await readOperatorFields(cv, rgb, card, layout, config);
    }
    localDone = true;
    logTiming('identity.localFields', tLocal, { cards: localCards.length });
  };

  const taskCount = poolCards.length + equipment.length;
  if (taskCount >= MIN_PARALLEL_TASKS) {
    const pool = getIdentityPool();
    const references = shouldPreloadHeadDescriptors(layout, Boolean(features), portraitModel, unresolvedCards)
      ? loadIdentityReferences(cv, layout === 'game_report')
      : undefined;
    const tPool = now();
    const [poolRes, localRes] = await Promise.allSettled([
      pool.run({ rgb, cards: poolCards, equipment, slotSet, layout, config, references }),
      runLocalCards(),
    ]);
    if (localRes.status === 'rejected') throw localRes.reason;
    if (poolRes.status === 'fulfilled') {
      const result = poolRes.value;
      // Merge per-index, preserving the serial path's in-place mutation semantics.
      // The worker returns a deep clone whose `slots`/`portrait` predate equipment
      // identity matching; keep the original `slots` (they are the same objects the
      // `equipment` list mutates) so the serial and pooled outputs match exactly.
      for (const { index, card } of result.cards) {
        const target = poolCards[index];
        if (!target || !card) continue;
        const {
          bbox: _bbox, detection_score: _score, slots: _slots, portrait: _portrait, portraitOrder: _portraitOrder, portraitHints: _portraitHints, ...identity
        } = card;
        Object.assign(target, identity);
      }
      for (const { index, item } of result.equipment) {
        const target = equipment[index];
        if (target && item) Object.assign(target, item);
      }
      for (const card of cards) card.detected_equipment_count = card.slots.filter((slot) => slot.occupied).length;
      logTiming('identity.pool', tPool, {
        cards: poolCards.length,
        localCards: localCards.length,
        equipment: equipment.length,
        workers: result.workers,
      });
      return;
    }
    console.warn('[cv:perf] identity.pool failed, falling back to serial', poolRes.reason);
    pool.dispose(); // recycle broken workers so the next call re-warms cleanly
  }

  await runLocalCards();

  // Serial fallback (also the only path for tiny jobs). Packs are loaded here
  // because the pool may not have run.
  const tOperatorPack = now();
  if (unresolvedCards.length) {
    await loadOperatorPack();
    logTiming('identity.operatorPack', tOperatorPack, { cards: unresolvedCards.length });
  }
  const tEquipmentPack = now();
  if (equipment.length) {
    await loadEquipmentPack();
    logTiming('identity.equipmentPack', tEquipmentPack, { equipment: equipment.length });
  }

  for (const card of poolCards) {
    console.info('[cv] card', card.bbox);
    const tCard = now();
    await readOperatorIdentity(cv, rgb, card, layout, config);
    logTiming('identity.card', tCard, { bbox: card.bbox.join(','), id: card.operator_id ?? '-' });
  }
  for (const item of equipment) {
    console.info('[cv] equip', item.bbox);
    const tItem = now();
    await readEquipmentIdentity(cv, rgb, item, config, slotSet.has(item));
    logTiming('identity.equipment', tItem, { bbox: item.bbox.join(','), id: item.equipment_id ?? '-' });
  }
  for (const card of cards) card.detected_equipment_count = card.slots.filter((slot) => slot.occupied).length;
}

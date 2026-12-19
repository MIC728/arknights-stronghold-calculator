/**
 * Browser battle-sprite identifier (Plan B MobileNetV3-Small 192d W8A32 +
 * optional SpatialDirCNN5 W8A32 direction/BG/golden-glow head).
 *
 * Assets live under `/cv/model/` and `/cv/packs/sprites/`. If the sprite ID
 * model or gallery is absent (404), `matchBattleSprites` resolves to `null`
 * so covenant-only battle recognition continues to work without error.
 */
import * as ort from 'onnxruntime-web/wasm';
import type { CvCandidate, CvCard } from '../api/cv.ts';
import { configureOrt } from './detector.ts';
import { int8ToNormalizedFloat32 } from './npy.ts';
import { logTiming, now } from './perf.ts';
import { cvModelUrl, cvPackUrl } from './version.ts';

const CROP_PAD = 0.09; // side = max(bw, bh) * 1.18 (aligned to cv2 tight body boxes)
const CROP_SHIFT_Y = 0.08;
const ID_SIZE = 128;
const DIR_SIZE = 96;
const EMB_DIM = 192;
const DIR_NAMES = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'BG'] as const;
const IMAGENET_MEAN = [0.485, 0.456, 0.406] as const;
const IMAGENET_STD = [0.229, 0.224, 0.225] as const;

const DEDUP_IOU = 0.50;
const DEDUP_IOS = 0.70;
const DEDUP_AREA_RATIO = 1.45;
const MIN_SPRITE_PX = 12;

const BG_OVERRIDE_DEDICATED = 0.55;
const BG_OVERRIDE_FALLBACK = 0.48;
const BG_OVERRIDE_DET = 0.80;
const BG_OVERRIDE_DET_MIN_COS = 0.25;
const BG_OVERRIDE_MIN_ASPECT = 0.65;
export const SPRITE_MIN_COS = 0.35;
export const SPRITE_MIN_MARGIN = 0;
export const SPRITE_MIN_COS_PLUS_MARGIN = 0;
export const SPRITE_GOLD_MIN_SCORE = 0.55;

export function isSpriteMatchAccepted(
  cos1: number,
  margin: number,
  minCos = SPRITE_MIN_COS,
  minMargin = SPRITE_MIN_MARGIN,
  minCosPlusMargin = SPRITE_MIN_COS_PLUS_MARGIN,
): boolean {
  return cos1 >= minCos && margin >= minMargin && (cos1 + margin) >= minCosPlusMargin;
}

export function shouldKeepBgOverride(
  cos1: number,
  detScore: number,
  bw: number,
  bh: number,
  usedDedicatedDir: boolean,
): boolean {
  const bgOverrideCos = usedDedicatedDir ? BG_OVERRIDE_DEDICATED : BG_OVERRIDE_FALLBACK;
  if (cos1 >= bgOverrideCos) return true;
  return detScore >= BG_OVERRIDE_DET
    && cos1 >= BG_OVERRIDE_DET_MIN_COS
    && bh >= Math.max(1, bw) * BG_OVERRIDE_MIN_ASPECT;
}

export interface SpriteBoxInput {
  readonly xyxy: readonly [number, number, number, number];
  readonly score: number;
}

interface SpriteGalleryOp {
  readonly id: string;
  readonly name: string;
}

interface SpriteGalleryIndex {
  readonly version: number;
  readonly dim: number;
  readonly ops: readonly SpriteGalleryOp[];
  /** `[opIndex, poseCode (0=front, 1=back), singlePose (0|1)]` aligned with `vectors.i8`. */
  readonly rows: readonly (readonly [number, number, number])[];
}

interface SpriteAssets {
  readonly idSession: ort.InferenceSession;
  readonly dirSession: ort.InferenceSession | null;
  readonly index: SpriteGalleryIndex;
  /** Row-major L2-normalized float32 `[rows.length, dim]`. */
  readonly vectors: Float32Array;
}

let assetsPromise: Promise<SpriteAssets | null> | null = null;

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

async function fetchOptionalBytes(url: string): Promise<Uint8Array | null> {
  const response = await fetch(url);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`fetch ${url}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function fetchOptionalSession(url: string): Promise<ort.InferenceSession | null> {
  const bytes = await fetchOptionalBytes(url);
  if (!bytes) return null;
  return ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
}

let idPromise: Promise<ort.InferenceSession | null> | undefined;

export function loadIdSession(): Promise<ort.InferenceSession | null> {
  configureOrt();
  return idPromise ??= fetchOptionalSession(cvModelUrl('/cv/model/sprite_id_w8a32.onnx')).catch(error => {
    idPromise = undefined;
    throw error;
  });
}

function loadSpriteAssets(): Promise<SpriteAssets | null> {
  configureOrt();
  if (!assetsPromise) {
    assetsPromise = (async () => {
      const [indexBytes, vectorBytes, idSession, dirSession] = await Promise.all([
        fetchOptionalBytes(cvPackUrl('/cv/packs/sprites/index.json')),
        fetchOptionalBytes(cvPackUrl('/cv/packs/sprites/vectors.i8')),
        loadIdSession(),
        fetchOptionalSession(cvModelUrl('/cv/model/sprite_dir_v62_w8a32.onnx')).catch(() => null),
      ]);
      if (!indexBytes || !vectorBytes || !idSession) return null;
      const index = JSON.parse(new TextDecoder('utf-8').decode(indexBytes)) as SpriteGalleryIndex;
      if (index.version !== 1 || index.dim !== EMB_DIM || !Array.isArray(index.ops) || !Array.isArray(index.rows)) {
        throw new Error('sprite gallery index format mismatch');
      }
      if (vectorBytes.byteLength !== index.rows.length * index.dim) {
        throw new Error(`sprite vectors size mismatch: ${vectorBytes.byteLength} vs ${index.rows.length * index.dim}`);
      }
      const rawI8 = new Int8Array(vectorBytes.buffer, vectorBytes.byteOffset, vectorBytes.byteLength);
      const vectors = int8ToNormalizedFloat32(rawI8, [index.rows.length, index.dim]);
      return { idSession, dirSession, index, vectors };
    })().catch((error) => {
      assetsPromise = null;
      console.warn('[cv] failed to load battle sprite assets', error);
      return null;
    });
  }
  return assetsPromise;
}

export function clearSpriteIdCache(): void {
  assetsPromise = null;
}

function boxArea(b: readonly [number, number, number, number]): number {
  return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
}

function boxInter(a: readonly [number, number, number, number], b: readonly [number, number, number, number]): number {
  return Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
    * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
}

/** Matches `step41_eval_v62.dedup_sprites` (IoU >= 0.50, or large enclosing box IoS >= 0.70). */
export function dedupSprites<T extends SpriteBoxInput>(sprites: readonly T[]): T[] {
  const sorted = [...sprites]
    .filter((item) => (item.xyxy[2] - item.xyxy[0]) >= MIN_SPRITE_PX && (item.xyxy[3] - item.xyxy[1]) >= MIN_SPRITE_PX)
    .sort((a, b) => b.score - a.score);
  const kept: T[] = [];
  for (const item of sorted) {
    const ab = boxArea(item.xyxy);
    let drop = false;
    for (const seen of kept) {
      const inter = boxInter(item.xyxy, seen.xyxy);
      if (inter <= 0) continue;
      const ak = boxArea(seen.xyxy);
      if (inter / Math.max(1e-6, ab + ak - inter) >= DEDUP_IOU) {
        drop = true;
        break;
      }
      if (ab >= ak * DEDUP_AREA_RATIO && inter / Math.max(1e-6, ak) >= DEDUP_IOS) {
        drop = true;
        break;
      }
    }
    if (!drop) kept.push(item);
  }
  return kept;
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Square padded crop matching `plan_b_model.crop_padded` (`BORDER_REPLICATE`,
 * area-average when downsampling, bilinear when upsampling). Writes both
 * original and horizontally flipped NCHW slices for flip-TTA.
 */
export function writeCropPair(
  rgb: ImageData,
  xyxy: readonly [number, number, number, number],
  outSz: number,
  imagenetNorm: boolean,
  origOut: Float32Array,
  flipOut: Float32Array | null,
  batchIdx: number,
  pad = CROP_PAD,
  shiftY = 0,
): void {
  const srcW = rgb.width;
  const srcH = rgb.height;
  const src = rgb.data;
  const maxX = srcW - 1;
  const maxY = srcH - 1;
  const [x1, y1, x2, y2] = xyxy;
  const bw = Math.max(2, x2 - x1);
  const bh = Math.max(2, y2 - y1);
  const baseSide = Math.max(bw, bh);
  const cx = (x1 + x2) * 0.5;
  const cy = (y1 + y2) * 0.5 + shiftY * baseSide;
  const side = baseSide * (1 + 2 * pad);
  const nx1 = Math.round(cx - side * 0.5);
  const ny1 = Math.round(cy - side * 0.5);
  const nx2 = Math.round(cx + side * 0.5);
  const ny2 = Math.round(cy + side * 0.5);
  const pw = Math.max(1, nx2 - nx1);
  const ph = Math.max(1, ny2 - ny1);

  const area = outSz * outSz;
  const base = batchIdx * 3 * area;
  const downsample = pw > outSz || ph > outSz;
  const scaleX = pw / outSz;
  const scaleY = ph / outSz;
  const inv255 = 1 / 255;
  const m0 = imagenetNorm ? IMAGENET_MEAN[0] : 0;
  const m1 = imagenetNorm ? IMAGENET_MEAN[1] : 0;
  const m2 = imagenetNorm ? IMAGENET_MEAN[2] : 0;
  const s0 = imagenetNorm ? 1 / IMAGENET_STD[0] : 1;
  const s1 = imagenetNorm ? 1 / IMAGENET_STD[1] : 1;
  const s2 = imagenetNorm ? 1 / IMAGENET_STD[2] : 1;

  for (let oy = 0; oy < outSz; oy++) {
    const rowOff = oy * outSz;
    for (let ox = 0; ox < outSz; ox++) {
      let r = 0;
      let g = 0;
      let b = 0;
      if (downsample) {
        const sy0 = oy * scaleY;
        const sy1 = (oy + 1) * scaleY;
        const sx0 = ox * scaleX;
        const sx1 = (ox + 1) * scaleX;
        const iy0 = Math.floor(sy0);
        const iy1 = Math.ceil(sy1);
        const ix0 = Math.floor(sx0);
        const ix1 = Math.ceil(sx1);
        let wSum = 0;
        for (let iy = iy0; iy < iy1; iy++) {
          const wy = Math.min(iy + 1, sy1) - Math.max(iy, sy0);
          if (wy <= 0) continue;
          const ry = clampInt(ny1 + iy, 0, maxY) * srcW;
          for (let ix = ix0; ix < ix1; ix++) {
            const wx = Math.min(ix + 1, sx1) - Math.max(ix, sx0);
            if (wx <= 0) continue;
            const wt = wx * wy;
            const p = (ry + clampInt(nx1 + ix, 0, maxX)) * 4;
            r += src[p]! * wt;
            g += src[p + 1]! * wt;
            b += src[p + 2]! * wt;
            wSum += wt;
          }
        }
        const invW = wSum > 0 ? inv255 / wSum : 0;
        r *= invW;
        g *= invW;
        b *= invW;
      } else {
        const sy = (oy + 0.5) * scaleY - 0.5;
        const sx = (ox + 0.5) * scaleX - 0.5;
        const iy0 = Math.floor(sy);
        const ix0 = Math.floor(sx);
        const fy = sy - iy0;
        const fx = sx - ix0;
        const y0c = clampInt(ny1 + iy0, 0, maxY) * srcW;
        const y1c = clampInt(ny1 + iy0 + 1, 0, maxY) * srcW;
        const x0c = clampInt(nx1 + ix0, 0, maxX);
        const x1c = clampInt(nx1 + ix0 + 1, 0, maxX);
        const p00 = (y0c + x0c) * 4;
        const p01 = (y0c + x1c) * 4;
        const p10 = (y1c + x0c) * 4;
        const p11 = (y1c + x1c) * 4;
        const w00 = (1 - fx) * (1 - fy);
        const w01 = fx * (1 - fy);
        const w10 = (1 - fx) * fy;
        const w11 = fx * fy;
        r = (src[p00]! * w00 + src[p01]! * w01 + src[p10]! * w10 + src[p11]! * w11) * inv255;
        g = (src[p00 + 1]! * w00 + src[p01 + 1]! * w01 + src[p10 + 1]! * w10 + src[p11 + 1]! * w11) * inv255;
        b = (src[p00 + 2]! * w00 + src[p01 + 2]! * w01 + src[p10 + 2]! * w10 + src[p11 + 2]! * w11) * inv255;
      }

      const nr = (r - m0) * s0;
      const ng = (g - m1) * s1;
      const nb = (b - m2) * s2;
      const idx = base + rowOff + ox;
      origOut[idx] = nr;
      origOut[idx + area] = ng;
      origOut[idx + 2 * area] = nb;
      if (!flipOut) continue;
      const fIdx = base + rowOff + (outSz - 1 - ox);
      flipOut[fIdx] = nr;
      flipOut[fIdx + area] = ng;
      flipOut[fIdx + 2 * area] = nb;
    }
  }
}

function softmax5(logits: Float32Array, offset: number, out: Float32Array, outOffset: number): void {
  let maxVal = -Infinity;
  for (let c = 0; c < 5; c++) {
    const v = logits[offset + c]!;
    if (v > maxVal) maxVal = v;
  }
  let sum = 0;
  for (let c = 0; c < 5; c++) {
    const e = Math.exp(logits[offset + c]! - maxVal);
    out[outOffset + c] = e;
    sum += e;
  }
  const inv = sum > 0 ? 1 / sum : 0.2;
  for (let c = 0; c < 5; c++) out[outOffset + c] = out[outOffset + c]! * inv;
}

/**
 * Compute `P(golden)` from original and horizontally flipped 2-class logits
 * using logit-averaged flip-TTA (matches Python `softmax(0.5 * (lo + lf))[:, 1]`).
 */
export function goldProbFromFlipLogits(
  origLogits: ArrayLike<number>,
  flipLogits: ArrayLike<number>,
  offset: number,
): number {
  const l0 = 0.5 * (origLogits[offset]! + flipLogits[offset]!);
  const l1 = 0.5 * (origLogits[offset + 1]! + flipLogits[offset + 1]!);
  const diff = l1 - l0;
  if (!Number.isFinite(diff)) return diff > 0 ? 1 : 0;
  if (diff >= 0) return 1 / (1 + Math.exp(-diff));
  const e = Math.exp(diff);
  return e / (1 + e);
}

/** Map an optional golden-glow probability to `CvCard['state']`. */
export function classifySpriteGold(
  goldProb: number | null,
  threshold = SPRITE_GOLD_MIN_SCORE,
): 'golden' | 'normal' | null {
  if (goldProb === null || !Number.isFinite(goldProb)) return null;
  return goldProb >= threshold ? 'golden' : 'normal';
}

function sortCardsReadingOrder(cards: CvCard[]): CvCard[] {
  if (cards.length <= 1) return cards;
  const heights = cards.map((c) => c.bbox[3] - c.bbox[1]).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] ?? 40;
  const rowTol = Math.max(16, medH * 0.45);
  return [...cards].sort((a, b) => {
    const ay = (a.bbox[1] + a.bbox[3]) * 0.5;
    const by = (b.bbox[1] + b.bbox[3]) * 0.5;
    if (Math.abs(ay - by) > rowTol) return ay - by;
    return (a.bbox[0] + a.bbox[2]) * 0.5 - (b.bbox[0] + b.bbox[2]) * 0.5;
  });
}

/**
 * Drop the elevated bottom bench shelf (and anything below it) in widescreen
 * battle screenshots so only deployed field operators enter the draft roster.
 */
export function filterBenchCards(cards: readonly CvCard[], width: number, height: number): CvCard[] {
  if (cards.length < 2 || width < height * 1.35 || height <= 0) return [...cards];
  const heights = cards.map((c) => c.bbox[3] - c.bbox[1]).sort((a, b) => a - b);
  const mid = Math.floor(heights.length / 2);
  const medH = heights.length % 2 === 1 ? heights[mid]! : (heights[mid - 1]! + heights[mid]!) * 0.5;
  if (medH <= 0 || medH > height * 0.22) return [...cards];

  const items = cards
    .map((card) => ({ card, cy: (card.bbox[1] + card.bbox[3]) * 0.5 }))
    .sort((a, b) => a.cy - b.cy);
  const rowTol = Math.max(12, medH * 0.35);
  const rows: { items: typeof items; meanCy: number }[] = [];
  for (const item of items) {
    const last = rows[rows.length - 1];
    if (!last || item.cy - last.meanCy > rowTol) {
      rows.push({ items: [item], meanCy: item.cy });
    } else {
      last.items.push(item);
      last.meanCy = last.items.reduce((sum, x) => sum + x.cy, 0) / last.items.length;
    }
  }
  if (rows.length < 2) return [...cards];

  for (let k = 1; k < rows.length; k++) {
    const prev = rows[k - 1]!.items;
    const curr = rows[k]!.items;
    const prevMaxCy = Math.max(...prev.map((x) => x.cy));
    const currMinCy = Math.min(...curr.map((x) => x.cy));
    const currMeanCy = rows[k]!.meanCy;
    const prevMaxY1 = Math.max(...prev.map((x) => x.card.bbox[3]));
    const currMinY0 = Math.min(...curr.map((x) => x.card.bbox[1]));
    const gap = (currMinCy - prevMaxCy) / medH;
    const gapH = (currMinCy - prevMaxCy) / height;
    const edge = (currMinY0 - prevMaxY1) / medH;
    const isSingle = curr.length === 1;
    const isBench = isSingle
      ? gap >= 1.40 && edge >= 0.30 && currMeanCy >= 0.66 * height && gapH >= 0.135
      : gap >= 1.10 && edge >= 0.10 && currMeanCy >= 0.59 * height && gapH >= 0.135
        && (currMeanCy >= 0.70 * height || prevMaxCy <= 0.51 * height);
    if (isBench) {
      return rows.slice(0, k).flatMap((row) => row.items.map((x) => x.card));
    }
  }
  return [...cards];
}

/**
 * Identify detected battle sprites in a screenshot.
 * Returns `null` when sprite assets are not installed; otherwise returns
 * confidence-gated `CvCard[]` in reading order (rejected hits keep
 * `operator_id = null` and include Top-3 candidates).
 */
export async function matchBattleSprites(
  rgb: ImageData,
  sprites: readonly SpriteBoxInput[],
  options?: {
    readonly minCos?: number;
    readonly minMargin?: number;
    readonly minCosPlusMargin?: number;
    readonly minGoldScore?: number;
  },
): Promise<CvCard[] | null> {
  const deduped = dedupSprites(sprites);
  if (deduped.length === 0) return [];

  const tLoad = now();
  const assets = await loadSpriteAssets();
  if (!assets) return null;
  logTiming('spriteId.load', tLoad, { dedicatedDir: Boolean(assets.dirSession) });

  const n = deduped.length;
  const tRun = now();
  const idOrig = new Float32Array(n * 3 * ID_SIZE * ID_SIZE);
  const idFlip = new Float32Array(n * 3 * ID_SIZE * ID_SIZE);
  for (let i = 0; i < n; i++) {
    writeCropPair(rgb, deduped[i]!.xyxy, ID_SIZE, true, idOrig, idFlip, i, CROP_PAD, CROP_SHIFT_Y);
  }
  const idIn = assets.idSession.inputNames[0]!;
  const idOutNames = assets.idSession.outputNames;
  // onnxruntime-web WASM forbids concurrent session.run() on one InferenceSession.
  const resOrig = await assets.idSession.run({ [idIn]: new ort.Tensor('float32', idOrig, [n, 3, ID_SIZE, ID_SIZE]) });
  const resFlip = await assets.idSession.run({ [idIn]: new ort.Tensor('float32', idFlip, [n, 3, ID_SIZE, ID_SIZE]) });
  const e1 = resOrig[idOutNames[0]!]!.data as Float32Array;
  const e2 = resFlip[idOutNames[0]!]!.data as Float32Array;
  const d1 = resOrig[idOutNames[1]!]!.data as Float32Array;
  const d2 = resFlip[idOutNames[1]!]!.data as Float32Array;

  const embs = new Float32Array(n * EMB_DIM);
  for (let i = 0; i < n; i++) {
    const base = i * EMB_DIM;
    let sumSq = 0;
    for (let j = 0; j < EMB_DIM; j++) {
      const v = e1[base + j]! + e2[base + j]!;
      embs[base + j] = v;
      sumSq += v * v;
    }
    const inv = 1 / Math.max(Math.sqrt(sumSq), 1e-6);
    for (let j = 0; j < EMB_DIM; j++) embs[base + j] = embs[base + j]! * inv;
  }

  const dirProbs = new Float32Array(n * 5);
  let goldProbs: Float32Array | null = null;
  const usedDedicatedDir = assets.dirSession !== null;
  if (assets.dirSession) {
    const dirOrig = new Float32Array(n * 3 * DIR_SIZE * DIR_SIZE);
    const dirFlip = new Float32Array(n * 3 * DIR_SIZE * DIR_SIZE);
    for (let i = 0; i < n; i++) {
      writeCropPair(rgb, deduped[i]!.xyxy, DIR_SIZE, false, dirOrig, dirFlip, i, CROP_PAD, CROP_SHIFT_Y);
    }
    const dirIn = assets.dirSession.inputNames[0]!;
    const dirOutNames = assets.dirSession.outputNames;
    const dirOut = dirOutNames[0]!;
    const goldOut = dirOutNames.includes('gold_logits')
      ? 'gold_logits'
      : (dirOutNames.length >= 2 ? dirOutNames[1]! : null);
    const doRes = await assets.dirSession.run({ [dirIn]: new ort.Tensor('float32', dirOrig, [n, 3, DIR_SIZE, DIR_SIZE]) });
    const dfRes = await assets.dirSession.run({ [dirIn]: new ort.Tensor('float32', dirFlip, [n, 3, DIR_SIZE, DIR_SIZE]) });
    const doLog = doRes[dirOut]!.data as Float32Array;
    const dfLog = dfRes[dirOut]!.data as Float32Array;
    const po = new Float32Array(5);
    const pf = new Float32Array(5);
    for (let i = 0; i < n; i++) {
      const off = i * 5;
      softmax5(doLog, off, po, 0);
      softmax5(dfLog, off, pf, 0);
      // Flip permutes [UP, DOWN, LEFT, RIGHT, BG] -> [0, 1, 3, 2, 4].
      dirProbs[off] = 0.5 * (po[0]! + pf[0]!);
      dirProbs[off + 1] = 0.5 * (po[1]! + pf[1]!);
      dirProbs[off + 2] = 0.5 * (po[2]! + pf[3]!);
      dirProbs[off + 3] = 0.5 * (po[3]! + pf[2]!);
      dirProbs[off + 4] = 0.5 * (po[4]! + pf[4]!);
    }
    if (goldOut && doRes[goldOut] && dfRes[goldOut]) {
      const goLog = doRes[goldOut]!.data as Float32Array;
      const gfLog = dfRes[goldOut]!.data as Float32Array;
      if (goLog.length >= n * 2 && gfLog.length >= n * 2) {
        goldProbs = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          goldProbs[i] = goldProbFromFlipLogits(goLog, gfLog, i * 2);
        }
      }
    }
  } else {
    const avgLog = new Float32Array(5);
    for (let i = 0; i < n; i++) {
      const off = i * 5;
      avgLog[0] = 0.5 * (d1[off]! + d2[off]!);
      avgLog[1] = 0.5 * (d1[off + 1]! + d2[off + 1]!);
      avgLog[2] = 0.5 * (d1[off + 2]! + d2[off + 3]!);
      avgLog[3] = 0.5 * (d1[off + 3]! + d2[off + 2]!);
      avgLog[4] = 0.5 * (d1[off + 4]! + d2[off + 4]!);
      softmax5(avgLog, 0, dirProbs, off);
    }
  }
  logTiming('spriteId.infer', tRun, { count: n, dedicatedDir: usedDedicatedDir });

  const minCos = options?.minCos ?? SPRITE_MIN_COS;
  const minMargin = options?.minMargin ?? SPRITE_MIN_MARGIN;
  const minCosPlusMargin = options?.minCosPlusMargin ?? SPRITE_MIN_COS_PLUS_MARGIN;
  const minGold = options?.minGoldScore ?? SPRITE_GOLD_MIN_SCORE;
  const { ops, rows } = assets.index;
  const vectors = assets.vectors;
  const opCount = ops.length;
  const rowCount = rows.length;
  const opBest = new Float32Array(opCount);
  const cards: CvCard[] = [];

  for (let i = 0; i < n; i++) {
    const off = i * 5;
    let dirIdx = 0;
    let dirConf = dirProbs[off]!;
    for (let c = 1; c < 5; c++) {
      const p = dirProbs[off + c]!;
      if (p > dirConf) {
        dirConf = p;
        dirIdx = c;
      }
    }
    opBest.fill(-Infinity);
    const eBase = i * EMB_DIM;
    for (let r = 0; r < rowCount; r++) {
      const vBase = r * EMB_DIM;
      let dot = 0;
      for (let j = 0; j < EMB_DIM; j++) dot += embs[eBase + j]! * vectors[vBase + j]!;
      const opIdx = rows[r]![0];
      // Pose bias disabled: keep SpatialDirCNN5 as a BG/direction gate only.
      if (dot > opBest[opIdx]!) opBest[opIdx] = dot;
    }

    // Track Top-3 unique operators without allocating a full sorted array.
    let i1 = -1; let s1 = -Infinity;
    let i2 = -1; let s2 = -Infinity;
    let i3 = -1; let s3 = -Infinity;
    for (let o = 0; o < opCount; o++) {
      const s = opBest[o]!;
      if (s > s1) {
        i3 = i2; s3 = s2;
        i2 = i1; s2 = s1;
        i1 = o; s1 = s;
      } else if (s > s2) {
        i3 = i2; s3 = s2;
        i2 = o; s2 = s;
      } else if (s > s3) {
        i3 = o; s3 = s;
      }
    }

    const cos1 = Number.isFinite(s1) ? s1 : 0;
    const cos2 = Number.isFinite(s2) ? s2 : 0;
    const det = deduped[i]!;
    const bw = Math.max(1, det.xyxy[2] - det.xyxy[0]);
    const bh = det.xyxy[3] - det.xyxy[1];
    if (dirIdx === 4 && !shouldKeepBgOverride(cos1, det.score, bw, bh, usedDedicatedDir)) continue;

    const margin = cos1 - cos2;
    const candidates: CvCandidate[] = [];
    for (const [idx, sc] of [[i1, s1], [i2, s2], [i3, s3]] as const) {
      if (idx < 0 || !Number.isFinite(sc)) continue;
      const op = ops[idx]!;
      candidates.push({ id: op.id, name: op.name, score: round4(sc) });
    }
    const top1 = candidates[0];
    const accepted = Boolean(top1 && isSpriteMatchAccepted(cos1, margin, minCos, minMargin, minCosPlusMargin));
    const goldProb = goldProbs ? goldProbs[i]! : null;
    const goldState = classifySpriteGold(goldProb, minGold);
    cards.push({
      bbox: det.xyxy,
      detection_score: round4(det.score),
      operator_id: accepted && top1 ? top1.id : null,
      operator_name: accepted && top1 ? top1.name : null,
      operator_candidates: candidates,
      state: goldState,
      state_evidence: {
        source: 'battle_sprite',
        cos1: round4(cos1),
        cos2: round4(cos2),
        margin: round4(margin),
        accepted,
        direction: DIR_NAMES[dirIdx] ?? 'UP',
        direction_score: round4(dirConf),
        direction_model: usedDedicatedDir ? (goldProbs ? 'spatial_dir_gold_v2' : 'spatial_dir_v62') : 'plan_b_dir5',
        bg_overridden: dirIdx === 4,
        ...(goldProb !== null ? {
          gold_score: round4(goldProb),
          gold_threshold: minGold,
        } : {}),
      },
      detected_equipment_count: 0,
      slots: [],
    });
  }

  return sortCardsReadingOrder(filterBenchCards(cards, rgb.width, rgb.height));
}

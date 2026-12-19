/**
 * Browser YOLO detector (ONNX Runtime Web, WASM/CPU, INT8).
 *
 * Mirrors the Python path in `scripts/recognize_screenshot.py`:
 *   detect() -> yolo_candidates() (ultralytics NMS) -> same-kind IoU merge.
 * Both INT8 exports return raw xywh and class scores.
 */
// WASM-only entry: the default bundle selects the JSEP/WebGPU wasm variant.
import * as ort from 'onnxruntime-web/wasm';
import { logTiming, now } from './perf.ts';
import { cvModelUrl } from './version.ts';

export type DetectionKind = 'covenant' | 'card' | 'equip' | 'portrait' | 'covenant_level' | 'covenant_stacks' | 'sprite';

export interface Detection {
  readonly kind: DetectionKind;
  /** [x0, y0, x1, y1] in source-image pixels. */
  readonly box: readonly [number, number, number, number];
  readonly score: number;
  readonly source: string;
}

export interface DetectOptions {
  /** Omit to keep low-confidence card candidates (Python CARD_CANDIDATE_CONF). */
  conf?: number;
  scene?: 'auto' | 'report' | 'battle';
  imgsz?: number;
  /** Override rectangular letterbox selection for wide screenshots. */
  rect?: boolean;
  source?: string;
  offset?: readonly [number, number];
}

type DetectorKind = 'legacy_int8' | 'portrait_int8' | 'allinone_int8';

const CLASSES: readonly DetectionKind[] = ['covenant', 'card', 'equip'];
const PORTRAIT_CLASSES: readonly DetectionKind[] = ['covenant', 'portrait', 'equip', 'covenant_level', 'covenant_stacks'];
const ALLINONE_CLASSES: readonly DetectionKind[] = ['covenant', 'portrait', 'equip', 'covenant_level', 'covenant_stacks', 'sprite'];
const DEFAULT_INPUT = 640;
/** Rectangular input size that recovers occluded field sprites better than 960 on widescreen battles. */
export const WIDE_SPRITE_INPUT = 768;
const DEFAULT_CONF = 0.30;
const SPRITE_CONF = 0.15;
const CARD_CANDIDATE_CONF = 0.045;
const NMS_IOU = 0.70; // ultralytics predict default
const MERGE_IOU = 0.55; // Python detect() same-kind merge
const MAX_DET = 300;

let modelPromise: Promise<{ session: ort.InferenceSession; kind: DetectorKind }> | null = null;
let portraitFeatureModel: Promise<ort.InferenceSession> | null = null;
export const PORTRAIT_EXPERIMENT_ROOT = '/cv/experiments/portrait-yolo';
const PORTRAIT_FEATURE_OUTPUT = 'portrait_p3';

export function configureOrt(): { threads: number; isolated: boolean } {
  ort.env.wasm.wasmPaths = new URL('/cv/ort/', self.location.origin).href;
  ort.env.wasm.simd = true;
  const isolated = Boolean(self.crossOriginIsolated);
  const hw = self.navigator?.hardwareConcurrency || 4;
  const threads = isolated ? Math.max(1, Math.min(4, hw)) : 1;
  ort.env.wasm.numThreads = threads;
  return { threads, isolated };
}

function loadModel(): Promise<{ session: ort.InferenceSession; kind: DetectorKind }> {
  configureOrt();
  if (!modelPromise) {
    modelPromise = (async () => {
      const manifest = await fetch(cvModelUrl('/cv/manifest.json'))
        .then(response => response.ok ? response.json() : null).catch(() => null);
      const rawKind = manifest?.detector;
      const kind: DetectorKind = rawKind === 'allinone_int8'
        ? 'allinone_int8'
        : rawKind === 'portrait_int8'
          ? 'portrait_int8'
          : 'legacy_int8';
      const file = kind === 'allinone_int8'
        ? 'report_allinone_int8.onnx'
        : kind === 'portrait_int8'
          ? 'report_portrait_int8.onnx'
          : 'report_int8.onnx';
      const session = await ort.InferenceSession.create(cvModelUrl(`/cv/model/${file}`), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      // The first screenshot is already the first inference. A synthetic
      // warm-up here adds another full run to the first import.
      return { session, kind };
    })().catch(error => {
      modelPromise = null;
      throw error;
    });
  }
  return modelPromise;
}

export async function loadDetector(): Promise<ort.InferenceSession> {
  return (await loadModel()).session;
}

export async function usesPortraitDetector(): Promise<boolean> {
  return (await loadModel()).kind !== 'legacy_int8';
}

interface Letterboxed {
  readonly data: Float32Array;
  readonly width: number;
  readonly height: number;
  readonly gain: number;
  readonly padX: number;
  readonly padY: number;
}

export interface PortraitFeatureMap {
  readonly data: Float32Array;
  readonly channels: number;
  readonly width: number;
  readonly height: number;
  /** The same letterbox mapping used to decode the portrait boxes. */
  readonly gain: number;
  readonly padX: number;
  readonly padY: number;
  readonly offset: readonly [number, number];
  readonly sourceWidth: number;
  readonly sourceHeight: number;
}

interface RawBox {
  kind: DetectionKind;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  score: number;
}

/** Ultralytics letterbox (auto=false, center=true, pad=114). */
function letterbox(bitmap: ImageBitmap, size: number, rectangular: boolean): Letterboxed {
  const w = bitmap.width;
  const h = bitmap.height;
  const gain = Math.min(size / w, size / h);
  const nw = Math.max(1, Math.round(w * gain));
  const nh = Math.max(1, Math.round(h * gain));
  const width = rectangular ? Math.ceil(nw / 32) * 32 : size;
  const height = rectangular ? Math.ceil(nh / 32) * 32 : size;
  const dw = (width - nw) / 2;
  const dh = (height - nh) / 2;
  // Matches ultralytics: left = round(dw - 0.1), top = round(dh - 0.1).
  const padX = Math.round(dw - 0.1);
  const padY = Math.round(dh - 0.1);

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('OffscreenCanvas 2D unavailable');
  ctx.fillStyle = 'rgb(114,114,114)';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, padX, padY, nw, nh);

  const px = ctx.getImageData(0, 0, width, height).data;
  const area = width * height;
  const data = new Float32Array(area * 3);
  for (let i = 0; i < area; i++) {
    data[i] = px[i * 4]! / 255;
    data[area + i] = px[i * 4 + 1]! / 255;
    data[2 * area + i] = px[i * 4 + 2]! / 255;
  }
  return { data, width, height, gain, padX, padY };
}

function decodeRaw(output: Float32Array, anchors: number, lb: Letterboxed, floor: number, classes: readonly DetectionKind[]): RawBox[] {
  const nc = classes.length;
  const boxes: RawBox[] = [];
  for (let i = 0; i < anchors; i++) {
    let best = 0;
    let cls = -1;
    for (let c = 0; c < nc; c++) {
      const s = output[(4 + c) * anchors + i]!;
      if (s > best) { best = s; cls = c; }
    }
    if (cls < 0 || best < floor) continue;
    const cx = output[i]!;
    const cy = output[anchors + i]!;
    const bw = output[2 * anchors + i]!;
    const bh = output[3 * anchors + i]!;
    boxes.push({
      kind: classes[cls]!,
      x0: (cx - bw / 2 - lb.padX) / lb.gain,
      y0: (cy - bh / 2 - lb.padY) / lb.gain,
      x1: (cx + bw / 2 - lb.padX) / lb.gain,
      y1: (cy + bh / 2 - lb.padY) / lb.gain,
      score: best,
    });
  }
  return boxes;
}

function iou(a: RawBox, b: RawBox): number {
  const x0 = Math.max(a.x0, b.x0);
  const y0 = Math.max(a.y0, b.y0);
  const x1 = Math.min(a.x1, b.x1);
  const y1 = Math.min(a.y1, b.y1);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (!inter) return 0;
  const areaA = Math.max(0, a.x1 - a.x0) * Math.max(0, a.y1 - a.y0);
  const areaB = Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
  return inter / (areaA + areaB - inter);
}

function iouShifted(a: RawBox, aOffset: number, b: RawBox, bOffset: number): number {
  const ax0 = a.x0 + aOffset;
  const ay0 = a.y0 + aOffset;
  const ax1 = a.x1 + aOffset;
  const ay1 = a.y1 + aOffset;
  const bx0 = b.x0 + bOffset;
  const by0 = b.y0 + bOffset;
  const bx1 = b.x1 + bOffset;
  const by1 = b.y1 + bOffset;
  const ix = Math.max(0, Math.min(ax1, bx1) - Math.max(ax0, bx0));
  const iy = Math.max(0, Math.min(ay1, by1) - Math.max(ay0, by0));
  const inter = ix * iy;
  if (!inter) return 0;
  const areaA = Math.max(0, ax1 - ax0) * Math.max(0, ay1 - ay0);
  const areaB = Math.max(0, bx1 - bx0) * Math.max(0, by1 - by0);
  return inter / (areaA + areaB - inter);
}

/**
 * Ultralytics non_max_suppression (agnostic=false):
 * class-offset boxes -> one NMS over all classes -> global max_det.
 * max_nms=30000 pre-truncation is included for completeness.
 */
function nmsUltralytics(boxes: RawBox[], iouThr: number, maxDet: number, classes: readonly DetectionKind[]): RawBox[] {
  const MAX_NMS = 30000;
  const MAX_WH = 7680;
  const pool = boxes.length > MAX_NMS
    ? [...boxes].sort((a, b) => b.score - a.score).slice(0, MAX_NMS)
    : boxes;

  const kept: RawBox[] = [];
  for (const cand of [...pool].sort((a, b) => b.score - a.score)) {
    const offset = classes.indexOf(cand.kind) * MAX_WH;
    if (kept.some((k) => iouShifted(k, classes.indexOf(k.kind) * MAX_WH, cand, offset) > iouThr)) continue;
    kept.push(cand);
    if (kept.length >= maxDet) break;
  }
  return kept;
}

export async function detect(bitmap: ImageBitmap, options: DetectOptions = {}): Promise<Detection[]> {
  const tLoad = now();
  const { session, kind } = await loadModel();
  logTiming('detect.loadModel', tLoad, { kind, portrait: kind !== 'legacy_int8' });
  return (await infer(bitmap, options, session, kind, false)).detections;
}

/** Run the same portrait detector with a backbone activation exposed as a second output. */
export async function detectWithPortraitFeatures(
  bitmap: ImageBitmap, options: DetectOptions = {},
): Promise<{ detections: Detection[]; features: PortraitFeatureMap }> {
  configureOrt();
  portraitFeatureModel ??= ort.InferenceSession.create(`${PORTRAIT_EXPERIMENT_ROOT}/model.onnx`, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  }).catch(error => {
    portraitFeatureModel = null;
    throw new Error('无法加载实验头像模型，请先生成实验资源包', { cause: error });
  });
  const result = await infer(bitmap, options, await portraitFeatureModel, 'portrait_int8', true);
  if (!result.features) throw new Error('实验头像模型缺少骨干特征输出');
  return { detections: result.detections, features: result.features };
}

async function infer(
  bitmap: ImageBitmap, options: DetectOptions, session: ort.InferenceSession, kind: DetectorKind, captureFeatures: boolean,
): Promise<{ detections: Detection[]; features?: PortraitFeatureMap }> {
  const portrait = kind !== 'legacy_int8';
  const classes = kind === 'allinone_int8'
    ? ALLINONE_CLASSES
    : kind === 'portrait_int8'
      ? PORTRAIT_CLASSES
      : CLASSES;
  const wide = portrait && bitmap.width >= bitmap.height * 1.4 && (options.rect ?? options.imgsz === undefined);
  const size = options.imgsz ?? (wide ? 960 : DEFAULT_INPUT);
  const scene = options.scene ?? 'auto';
  const confidence = options.conf ?? DEFAULT_CONF;
  const keepCardCandidates = options.conf === undefined && scene !== 'battle';
  const floor = Math.min(keepCardCandidates ? CARD_CANDIDATE_CONF : confidence, portrait ? 0.10 : Infinity);

  const tPre = now();
  const lb = letterbox(bitmap, size, wide);
  const tensor = new ort.Tensor('float32', lb.data, [1, 3, lb.height, lb.width]);
  logTiming('detect.preprocess', tPre, { width: lb.width, height: lb.height });
  const tRun = now();
  const out = await session.run({ [session.inputNames[0]!]: tensor });
  logTiming('detect.run', tRun);
  const output = out[session.outputNames[0]!]!;
  const data = output.data as Float32Array;
  const anchors = output.dims[2];
  if (output.dims[1] !== 4 + classes.length || !anchors) {
    throw new Error(`CV detector returned an unexpected shape: ${output.dims.join('×')}`);
  }
  const tPost = now();
  const raw = decodeRaw(data, anchors, lb, floor, classes).filter(candidate => {
    if (candidate.kind === 'sprite') {
      if (scene === 'report') return false;
      return candidate.score >= (options.conf ?? SPRITE_CONF);
    }
    if (candidate.kind === 'covenant_level') return candidate.score >= 0.10;
    if (candidate.kind === 'covenant_stacks') return candidate.score >= 0.20;
    return candidate.score >= confidence || (keepCardCandidates && candidate.kind === 'card');
  });
  const nmsed = nmsUltralytics(raw, NMS_IOU, MAX_DET, classes);

  const merged: RawBox[] = [];
  for (const cand of nmsed.sort((a, b) => b.score - a.score)) {
    if (portrait || !merged.some((seen) => seen.kind === cand.kind && iou(seen, cand) >= MERGE_IOU)) merged.push(cand);
  }
  logTiming('detect.postprocess', tPost, { raw: raw.length, nms: nmsed.length, merged: merged.length });

  const [dx, dy] = options.offset ?? [0, 0];
  const source = options.source ?? 'yolo';
  const detections = merged.flatMap((b) => {
    const [x0, y0, x1, y1] = portrait
      ? [Math.max(0, b.x0), Math.max(0, b.y0), Math.min(bitmap.width, b.x1), Math.min(bitmap.height, b.y1)]
      : [b.x0, b.y0, b.x1, b.y1];
    if (x1 <= x0 || y1 <= y0) return [];
    return [{ kind: b.kind, box: [x0 + dx, y0 + dy, x1 + dx, y1 + dy] as const, score: b.score, source }];
  });
  if (!captureFeatures) return { detections };

  const feature = out[PORTRAIT_FEATURE_OUTPUT];
  const [batch, channels, height, width] = feature?.dims ?? [];
  if (!(feature?.data instanceof Float32Array) || batch !== 1 || !channels || !height || !width
      || height * 8 !== lb.height || width * 8 !== lb.width) {
    throw new Error('实验头像模型返回了不兼容的特征图');
  }
  return {
    detections,
    features: {
      data: feature.data, channels, height, width,
      gain: lb.gain, padX: lb.padX, padY: lb.padY, offset: [dx, dy],
      sourceWidth: bitmap.width, sourceHeight: bitmap.height,
    },
  };
}

export async function detectBlob(blob: Blob, options: DetectOptions = {}): Promise<Detection[]> {
  // Python does ImageOps.exif_transpose() first; keep the same orientation.
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    return await detect(bitmap, options);
  } finally {
    bitmap.close();
  }
}

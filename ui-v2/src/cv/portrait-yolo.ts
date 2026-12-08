import { operatorCatalogIndex } from './assets.ts';
import { PORTRAIT_EXPERIMENT_ROOT, type PortraitFeatureMap } from './detector.ts';
import type { MatchCandidate, MatchResult } from './identity.ts';
import type { Cv, CvMat } from './opencv.ts';

type Box = readonly [number, number, number, number];

interface GalleryIndex {
  readonly version: number;
  readonly operators: Readonly<Record<string, string>>;
  readonly ids: readonly string[];
  readonly mean: readonly number[];
  readonly art: Readonly<Record<string, readonly string[]>>;
}

interface Gallery {
  readonly index: GalleryIndex;
  readonly vectors: Int8Array;
  readonly inverseNorms: Float32Array;
}

interface TemplateCv extends Cv {
  readonly Mat: {
    new (): TemplateMat;
    new (rows: number, cols: number, type: number): TemplateMat;
  };
  readonly Rect: new (x: number, y: number, width: number, height: number) => unknown;
  readonly COLOR_RGBA2GRAY: number;
  readonly CV_8UC1: number;
  readonly TM_CCOEFF_NORMED: number;
  matchTemplate(image: CvMat, template: CvMat, result: CvMat, method: number): void;
}

interface TemplateMat extends CvMat {
  roi(rect: unknown): CvMat;
}

interface Illustration {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

const GRID = 3;
const STRIDE = 8;
const INSET = 0.06;
const PORTRAIT_CONTEXT = 0.2;
const FIRST_PASS = 8;
const SHORTLIST = 24;
const WIDE_SHORTLIST = 44;
const ART_SCALES = [40, 54, 70, 92, 116, 146, 184, 232, 292, 368];
const LARGE_ART_SCALES = [418, 468];
const EXTENDED_ART_SCALES = [...ART_SCALES, ...LARGE_ART_SCALES];
const ART_CACHE_LIMIT = 90;

let gallery: Promise<Gallery> | undefined;
const illustrations = new Map<string, Promise<Illustration>>();

async function asset(path: string): Promise<Response> {
  const response = await fetch(`${PORTRAIT_EXPERIMENT_ROOT}/${path}`);
  if (!response.ok) throw new Error(`实验头像资源 ${path} 加载失败（HTTP ${response.status}）`);
  return response;
}

function loadGallery(): Promise<Gallery> {
  return gallery ??= (async () => {
    const [index, buffer] = await Promise.all([
      asset('index.json').then(response => response.json() as Promise<GalleryIndex>),
      asset('vectors.i8').then(response => response.arrayBuffer()),
    ]);
    if (index.version !== 1 || !index.mean.length || buffer.byteLength !== index.mean.length * index.ids.length) {
      throw new Error('实验头像向量库与索引不匹配');
    }
    const vectors = new Int8Array(buffer);
    const inverseNorms = new Float32Array(index.ids.length);
    for (let row = 0; row < index.ids.length; row++) {
      let squared = 0;
      const offset = row * index.mean.length;
      for (let i = 0; i < index.mean.length; i++) squared += vectors[offset + i]! ** 2;
      inverseNorms[row] = squared > 0 ? 1 / Math.sqrt(squared) : 0;
    }
    return { index, vectors, inverseNorms };
  })().catch(error => {
    gallery = undefined;
    throw error;
  });
}

function loadIllustration(file: string): Promise<Illustration> {
  const existing = illustrations.get(file);
  if (existing) {
    illustrations.delete(file);
    illustrations.set(file, existing);
    return existing;
  }
  const pending = (async () => {
    const bitmap = await createImageBitmap(await (await asset(`art/${encodeURIComponent(file)}`)).blob());
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('OffscreenCanvas 2D unavailable');
      ctx.drawImage(bitmap, 0, 0);
      const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      const gray = new Uint8Array(width * height);
      for (let p = 0; p < gray.length; p++) {
        const i = p * 4;
        const alpha = data[i + 3]! / 255;
        const value = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
        gray[p] = Math.round(value * alpha + 128 * (1 - alpha));
      }
      return { data: gray, width, height };
    } finally {
      bitmap.close();
    }
  })().catch(error => {
    if (illustrations.get(file) === pending) illustrations.delete(file);
    throw error;
  });
  if (illustrations.size >= ART_CACHE_LIMIT) {
    const oldest = illustrations.keys().next().value;
    if (oldest !== undefined) illustrations.delete(oldest);
  }
  illustrations.set(file, pending);
  return pending;
}

/** Bilinear 3×3 ROI sampling preserves the spatial layout of a YOLO head crop. */
export function portraitEmbedding(feature: PortraitFeatureMap, box: Box, inset = INSET): Float32Array {
  const { data, channels, width, height, gain, padX, padY, offset } = feature;
  const out = new Float32Array(GRID * GRID * channels);
  const area = width * height;
  for (let gy = 0; gy < GRID; gy++) {
    const fy = inset + (gy + 0.5) / GRID * (1 - 2 * inset);
    const py = ((box[1] + (box[3] - box[1]) * fy - offset[1]) * gain + padY) / STRIDE - 0.5;
    const y = Math.max(0, Math.min(height - 1, py));
    const y0 = Math.floor(y);
    const y1 = Math.min(height - 1, y0 + 1);
    for (let gx = 0; gx < GRID; gx++) {
      const fx = inset + (gx + 0.5) / GRID * (1 - 2 * inset);
      const px = ((box[0] + (box[2] - box[0]) * fx - offset[0]) * gain + padX) / STRIDE - 0.5;
      const x = Math.max(0, Math.min(width - 1, px));
      const x0 = Math.floor(x);
      const x1 = Math.min(width - 1, x0 + 1);
      const wx = x - x0;
      const wy = y - y0;
      const base = (gy * GRID + gx) * channels;
      for (let c = 0; c < channels; c++) {
        const start = c * area;
        const a = data[start + y0 * width + x0]! * (1 - wx) + data[start + y0 * width + x1]! * wx;
        const b = data[start + y1 * width + x0]! * (1 - wx) + data[start + y1 * width + x1]! * wx;
        out[base + c] = a * (1 - wy) + b * wy;
      }
    }
  }
  return out;
}

interface Shortlisted {
  readonly id: string;
  readonly coarse: number;
}

/** Allow surrounding hair and headwear into the embedding without sampling letterbox padding. */
export function portraitSearchBox(
  box: Box, { offset: [x, y], sourceWidth, sourceHeight }: Pick<PortraitFeatureMap, 'offset' | 'sourceWidth' | 'sourceHeight'>,
): Box {
  const padX = (box[2] - box[0]) * PORTRAIT_CONTEXT;
  const padY = (box[3] - box[1]) * PORTRAIT_CONTEXT;
  return [
    Math.max(x, box[0] - padX), Math.max(y, box[1] - padY),
    Math.min(x + sourceWidth, box[2] + padX), Math.min(y + sourceHeight, box[3] + padY),
  ];
}

function rankGallery(feature: PortraitFeatureMap, box: Box, bank: Gallery): Shortlisted[] {
  const { index, vectors, inverseNorms } = bank;
  const dim = index.mean.length;
  if (dim !== feature.channels * GRID * GRID) throw new Error('实验头像模型与向量维度不匹配');
  const query = portraitEmbedding(feature, portraitSearchBox(box, feature));
  let squared = 0;
  for (let i = 0; i < dim; i++) {
    query[i] = query[i]! - index.mean[i]!;
    squared += query[i]! ** 2;
  }
  const norm = Math.sqrt(squared) || 1;
  const scores = new Map<string, number>();
  index.ids.forEach((id, row) => {
    const offset = row * dim;
    let dot = 0;
    for (let i = 0; i < dim; i++) dot += vectors[offset + i]! * query[i]!;
    const score = dot * inverseNorms[row]! / norm;
    scores.set(id, Math.max(scores.get(id) ?? -Infinity, score));
  });
  return [...scores].map(([id, coarse]) => ({ id, coarse })).sort((a, b) => b.coarse - a.coarse).slice(0, WIDE_SHORTLIST);
}

/** Supply the full-art experiment's coarse ranking to the existing portrait templates. */
export async function rankYoloPortraitKeys(feature: PortraitFeatureMap, box: Box): Promise<string[]> {
  const bank = await loadGallery();
  const catalog = operatorCatalogIndex();
  const ranked = rankGallery(feature, box, bank);
  return [...new Set(ranked.map(({ id }) => catalog.get(bank.index.operators[id] ?? id) ?? id))];
}

function grayscale(cv: TemplateCv, rgba: ImageData): TemplateMat {
  const src = cv.matFromImageData(rgba);
  const gray = new cv.Mat();
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    return gray;
  } catch (error) {
    gray.delete();
    throw error;
  } finally {
    src.delete();
  }
}

interface Placement {
  readonly score: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface FaceTemplates {
  readonly rough: CvMat;
  readonly fine: readonly CvMat[];
}

function faceTemplates(cv: TemplateCv, query: CvMat): FaceTemplates {
  const rough = new cv.Mat();
  const fine: CvMat[] = [];
  try {
    const aspect = query.rows / query.cols;
    const coarseHeight = Math.max(8, Math.min(18, Math.round(12 * aspect)));
    cv.resize(query, rough, new cv.Size(12, coarseHeight), 0, 0, cv.INTER_AREA);
    for (const ratio of [0.78, 0.88, 1, 1.16]) {
      const template = new cv.Mat();
      fine.push(template);
      const height = Math.max(15, Math.min(36, Math.round(24 * aspect * ratio)));
      cv.resize(query, template, new cv.Size(24, height), 0, 0, cv.INTER_AREA);
    }
    return { rough, fine };
  } catch (error) {
    rough.delete();
    for (const template of fine) template.delete();
    throw error;
  }
}

function slideFace(
  cv: TemplateCv, art: Illustration, { rough, fine }: FaceTemplates, scales: readonly number[],
): number {
  const full = new cv.Mat(art.height, art.width, cv.CV_8UC1);
  full.data.set(art.data);
  const scaled = new cv.Mat();
  const scores = new cv.Mat();
  try {
    const longSide = Math.max(full.cols, full.rows);
    const placements: Placement[] = [];
    for (const side of scales) {
      const width = Math.round(full.cols * side / longSide);
      const height = Math.round(full.rows * side / longSide);
      const halfWidth = Math.round(width / 2);
      const halfHeight = Math.round(height / 2);
      if (rough.cols > halfWidth || rough.rows > halfHeight) continue;
      cv.resize(full, scaled, new cv.Size(halfWidth, halfHeight), 0, 0, cv.INTER_AREA);
      cv.matchTemplate(scaled, rough, scores, cv.TM_CCOEFF_NORMED);
      const data = scores.data32F!;
      let peak = -1;
      for (let i = 0; i < data.length; i++) {
        if (data[i]! <= 1.0001 && (peak < 0 || data[i]! > data[peak]!)) peak = i;
      }
      if (peak < 0) continue;
      const x = peak % scores.cols;
      const y = Math.floor(peak / scores.cols);
      placements.push({ score: data[peak]!, x: x * width / halfWidth, y: y * height / halfHeight, width, height });
    }
    // Full-art slides locate the promising regions, then the larger template
    // verifies nearby offsets and allows for the report's vertical stretch.
    let best = -1;
    placements.sort((a, b) => b.score - a.score);
    for (const { x, y, width, height } of placements.slice(0, 3)) {
      cv.resize(full, scaled, new cv.Size(width, height), 0, 0, cv.INTER_AREA);
      const left = Math.max(0, Math.floor(x) - 5);
      const top = Math.max(0, Math.floor(y) - 6);
      for (const face of fine) {
        const w = Math.min(width - left, face.cols + 11);
        const h = Math.min(height - top, face.rows + 15);
        if (w < face.cols || h < face.rows) continue;
        const scope = scaled.roi(new cv.Rect(left, top, w, h));
        try {
          cv.matchTemplate(scope, face, scores, cv.TM_CCOEFF_NORMED);
          for (const value of scores.data32F ?? []) if (value > best && value <= 1.0001) best = value;
        } finally {
          scope.delete();
        }
      }
    }
    return best;
  } finally {
    scores.delete();
    scaled.delete();
    full.delete();
  }
}

/** Match the YOLO face box against complete illustrations, never the card frame. */
export async function matchYoloPortrait(
  cv: Cv, face: ImageData, box: Box, feature: PortraitFeatureMap,
): Promise<MatchResult> {
  if (Math.min(face.width, face.height) < 16) return { top: null, candidates: [] };
  const { index, ...bank } = await loadGallery();
  const ranked = rankGallery(feature, box, { index, ...bank });
  const catalog = operatorCatalogIndex();
  const api = cv as TemplateCv;
  const query = grayscale(api, face);
  const templates: FaceTemplates[] = [];
  const candidates = new Map<string, MatchCandidate>();
  try {
    const full = faceTemplates(api, query);
    templates.push(full);
    const verify = async (rows: readonly Shortlisted[], view: FaceTemplates, scales: readonly number[], cropPenalty = 0) => {
      const loaded = await Promise.all(rows.map(async ({ id, coarse }) => {
        const art = await Promise.all((index.art[id] ?? []).map(file => loadIllustration(file)));
        return { id, coarse, art };
      }));
      for (const { id, coarse, art } of loaded) {
        if (!art.length) continue;
        const templateScore = Math.max(...art.map(image => slideFace(api, image, view, scales))) - cropPenalty;
        const score = 0.86 * templateScore + 0.14 * Math.max(0, coarse);
        const name = index.operators[id] ?? id;
        const key = catalog.get(name) ?? id;
        if (score > (candidates.get(key)?.score ?? -Infinity)) {
          candidates.set(key, { id: key, name, score, templateScore, coarseScore: coarse });
        }
      }
    };
    const order = () => [...candidates.values()].sort((a, b) => b.score - a.score);
    const decisive = (minScore: number, minMargin: number) => {
      const [top, next] = order();
      return top && next && top.score >= minScore && top.score - next.score >= minMargin ? top : null;
    };
    const first = ranked.slice(0, FIRST_PASS);
    await verify(first, full, ART_SCALES);
    let top = decisive(0.71, 0.045);
    let inner: FaceTemplates | undefined;
    if (!top) {
      // Verify higher-resolution placements and discount the inner crop,
      // whose smaller field has a higher chance of accidental correlation.
      await verify(first, full, LARGE_ART_SCALES);
      const x = Math.round(query.cols * 0.15);
      const y = Math.round(query.rows * 0.15);
      const center = query.roi(new api.Rect(x, y, query.cols - 2 * x, query.rows - 2 * y));
      try {
        inner = faceTemplates(api, center);
        templates.push(inner);
        await verify(first, inner, EXTENDED_ART_SCALES, 0.015);
      } finally {
        center.delete();
      }
      top = decisive(0.74, 0.055);
    }
    if (!top) {
      await verify(ranked.slice(FIRST_PASS, SHORTLIST), full, EXTENDED_ART_SCALES);
      if (inner) await verify(ranked.slice(FIRST_PASS, 12), inner, EXTENDED_ART_SCALES, 0.015);
      top = decisive(0.69, 0.029);
    }
    if (!top) {
      await verify(ranked.slice(SHORTLIST), full, EXTENDED_ART_SCALES);
      top = decisive(0.69, 0.026);
    }
    return { top, candidates: order().slice(0, 3) };
  } finally {
    for (const view of templates) {
      view.rough.delete();
      for (const template of view.fine) template.delete();
    }
    query.delete();
  }
}

import * as ort from 'onnxruntime-web/wasm';
import type { CvCandidate } from '../api/cv.ts';
import type { CardItem } from './recognize.ts';
import { int8ToNormalizedFloat32 } from './npy.ts';
import { loadIdSession, writeCropPair } from './sprite-id.ts';
import { cvPackUrl } from './version.ts';

const DIM = 192;
const SIZE = 128;
export const PORTRAIT_MIN_SCORE = 0.60;
export const PORTRAIT_MIN_MARGIN = 0.04;
const PORTRAIT_HINT_LIMIT = 8;
interface Gallery {
  version: number;
  ops: { id: string; name: string }[];
  rows: number[];
  mean: number[];
}

async function loadGallery() {
  const base = '/cv/packs/portrait-v1/';
  const [index, bytes] = await Promise.all(['index.json', 'vectors.i8'].map(f => fetch(cvPackUrl(base + f))));
  if (!index?.ok || !bytes?.ok) return null;
  const meta: Gallery = await index.json();
  const raw = new Int8Array(await bytes.arrayBuffer());
  if (meta.version !== 1 || meta.mean.length !== DIM || meta.ops.length < 2 ||
      !meta.rows.length || meta.rows.length * DIM !== raw.length ||
      meta.rows.some(i => !Number.isInteger(i) || !meta.ops[i])) return null;
  return { ...meta, vectors: int8ToNormalizedFloat32(raw, [meta.rows.length, DIM]) };
}

let gallery: ReturnType<typeof loadGallery> | undefined;
type Bank = NonNullable<Awaited<ReturnType<typeof loadGallery>>>;

function ensureGallery(): Promise<Bank | null> {
  return (gallery ??= loadGallery().catch(error => {
    gallery = undefined;
    throw error;
  }));
}

/** Prime the portrait embedding gallery and shared ONNX session without running inference. */
export async function prewarmPortraitVectors(): Promise<void> {
  await Promise.all([ensureGallery(), loadIdSession()]);
}

function rank(bank: Bank, embedding: Float32Array, limit = 3): CvCandidate[] {
  const unit = embedding.slice();
  let norm = 0;
  for (let j = 0; j < DIM; j++) norm += unit[j]! ** 2;
  norm = Math.sqrt(norm);
  if (!(norm > 0)) return [];
  let length = 0;
  for (let j = 0; j < DIM; j++) {
    unit[j] = unit[j]! / norm - bank.mean[j]!;
    length += unit[j]! ** 2;
  }
  length = Math.sqrt(length);
  if (!(length > 0)) return [];
  const scores = new Float32Array(bank.ops.length).fill(-Infinity);
  for (let i = 0; i < bank.rows.length; i++) {
    const op = bank.rows[i]!;
    let dot = 0;
    for (let j = 0; j < DIM; j++) dot += unit[j]! * bank.vectors[i * DIM + j]!;
    scores[op] = Math.max(scores[op]!, dot / length);
  }
  return bank.ops.map((op, i) => ({ ...op, score: scores[i]! }))
    .sort((a, b) => b.score - a.score).slice(0, limit);
}

export function confident(top: readonly CvCandidate[]): boolean {
  return top.length >= 2 && top[0]!.score >= PORTRAIT_MIN_SCORE && top[0]!.score - top[1]!.score >= PORTRAIT_MIN_MARGIN;
}

export function mergePortraitHints(
  a: readonly CvCandidate[],
  b: readonly CvCandidate[],
  limit = PORTRAIT_HINT_LIMIT,
): string[] {
  const hints: string[] = [];
  const seen = new Set<string>();
  for (let k = 0; k < limit && hints.length < limit; k++) {
    for (const candidate of [a[k], b[k]]) {
      if (!candidate || seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      hints.push(candidate.id);
      if (hints.length === limit) break;
    }
  }
  return hints;
}

/** Only commit two independently confident crops. Unresolved cards keep the native matcher. */
export async function matchPortraitVectors(rgb: ImageData, cards: CardItem[]): Promise<void> {
  const queries = cards.filter(c => c.portrait && !c.operator_id);
  if (!queries.length) return;
  const bank = await ensureGallery();
  if (!bank) return;
  const session = await loadIdSession();
  if (!session) return;
  for (let start = 0; start < queries.length; start += 8) {
    const batch = queries.slice(start, start + 8);
    const input = new Float32Array(batch.length * 2 * 3 * SIZE * SIZE);
    batch.forEach((card, i) => {
      writeCropPair(rgb, card.portrait!, SIZE, true, input, null, i * 2, 0);
      writeCropPair(rgb, card.portrait!, SIZE, true, input, null, i * 2 + 1, 0.06);
    });
    const output = session.outputNames[0]!;
    const result = await session.run({
      [session.inputNames[0]!]: new ort.Tensor('float32', input, [batch.length * 2, 3, SIZE, SIZE]),
    }, [output]);
    const data = result[output]!.data as Float32Array;
    if (data.length !== batch.length * 2 * DIM) throw new Error('Unexpected portrait embedding size');
    batch.forEach((card, i) => {
      const offset = i * 2 * DIM;
      const a = rank(bank, data.subarray(offset, offset + DIM), PORTRAIT_HINT_LIMIT);
      const b = rank(bank, data.subarray(offset + DIM, offset + 2 * DIM), PORTRAIT_HINT_LIMIT);
      if (!confident(a) || !confident(b) || a[0]!.id !== b[0]!.id) {
        card.portraitHints = mergePortraitHints(a, b);
        return;
      }
      card.operator_id = a[0]!.id;
      card.operator_name = a[0]!.name;
      card.operator_candidates = a.slice(0, 3).map((candidate) => ({ ...candidate, source: 'portrait_v1' }));
    });
  }
}

/**
 * Faithful browser port of `scripts/operator_descriptor.py` (`cheap`, `inner`,
 * `cheapInt8`) plus the `equipment_pack.reference_descriptors` int8 quantizer.
 *
 * The Python reference is the source of truth; each step below documents how it
 * maps to the NumPy/PIL original. `cheap()` is deterministic, so a bit-exact
 * match is the acceptance gate (see `ui-next/cv-parity-selftest.html`).
 */
import type { Cv } from './opencv.ts';

export const DIM = 176;
export const NORM_WH = 64;

/** An RGBA raster, matching what a decoded `ImageData` or atlas tile provides. */
export interface RgbaImage {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

/** Build an `ImageData` from bytes (works on the main thread and in workers). */
function toImageData(image: RgbaImage): ImageData {
  if (image.data instanceof ImageData) return image.data;
  // Copy into a fresh ArrayBuffer-backed array so the `ImageData` constructor's
  // `ImageDataArray` (non-shared) constraint is satisfied.
  const copy = new Uint8ClampedArray(image.data.length);
  copy.set(image.data);
  return new ImageData(copy, image.width, image.height);
}

/**
 * `inner(im, pct)` — symmetric crop to the central `pct` fraction of each side.
 *
 *   dx, dy = int(w * (1 - pct) / 2), int(h * (1 - pct) / 2)
 *   im.crop((dx, dy, w - dx, h - dy))
 *
 * `int()` truncates toward zero (same as a bitwise `| 0` here since arguments are
 * non-negative for `pct <= 1`). Returns a new RGBA image; the input is untouched.
 */
export function inner(image: RgbaImage, pct: number): RgbaImage {
  const width = image.width;
  const height = image.height;
  const dx = Math.trunc((width * (1 - pct)) / 2);
  const dy = Math.trunc((height * (1 - pct)) / 2);
  const outW = width - 2 * dx;
  const outH = height - 2 * dy;
  if (outW <= 0 || outH <= 0) throw new Error(`inner: empty crop (${outW}×${outH})`);
  const src = image.data;
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y++) {
    const srcStart = ((y + dy) * width + dx) * 4;
    const dstStart = y * outW * 4;
    out.set(src.subarray(srcStart, srcStart + outW * 4), dstStart);
  }
  return { data: out, width: outW, height: outH };
}

/** `equipment_pack.rank`'s fixed crop: `6%..94%` on each side. */
export function innerEquipment(tile: RgbaImage): RgbaImage {
  const width = tile.width;
  const height = tile.height;
  const left = Math.round(width * 0.06);
  const top = Math.round(height * 0.06);
  const right = Math.round(width * 0.94);
  const bottom = Math.round(height * 0.94);
  // Python uses PIL half-up rounding (`round()`); JS Math.round is half-up too.
  const outW = right - left;
  const outH = bottom - top;
  if (outW <= 0 || outH <= 0) throw new Error(`innerEquipment: empty crop (${outW}×${outH})`);
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y++) {
    const srcStart = ((y + top) * width + left) * 4;
    out.set(tile.data.subarray(srcStart, srcStart + outW * 4), y * outW * 4);
  }
  return { data: out, width: outW, height: outH };
}

/**
 * `np.gradient(g)` (default `edge_order=1`) for a 2-D array stored row-major.
 * Returns `{ gy, gx }` laid out like `g`.
 *
 * numpy's 1st-order scheme, applied along each axis independently:
 *   interior: (f[i+1] - f[i-1]) / 2
 *   first:    f[1] - f[0]
 *   last:     f[-1] - f[-2]
 */
function gradient(g: Float32Array, h: number, w: number): { gy: Float32Array; gx: Float32Array } {
  const gy = new Float32Array(h * w);
  const gx = new Float32Array(h * w);
  if (h > 1) {
    for (let x = 0; x < w; x++) {
      gy[x] = g[w + x]! - g[x]!;
      gy[(h - 1) * w + x] = g[(h - 1) * w + x]! - g[(h - 2) * w + x]!;
    }
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        gy[row + x] = (g[row + w + x]! - g[row - w + x]!) / 2;
      }
    }
  }
  if (w > 1) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      gx[row] = g[row + 1]! - g[row]!;
      gx[row + w - 1] = g[row + w - 1]! - g[row + w - 2]!;
    }
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        gx[row + x] = (g[row + x + 1]! - g[row + x - 1]!) / 2;
      }
    }
  }
  return { gy, gx };
}

function l2NormalizeInPlace(v: Float32Array): void {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i]! * v[i]!;
  const scaled = 1 / (Math.sqrt(sum) + 1e-6);
  for (let i = 0; i < v.length; i++) v[i] = v[i]! * scaled;
}

const RGB_TMP = new Float32Array(NORM_WH * NORM_WH * 3);

// ─────────────────────── PIL-compatible Lanczos-3 resize ───────────────────────
// PIL `Image.LANCZOS` is a separable Lanczos a=3 filter. OpenCV's closest
// `INTER_LANCZOS4` uses a=4 and visibly changes the descriptor ranking, so we
// implement PIL's support/normalisation directly (float64 coefficients).

const LANCZOS_A = 3;

function sinc(x: number): number {
  if (x === 0) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function lanczosWeight(x: number): number {
  if (x <= -LANCZOS_A || x >= LANCZOS_A) return 0;
  return sinc(x) * sinc(x / LANCZOS_A);
}

function resampleHorizontal(src: Float32Array, width: number, height: number, outW: number): Float32Array {
  const scale = width / outW;
  const filterScale = Math.max(1, scale);
  const support = LANCZOS_A * filterScale;
  const out = new Float32Array(outW * height * 3);
  for (let ox = 0; ox < outW; ox++) {
    const center = (ox + 0.5) * scale;
    const start = Math.max(0, Math.floor(center - support + 0.5));
    const end = Math.min(width, Math.ceil(center + support - 0.5));
    const weights: number[] = [];
    let sum = 0;
    for (let i = start; i < end; i++) {
      const w = lanczosWeight((i + 0.5 - center) / filterScale);
      weights.push(w);
      sum += w;
    }
    const norm = sum === 0 ? 1 : 1 / sum;
    for (let y = 0; y < height; y++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = 0; k < weights.length; k++) {
        const p = (y * width + start + k) * 3;
        const w = weights[k]!;
        r += src[p]! * w;
        g += src[p + 1]! * w;
        b += src[p + 2]! * w;
      }
      const o = (y * outW + ox) * 3;
      out[o] = r * norm;
      out[o + 1] = g * norm;
      out[o + 2] = b * norm;
    }
  }
  return out;
}

function resampleVertical(src: Float32Array, width: number, height: number, outH: number): Float32Array {
  const scale = height / outH;
  const filterScale = Math.max(1, scale);
  const support = LANCZOS_A * filterScale;
  const out = new Float32Array(width * outH * 3);
  for (let oy = 0; oy < outH; oy++) {
    const center = (oy + 0.5) * scale;
    const start = Math.max(0, Math.floor(center - support + 0.5));
    const end = Math.min(height, Math.ceil(center + support - 0.5));
    const weights: number[] = [];
    let sum = 0;
    for (let i = start; i < end; i++) {
      const w = lanczosWeight((i + 0.5 - center) / filterScale);
      weights.push(w);
      sum += w;
    }
    const norm = sum === 0 ? 1 : 1 / sum;
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = 0; k < weights.length; k++) {
        const p = ((start + k) * width + x) * 3;
        const w = weights[k]!;
        r += src[p]! * w;
        g += src[p + 1]! * w;
        b += src[p + 2]! * w;
      }
      const o = (oy * width + x) * 3;
      out[o] = r * norm;
      out[o + 1] = g * norm;
      out[o + 2] = b * norm;
    }
  }
  return out;
}

/** Drop alpha, then resize RGB with PIL-compatible Lanczos-3 to `outW×outH`. */
function resizeLanczos3Rgb(
  rgba: Uint8ClampedArray, width: number, height: number, outW: number, outH: number,
): Uint8Array {
  const src = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    src[i * 3] = rgba[i * 4]!;
    src[i * 3 + 1] = rgba[i * 4 + 1]!;
    src[i * 3 + 2] = rgba[i * 4 + 2]!;
  }
  const horizontal = resampleHorizontal(src, width, height, outW);
  const vertical = resampleVertical(horizontal, outW, height, outH);
  const out = new Uint8Array(outW * outH * 3);
  for (let i = 0; i < out.length; i++) {
    const v = Math.round(vertical[i]!);
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return out;
}

/**
 * `cheap(im)` — the 176-D descriptor.
 *
 * Steps (must match Python exactly):
 *   1. RGB, resize to 64×64 with LANCZOS4.
 *      PIL `Image.LANCZOS` is a separable Lanczos filter (a=3, i.e. Lanczos-3).
 *      OpenCV's closest kernel is `INTER_LANCZOS4` (a=4); it is NOT bit-identical
 *      to PIL, so tiny per-pixel LSB differences are expected. Everything after
 *      this step is exact float32 arithmetic.
 *   2. a = rgb / 255 ; g = mean(R, G, B)
 *   3. gy, gx = np.gradient(g) (edge_order=1)
 *   4. mag = hypot(gx, gy) ; ang = (atan2(gy, gx) + PI) % PI
 *   5. 4×4 cells of 16×16, 8 bins: idx = min(int(ang/PI*8), 7); hog[cy][cx][idx] += mag
 *   6. hog /= (||hog|| + 1e-6)
 *   7. colour: reshape (64,64,3)→(4,16,4,16,3) mean over axes (1,3)→4×4×3=48;
 *      subtract mean; /= (||cc|| + 1e-6)
 *   8. v = concat(hog, cc*0.6); final /= (||v|| + 1e-6); Float32Array(176)
 */
export function cheap(_cv: Cv, source: ImageData | RgbaImage): Float32Array {
  const imageData = toImageData(source);
  const px = resizeLanczos3Rgb(imageData.data, imageData.width, imageData.height, NORM_WH, NORM_WH);

    // 1-2. a = rgb/255, g = channel mean.
    const g = new Float32Array(NORM_WH * NORM_WH);
    for (let p = 0; p < g.length; p++) {
      const r = px[p * 3]!;
      const gg = px[p * 3 + 1]!;
      const b = px[p * 3 + 2]!;
      RGB_TMP[p * 3] = r / 255;
      RGB_TMP[p * 3 + 1] = gg / 255;
      RGB_TMP[p * 3 + 2] = b / 255;
      g[p] = (r + gg + b) / 3 / 255;
    }

    // 3. gradients
    const { gy, gx } = gradient(g, NORM_WH, NORM_WH);

    // 4-5. magnitude + orientation histograms per 4×4 cell
    const BINS = 8;
    const CELL = 16;
    const hog = new Float32Array(4 * 4 * BINS);
    for (let cy = 0; cy < 4; cy++) {
      for (let cx = 0; cx < 4; cx++) {
        const hist = (cy * 4 + cx) * BINS;
        for (let yy = 0; yy < CELL; yy++) {
          const row = cy * CELL + yy;
          for (let xx = 0; xx < CELL; xx++) {
            const p = row * NORM_WH + cx * CELL + xx;
            const dx = gx[p]!;
            const dy = gy[p]!;
            const mag = Math.hypot(dx, dy);
            const ang = (Math.atan2(dy, dx) + Math.PI) % Math.PI;
            // int() truncates toward zero; ang is in [0, PI) so this is floor.
            const idx = Math.min(Math.trunc((ang / Math.PI) * BINS), BINS - 1);
            hog[hist + idx] = hog[hist + idx]! + mag;
          }
        }
      }
    }

    // 6. normalize HOG
    l2NormalizeInPlace(hog);

    // 7. colour means over 4×4 blocks, mean-centred, L2-normalized
    const cc = new Float32Array(4 * 4 * 3);
    const counters = new Float32Array(4 * 4 * 3);
    for (let y = 0; y < NORM_WH; y++) {
      for (let x = 0; x < NORM_WH; x++) {
        const p = y * NORM_WH + x;
        const c = (Math.trunc(y / 16) * 4 + Math.trunc(x / 16)) * 3;
        cc[c] = cc[c]! + RGB_TMP[p * 3]!;
        cc[c + 1] = cc[c + 1]! + RGB_TMP[p * 3 + 1]!;
        cc[c + 2] = cc[c + 2]! + RGB_TMP[p * 3 + 2]!;
        counters[c] = counters[c]! + 1;
        counters[c + 1] = counters[c + 1]! + 1;
        counters[c + 2] = counters[c + 2]! + 1;
      }
    }
    let ccMean = 0;
    for (let i = 0; i < cc.length; i++) {
      cc[i] = cc[i]! / counters[i]!;
      ccMean += cc[i]!;
    }
    ccMean /= cc.length;
    for (let i = 0; i < cc.length; i++) cc[i] = cc[i]! - ccMean;
    l2NormalizeInPlace(cc);

    // 8. concat + final normalize, widened to float32 output
    const v = new Float32Array(DIM);
    for (let i = 0; i < hog.length; i++) v[i] = hog[i]!;
    for (let i = 0; i < cc.length; i++) v[hog.length + i] = cc[i]! * 0.6;
    l2NormalizeInPlace(v);
  return v;
}

/**
 * numpy `rint`: round half to even. JS `Math.round` rounds half up, so ties
 * (x.5) are resolved differently. We implement the banker's-rounding rule.
 */
export function rint(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * `np.clip(np.rint(v * 127), -127, 127).astype(np.int8)` — matches both the
 * runtime `cheapInt8` and `equipment_pack.reference_descriptors`' quantizer.
 */
export function cheapInt8(v: Float32Array): Int8Array {
  const out = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) {
    const q = Math.min(127, Math.max(-127, rint(v[i]! * 127)));
    out[i] = q;
  }
  return out;
}

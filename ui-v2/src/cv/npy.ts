/**
 * Minimal NumPy `.npy` (version 1.0) reader for the browser.
 *
 * Only the little-endian, C-ordered 1-D/2-D/3-D arrays produced by the pack
 * builders (`scripts/equipment_pack.py`, `scripts/build-cv-web-assets.py`) are
 * supported:
 *   - `|i1` (int8)            -> Int8Array
 *   - `<f2` (float16)         -> converted to a Float32Array
 *   - `<f4` (float32)         -> Float32Array
 *
 * The parsers mirror `np.load(..., allow_pickle=False)` for these dtypes:
 * the magic `\x93NUMPY`, a JSON-ish header dict (`descr`, `fortran_order`,
 * `shape`) and raw little-endian payload bytes. Fortran-ordered or big-endian
 * arrays are rejected rather than silently mis-read.
 */

export type NpyDtype = '|i1' | '<f2' | '<f4';

export interface NpyArray {
  readonly dtype: NpyDtype;
  readonly shape: number[];
  /** Present for int8 arrays. */
  readonly int8?: Int8Array;
  /** Present for float16/float32 arrays (float16 already widened). */
  readonly float32?: Float32Array;
}

const MAGIC = '\x93NUMPY';

function readMagic(view: DataView, bytes: Uint8Array): void {
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC.charCodeAt(i)) {
      throw new Error(`npy: bad magic at byte ${i}`);
    }
  }
  void view;
}

interface Header {
  readonly descr: string;
  readonly fortranOrder: boolean;
  readonly shape: number[];
}

/** Parse the header dict text (a Python literal containing only str/bool/tuple). */
function parseHeader(text: string): Header {
  const descr = /['"]descr['"]\s*:\s*['"]([^'"]+)['"]/.exec(text);
  const fortran = /['"]fortran_order['"]\s*:\s*(True|False)/.exec(text);
  const shape = /['"]shape['"]\s*:\s*\(([^)]*)\)/.exec(text);
  if (!descr || !fortran || !shape) {
    throw new Error(`npy: unparseable header: ${text}`);
  }
  const dims = shape[1]!
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const value = Number(part);
      if (!Number.isInteger(value) || value < 0) throw new Error(`npy: bad shape dim "${part}"`);
      return value;
    });
  return { descr: descr[1]!, fortranOrder: fortran[1] === 'True', shape: dims };
}

/** Half-precision (IEEE 754 binary16) to double. */
function halfToDouble(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x03ff;
  if (exponent === 0) return sign * fraction * 2 ** -24; // subnormal (and zero)
  if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : NaN;
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}

/**
 * Parse a `.npy` payload.
 * @param buffer ArrayBuffer, or a view whose byteOffset/byteLength select the npy slice.
 */
export function parseNpy(buffer: ArrayBuffer | ArrayBufferView): NpyArray {
  const bytes =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  readMagic(view, bytes);

  const major = bytes[6]!;
  if (major !== 1) {
    throw new Error(`npy: unsupported version ${major}.${bytes[7]!} (only 1.x)`);
  }
  const headerLength = view.getUint16(8, true);
  const headerStart = 10;
  const dataStart = headerStart + headerLength;
  if (dataStart > bytes.byteLength) throw new Error('npy: truncated header');
  const headerText = new TextDecoder('latin1').decode(bytes.subarray(headerStart, dataStart));
  const header = parseHeader(headerText);
  if (header.fortranOrder) throw new Error('npy: fortran_order=True is not supported (C-order only)');

  const count = header.shape.reduce((acc, dim) => acc * dim, 1);
  const payload = bytes.subarray(dataStart);

  switch (header.descr) {
    case '|i1': {
      if (payload.byteLength < count) throw new Error('npy: int8 payload truncated');
      // Copy so the result owns its bytes (the source buffer may be detached later).
      return { dtype: '|i1', shape: header.shape, int8: new Int8Array(payload.slice(0, count).buffer) };
    }
    case '<f4': {
      if (payload.byteLength < count * 4) throw new Error('npy: float32 payload truncated');
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getFloat32(dataStart + i * 4, true);
      return { dtype: '<f4', shape: header.shape, float32: out };
    }
    case '<f2': {
      if (payload.byteLength < count * 2) throw new Error('npy: float16 payload truncated');
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = halfToDouble(view.getUint16(dataStart + i * 2, true));
      return { dtype: '<f2', shape: header.shape, float32: out };
    }
    default:
      throw new Error(`npy: unsupported dtype "${header.descr}"`);
  }
}

/**
 * L2-normalize each row of a matrix in place and return it as float32.
 *
 * Matches the pack loader (`equipment_pack.read_equipment_pack`):
 *   vectors = matrix.astype(np.float32)
 *   vectors /= np.maximum(np.linalg.norm(vectors, axis=2, keepdims=True), 1e-6)
 *
 * `shape` is either `[k, d]` (one row per item) or `[n, k, d]` (packs such as
 * equipment store several reference variants per item). The last axis is the
 * descriptor dimension; every preceding row is normalized independently.
 */
export function normalizeRows(matrix: Float32Array, shape: readonly number[]): Float32Array {
  const dim = shape[shape.length - 1] ?? 0;
  if (dim <= 0 || matrix.length % dim !== 0) {
    throw new Error(`normalizeRows: dimension ${dim} does not divide ${matrix.length}`);
  }
  const rows = matrix.length / dim;
  for (let row = 0; row < rows; row++) {
    const base = row * dim;
    let sum = 0;
    for (let j = 0; j < dim; j++) {
      const v = matrix[base + j]!;
      sum += v * v;
    }
    const norm = Math.max(Math.sqrt(sum), 1e-6);
    for (let j = 0; j < dim; j++) matrix[base + j] = matrix[base + j]! / norm;
  }
  return matrix;
}

/** Convert an int8 descriptor matrix (values −127..127) to normalized float32 rows. */
export function int8ToNormalizedFloat32(int8: Int8Array, shape: readonly number[]): Float32Array {
  const out = new Float32Array(int8.length);
  for (let i = 0; i < int8.length; i++) out[i] = int8[i]!;
  return normalizeRows(out, shape);
}

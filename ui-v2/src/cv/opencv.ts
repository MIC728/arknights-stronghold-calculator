/**
 * Lazy OpenCV.js loader and small Mat helpers.
 *
 * `scripts/build-cv-web-assets.py` copies the single-file OpenCV build to
 * `public/cv/opencv/opencv.js`. We load that same file at runtime (rather than
 * bundling `@techstark/opencv-js`) so the ~13 MB wasm glue is fetched once and
 * shared by the main thread and the CV worker.
 *
 * Memory model: every function here that returns a `Mat` ALLOCATES — the caller
 * MUST call `.delete()` on it (ideally in a `try/finally`). Inputs are never
 * deleted by these helpers.
 *
 * Types: we import the package's `CV` type for authority, but treat the global
 * as opaque and narrow the handful of functions/constants we use with local
 * interfaces. This keeps callers type-safe without `any` at call sites.
 */
import type { CV } from '@techstark/opencv-js';

/** A `cv.Mat` instance (reference-counted embind object; must be `delete()`d). */
export interface CvMat {
  readonly rows: number;
  readonly cols: number;
  /** RGBA (4-channel, CV_8U) backing store. */
  readonly data: Uint8Array;
  /** Float32 backing store (CV_32F mats). */
  readonly data32F?: Float32Array;
  /** Float64 backing store (CV_64F mats, e.g. `estimateAffine2D` output). */
  readonly data64F?: Float64Array;
  type(): number;
  delete(): void;
  isDeleted?(): boolean;
}

/** The subset of the OpenCV namespace this module (and identity code) touches. */
export interface Cv {
  readonly Mat: {
    new (): CvMat;
  };
  readonly MatVector?: new () => { size(): number; get(i: number): CvMat; delete(): void };
  readonly Size: new (width: number, height: number) => unknown;
  readonly COLOR_RGBA2RGB: number;
  readonly COLOR_RGB2RGBA: number;
  readonly COLOR_RGB2GRAY: number;
  readonly COLOR_RGB2HSV: number;
  readonly INTER_LANCZOS4: number;
  readonly INTER_AREA: number;
  readonly INTER_LINEAR: number;
  readonly INTER_CUBIC: number;
  readonly THRESH_BINARY: number;
  readonly THRESH_BINARY_INV: number;
  matFromImageData(imageData: ImageData): CvMat;
  imread(canvasOrId: HTMLCanvasElement | string): CvMat;
  imshow(canvasOrId: HTMLCanvasElement | string, mat: CvMat): void;
  cvtColor(src: CvMat, dst: CvMat, code: number, dstCn?: number): void;
  resize(src: CvMat, dst: CvMat, dsize: unknown, fx?: number, fy?: number, interpolation?: number): void;
  threshold(src: CvMat, dst: CvMat, thresh: number, maxval: number, type: number): number;
  findNonZero(src: CvMat, idx: CvMat): void;
  norm(src: CvMat, src2?: CvMat, normType?: number): number;
  getTickCount?(): number;
}

const OPENCV_URL = '/cv/opencv/opencv.js';

let loadPromise: Promise<Cv> | null = null;

/**
 * The Emscripten/Promise-like object the wasm build installs on the global.
 * `@techstark/opencv-js` already declares `globalThis.cv: CV & { FS }`, but at
 * runtime (before init) it is a thenable with an `onRuntimeInitialized` hook, so
 * we read/write it through an opaque cast.
 */
type CvGlobal = (Promise<Cv> & { onRuntimeInitialized?: () => void; calledRun?: boolean }) | Cv | undefined;

function getGlobalCv(): CvGlobal {
  return (globalThis as unknown as { cv?: CvGlobal }).cv;
}

function setGlobalCv(cv: Cv): void {
  (globalThis as unknown as { cv?: Cv }).cv = cv;
}

function injectScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`failed to load ${src}`));
    document.head.appendChild(script);
  });
}

/**
 * A module worker cannot `import()` the classic UMD OpenCV bundle directly:
 * its top-level `this` is undefined and its CommonJS `Module` assignment is
 * strict-mode illegal. Fetch it and run it as a non-strict function with a
 * CommonJS shim instead; the UMD then publishes the initialized module on
 * `globalThis.cv`, which the normal `resolveGlobal()` path consumes.
 */
async function injectWorkerScript(src: string): Promise<void> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`failed to load ${src}: HTTP ${response.status}`);
  const source = await response.text();
  const moduleShim: { exports: unknown } = { exports: {} };
  const factory = new Function(
    'globalThis', 'self', 'module', 'exports', 'define',
    source,
  );
  factory(globalThis, self, moduleShim, moduleShim.exports, undefined);
  const candidate = (globalThis as unknown as { cv?: Cv }).cv
    ?? (moduleShim.exports as Cv | undefined);
  if (!candidate) throw new Error(`opencv: ${src} did not expose a module`);
  setGlobalCv(candidate);
}

/**
 * Resolve the raw `cv` global into a ready module. The build may expose:
 *   - a Promise (or thenable) that resolves to the module, or
 *   - a plain object that signals readiness via `onRuntimeInitialized`.
 * We handle both, and also the already-initialised case (`calledRun`).
 */
function resolveGlobal(): Promise<Cv> {
  const globalCv = getGlobalCv();
  if (!globalCv) return Promise.reject(new Error('opencv: global `cv` missing after script load'));

  // Thenable form: `cv` is a Promise (with an optional onRuntimeInitialized hook).
  const asPromise = globalCv as Promise<Cv>;
  if (typeof asPromise.then === 'function') {
    return Promise.resolve(asPromise as unknown as Promise<Cv>);
  }

  const module = globalCv as Cv & { calledRun?: boolean; onRuntimeInitialized?: () => void };
  if (module.calledRun) return Promise.resolve(module);
  return new Promise<Cv>((resolve) => {
    module.onRuntimeInitialized = () => resolve(module);
  });
}

/** Lazily load (once) and return the initialised OpenCV module. */
export function loadOpenCv(): Promise<Cv> {
  if (!loadPromise) {
    loadPromise = (async () => {
      if (typeof document === 'undefined') {
        // Load the classic UMD bundle as a script in the worker; see
        // injectWorkerScript() for why a direct import() is not compatible.
        if (!getGlobalCv()) {
          const url = new URL(OPENCV_URL, self.location.origin).href;
          await injectWorkerScript(url);
        }
      } else if (!getGlobalCv()) {
        await injectScript(OPENCV_URL);
      }
      const ready = await resolveGlobal();
      setGlobalCv(ready);
      return ready;
    })().catch((error: unknown) => {
      loadPromise = null; // allow a retry after a transient failure
      throw error;
    });
  }
  return loadPromise;
}

/**
 * Wrap an `ImageData` as an RGBA `CvMat` (thin wrapper over `cv.matFromImageData`).
 * The returned Mat borrows no ownership of `imageData`; caller must delete it.
 */
export function imageDataToRgbaMat(cv: Cv, imageData: ImageData): CvMat {
  return cv.matFromImageData(imageData);
}

/**
 * Drop alpha: RGBA → RGB (`cv.COLOR_RGBA2RGB`). Allocates a new 3-channel Mat.
 */
export function rgbaToRgbMat(cv: Cv, rgbaMat: CvMat): CvMat {
  const rgb = new cv.Mat();
  try {
    cv.cvtColor(rgbaMat, rgb, cv.COLOR_RGBA2RGB);
  } catch (error) {
    rgb.delete();
    throw error;
  }
  return rgb;
}

/**
 * Resize an RGB (or any) Mat to `w × h`. Allocates; caller must delete.
 * `interpolation` is an OpenCV `INTER_*` constant; for PIL-parity pass
 * `cv.INTER_LANCZOS4` (PIL `LANCZOS` ≈ Lanczos-3).
 */
export function resizeRgb(cv: Cv, rgbMat: CvMat, w: number, h: number, interpolation: number): CvMat {
  const out = new cv.Mat();
  try {
    cv.resize(rgbMat, out, new cv.Size(w, h), 0, 0, interpolation);
  } catch (error) {
    out.delete();
    throw error;
  }
  return out;
}

/**
 * Copy a CV_8U 4-channel (RGBA) Mat into a fresh `ImageData`. Allocates a new
 * `ImageData` (plain JS, no Mat to free).
 */
export function matToRgbaBytes(_cv: Cv, mat: CvMat): Uint8ClampedArray {
  // Copy so the bytes survive `mat.delete()`.
  return new Uint8ClampedArray(mat.data);
}

/** Copy a CV_8U 4-channel Mat into a `ImageData` width×height. */
export function matToImageData(mat: CvMat): ImageData {
  if (mat.data.length !== mat.rows * mat.cols * 4) {
    throw new Error(`matToImageData: expected RGBA, got ${mat.data.length} bytes for ${mat.rows}×${mat.cols}`);
  }
  return new ImageData(new Uint8ClampedArray(mat.data), mat.cols, mat.rows);
}

/**
 * Read a CV_32F Mat (single-channel or multi-channel) as a `Float32Array`
 * copy — used by colour/feature math that wants raw `.astype(np.float32)`
 * semantics. The channel count is `data32F.length / (rows * cols)`.
 */
export function matToRgbFloat(mat: CvMat): Float32Array {
  const data = mat.data32F;
  if (!data) throw new Error('matToRgbFloat: Mat is not CV_32F');
  return new Float32Array(data);
}

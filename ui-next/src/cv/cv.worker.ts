/**
 * Web Worker entry for browser CV: detection and full recognition.
 */
import { detectBlob } from './detector.ts';
import type { DetectOptions, Detection } from './detector.ts';
import type { CvResponse } from '../api/cv.ts';
import { prewarmRecognition, recognize, UnsupportedScreenshot } from './recognize.ts';
import type { Config } from './recognize.ts';

export interface CvDetectRequest {
  readonly id: number;
  readonly type: 'detect';
  readonly buffer: ArrayBuffer;
  readonly mime: string;
  readonly options?: DetectOptions;
}

export interface CvRecognizeRequest {
  readonly id: number;
  readonly type: 'recognize';
  readonly buffer: ArrayBuffer;
  readonly mime: string;
  readonly config?: Partial<Config>;
}

interface CvPrewarmRequest {
  readonly id: number;
  readonly type: 'prewarm';
}

export type CvWorkerRequest = CvDetectRequest | CvRecognizeRequest | CvPrewarmRequest;

export type CvWorkerResponse =
  | { readonly id: number; readonly ok: true; readonly type: 'prewarm' }
  | { readonly id: number; readonly ok: true; readonly type: 'detect'; readonly detections: Detection[] }
  | { readonly id: number; readonly ok: true; readonly type: 'recognize'; readonly response: CvResponse; readonly elapsedMs: number }
  | { readonly id: number; readonly ok: false; readonly unsupported?: boolean; readonly error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<CvWorkerRequest>) => void) | null;
  postMessage(message: CvWorkerResponse): void;
}

const scope = self as unknown as WorkerScope;
let queuedImages = 0;

async function handle(msg: CvWorkerRequest): Promise<CvWorkerResponse> {
  try {
    if (msg.type === 'prewarm') {
      await prewarmRecognition(() => queuedImages === 0);
      return { id: msg.id, ok: true, type: 'prewarm' };
    }
    if (msg.type === 'detect') {
      const detections = await detectBlob(new Blob([msg.buffer], { type: msg.mime }), msg.options);
      return { id: msg.id, ok: true, type: 'detect', detections };
    }

    const bitmap = await createImageBitmap(new Blob([msg.buffer], { type: msg.mime }), {
      imageOrientation: 'from-image',
    });
    try {
      const t0 = performance.now();
      const response = await recognize(bitmap, msg.config);
      return { id: msg.id, ok: true, type: 'recognize', response, elapsedMs: performance.now() - t0 };
    } catch (error) {
      if (error instanceof UnsupportedScreenshot) {
        return { id: msg.id, ok: false, unsupported: true, error: error.message };
      }
      throw error;
    } finally {
      bitmap.close();
    }
  } catch (error) {
    return { id: msg.id, ok: false, error: String((error as Error)?.message ?? error) };
  }
}

let queue = Promise.resolve();
scope.onmessage = ({ data }) => {
  if (data.type === 'prewarm') {
    // Recognition waits on each shared runtime only when it needs it.
    void handle(data).then((response) => scope.postMessage(response));
    return;
  }
  queuedImages++;
  queue = queue.then(async () => {
    try {
      scope.postMessage(await handle(data));
    } finally {
      queuedImages--;
    }
  });
};

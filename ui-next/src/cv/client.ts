/**
 * Main-thread client for the CV Web Worker.
 *
 * One long-lived worker owns ORT + OpenCV + asset caches. Requests are
 * serialized by the worker itself; this client only adds ids, timeouts and
 * crash recovery (a wasm trap can poison the module, so we terminate it).
 */
import type { CvResponse } from '../api/cv.ts';
import type { DetectOptions, Detection } from './detector.ts';
import type { Config } from './recognize.ts';

/** Thrown for valid-but-unsupported screenshots (must NOT fall back to backend). */
export class CvUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CvUnsupportedError';
  }
}

interface CvWorkerReply {
  readonly id: number;
  readonly ok: boolean;
  readonly unsupported?: boolean;
  readonly error?: string;
  readonly detections?: Detection[];
  readonly response?: CvResponse;
  readonly elapsedMs?: number;
}

interface Pending {
  readonly resolve: (value: CvWorkerReply) => void;
  readonly reject: (reason: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const BACKGROUND_RELEASE_MS = 30_000;

export class CvClient {
  private worker: Worker | null = null;
  private warming: Promise<void> | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private backgroundTimer: ReturnType<typeof setTimeout> | undefined;

  private ensure(): Worker {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') throw new Error('当前环境不支持 Web Worker');
    const worker = new Worker(new URL('./cv.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<CvWorkerReply>) => {
      const msg = event.data;
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      this.scheduleBackgroundRelease();
      if (msg.ok) pending.resolve(msg);
      else if (msg.unsupported) pending.reject(new CvUnsupportedError(msg.error ?? '无法识别的截图'));
      else pending.reject(new Error(msg.error ?? 'CV Worker 返回错误'));
    };
    worker.onerror = (event) => {
      const error = new Error(event.message || 'CV Worker 崩溃');
      this.failAll(error);
      this.dispose();
    };
    this.worker = worker;
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.scheduleBackgroundRelease);
    return worker;
  }

  private scheduleBackgroundRelease = (): void => {
    clearTimeout(this.backgroundTimer);
    this.backgroundTimer = undefined;
    if (!this.worker || this.pending.size || typeof document === 'undefined' || !document.hidden) return;
    this.backgroundTimer = setTimeout(() => {
      if (document.hidden && this.pending.size === 0) this.dispose();
    }, BACKGROUND_RELEASE_MS);
  };

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private request(
    message: Record<string, unknown>, transfer: Transferable[], timeoutMs: number, recycleOnTimeout = true,
  ): Promise<CvWorkerReply> {
    const worker = this.ensure();
    const id = ++this.seq;
    return new Promise<CvWorkerReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // A timeout usually means a wasm trap/hang; recycle the worker.
        if (recycleOnTimeout) this.dispose();
        else this.scheduleBackgroundRelease();
        reject(new Error(`CV Worker 超时（${Math.round(timeoutMs / 1000)} 秒）`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.scheduleBackgroundRelease();
      worker.postMessage({ ...message, id }, transfer);
    });
  }

  prewarm(): Promise<void> {
    if (this.warming) return this.warming;
    // Background warm-up may time out independently of an active import.
    const warm = (async () => { await this.request({ type: 'prewarm' }, [], 120_000, false); })();
    this.warming = warm;
    void warm.catch(() => { if (this.warming === warm) this.warming = null; });
    return warm;
  }

  async detect(buffer: ArrayBuffer, mime: string, options?: DetectOptions): Promise<Detection[]> {
    const reply = await this.request({ type: 'detect', buffer, mime, options }, [buffer], 120_000);
    if (!reply.detections) throw new Error('CV Worker 未返回检测结果');
    return reply.detections;
  }

  async recognize(buffer: ArrayBuffer, mime: string, config?: Partial<Config>): Promise<CvResponse> {
    const reply = await this.request({ type: 'recognize', buffer, mime, config }, [buffer], 240_000);
    if (!reply.response) throw new Error('CV Worker 未返回识别结果');
    return reply.response;
  }

  dispose(): void {
    clearTimeout(this.backgroundTimer);
    this.backgroundTimer = undefined;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.scheduleBackgroundRelease);
    this.warming = null;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.failAll(new Error('CV Worker 已终止'));
  }
}

let client: CvClient | null = null;

export function getCvClient(): CvClient {
  return (client ??= new CvClient());
}

export function resetCvClient(): void {
  client?.dispose();
  client = null;
}

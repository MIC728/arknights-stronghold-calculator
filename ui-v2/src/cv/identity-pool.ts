/**
 * Short-lived pool of identity Web Workers.
 *
 * The main CV worker (`cv.worker.ts`) runs detect + covenants on its own
 * thread; this pool spreads the (independently-computable) per-card /
 * per-equipment identity tasks across a few worker threads with a dynamic
 * work-stealing queue, so a few slow cards don't tail-end the phase.
 *
 * Design notes:
 *   - Each worker owns an OpenCV WASM heap. Only start on report detection,
 *     and reuse workers for a short burst of imports before reclaiming them.
 *   - Pool size: mobile 2, desktop 3, capped by hardwareConcurrency - 1.
 *   - For tiny jobs (< 3 tasks) we skip the pool entirely and let the caller
 *     use the serial path.
 *   - The full-image `rgb` is structured-cloned into each worker (~5 MB each)
 *     per job. Acceptable for now; SharedArrayBuffer is a later optimization.
 *   - Any worker error or task timeout rejects the whole job; the caller
 *     (`readReportIdentities`) then falls back to its serial path.
 *   - Each worker has at most ONE in-flight request. Replies are validated
 *     against the expected type + jobId/taskId; a late/duplicate reply is
 *     ignored instead of resolving another worker's task.
 *
 * ── Nested worker creation in Vite ──────────────────────────────────────────
 * This pool is itself imported/running inside the main CV worker, so we are
 * creating a worker from within a worker. We use Vite's dedicated
 * `?worker` constructor import (`new IdentityWorker()`), which works for
 * workers-of-workers in `build` and `dev` with `worker.format: 'es'` (the
 * project's config). If it ever fails, the caller's try/catch falls back to
 * serial recognition, so recognition is never lost.
 */
import IdentityWorkerCtor from './cv-identity.worker.ts?worker';
import type { Config, CardItem, EquipmentItem } from './recognize.ts';
import type { CvScene } from '../api/cv.ts';
import type { IdentityWorkerRequest, IdentityWorkerResponse } from './cv-identity.worker.ts';
import type { IdentityReferences } from './identity.ts';
import { logTiming, now } from './perf.ts';

const TASK_TIMEOUT_MS = 90_000;
const IDLE_RELEASE_MS = 300_000;

/** Minimum number of tasks worth parallelizing; below this we go serial. */
export const MIN_PARALLEL_TASKS = 3;

export interface IdentityPoolRunInput {
  readonly rgb: ImageData;
  readonly cards: CardItem[];
  /** Occupied equipment only (slots + inventory), in serial-path order. */
  readonly equipment: EquipmentItem[];
  readonly slotSet: ReadonlySet<EquipmentItem>;
  readonly layout: CvScene;
  readonly config: Config;
  readonly references?: Promise<IdentityReferences>;
}

export interface IdentityPoolRunResult {
  readonly cards: readonly { index: number; card: CardItem }[];
  readonly equipment: readonly { index: number; item: EquipmentItem }[];
  readonly workers: number;
}

type Task =
  | { readonly kind: 'operator'; readonly index: number; readonly card: CardItem }
  | { readonly kind: 'equipment'; readonly index: number; readonly item: EquipmentItem; readonly inSlot: boolean };

type ExpectedReply = 'ready' | 'job-ready' | 'task-result';

interface Pending {
  readonly expected: ExpectedReply;
  readonly jobId?: number;
  readonly taskId?: number;
  readonly resolve: (result: IdentityWorkerResponse) => void;
  readonly reject: (reason: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function isMobilePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const data = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  if (data?.mobile !== undefined) return data.mobile;
  if (/Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(navigator.userAgent)) return true;
  // iPadOS 13+ reports a desktop Mac user agent.
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

function poolSize(): number {
  const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  const desired = isMobilePlatform() ? 2 : 3;
  return Math.min(desired, Math.max(1, cores - 1));
}

export class IdentityPool {
  private slots: Worker[] = [];
  private ready: Promise<void> | null = null;
  private disabled = false;
  private running = false;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;
  private jobSeq = 0;
  /** One pending request per worker: the pool never sends a second task before the first replies. */
  private readonly workerPending = new Map<Worker, Pending>();

  /** Idempotent warm-up: spawn workers and wait for each to report `ready`. */
  warm(): Promise<void> {
    if (this.disabled) return Promise.reject(new Error('identity pool disabled'));
    if (this.ready) return this.ready;
    this.ready = this.spawn().then(() => this.releaseWhenIdle()).catch((error: unknown) => {
      this.disabled = true;
      this.terminate();
      throw error;
    });
    return this.ready;
  }

  private async spawn(): Promise<void> {
    await Promise.all(Array.from({ length: poolSize() }, async () => {
      const worker = new IdentityWorkerCtor();
      this.slots.push(worker);
      worker.onmessage = (event: MessageEvent<IdentityWorkerResponse>) => this.onMessage(worker, event.data);
      worker.onerror = (event) => {
        this.failAll(new Error(event.message || 'identity worker crashed'));
      };
      await this.sendAndWait(worker, { type: 'init' });
    }));
  }

  private releaseWhenIdle(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = !this.running && this.slots.length
      ? setTimeout(() => this.dispose(), IDLE_RELEASE_MS)
      : undefined;
  }

  /** Post a message and resolve when the matching reply arrives. */
  private sendAndWait(worker: Worker, message: IdentityWorkerRequest): Promise<IdentityWorkerResponse> {
    return new Promise<IdentityWorkerResponse>((resolve, reject) => {
      if (!this.slots.includes(worker)) {
        reject(new Error('identity worker not in pool'));
        return;
      }

      // The pool should never issue a second request to a busy worker. If it
      // happens, fail the previous one instead of silently mixing replies.
      const previous = this.workerPending.get(worker);
      if (previous) {
        clearTimeout(previous.timer);
        this.workerPending.delete(worker);
        previous.reject(new Error('identity worker request superseded'));
      }

      const expected: ExpectedReply =
        message.type === 'init' ? 'ready' : message.type === 'job-start' ? 'job-ready' : 'task-result';
      const jobId = 'jobId' in message ? message.jobId : undefined;
      const taskId = 'taskId' in message ? message.taskId : undefined;
      const timer = setTimeout(() => {
        const current = this.workerPending.get(worker);
        if (current?.timer === timer) this.workerPending.delete(worker);
        reject(new Error(`identity worker ${message.type} timeout`));
      }, TASK_TIMEOUT_MS);

      this.workerPending.set(worker, { expected, jobId, taskId, resolve, reject, timer });
      worker.postMessage(message);
    });
  }

  private onMessage(worker: Worker, msg: IdentityWorkerResponse): void {
    const pending = this.workerPending.get(worker);
    if (!pending) return; // late/duplicate reply

    if (msg.type === 'error') {
      this.workerPending.delete(worker);
      clearTimeout(pending.timer);
      pending.reject(new Error(msg.error));
      return;
    }

    if (msg.type !== pending.expected) return;
    if (pending.expected === 'job-ready' && ('jobId' in msg ? msg.jobId : undefined) !== pending.jobId) return;
    if (pending.expected === 'task-result') {
      if (!('jobId' in msg) || !('taskId' in msg)) return;
      if (msg.jobId !== pending.jobId || msg.taskId !== pending.taskId) return;
    }

    this.workerPending.delete(worker);
    clearTimeout(pending.timer);
    pending.resolve(msg);
  }

  private failAll(error: Error): void {
    for (const pending of this.workerPending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.workerPending.clear();
  }

  /**
   * Run one identity job across the pool with a dynamic per-task dispatch loop.
   * Each idle worker pulls the next task; a slow task never blocks others.
   */
  async run(input: IdentityPoolRunInput): Promise<IdentityPoolRunResult> {
    if (this.disabled) throw new Error('identity pool disabled');
    this.running = true;
    this.releaseWhenIdle();
    const jobId = ++this.jobSeq;

    try {
      const tPrepare = now();
      const [, references] = await Promise.all([this.warm(), input.references]);
      logTiming('identity.pool.prepare', tPrepare, { sharedSift: !!references?.sift, headRows: references?.heads?.keys.length ?? 0 });
      if (this.slots.length === 0) throw new Error('identity pool has no workers');

      // Hand the full image to each worker (structured clone per worker).
      const packs = {
        operators: input.cards.some((card) => !card.operator_id),
        equipment: input.equipment.length > 0,
        digits: input.layout === 'web_report' && input.cards.length > 0,
      };
      const tDistribute = now();
      await Promise.all(
        this.slots.map((worker) =>
          this.sendAndWait(
            worker,
            { type: 'job-start', jobId, rgb: input.rgb, layout: input.layout, config: input.config, references, packs },
          ),
        ),
      );
      logTiming('identity.pool.distribute', tDistribute);

      const tasks: Task[] = [
        ...input.cards.map((card, index): Task => ({ kind: 'operator', index, card })),
        ...input.equipment.map((item, index): Task => ({ kind: 'equipment', index, item, inSlot: input.slotSet.has(item) })),
      ];

      const cards: { index: number; card: CardItem }[] = [];
      const equipment: { index: number; item: EquipmentItem }[] = [];

      let next = 0;
      const drain = async (worker: Worker): Promise<void> => {
        while (true) {
          const at = next++;
          if (at >= tasks.length) return;
          const task = tasks[at]!;
          const taskId = ++this.seq;
          const message: IdentityWorkerRequest =
            task.kind === 'operator'
              ? { type: 'task', jobId, taskId, kind: 'operator', index: task.index, card: task.card }
              : { type: 'task', jobId, taskId, kind: 'equipment', index: task.index, item: task.item, inSlot: task.inSlot };
          const reply = await this.sendAndWait(worker, message);
          if (reply.type === 'task-result') {
            if (reply.kind === 'operator') cards.push({ index: reply.index, card: reply.card });
            else equipment.push({ index: reply.index, item: reply.item });
          }
        }
      };
      await Promise.all(this.slots.map((worker) => drain(worker)));

      cards.sort((a, b) => a.index - b.index);
      equipment.sort((a, b) => a.index - b.index);
      return { cards, equipment, workers: this.slots.length };
    } finally {
      // Best-effort: tell every worker to drop the shared image.
      for (const worker of this.slots) {
        try {
          worker.postMessage({ type: 'job-end', jobId } satisfies IdentityWorkerRequest);
        } catch {
          /* ignore */
        }
      }
      this.running = false;
      this.releaseWhenIdle();
    }
  }

  /** Terminate workers without changing the disabled flag (warm-up failure path). */
  private terminate(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.failAll(new Error('identity pool terminated'));
    for (const worker of this.slots) worker.terminate();
    this.slots = [];
    this.workerPending.clear();
    this.ready = null;
  }

  /** Terminate all workers and clear pending state. */
  dispose(): void {
    this.terminate();
    this.disabled = false;
  }
}

let pool: IdentityPool | null = null;

export function getIdentityPool(): IdentityPool {
  return (pool ??= new IdentityPool());
}

export function resetIdentityPool(): void {
  pool?.dispose();
  pool = null;
}

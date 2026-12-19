/**
 * Identity Web Worker.
 *
 * Owns only OpenCV + the operator/equipment/digit packs and runs per-task
 * identity matching (`readOperatorIdentity` / `readEquipmentIdentity`) against
 * a shared full-image `rgb` that the main CV worker ships in `job-start`.
 *
 * It deliberately NEVER imports/calls `detect` / `loadModel` (the ORT session)
 * — only `recognize.ts`'s pure identity helpers — so no ONNX wasm/model is
 * loaded here. Results are structured-cloned back, so the main worker merges
 * them by index; recognition output is identical to the serial path.
 */
import { loadDigits, loadEquipmentPack, loadOperatorPack } from './assets.ts';
import type { IdentityReferences } from './identity.ts';
import type { Cv } from './opencv.ts';
import { loadOpenCv } from './opencv.ts';
import type { Config, CardItem, EquipmentItem } from './recognize.ts';
import { readEquipmentIdentity, readOperatorIdentity } from './recognize.ts';
import { logTiming, now } from './perf.ts';
import type { CvScene } from '../api/cv.ts';

export interface IdentityWorkerPacks {
  readonly operators: boolean;
  readonly equipment: boolean;
  readonly digits: boolean;
}

/** Messages sent from the pool to this worker. */
export type IdentityWorkerRequest =
  | { readonly type: 'init' }
  | {
    readonly type: 'job-start';
    readonly jobId: number;
    readonly rgb: ImageData;
    readonly layout: CvScene;
    readonly config: Config;
    readonly references?: IdentityReferences;
    readonly packs?: IdentityWorkerPacks;
  }
  | {
    readonly type: 'task';
    readonly jobId: number;
    readonly taskId: number;
    readonly kind: 'operator';
    readonly index: number;
    readonly card: CardItem;
  }
  | {
    readonly type: 'task';
    readonly jobId: number;
    readonly taskId: number;
    readonly kind: 'equipment';
    readonly index: number;
    readonly item: EquipmentItem;
    readonly inSlot: boolean;
  }
  | { readonly type: 'job-end'; readonly jobId: number };

/** Messages sent back to the pool. */
export type IdentityWorkerResponse =
  | { readonly type: 'ready' }
  | { readonly type: 'job-ready'; readonly jobId: number }
  | {
    readonly type: 'task-result';
    readonly jobId: number;
    readonly taskId: number;
    readonly kind: 'operator';
    readonly index: number;
    readonly card: CardItem;
  }
  | {
    readonly type: 'task-result';
    readonly jobId: number;
    readonly taskId: number;
    readonly kind: 'equipment';
    readonly index: number;
    readonly item: EquipmentItem;
  }
  | { readonly type: 'error'; readonly jobId?: number; readonly taskId?: number; readonly error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<IdentityWorkerRequest>) => void) | null;
  postMessage(message: IdentityWorkerResponse): void;
}

const scope = self as unknown as WorkerScope;

let cvPromise: Promise<Cv> | null = null;
let job: Extract<IdentityWorkerRequest, { type: 'job-start' }> | null = null;

/** Init is serialized so we don't double-load packs under a burst of inits. */
let readyPromise: Promise<void> | null = null;

function ensureReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      cvPromise ??= loadOpenCv();
      await cvPromise;
    })().catch((error: unknown) => {
      readyPromise = null; // allow a retry after a transient failure
      throw error;
    });
  }
  return readyPromise;
}

async function handleTask(req: Extract<IdentityWorkerRequest, { type: 'task' }>): Promise<IdentityWorkerResponse> {
  const cv = await (cvPromise ??= loadOpenCv());
  if (!job || job.jobId !== req.jobId) throw new Error(`identity worker: unknown job ${req.jobId}`);

  if (req.kind === 'operator') {
    const t0 = now();
    await readOperatorIdentity(cv, job.rgb, req.card, job.layout, job.config, job.references);
    logTiming('identity.card', t0, { bbox: req.card.bbox.join(','), id: req.card.operator_id ?? '-', worker: true });
    return { type: 'task-result', jobId: req.jobId, taskId: req.taskId, kind: 'operator', index: req.index, card: req.card };
  }

  const t0 = now();
  await readEquipmentIdentity(cv, job.rgb, req.item, job.config, req.inSlot);
  logTiming('identity.equipment', t0, { bbox: req.item.bbox.join(','), id: req.item.equipment_id ?? '-', worker: true });
  return { type: 'task-result', jobId: req.jobId, taskId: req.taskId, kind: 'equipment', index: req.index, item: req.item };
}

let queue = Promise.resolve();

scope.onmessage = ({ data }) => {
  // Serialize messages per worker: init -> job-start -> task(s) -> job-end.
  // The pool only sends one task at a time, but this also protects against
  // message reordering and accidental concurrent OpenCV calls.
  queue = queue.then(async () => {
    try {
      switch (data.type) {
        case 'init':
          await ensureReady();
          scope.postMessage({ type: 'ready' });
          return;
        case 'job-start': {
          // A new job replaces any previous one; the pool only starts a job
          // after the prior one ended. Load only the packs this job uses.
          job = data;
          const loads: Promise<unknown>[] = [];
          if (data.packs?.operators) loads.push(loadOperatorPack());
          if (data.packs?.equipment) loads.push(loadEquipmentPack());
          if (data.packs?.digits) loads.push(loadDigits());
          if (loads.length) await Promise.all(loads);
          scope.postMessage({ type: 'job-ready', jobId: data.jobId });
          return;
        }
        case 'task':
          scope.postMessage(await handleTask(data));
          return;
        case 'job-end':
          if (job && job.jobId === data.jobId) job = null;
          return;
      }
    } catch (error) {
      const jobId = 'jobId' in data ? data.jobId : undefined;
      const taskId = 'taskId' in data ? data.taskId : undefined;
      scope.postMessage({ type: 'error', jobId, taskId, error: String((error as Error)?.message ?? error) });
    }
  });
};

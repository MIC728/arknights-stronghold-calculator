/**
 * 一次性结算：在临时 module Worker 里跑 evaluateDraft，失败时回退主线程。
 * 用于「加入比较」时按需重算当前工作区，不阻塞主 UI。
 */
import { evaluateDraft } from '../api/engine.ts';
import type { EvaluateResult, ScenarioSettings } from '../api/engine.ts';
import type { Draft } from '../state/draft.ts';
import type { CalculationJob, CalculationReply } from '../calculation.worker.ts';

const TIMEOUT_MS = 30_000;

function evaluateOnMainThread(draft: Draft, settings: ScenarioSettings): EvaluateResult {
  return evaluateDraft(draft, settings);
}

/**
 * 跑一次 evaluateDraft。优先用临时 Worker；构造失败或报错时回退主线程。
 * 引擎错误、超时一律 reject 可读信息，并保证 terminate()。
 */
export function evaluateOnce(draft: Draft, settings: ScenarioSettings): Promise<EvaluateResult> {
  return new Promise<EvaluateResult>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('../calculation.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      // 无法构造 Worker：直接主线程结算。
      try {
        resolve(evaluateOnMainThread(draft, settings));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
      return;
    }

    const id = Math.floor(Math.random() * 2 ** 31);
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(new Error('结算超时（30 秒），请检查编队后重试。'));
    }, TIMEOUT_MS);

    function finish(fn: () => void) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      fn();
    }

    function fallbackToMainThread(engineError?: string) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      try {
        resolve(evaluateOnMainThread(draft, settings));
      } catch (error) {
        reject(new Error(engineError ?? (error instanceof Error ? error.message : String(error))));
      }
    }

    worker.onerror = () => fallbackToMainThread();
    worker.onmessageerror = () => fallbackToMainThread();
    worker.onmessage = ({ data }: MessageEvent<CalculationReply>) => {
      if (!data || data.id !== id) return;
      if ('result' in data) {
        finish(() => resolve(data.result));
      } else {
        finish(() => reject(new Error(data.error || '引擎结算失败。')));
      }
    };

    worker.postMessage({ id, draft, settings } satisfies CalculationJob);
  });
}

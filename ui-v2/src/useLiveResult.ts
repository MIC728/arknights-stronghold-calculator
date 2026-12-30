import { useEffect, useRef, useState } from 'react';
import { evaluateDraft } from './api/engine.ts';
import type { EvaluateResult, ScenarioSettings } from './api/engine.ts';
import type { Draft } from './state/draft.ts';
import type { CalculationJob, CalculationReply } from './calculation.worker.ts';

interface Snapshot {
  draft: Draft;
  settings: ScenarioSettings;
  revision: number;
  result?: EvaluateResult;
  error?: string;
}

export function useLiveResult(draft: Draft, settings: ScenarioSettings) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [revision, setRevision] = useState(0);
  const workerRef = useRef<Worker | null>(null);
  // While one simulation runs, keep only the newest unsent configuration.
  const queued = useRef<(() => void) | null>(null);
  const useFallback = useRef(false);
  const jobId = useRef(0);
  const hasOperators = draft.members.some((member) => member.operatorId);

  function refresh() {
    queued.current = null;
    workerRef.current?.terminate();
    workerRef.current = null;
    useFallback.current = false;
    setRevision((value) => value + 1);
  }

  useEffect(() => () => {
    queued.current = null;
    workerRef.current?.terminate();
    workerRef.current = null;
  }, []);

  useEffect(() => {
    const id = ++jobId.current;
    let cancelled = false;
    if (!hasOperators) {
      setSnapshot(undefined);
      return;
    }
    const current = { draft, settings, revision };
    function calculateOnPage() {
      if (cancelled) return;
      try {
        setSnapshot({ ...current, result: evaluateDraft(draft, settings) });
      } catch (error) {
        setSnapshot({ ...current, error: error instanceof Error ? error.message : String(error) });
      }
    }

    function dispatch() {
      if (cancelled) return;
      if (workerRef.current?.onmessage) {
        queued.current = dispatch;
        return;
      }
      if (useFallback.current) { calculateOnPage(); return; }
      let worker = workerRef.current;
      function drain() {
        const next = queued.current;
        queued.current = null;
        next?.();
      }
      function fail() {
        if (workerRef.current !== worker) return;
        worker?.terminate();
        workerRef.current = null;
        useFallback.current = true;
        calculateOnPage();
        drain();
      }
      try {
        worker ??= new Worker(new URL('./calculation.worker.ts', import.meta.url), { type: 'module' });
        workerRef.current = worker;
        worker.onerror = fail;
        worker.onmessageerror = fail;
        worker.onmessage = ({ data }: MessageEvent<CalculationReply>) => {
          if (!worker || workerRef.current !== worker || data.id !== id) return;
          worker.onerror = worker.onmessageerror = worker.onmessage = null;
          if (!cancelled) setSnapshot({ ...current, ...('result' in data ? { result: data.result } : { error: data.error }) });
          drain();
        };
        worker.postMessage({ id, draft, settings } satisfies CalculationJob);
      } catch {
        fail();
      }
    }
    dispatch();
    return () => {
      cancelled = true;
      if (queued.current === dispatch) queued.current = null;
    };
  }, [draft, settings, hasOperators, revision]);

  const pending = hasOperators && (snapshot?.draft !== draft || snapshot.settings !== settings || snapshot.revision !== revision);
  return { snapshot: hasOperators ? snapshot : undefined, pending, refresh };
}

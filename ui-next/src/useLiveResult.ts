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
  const useFallback = useRef(false);
  const jobId = useRef(0);
  const hasOperators = draft.members.some((member) => member.operatorId);

  function refresh() {
    workerRef.current?.terminate();
    workerRef.current = null;
    useFallback.current = false;
    setRevision((value) => value + 1);
  }

  useEffect(() => () => {
    workerRef.current?.terminate();
    workerRef.current = null;
  }, []);

  useEffect(() => {
    const id = ++jobId.current;
    let waiting = false;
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

    const timer = window.setTimeout(() => {
      if (useFallback.current) { calculateOnPage(); return; }
      function fail() {
        if (cancelled) return;
        waiting = false;
        workerRef.current?.terminate();
        workerRef.current = null;
        useFallback.current = true;
        calculateOnPage();
      }
      try {
        const worker = workerRef.current ?? new Worker(new URL('./calculation.worker.ts', import.meta.url), { type: 'module' });
        workerRef.current = worker;
        waiting = true;
        worker.onerror = fail;
        worker.onmessageerror = fail;
        worker.onmessage = ({ data }: MessageEvent<CalculationReply>) => {
          if (cancelled || data.id !== id) return;
          waiting = false;
          worker.onerror = worker.onmessageerror = worker.onmessage = null;
          setSnapshot({ ...current, ...('result' in data ? { result: data.result } : { error: data.error }) });
        };
        worker.postMessage({ id, draft, settings } satisfies CalculationJob);
      } catch {
        fail();
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (waiting) {
        workerRef.current?.terminate();
        workerRef.current = null;
      }
    };
  }, [draft, settings, hasOperators, revision]);

  const pending = hasOperators && (snapshot?.draft !== draft || snapshot.settings !== settings || snapshot.revision !== revision);
  return { snapshot: hasOperators ? snapshot : undefined, pending, refresh };
}

import { evaluateDraft } from './api/engine.ts';
import type { EvaluateResult, ScenarioSettings } from './api/engine.ts';
import type { Draft } from './state/draft.ts';

export interface CalculationJob { id: number; draft: Draft; settings: ScenarioSettings }
export type CalculationReply = { id: number; result: EvaluateResult } | { id: number; error: string };

self.onmessage = ({ data }: MessageEvent<CalculationJob>) => {
  const { id, draft, settings } = data;
  try {
    self.postMessage({ id, result: evaluateDraft(draft, settings) } satisfies CalculationReply);
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies CalculationReply);
  }
};

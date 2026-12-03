/**
 * CV 识别质量：把置信度翻译成「用户该不该管它」。
 * - < 0.75：低置信，需要一眼看到的告警色
 * - 未识别：error 色
 */
export type Tier = 'none' | 'low' | 'ok';

export function confidenceTier(operatorId: string | null, confidence: number): Tier {
  if (!operatorId) return 'none';
  if (confidence > 0 && confidence < 0.75) return 'low';
  return 'ok';
}

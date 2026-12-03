import type { Clock, RoundingPolicy, ScenarioProfile } from '../domain/scenario.ts';
import { phaseAt, totalDuration } from '../domain/scenario.ts';
import { snapIntervalSeconds, snapTimeSeconds } from './quantize.ts';

/**
 * 分相位时钟。道中 30 帧、Boss 20 帧，量化网格随之切换。
 */
export function createClock(scenario: ScenarioProfile, rounding: RoundingPolicy): Clock {
  const duration = totalDuration(scenario);
  return {
    totalDuration: duration,
    tickRateAt(t: number) {
      if (t >= duration) return phaseAt(scenario, duration - 1e-6).tickRate;
      return phaseAt(scenario, Math.max(0, t)).tickRate;
    },
    snapInterval(seconds: number, atT: number) {
      return snapIntervalSeconds(seconds, this.tickRateAt(atT), rounding.interval);
    },
    snapTime(t: number) {
      return snapTimeSeconds(t, this.tickRateAt(t));
    },
  };
}

/** 把 0..duration 切成相位区间，便于分相位统计 */
export interface PhaseSpan {
  readonly kind: 'wave' | 'boss';
  readonly tickRate: number;
  readonly start: number;
  readonly end: number;
}

export const phaseSpans = (scenario: ScenarioProfile): PhaseSpan[] => {
  const out: PhaseSpan[] = [];
  let acc = 0;
  for (const p of scenario.phases) {
    out.push({ kind: p.kind, tickRate: p.tickRate, start: acc, end: acc + p.duration });
    acc += p.duration;
  }
  return out;
};

/** 把时间轴按相位扎根。相邻同 kind 的相位会被合并（例如连续多个道中回合）。 */
export const phaseWindows = (scenario: ScenarioProfile): PhaseSpan[] => {
  const spans = phaseSpans(scenario);
  const merged: PhaseSpan[] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && last.kind === s.kind && last.tickRate === s.tickRate) {
      merged[merged.length - 1] = { ...last, end: s.end };
    } else {
      merged.push(s);
    }
  }
  return merged;
};

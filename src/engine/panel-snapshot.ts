import type { Modifier } from '../domain/modifier.ts';
import type { PanelSnapshot } from '../domain/report.ts';

export interface TracedBuff {
  readonly src: string;
  readonly k: string;
  readonly v: number;
  readonly spans: { start: number; end: number }[];
}

export interface SkillTrace {
  readonly panel: PanelSnapshot;
  readonly buffs: Map<string, TracedBuff>;
  readonly targetDebuffs: Map<string, TracedBuff>;
}

export interface PanelTiming {
  readonly frames: number;
  readonly tickRate: number;
  readonly source: 'profile' | 'table' | 'formula';
}

export interface PanelStatsLike {
  readonly atk: number;
  readonly def: number;
  readonly maxHp: number;
  readonly interval: number;
  readonly aspd: number;
  readonly atkPctTotal: number;
  readonly damageMult: number;
  readonly pen: { readonly phys: number; readonly arts: number };
  readonly ignoreDefPct: number;
  readonly critRate: number;
  readonly critDmg: number;
  readonly live: readonly Modifier[];
}

export function buildPanelSnapshot(
  t: number,
  s: PanelStatsLike,
  timing: PanelTiming | undefined,
  defaultTickRate: number,
): PanelSnapshot {
  return {
    at: t,
    atk: s.atk,
    def: s.def,
    maxHp: s.maxHp,
    interval: s.interval,
    intervalFrames: timing?.frames ?? null,
    intervalSource: timing?.source ?? null,
    tickRate: timing?.tickRate ?? defaultTickRate,
    aspd: s.aspd,
    atkPctTotal: s.atkPctTotal,
    damageMult: s.damageMult,
    penPhys: s.pen.phys,
    penArts: s.pen.arts,
    ignoreDefPct: s.ignoreDefPct,
    critRate: s.critRate,
    critDmg: s.critDmg,
    modifiers: s.live.map((m) => ({ k: String(m.k), v: m.v, src: m.src })),
  };
}

function recordSpanList(
  bucket: Map<string, TracedBuff>,
  cache: TracedBuff[],
  items: readonly { readonly src: string; readonly k: string; readonly v: number }[],
  now: number,
  end: number,
  eps: number,
): void {
  cache.length = items.length;
  for (let i = 0; i < items.length; i++) {
    const { src, k, v } = items[i]!;
    let buff = cache[i];
    if (buff?.src !== src || buff.k !== k || buff.v !== v) {
      const key = JSON.stringify([src, k, v]);
      buff = bucket.get(key);
      if (!buff) {
        buff = { src, k, v, spans: [] };
        bucket.set(key, buff);
      }
      cache[i] = buff;
    }
    const last = buff.spans.at(-1);
    if (last && now <= last.end + eps) last.end = Math.max(last.end, end);
    else buff.spans.push({ start: now, end });
  }
}

export function recordSkillBuffSpan(
  skillTraces: Map<number, SkillTrace>,
  lastFrameBuffs: TracedBuff[],
  lastFrameDebuffs: TracedBuff[],
  index: number,
  now: number,
  end: number,
  eps: number,
  resolved: PanelStatsLike,
  targetLive: readonly { readonly src: string; readonly k: string; readonly v: number }[],
  createPanel: () => PanelSnapshot,
): void {
  let skill = skillTraces.get(index);
  if (!skill) {
    skill = { panel: createPanel(), buffs: new Map(), targetDebuffs: new Map() };
    skillTraces.set(index, skill);
    lastFrameBuffs.length = 0;
    lastFrameDebuffs.length = 0;
  }
  recordSpanList(skill.buffs, lastFrameBuffs, resolved.live, now, end, eps);
  recordSpanList(skill.targetDebuffs, lastFrameDebuffs, targetLive, now, end, eps);
}

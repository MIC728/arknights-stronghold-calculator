import type { CovenantState } from '../domain/build.ts';
import type { Hit } from '../domain/damage.ts';
import type { Modifier } from '../domain/modifier.ts';
import type { TargetModifierDraft } from '../domain/target.ts';
import { ALWAYS, NEVER, effectiveUptime, fixed } from '../domain/target.ts';
import { getCovenant } from '../data/store.ts';
import { effectiveContributors } from './covenant-state.ts';
import type { CovenantHookDef, ModDef } from '../data/types.ts';

const valueOf = (m: ModDef, stacks: number): number =>
  m.value ?? (m.c ?? 0) + (m.per ?? 0) * stacks;

const passes = (hook: CovenantHookDef, state: CovenantState, goldenCount: number): boolean => {
  const cond = hook.if;
  if (!cond) return true;
  if (cond.contributors !== undefined && effectiveContributors(state) < cond.contributors) return false;
  if (cond.goldenCount !== undefined && goldenCount < cond.goldenCount) return false;
  return true;
};

const activeNow = (m: ModDef, at: number): boolean =>
  m.window ? at >= m.window.start && at < m.window.end : true;

/** 把已激活的盟约解释成 Modifier[]（只处理 `when: 'resolve'`）。 */
export function covenantModifiers(
  states: readonly CovenantState[],
  at: number | undefined,
  goldenCount: number,
): Modifier[] {
  const out: Modifier[] = [];
  for (const st of states) {
    if (!st.active) continue;
    const def = getCovenant(st.id);
    if (!def) continue;
    for (const hook of def.hooks) {
      if (hook.when !== 'resolve') continue;
      if (!passes(hook, st, goldenCount)) continue;
      for (const m of hook.mods ?? []) {
        // Compiled readers keep all windows and evaluate them at sample time.
        if (at !== undefined && !activeNow(m, at)) continue;
        out.push({
          k: m.k,
          v: valueOf(m, st.stacks),
          src: `covenant:${def.id}`,
          ...(m.damageType ? { damageType: m.damageType } : {}),
          ...(m.window ? { window: { start: m.window.start, end: m.window.end } } : {}),
          ...(m.group ? { group: m.group } : {}),
          ...(m.condition ? { condition: m.condition } : {}),
          ...(m.coverage ? { coverage: m.coverage } : {}),
        });
      }
    }
  }
  return out;
}

/**
 * 盟约的目标侧减益（脆弱 / 减防 / 减抗）。
 *
 * `name` 用盟约 id 标识来源；实际结算时同类脆弱在 `engine/target.ts` 中跨来源取最高。
 */
export function covenantTargetDrafts(
  states: readonly CovenantState[],
  goldenCount: number,
): TargetModifierDraft[] {
  const out: TargetModifierDraft[] = [];
  for (const st of states) {
    if (!st.active) continue;
    const def = getCovenant(st.id);
    if (!def) continue;
    for (const hook of def.hooks) {
      if (hook.when !== 'targetDebuff') continue;
      if (!passes(hook, st, goldenCount)) continue;
      const d = hook.debuff;
      if (!d) continue;
      const value = d.v ?? (d.c ?? 0) + (d.per ?? 0) * st.stacks;
      if (value === 0) continue;
      const uptime = d.uptime
        ? d.uptime.mode === 'always'
          ? ALWAYS
          : d.uptime.mode === 'never'
            ? NEVER
            : fixed(d.uptime.fraction ?? 1)
        : ALWAYS;
      out.push({
        k: d.k,
        v: value,
        name: def.id,
        src: `covenant:${def.id}`,
        uptime,
        ...(d.start !== undefined ? { start: d.start } : {}),
        ...(d.end !== undefined ? { end: d.end } : {}),
      });
    }
  }
  return out;
}

/** 解析当前档位的附伤数值，由战斗引擎决定触发时机。 */
export function covenantAdditionalDamage(state: CovenantState, goldenCount: number): Pick<Hit, 'type' | 'atkScale'> | undefined {
  if (!state.active) return undefined;
  const spec = getCovenant(state.id)?.hooks.find((hook) =>
    hook.when === 'perDamage' && hook.additional && passes(hook, state, goldenCount))?.additional;
  if (!spec) return undefined;
  return { type: spec.type, atkScale: (spec.atkScale.c ?? 0) + (spec.atkScale.per ?? 0) * state.stacks };
}

/** 是否有盟约声明了尚未实现的模型，用于产出 warning */
export function unimplementedCovenants(states: readonly CovenantState[]): string[] {
  const out: string[] = [];
  for (const st of states) {
    if (!st.active) continue;
    const def = getCovenant(st.id);
    if (def?.needsModel) out.push(`${def.name}(${def.id}) 含未实现的专属效果，当前只计通用部分`);
  }
  return out;
}

export { effectiveUptime };

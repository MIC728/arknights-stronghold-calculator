import type { CalculateInput } from '../domain/calculate-input.ts';
import { totalDuration } from '../domain/scenario.ts';
import { activeCovenants, effectiveContributors, estimateUrsusStacks, steadfastFragility } from '../resolve/covenant-state.ts';
import { createClock, phaseSpans } from '../time/clock.ts';
import { indomWarning } from './covenant-runtime.ts';
import { customTargetDrafts } from './custom-buff.ts';

/** Only input-derived values may live here. Kits, timers and trackers are per run. */
export function prepareRound(input: CalculateInput) {
  const { scenario } = input;
  const duration = totalDuration(scenario);
  const clock = createClock(scenario, scenario.rounding);
  const members = input.team.members;
  // 离场成员不建 Actor（不参与战斗），但仍计入盟约人数/精锐/名册（下方 covenant 逻辑仍用 members）。
  const activeMembers = members.filter((m) => !m.away);
  const teamGoldenCount = input.goldenCount ?? members.filter((m) => m.build.state === 'golden').length;
  const covenants = activeCovenants(members, input.covenants ?? [], teamGoldenCount, input.covenantMode);
  const goldenCount = covenants.get('suntShip')?.contributors ?? teamGoldenCount;
  const covenantStacks = Object.fromEntries([...covenants.values()].map((c) => [c.id, c.stacks]));
  const ursus = covenants.get('ursusShip');
  const ursusTemporaryStacks = estimateUrsusStacks(ursus, input.ursusEstimate, members);
  if (ursus && ursusTemporaryStacks) covenants.set(ursus.id, { ...ursus, stacks: ursus.stacks + ursusTemporaryStacks });
  const warnings = new Set<string>();
  const yan = covenants.get('yanShip');
  const yanPower = yan?.active && effectiveContributors(yan) >= 6 ? yan : undefined;
  const indomNote = indomWarning(scenario, covenants.get('indomShip'));
  if (indomNote) warnings.add(indomNote);
  const customBuffs = input.customBuffs ?? [];
  const customTargetModifiers = customTargetDrafts(customBuffs);
  // 莱塔尼亚 6 人攻速是条件型设置：未满足时明确说明原因，避免 UI 看起来「填了没用」。
  const lethania = covenants.get('lethaniaShip');
  const lethaniaAspd = scenario.battle?.lethania6Aspd;
  if (lethaniaAspd != null && lethaniaAspd > 0) {
    if (!lethania?.active) warnings.add('莱塔尼亚 6 人攻速未生效：莱塔尼亚盟约未激活');
    else if (effectiveContributors(lethania) < 6) warnings.add(`莱塔尼亚 6 人攻速未生效：当前 ${effectiveContributors(lethania)} 名（需要 6，含调和 +1）`);
  }
  const restrictLethaniaAspd = lethaniaAspd != null && lethaniaAspd > 0 &&
    lethania?.active && effectiveContributors(lethania) >= 6;
  const steady = steadfastFragility(covenants.get('steadShip'), members, scenario);
  const iberia = covenants.get('iberiaShip');
  const iberiaPower = iberia?.active && effectiveContributors(iberia) >= 6;
  const iberiaTickScale = (0.11 + 0.0006 * (iberia?.stacks ?? 0)) * (iberiaPower ? 2 : 1);
  if (iberiaPower) warnings.add('伊比利亚六人只计持续法伤翻倍，减速和弹射未建模');
  const sargon = covenants.get('sargonShip');
  if (sargon?.active && effectiveContributors(sargon) >= 6) warnings.add('萨尔贡六人流沙未建模');
  return { scenario, activeSkill: input.activeSkill, duration, clock, activeMembers, covenants, goldenCount, covenantStacks, ursusTemporaryStacks,
    customBuffs, customTargetModifiers, restrictLethaniaAspd, steady, iberia, iberiaTickScale, sargon, yanPower, warnings } as const;
}

/** Rebase scheduled inputs only when the scenario requests independent rounds. */
export function roundInputs(input: CalculateInput) {
  const { scenario } = input;
  if (!scenario.battle?.resetEachPhase || scenario.phases.length <= 1) return [{ input, start: 0 }];
  return phaseSpans(scenario).map((phase, i) => {
    const events = scenario.battle?.events?.filter(e => e.at >= phase.start && e.at < phase.end)
      .map(e => ({ ...e, at: e.at - phase.start })) ?? [];
    return { start: phase.start, input: { ...input, scenario: { ...scenario,
      phases: [scenario.phases[i]!], battle: { ...scenario.battle, events },
    } } };
  });
}

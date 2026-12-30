import type { CalculateInput } from '../../domain/calculate-input.ts';
import type { TeamMember } from '../../domain/team.ts';
import { totalDuration } from '../../domain/scenario.ts';
import { prepareRound, roundInputs } from '../battle-plan.ts';
import { simulateRound } from '../battle-round.ts';
import { simulateTeamBattle } from '../battle.ts';
import type { RoundOptions } from '../round-output.ts';
import { accumulator, summarize, type Path } from './accumulator.ts';
import { sampleBudget } from './budget.ts';
import { shuffledDraws } from './random.ts';

type Draw = NonNullable<RoundOptions['random']>;
const seed = 12345;

// A probe is not a depth bound. Explore the all-success continuation first,
// then each pending miss. Discard the entire attempt if any path is too deep.
function exactPaths(run: (draw: Draw) => Path, p: number, depth: number) {
  const paths: Path[] = [];
  const pending: number[][] = [[]];
  while (pending.length) {
    const prefix = pending.pop()!;
    let n = 0;
    const path = run(() => prefix[n++] ?? 0);
    if (n > depth) return undefined;
    for (let i = prefix.length; i < n; i++) pending.push([...path.tape.slice(0, i), 1 - Number.EPSILON]);
    path.weight = path.tape.reduce((w, u) => w * (u < p ? p : 1 - p), 1);
    paths.push(path);
  }
  return paths;
}

export function sampleBattle(input: CalculateInput, skillSubject: TeamMember | undefined, traceUntil: number) {
  const quality = input.sampling;
  if (!quality || quality === 'off') return { battle: simulateTeamBattle(input, skillSubject, traceUntil) };
  let draws = 0, probability = 0;
  const probe = simulateTeamBattle(input, skillSubject, traceUntil, undefined, {
    observe(p, count) { probability = p; draws += count; },
  });
  if (!draws) return { battle: probe };
  const plans = roundInputs(input).map(({ input, start }) => ({ plan: prepareRound(input), start }));
  const slots = plans[0]!.plan.activeMembers.map(m => m.slotId);
  // 五路判定不能进入仅适用于迅捷的二叉枚举。采样数对齐 5，让每个序号的五种元素等频。
  const yan = plans.some(({ plan }) => plan.yanPower);
  const base = sampleBudget(quality, probe.combatDuration, slots.length, draws, probability);
  const budget = yan ? Math.ceil(base / 5) * 5 : base;
  const run = (draw: Draw): Path => {
    const result = accumulator(slots);
    const tape: number[] = [];
    const ranges = [];
    let id = 0, time = 0, cleared = true;
    const random: Draw = (slot, kind) => {
      const value = draw(slot, kind);
      tape.push(value);
      return value;
    };
    for (const { plan, start } of plans) {
      const round = simulateRound(plan, () => ++id, {
        skillSubject, totals: result.totals, breakdown: result.breakdown, random,
      });
      time += round.combatDuration;
      const { end, clearedAt } = round.combatRanges[0]!;
      cleared &&= clearedAt !== undefined;
      ranges.push({ start, end: start + end, clearedAt: clearedAt === undefined ? undefined : start + clearedAt });
    }
    const damage = [...result.totals.values()].reduce((a,b) => a + b, 0);
    return { result, time, cleared, ranges, damage, tape, weight: 1 };
  };
  const depth = Math.floor(Math.log2(budget));
  const exact = !yan && draws <= depth ? exactPaths(run, probability, depth) : undefined;
  const streams = shuffledDraws(budget, seed);
  const paths = exact ?? Array.from({ length: budget }, (_, i) => run(streams(i)));
  const { reports, selected } = summarize(paths, totalDuration(input.scenario), exact ? 'exact' : 'mc', budget, draws);
  // Replaying a lane from its seed alone would miss rows initialized by other lanes.
  let index = 0;
  const battle = simulateTeamBattle(input, skillSubject, traceUntil, undefined, {
    random: () => {
      const u = selected.tape[index++];
      if (u === undefined) throw new Error('代表样本回放超出判定记录');
      return u;
    },
  });
  if (index !== selected.tape.length || battle.combatDuration !== selected.time)
    throw new Error('代表样本回放与统计不一致');
  for (const [slot, member] of battle.members) {
    const replayDamage = member.events.reduce((sum, hit) => sum + hit.amount, 0);
    if (Math.abs(replayDamage - selected.result.totals.get(slot)!) > 1e-6)
      throw new Error('代表样本回放伤害不一致');
  }
  return { battle, reports };
}

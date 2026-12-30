import test from 'node:test';
import assert from 'node:assert/strict';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, store } from '../src/index.ts';
import type { CalculateInput, CovenantState, TeamMember } from '../src/index.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';

const state = (id: string, stacks: number, contributors: number): CovenantState =>
  ({ id, stacks, contributors, active: true });
const member = (slotId: string, operatorId: string, skillIndex: 1 | 2, covenantIds: string[], at?: number): TeamMember => ({
  slotId, role: slotId === 'subject' ? 'subject' : 'support', covenantIds,
  build: {
    ...createKitBuild(operatorId, 'golden', skillIndex),
    skillScheme: { mode: 'auto', rules: [at === undefined
      ? { skillIndex, trigger: 'manual' } : { skillIndex, trigger: 'time', value: at }] },
  },
});
const run = (members: TeamMember[], covenants: CovenantState[], duration: number,
  extra: Partial<CalculateInput> = {}) => simulateTeamBattle({
  team: { members }, covenants, covenantMode: 'manual',
  scenario: { phases: [{ kind: 'boss', tickRate: 20, duration }],
    target: { def: 0, res: 50, hp: 1e9 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING },
  ...extra,
});
const dots = (result: ReturnType<typeof run>, slot = 'subject') => result.members.get(slot)!.events
  .filter((event) => event.modelId === 'covenant:iberiaShip');

test('伊比利亚单次施加持续 10 秒，按实时攻击力跳法伤，六人伤害翻倍', () => {
  const subject = member('subject', 'char_1046_sbell2', 1, ['iberiaShip'], 5);
  const runTier = (contributors: number) => run([subject], [state('iberiaShip', 50, contributors)], 16, {
    customBuffs: [{ id: 'atk', kind: 'atkPct', value: 100, scope: { mode: 'all' } }],
  });
  const first = runTier(3);
  const second = runTier(6);
  const atk = first.members.get('subject')!.panel.atStart.atk;
  assert.deepEqual(dots(first).map((event) => event.t), Array.from({ length: 10 }, (_, i) => i + 6));
  assert.deepEqual(dots(second).map((event) => event.t), dots(first).map((event) => event.t));
  assert.ok(dots(first).every((event) => Math.abs(event.byType.arts - atk * 0.14 * 0.5) < 1e-8));
  assert.ok(dots(second).every((event) => Math.abs(event.byType.arts - atk * 0.28 * 0.5) < 1e-8));
});

test('伊比利亚每个来源独立叠层，同帧连击受 0.2 秒冷却，持续输出叠至 10 层', () => {
  const first = member('subject', 'char_332_archet', 2, ['iberiaShip', 'soloShip'], 0);
  const second = member('ally', 'char_618_acrbot', 1, ['iberiaShip']);
  const result = run([first, second], [state('iberiaShip', 0, 3), state('soloShip', 0, 1)], 8, {
    customBuffs: [{ id: 'aspd', kind: 'aspd', value: 500, scope: { mode: 'all' } }],
  });
  const normalSpeed = run([first, second], [state('iberiaShip', 0, 3), state('soloShip', 0, 1)], 2);
  assert.ok(normalSpeed.members.get('subject')!.events.filter((event) => event.t === 0).length > 1);
  for (const unit of [first, second]) {
    const atk = result.members.get(unit.slotId)!.panel.atStart.atk;
    // 空弦开场五连击只施加一层，0.9 秒的下一次攻击再施加一层。
    const firstTickStacks = unit === first ? 2 : 1;
    assert.ok(Math.abs(dots(normalSpeed, unit.slotId)[0]!.byType.arts - atk * 0.11 * firstTickStacks * 0.5) < 1e-8);
    assert.ok(Math.abs(dots(result, unit.slotId).at(-1)!.byType.arts - atk * 0.11 * 10 * 0.5) < 1e-8);
  }
});

test('萨尔贡开技给盟约成员叠攻速，层数决定持续时间，非成员不受益', () => {
  const subject = member('subject', 'char_618_acrbot', 1, ['sargonShip']);
  const first = member('caster-a', 'char_1046_sbell2', 1, ['sargonShip'], 5);
  const second = member('caster-b', 'char_1046_sbell2', 1, ['sargonShip'], 7);
  const outsider = { ...subject, slotId: 'outsider', role: 'support', covenantIds: [] } as const;
  const attacks = (result: ReturnType<typeof run>, slot: string) => result.members.get(slot)!.events
    .filter((event) => event.primaryAttack).map((event) => event.t);
  const result = run([subject, first, second, outsider], [state('sargonShip', 10, 3)], 16);
  const baseline = attacks(result, outsider.slotId);
  const actual = attacks(result, subject.slotId);
  assert.ok(store.covenantUsesStacks('sargonShip'));
  assert.deepEqual(actual.filter((t) => t < 5), baseline.filter((t) => t < 5));
  // 6.4 秒时 1 层，7.85 秒时 2 层，13.05 秒时第一层已过期，14.5 秒时两层均已过期。
  const roundTimes = (times: number[]) => times.map((t) => Math.round(t * 100) / 100);
  assert.deepEqual(roundTimes(actual.filter((t) => t >= 6.4)), [6.4, 7.85, 9.15, 10.45, 11.75, 13.05, 14.5]);
  assert.deepEqual(baseline, attacks(run([subject, first, second, outsider], [], 16), outsider.slotId));
});

test('伊比利亚离场只用上一跳缓存，首跳前离场无伤害', () => {
  const subject = member('subject', 'char_1046_sbell2', 1, ['iberiaShip'], 5);
  const after = (at: number) => run([subject], [state('iberiaShip', 50, 3)], 10, {
    scenario: { phases: [{ kind: 'boss', tickRate: 20, duration: 10 }],
      target: { def: 0, res: 0, hp: 1e9 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      battle: { events: [{ kind: 'knockout', slotId: 'subject', at }] } },
    customBuffs: [{ id: 'atk', kind: 'atkPct', value: 100, scope: { mode: 'all' } }],
  });
  assert.deepEqual(dots(after(5.5)), []);
  const result = after(6.5);
  const ticks = dots(result);
  assert.deepEqual(ticks.map(e => e.t), [6, 7, 8, 9]);
  assert.equal(ticks[1]!.amount, ticks[0]!.amount);
  assert.equal(ticks[1]!.amount, ticks[3]!.amount);
  assert.ok(ticks[0]!.amount > result.members.get('subject')!.panel.frame.atk * 0.14);
});

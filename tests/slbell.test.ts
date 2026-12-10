import assert from 'node:assert/strict';
import test from 'node:test';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const id = 'char_174_slbell';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 50 }],
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
  target: { hp: 1e9, def: 200, res: 40 },
};

const member = (build: TeamMember['build'], slotId = 's', role: TeamMember['role'] = 'subject'): TeamMember =>
  ({ slotId, role, build });
const run = (subject: TeamMember, profile = scenario, support: readonly TeamMember[] = []) =>
  simulateBattle({
    team: { members: [...support, subject] }, scenario: profile, covenants: [], covenantMode: 'manual',
  }, subject);
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('初雪 S2 在普通和金色技能窗口内降低法抗，金色 X1 攻速生效', () => {
  for (const [state, start, end, scale] of [['normal', 27, 41, 0.77], ['golden', 24, 42, 0.74]] as const) {
    const { events, main } = run(member(createKitBuild(id, state, 2)));
    assert.deepEqual(main.windows[0], { start, end, castIndex: 0, complete: true });
    const rawAtk = events[0]!.amount / 0.6;
    near(events.find((e) => e.castIndex === 0)!.amount, rawAtk * (1 - 0.4 * scale));
    near(events.find((e) => e.t >= end)!.amount, events[0]!.amount);
    near(events[1]!.t, (state === 'golden' ? 46 : 48) / 30);
  }
});

test('初雪 S2 的减防对队友生效；同干员双编位同名减防取最强一份', () => {
  const subject = member(createKitBuild('char_4211_snhunt', 'normal', 1));
  const support = [member(createKitBuild(id, 'normal'), 'a', 'support'), member(createKitBuild(id, 'golden'), 'b', 'support')];
  const without = run(subject);
  const withSupport = run(subject, scenario, support);
  const attack = (events: typeof without.events) => events.find((e) => e.t >= 28 && e.t < 40 && e.modelId === 'attack.normal')!;
  // 同名 buffKey 只保留一份：普通 0.60 / 精锐 0.55 取更强（0.55），不再 0.60 × 0.55 连乘。
  near(attack(withSupport.events).amount, attack(without.events).amount + 200 * (1 - 0.55));
});

test('初雪低于 40% 才施加脆弱，同名天赋取最高', () => {
  const subject = member(createKitBuild(id, 'normal', 1));
  const profile = { ...scenario, target: { hp: 1000, def: 0, res: 0 } };
  const { events } = run(subject, profile);
  assert.equal(events.length, 3);
  near(events[1]!.amount, events[0]!.amount);
  near(events[2]!.amount, events[0]!.amount * 1.30);
  const support = member(createKitBuild(id, 'normal', 1), 'other', 'support');
  const both = run(subject, { ...profile, target: { ...profile.target, hp: 1800 } }, [support]).events;
  near(both[1]!.amount, both[0]!.amount * 1.30);
});

test('虚弱化和坚守同名取最高，部分覆盖只计超出虚弱化的差额', () => {
  const subject = member(createKitBuild(id, 'normal', 1));
  for (const [uptime, opening, lowHp] of [[1, 1.40, 1.40], [0.5, 1.20, 1.35]] as const) {
    const { events } = simulateBattle({
      team: { members: [subject] },
      scenario: { ...scenario, target: { hp: 1400, def: 0, res: 0 }, battle: { steadfastUptime: uptime } },
      covenants: [{ id: 'steadShip', contributors: 3, active: true, stacks: 0 }],
      covenantMode: 'manual',
    }, subject);
    near(events[0]!.amount, 392 * opening);
    near(events[2]!.amount, 392 * lowHp);
  }
});

test('初雪 S1 保持自身攻速，一个目标只吃一段，两个目标各吃一段', () => {
  const subject = member(createKitBuild(id, 'golden', 1));
  const solo = run(subject);
  const multi = run(subject, { ...scenario, battle: { targetCount: 2 } });
  const first = solo.events.findIndex((e) => e.castIndex === 0);
  near(solo.events[first]!.amount, solo.events[0]!.amount);
  near(solo.events[first + 1]!.t - solo.events[first]!.t, solo.events[1]!.t);
  const firstTwo = multi.events.filter((e) => e.t === solo.events[first]!.t);
  assert.equal(firstTwo.length, 2);
  for (const hit of firstTwo) near(hit.amount, solo.events[first]!.amount);
});

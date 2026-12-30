import test from 'node:test';
import assert from 'node:assert/strict';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { CalculateInput, CovenantState, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { collectModifiers } from '../src/resolve/pipeline.ts';

const state = (id: string, stacks: number, contributors: number): CovenantState =>
  ({ id, stacks, contributors, active: true });
const scenario: CalculateInput['scenario'] = {
  phases: [{ kind: 'boss', tickRate: 20, duration: 72 }],
  target: { def: 1500, res: 50, hp: 1e9 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
};
const build = createKitBuild('char_618_acrbot', 'golden', 1);
const member: TeamMember = { slotId: 'subject', role: 'subject', build };
const run = (subject: TeamMember, covenants: readonly CovenantState[], more: readonly TeamMember[] = [],
  customBuffs?: CalculateInput['customBuffs']) => simulateBattle({
  team: { members: [subject, ...more] }, scenario, covenantMode: 'manual', covenants,
  ...(customBuffs && { customBuffs }),
}, subject);

test('卡西米尔一级自动按开场上场人数计算，手填次数覆盖自动值', () => {
  const subject = { ...member, covenantIds: ['kazimierzShip'] };
  const allies: TeamMember[] = [
    { ...member, slotId: 'a', role: 'support', covenantIds: [] },
    { ...member, slotId: 'b', role: 'support', covenantIds: [] },
  ];
  const baseAtk = run(subject, [], allies).panel.atStart.atk;
  const manual = (deployments: number, stacks: number) => simulateBattle({
    team: { members: [subject, ...allies] }, scenario: { ...scenario, battle: { kazimierzExtraDeployments: deployments } },
    covenants: [state('kazimierzShip', stacks, 3)], covenantMode: 'manual',
  }, subject).panel.atStart.atk;
  const kazimierz = [state('kazimierzShip', 50, 3)];
  assert.ok(Math.abs(run(subject, kazimierz, allies).panel.atStart.atk / baseAtk - 1.60) < 1e-9);
  assert.ok(Math.abs(run(subject, kazimierz).panel.atStart.atk / baseAtk - 1.20) < 1e-9);
  const withAway = allies.map((ally) => ally.slotId === 'b' ? { ...ally, away: true } : ally);
  assert.ok(Math.abs(run(subject, kazimierz, withAway).panel.atStart.atk / baseAtk - 1.40) < 1e-9);
  assert.equal(manual(0, 50), baseAtk);
  assert.ok(Math.abs(manual(2, 50) / baseAtk - 1.40) < 1e-9);
  assert.ok(Math.abs(manual(3, 5) / baseAtk - 1.55) < 1e-9);
  assert.equal(run({ ...subject, covenantIds: [] }, kazimierz, allies).panel.atStart.atk, baseAtk);
});

test('卡西米尔部署加攻受开战盟约层数上限约束', () => {
  const mlynar: TeamMember = { slotId: 'mlynar', role: 'subject', build: createKitBuild('char_4064_mlynar', 'golden', 3) };
  const supports = Array.from({ length: 8 }, (_, i): TeamMember => ({ ...member, slotId: `ally${i}`, role: 'support' }));
  const attackPct = (deployments?: number, active = true) => simulateBattle({
    team: { members: [mlynar, ...supports] },
    scenario: { ...scenario, battle: { kazimierzExtraDeployments: deployments } },
    covenantMode: 'manual',
    covenants: [{ ...state('kazimierzShip', 999, 3), active }],
  }, mlynar).panel.atStart.modifiers.find((mod) => mod.src === 'covenant:kazimierzShip')?.v;
  assert.equal(attackPct(), 180);
  assert.equal(attackPct(0), undefined);
  assert.equal(attackPct(24), 480);
  assert.equal(attackPct(44), 880);
  assert.equal(attackPct(60), 1049);
  assert.equal(attackPct(44, false), undefined);
});

test('叙拉古一级攻速且随层数延长部署窗口', () => {
  const aspd = (at: number) => collectModifiers({
    operatorId: build.operatorId, build, scenario, covenants: [state('siracusaShip', 50, 3)], at,
  }).filter((mod) => mod.src === 'covenant:siracusaShip').map((mod) => mod.v);
  assert.deepEqual(aspd(0), [65]);
  assert.deepEqual(aspd(51.95), [65]);
  assert.deepEqual(aspd(52), []);
});

test('叙拉古六人固定真伤吃维谢增伤，延续到攻速结束后 10 秒，附伤不触发奥术', () => {
  const subject: TeamMember = {
    ...member, covenantIds: ['siracusaShip', 'victoriaShip', 'kjeragShip', 'arcaneShip'],
    build: { ...build, equipment: [{ source: 'slot', itemId: 'gear_维式重锤', grade: 1 }],
      skillScheme: { mode: 'auto', rules: [{ skillIndex: 1, trigger: 'manual' }] } },
  };
  const covenants = [state('victoriaShip', 0, 3), state('kjeragShip', 0, 3), state('arcaneShip', 0, 2)];
  const firstTier = run(subject, [...covenants, state('siracusaShip', 50, 3)]).events;
  const secondTier = run(subject, [...covenants, state('siracusaShip', 50, 6)]).events;
  const proc = secondTier.filter((event) => event.modelId === 'covenant:siracusaShip');
  assert.ok(!firstTier.some((event) => event.modelId === 'covenant:siracusaShip'));
  assert.ok(proc.some((event) => event.t >= 52));
  assert.ok(secondTier.some((event) => event.t >= 62));
  assert.ok(proc.every((event) => event.t < 62 && event.hitWeight === 0.03 &&
    Math.abs(event.byType.true - 7500 * 0.03 * 1.25 * 1.35) < 1e-9));
  const arcane = (events: typeof firstTier) => events.filter((event) => event.modelId === 'covenant:arcaneShip');
  assert.deepEqual(arcane(secondTier), arcane(firstTier));
});

test('叙拉古按本体和技能狼群的每段普通伤害计算真伤期望', () => {
  for (const skillIndex of [2, 3] as const) {
    const subject: TeamMember = {
      ...member, build: createKitBuild('char_1038_whitw2', 'golden', skillIndex), covenantIds: ['siracusaShip'],
    };
    const events = run(subject, [state('siracusaShip', 50, 6)]).events;
    const eligible = events.filter(({ t, modelId }) => t < 62 &&
      (modelId === 'whitw2.attack' || modelId === `whitw2.s${skillIndex}.wolf` || modelId === 'whitw2.s3.dot'));
    assert.ok(eligible.some(({ modelId }) => modelId === `whitw2.s${skillIndex}.wolf`));
    assert.ok(events.some(({ t, modelId }) => t < 62 && modelId === 'whitw2.wolf'));
    if (skillIndex === 3) assert.ok(eligible.some(({ modelId }) => modelId === 'whitw2.s3.dot'));

    const procs = events.filter(({ modelId }) => modelId === 'covenant:siracusaShip');
    assert.equal(procs.length, eligible.length, `S${skillIndex} 的叙拉古判定次数`);
    assert.deepEqual(procs.map(({ t, hitWeight }) => [t, hitWeight]),
      eligible.map(({ t, hitWeight }) => [t, (hitWeight ?? 1) * 0.03]));
  }
});

test('卡西米尔六人开技能刷新 30 秒附伤，取实时攻击力且不吃攻击方增伤', () => {
  const subject: TeamMember = {
    ...member, covenantIds: ['kazimierzShip', 'victoriaShip', 'kjeragShip', 'arcaneShip'],
    build: { ...build, equipment: [{ source: 'slot', itemId: 'gear_维式重锤', grade: 1 }],
      skillScheme: { mode: 'auto', rules: [{ skillIndex: 1, trigger: 'time', value: 35 }] } },
  };
  const covenants = [state('victoriaShip', 0, 3), state('kjeragShip', 0, 3), state('arcaneShip', 0, 2)];
  const firstTier = run(subject, [...covenants, state('kazimierzShip', 0, 3)]);
  const secondTier = run(subject, [...covenants, state('kazimierzShip', 0, 6)]);
  const proc = secondTier.events.filter((event) => event.modelId === 'covenant:kazimierzShip');
  assert.deepEqual(secondTier.main.casts, [35]);
  assert.ok(!firstTier.events.some((event) => event.modelId === 'covenant:kazimierzShip'));
  assert.ok(proc.some((event) => event.t < 30));
  assert.ok(proc.some((event) => event.t > 35));
  const win = secondTier.main.windows[0]!;
  assert.ok(proc.every((event) => {
    const inWindow = event.t >= win.start && event.t <= win.end;
    const inPeriod = event.t < 30 || event.t >= 35 && event.t < 65;
    if (!inPeriod) return false;
    return inWindow
      ? event.byType.true > secondTier.panel.atStart.atk * 0.55
      : Math.abs(event.byType.true - secondTier.panel.atStart.atk * 0.55) < 1e-9;
  }));
  assert.deepEqual(secondTier.events.filter((event) => event.modelId === 'covenant:arcaneShip'),
    firstTier.events.filter((event) => event.modelId === 'covenant:arcaneShip'));
});

test('蕾缪安按精准和迅捷的合计层数每满五层加攻', () => {
  const modifier = (form: 'normal' | 'golden', precise: number, swift: number) => {
    const lemuen = createKitBuild('char_4193_lemuen', form);
    return collectModifiers({
      operatorId: lemuen.operatorId, build: lemuen, scenario, at: 0,
      covenants: [state('preciShip', precise, 2), state('swiftShip', swift, 2), state('yanShip', 50, 3)],
    }).find((mod) => mod.src === 'trait:lemuen');
  };
  assert.equal(modifier('normal', 2, 2), undefined);
  assert.deepEqual(modifier('normal', 2, 3), { k: 'atkPct', v: 1, src: 'trait:lemuen' });
  assert.deepEqual(modifier('golden', 7, 5), { k: 'atkPct', v: 4, src: 'trait:lemuen' });
});

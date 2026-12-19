import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { CalculateInput } from '../src/index.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { accumulateElemental, createElementState, isElementReady } from '../src/engine/element-system.ts';
import { burningMeter } from '../src/engine/burning.ts';

const input = (stacks = 300, contributors = 6): CalculateInput => ({
  team: { members: [{ slotId: 'a', role: 'subject', build: createKitBuild('char_1050_chen3', 'golden', 3) }] },
  covenantMode: 'manual', sampling: 'medium',
  covenants: [{ id: 'yanShip', active: true, contributors, stacks }],
  scenario: { phases: [{ kind: 'boss', duration: 40, tickRate: 20 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 } },
});

test('六炎五路损伤各自累积、爆发时清空其他条，神经 6000 不降低防御', () => {
  const enemy = { element: createElementState<string>(), burning: burningMeter(), erosionShred: 0 };
  const hit = (kind: 'nervous' | 'anger', time: number, amount: number) =>
    accumulateElemental(enemy, kind, time, amount, 1, input().scenario, 2, 'a', 1e-8);
  assert.equal(hit('anger', 0, 1999).fired, false);
  assert.equal(hit('nervous', 0, 2000).burstDamage, 6000);
  assert.equal(enemy.erosionShred, 0);
  assert.equal(enemy.element.anger.value, 0);
  assert.equal(isElementReady(enemy, 4.99, 1e-8), false);
  assert.equal(hit('anger', 5, 2000).fired, true);
  assert.equal(enemy.element.anger.end, 12.5);
});

test('只打出一次必爆的攻击，五选一的分层均值与手算完全一致', () => {
  const base = input(999);
  const scenario: CalculateInput['scenario'] = { ...base.scenario, target: { ...base.scenario.target, size: 'normal' },
    phases: [{ kind: 'boss', duration: 0.45, tickRate: 20 }] };
  // 首击在 0.40 秒，下一帧前战斗结束，凋亡、狂躁均未跳伤害。
  for (const sampling of ['low', 'medium', 'high'] as const) {
    const stats = calculate({ ...base, scenario, sampling }).sampling!;
    assert.equal(stats.effectiveDraws, 1);
    assert.ok(Math.abs(stats.member.byType.element - (6000 + 5000 + 7000 + 0 + 0) / 5) < 1e-8);
  }
});

test('六炎按攻击力附加五种损伤，加速后凋亡和狂躁仍各跳 15 次', () => {
  for (const [i, name] of ['nervous','erosion','burning','necrosis','anger'].entries()) {
    const run = simulateTeamBattle(input(), undefined, 0, undefined, { random: () => (i + 0.5) / 5 });
    const hits = run.members.get('a')!.events.filter(x => x.modelId === 'element:' + name);
    assert.ok(hits.length, name);
    if (i < 3) assert.equal(hits[0]!.amount, [6000,5000,7000][i]);
    else {
      assert.deepEqual(hits.slice(0,15).map(h => h.amount),
        Array.from({ length: 15 }, (_, n) => i === 3 ? 800 : 290 + 130 * n));
      assert.ok(hits[14]!.t - hits[0]!.t < 2.3);
    }
  }
});

test('六炎与迅捷联合分层采样，可复现，三炎和 100% 损伤抵抗不会开启采样', () => {
  const config = input();
  const mixed = { ...config, covenants: [...config.covenants!, { id: 'swiftShip', active: true, contributors: 2, stacks: 40 }] };
  for (const c of [config, mixed]) {
    const a = calculate(c);
    assert.equal(a.sampling?.method, 'mc');
    assert.deepEqual(a.sampling, calculate(c).sampling);
    assert.ok(a.sampling!.member.byType.element > 0);
    assert.ok(a.sampling!.member.byModel.some(m => m.modelId === 'element:anger'));
  }
  assert.equal(calculate(input(300, 3)).sampling, undefined);
  assert.equal(calculate({ ...config, scenario: { ...config.scenario,
    target: { ...config.scenario.target, elementBuildupRes: 100 } } }).sampling, undefined);
});

test('五炎加调和达到六人，按攻击力计算损伤，防御不影响神经爆发时点', () => {
  const config = input(0, 5);
  const boosted = { ...config, covenants: [{ ...config.covenants![0]!, activationCount: 6 }] };
  assert.equal(calculate(config).sampling, undefined);
  assert.equal(calculate(boosted).sampling!.samples % 5, 0);
  for (const def of [0, 10000]) {
    const scenario = { ...config.scenario, target: { ...config.scenario.target, def } };
    const run = simulateTeamBattle({ ...boosted, scenario }, undefined, 0, undefined, { random: () => 0 });
    const m = run.members.get('a')!;
    // 1028.16 × 20% × 9 = 1850.688，首领需要第 10 次命中。
    assert.ok(Math.abs(m.panel.atStart.atk - 1028.16) < 1e-6);
    const first = m.events.find(e => e.modelId === 'element:nervous')!;
    assert.equal(first.t, m.events.filter(e => e.modelId === 'chen3.attack')[9]!.t);
  }
  assert.ok(calculate({ ...boosted, sampling: 'off' }).warnings.some(w => w.includes('固定种子')));
});

test('六炎全场加速与克莱门莎自身的侵蚀恢复速度相加，非炎干员不抽取随机损伤', () => {
  const base = input(0);
  const secondBurst = (stacks: number, yan: boolean) => {
    const team = { members: [{ ...base.team.members[0]!, build: createKitBuild('char_4231_clemnt', 'golden', 3) }] };
    const scenario = { ...base.scenario, target: { ...base.scenario.target, def: 300, res: 30 } };
    const covenants = [{ id: 'egirShip', active: true, contributors: 3, stacks }, ...(yan ? base.covenants! : [])];
    const run = simulateTeamBattle({ ...base, scenario, team, covenants }, undefined, 0, undefined,
      { random: () => assert.fail('非炎干员不应判定') });
    return run.members.get('a')!.events.filter(e => e.modelId === 'element:erosion')[1]!.t;
  };
  assert.equal(secondBurst(0, false), 37.2);
  assert.ok(Math.abs(secondBurst(500, false) - 34.8) < 1e-6);
  assert.ok(Math.abs(secondBurst(500, true) - 32.4) < 1e-6);
});

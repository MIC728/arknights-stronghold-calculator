import assert from 'node:assert/strict';
import test from 'node:test';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { CalculateInput } from '../src/domain/calculate-input.ts';
import { ALWAYS } from '../src/domain/target.ts';
import { prepareDamageRun, simulateTeamBattle } from '../src/engine/battle.ts';
import { buildBattleEnemies } from '../src/engine/battle-setup.ts';
import { createStatTargetReader, createTargetReader } from '../src/engine/target-runtime.ts';
import { swiftRecovery } from '../src/resolve/covenant-state.ts';
import boss from '../src/data/json/angel2-timing.json' with { type: 'json' };
import wave from '../src/data/json/angel2-wave-timing.json' with { type: 'json' };
import { AttackFrameSchedule, type AttackFrameProfile, type AttackFrameRow } from '../src/timing/attack-frame-schedule.ts';

const swift = { id: 'swiftShip', active: true, stacks: 40, contributors: 2 };
const input: CalculateInput = {
  team: { members: [
    { slotId: 'subject', role: 'subject', covenantIds: ['swiftShip'], build: createKitBuild('char_1050_chen3', 'golden', 3) },
    { slotId: 'other', role: 'support', build: createKitBuild('char_4037_demetr', 'golden', 1) },
  ] },
  covenantMode: 'manual', covenants: [swift],
  scenario: {
    phases: [{ kind: 'wave', duration: 20, tickRate: 30 }, { kind: 'boss', duration: 75, tickRate: 20 }],
    target: { hp: 1e9, def: 400, res: 10 },
    rounding: DEFAULT_ROUNDING, formula: DEFAULT_FORMULA,
  },
};

test('连续战斗和独立回合的轻量累计都与完整事件逐人相等', () => {
  for (const resetEachPhase of [true, false]) {
    const config = { ...input, scenario: { ...input.scenario, battle: { resetEachPhase } } };
    const full = simulateTeamBattle(config);
    const run = prepareDamageRun(config);
    const totals = run();
    for (const [id, member] of full.members) {
      assert.equal(totals.get(id), member.events.reduce((sum, event) => sum + event.amount, 0));
    }
    assert.deepEqual(run(), totals);
  }
});

test('迅捷仅在注入随机源时走独立判定，连续复用计划不串状态', () => {
  for (const [a, b, recovery] of [[0, 0, 27], [0, 0.9, 12], [0.9, 0, 15], [0.9, 0.9, 0]] as const) {
    const draws = [a, b];
    assert.equal(swiftRecovery(swift, true, 20, () => draws.shift()!), Math.min(recovery, 20));
    assert.equal(draws.length, 0);
  }
  const run = prepareDamageRun(input);
  const expected = run();
  const keys: string[] = [];
  const success = run((slot, kind) => {
    keys.push(slot + '/' + kind);
    return 0;
  });
  assert.ok(keys.includes('subject/own'));
  assert.ok(keys.includes('subject/team'));
  assert.ok(keys.includes('other/team'));
  assert.notDeepEqual(run(() => 0.99), success);
  assert.deepEqual(run(() => 0), success);
  assert.deepEqual(run(), expected);
});

test('目标缓存区分目标、同帧替换、窗口边界、倒查与状态标记', () => {
  const enemies = buildBattleEnemies(input.scenario, 2, 1e9);
  let t = 0;
  const read = createTargetReader(input.scenario, [], enemies, [], 0, [], { byTarget: new Map() }, () => false, () => t);
  const flags = createStatTargetReader(input.scenario, enemies, () => t);
  const enemy = enemies[0]!;
  const draft = { k: 'defShredFlat', v: 20, name: 'test', src: 'test', uptime: ALWAYS, start: 1, end: 2 } as const;
  enemy.modifiers.set('a', draft);
  assert.equal(read(0).def, 400);
  t = 1;
  assert.equal(read(0).def, 380);
  enemy.modifiers.set('a', { ...draft, v: 30 });
  assert.equal(read(0).def, 370);
  assert.equal(read(1).def, 400);
  enemy.flags.set('frozen', { flag: 'frozen', src: 'test', end: 2 });
  assert.equal(read(0).res, 0);
  assert.deepEqual(flags(0).flags, read(0).flags);
  t = 2;
  assert.equal(read(0).def, 400);
  assert.equal(read(0).res, 10);
  assert.deepEqual(flags(0).flags, read(0).flags);
  assert.equal(read(0, 1).def, 370);
});

test('父组持有冷却，子攻击收招清零不能让同组另一子项提前起手', () => {
  for (const table of [boss, wave]) {
    assert.notEqual(table.forms.s1.cooldownOwner, table.forms.s3.cooldownOwner);
    const profile = table as unknown as AttackFrameProfile;
    const first = profile.forms.s1!;
    const second = { ...first, component: 'sibling' };
    const s = new AttackFrameSchedule({ ...profile, forms: { first, second } });
    const row: AttackFrameRow = [3, 3, 4 * profile.step, 3 * profile.step, [2], true];
    s.sync(0, 'first', row);
    s.start(0, 'first', row, { targets: [0], castIndex: 0 }, () => assert.fail());
    assert.equal(s.nextStart, 5);
    s.advance(3, 'first', () => {});
    s.syncMode(4, 'second', row, 'buffTick');
    assert.equal(s.nextStart, 5);
  }
});

test('全队同步攻击先于陈 S3 等待中的段，目标同帧被击杀后不再结算该段', () => {
  const team: CalculateInput['team'] = { members: [
    { slotId: 'a', role: 'subject', build: createKitBuild('char_1050_chen3', 'golden', 3) },
    { slotId: 'b', role: 'support', build: createKitBuild('char_4198_christ', 'golden', 1, null) },
  ] };
  const run = (hp: number) => simulateTeamBattle({
    team, covenantMode: 'manual',
    scenario: { ...input.scenario, phases: [{ kind: 'boss', duration: 24, tickRate: 20 }], target: { hp, def: 0, res: 0 } },
  }).members;
  const durable = run(1e9);
  const t = 20.8;
  assert.ok(durable.get('a')!.events.some(e => e.t === t && e.modelId === 'chen3.s3.strike'));
  assert.ok(durable.get('b')!.events.some(e => e.t === t && e.modelId === 'attack.normal'));
  const before = [...durable.values()].flatMap(m => m.events)
    .reduce((sum, e) => e.t < t ? sum + e.amount : sum, 0);
  const lethal = run(before + 1);
  assert.equal(lethal.get('b')!.events.at(-1)!.t, t);
  assert.ok(lethal.get('a')!.events.at(-1)!.t < t);
});

test('星极 S2 开技当帧即按阻挡目标选敌', () => {
  const run = (target: number) => simulateTeamBattle({
    team: { members: [{ slotId: 'a', role: 'subject', build: createKitBuild('char_274_astesi', 'golden', 2, null) }] },
    covenantMode: 'manual',
    customBuffs: [{ id: 'sp', kind: 'initialSp', value: 100, scope: { mode: 'all' } }],
    scenario: { ...input.scenario, phases: [{ kind: 'boss', duration: 2, tickRate: 20 }],
      target: { hp: 1e9, def: 0, res: 40 },
      battle: { targetCount: 2, events: [
        { kind: 'block', targets: [1], slotId: 'a', at: 0 },
        { kind: 'freeze', target, duration: 2, at: 0 },
      ] },
    },
  }).members.get('a')!;
  const blocked = run(1);
  assert.equal(blocked.main.casts[0], 0);
  assert.equal(blocked.events[0]!.t, 0);
  assert.equal(blocked.events[0]!.amount, blocked.events[1]!.amount);
  assert.ok(blocked.events[0]!.amount > run(0).events[0]!.amount);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { TeamMember } from '../src/domain/team.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';

const make = (id: string, slotId: string, state: 'normal' | 'golden' = 'golden'): TeamMember => ({
  slotId, build: createKitBuild(id, state, 2), role: 'support',
});
const run = (members: TeamMember[], stacks: number, contributors = 3) => simulateTeamBattle({
  team: { members }, covenants: [{ id: 'egirShip', active: true, contributors, stacks }],
  covenantMode: 'manual', scenario: {
    phases: [{ kind: 'boss', duration: 42, tickRate: 20 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
  },
});
const ulpia = make('char_4145_ulpia', 'u');
const deep = make('char_4137_udflow', 'd');
const clem = make('char_4231_clemnt', 'c');

test('无坐标可限定四邻；同名来源独立加成，吞噬退场不撤回部署增益', () => {
  const first = { ...deep, alliesInRange: ['c'] };
  const second = { ...deep, slotId: 'd2' };
  const { members } = run([first, second, clem], 100);
  assert.equal(members.get('c')!.panel.atStart.aspd, 120);
  assert.equal(members.get('d2')!.panel.atStart.aspd, 110);
  const after = run([{ ...clem, egirTarget: 'd' }, make(deep.build.operatorId, 'd', 'normal')], 20);
  assert.equal(after.members.get('d')!.events.length, 0);
  assert.equal(after.members.get('c')!.panel.atStart.aspd, 101);
});

test('阿戈尔开场增益按普通 20 / 精锐 10 整档，覆盖自己和四邻，30 秒到期', () => {
  for (const state of ['normal', 'golden'] as const) {
    const team = [
      { ...make(ulpia.build.operatorId, 'u', state), pos: { row: 0, col: 0 } },
      { ...make(deep.build.operatorId, 'd', state), pos: { row: 0, col: 1 } },
      { ...clem, pos: { row: 1, col: 0 } },
    ];
    const baseline = run(team, 0);
    const battle = run(team, 119);
    const steps = state === 'normal' ? 5 : 11;
    for (const [slot, { panel }] of battle.members) {
      const base = baseline.members.get(slot)!.panel.atStart;
      assert.equal(panel.atStart.atkPctTotal, base.atkPctTotal + steps);
      assert.equal(panel.atStart.aspd, base.aspd + (slot === 'c' ? 0 : steps));
    }
    const hits = battle.members.get('c')!.events.filter(e => e.modelId === 'clemnt.attack');
    const late = hits.find(e => e.t >= 30)!;
    const early = hits.find(e => e.t < 10)!;
    assert.ok(Math.abs(early.amount / late.amount - (1 + steps / 100)) < 1e-8);
  }
});

test('阿戈尔吞噬按身前目标传递，每名阿戈尔都能发起，阵亡者不再输出', () => {
  const team = [{ ...deep, egirTarget: 'c' }, { ...clem, egirTarget: 'v' }, make('char_325_bison', 'v')];
  const battle = run(team, 0);
  const { members } = battle;
  const base = run([deep, clem, team[2]!], 0).members;
  const gain = (slot: string) => members.get(slot)!.panel.atStart.atk - base.get(slot)!.panel.atStart.atk;
  // 两位目标均无战中加攻。白值含养成，不能把 c 刚吞来的攻击再传一次。
  assert.equal(gain('d'), 1342);
  assert.equal(gain('c'), 388);
  assert.equal(members.get('c')!.events.length, 0);
  assert.equal(members.get('v')!.events.length, 0);
  assert.ok(run(team, 0, 6).members.get('c')!.events.length > 0);
  assert.equal(battle.covenantStacks.egirShip, 0);
});

test('相向吞噬只保留靠左来源的标记，多个标记可以依次击倒高生命目标', () => {
  const left = { ...deep, pos: { row: 0, col: 0 }, egirTarget: 'u' };
  const right = { ...make(ulpia.build.operatorId, 'u', 'normal'), pos: { row: 0, col: 1 }, egirTarget: 'd' };
  const once = run([right, left], 20).members;
  assert.ok(once.get('d')!.events.length > 0);
  assert.ok(once.get('u')!.events.length > 0);
  const twice = run([right, left, { ...clem, egirTarget: 'u' }], 20).members;
  assert.equal(twice.get('u')!.events.length, 0);
  assert.ok(twice.get('u')!.warnings.some(w => w.includes('吞噬击倒')));
});

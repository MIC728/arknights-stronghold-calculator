import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTeam, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { CalculateInput, TeamMember } from '../src/index.ts';

const member = (slotId: string, operatorId: string, skill: 1 | 2 | 3): TeamMember => ({
  slotId, role: 'support', build: createKitBuild(operatorId, 'golden', skill),
});
const subject = member('subject', 'char_113_cqbw', 2);
const skadi = member('skadi', 'char_1012_skadi2', 2);
const cetsyr: TeamMember = {
  slotId: 'cetsyr', role: 'support', build: createKitBuild('char_4134_cetsyr', 'golden', 2, null),
};
const input = (members: readonly TeamMember[]): CalculateInput => ({
  team: { members }, bucketSeconds: 0, covenantMode: 'manual',
  scenario: {
    phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
    target: { def: 0, res: 0, hp: 1e9 }, rounding: DEFAULT_ROUNDING, formula: DEFAULT_FORMULA,
  },
});
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-7,
  `${actual} != ${expected}`);

test('鼓舞使用给予者攻击力，作为最终加算施加给队友', () => {
  const attacker = { ...subject, covenantIds: ['yanShip'] };
  const covenant = { id: 'yanShip', active: true, contributors: 2, stacks: 80 } as const;
  const base = calculateTeam({ ...input([attacker, skadi]), covenants: [covenant],
    team: { members: [attacker, { ...skadi, build: { ...skadi.build, skillIndex: 1 } }] },
  });
  const withSupport = calculateTeam({ ...input([attacker, skadi]), covenants: [covenant] });
  const giver = withSupport.get(skadi.slotId)!.panel.atStart;
  const receiver = withSupport.get(subject.slotId)!.panel.atStart;
  near(receiver.atk, base.get(subject.slotId)!.panel.atStart.atk);
  near(giver.atk, base.get(skadi.slotId)!.panel.atStart.atk);
  const buff = withSupport.get(subject.slotId)!.battle.support.find(
    (m) => m.src.includes('浊心斯卡蒂') && m.k === 'atkFinalAdd',
  )!;
  assert.ok(buff);
  assert.ok(Math.abs(buff.start - 64) < 0.1, `start=${buff.start}`);
  assert.equal(buff.end, Infinity);
  near(buff.v, 0.45 * giver.atk);
});

test('浊心斯卡蒂和魔王的鼓舞重叠时只保留更高倍率', () => {
  const compareInput = { ...input([subject, skadi, cetsyr]), bucketSeconds: 0.1 };
  const combined = calculateTeam(compareInput).get(subject.slotId)!;
  const bardOnly = calculateTeam({ ...compareInput, team: { members: [subject, cetsyr] } }).get(subject.slotId)!;
  const skadiBuff = combined.battle.support.find((m) => m.src.includes('浊心斯卡蒂') && m.k === 'atkFinalAdd')!;
  assert.ok(skadiBuff);
  const buff = combined.battle.support.find((m) => m.src.includes('魔王') && m.k === 'atkFinalAdd' && m.end > skadiBuff.start)!;
  assert.ok(buff);
  const overlapStart = Math.max(buff.start, skadiBuff.start);
  const overlap = combined.series!.filter((b) => b.start >= overlapStart && b.end < buff.end && b.damage > 0);
  assert.ok(overlap.length > 0);
  for (const bucket of overlap) near(bucket.damage, bardOnly.series!.find((b) => b.start === bucket.start)!.damage);
});

test('精准：地面成员不足 3 人只吃加攻，3 人档才无视防御', () => {
  const melee = { ...member('melee', 'char_4145_ulpia', 3), covenantIds: ['preciShip'] };
  const team = input([melee]);
  const base = calculateTeam(team);
  const two = calculateTeam({ ...team,
    covenants: [{ id: 'preciShip', active: true, contributors: 2, stacks: 100 }] });
  // 作为精准成员：2 人档也吃攻击力。
  near(two.get(melee.slotId)!.panel.atStart.atk, base.get(melee.slotId)!.panel.atStart.atk * 2.3);
  // 但 30% 无视防御是 `if contributors:3` 的独立 hook，2 人档不生效。
  assert.equal(two.get(melee.slotId)!.panel.atStart.ignoreDefPct, 0);
  const three = calculateTeam({ ...team,
    covenants: [{ id: 'preciShip', active: true, contributors: 3, stacks: 100 }] });
  assert.equal(three.get(melee.slotId)!.panel.atStart.ignoreDefPct, 30);
});

test('精准：成员不分部署位，3 人时对全部远程生效', () => {
  const ranged = { ...subject, covenantIds: ['preciShip'] };
  const melee = { ...member('melee', 'char_4145_ulpia', 3), covenantIds: ['preciShip'] };
  const otherRanged = { ...subject, slotId: 'ranged', covenantIds: [] };
  const team = input([ranged, melee, otherRanged]);
  const base = calculateTeam(team);
  const buffed = calculateTeam({ ...team, covenants: [{ id: 'preciShip', active: true, contributors: 3, stacks: 100 }] });
  near(buffed.get(ranged.slotId)!.panel.atStart.atk, base.get(ranged.slotId)!.panel.atStart.atk * 2.3);
  // 地面干员转职精准：成员本人照样吃攻击与 3 人档的 30% 无视防御。
  near(buffed.get(melee.slotId)!.panel.atStart.atk, base.get(melee.slotId)!.panel.atStart.atk * 2.3);
  assert.equal(buffed.get(melee.slotId)!.panel.atStart.ignoreDefPct, 30);
  near(buffed.get(otherRanged.slotId)!.panel.atStart.atk, base.get(otherRanged.slotId)!.panel.atStart.atk * 2.3);
  assert.equal(buffed.get(otherRanged.slotId)!.panel.atStart.ignoreDefPct, 30);
});

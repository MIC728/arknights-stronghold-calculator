import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDraft, selectedBoss } from '../src/api/engine.ts';
import type { ScenarioSettings } from '../src/api/engine.ts';
import { chooseOperator, defaultScenarioSettings } from '../src/lineup.ts';
import { emptyDraft, emptyMember } from '../src/state/draft.ts';

test('Boss 在 5 秒内死亡时，全队峰值仍使用完整窗口', () => {
  const draft = emptyDraft();
  draft.members = [chooseOperator(emptyMember(), 'char_4133_logos', 'golden')];
  const settings = { ...defaultScenarioSettings(), targetHp: 1, duration: 60 };
  const result = evaluateDraft(draft, settings);
  const durable = evaluateDraft(draft, { ...settings, targetHp: 1e9 });
  assert.notEqual(result.totals.battleDamage, durable.totals.battleDamage);
  assert.ok(result.combatDuration < 5);
  assert.equal(result.totals.steadyDps, result.totals.battleDamage / result.combatDuration);
  assert.equal(durable.combatDuration, durable.duration);
  assert.equal(durable.totals.steadyDps, durable.totals.battleDamage / durable.duration);
  assert.deepEqual(result.totals.peaks, durable.totals.peaks);
  const first = result.members[0]!.report.skillRounds![0]!;
  assert.ok(first.dps !== null && first.dps > 0);
  assert.deepEqual(first, durable.members[0]!.report.skillRounds![0]);
  assert.deepEqual(result.totals.peaks.map(({ seconds }) => seconds), [1, 2, 3, 4, 5]);
  for (const { start, end, seconds, damage, dps, damageBySlot } of result.totals.peaks) {
    assert.ok(Math.abs(end - start - seconds) < 1e-8);
    assert.ok(start >= 0 && end <= 60 && dps > 0);
    assert.equal(dps, damage / seconds);
    assert.ok(Math.abs(damageBySlot[result.members[0]!.slotId]! / seconds - dps) < 1e-8);
  }
});

test('茧的完整技能轮次和奥术拆账保留真实血线闪避', () => {
  const draft = emptyDraft();
  draft.members = [chooseOperator(emptyMember(), 'char_4133_logos', 'golden')];
  draft.covenantMode = 'manual';
  draft.covenants = [{ id: 'arcaneShip', name: '奥术', stacks: 1000, active: true, level: 1, confidence: 1, warnings: [], bbox: null }];
  draft.buffs = [{ id: 'atk', presetId: 'atk_pct', value: 4000, scope: { mode: 'all' }, enabled: true }];
  const settings: ScenarioSettings = { ...defaultScenarioSettings(), phase: 'boss', duration: 65,
    boss: { bossId: 'boss_12', modeId: 'mode_single_8' } };
  const target = selectedBoss(settings)!.target;
  const result = evaluateDraft(draft, settings);
  const withDodge = result.members[0]!.report;
  const withoutDodge = evaluateDraft(draft, { ...settings, boss: undefined,
    targetHp: target.hp, targetDef: target.def, targetRes: target.res }).members[0]!.report;
  const [withRound, withoutRound] = [withDodge.skillRounds![0]!, withoutDodge.skillRounds![0]!];
  const arcane = (round: typeof withRound) => round.byModel.find(({ modelId }) => modelId === 'covenant:arcaneShip')!;
  assert.equal(withRound.start, withoutRound.start);
  assert.equal(withRound.end, withoutRound.end);
  assert.ok(result.combatDuration < withRound.end);
  assert.equal(result.totals.steadyDps, withDodge.metrics.battleDamage / result.combatDuration);
  assert.ok(withRound.damage > withDodge.metrics.battleDamage);
  assert.ok(arcane(withRound).hits < arcane(withoutRound).hits);
  assert.ok(arcane(withRound).damage < arcane(withoutRound).damage);
});

test('茧未被击破时，全队稳态使用含血线闪避的实战伤害', () => {
  const draft = emptyDraft();
  draft.members = [chooseOperator(emptyMember(), 'char_1035_wisdel', 'golden'),
    chooseOperator(emptyMember(), 'char_4133_logos', 'golden')];
  draft.covenantMode = 'manual';
  draft.covenants = [{ id: 'arcaneShip', name: '奥术', stacks: 300, active: true, level: 1, confidence: 1, warnings: [], bbox: null }];
  draft.buffs = [{ id: 'atk', presetId: 'atk_pct', value: 40, scope: { mode: 'all' }, enabled: true }];
  const settings: ScenarioSettings = { ...defaultScenarioSettings(), phase: 'boss', duration: 60,
    boss: { bossId: 'boss_12', modeId: 'mode_single_8' } };
  const result = evaluateDraft(draft, settings);
  const target = selectedBoss(settings)!.target;
  const withoutDodge = evaluateDraft(draft, { ...settings, boss: undefined,
    targetHp: target.hp, targetDef: target.def, targetRes: target.res });
  assert.equal(result.members.length, 2);
  assert.ok(result.totals.battleDamage > target.hp / 4 && result.totals.battleDamage < target.hp);
  assert.equal(result.combatDuration, 60);
  assert.equal(withoutDodge.combatDuration, 60);
  assert.ok(result.totals.steadyDps < withoutDodge.totals.steadyDps);
  assert.equal(result.totals.steadyDps, result.totals.battleDamage / 60);
  for (const { report } of result.members) assert.equal(report.metrics.steadyDps, report.metrics.battleDamage / 60);
});

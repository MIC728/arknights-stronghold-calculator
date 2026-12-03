import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDraft } from '../src/api/engine.ts';
import { chooseOperator, defaultScenarioSettings } from '../src/lineup.ts';
import { emptyDraft, emptyMember } from '../src/state/draft.ts';

test('Boss 在 5 秒内死亡时，全队峰值仍使用完整窗口', () => {
  const draft = emptyDraft();
  draft.members = [chooseOperator(emptyMember(), 'char_4133_logos', 'golden')];
  const settings = { ...defaultScenarioSettings(), targetHp: 1, duration: 60 };
  const result = evaluateDraft(draft, settings);
  const durable = evaluateDraft(draft, { ...settings, targetHp: 1e9 });
  assert.notEqual(result.totals.battleDamage, durable.totals.battleDamage);
  assert.deepEqual(result.totals.peaks, durable.totals.peaks);
  const first = result.members[0]!.report.skillRounds![0]!;
  assert.ok(first.dps !== null && first.dps > 0);
  assert.deepEqual(first, durable.members[0]!.report.skillRounds![0]);
  assert.deepEqual(result.totals.peaks.map(({ seconds }) => seconds), [1, 2, 3, 4, 5]);
  for (const { start, end, seconds, damage, dps } of result.totals.peaks) {
    assert.ok(Math.abs(end - start - seconds) < 1e-8);
    assert.ok(start >= 0 && end <= 60 && dps > 0);
    assert.equal(dps, damage / seconds);
  }
});

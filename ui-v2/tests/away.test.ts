import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeShare, encodeShare } from '../src/share.ts';
import { evaluateDraft, toCovenants } from '../src/api/engine.ts';
import { chooseOperator, defaultScenarioSettings, editMember } from '../src/lineup.ts';
import { emptyDraft, emptyMember } from '../src/state/draft.ts';

function draftWithAway(away: boolean) {
  const draft = emptyDraft();
  const member = editMember(chooseOperator(emptyMember(), 'char_4064_mlynar', 'golden'), away ? { away: true } : {});
  draft.members = [{ ...member, equipment: [] }];
  return draft;
}

test('分享链接 round-trip：暂离标记 away=true / false', async () => {
  const draft = emptyDraft();
  const onDuty = { ...editMember(chooseOperator(emptyMember(), 'char_4064_mlynar', 'golden'), {}), equipment: [] };
  const away = { ...editMember(chooseOperator(emptyMember(), 'char_1050_chen3', 'golden'), { away: true }), equipment: [] };
  draft.members = [onDuty, away];
  const encoded = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(encoded);
  assert.equal(decoded.members.length, 2);
  // 在阵成员：away 保持缺省（未设置）
  assert.notEqual(decoded.members[0]?.away, true);
  // 暂离成员：away 还原为 true
  assert.equal(decoded.members[1]?.away, true);
});

test('未设置 away 的成员经分享后仍为在阵（等价旧格式缺省 false）', async () => {
  const draft = draftWithAway(false);
  const encoded = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(encoded);
  assert.equal(decoded.members[0]?.away, undefined);
});

test('暂离成员不进入伤害报告，但在册（draft.members / 盟约）中保留', () => {
  const onDuty = draftWithAway(false);
  const away = draftWithAway(true);
  const onResult = evaluateDraft(onDuty, defaultScenarioSettings());
  const awayResult = evaluateDraft(away, defaultScenarioSettings());
  // 在阵：有 1 条报告；暂离：0 条（核心排除）
  assert.equal(onResult.members.length, 1);
  assert.equal(awayResult.members.length, 0);
  // 暂离后 draft.members 不变，盟约统计（读 draft.members）保持一致
  assert.equal(away.members.length, 1);
  assert.deepEqual(
    toCovenants(away).map((c) => [c.id, c.contributors, c.active]),
    toCovenants(onDuty).map((c) => [c.id, c.contributors, c.active]),
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeShare, encodeShare } from '../src/share.ts';
import { chooseOperator, defaultScenarioSettings, editMember } from '../src/lineup.ts';
import { emptyDraft, emptyMember, defaultCultivationNum } from '../src/state/draft.ts';
import { toBuild, effectiveBuildSettings } from '../src/api/engine.ts';

test('v8 分享保留成员养成档 + 全队潜力/养成配置', async () => {
  const draft = emptyDraft();
  const a = editMember(chooseOperator(emptyMember(), 'char_4211_snhunt', 'golden'), { cultivationTier: 1001, potential: 3 });
  const b = editMember(chooseOperator(emptyMember(), 'char_618_acrbot', 'normal'), { cultivationTier: 0 });
  draft.members = [a, b];
  draft.potentialMode = 'per';
  draft.teamPotential = 4;
  draft.teamCultivationTier = 2001;

  const token = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(token);

  assert.equal(decoded.potentialMode, 'per');
  assert.equal(decoded.teamPotential, 4);
  assert.equal(decoded.teamCultivationTier, 2001);
  assert.equal(decoded.members[0]?.cultivationTier, 1001);
  assert.equal(decoded.members[1]?.cultivationTier, 0);
});

test('team 模式用全队潜力/养成；per 模式用成员自身', async () => {
  const draft = emptyDraft();
  const member = editMember(chooseOperator(emptyMember(), 'char_4211_snhunt', 'normal'), { cultivationTier: 1, potential: 2 });
  draft.members = [member];

  draft.potentialMode = 'team';
  draft.teamPotential = 4;
  draft.teamCultivationTier = 2060;
  assert.deepEqual(effectiveBuildSettings(member, draft), { potential: 4, cultivationTier: 2060 });
  assert.equal(toBuild(member, draft)?.potential, 4);
  assert.equal(toBuild(member, draft)?.cultivationTier, 2060);

  draft.potentialMode = 'per';
  assert.deepEqual(effectiveBuildSettings(member, draft), { potential: 2, cultivationTier: 1 });
  assert.equal(toBuild(member, draft)?.potential, 2);

  // 旧草稿缺字段：team 模式、潜力 0、最高养成档。
  const legacy = { ...member } as typeof member;
  delete (legacy as { cultivationTier?: number }).cultivationTier;
  const oldDraft = { members: [legacy] } as typeof draft;
  delete (oldDraft as { potentialMode?: string }).potentialMode;
  delete (oldDraft as { teamPotential?: number }).teamPotential;
  delete (oldDraft as { teamCultivationTier?: number }).teamCultivationTier;
  assert.deepEqual(effectiveBuildSettings(legacy, oldDraft), { potential: 0, cultivationTier: defaultCultivationNum() });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDraft } from '../src/api/engine.ts';
import { chooseOperator, defaultScenarioSettings, detachScreenshot } from '../src/lineup.ts';
import { decodeShare, encodeShare } from '../src/share.ts';
import { emptyDraft, emptyMember, makeCovenant } from '../src/state/draft.ts';

test('阿戈尔身前和四邻按槽位配置，重排、另存和分享后保留，暂离时跳过', async () => {
  const draft = emptyDraft();
  const make = (id: string) => chooseOperator(emptyMember(), id, 'golden');
  const source = make('char_4137_udflow');
  const first = make('char_4231_clemnt');
  const second = make('char_4231_clemnt');
  source.egirTarget = second.slotId;
  source.egirNeighbors = [second.slotId];
  draft.members = [first, source, second];
  draft.covenantMode = 'manual';
  draft.covenants = [makeCovenant('egirShip', 10, true, 1)];
  const settings = { ...defaultScenarioSettings(), duration: 15 };
  const copy = detachScreenshot(draft);
  const share = await decodeShare(await encodeShare({ draft, settings }));
  for (const config of [draft, copy, share.draft]) {
    const [a, b, c] = config.members;
    assert.equal(b!.egirTarget, c!.slotId);
    assert.deepEqual(b!.egirNeighbors, [c!.slotId]);
    const results = evaluateDraft(config, settings);
    const report = (key: string) => results.members.find(m => m.slotId === key)!.report;
    assert.equal(report(a!.slotId).panel.atStart.aspd, 100);
    assert.equal(report(c!.slotId).panel.atStart.aspd, 101);
    assert.ok(report(a!.slotId).metrics.battleDamage > 0);
    assert.equal(report(c!.slotId).metrics.battleDamage, 0);
    c!.away = true;
    const away = evaluateDraft(config, settings);
    assert.ok(away.members.find(m => m.slotId === b!.slotId)!.report.panel.atStart.atk < report(b!.slotId).panel.atStart.atk);
  }
});

test('六炎分享保留采样精度，重新载入得到相同的均值', async () => {
  const draft = emptyDraft();
  draft.members = [chooseOperator(emptyMember(), 'char_1050_chen3', 'golden')];
  draft.covenantMode = 'manual';
  draft.covenants = [makeCovenant('yanShip', 300, true, 2)];
  const settings = { ...defaultScenarioSettings(), duration: 30, sampling: 'high' as const };
  const copy = await decodeShare(await encodeShare({ draft, settings }));
  assert.equal(copy.settings.sampling, 'high');
  const result = evaluateDraft(copy.draft, copy.settings);
  assert.equal(result.sampling?.method, 'mc');
  assert.equal(result.totals.steadyDps, evaluateDraft(draft, settings).totals.steadyDps);
});

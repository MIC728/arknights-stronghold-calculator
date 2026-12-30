import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeShare, encodeShare } from '../src/share.ts';
import { chooseOperator, defaultScenarioSettings, editMember } from '../src/lineup.ts';
import { emptyDraft, emptyMember } from '../src/state/draft.ts';

test('分享链接保留自定义 Buff 与干员等阶', async () => {
  const draft = emptyDraft();
  draft.members = [editMember(chooseOperator(emptyMember(), 'char_1050_chen3', 'golden'), { tier: 6 })];
  draft.buffs = [
    { id: 'b1', presetId: 'atk_pct', value: 30, valueMode: 'percent', scope: { mode: 'all' }, enabled: true },
    { id: 'b2', presetId: 'aspd', value: 20, scope: { mode: 'members', memberKeys: ['char_1050_chen3#1'] }, enabled: true },
  ];
  const encoded = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(encoded);
  assert.equal(decoded.members[0]?.tier, 6);
  assert.equal(decoded.buffs.length, 2);
  assert.deepEqual(decoded.buffs[0]?.scope, { mode: 'all' });
  assert.equal(decoded.buffs[0]?.value, 30);
  assert.deepEqual(decoded.buffs[1]?.scope, { mode: 'members', memberKeys: ['char_1050_chen3#1'] });
});

test('分享链接保留额外伤害字段（伤害类型 / 独立命中）', async () => {
  const draft = emptyDraft();
  draft.buffs = [
    // 独立命中 + 元素
    { id: 'x1', presetId: 'extra_damage', value: 40, extraMode: 'hit', damageType: 'element', scope: { mode: 'all' }, enabled: true },
    // 直伤 + 物理
    { id: 'x2', presetId: 'extra_damage', value: 25, extraMode: 'direct', damageType: 'physical', scope: { mode: 'members', memberKeys: ['char_1050_chen3#1'] }, enabled: true },
    // 无视防御（固定点数）应保留 valueMode，不受额外伤害字段影响
    { id: 'x3', presetId: 'ignore_def', value: 100, valueMode: 'flat', scope: { mode: 'all' }, enabled: true },
  ];
  const encoded = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(encoded);
  assert.equal(decoded.buffs.length, 3);
  const [x1, x2] = decoded.buffs;
  assert.equal(x1?.damageType, 'element');
  assert.equal(x1?.extraMode, 'hit');
  assert.equal(x1?.value, 40);
  assert.equal(x2?.damageType, 'physical');
  assert.equal(x2?.extraMode, 'direct');
  assert.deepEqual(x2?.scope, { mode: 'members', memberKeys: ['char_1050_chen3#1'] });
  // 简化后的模型不应再带 propagate 字段。
  assert.ok(!('propagate' in (x1 as object)));
});

test('分享链接保留攻击力固定值的白值/最终加算方式', async () => {
  const draft = emptyDraft();
  draft.buffs = [
    { id: 'f1', presetId: 'atk_pct', value: 50, valueMode: 'flat', flatStage: 'base', scope: { mode: 'all' }, enabled: true },
    { id: 'f2', presetId: 'atk_pct', value: 80, valueMode: 'flat', flatStage: 'final', scope: { mode: 'all' }, enabled: true },
  ];
  const encoded = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(encoded);
  assert.equal(decoded.buffs.length, 2);
  assert.equal(decoded.buffs[0]?.valueMode, 'flat');
  assert.equal(decoded.buffs[0]?.flatStage, undefined);
  assert.equal(decoded.buffs[1]?.valueMode, 'flat');
  assert.equal(decoded.buffs[1]?.flatStage, 'final');
});

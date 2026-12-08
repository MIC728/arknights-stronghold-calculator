import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUFF_PRESET_GROUPS, DMG_UP_TYPE_OPTIONS, dmgUpGroupFor, presetOf } from '../src/buff-presets.ts';
import { decodeShare, encodeShare } from '../src/share.ts';
import { evaluateDraft } from '../src/api/engine.ts';
import { chooseOperator, defaultScenarioSettings, editMember } from '../src/lineup.ts';
import { emptyDraft, emptyMember } from '../src/state/draft.ts';

test('伤害组只列 dmg_up + independent_mult，且 dmg_up 提供 5 种伤害类型', () => {
  const damage = BUFF_PRESET_GROUPS.find((g) => g.id === 'damage');
  assert.deepEqual(damage?.presetIds, ['dmg_up', 'independent_mult']);
  assert.deepEqual(DMG_UP_TYPE_OPTIONS.map((o) => o.value), ['general', 'physical', 'arts', 'true', 'element']);
  assert.deepEqual(presetOf('dmg_up')?.selectableDamageTypes, ['general', 'physical', 'arts', 'true', 'element']);
  // 旧的分类模板仍在 BUFF_PRESETS（presetOf 可解析），但不出现在任何 picker 组里。
  for (const id of ['phys_dmg_up', 'arts_dmg_up', 'true_dmg_up', 'element_dmg_up']) {
    assert.ok(presetOf(id), `${id} should still resolve`);
    assert.ok(!BUFF_PRESET_GROUPS.some((g) => g.presetIds.includes(id)), `${id} must not be offered`);
  }
});

test('dmg_up 伤害类型 → 分组键与旧模板一致', () => {
  assert.equal(dmgUpGroupFor(undefined), 'dmg_up');
  assert.equal(dmgUpGroupFor('physical'), 'phys_dmg_up');
  assert.equal(dmgUpGroupFor('arts'), 'arts_dmg_up');
  assert.equal(dmgUpGroupFor('true'), 'true_dmg_up');
  assert.equal(dmgUpGroupFor('element'), 'element_dmg_up');
});

test('分享链接 round-trip：dmg_up + 物理 / 通用（undefined）', async () => {
  const draft = emptyDraft();
  draft.buffs = [
    // 合并后 dmg_up 选物理
    { id: 'd1', presetId: 'dmg_up', value: 25, damageType: 'physical', scope: { mode: 'all' }, enabled: true },
    // 合并后 dmg_up 通用（无 damageType）
    { id: 'd2', presetId: 'dmg_up', value: 15, scope: { mode: 'all' }, enabled: true },
    // 旧分类模板（aritfact 兼容）
    { id: 'd3', presetId: 'arts_dmg_up', value: 20, scope: { mode: 'all' }, enabled: true },
  ];
  const encoded = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(encoded);
  assert.equal(decoded.buffs.length, 3);
  const [d1, d2, d3] = decoded.buffs;
  assert.equal(d1?.presetId, 'dmg_up');
  assert.equal(d1?.damageType, 'physical');
  assert.equal(d1?.value, 25);
  assert.equal(d2?.presetId, 'dmg_up');
  assert.equal(d2?.damageType, undefined);
  assert.equal(d2?.value, 15);
  // 旧分类模板保持原 id；其类型由 preset 决定，DraftBuff 上不需要 damageType。
  assert.equal(d3?.presetId, 'arts_dmg_up');
});

test('旧链接里未带类型的 dmg_up 仍按通用读取', async () => {
  const draft = emptyDraft();
  draft.members = [editMember(chooseOperator(emptyMember(), 'char_1050_chen3', 'golden'), {})];
  draft.buffs = [{ id: 'd', presetId: 'dmg_up', value: 20, scope: { mode: 'all' }, enabled: true }];
  const encoded = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(encoded);
  assert.equal(decoded.buffs[0]?.damageType, undefined);
});

test('合并后的 dmg_up(物理) 与旧 phys_dmg_up 计算结果一致', () => {
  const op = 'char_4064_mlynar'; // 物理伤害，能体现类型过滤
  type Buffs = NonNullable<ReturnType<typeof emptyDraft>['buffs']>;
  const run = (buffs: Buffs) => {
    const d = emptyDraft();
    d.members = [editMember(chooseOperator(emptyMember(), op, 'golden'), {})];
    d.members[0]!.equipment = [];
    d.buffs = buffs;
    return evaluateDraft(d, defaultScenarioSettings()).members[0]!.report.metrics.battleDamage;
  };
  const base = run([]);
  const merged = run([{ id: 'a', presetId: 'dmg_up', value: 100, damageType: 'physical', scope: { mode: 'all' }, enabled: true }]);
  const legacy = run([{ id: 'a', presetId: 'phys_dmg_up', value: 100, scope: { mode: 'all' }, enabled: true }]);
  const general = run([{ id: 'a', presetId: 'dmg_up', value: 100, scope: { mode: 'all' }, enabled: true }]);
  assert.ok(merged > base, 'merged physical should increase damage');
  assert.ok(Math.abs(merged - legacy) < 1e-6, 'merged physical must equal legacy phys preset');
  assert.ok(general > base, 'general dmg_up should increase damage');
});

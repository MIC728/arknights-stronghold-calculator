import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeSource } from '../../src/data/source-labels.ts';
import { MULTI_EXTRA_DAMAGE_NOTE, countEnabledExtraDamage, extraSummary, multiExtraDamageNote, presetOf } from '../src/buff-presets.ts';
import { evaluateDraft } from '../src/api/engine.ts';
import { chooseOperator, defaultScenarioSettings, editMember } from '../src/lineup.ts';
import { emptyDraft, emptyMember } from '../src/state/draft.ts';

test('user.extra: 来源解析成「额外命中 · 预设名」', () => {
  assert.equal(describeSource('user.extra:额外伤害倍率:buff_123'), '额外命中 · 额外伤害倍率');
  // 其它模板的 user: 前缀仍只取预设名
  assert.equal(describeSource('user:攻击力提升:buff_9'), '攻击力提升');
});

test('extraSummary 生成简洁摘要（不再含递归）', () => {
  const preset = presetOf('extra_damage')!;
  assert.equal(extraSummary(preset, { damageType: 'element', extraMode: 'hit' }), '元素 · 独立命中');
  assert.equal(extraSummary(preset, { damageType: 'physical', extraMode: 'direct' }), '物理 · 直伤');
  assert.equal(extraSummary(preset, {}), null);
});

test('多个生效中的额外伤害 Buff 触发提示；不足 2 个或已停用则不提示', () => {
  const cfg = (id: string, presetId: string, enabled = true) => ({ id, presetId, enabled });
  // 只有 1 个：不提示
  assert.equal(countEnabledExtraDamage([cfg('a', 'extra_damage')]), 1);
  assert.equal(multiExtraDamageNote([cfg('a', 'extra_damage')]), null);
  // 2 个生效中的额外伤害：提示
  assert.equal(countEnabledExtraDamage([cfg('a', 'extra_damage'), cfg('b', 'extra_damage')]), 2);
  assert.equal(multiExtraDamageNote([cfg('a', 'extra_damage'), cfg('b', 'extra_damage')]), MULTI_EXTRA_DAMAGE_NOTE);
  // 一个停用 → 只剩 1 个，不提示
  assert.equal(multiExtraDamageNote([cfg('a', 'extra_damage'), cfg('b', 'extra_damage', false)]), null);
  // 其它模板 (ignore_def) 不计入额外伤害
  assert.equal(countEnabledExtraDamage([cfg('a', 'extra_damage'), cfg('b', 'ignore_def')]), 1);
  assert.equal(multiExtraDamageNote([cfg('a', 'extra_damage'), cfg('b', 'ignore_def'), cfg('c', 'extra_damage')]), MULTI_EXTRA_DAMAGE_NOTE);
});

test('额外伤害缺少伤害类型时被引擎输入跳过（不报错）', () => {
  const draft = emptyDraft();
  draft.members = [editMember(chooseOperator(emptyMember(), 'char_1050_chen3', 'golden'), {})];
  draft.members[0]!.equipment = [];
  draft.buffs = [
    // 无 damageType：应被 buildInput 跳过，结果中不应出现 user.extra 来源
    { id: 'bad', presetId: 'extra_damage', value: 50, extraMode: 'hit', scope: { mode: 'all' }, enabled: true },
  ];
  const result = evaluateDraft(draft, defaultScenarioSettings());
  const modelIds = result.members.flatMap((m) => m.report.byModel.map((b) => b.modelId));
  assert.ok(!modelIds.some((id) => id.startsWith('user.extra:')), `unexpected extra model: ${modelIds.join(',')}`);
});

test('有效额外伤害（独立命中）经引擎输入产出 user.extra 模型', () => {
  const draft = emptyDraft();
  draft.members = [editMember(chooseOperator(emptyMember(), 'char_1050_chen3', 'golden'), {})];
  draft.members[0]!.equipment = [];
  draft.buffs = [
    { id: 'good', presetId: 'extra_damage', value: 40, extraMode: 'hit', damageType: 'physical', scope: { mode: 'all' }, enabled: true },
  ];
  const result = evaluateDraft(draft, defaultScenarioSettings());
  const modelIds = result.members.flatMap((m) => m.report.byModel.map((b) => b.modelId));
  assert.ok(modelIds.some((id) => id.startsWith('user.extra:')), `expected extra model, got: ${modelIds.join(',')}`);
});

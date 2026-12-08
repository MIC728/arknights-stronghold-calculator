import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeSource } from '../../src/data/source-labels.ts';
import { MULTI_EXTRA_DAMAGE_NOTE, countEnabledExtraDamage, extraSummary, multiExtraDamageNote, presetOf } from '../src/buff-presets.ts';
import { evaluateDraft } from '../src/api/engine.ts';
import { chooseOperator, defaultScenarioSettings, editMember } from '../src/lineup.ts';
import { decodeShare } from '../src/share.ts';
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

test('额外伤害（独立命中）只给指定上阵位生成附伤', () => {
  const draft = emptyDraft();
  draft.members = [0, 1].map(() => ({
    ...chooseOperator(emptyMember(), 'char_1050_chen3', 'golden'), equipment: [],
  }));
  draft.buffs = [
    { id: 'good', presetId: 'extra_damage', value: 40, extraMode: 'hit', damageType: 'physical',
      scope: { mode: 'members', memberKeys: ['char_1050_chen3#2'] }, enabled: true },
  ];
  const result = evaluateDraft(draft, defaultScenarioSettings());
  assert.deepEqual(
    result.members.filter(({ report }) => report.byModel.some(({ modelId }) => modelId.startsWith('user.extra:')))
      .map(({ slotId }) => slotId),
    [draft.members[1]!.slotId],
  );
});

test('祥子分享编队的物理和法术直伤各把技能倍率从 180% 加到 220%', async () => {
  const token = 'b42TsmG7TcI6BmT2xJDu-ILmEwZqRgYGRgYGBJ7WipCgxPiUxNzE9lUGDgYGBkRGrKBMDAwA';
  const { draft, settings } = await decodeShare(token);
  const report = evaluateDraft(draft, settings).members[0]!.report;
  const round = report.skillRounds![0]!;
  assert.equal(round.panel!.atk, 874);
  assert.ok(Math.abs(round.dph! - 874 * 2.2) < 1e-8, `unexpected DPH: ${round.dph}`);
  assert.deepEqual(round.byModel.map(({ modelId, hits }) => [modelId, hits]), [
    ['oblvns.s3.phys', 44], ['oblvns.s3.arts', 44],
  ]);
});

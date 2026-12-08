import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getOperatorKit, seasonCovenantIds } from '../../src/data/kits.ts';
import { getOperator, getStatFrameLoosely } from '../../src/data/store.ts';
import { toBuild } from '../src/api/engine.ts';
import { operatorParams, paramValue } from '../src/components/LoadoutFields.ts';
import { chooseOperator, defaultScenarioSettings, editMember, selectableOperators } from '../src/lineup.ts';
import { decodeShare, encodeShare } from '../src/share.ts';
import { operatorIndex, moduleIndex } from '../src/share-tables.ts';
import { emptyDraft, emptyMember } from '../src/state/draft.ts';
import portraitMeta from '../../assets/operators/pack/meta.json' with { type: 'json' };

test('轮替干员退出本季选单，旧分享链接仍能读取原干员和配装', async () => {
  const token = 'bY2ZkZkxkNGdiZGBgYGJg5GK0gTGtGI3ATBBmYPgAJhkapry-w8wAAwA';
  const { draft } = await decodeShare(token);
  assert.deepEqual(draft.members.map(({ operatorId, operatorName }) => [operatorId, operatorName]), [
    ['char_4221_ju', '矩'], ['char_455_nothin', '乌有'], ['char_325_bison', '拜松'],
  ]);
  for (const member of draft.members.slice(0, 2)) {
    assert.ok(member.operatorId);
    assert.equal(getOperator(member.operatorId)?.rotatedOut, true);
    assert.ok(!selectableOperators.some(({ id }) => id === member.operatorId));
    const build = toBuild(member);
    assert.ok(build && getStatFrameLoosely(build.operatorId, build.elite, build.level));
    assert.deepEqual(seasonCovenantIds(build.operatorId), ['yanShip']);
  }
});

test('本季三名新干员以新字典项分享，带回各自的模组和技能', async () => {
  const additions = [
    ['char_4169_caledo', 1, ['emptyShip'], 'caledo.s2.r7'],
    ['char_4078_bdhkgt', 2, ['yanShip', 'preciShip'], 'bdhkgt.s1.r7'],
    ['char_308_swire', 3, ['yanShip'], 'swire.s1.r7'],
  ] as const;
  const draft = emptyDraft();
  draft.members = additions.map(([id, tier, bonds, skill]) => {
    assert.ok(selectableOperators.some((op) => op.id === id));
    const kit = getOperatorKit(id);
    assert.ok(kit);
    assert.equal(kit.tier, tier);
    assert.deepEqual(seasonCovenantIds(id), bonds);
    assert.ok(operatorIndex.has(id));
    assert.ok(kit.defaultModule && moduleIndex.has(kit.defaultModule));
    const member = chooseOperator(emptyMember(), id, 'golden');
    assert.equal(member.activeSkill, skill);
    return member;
  });
  const encoded = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(encoded);
  const loadouts = (input: typeof draft) => input.members.map(({ operatorId, modules, activeSkill }) =>
    ({ operatorId, modules, activeSkill }));
  assert.deepEqual(loadouts(decoded), loadouts(draft));
});

test('本季阿米娅使用医疗形态的两档头像与配装，并能通过分享往返', async () => {
  const id = 'char_1037_amiya3';
  const options = selectableOperators.filter((operator) => operator.name === '阿米娅');
  assert.deepEqual(options.map((operator) => operator.id), [id]);
  const portraitIndex = portraitMeta.operators.findIndex((operator) => operator.id === id);
  assert.deepEqual(portraitMeta.entries.filter(({ op }) => op === portraitIndex).map(({ form }) => form),
    ['base', 'elite_2']);
  assert.ok(operatorIndex.has('char_002_amiya'));
  assert.deepEqual(seasonCovenantIds(id), ['miraShip']);

  const draft = emptyDraft();
  const member = chooseOperator(emptyMember(), id, 'golden');
  assert.equal(member.activeSkill, 'amiya3.s2.r7');
  assert.equal(member.moduleStage, 1);
  draft.members = [member];
  const token = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const loaded = (await decodeShare(token)).draft.members[0];
  assert.equal(loaded?.operatorId, id);
  assert.equal(loaded?.activeSkill, 'amiya3.s2.r7');
  assert.equal(loaded?.moduleStage, 1);
});

test('分享链接保留自定义 Buff 与干员等阶', async () => {
  const draft = emptyDraft();
  draft.members = [editMember(chooseOperator(emptyMember(), 'char_1050_chen3', 'golden'), { tier: 6 })];
  draft.buffs = [
    { id: 'buff_share_all', presetId: 'atk_pct', value: 30, valueMode: 'percent',
      scope: { mode: 'all' }, enabled: true },
    { id: 'buff_share_members', presetId: 'aspd', value: 20,
      scope: { mode: 'members', memberKeys: ['char_1050_chen3#1'] }, enabled: true },
  ];
  const encoded = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const { draft: decoded } = await decodeShare(encoded);

  assert.equal(decoded.members[0]?.tier, 6);
  assert.equal(decoded.buffs.length, 2);
  const [all, members] = decoded.buffs;
  assert.equal(all?.presetId, 'atk_pct');
  assert.equal(all?.value, 30);
  assert.equal(all?.enabled, true);
  assert.deepEqual(all?.scope, { mode: 'all' });
  assert.equal(members?.presetId, 'aspd');
  assert.deepEqual(members?.scope, { mode: 'members', memberKeys: ['char_1050_chen3#1'] });
});

test('玛恩纳的反伤频率可编辑，并保留到分享链接和引擎配装', async () => {
  const draft = emptyDraft();
  const member = chooseOperator(emptyMember(), 'char_4064_mlynar', 'golden');
  const [frequency] = operatorParams(member);
  assert.equal(frequency?.label, '反伤频率（次/秒）');
  assert.equal(frequency?.input, 'number');
  assert.equal(paramValue(frequency!, undefined), 0);
  draft.members = [editMember(member, { params: { [frequency!.key]: 1.5 } })];
  const token = await encodeShare({ draft, settings: defaultScenarioSettings() });
  const loaded = (await decodeShare(token)).draft.members[0]!;
  assert.equal(loaded.params?.reflectsPerSecond, 1.5);
  assert.equal(toBuild(loaded)?.params?.reflectsPerSecond, 1.5);
});

test('莫菲丝外援的二档头像、Ⅴ/Ⅵ 阶配装和专属参数可用于分享', async () => {
  const id = 'char_4152_morphs';
  const module = 'uniequip_002_morphs';
  const op = selectableOperators.find((row) => row.id === id);
  assert.equal(op?.name, '莫菲丝');
  assert.ok(op?.aliases?.includes('莫菲斯'));
  const kit = getOperatorKit(id)!;
  assert.deepEqual(kit.diyTiers, [5, 6]);
  assert.deepEqual(seasonCovenantIds(id), ['victoriaShip']);
  assert.ok(operatorIndex.has(id) && moduleIndex.has(module));
  const color = portraitMeta.operators.findIndex((row) => row.id === id);
  assert.deepEqual(portraitMeta.entries.filter(({ op }) => op === color).map(({ form }) => form), ['base', 'elite_2']);

  const normal = chooseOperator(emptyMember(), id, 'normal');
  assert.equal(normal.activeSkill, 'morphs.s3.r4');
  assert.equal(normal.moduleStage, 0);
  for (const tier of [5, 6] as const) {
    const draft = emptyDraft();
    const golden = chooseOperator(emptyMember(), id, 'golden');
    const member = editMember(golden, {
      tier,
      modules: [module],
      params: { morphsTokenBlocking: 0, morphsPrimarySplash: 1, morphsCollisionTailSeconds: 0.2 },
    });
    assert.equal(member.activeSkill, 'morphs.s3.r7');
    assert.equal(member.moduleStage, tier === 5 ? 1 : 3);
    const params = operatorParams(member);
    const [blocking, splash, collision] = params;
    assert.equal(params.length, 3);
    assert.equal(blocking?.key, 'morphsTokenBlocking');
    assert.equal(blocking?.default, 1);
    assert.deepEqual(blocking?.optionLabels, { 0: '否', 1: '是' });
    assert.equal(splash?.key, 'morphsPrimarySplash');
    assert.equal(splash?.default, 0);
    assert.deepEqual(splash?.optionLabels, { 0: '否', 1: '是' });
    assert.equal(collision?.key, 'morphsCollisionTailSeconds');
    assert.equal(collision?.default, 0.1);
    assert.deepEqual(operatorParams({ ...member, activeSkill: 'morphs.s2.r7' }), [blocking]);
    draft.members = [member];
    const token = await encodeShare({ draft, settings: defaultScenarioSettings() });
    const decoded = (await decodeShare(token)).draft.members[0]!;
    assert.equal(decoded.operatorId, id);
    assert.equal(decoded.moduleStage, member.moduleStage);
    assert.equal(decoded.tier, tier);
    assert.deepEqual(decoded.modules, [module]);
    assert.deepEqual(toBuild(decoded)?.params, member.params);
  }
});

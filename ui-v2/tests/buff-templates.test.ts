import assert from 'node:assert/strict';
import { test } from 'node:test';

const memory = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
    clear: () => { memory.clear(); },
  } satisfies Storage,
});

const {
  BUILTIN_BUFF_TEMPLATES, addCustomBuffTemplate, createTemplateFromBuffs,
  deleteCustomBuffTemplate, draftBuffsFromTemplate, loadCustomBuffTemplates, templateBuffFromDraft,
} = await import('../src/buff-templates.ts');

const buf = (over: Record<string, unknown> = {}) => ({
  id: 'buf_orig', presetId: 'atk_pct', value: 20, valueMode: 'percent',
  scope: { mode: 'all' }, enabled: true, ...over,
});

test('内置「源石地板」应用为两条正确缓冲', () => {
  const stone = BUILTIN_BUFF_TEMPLATES.find((t) => t.name === '源石地板')!;
  const out = draftBuffsFromTemplate(stone);
  assert.equal(out.length, 2);
  assert.equal(out[0]!.presetId, 'atk_pct');
  assert.equal(out[0]!.value, 20);
  assert.equal(out[1]!.presetId, 'aspd');
  assert.equal(out[1]!.value, 20);
  // 每条生成新 id
  assert.ok(out[0]!.id.startsWith('buff_'));
  assert.ok(out[1]!.id.startsWith('buff_'));
  assert.notEqual(out[0]!.id, out[1]!.id);
});

test('加速地板为默认数值 30 的 aspd 缓冲', () => {
  const speed = BUILTIN_BUFF_TEMPLATES.find((t) => t.name === '加速地板')!;
  const out = draftBuffsFromTemplate(speed);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.presetId, 'aspd');
  assert.equal(out[0]!.value, 30);
});

test('0s初动为 initialSp +99', () => {
  const zero = BUILTIN_BUFF_TEMPLATES.find((t) => t.name === '0s初动')!;
  const out = draftBuffsFromTemplate(zero);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.presetId, 'initial_sp');
  assert.equal(out[0]!.value, 99);
});

test('应用模版生成新 id，不共享原对象引用（scope 深拷贝）', () => {
  const template = createTemplateFromBuffs('组1', [
    buf({ id: 'a', scope: { mode: 'members', memberKeys: ['op#1'] } }),
  ])!;
  const first = draftBuffsFromTemplate(template);
  const second = draftBuffsFromTemplate(template);
  assert.notEqual(first[0]!.id, 'a');
  assert.notEqual(first[0]!.id, second[0]!.id);
  // 修改克隆出来的 scope 不影响下一次生成
  (first[0]!.scope as { memberKeys: string[] }).memberKeys.push('x');
  assert.deepEqual((second[0]!.scope as { memberKeys: string[] }).memberKeys, ['op#1']);
});

test('保存/读取/删除自定义模版（localStorage 持久化）', () => {
  memory.clear();
  const template = createTemplateFromBuffs('开局爆发', [buf(), buf({ id: 'b', presetId: 'aspd', value: 20 })])!;
  const afterAdd = addCustomBuffTemplate(template);
  assert.equal(afterAdd.length, 1);
  assert.equal(afterAdd[0]!.name, '开局爆发');
  // 重新读取（模拟刷新）
  const loaded = loadCustomBuffTemplates();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0]!.id, template.id);
  assert.equal(loaded[0]!.buffs.length, 2);
  // 删除后持久化
  const afterDelete = deleteCustomBuffTemplate(template.id);
  assert.equal(afterDelete.length, 0);
  assert.equal(loadCustomBuffTemplates().length, 0);
});

test('坏 localStorage / 非数组 / 非法 presetId 不崩且被过滤', () => {
  const KEY = 'weishu.next.buff-templates';
  // 坏 JSON
  memory.set(KEY, '{not json');
  assert.deepEqual(loadCustomBuffTemplates(), []);
  // 非数组
  memory.set(KEY, JSON.stringify({ a: 1 }));
  assert.deepEqual(loadCustomBuffTemplates(), []);
  // 数组里混入非法条目：未知 preset、缺字段、缺 name、重复 id
  memory.set(KEY, JSON.stringify([
    { id: 'tpl_ok', name: '好模版', buffs: [{ presetId: 'atk_pct', value: 10, scope: { mode: 'all' }, enabled: true }] },
    { id: 'tpl_bad', name: '坏预设', buffs: [{ presetId: 'no_such_preset', value: 1 }] },
    { id: 'tpl_noname', buffs: [{ presetId: 'aspd', value: 5 }] },
    { id: 'tpl_ok', name: '重复 id', buffs: [{ presetId: 'aspd', value: 5 }] },
    'garbage',
  ]));
  const out = loadCustomBuffTemplates();
  assert.equal(out.length, 1);
  assert.equal(out[0]!.id, 'tpl_ok');
  // 同一模版内，非法缓冲被丢弃但合法条目保留
  memory.set(KEY, JSON.stringify([
    { id: 'tpl_mixed', name: '混合', buffs: [{ presetId: 'aspd', value: 5 }, { presetId: 'nope', value: 1 }] },
  ]));
  const mixed = loadCustomBuffTemplates();
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0]!.buffs.length, 1);
});

test('templateBuffFromDraft 丢弃未知 presetId；createTemplateFromBuffs 全非法时返回 null', () => {
  assert.equal(templateBuffFromDraft(buf({ presetId: 'nope' }) as never), null);
  assert.equal(createTemplateFromBuffs('空', [buf({ presetId: 'nope' }) as never]), null);
});

test('模版库不进入分享 payload：编码 draft 未含模版数据', async () => {
  memory.clear();
  const { encodeShare, decodeShare } = await import('../src/share.ts');
  const { emptyDraft } = await import('../src/state/draft.ts');
  const { defaultScenarioSettings } = await import('../src/lineup.ts');
  // 保存一个自定义模版到 localStorage
  addCustomBuffTemplate(createTemplateFromBuffs('不应分享', [buf({ presetId: 'aspd', value: 99 })])!);
  const draft = emptyDraft();
  draft.buffs = [];
  const token = await encodeShare({ draft, settings: defaultScenarioSettings() });
  // 分享只序列化 draft；draft 无 buff，解码后也不应出现模版缓冲
  const { draft: decoded } = await decodeShare(token);
  assert.deepEqual(decoded.buffs, []);
  // 原始 token 里不应包含模版名称
  assert.ok(!token.includes(encodeURIComponent('不应分享')));
});

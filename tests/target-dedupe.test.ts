import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTargetTimeline } from '../src/engine/target.ts';
import { ALWAYS } from '../src/domain/target.ts';
import { demkni } from '../src/attack/builtin/operators/demkni.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';

const base = { hp: 1e9, def: 1000, res: 100 };
const at0 = (drafts: Parameters<typeof buildTargetTimeline>[1]) =>
  buildTargetTimeline(base, drafts).at(0);
const near = (actual: number, expected: number) => Math.abs(actual - expected) < 1e-9;

test('同名减防取最高，不同名继续叠加', () => {
  const same = at0([
    { k: 'defShred', v: 20, name: '甲', src: 'skill:甲', uptime: ALWAYS },
    { k: 'defShred', v: 50, name: '甲', src: 'skill:乙', uptime: ALWAYS },
  ]);
  assert.equal(same.def, 500, `同名只取 50%，实际 ${same.def}`);

  const diff = at0([
    { k: 'defShred', v: 20, name: '甲', src: 'a', uptime: ALWAYS },
    { k: 'defShred', v: 50, name: '乙', src: 'b', uptime: ALWAYS },
  ]);
  assert.ok(near(diff.def, 300), `不同名累加 70%，实际 ${diff.def}`);
});

test('同名降属性倍率取更强（更小），同名易伤倍率取最高', () => {
  const scale = at0([
    { k: 'defScale', v: 0.6, name: 's', src: 'a', uptime: ALWAYS },
    { k: 'defScale', v: 0.4, name: 's', src: 'b', uptime: ALWAYS },
  ]);
  assert.equal(scale.def, 400, `取 0.4，实际 ${scale.def}`);

  const dmg = at0([
    { k: 'artsDamageScale', v: 1.55, name: 'd', src: 'a', uptime: ALWAYS },
    { k: 'artsDamageScale', v: 1.3, name: 'd', src: 'b', uptime: ALWAYS },
  ]);
  assert.equal(dmg.damageScale.arts, 1.55, `取 1.55，实际 ${dmg.damageScale.arts}`);
});

test('stackable 允许同名叠加（侵蚀类）', () => {
  const t = at0([
    { k: 'defShredFlat', v: 100, name: '侵蚀', src: '侵蚀', uptime: ALWAYS, stackable: true },
    { k: 'defShredFlat', v: 100, name: '侵蚀', src: '侵蚀', uptime: ALWAYS, stackable: true },
  ]);
  assert.equal(t.def, 800);
});

test('live 只保留同名仲裁后的胜出项', () => {
  const t = at0([
    { k: 'defShred', v: 20, name: '甲', src: 'a', uptime: ALWAYS },
    { k: 'defShred', v: 50, name: '甲', src: 'b', uptime: ALWAYS },
    { k: 'resShred', v: 10, name: '乙', src: 'c', uptime: ALWAYS },
  ]);
  assert.deepEqual(t.live.map((d) => `${d.k}:${d.name}`).sort(), ['defShred:甲', 'resShred:乙']);
  assert.equal(t.live.find((d) => d.k === 'defShred')!.v, 50);
});

test('同干员双编位：塞雷娅 S3 的法术易伤不连乘', () => {
  const kit = demkni({ index: 3, stage: 0, effects: {} } satisfies Partial<OperatorConfig> as OperatorConfig);
  const draft = kit.targetModifiers!({ active: true, hpRatio: 0.5, blocked: false })[0]!;
  // 客户端同名 buffKey 只保留一份：1.3 × 1.3 不应变成 1.69。
  const t = at0([draft, { ...draft }]);
  assert.ok(Math.abs(t.damageScale.arts - draft.v) < 1e-9,
    `期望 ${draft.v}，实际 ${t.damageScale.arts}`);
});

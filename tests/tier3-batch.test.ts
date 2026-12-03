import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile } from '../src/index.ts';
import { hasKitMechanics } from '../src/attack/builtin/operators/registry.ts';

// 本批 14 名 shop tier-3 干员。预期配装数 = 技能数 ×（普通 + 精锐无模组 + 精锐每个模组）。
const IDS: Record<string, number> = {
  ethan: 6, cathy: 6, billro: 12, fang2: 6, kichi: 6, alga: 6, vulpis: 12,
  skadi: 12, hbound: 6, aurora: 6, udflow: 6, kjera: 6, pianst: 6, swire: 6,
};
const full = Object.fromEntries(Object.keys(IDS).map((s) => [s, `char_${
  { ethan: '355_ethan', cathy: '4162_cathy', billro: '426_billro', fang2: '1036_fang2',
    kichi: '4203_kichi', alga: '4245_alga', vulpis: '4026_vulpis', skadi: '263_skadi',
    hbound: '4232_hbound', aurora: '422_aurora', udflow: '4137_udflow', kjera: '4013_kjera',
    pianst: '4047_pianst', swire: '308_swire' }[s]}`]));

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 350, res: 35 },
};

test('14 名 tier-3 干员全部注册为专属模型，且每个技能×模组配装能跑完 calculate', () => {
  for (const [short, expected] of Object.entries(IDS)) {
    const id = full[short]!;
    assert.equal(hasKitMechanics(short), true, `${short} 未注册`);
    const variants = kitVariants(id);
    assert.equal(variants.length, expected, `${short} variants=${variants.length}`);
    assert.equal(new Set(variants.map((v) => v.id)).size, variants.length, `${short} 配装 id 重复`);
    for (const v of variants) {
      const input: CalculateInput = {
        team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
        scenario, bucketSeconds: 0,
      };
      const report = calculate(input);
      assert.ok(Number.isFinite(report.metrics.battleDps), `${short} ${v.id} battleDps`);
      assert.ok(Number.isFinite(report.metrics.steadyDps), `${short} ${v.id} steadyDps`);
      // 模组固定攻击力只能加一次：面板 frame.atk = 原始关键帧 + 当前模组档 atk
      const raw = store.getStatFrameLoosely(v.build.operatorId, v.build.elite, v.build.level)!;
      assert.equal(report.panel?.frame.atk, raw.atk + (v.attributes?.atk ?? 0), `${short} ${v.id} frame.atk`);
      // 伤害/命中守恒：byModel 的 share 合计为 1（有伤害时）
      if (report.metrics.battleDamage > 0) {
        const sum = report.byModel.reduce((a, row) => a + row.share, 0);
        assert.ok(Math.abs(sum - 1) < 1e-9, `${short} ${v.id} byModel share=${sum}`);
      }
    }
  }
});

test('14 名干员普通/精锐默认配装都能构建且不抛错', () => {
  for (const [short, id] of Object.entries(full)) {
    const kit = getOperatorKit(id)!;
    for (const state of ['normal', 'golden'] as const) {
      const build = createKitBuild(id, state);
      assert.equal(build.operatorId, id);
      assert.ok(kit.skills.length >= 1, short);
    }
  }
});

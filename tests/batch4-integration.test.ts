import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile } from '../src/index.ts';
import { hasKitMechanics } from '../src/attack/builtin/operators/registry.ts';

// 第四批 6★：可露希尔 / 鸿雪 / 乌尔比安 / 灵知。
const IDS: Record<string, string> = {
  closur: 'char_4228_closur',
  bgsnow: 'char_4055_bgsnow',
  ulpia: 'char_4145_ulpia',
  gnosis: 'char_206_gnosis',
};

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 350, res: 35 },
};

test('第四批 4 名 6★ 全部注册为专属模型，且每个技能×模组配装能跑完 calculate', () => {
  for (const [short, id] of Object.entries(IDS)) {
    assert.equal(hasKitMechanics(short), true, `${short} 未注册`);
    const kit = getOperatorKit(id)!;
    const variants = kitVariants(id);
    assert.equal(variants.length, kit.skills.length * (2 + Object.keys(kit.modules).length), `${short} variants`);
    assert.equal(new Set(variants.map((v) => v.id)).size, variants.length, `${short} 配装 id 重复`);
    for (const v of variants) {
      const input: CalculateInput = {
        team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
        scenario, bucketSeconds: 0,
      };
      const report = calculate(input);
      assert.ok(Number.isFinite(report.metrics.battleDps), `${short} ${v.id} battleDps`);
      assert.ok(Number.isFinite(report.metrics.steadyDps), `${short} ${v.id} steadyDps`);
      const raw = store.getStatFrameLoosely(v.build.operatorId, v.build.elite, v.build.level)!;
      assert.equal(report.panel?.frame.atk, raw.atk + (v.attributes?.atk ?? 0), `${short} ${v.id} frame.atk`);
      if (report.metrics.battleDamage > 0) {
        const sum = report.byModel.reduce((a, row) => a + row.share, 0);
        assert.ok(Math.abs(sum - 1) < 1e-9, `${short} ${v.id} byModel share=${sum}`);
      }
    }
  }
});

test('第四批 4 名普通/精锐默认配装可构建', () => {
  for (const [short, id] of Object.entries(IDS)) {
    const kit = getOperatorKit(id)!;
    for (const state of ['normal', 'golden'] as const) {
      const build = createKitBuild(id, state);
      assert.equal(build.operatorId, id);
      assert.ok(kit.skills.length >= 1, short);
    }
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, collectModifiers, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING,
  getOperatorKit, resolveStats, store,
} from '../src/index.ts';
import { resolveTalents } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 60 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
};
const run = (build: ReturnType<typeof createKitBuild>) =>
  calculate({ team: { members: [{ slotId: 's', role: 'subject', build } as TeamMember] }, scenario, bucketSeconds: 0 });

test('雪猎潜力白值累计：p3 起 +32 攻击，且单调不减', () => {
  const entry = store.getPotential('char_4211_snhunt');
  assert.ok(entry);
  assert.equal(entry.max, 5);
  assert.equal(entry.stats.length, entry.max + 1);
  // 原始表 potentialRanks[2] = ATK+32（第 3 潜生效），前两潜只有 COST/再部署。
  assert.equal(entry.stats[0]!.atk, 0);
  assert.equal(entry.stats[2]!.atk, 0);
  assert.equal(entry.stats[3]!.atk, 32);
  const atks = entry.stats.map((s) => s.atk);
  for (let i = 1; i < atks.length; i++) assert.ok(atks[i]! >= atks[i - 1]!);
});

test('潜力攻击先进入面板，再乘局外养成', () => {
  const base = createKitBuild('char_4211_snhunt', 'normal', 2);
  const p0 = run({ ...base, potential: 0 });
  const p3 = run({ ...base, potential: 3 });
  // 32 是 panel 白值；经过 ×1.1 后，面板差为四舍五入后的 35。
  assert.equal(p3.panel.atStart.atk - p0.panel.atStart.atk, 35);
  const mods = collectModifiers({ operatorId: base.operatorId, build: { ...base, potential: 3 }, scenario, covenants: [], at: 0 });
  assert.ok(mods.every((m) => !(m.src === 'potential' && m.k === 'atkAdd')));
});

test('满潜 X1 艾雅法拉：潜能和模组先进面板，再乘 1.1', () => {
  const build = {
    ...createKitBuild('char_180_amgoat', 'golden', 1, 'uniequip_002_amgoat'),
    moduleStage: 1 as const,
    potential: 5,
    cultivationTier: 2060,
  };
  const stats = resolveStats({ operatorId: build.operatorId, build, scenario, covenants: [], at: 0 });
  // 基础 608 + 潜能 27 + X1 40 = 675；675 × 1.1 = 742.5 -> 743
  assert.equal(Math.round(stats.atk), 743);

  const kit = getOperatorKit('char_180_amgoat')!;
  const talents = resolveTalents({ ...build, potential: 5 }, kit, 'golden');
  const mechanics = kitMechanicsFor('amgoat')({
    index: 3, stage: 1, moduleType: 'X', effects: {}, talents,
  });
  const aura = mechanics.auraModifiers!({ active: false, profession: 'CASTER', inRange: true });
  // 潜能 5 让炎息从 14% 提升到 16%。
  assert.equal(aura.find((m) => m.k === 'atkPct')?.v, 16);
});

test('普通艾雅法拉在潜能 5 也套用精二炎息/乱火', () => {
  const kit = getOperatorKit('char_180_amgoat')!;
  const build = createKitBuild('char_180_amgoat', 'normal', 2);
  const talents = resolveTalents({ ...build, potential: 5 }, kit, 'normal');
  assert.equal(talents.atk, 0.16);
  assert.equal(talents.sp_min, 10);
  assert.equal(talents.sp_max, 20);
  const mechanics = kitMechanicsFor('amgoat')({
    index: 2, stage: 0, moduleType: undefined, effects: {}, talents,
  });
  const aura = mechanics.auraModifiers!({ active: false, profession: 'CASTER', inRange: true });
  assert.equal(aura.find((m) => m.k === 'atkPct')?.v, 16);
  assert.equal(mechanics.initialSp, 15);
});

test('普通逻各斯在潜能 2 起 atk_addition=165，潜能 4 起 atk_scale=0.65', () => {
  const kit = getOperatorKit('char_4133_logos')!;
  const build = createKitBuild('char_4133_logos', 'normal', 3);
  assert.equal(resolveTalents({ ...build, potential: 2 }, kit, 'normal').atk_addition, 165);
  const p4 = resolveTalents({ ...build, potential: 4 }, kit, 'normal');
  assert.equal(p4.atk_scale, 0.65);
  assert.equal(p4.atk_addition, 165);
});

test('自持有养成档 0 vs 最高档改变战前白值', () => {
  const base = createKitBuild('char_4211_snhunt', 'normal', 2);
  const none = resolveStats({ operatorId: base.operatorId, build: { ...base, cultivationTier: 0 }, scenario, covenants: [], at: 0 });
  const best = resolveStats({ operatorId: base.operatorId, build: { ...base, cultivationTier: 2060 }, scenario, covenants: [], at: 0 });
  assert.ok(best.atk > none.atk);
  // 最高档仍等价旧的 +10%（atkBaseMult 1.1）。
  const mult = collectModifiers({ operatorId: base.operatorId, build: { ...base, cultivationTier: 2060 }, scenario, covenants: [], at: 0 })
    .find((m) => m.src === 'mode:simBonus' && m.k === 'atkBaseMult');
  assert.equal(mult?.v, 1.1);
});

test('暴躁铁皮：潜力与养成都不生效', () => {
  const base = createKitBuild('char_618_acrbot', 'normal', 1);
  assert.equal(base.ownCultivation, 'none');
  assert.equal(base.cultivationTier, 0);
  const forced = { ...base, potential: 5 };
  const stats = resolveStats({ operatorId: base.operatorId, build: forced, scenario, covenants: [], at: 0 });
  assert.equal(Math.round(stats.atk), 691);
  const mods = collectModifiers({ operatorId: base.operatorId, build: forced, scenario, covenants: [], at: 0 });
  assert.ok(mods.every((m) => m.src !== 'potential'));
  assert.ok(mods.every((m) => m.src !== 'mode:simBonus'));
});

test('雪猎天赋数值随潜力覆盖：p4 时 atk_scale 1.5 → 1.55', () => {
  const kit = getOperatorKit('char_4211_snhunt')!;
  const build = createKitBuild('char_4211_snhunt', 'normal', 2);
  assert.equal(resolveTalents({ ...build, potential: 0 }, kit, 'normal').atk_scale, 1.5);
  assert.equal(resolveTalents({ ...build, potential: 4 }, kit, 'normal').atk_scale, 1.55);
  // 精锐基线 1.8，同样在 p4 覆盖到 1.85。
  assert.equal(resolveTalents({ ...build, potential: 0 }, kit, 'golden').atk_scale, 1.8);
  assert.equal(resolveTalents({ ...build, potential: 4 }, kit, 'golden').atk_scale, 1.85);
});

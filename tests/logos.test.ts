import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, calculateTeam, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, resolveStats, store,
} from '../src/index.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { ScenarioProfile } from '../src/index.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'boss', tickRate: 20, duration: 120 }],
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
  target: { hp: 1e9, def: 300, res: 30 },
};

const run = (covenants: { id: string; active: boolean; contributors: number; stacks: number }[]) => calculate({
  team: {
    members: [{
      slotId: 's', role: 'subject', covenantIds: ['arcaneShip'],
      build: createKitBuild('char_4133_logos', 'golden', 3),
    }],
  },
  scenario,
  covenants,
  bucketSeconds: 0,
});

test('Logos 天赋 40% 额外段按期望结算，奥术附伤也乘 0.4', () => {
  const none = run([]);
  const arcane = run([{ id: 'arcaneShip', active: true, contributors: 2, stacks: 0 }]);

  const mainHits = none.byModel.find((m) => m.modelId.startsWith('logos.'))?.hits ?? 0;
  const extraHits = none.byModel.find((m) => m.modelId === 'talent:logos.extra')?.hits ?? 0;
  // Y 模组 emit_count=2：一次 40% 掷骰选择两个随机目标，期望每击 0.8 段
  assert.ok(mainHits > 0);
  assert.ok(Math.abs(extraHits - mainHits * 0.8) < 1e-6, `extraHits=${extraHits}`);

  const models = new Map(arcane.byModel.map((m) => [m.modelId, m]));
  const arcaneHits = models.get('covenant:arcaneShip')?.hits ?? 0;
  // 额外段每个目标分到 0.4×2/N 的期望；奥术继承同一权重，所以总额外奥术也是 0.8/击
  assert.ok(Math.abs(arcaneHits - (mainHits + extraHits)) < 1e-6, `arcaneHits=${arcaneHits}`);
  assert.ok((models.get('talent:logos.extra')?.damage ?? 0) > 0);
  assert.ok(arcane.metrics.battleDamage > none.metrics.battleDamage);
});

test('多目标时每个被攻击目标各判一次 0.4，0.8 是单目标命中的期望', () => {
  const report = calculate({
    team: {
      members: [{
        slotId: 's', role: 'subject',
        build: createKitBuild('char_4133_logos', 'golden', 3),
      }],
    },
    scenario: { ...scenario, battle: { targetCount: 3 } },
    bucketSeconds: 0,
  });
  const mainHits = report.byModel.find((m) => m.modelId.startsWith('logos.'))?.hits ?? 0;
  const extraHits = report.byModel.find((m) => m.modelId === 'talent:logos.extra')?.hits ?? 0;
  const attacks = mainHits / 3;
  // 3 个目标各判一次 0.4；Y 模组每次成功打 2 个目标 → 每次攻击行动 3×0.4×2 = 2.4 段
  assert.ok(Math.abs(extraHits - attacks * 2.4) < 1e-6, `extraHits=${extraHits}`);
  // 相对每次命中的比例仍是 0.4×2 = 0.8，不是 0.4
  assert.ok(Math.abs(extraHits - mainHits * 0.8) < 1e-6, `extraHits=${extraHits}`);
  assert.ok(Math.abs(extraHits - mainHits * 0.4) > 1e-6, '不能只按每个主命中 0.4 算');
});

test('天赋额外段倍率跟随潜能 atk_scale（非 Y 0.6/0.65，Y2 0.63/0.68，Y3 0.65/0.70）', () => {
  const extraScale = (atkScale: number, moduleType?: 'Y', stage = 0) => {
    const shots: { modelId?: string; scale: number }[] = [];
    const mechanics = kitMechanicsFor('logos')({
      index: 3, stage, moduleType,
      effects: { atk: 2.2, 'attack@max_target': 3 },
      talents: { prob: 0.4, atk_scale: atkScale, atk_addition: 150 },
    });
    mechanics.fire!({
      time: 0, targets: [0], eliteTarget: false, castIndex: 0,
      hp: () => 1e9, atk: () => 1000,
      attack: (_target: number, strike: { modelId?: string; scale: number }) => {
        shots.push(strike);
        return 1;
      },
      debuff: () => {}, element: () => {}, bursting: () => false, recover: () => {},
    } as never, true);
    return shots.find((s) => s.modelId === 'talent:logos.extra')?.scale;
  };
  const near = (actual: number | undefined, expected: number) =>
    assert.ok(Math.abs((actual ?? NaN) - expected) < 1e-9, `${actual} != ${expected}`);
  near(extraScale(0.6), 0.6);
  near(extraScale(0.65), 0.65);
  near(extraScale(0.6, 'Y', 2), 0.63);
  near(extraScale(0.65, 'Y', 2), 0.68);
  near(extraScale(0.6, 'Y', 3), 0.65);
  near(extraScale(0.65, 'Y', 3), 0.7);
});

test('Logos 模组攻击力只加一次，且先于自持有乘算', () => {
  const report = run([]);
  const raw = store.getStatFrameLoosely('char_4133_logos', 2, 60)!;
  const module = getOperatorKit('char_4133_logos')!;
  const moduleAtk = module.modules['uniequip_003_logos']!.stages[2]!.atk!;
  assert.equal(report.panel?.frame.atk, raw.atk + moduleAtk);
  assert.ok(Math.abs((report.panel?.atStart?.atk ?? 0) - Math.round((raw.atk + moduleAtk) * 1.1)) < 1e-9);

  // 不带技能上下文的 resolveStats 也必须加同一份模组，避免 fallback 路径漏算
  const stats = resolveStats({
    operatorId: 'char_4133_logos',
    build: createKitBuild('char_4133_logos', 'golden', 3),
    scenario,
    covenants: [],
    at: 0,
  });
  assert.ok(Math.abs(stats.atk - Math.round((raw.atk + moduleAtk) * 1.1)) < 1e-9);
});

test('双逻各斯挂印保留首次挂印强度（后挂印只刷新持续时间，不覆盖数值）', () => {
  const p1 = { ...createKitBuild('char_4133_logos', 'golden', 3), potential: 0 };
  const p3 = { ...createKitBuild('char_4133_logos', 'golden', 3), potential: 4 };
  const eyja = createKitBuild('char_180_amgoat', 'golden', 3);
  const p1First = calculateTeam({
    team: {
      members: [
        { slotId: 'l1', role: 'support', build: p1 },
        { slotId: 'l2', role: 'support', build: p3 },
        { slotId: 'e', role: 'subject', build: eyja },
      ],
    },
    scenario: { ...scenario, phases: [{ kind: 'boss', tickRate: 20, duration: 5 }] },
    bucketSeconds: 0,
  });
  const p3First = calculateTeam({
    team: {
      members: [
        { slotId: 'l2', role: 'support', build: p3 },
        { slotId: 'l1', role: 'support', build: p1 },
        { slotId: 'e', role: 'subject', build: eyja },
      ],
    },
    scenario: { ...scenario, phases: [{ kind: 'boss', tickRate: 20, duration: 5 }] },
    bucketSeconds: 0,
  });
  // 先挂印者决定强度：p3 先挂印（165）应高于 p1 先挂印（150），而不是被后挂印者反超。
  assert.ok(p3First.get('e')!.metrics.battleDamage > p1First.get('e')!.metrics.battleDamage);
});

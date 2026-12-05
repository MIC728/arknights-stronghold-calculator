import assert from 'node:assert/strict';
import test from 'node:test';
import {
  kitVariants, calculate, collectModifiers, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, fold, resolveStats, store,
} from '../src/index.ts';
import { kitMechanicsFor, hasKitMechanics } from '../src/attack/builtin/operators/registry.ts';
import type { CalculateInput, OperatorBuild, ScenarioProfile, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { lookupAttackCadence } from '../src/data/attack-cadence.ts';

const id = 'char_618_acrbot';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 85 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
};
const subject = (build: OperatorBuild): TeamMember => ({ slotId: 'subject', role: 'subject', build });
const run = (build: OperatorBuild, over: Partial<CalculateInput> = {}) =>
  calculate({ team: { members: [subject(build)] }, scenario, bucketSeconds: 0, ...over });
const close = (actual: number | undefined, expected: number) =>
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('暴躁铁皮不吃模拟配置的 10% 白值，普通形态基准为 691 攻击', () => {
  const build = createKitBuild(id, 'normal', 1);
  assert.equal(build.ownCultivation, 'none');
  const report = run(build);
  assert.equal(report.panel?.frame.atk, 691);
  assert.ok(report.panel?.atStart?.modifiers.every((m) => m.src !== 'mode:simBonus'));
  // 常驻卫戍特质是战斗开始时的属性乘算，不是 atkPct
  const traitAtk = report.panel?.atStart?.modifiers.find((m) => m.src === 'trait:acrbot' && m.k === 'atkBaseMult');
  assert.equal(traitAtk?.v, 1.6);
  assert.ok(report.panel?.atStart?.modifiers.every((m) => m.k !== 'atkPct'));
  // 691 × 1.6 = 1105.6，就地取整为 1106
  close(report.panel?.atStart?.atk, 1106);
  // 共 1 个技能 × 3 种配装（普通 / 精锐无模组 / 精锐 Stg.1）
  assert.equal(kitVariants(id).length, 3);
  assert.equal(store.skillsForOperator(id).length, 2);
});

test('手工构造 build 少了 ownCultivation 也不会吃到 10% 白值', () => {
  const build: OperatorBuild = {
    operatorId: id, state: 'normal', elite: 2, level: 1,
    modules: [], potential: 0, equipment: [], skillScheme: { mode: 'auto', rules: [] },
  };
  const stats = resolveStats({ operatorId: id, build, scenario, covenants: [], at: 0 });
  close(stats.atk, 691);
  assert.ok(stats.live.every((m) => m.src !== 'mode:simBonus'));
});

test('精锐 Stg.1 模组加 30 攻击，特质变为 ×2.2 并取整', () => {
  const report = run(createKitBuild(id, 'golden', 1));
  const frame = store.getStatFrameLoosely(id, 2, 60)!;
  assert.equal(report.panel?.frame.atk, frame.atk + 30);
  assert.equal(Math.round(report.panel?.atStart?.atk ?? 0), Math.round((frame.atk + 30) * 2.2));
});

test('atkBaseMult 先于 atkPct 生效并按四舍五入（691→1106→2876）', () => {
  const stats = fold({ atk: 691, baseAttackTime: 1.6 }, [
    { k: 'atkBaseMult', v: 1.6, src: 'trait' },
    { k: 'atkPct', v: 160, src: 'skill' },
  ], DEFAULT_FORMULA);
  close(stats.atk, 1106 * 2.6);
  assert.equal(Math.round(stats.atk), 2876);
  // 白值恢复为整数后，出战斗的属性乘算按普通四舍五入：5×1.3=6.5 → 7
  close(fold({ atk: 5, baseAttackTime: 1.6 }, [
    { k: 'atkBaseMult', v: 1.3, src: 'test' },
  ], DEFAULT_FORMULA).atk, 7);
});

test('Cetsyr 开战面板：375 × 1.1 四舍五入为 413', () => {
  const build: OperatorBuild = {
    operatorId: 'char_4134_cetsyr', state: 'golden', elite: 2, level: 60,
    modules: [], potential: 0, equipment: [], skillScheme: { mode: 'auto', rules: [] },
  };
  // 面板攻击 = round(白值 + 模组固定攻击) = round(348 + 27)
  const panelAtk = 375;
  const stats = fold({ atk: panelAtk, baseAttackTime: 1.6 }, [
    { k: 'atkBaseMult', v: 1.1, src: 'trait:cetsyr' },
  ], DEFAULT_FORMULA);
  // 375 × 1.1 = 412.5 → 413（普通四舍五入，不是 412）
  close(stats.atk, 413);
  // 再叠加 +930.1% atkPct：413 × (1 + 9.301) = 4254.313 → 面板 4254
  const withPct = fold({ atk: Math.round(stats.atk), baseAttackTime: 1.6 }, [
    { k: 'atkPct', v: 930.1, src: 'skill' },
  ], DEFAULT_FORMULA);
  close(withPct.atk, 4254.313);
  assert.equal(Math.round(withPct.atk), 4254);
});

test('自持有养成是战前 +10%：100 → 110，再吃战中 +50% → 165', () => {
  const stats = fold({ atk: 100, baseAttackTime: 1.6 }, [
    { k: 'atkBaseMult', v: 1.1, src: 'mode:simBonus' },
    { k: 'atkPct', v: 50, src: 'equip' },
  ], DEFAULT_FORMULA);
  close(stats.atk, 165);

  const build: OperatorBuild = {
    operatorId: 'char_4145_ulpia', state: 'golden', elite: 2, level: 60,
    modules: [], potential: 0, equipment: [], skillScheme: { mode: 'auto', rules: [] },
  };
  const on = collectModifiers({ operatorId: build.operatorId, build, scenario, covenants: [], at: 0 });
  assert.ok(on.some((m) => m.k === 'atkBaseMult' && m.v === 1.1));
  const off = collectModifiers({
    operatorId: build.operatorId, build: { ...build, ownCultivation: 'none' }, scenario, covenants: [], at: 0,
  });
  assert.ok(off.every((m) => m.src !== 'mode:simBonus'));
});

test('未注册专属模型的 kit 干员走通用普攻兜底，不再抛 kitAttackModels[short] is not a function', () => {
  assert.equal(hasKitMechanics('__missing__'), false);
  const kit = kitMechanicsFor('__missing__')({ index: 1, stage: 0, effects: {} });
  assert.equal(kit.canAttack(false), true);
});

test('S1 大丑的愤怒：攻击间隔 -0.6s、攻击力 +160% 在技能内生效', () => {
  const report = run(
    createKitBuild(id, 'normal', 1),
    { scenario: { ...scenario, phases: [{ kind: 'wave', tickRate: 30, duration: 120 }] } },
  );
  const window = report.battle?.skillWindows[0];
  assert.ok(window, '应至少释放一次技能');
  assert.ok(window.end - window.start <= 20 + 1e-8, '技能持续 20 秒');
  const inSkill = report.panel?.inSkill;
  // 战斗属性先取整为 1106，技能 +160% 再乘：1106 × 2.6 = 2875.6，面板显示 2876
  close(inSkill?.atk, 1106 * 2.6);
  assert.equal(Math.round(inSkill?.atk ?? 0), 2876);
  close(inSkill?.interval, 1.0);
  close(report.panel?.atStart?.interval, 1.6);
  assert.ok(report.metrics.battleDps > 0);
  assert.ok(report.warnings.some((w) => w.includes('死亡爆炸')));
});

test('铁皮 S1 按技能间隔重排首击，关技同帧的攻击仍计入技能', () => {
  for (const [aspd, castAt, frames, expectedHits] of [[482, 2.5, 4, 100], [460, 2.5, 6, 66], [300, 3.9, 7, 57]] as const) {
    const member = subject(createKitBuild(id, 'golden', 1));
    const input: CalculateInput = {
      team: { members: [member] },
      scenario: { ...scenario, phases: [{ kind: 'boss', tickRate: 20, duration: 26 }] },
      customBuffs: [{ id: 'aspd', kind: 'aspd', value: aspd - 100, scope: { mode: 'all' } }],
    };
    const trace = simulateBattle(input, member);
    const window = trace.main.windows[0]!;
    const skillHits = trace.events.filter((hit) => hit.castIndex === window.castIndex);
    const last = skillHits.at(-1)!;
    close(window.start, castAt);
    close(window.end - window.start, 20);
    assert.equal(trace.panel.inSkill!.intervalSource, 'table');
    assert.equal(trace.panel.inSkill!.intervalFrames, frames);
    assert.equal(skillHits.length, expectedHits);
    close(skillHits[0]!.t - window.start, frames / 20);
    close(last.t - window.start, expectedHits * frames / 20);
    close(last.amount, skillHits[0]!.amount);
    const next = trace.events[trace.events.indexOf(last) + 1]!;
    assert.equal(next.castIndex, undefined);
    assert.ok(next.amount < last.amount);
    assert.equal(calculate(input).skillDamage?.byModel[0]?.hits, expectedHits);
  }
});

test('铁皮 S1 保留收招取整和冷却门槛造成的跳档', () => {
  for (const [aspd, frames] of [[444, 5], [445, 6], [461, 6], [462, 4], [571, 4], [572, 5], [600, 5]] as const) {
    assert.equal(lookupAttackCadence(id, 1, 20, aspd, 100 / aspd), frames, `${aspd} ASPD`);
  }
});

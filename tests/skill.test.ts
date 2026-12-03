import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, createKitBuild, DEFAULT_ROUNDING } from '../src/index.ts';
import { getStatFrame, getStatFrameLoosely, skillsForOperator } from '../src/data/store.ts';
import { mitigate, baseTargetState } from '../src/engine/target.ts';
import { DEFAULT_FORMULA } from '../src/domain/scenario.ts';

const SB = 'char_1046_sbell2';

test('面板按关键帧线性插值，而不是退到满级', () => {
  const e2max = getStatFrame(SB, 2, 90);
  assert.ok(e2max);
  const lv60 = getStatFrameLoosely(SB, 2, 60);
  assert.ok(lv60);
  // E2 Lv1 = 718, E2 Lv90 = 836；插值后按 PRTS 口径取整
  const expect = Math.round(718 + (836 - 718) * ((60 - 1) / (90 - 1)));
  assert.ok(Math.abs(lv60.atk - expect) < 1e-6, `atk=${lv60.atk} expect=${expect}`);
  assert.ok(lv60.atk < e2max.atk, 'Lv60 必须低于 E2 满级');
  assert.equal(lv60.level, 60);
});

test('精确关键帧不走插值', () => {
  const exact = getStatFrameLoosely(SB, 2, 1)!;
  assert.equal(exact.atk, 718);
  const max = getStatFrameLoosely(SB, 2, 90)!;
  assert.equal(max.atk, 836);
});

test('超出等级范围时钳到端点', () => {
  assert.equal(getStatFrameLoosely(SB, 2, 0)!.atk, 718);
  assert.equal(getStatFrameLoosely(SB, 2, 200)!.atk, 836);
});

test('逐帧引擎保持无限技能和有限技能的技力周期', () => {
  const run = (skill: 2 | 3, trigger: 'ready' | 'manual' = 'ready') => {
    const build = createKitBuild(SB, 'normal', skill);
    return calculate({
      team: { members: [{ slotId: 'subject', role: 'subject',
        build: trigger === 'manual' ? { ...build, skillScheme: { mode: 'auto', rules: [{ skillIndex: skill, trigger }] } } : build,
      }] },
      scenario: {
        phases: [{ kind: 'wave', tickRate: 30, duration: 240 }],
        target: { def: 0, res: 0, hp: 1e9 },
        formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      },
      covenantMode: 'manual', bucketSeconds: 0,
    });
  };
  assert.deepEqual(run(2).battle.skillCasts, [60]);
  const periodic = run(3).battle.skillWindows;
  assert.equal(periodic.length, 3);
  assert.equal(periodic[1]!.start - periodic[0]!.end, 56);
  assert.deepEqual(run(3, 'manual').battle.skillCasts, []);
});

test('初雪的三个技能各出 Rank4 / Rank7 两档（本模式无专精）', () => {
  const all = skillsForOperator(SB);
  assert.deepEqual(all.map((s) => s.id).sort(),
    ['sbell2.s1.r4', 'sbell2.s1.r7', 'sbell2.s2.r4', 'sbell2.s2.r7', 'sbell2.s3.r4', 'sbell2.s3.r7']);

  const s2r4 = all.find((s) => s.id === 'sbell2.s2.r4')!;
  const s2r7 = all.find((s) => s.id === 'sbell2.s2.r7')!;
  assert.equal(s2r4.duration, -1);
  assert.equal(s2r4.atkScale, 3.1);
  assert.equal(s2r4.spCost, 60);
  assert.equal(s2r7.atkScale, 3.5);
  assert.equal(s2r7.spCost, 52);
  assert.equal(s2r4.attacksWhenInactive, false);

  const s3r4 = all.find((s) => s.id === 'sbell2.s3.r4')!;
  const s3r7 = all.find((s) => s.id === 'sbell2.s3.r7')!;
  assert.equal(s3r4.atkScale, 1.8);
  assert.equal(s3r4.atkPct, 35);
  assert.equal(s3r4.spCost, 56);
  assert.equal(s3r4.initSp, 30);
  assert.equal(s3r7.atkScale, 2.1);
  assert.equal(s3r7.atkPct, 70);
  assert.equal(s3r7.spCost, 53);
  assert.equal(s3r7.initSp, 35);

  // 专精数值不得出现在本模式数据里
  for (const s of all) {
    assert.ok(s.rank === 4 || s.rank === 7, `非法技能等级 Rank${s.rank}`);
  }
});

test('Hit.penFlat：固定法穿作用在单次攻击上', () => {
  const stats = { atk: 1000, damageMult: 1, ignoreDefPct: 0, ignoreResPct: 0, ignoreDefFlat: 0, ignoreResFlat: 0,
    pen: { phys: 0, arts: 0 } };
  const t = baseTargetState({ def: 0, res: 20, hp: 1e9 });
  const plain = { type: 'arts' as const, atkScale: 1 };
  // 无穿透：1000 × (1 - 20/100) = 800
  assert.equal(mitigate(plain, stats, t, DEFAULT_FORMULA), 800);
  // 穿 10 点：有效法抗 10 → 900
  assert.equal(mitigate({ ...plain, penFlat: { arts: 10 } }, stats, t, DEFAULT_FORMULA), 900);
  // 穿 30 点超过目标法抗 → 0 抗 → 1000
  assert.equal(mitigate({ ...plain, penFlat: { arts: 30 } }, stats, t, DEFAULT_FORMULA), 1000);
});

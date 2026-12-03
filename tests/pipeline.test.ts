import test from 'node:test';
import assert from 'node:assert/strict';
import { fold } from '../src/resolve/pipeline.ts';
import { mitigate, baseTargetState, buildTargetTimeline } from '../src/engine/target.ts';
import { DEFAULT_FORMULA } from '../src/domain/scenario.ts';
import { ALWAYS, NEVER, fixed } from '../src/domain/target.ts';
import type { TargetModifierDraft } from '../src/domain/target.ts';
import type { Modifier } from '../src/domain/modifier.ts';
import type { Hit } from '../src/domain/damage.ts';

const frame = { atk: 100, baseAttackTime: 1.6 };
const F = DEFAULT_FORMULA;
const target = (def = 0, res = 0) => baseTargetState({ def, res, hp: 1e9 });

const frag = (v: number, name: string, uptime = ALWAYS): TargetModifierDraft => ({
  k: 'fragility', v, name, src: name, uptime,
});

test('攻击力% 加算桶', () => {
  const mods: Modifier[] = [
    { k: 'atkPct', v: 50, src: 'a' },
    { k: 'atkPct', v: 25, src: 'b' },
  ];
  assert.equal(fold(frame, mods, F).atk, 175);
});

test('四阶段顺序：(A + atkAdd) × (1 + atkPct) + atkFinalAdd', () => {
  const mods: Modifier[] = [
    { k: 'atkAdd', v: 20, src: 'dp' },
    { k: 'atkPct', v: 100, src: 'dt' },
    { k: 'atkFinalAdd', v: 30, src: 'fp' },
  ];
  // (100 + 20) × 2 + 30 = 270
  assert.equal(fold(frame, mods, F).atk, 270);
});

test('攻击力% 乘算桶（可切换）', () => {
  const mods: Modifier[] = [
    { k: 'atkPct', v: 50, src: 'a' },
    { k: 'atkPct', v: 100, src: 'b' },
  ];
  assert.equal(fold(frame, mods, { ...F, atkBucket: 'multiplicative' }).atk, 100 * 1.5 * 2);
});

test('攻速折算间隔', () => {
  const s = fold(frame, [{ k: 'aspd', v: 40, src: 'a' }], F);
  assert.equal(s.aspd, 140);
  assert.ok(Math.abs(s.interval - 1.6 / 1.4) < 1e-9);
});

test('攻速被 clamp', () => {
  assert.equal(fold(frame, [{ k: 'aspd', v: -500, src: 'a' }], F).aspd, 20);
  assert.equal(fold(frame, [{ k: 'aspd', v: 5000, src: 'a' }], F).aspd, 600);
});

test('伤害提升走独立乘区', () => {
  const mods: Modifier[] = [
    { k: 'damageMult', v: 1.25, src: 'kjerag' },
    { k: 'damageMult', v: 1.2, src: 'deput' },
  ];
  assert.ok(Math.abs(fold(frame, mods, F).damageMult - 1.5) < 1e-9);
});

const hit = (over: Partial<Hit> = {}): Hit => ({
  t: 0, type: 'physical', atkScale: 1, isAdditional: false,
  tags: ['attack'], modelId: 't', ...over,
});

test('物理减伤与 5% 下限', () => {
  const stats = fold(frame, [], F);
  assert.equal(mitigate(hit(), stats, target(30, 0), F), 70);
  assert.equal(mitigate(hit(), stats, target(1000, 0), F), 5);
});

test('法术按法抗百分比减伤', () => {
  const stats = fold(frame, [], F);
  assert.equal(mitigate(hit({ type: 'arts' }), stats, target(0, 50), F), 50);
});

test('无视防御（精准 30%）先于固定穿透', () => {
  const stats = fold(frame, [{ k: 'ignoreDefPct', v: 30, src: 'preci' }], F);
  // 100 × (1-0.3) = 70 → 100 - 70 = 30
  assert.equal(mitigate(hit(), stats, target(100, 0), F), 30);
});

test('真实伤害不受减伤影响', () => {
  const stats = fold(frame, [], F);
  assert.equal(mitigate(hit({ type: 'true' }), stats, target(999, 99), F), 100);
});

test('脆弱在减伤之后乘算', () => {
  const stats = fold(frame, [], F);
  const t = buildTargetTimeline({ def: 30, res: 0, hp: 1e9 }, [frag(40, 'stead')]).at(0);
  assert.equal(t.fragility.physical, 40);
  // (100 - 30) × 1.4 = 98
  assert.equal(mitigate(hit(), stats, t, F), 98);
});

test('同类脆弱跨来源取最高，部分覆盖只计入超出常驻值的部分', () => {
  const base = { def: 0, res: 0, hp: 1e9 };
  const t = buildTargetTimeline(base, [
    frag(40, 'stead'),
    frag(30, 'lisa'),
    frag(60, 'partial', fixed(0.5)),
    { k: 'artsFragility', v: 20, name: 'custom', src: 'custom', uptime: ALWAYS },
  ]).at(0);
  assert.equal(t.fragility.physical, 50);
  assert.equal(t.fragility.arts, 80); // 1.5 × 1.2 = 1.8
});

test('脆弱按时点生效（窗口）', () => {
  const base = { def: 0, res: 0, hp: 1e9 };
  const tl = buildTargetTimeline(base, [
    { k: 'fragility', v: 40, name: 'x', src: 'x', uptime: ALWAYS, start: 10, end: 20 },
  ]);
  assert.equal(tl.at(5).fragility.physical, 0);
  assert.equal(tl.at(15).fragility.physical, 40);
  assert.equal(tl.at(25).fragility.physical, 0);
});

test('脆弱: never 不生效, fixed 按比例折算', () => {
  const base = { def: 0, res: 0, hp: 1e9 };
  assert.equal(buildTargetTimeline(base, [frag(40, 'a', NEVER)]).at(0).fragility.physical, 0);
  assert.ok(Math.abs(
    buildTargetTimeline(base, [frag(40, 'a', fixed(0.5))]).at(0).fragility.physical - 20,
  ) < 1e-9);
});

test('脆弱分伤害类型：元素不吃通用脆弱', () => {
  const base = { def: 0, res: 0, hp: 1e9 };
  const t = buildTargetTimeline(base, [
    frag(40, 'general'),
    { k: 'elementFragility', v: 25, name: 'ele', src: 'ele', uptime: ALWAYS },
  ]).at(0);
  assert.equal(t.fragility.physical, 40);
  assert.equal(t.fragility.arts, 40);
  assert.equal(t.fragility.true, 40);
  assert.equal(t.fragility.element, 25);
});

test('减防 / 减抗作用在目标而不是攻击方', () => {
  const stats = fold(frame, [], F);
  const t = buildTargetTimeline({ def: 200, res: 60, hp: 1e9 }, [
    { k: 'defShred', v: 50, name: 'x', src: 'x', uptime: ALWAYS },
    { k: 'resShredFlat', v: 20, name: 'y', src: 'y', uptime: ALWAYS },
  ]).at(0);
  assert.equal(t.def, 100);
  assert.equal(t.res, 40);
});

test('侵蚀：直接加算的固定减防可叠加', () => {
  const t = buildTargetTimeline({ def: 300, res: 0, hp: 1e9 }, [
    { k: 'defShredFlat', v: 100, name: 'corrosion-1', src: 'x', uptime: ALWAYS },
    { k: 'defShredFlat', v: 100, name: 'corrosion-2', src: 'x', uptime: ALWAYS },
  ]).at(0);
  assert.equal(t.def, 100);
});

test('灼燃：法抗 -20 只在 10 秒窗口内', () => {
  const tl = buildTargetTimeline({ def: 0, res: 50, hp: 1e9 }, [
    { k: 'resShredFlat', v: 20, name: 'burn', src: 'burn', uptime: ALWAYS, start: 5, end: 15 },
  ]);
  assert.equal(tl.at(4).res, 50);
  assert.equal(tl.at(10).res, 30);
  assert.equal(tl.at(16).res, 50);
});

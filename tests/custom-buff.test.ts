import test from 'node:test';
import assert from 'node:assert/strict';
import {
  customExtraCanTrigger, customExtrasFor, customExtraModelId, customInitialSpFor, customModifiersFor, customSpPerSecondFor,
  customTargetDrafts, customWeaknessFor,
} from '../src/engine/custom-buff.ts';
import { buildTargetTimeline, fold } from '../src/index.ts';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { combinedDirectExtraFactor, mitigate, settleDamage } from '../src/engine/target.ts';
import { baseTargetState } from '../src/engine/target.ts';
import { mergeModifiers } from '../src/domain/modifier.ts';
import type { DamageType, Hit } from '../src/index.ts';
import type { CalculateInput, CustomBuffInput, ScenarioProfile, TeamMember } from '../src/index.ts';

const F = DEFAULT_FORMULA;
const frame = { atk: 100, baseAttackTime: 1.6 };
const ALL = { mode: 'all' } as const;

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9,
  `${actual} != ${expected}`);

const buff = (over: Partial<CustomBuffInput> & Pick<CustomBuffInput, 'id' | 'kind' | 'value'>): CustomBuffInput => ({
  scope: ALL, ...over,
});

test('atkPct 两条 +20/+30 走加算桶', () => {
  const buffs = [
    buff({ id: 'a', kind: 'atkPct', value: 20 }),
    buff({ id: 'b', kind: 'atkPct', value: 30 }),
  ];
  const mods = customModifiersFor(buffs, 'op1');
  assert.deepEqual(mods, [
    { k: 'atkPct', v: 20, src: 'user:a' },
    { k: 'atkPct', v: 30, src: 'user:b' },
  ]);
  assert.equal(fold(frame, mods, F).atk, 150);
});

test('aspd +30 → 攻速 130', () => {
  const mods = customModifiersFor([buff({ id: 'as', kind: 'aspd', value: 30 })], 'op1');
  assert.deepEqual(mods, [{ k: 'aspd', v: 30, src: 'user:as' }]);
  assert.equal(fold(frame, mods, F).aspd, 130);
});

test('damageMult 同 group 取最高（20/30 → 1.3，不是 1.56）', () => {
  const buffs = [
    buff({ id: 'x', kind: 'damageMult', value: 20, group: 'dmg_up' }),
    buff({ id: 'y', kind: 'damageMult', value: 30, group: 'dmg_up' }),
  ];
  const merged = mergeModifiers(customModifiersFor(buffs, 'op1'));
  near(fold(frame, merged, F).damageMult, 1.3);
});

test('damageMult 不同 group/type：通用 1.2 + 法术 1.3', () => {
  const buffs = [
    buff({ id: 'g', kind: 'damageMult', value: 20, group: 'dmg_up' }),
    buff({ id: 'a', kind: 'damageMult', value: 30, damageType: 'arts', group: 'arts_dmg_up' }),
  ];
  const mods = customModifiersFor(buffs, 'op1');
  assert.deepEqual(mods, [
    { k: 'damageMult', v: 1.2, src: 'user:g', group: 'dmg_up' },
    { k: 'damageMult', v: 1.3, src: 'user:a', damageType: 'arts', group: 'arts_dmg_up' },
  ]);
  const s = fold(frame, mergeModifiers(mods), F);
  near(s.damageMult, 1.2);
  near(s.damageMultByType!.arts!, 1.3);
});

test('damageMultIndependent 不带 group，两条各自相乘 → 1.56', () => {
  const buffs = [
    buff({ id: 'i1', kind: 'damageMultIndependent', value: 20 }),
    buff({ id: 'i2', kind: 'damageMultIndependent', value: 30 }),
  ];
  const mods = customModifiersFor(buffs, 'op1');
  assert.ok(mods.every((m) => m.group === undefined));
  near(fold(frame, mergeModifiers(mods), F).damageMult, 1.56);
});

test('targetShred def / res 降低目标属性', () => {
  const buffs = [
    buff({ id: 'def', kind: 'targetShred', value: 50, targetStat: 'def' }),
    buff({ id: 'res', kind: 'targetShred', value: 20, targetStat: 'res' }),
  ];
  const drafts = customTargetDrafts(buffs);
  assert.deepEqual(drafts, [
    { k: 'defShred', v: 50, name: 'user:def', src: 'user:def', uptime: { mode: 'always' } },
    { k: 'resShred', v: 20, name: 'user:res', src: 'user:res', uptime: { mode: 'always' } },
  ]);
  const t = buildTargetTimeline({ def: 200, res: 60, hp: 1e9 }, drafts).at(0);
  assert.equal(t.def, 100);
  assert.equal(t.res, 48);
});

test('targetShred 不受 scope 限制，但受 enabled 过滤', () => {
  const buffs = [
    buff({ id: 'off', kind: 'targetShred', value: 40, targetStat: 'def', enabled: false }),
    buff({ id: 'on', kind: 'targetShred', value: 25, targetStat: 'def', scope: { mode: 'operators', operatorIds: ['other'] } }),
  ];
  assert.deepEqual(customTargetDrafts(buffs), [
    { k: 'defShred', v: 25, name: 'user:on', src: 'user:on', uptime: { mode: 'always' } },
  ]);
});

test('spPerSecond 求和并按 scope 过滤', () => {
  const buffs = [
    buff({ id: 'all', kind: 'spPerSecond', value: 0.5 }),
    buff({ id: 'me', kind: 'spPerSecond', value: 0.25, scope: { mode: 'operators', operatorIds: ['op1'] } }),
    buff({ id: 'other', kind: 'spPerSecond', value: 1, scope: { mode: 'operators', operatorIds: ['op2'] } }),
    buff({ id: 'off', kind: 'spPerSecond', value: 3, enabled: false }),
  ];
  near(customSpPerSecondFor(buffs, 'op1'), 0.75);
  near(customSpPerSecondFor(buffs, 'op2'), 1.5);
  near(customSpPerSecondFor(buffs, 'op3'), 0.5);
});

test('weakness 按 scope 过滤，且受 enabled 过滤', () => {
  const buffs = [
    buff({ id: 'w', kind: 'weakness', value: 0, scope: { mode: 'operators', operatorIds: ['op1'] } }),
    buff({ id: 'woff', kind: 'weakness', value: 0, enabled: false }),
    buff({ id: 'notweak', kind: 'atkPct', value: 10 }),
  ];
  assert.equal(customWeaknessFor(buffs, 'op1'), true);
  assert.equal(customWeaknessFor(buffs, 'op2'), false);
  assert.equal(customWeaknessFor([buffs[1]!], 'op1'), false);
  assert.equal(customWeaknessFor([buffs[2]!], 'op1'), false);
});

test('customBuffs 注入后 atkPct 提升 calculate 伤害', () => {
  const operatorId = 'char_4207_branch';
  const subject: TeamMember = {
    slotId: 'subject', role: 'subject',
    build: { ...createKitBuild(operatorId, 'normal', 2), ownCultivation: 'none' },
  };
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', duration: 50, tickRate: 30 }],
    target: { hp: 1e9, def: 0, res: 0 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  };
  const baseInput: CalculateInput = { team: { members: [subject] }, scenario };
  const base = calculate(baseInput);
  const frameAtk = base.panel!.frame.atk;
  const buffed = calculate({
    ...baseInput,
    customBuffs: [buff({ id: 'atk', kind: 'atkPct', value: 100 })],
  });
  assert.equal(base.panel!.atStart.atk, frameAtk);
  // +100% 攻击：开局面板攻击力翻倍（技能窗口还会叠技能本身的加攻，故只看防御前面板）。
  near(buffed.panel!.atStart.atk, frameAtk * 2);
  // 目标 def/res 均为 0，伤害随攻击力单调上升。
  assert.ok(buffed.metrics.battleDamage > base.metrics.battleDamage);
});

test('atkAdd 两条 +20/+30 走直接加算桶', () => {
  const buffs = [
    buff({ id: 'a', kind: 'atkAdd', value: 20 }),
    buff({ id: 'b', kind: 'atkAdd', value: 30 }),
  ];
  const mods = customModifiersFor(buffs, 'op1');
  assert.deepEqual(mods, [
    { k: 'atkAdd', v: 20, src: 'user:a' },
    { k: 'atkAdd', v: 30, src: 'user:b' },
  ]);
  assert.equal(fold(frame, mods, F).atk, 150);
});

test('targetShred flat：固定减防/减抗', () => {
  const defBuffs = [
    buff({ id: 'd1', kind: 'targetShred', value: 50, targetStat: 'def', targetMode: 'flat' }),
    buff({ id: 'd2', kind: 'targetShred', value: 30, targetStat: 'def', targetMode: 'flat' }),
  ];
  const resBuffs = [
    buff({ id: 'r1', kind: 'targetShred', value: 20, targetStat: 'res', targetMode: 'flat' }),
    buff({ id: 'r2', kind: 'targetShred', value: 10, targetStat: 'res', targetMode: 'flat' }),
  ];
  assert.deepEqual(customTargetDrafts(defBuffs).map((d) => d.k), ['defShredFlat', 'defShredFlat']);
  assert.deepEqual(customTargetDrafts(resBuffs).map((d) => d.k), ['resShredFlat', 'resShredFlat']);
  // 防御 200 - (50 + 30) = 120
  assert.equal(buildTargetTimeline({ def: 200, res: 0, hp: 1e9 }, customTargetDrafts(defBuffs)).at(0).def, 120);
  // 法抗 60 - (20 + 10) = 30
  assert.equal(buildTargetTimeline({ def: 0, res: 60, hp: 1e9 }, customTargetDrafts(resBuffs)).at(0).res, 30);
});

test('slots scope 按上阵位区分同名干员', () => {
  const buffs = [
    buff({ id: 's1', kind: 'atkPct', value: 10, scope: { mode: 'slots', slotIds: ['slot_1'] } }),
    buff({ id: 's2', kind: 'atkPct', value: 20, scope: { mode: 'slots', slotIds: ['slot_2'] } }),
  ];
  assert.deepEqual(customModifiersFor(buffs, 'same_op', 'slot_1'), [{ k: 'atkPct', v: 10, src: 'user:s1' }]);
  assert.deepEqual(customModifiersFor(buffs, 'same_op', 'slot_2'), [{ k: 'atkPct', v: 20, src: 'user:s2' }]);
  // 没给 slotId 时 slots scope 不匹配。
  assert.deepEqual(customModifiersFor(buffs, 'same_op'), []);
});

test('operators scope 仍按 operatorId 生效（回归）', () => {
  const buffs = [
    buff({ id: 'op', kind: 'atkPct', value: 15, scope: { mode: 'operators', operatorIds: ['same_op'] } }),
  ];
  // 同名干员两个上阵位都吃到这条 operators scope。
  assert.deepEqual(customModifiersFor(buffs, 'same_op', 'slot_1'), [{ k: 'atkPct', v: 15, src: 'user:op' }]);
  assert.deepEqual(customModifiersFor(buffs, 'same_op', 'slot_2'), [{ k: 'atkPct', v: 15, src: 'user:op' }]);
  assert.deepEqual(customModifiersFor(buffs, 'other_op', 'slot_1'), []);
});

// ───────────────────────────── ignoreDef / ignoreRes ─────────────────────────────

test('ignoreDef 百分比 → ignoreDefPct 修饰符，物理生效防御按 base*(1-pct/100) 与命中穿透同序', () => {
  const mods = customModifiersFor([buff({ id: 'pre', kind: 'ignoreDef', value: 40 })], 'op1');
  assert.deepEqual(mods, [{ k: 'ignoreDefPct', v: 40, src: 'user:pre' }]);
  const s = fold(frame, mods, F);
  assert.equal(s.ignoreDefPct, 40);
  assert.equal(s.ignoreDefFlat, 0);
  // 目标防御 50，命中攻击 100：有效防御 = 50 × 0.6 = 30 → 伤害 70
  const t = baseTargetState({ def: 50, res: 0, hp: 1e9 });
  const hit: Hit = { t: 0, type: 'physical', atkScale: 1, isAdditional: false, tags: ['attack'], modelId: 'x' };
  near(mitigate(hit, s, t, F), 70);
});

test('ignoreDef 固定点数 → ignoreDefFlat，与百分比/命中穿同一 applyPierce 顺序', () => {
  const mods = customModifiersFor([buff({ id: 'flat', kind: 'ignoreDef', value: 20, targetMode: 'flat' })], 'op1');
  assert.deepEqual(mods, [{ k: 'ignoreDefFlat', v: 20, src: 'user:flat' }]);
  const s = fold(frame, mods, F);
  assert.equal(s.ignoreDefFlat, 20);
  // 防御 50 - 20 = 30 → 伤害 70
  const t = baseTargetState({ def: 50, res: 0, hp: 1e9 });
  const hit: Hit = { t: 0, type: 'physical', atkScale: 1, isAdditional: false, tags: ['attack'], modelId: 'x' };
  near(mitigate(hit, s, t, F), 70);
});

test('ignoreDef 百分比 + 固定点数叠加（先乘再减，floor 到 ≥0）', () => {
  const mods = customModifiersFor([
    buff({ id: 'p', kind: 'ignoreDef', value: 50 }),
    buff({ id: 'f', kind: 'ignoreDef', value: 30, targetMode: 'flat' }),
  ], 'op1');
  const s = fold(frame, mods, F);
  assert.equal(s.ignoreDefPct, 50);
  assert.equal(s.ignoreDefFlat, 30);
  // 防御 100：先 ×0.5 = 50，再 -30 = 20 → 伤害 80
  const t = baseTargetState({ def: 100, res: 0, hp: 1e9 });
  const hit: Hit = { t: 0, type: 'physical', atkScale: 1, isAdditional: false, tags: ['attack'], modelId: 'x' };
  near(mitigate(hit, s, t, F), 80);
  // 防御 20：×0.5 = 10，-30 → 0（不变成负防御）→ 伤害 100
  near(mitigate(hit, s, baseTargetState({ def: 20, res: 0, hp: 1e9 }), F), 100);
});

test('ignoreRes 只作用于法术，物法分离；ignoreDefPct 仍按物法共用（回归）', () => {
  const mods = customModifiersFor([buff({ id: 'res', kind: 'ignoreRes', value: 50 })], 'op1');
  assert.deepEqual(mods, [{ k: 'ignoreResPct', v: 50, src: 'user:res' }]);
  const s = fold(frame, mods, F);
  assert.equal(s.ignoreResPct, 50);
  assert.equal(s.ignoreDefPct, 0);
  // 法术：目标法抗 60 ×0.5 = 30 → 法伤 100 × 0.7 = 70
  const t = baseTargetState({ def: 0, res: 60, hp: 1e9 });
  const arts: Hit = { t: 0, type: 'arts', atkScale: 1, isAdditional: false, tags: ['attack'], modelId: 'x' };
  near(mitigate(arts, s, t, F), 70);
  // 物理：目标防御 60 不受 ignoreRes 影响 → 100 - 60 = 40
  const phys: Hit = { ...arts, type: 'physical' };
  near(mitigate(phys, s, baseTargetState({ def: 60, res: 0, hp: 1e9 }), F), 40);
});

test('ignoreRes 固定点数；与物法共用 ignoreDefPct 叠加（不回归）', () => {
  const resFlat = fold(frame, customModifiersFor(
    [buff({ id: 'rf', kind: 'ignoreRes', value: 20, targetMode: 'flat' })], 'op1'), F);
  // 法抗 60 - 20 = 40 → 法伤 60
  const arts: Hit = { t: 0, type: 'arts', atkScale: 1, isAdditional: false, tags: ['attack'], modelId: 'x' };
  near(mitigate(arts, resFlat, baseTargetState({ def: 0, res: 60, hp: 1e9 }), F), 60);

  // 旧合同：ignoreDefPct 同时削减防御与法抗。
  const shared = fold(frame, [{ k: 'ignoreDefPct', v: 30, src: 'preci' }], F);
  near(mitigate({ ...arts, type: 'arts' }, shared, baseTargetState({ def: 0, res: 100, hp: 1e9 }), F),
    100 * (1 - 70 / 100));
  near(mitigate({ ...arts, type: 'physical' }, shared, baseTargetState({ def: 100, res: 0, hp: 1e9 }), F),
    100 - 70);
});

test('ignoreDef 受 scope 筛选（与其余攻击方 buff 一致）', () => {
  const buffs = [
    buff({ id: 'me', kind: 'ignoreDef', value: 20, scope: { mode: 'operators', operatorIds: ['op1'] } }),
  ];
  assert.deepEqual(customModifiersFor(buffs, 'op1'), [{ k: 'ignoreDefPct', v: 20, src: 'user:me' }]);
  assert.deepEqual(customModifiersFor(buffs, 'op2'), []);
});

// ───────────────────────────── extraDamage ─────────────────────────────

test('extraDamage direct：只乘最终匹配类型，独立乘区，多段相乘', () => {
  const direct = [
    { value: 20, type: 'arts' as DamageType },
    { value: 30, type: 'arts' as DamageType },
    { value: 50, type: 'physical' as DamageType },
  ];
  near(combinedDirectExtraFactor(direct, 'arts'), 1.2 * 1.3);
  near(combinedDirectExtraFactor(direct, 'physical'), 1.5);
  // 非匹配类型不变。
  assert.equal(combinedDirectExtraFactor(direct, 'true'), 1);
});

test('extraDamage direct：宿主最终匹配类型伤害 ×(1+v/100)（减伤之后、脆弱之前）', () => {
  // 直接检验 settleDamage 的幅度后应用乘区的语义通过 mitigate 无法覆盖脆弱，
  // 这里用 settleDamage 的产物 × factor 模拟 battle 的落点，验证幅度口径。
  const t = baseTargetState({ def: 50, res: 0, hp: 1e9 });
  const hit: Hit = { t: 0, type: 'physical', atkScale: 1, isAdditional: false, tags: ['attack'], modelId: 'x' };
  const atkStats = fold(frame, [], F);
  const settled = settleDamage(hit, atkStats, t, F, [], 1);
  // 宿主物理 100 - 50 = 50；直接加伤 +40% → 70
  near(settled.amount, 50);
  near(settled.amount * combinedDirectExtraFactor([{ value: 40, type: 'physical' }], 'physical'), 70);
  // 非匹配（配置为法术）不放大
  near(settled.amount * combinedDirectExtraFactor([{ value: 40, type: 'arts' }], 'physical'), 50);
});

test('extraDamage direct：缺 damageType 安全跳过（customExtrasFor 不产出）', () => {
  const buffs = [
    buff({ id: 'noType', kind: 'extraDamage', value: 100 }),
    buff({ id: 'typed', kind: 'extraDamage', value: 20, damageType: 'arts' }),
  ];
  const { direct, hits } = customExtrasFor(buffs, 'op1');
  assert.deepEqual(direct.map((d) => d.id), ['typed']);
  assert.deepEqual(hits, []);
});

test('customExtrasFor：direct / hit 分类 + modelId 保留 preset label', () => {
  const buffs = [
    buff({ id: '真银斩:abc-123', kind: 'extraDamage', value: 30, damageType: 'true', extraMode: 'direct' }),
    buff({ id: '流星:def-456', kind: 'extraDamage', value: 50, damageType: 'physical', extraMode: 'hit' }),
    buff({ id: '忽略', kind: 'extraDamage', value: 10, damageType: 'arts', scope: { mode: 'operators', operatorIds: ['other'] } }),
  ];
  const { direct, hits } = customExtrasFor(buffs, 'op1');
  assert.deepEqual(direct, [{ id: '真银斩:abc-123', value: 30, type: 'true' }]);
  assert.deepEqual(hits, [{
    id: '流星:def-456', value: 50, type: 'physical', modelId: 'user.extra:流星:def-456',
  }]);
  assert.equal(customExtraModelId(buffs[1]!), 'user.extra:流星:def-456');
});

test('customExtraCanTrigger：根/普通命中可触发，带 customExtra 标记的生成命中永不触发', () => {
  assert.equal(customExtraCanTrigger({}), true);
  assert.equal(customExtraCanTrigger({ customExtra: false }), true);
  assert.equal(customExtraCanTrigger({ customExtra: true }), false);
});

test('extraDamage hit：每次宿主命中产生一次独立附加命中，byModel 拆分且计入命中数', () => {
  const operatorId = 'char_4207_branch';
  const subject: TeamMember = {
    slotId: 'subject', role: 'subject',
    build: { ...createKitBuild(operatorId, 'normal', 2), ownCultivation: 'none' },
  };
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', duration: 30, tickRate: 30 }],
    target: { hp: 1e9, def: 0, res: 0 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  };
  const baseInput: CalculateInput = { team: { members: [subject] }, scenario };
  const base = calculate(baseInput);
  const extraId = '测试:extra-1';
  const withExtra = calculate({
    ...baseInput,
    customBuffs: [buff({ id: extraId, kind: 'extraDamage', value: 50, damageType: 'physical', extraMode: 'hit' })],
  });
  const modelId = `user.extra:${extraId}`;
  const extraRow = withExtra.byModel.find((row) => row.modelId === modelId);
  assert.ok(extraRow, '应存在 user.extra:${buff.id} 的拆账行');
  assert.ok(extraRow.hits > 0, '附加命中应有命中数');
  // 直接命中（宿主）不受影响：基线里的宿主 modelId 仍存在。
  const hostRow = (id: string) => withExtra.byModel.find((row) => row.modelId === id);
  const baseHostModels = new Set(base.byModel.map((row) => row.modelId));
  for (const id of baseHostModels) assert.ok(hostRow(id), `宿主拆账行应保留：${id}`);
  // 整体命中数随附加命中增加。
  assert.ok(withExtra.overall.hits > base.overall.hits);
});

test('extraDamage hit：两条 buff 从同一根命中各触发一次；生成命中不触发任何自定义额外伤害', () => {
  const operatorId = 'char_4207_branch';
  const subject: TeamMember = {
    slotId: 'subject', role: 'subject',
    build: { ...createKitBuild(operatorId, 'normal', 2), ownCultivation: 'none' },
  };
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', duration: 30, tickRate: 30 }],
    target: { hp: 1e9, def: 0, res: 0 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  };
  const baseInput: CalculateInput = { team: { members: [subject] }, scenario };
  const base = calculate(baseInput);
  const buffs = [
    buff({ id: 'A:a', kind: 'extraDamage', value: 20, damageType: 'physical', extraMode: 'hit' }),
    buff({ id: 'B:b', kind: 'extraDamage', value: 20, damageType: 'physical', extraMode: 'hit' }),
  ];
  const withExtras = calculate({ ...baseInput, customBuffs: buffs });
  const row = (id: string) => withExtras.byModel.find((r) => r.modelId === `user.extra:${id}`);
  // 每条附加命中恰好等于根命中数：根命中各触发一次，生成的命中互不触发。
  const rootHits = base.overall.hits;
  assert.ok(rootHits > 0);
  assert.equal(row('A:a')!.hits, rootHits);
  assert.equal(row('B:b')!.hits, rootHits);
  // 总命中数 = 根 + A + B，确定终止、无重复/双计（绝不为 5 倍之类的递归放大）。
  near(withExtras.overall.hits, rootHits * 3);
});

test('initialSp 按 scope 汇总，且不产出普通 modifier', () => {
  const buffs = [
    buff({ id: 'all', kind: 'initialSp', value: 99 }),
    buff({ id: 'me', kind: 'initialSp', value: 10, scope: { mode: 'operators', operatorIds: ['op1'] } }),
    buff({ id: 'other', kind: 'initialSp', value: 20, scope: { mode: 'operators', operatorIds: ['op2'] } }),
    buff({ id: 'off', kind: 'initialSp', value: 30, enabled: false }),
  ];
  near(customInitialSpFor(buffs, 'op1'), 109);
  near(customInitialSpFor(buffs, 'op2'), 119);
  near(customInitialSpFor(buffs, 'op3'), 99);
  assert.deepEqual(customModifiersFor(buffs, 'op1'), []);
});

test('initialSp 在战斗初始化时只加一次，并封顶到技力槽', () => {
  const operatorId = 'char_4207_branch';
  const subject: TeamMember = {
    slotId: 'subject', role: 'subject',
    build: { ...createKitBuild(operatorId, 'normal', 2), ownCultivation: 'none' },
  };
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', duration: 30, tickRate: 30 }],
    target: { hp: 1e9, def: 0, res: 0 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  };
  const baseInput: CalculateInput = { team: { members: [subject] }, scenario };
  const base = calculate(baseInput);
  const buffed = calculate({
    ...baseInput,
    customBuffs: [buff({ id: 'zero-start', kind: 'initialSp', value: 99 })],
  });
  assert.ok((base.battle?.skillCasts[0] ?? 0) > 0);
  assert.equal(buffed.battle?.skillCasts[0], 0);
});

test('自定义脆弱同类取最高，通用与物理、法术脆弱分别相乘', () => {
  const buffs = [
    buff({ id: 'general-20', kind: 'fragility', value: 20 }),
    buff({ id: 'general-30', kind: 'fragility', value: 30 }),
    buff({ id: 'physical', kind: 'fragility', value: 15, damageType: 'physical' }),
    buff({ id: 'arts', kind: 'fragility', value: 10, damageType: 'arts' }),
    buff({ id: 'arts-lower', kind: 'fragility', value: 5, damageType: 'arts' }),
    buff({ id: 'element', kind: 'fragility', value: 5, damageType: 'element' }),
    buff({ id: 'off', kind: 'fragility', value: 100, enabled: false }),
  ];
  const target = buildTargetTimeline({ hp: 1e9, def: 0, res: 0 }, customTargetDrafts(buffs)).at(0);
  assert.equal(target.fragility.physical, 49.5); // 1.30 × 1.15
  assert.equal(target.fragility.arts, 43); // 1.30 × 1.10
  assert.equal(target.fragility.true, 30);
  assert.equal(target.fragility.element, 5);
});

test('铃兰 S3 与自定义通用脆弱取最高，再与自定义法术脆弱相乘', () => {
  const lisa = kitMechanicsFor('lisa')({
    index: 3, stage: 0, moduleType: 'X',
    effects: { scale_delta_to_one: 1.7 }, talents: { damage_scale: 1.2 },
  });
  const target = buildTargetTimeline({ hp: 1e9, def: 0, res: 0 }, [
    ...customTargetDrafts([
      buff({ id: 'general', kind: 'fragility', value: 20 }),
      buff({ id: 'arts', kind: 'fragility', value: 40, damageType: 'arts' }),
    ]),
    ...lisa.targetModifiers!({ active: true, hpRatio: 1 }),
  ], [{ flag: 'stopped', src: 'test' }]).at(0);
  near(target.fragility.physical, 34);
  near(target.fragility.true, 34);
  near(target.fragility.element, 0);
  const stats = fold(frame, [], F);
  near(mitigate({ type: 'arts', atkScale: 1 }, stats, target, F), 187.6); // 100 × 1.34 × 1.40
});

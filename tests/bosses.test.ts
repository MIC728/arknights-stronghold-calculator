import assert from 'node:assert/strict';
import test from 'node:test';
import { bosses, modesForBoss, resolveBoss, calculateTeamWithPeaks, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { CalculateInput, TargetProfile } from '../src/index.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { buildTargetTimeline, settleDamage } from '../src/engine/target.ts';
import { trackTargetDefense } from '../src/engine/target-defense.ts';

test('领袖表按客户端关卡筛选难度，并使用该档生命与关卡覆盖面板', () => {
  assert.equal(bosses.filter((boss) => !boss.hidden).length, 10);
  assert.equal(bosses.filter((boss) => boss.hidden).length, 6);
  assert.equal(modesForBoss('boss_1').length, 25);
  assert.equal(modesForBoss('boss_9').length, 19);
  for (const boss of bosses) {
    for (const mode of modesForBoss(boss.id)) {
      const { target, variant } = resolveBoss({ bossId: boss.id, modeId: mode.id })!;
      assert.ok(target.hp > 0 && target.def >= 0 && target.res >= 0);
      assert.equal(variant.levelFile.endsWith('_s.json'), mode.party === 'single');
    }
  }
  assert.equal(resolveBoss({ bossId: 'boss_1', modeId: 'mode_single_1' })?.target.hp, 312048);
  assert.equal(resolveBoss({ bossId: 'boss_9', modeId: 'mode_multi_normal' })?.target.hp, 1291680);
  assert.equal(resolveBoss({ bossId: 'boss_9', modeId: 'mode_single_4' }), undefined);
  assert.equal(resolveBoss({ bossId: 'boss_9', modeId: 'mode_multi_funny' }), undefined);
  const sammy = resolveBoss({ bossId: 'boss_7', modeId: 'mode_multi_normal' })!.target;
  assert.deepEqual([sammy.def, sammy.res], [500, 35]);
});

test('茧的血线闪避逐段触发，同一窗口内更新结束时间且倍率不叠加', () => {
  const selection = resolveBoss({ bossId: 'boss_15', modeId: 'mode_single_8' })!;
  const target = { ...selection.target, hp: 1000 };
  const defense = trackTargetDefense(target);
  assert.equal(defense.at(750, 1)!.defense.hitChance.physical, 1);
  defense.onDamage(800, 750, 1);
  assert.equal(defense.at(750, 1)!.defense.hitChance.physical, 1);
  defense.onDamage(750, 700, 2);
  assert.ok(Math.abs(defense.at(700, 16.95)!.defense.hitChance.physical - 0.2) < 1e-12);
  assert.equal(defense.at(700, 17)!.defense.hitChance.physical, 1);
  defense.onDamage(700, 400, 18);
  defense.onDamage(400, 200, 19);
  assert.ok(Math.abs(defense.at(200, 33.95)!.defense.hitChance.arts - 0.2) < 1e-12);
  assert.equal(defense.at(200, 33.95)!.defense.hitChance.true, 1);
  assert.equal(defense.at(200, 34)!.defense.hitChance.arts, 1);
});

test('茧的奥术触发先经过物理主击闪避，再经过附伤自身的法术闪避', () => {
  const variants = [
    ['boss_12', 'mode_single_8', 0.5], ['boss_12', 'mode_multi_normal', 0.5],
    ['boss_15', 'mode_single_8', 0.2], ['boss_15', 'mode_multi_normal', 0.2],
  ] as const;
  for (const [bossId, modeId, chance] of variants) {
    const target = { ...resolveBoss({ bossId, modeId })!.target, hp: 100000 };
    const input: CalculateInput = {
      team: { members: [{ slotId: 'w', role: 'subject', covenantIds: ['arcaneShip'],
        build: createKitBuild('char_1035_wisdel', 'golden', 2, 'uniequip_002_wisdel') }] },
      covenantMode: 'manual', covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 300 }],
      scenario: { target, phases: [{ kind: 'boss', duration: 30, tickRate: 20 }],
        formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING },
    };
    const events = simulateTeamBattle(input).members.get('w')!.events;
    const main = events.findIndex((event) => event.modelId === 'wisdel.attack' && event.hitChance !== undefined);
    assert.ok(main >= 0);
    const arcane = events[main + 1]!;
    assert.equal(arcane.t, events[main]!.t);
    assert.equal(arcane.modelId, 'covenant:arcaneShip');
    assert.ok(Math.abs(events[main]!.hitWeight! - chance) < 1e-12);
    assert.ok(Math.abs(arcane.hitChance! - chance) < 1e-12);
    assert.ok(Math.abs(arcane.hitWeight! - chance ** 2) < 1e-12);
  }
});

test('其他血线领袖在单人与多人预演都保留低血防御和完整窗口', () => {
  const cases = [
    ['boss_1', 0.5], ['boss_8', 0.5], ['boss_3', undefined], ['boss_10', undefined],
    ['boss_6', undefined], ['boss_7', 0.7], ['boss_11', 0.5],
  ] as const;
  const slots = { members: [{ slotId: 'w', role: 'subject' as const, covenantIds: ['arcaneShip'],
    build: createKitBuild('char_1035_wisdel', 'golden', 2, 'uniequip_002_wisdel') }] };
  for (const [bossId, expectedScale] of cases) {
    for (const modeId of ['mode_single_8', 'mode_multi_normal']) {
      const selection = { bossId, modeId, players: 2, condition: true };
      const { boss, target } = resolveBoss(selection)!;
      const context = `${boss.name} (${bossId}, ${modeId})`;
      assert.ok(target.defenses?.some(({ trigger }) => trigger && 'below' in trigger), context);
      const input: CalculateInput = {
        team: slots, covenantMode: 'manual', covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 300 }],
        customBuffs: [{ id: 'atk', kind: 'atkPct', value: 12000, scope: { mode: 'all' } }], includeSkillRounds: true,
        scenario: { target, phases: [{ kind: 'boss', duration: 45, tickRate: 20 }],
          formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING },
      };
      const actual = calculateTeamWithPeaks(input, [3]);
      const withoutDefense = bossId === 'boss_11' ? resolveBoss({ ...selection, condition: false })!.target
        : { ...target, defenses: undefined };
      const baseline = calculateTeamWithPeaks({ ...input, scenario: { ...input.scenario, target: withoutDefense } }, [3]);
      const report = actual.reports.get('w')!;
      const first = report.skillRounds![0]!;
      const without = baseline.reports.get('w')!.skillRounds![0]!;
      assert.deepEqual([first.start, first.end], [without.start, without.end], context);
      assert.ok(first.damage > report.metrics.battleDamage, context);
      assert.ok(first.damage < without.damage && actual.peaks[0]!.dps < baseline.peaks[0]!.dps, context);
      if (expectedScale !== undefined) {
        assert.ok(Math.abs(first.damage / without.damage - expectedScale) < 1e-10, context);
      }
    }
  }
});

test('铳、鳍、隐秘核心械与矩兽的场景开关在满血和低血量均生效', () => {
  for (const [bossId, enabled, disabled] of [
    ['boss_9', 0.2, 1], ['boss_13', 0.6, 1], ['boss_14', 0.5, 1], ['boss_16', 0.3, 1], ['boss_17', 0.5, 0.8],
  ] as const) {
    for (const [condition, scale] of [[true, enabled], [false, disabled]] as const) {
      const { target } = resolveBoss({ bossId, modeId: 'mode_single_8', condition })!;
      const defense = trackTargetDefense(target);
      for (const health of [target.hp, target.hp / 10]) {
        const active = defense.at(health, 3)?.defense.damageScale.arts ?? 1;
        assert.ok(Math.abs(active - scale) < 1e-12, bossId);
      }
    }
  }
});

test('隐秘核心鳍盾使用客户端 70% 物法减伤，可按场景关闭', () => {
  const selection = { bossId: 'boss_16', modeId: 'mode_multi_normal' };
  const enabled = buildTargetTimeline(resolveBoss(selection)!.target, []).at(0);
  assert.ok(Math.abs(enabled.defense!.damageScale.physical - 0.3) < 1e-12);
  assert.ok(Math.abs(enabled.defense!.damageScale.arts - 0.3) < 1e-12);
  assert.equal(enabled.defense!.damageScale.true, 1);
  const disabled = buildTargetTimeline(resolveBoss({ ...selection, condition: false })!.target, []).at(0);
  assert.equal(disabled.defense, undefined);
});

test('免疫拦截冻结和麻痹标记，寒冷保留；物法闪避按弱点分支各算一次', () => {
  const target: TargetProfile = {
    hp: 10000, def: 150, res: 20, isFrozen: true,
    immunities: ['frozen', 'paralyzed'],
    defenses: [{ types: ['arts'], dodge: 0.5, damageScale: 0.8 }],
  };
  const state = buildTargetTimeline(target, [], [
    { flag: 'paralyzed', src: 'test' }, { flag: 'cold', src: 'test' },
  ]).at(0);
  assert.deepEqual([...state.flags], ['cold']);
  assert.equal(state.res, 20);
  const damage = settleDamage({ t: 0, type: 'arts', atkScale: 1, weakness: true, isAdditional: false, tags: [], modelId: 'test' },
    { atk: 500, damageMult: 1, ignoreDefPct: 0, ignoreResPct: 0, ignoreDefFlat: 0, ignoreResFlat: 0,
      pen: { phys: 0, arts: 0 } },
    state, DEFAULT_FORMULA, [{ multiplier: 2, probability: 0.5 }], 1);
  assert.deepEqual(damage, {
    amount: 505,
    byType: { physical: 425, arts: 80, true: 0, element: 0 },
    hitChance: 0.75,
    atoms: [
      { prob: 0.25, damage: 320, type: 'arts' },
      { prob: 0.5, damage: 850, type: 'physical', atkMultiplier: 2 },
    ],
  });
});

test('实战领袖防御作用于原有命中帧，命中与伤害均按期望记账', () => {
  const boss = resolveBoss({ bossId: 'boss_3', modeId: 'mode_single_8' })!;
  const input: CalculateInput = {
    team: { members: [{ slotId: 'acrbot', role: 'subject', build: createKitBuild('char_618_acrbot', 'golden', 1) }] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 20, duration: 10 }],
      target: { ...boss.target, hp: 1e7 },
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
    },
  };
  const trace = (defenses: TargetProfile['defenses']) => simulateTeamBattle({
    ...input, scenario: { ...input.scenario, target: { ...input.scenario.target, defenses } },
  }).members.get('acrbot')!.events;
  const baseline = trace(undefined);
  const dodging = trace([{ dodge: 0.5, damageScale: 0.5, types: ['physical'] }]);
  assert.ok(baseline.length > 1);
  assert.deepEqual(dodging.map((hit) => hit.t), baseline.map((hit) => hit.t));
  assert.deepEqual(dodging.map((hit) => hit.amount), baseline.map((hit) => hit.amount * 0.25));
  assert.ok(dodging.every((hit) => hit.hitWeight === 0.5));
});

test('多人领袖生命按人数倍率，单人忽略人数', () => {
  const base = resolveBoss({ bossId: 'boss_9', modeId: 'mode_multi_normal', players: 1 })!.target.hp;
  const four = resolveBoss({ bossId: 'boss_9', modeId: 'mode_multi_normal', players: 4 })!.target.hp;
  assert.equal(four, base * 4);
  assert.equal(resolveBoss({ bossId: 'boss_1', modeId: 'mode_single_1', players: 4 })!.target.hp, 312048);
});

test('领袖阻挡数仅对铳、鳍与矩兽开放，且鳍与矩兽遵循未被阻挡条件', () => {
  for (const boss of bosses) {
    const modeId = modesForBoss(boss.id)[0]!.id;
    const defaultBlock = resolveBoss({ bossId: boss.id, modeId })!.target.blockCount;
    const toggledOff = resolveBoss({ bossId: boss.id, modeId, condition: false })!.target.blockCount;
    if (boss.id === 'boss_2' || boss.id === 'boss_9') {
      assert.equal(defaultBlock, 1, boss.id);
      assert.equal(toggledOff, 1, boss.id);
    } else if (boss.id === 'boss_13' || boss.id === 'boss_16') {
      assert.equal(defaultBlock, Infinity, boss.id);
      assert.equal(toggledOff, 1, boss.id);
    } else if (boss.id === 'boss_17') {
      assert.equal(defaultBlock, Infinity, boss.id);
      assert.equal(toggledOff, 2, boss.id);
    } else {
      assert.equal(defaultBlock, Infinity, boss.id);
      assert.equal(toggledOff, Infinity, boss.id);
    }
  }
  assert.ok(resolveBoss({ bossId: 'boss_2', modeId: 'mode_single_8' })!.target.modelNotes!.some((n) => n.includes('最终之罚')));
  assert.ok(resolveBoss({ bossId: 'boss_17', modeId: 'mode_single_8', condition: false })!.target.modelNotes!.some((n) => n.includes('2 阻挡')));
});

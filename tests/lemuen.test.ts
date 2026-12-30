import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile } from '../src/index.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { hasKitMechanics, kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const ID = 'char_4193_lemuen';
const MOD_Y = 'uniequip_002_lemuen';
const MOD_X = 'uniequip_003_lemuen';
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;
const sumMod = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1,
  stage: 0,
  golden: true,
  moduleType: undefined,
  effects: { 'attack@atk_scale': 1.8, 'attack@trigger_time': 5 },
  moduleAttributes: {},
  talents: { interval: 20, damage_scale: 1.15, atk: 0.1, add_count: 1, ex_add_count: 0 },
  teamTalentTargets: ['char_4193_lemuen', 'char_103_angel'],
  slotId: 'lemuen',
  ...over,
});

const traitCtx = (at = 0): TraitContext => ({
  state: 'golden',
  at,
  blocking: false,
  alliesInRange: () => 0,
  stacks: () => 0,
});

test('蕾缪安：已注册、全配装含 X/Y 模组 calculate 正常、frame.atk 对账、byModel 份额为 1', () => {
  assert.equal(hasKitMechanics('lemuen'), true);
  const kit = getOperatorKit(ID)!;
  assert.ok(kit.modules[MOD_Y]);
  assert.equal(kit.modules[MOD_X]?.name, '胜算');
  assert.equal(kit.modules[MOD_X]?.type, 'X');
  assert.equal(kit.teamTalentTargets?.length, 26);
  assert.equal(kitVariants(ID).length, kit.skills.length * (2 + Object.keys(kit.modules).length));

  const scenario: ScenarioProfile = {
    phases: [{ kind: 'boss', tickRate: 20, duration: 120 }],
    formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING,
    target: { hp: 1e9, def: 300, res: 20, size: 'boss' },
  };
  for (const v of kitVariants(ID)) {
    const input: CalculateInput = {
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario,
      bucketSeconds: 0,
    };
    const rep = calculate(input);
    assert.ok(Number.isFinite(rep.metrics.battleDps), v.id);
    assert.ok(Number.isFinite(rep.metrics.steadyDps), v.id);
    const raw = store.getStatFrameLoosely(v.build.operatorId, v.build.elite, v.build.level)!;
    assert.equal(rep.panel.frame.atk, raw.atk + (v.attributes?.atk ?? 0), v.id);
    const share = rep.byModel.reduce((a, r) => a + r.share, 0);
    assert.ok(close(share, 1, 1e-9), `${v.id} share=${share}`);
  }
});

test('蕾缪安 T1「跨境追缉许可」与 X2/X3/5 潜档位及拉特兰光环', () => {
  const cases = [
    [undefined, 0, 1.15, 8, 1.15, 1.15],
    [undefined, 0, 1.18, 6, 1.18, 1.18],
    ['X', 2, 1.15, 7, 1.25, 1.19],
    ['X', 2, 1.18, 5, 1.28, 1.22],
    ['X', 3, 1.15, 6, 1.32, 1.22],
    ['X', 3, 1.18, 4, 1.35, 1.25],
  ] as const;
  for (const [moduleType, stage, ds, tWait, selfScale, allyScale] of cases) {
    const m = kitMechanicsFor('lemuen')(cfg({
      moduleType,
      stage,
      talents: { interval: 20, damage_scale: ds, atk: 0.1, add_count: 1, ex_add_count: 0 },
    }));
    m.battleStart!({ time: 0, eliteTarget: true, targets: [0], hp: () => 1e6 } as never);
    assert.equal(sumMod(m.traitModifiers!(traitCtx(tWait - 0.1)), 'damageMultIndependent'), 0);
    assert.ok(close(sumMod(m.traitModifiers!(traitCtx(tWait)), 'damageMultIndependent'), selfScale));
    assert.deepEqual(m.auraModifiers!({ active: false, profession: 'SNIPER', inRange: true, operatorId: 'char_103_angel' }), []);
    m.update!({ time: tWait, eliteTarget: true, targets: [0], hp: () => 1e6 } as never, false, 0.05);
    assert.ok(close(
      m.auraModifiers!({ active: false, profession: 'SNIPER', inRange: true, operatorId: 'char_103_angel' })[0]!.v,
      allyScale,
    ));
    // 自身与非拉特兰不吃光环
    assert.deepEqual(m.auraModifiers!({ active: false, profession: 'SNIPER', inRange: true, operatorId: ID }), []);
    assert.deepEqual(m.auraModifiers!({ active: false, profession: 'CASTER', inRange: true, operatorId: 'char_180_amgoat' }), []);
  }
});

test('蕾缪安 T2「逃犯引渡手续」：弹药上限在 start() 锁存，技能中途触发不刷新当前弹匣', () => {
  const m = kitMechanicsFor('lemuen')(cfg({ index: 1, moduleType: 'Y', stage: 3 }));
  assert.equal(m.rounds, 5);
  m.start!({ time: 10, eliteTarget: true, targets: [0], hp: () => 1e6 } as never);
  assert.equal(m.rounds, 5);
  // Y3 T2 在 15s 触发，但当前技能仍在持续，rounds 保持 5
  m.update!({ time: 16, eliteTarget: true, targets: [0], hp: () => 1e6 } as never, true, 0.05);
  assert.equal(m.rounds, 5);
  assert.ok(close(sumMod(m.traitModifiers!(traitCtx(16)), 'atkPct'), 18));
  // 下次开技锁存 5 + 2 = 7
  m.start!({ time: 25, eliteTarget: true, targets: [0], hp: () => 1e6 } as never);
  assert.equal(m.rounds, 7);
});

test('蕾缪安 Y1 存活目标额外 +1 SP 与 X1 距离线性独立增伤', () => {
  const my = kitMechanicsFor('lemuen')(cfg({ index: 1, moduleType: 'Y', stage: 1 }));
  let hp = 100;
  my.fire!({
    time: 0, eliteTarget: false, targets: [0], hp: () => hp,
    attack: () => { hp -= 50; return 50; },
  } as never, false);
  assert.equal(my.spOnAttack!({} as never, false), 1);
  assert.equal(my.spOnAttack!({} as never, false), 0);
  // 击倒目标不额外回技
  my.fire!({
    time: 3, eliteTarget: false, targets: [0], hp: () => hp,
    attack: () => { hp = 0; return 50; },
  } as never, false);
  assert.equal(my.spOnAttack!({} as never, false), 0);

  // X1 距离线性增伤：1.0 -> 1.0，2.75 -> 1.075，4.5 -> 1.15
  const runDist = (d: number) => calculate({
    team: {
      members: [{
        slotId: 's', role: 'subject',
        build: { ...createKitBuild(ID, 'golden', 1), moduleId: MOD_X, moduleStage: 1, params: { lemuen_target_distance: d } },
      }],
    },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 20, duration: 5 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 0, res: 0, size: 'normal' },
    },
    covenants: [], covenantMode: 'manual', bucketSeconds: 0,
  }).overall.totalDamage;
  const d1 = runDist(1.0);
  assert.ok(close(runDist(2.75) / d1, 1.075, 1e-6));
  assert.ok(close(runDist(4.5) / d1, 1.15, 1e-6));
  assert.ok(close(runDist(8.0) / d1, 1.15, 1e-6));
});

test('蕾缪安 S1 双目标命中且仅耗 1 发弹药；20 fps 走导入帧表', () => {
  const rep = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: { ...createKitBuild(ID, 'golden', 1), moduleId: MOD_Y, moduleStage: 3 } }] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 20, duration: 60 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 0, res: 0, size: 'boss' },
      battle: { targetCount: 2 },
    },
    covenants: [], covenantMode: 'manual', bucketSeconds: 0,
  });
  const s1Row = rep.byModel.find((r) => r.modelId === 'lemuen.s1');
  assert.ok(s1Row && s1Row.hits >= 10 && s1Row.hits % 2 === 0);
  // 2.7s @ 100 ASPD @ 20fps -> 54 frames (from attack-cadence.json)
  assert.equal(rep.panel.atStart.intervalFrames, 54);
});

test('蕾缪安 S2 通缉瞄准（满蓄与斩杀）及非通缉不耗弹', () => {
  // 非通缉木桩：全走 lemuen.s2，无 lemuen.s2.aim
  const normal = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: { ...createKitBuild(ID, 'golden', 2), moduleId: null, moduleStage: 0 } }] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 20, duration: 80 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 0, res: 0, size: 'normal' },
    },
    covenants: [], covenantMode: 'manual', bucketSeconds: 0,
  });
  assert.ok(normal.byModel.some((r) => r.modelId === 'lemuen.s2'));
  assert.equal(normal.byModel.some((r) => r.modelId === 'lemuen.s2.aim'), false);

  // 通缉木桩：走 lemuen.s2.aim，满蓄 3.9x，Y3 首次开技（约 15s）后 T2 已激活，应打出 8 发狙击
  const boss = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: { ...createKitBuild(ID, 'golden', 2), moduleId: MOD_Y, moduleStage: 3 } }] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 20, duration: 55 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 0, res: 0, size: 'boss' },
    },
    covenants: [], covenantMode: 'manual', bucketSeconds: 0,
  });
  const aim = boss.byModel.find((r) => r.modelId === 'lemuen.s2.aim');
  assert.ok(aim && aim.hits === 8, `expected 8 aim hits, got ${aim?.hits}`);

  // 残血通缉斩杀：首跳即满足 snapshotAtk * 1.8 >= hp，立刻发射并消耗 1 发
  const m = kitMechanicsFor('lemuen')(cfg({
    index: 2,
    effects: {
      atk: 0.5, attack_speed: 65, 'attack@trigger_time': 6, 'attack@aim_duration': 3,
      'attack@interval': 0.25, 'attack@main_atk_scale': 1.8, 'attack@ex_atk_scale': 0.175, 'attack@fin_atk_scale': 3.9,
    },
  }));
  const hits: number[] = [];
  let spent = 0;
  const mock = {
    time: 0, eliteTarget: true, targets: [0], hp: () => 1000, snapshotAtk: () => 2000,
    attack: (_t: number, s: { scale: number }) => { hits.push(s.scale); return 1; },
    spendSkillRound: () => { spent += 1; return true; },
  };
  m.battleStart!(mock as never);
  mock.time = 10;
  m.cast!(mock as never);
  assert.deepEqual(hits, [1.8]);
  assert.equal(spent, 1);
});

test('蕾缪安 S3 轮询锁定、关技后第 7 发延迟落地与内外圈坐标判定', () => {
  const rep = simulateTeamBattle({
    team: {
      members: [{
        slotId: 's', role: 'subject', pos: { row: 0, col: 0 }, facing: [0, 1],
        build: { ...createKitBuild(ID, 'golden', 3), moduleId: MOD_Y, moduleStage: 3 },
      }],
    },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 20, duration: 30 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 0, res: 0, size: 'boss' },
      battle: {
        targetCount: 2,
        targetPositions: [{ row: 0, col: 3 }, { row: 0, col: 4 }],
      },
    },
    covenants: [], covenantMode: 'manual',
  }).members.get('s')!;

  const s3Events = rep.events.filter((ev) => ev.modelId === 'lemuen.s3.inner' || ev.modelId === 'lemuen.s3.outer');
  // 首次开技在 t = 9s（< 15s）锁 5 发；两目标相距 1.0 格（0.8 < 1.0 <= 1.5），每发 1 内圈 + 1 外圈 = 10 次命中
  const inner = s3Events.filter((ev) => ev.modelId === 'lemuen.s3.inner');
  const outer = s3Events.filter((ev) => ev.modelId === 'lemuen.s3.outer');
  assert.ok(inner.length === 5 || inner.length === 7, `inner=${inner.length}`);
  assert.equal(outer.length, inner.length);

  // 7 弹（t=20s 开技）单元测试：第 7 发在 t_m4 + 2.15s = 25.25s 落地，晚于 t=25.1s 关技
  const m = kitMechanicsFor('lemuen')(cfg({
    index: 3, moduleType: 'Y', stage: 3,
    effects: {
      'attack@trigger_time': 5, 'attack@aim_interval': 0.5,
      'attack@proj_atk_scale_1': 3.9, 'attack@dist_1': 0.8,
      'attack@proj_atk_scale_2': 2.7, 'attack@dist_2': 1.5,
    },
  }));
  const bombTimes: number[] = [];
  let finishedAt = -1;
  let active = false;
  let now = 0;
  const ctx = () => ({
    time: now, eliteTarget: true, targets: [0], allTargets: () => [0],
    hp: () => 1e9, snapshotAtk: () => 1500, castIndex: 0,
    targetOffset: () => undefined,
    splash: () => [0],
    attack: () => { bombTimes.push(Number(now.toFixed(2))); return 1; },
    spendSkillRound: () => true,
    finishSpentSkill: () => { active = false; finishedAt = Number(now.toFixed(2)); m.skillFinished!(ctx() as never); },
  });
  m.battleStart!(ctx() as never);
  now = 20;
  m.start!(ctx() as never);
  assert.equal(m.rounds, 7);
  active = true;
  m.cast!(ctx() as never);
  for (let f = 1; f <= 120; f++) {
    now = 20 + f * 0.05;
    m.update!(ctx() as never, active, 0.05);
  }
  assert.equal(finishedAt, 25.1);
  assert.deepEqual(bombTimes, [23.45, 23.75, 24.05, 24.35, 24.65, 24.95, 25.25]);
});

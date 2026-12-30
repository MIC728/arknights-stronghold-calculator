import assert from 'node:assert/strict';
import test from 'node:test';
import demetrS1Timing from '../src/data/json/demetr-s1-timing.json' with { type: 'json' };
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { calculateTeamWithPeaks } from '../src/engine/evaluate.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, type BattleSetup } from '../src/index.ts';
import { DEMETR_HP_SCALING } from '../src/attack/builtin/operators/demetr.ts';
import { attackActionRow } from '../src/timing/attack-action-table.ts';

const DEMETR = 'char_4037_demetr';
const JUDGE = 'char_4065_judge';
const ETLCHI = 'char_4010_etlchi';

function run(id: string, skill: 1 | 2 | 3, opts: {
  aspd?: number; atkPct?: number; swiftStacks?: number; hitInterval?: number; battle?: BattleSetup; def?: number; potential?: number;
  module?: string | null; stage?: 0 | 1 | 2 | 3; hp?: number; hpScaling?: number;
} = {}) {
  const build = createKitBuild(id, 'golden', skill, opts.module ?? null);
  return simulateTeamBattle({
    team: { members: [{ slotId: 's', role: 'subject', build: {
      ...build, ownCultivation: 'none', potential: opts.potential ?? build.potential,
      ...(opts.stage !== undefined ? { moduleStage: opts.stage } : {}),
      params: {
        ...(opts.hitInterval !== undefined ? { judge_hit_interval: opts.hitInterval } : {}),
        ...(opts.hpScaling !== undefined ? { [DEMETR_HP_SCALING]: opts.hpScaling } : {}),
      },
    } }] },
    covenantMode: 'manual',
    covenants: opts.swiftStacks === undefined ? [] : [
      { id: 'swiftShip', active: true, contributors: 2, stacks: opts.swiftStacks },
    ],
    customBuffs: opts.atkPct ? [{ id: 'atk', kind: 'atkPct', value: opts.atkPct, scope: { mode: 'all' } }]
      : opts.aspd ? [{ id: 'test', kind: 'aspd', value: opts.aspd - 100, scope: { mode: 'all' } }] : [],
    scenario: {
      target: { hp: opts.hp ?? 1e9, def: opts.def ?? 0, res: 0 },
      phases: [{ kind: 'boss', duration: 65, tickRate: 20 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, battle: opts.battle,
    },
  }).members.get('s')!;
}

test('贝洛内 S1 在两次出手之间应用减防，阻回持续到收招', () => {
  const trace = run(DEMETR, 1, { def: 500 });
  const cast = trace.main.casts[0]!;
  const hits = trace.events.filter((event) => event.modelId === 'demetr.s1' && event.castIndex === 0);
  assert.deepEqual(hits.map((event) => Math.round((event.t - cast) * 20)), [5, 9]);
  assert.equal(Math.round((trace.main.windows[0]!.end - cast) * 20), 16);
  assert.ok(hits[1]!.amount - hits[0]!.amount > 34.99);
});

test('贝洛内 S1 动作表按 float32 基础值在 .5 帧边界换行', () => {
  // 0.78 is stored as float32 (FP.FromFloat); the double base is 122 Q32 units
  // larger and flips these event boundaries by one frame.
  assert.deepEqual(attackActionRow(demetrS1Timing, 65), [7, 14, 24]);
  assert.deepEqual(attackActionRow(demetrS1Timing, 80), [6, 11, 19]);
  assert.deepEqual(attackActionRow(demetrS1Timing, 169), [3, 5, 9]);
  assert.deepEqual(attackActionRow(demetrS1Timing, 455), [1, 2, 3]);
  // 48 ASPD ends the cast one frame before the cooldown is ready again.
  assert.deepEqual(attackActionRow(demetrS1Timing, 48), [10, 18, 32]);
});

test('贝洛内 Y 模从一阶起在满血木桩场景常驻加 10 攻速', () => {
  const withoutModule = run(DEMETR, 1);
  const withModule = run(DEMETR, 1, { module: 'uniequip_002_demetr', stage: 1 });
  assert.equal(withModule.panel.atStart.aspd - withoutModule.panel.atStart.aspd, 10);
});

test('贝洛内默认关闭血量增伤，开启后只改变增伤部分', () => {
  const hits = (hpScaling?: number) => run(DEMETR, 1, { def: 500, hp: 12_000, hpScaling }).events;
  const disabled = hits(0);
  assert.deepEqual(hits(), disabled);
  const enabled = hits(1);
  assert.ok(Math.abs(disabled[1]!.amount - disabled[0]!.amount - 35) < 1e-8);
  assert.equal(enabled[0]!.amount, disabled[0]!.amount);
  assert.ok(enabled[1]!.amount > disabled[1]!.amount);
});

test('贝洛内 S1 在耐久木桩的首轮和峰值预演中正常结算', () => {
  const { reports, peaks } = calculateTeamWithPeaks({
    team: { members: [{ slotId: 's', role: 'subject', build: {
      ...createKitBuild(DEMETR, 'golden', 1, null), params: { [DEMETR_HP_SCALING]: 1 },
    } }] },
    scenario: {
      target: { hp: 1e9, def: 500, res: 0 },
      phases: [{ kind: 'boss', duration: 20, tickRate: 20 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
    },
    includeSkillRounds: true,
  }, [3]);

  const report = reports.get('s')!;
  const first = report.skillRounds![0]!;
  assert.ok(report.metrics.steadyDps > 0);
  assert.ok(Number.isFinite(first.damage) && first.damage > 0);
  assert.equal(first.byModel.find(({ modelId }) => modelId === 'demetr.s1')?.hits, 2);
  const peak = peaks[0]!.damageBySlot.s!;
  assert.ok(Number.isFinite(peak) && peak > 0);
});

test('斥罪 S1 满攻速时第 2 帧命中、第 5 帧收招；受击参数控制 S3 回技', () => {
  const trace = run(JUDGE, 1, { aspd: 600 });
  const cast = trace.main.casts[0]!;
  assert.equal(Math.round((trace.events.find((e) => e.modelId === 'judge.s1')!.t - cast) * 20), 2);
  assert.equal(Math.round((trace.main.windows[0]!.end - cast) * 20), 5);
  assert.equal(run(JUDGE, 3).main.casts.length, 0);
  assert.ok(Math.abs(run(JUDGE, 3, { hitInterval: 1 }).main.casts[0]! - 24) <= 0.05 + 1e-8);
  const explicit = run(JUDGE, 3, { hitInterval: 1,
    battle: { events: [{ slotId: 's', kind: 'hit-by', at: 1, target: 0, damage: 1e9 }] } });
  assert.equal(explicit.main.casts.length, 0);
  assert.equal(explicit.events.filter((e) => e.modelId === 'judge.talent.reflect').length, 1);
});

test('斥罪 S1 加攻同时放大物理段与法术段', () => {
  const base = run(JUDGE, 1);
  const buffed = run(JUDGE, 1, { atkPct: 100 });
  const hit = (trace: typeof base, id: string) => trace.events.find(e => e.modelId === id)!.amount;
  assert.equal(hit(buffed, 'judge.s1'), 2 * hit(base, 'judge.s1'));
  assert.equal(hit(buffed, 'judge.s1.arts'), 2 * hit(base, 'judge.s1.arts'));
});

test('斥罪 S1 未蓄满释放清空余量，250 层迅捷下第二击蓄满', () => {
  const [first, second] = run(JUDGE, 1).main.casts;
  // 清空后需要四个 1.6 秒攻击间隔，保留余量会提前一个间隔释放。
  assert.equal(Math.round((second! - first!) * 20), 128);
  const hits = run(JUDGE, 1, { swiftStacks: 250 }).events.filter(e => e.modelId === 'judge.s1');
  assert.ok(Math.abs(hits[1]!.amount - 1.8 * hits[0]!.amount) < 1e-8);
});

test('隐德来希 S2 每半秒双镰，模组改写潜能跳伤', () => {
  const trace = run(ETLCHI, 2, { potential: 4, module: 'uniequip_003_etlchi', stage: 3 });
  const cast = trace.main.casts[0]!;
  const hits = trace.events.filter((event) => event.modelId === 'etlchi.s2' && event.castIndex === 0);
  assert.equal(hits.length, 48);
  assert.deepEqual(hits.slice(0, 4).map((event) => Math.round((event.t - cast) * 20)), [10, 10, 20, 20]);
  assert.equal(trace.events.find((event) => event.modelId === 'etlchi.talent.dot')!.amount, 500);
});

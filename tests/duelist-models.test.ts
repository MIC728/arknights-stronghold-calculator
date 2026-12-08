import assert from 'node:assert/strict';
import test from 'node:test';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, kitVariants } from '../src/index.ts';
import type { CalculateInput, OperatorBuild } from '../src/index.ts';

const BLKKGT = 'char_4116_blkkgt';
const QIUBAI = 'char_4082_qiubai';
const VVANA = 'char_4098_vvana';
const input = (build: OperatorBuild, duration = 62): CalculateInput => ({
  team: { members: [{ slotId: 'subject', role: 'subject', build: { ...build, ownCultivation: 'none' } }] },
  covenantMode: 'manual',
  scenario: { target: { hp: Infinity, def: 0, res: 0 }, phases: [{ kind: 'wave', duration, tickRate: 30 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING },
});
const run = (options: CalculateInput) => simulateTeamBattle(options).members.get('subject')!;
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);

test('三名干员所有技能、普通与精锐和模组配装使用专属模型', () => {
  for (const id of [BLKKGT, QIUBAI, VVANA]) {
    const short = id.split('_').at(-1)!;
    for (const { build, stage } of kitVariants(id)) {
      for (const moduleStage of stage ? [1, 2, 3] as const : [0] as const) {
        const report = calculate(input({ ...build, moduleStage }));
        assert.ok(report.byModel.some(({ modelId }) => modelId.startsWith(`${short}.s`)));
        assert.ok(!report.warnings.some((msg) => msg.includes('粗模')));
      }
    }
  }
});

test('锏 S1 两段只占一次出手，S3 十段及收尾可对账并阻回 5 秒', () => {
  const s1 = run(input(createKitBuild(BLKKGT, 'golden', 1, null)));
  near(s1.main.casts[1]! - s1.main.casts[0]!, 6 * 1.3);
  const config = input({ ...createKitBuild(BLKKGT, 'golden', 3, 'uniequip_002_blkkgt'), moduleStage: 3 }, 60);
  const result = run({ ...config, scenario: { ...config.scenario, target: { ...config.scenario.target,
    def: 200, immunities: ['disarmed'] } } });
  const { start, end } = result.main.windows[0]!;
  const slashes = result.events.filter((e) => e.castIndex === 0 && e.modelId === 'blkkgt.s3.slash');
  assert.equal(slashes.length, 10);
  near(slashes[1]!.t - slashes[0]!.t, 0.3);
  near(slashes[0]!.amount, (result.panel.atStart.atk * 2 * 1.7 - 200) * 1.1);
  assert.equal(result.events.filter((e) => e.castIndex === 0 && e.modelId === 'blkkgt.s3.finish')
    .reduce((sum, e) => sum + (e.hitWeight ?? 1), 0), 1);
  near(end - start, 5);
  near(result.main.casts[1]! - end, 33);
});

test('锏 S1 两段按 Skill_1 动画事件分帧结算', () => {
  const config = input(createKitBuild(BLKKGT, 'golden', 1, null), 20);
  const result = run({ ...config,
    scenario: { ...config.scenario, phases: [{ kind: 'wave', duration: 20, tickRate: 20 }] } });
  const cast = result.main.casts[0]!;
  const frames = [...new Set(result.events
    .filter((e) => e.modelId === 'blkkgt.s1' && e.castIndex === 0)
    .map((e) => Math.round((e.t - cast) * 20)))].sort((a, b) => a - b);
  assert.deepEqual(frames, [10, 11]);
});

test('锏满攻速满迅捷时，S1 第 4 帧结束阻回、第 6 帧才能再次起手', () => {
  const config = input(createKitBuild(BLKKGT, 'golden', 1, null), 8);
  const result = run({ ...config,
    customBuffs: [{ id: 'aspd', kind: 'aspd', value: 500, scope: { mode: 'all' } }],
    covenants: [{ id: 'swiftShip', active: true, stacks: 999, contributors: 2 }],
    scenario: { ...config.scenario, target: { hp: Infinity, def: 300, res: 0, immunities: ['disarmed'] },
      phases: [{ kind: 'boss', duration: 8, tickRate: 20 }] },
  });
  const first = result.main.windows[0]!;
  const offset = (t: number) => Math.round((t - first.start) * 20);
  assert.equal(result.panel.atStart.intervalFrames, 6);
  assert.equal(offset(first.end), 4);
  assert.deepEqual(result.main.casts.slice(0, 4).map(offset), [0, 6, 12, 18]);
  const hits = result.events.filter((e) => e.castIndex === 0 && e.modelId === 'blkkgt.s1');
  assert.deepEqual(hits.map(({ t }) => offset(t)), [2, 2, 3, 3]);
  const atk = result.panel.atStart.atk * 1.9;
  near(hits[0]!.amount, (atk - 300) * 0.9);
  near(hits[1]!.amount, (atk * 1.6 - 300) * 0.1);
});

test('锏 S2 可借队友阻挡多打一段', () => {
  const config = input(createKitBuild(BLKKGT, 'golden', 2, null), 17);
  const ally = { slotId: 'ally', role: 'support' as const, build: createKitBuild(QIUBAI, 'normal', 1, null) };
  const blocked = run({ ...config, team: { members: [...config.team.members, ally] },
    scenario: { ...config.scenario, battle: { events: [{ kind: 'block', slotId: 'ally', targets: [0], at: 0 }] } } });
  const strikes = (result: ReturnType<typeof run>) => result.events.filter((e) => e.modelId === 'blkkgt.s2' && e.castIndex === 0)
    .reduce((sum, e) => sum + (e.hitWeight ?? 1), 0);
  near(strikes(run(config)), 2);
  near(strikes(blocked), 3);
});

test('仇白 S1 本体和迟到的法爆归入同一发，S3 每次出手叠一层且最多三目标', () => {
  const first = run(input(createKitBuild(QIUBAI, 'golden', 1, null)));
  const attack = first.events.find((e) => e.modelId === 'qiubai.s1.attack')!;
  const burst = first.events.find((e) => e.modelId === 'qiubai.s1.burst')!;
  assert.equal(attack.castIndex, 0);
  assert.equal(burst.castIndex, 0);
  near(attack.amount, first.panel.atStart.atk);
  near(burst.amount, first.panel.atStart.atk * 2.4);
  near(burst.t - attack.t, 2.5);
  const config = input(createKitBuild(QIUBAI, 'golden', 3, null));
  const result = run({ ...config, scenario: { ...config.scenario, battle: { targetCount: 4 } } });
  const hits = result.events.filter((e) => e.modelId === 'qiubai.s3.attack');
  assert.equal(hits.filter((e) => e.t === hits[0]!.t).length, 3);
  near(hits[0]!.amount, result.panel.atStart.atk * 1.4);
  assert.ok(hits[6]!.t - hits[3]!.t < hits[3]!.t - hits[0]!.t);
});

test('薇薇安娜 S1 蓄力多一段，S3 第二轮延至 25 秒并启用 Δ 灼燃附伤', () => {
  const s1 = createKitBuild(VVANA, 'golden', 1, null);
  const normal = run(input(s1));
  const charged = run(input({ ...s1, skillScheme: { mode: 'auto', rules: [{ skillIndex: 1, trigger: 'time', value: 8 }] } }));
  const hits = (result: ReturnType<typeof run>) => result.events.filter((e) => e.modelId === 'vvana.s1' && e.castIndex === 0);
  assert.equal(hits(normal).length, 2);
  assert.equal(hits(charged).length, 3);
  const config = input({ ...createKitBuild(VVANA, 'golden', 3, 'uniequip_002_vvana'), moduleStage: 3 }, 100);
  const result = run({ ...config, scenario: { ...config.scenario, target: { ...config.scenario.target, size: 'elite' } } });
  assert.deepEqual(result.main.windows.map(({ start, end }) => end - start), [15, 25]);
  const first = result.events.find((e) => e.modelId === 'vvana.s3' && e.castIndex === 0)!;
  const second = result.events.find((e) => e.modelId === 'vvana.s3' && e.castIndex === 1)!;
  assert.equal(result.events.filter((e) => e.modelId === 'vvana.s3' && e.t === first.t).length, 2);
  assert.equal(result.events.filter((e) => e.modelId === 'vvana.s3' && e.t === second.t).length, 3);
  near(first.amount, result.panel.atStart.atk * 1.75 * 1.16);
  assert.ok(result.events.some((e) => e.modelId === 'vvana.burning'));
  assert.ok(result.events.some((e) => e.modelId === 'vvana.module.delta'));
});

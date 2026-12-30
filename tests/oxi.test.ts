import assert from 'node:assert/strict';
import test from 'node:test';
import {
  kitVariants, calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, store, estimateUrsusStacks,
} from '../src/index.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { simulateBattle, simulateTeamBattle } from '../src/engine/battle.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const id = 'char_4247_oxi';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
};
const e2 = {
  arcane_idle_delay: 3, arcane_step_interval: 0.5, arcane_step: 0.025, arcane_max: 0.15,
  ep_damage_ratio: 0.11, field_duration: 3, field_interval: 0.3, field_atk_scale: 0.12,
};
const member = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden'): TeamMember =>
  ({ slotId: 's', role: 'subject', build: createKitBuild(id, state, skill) });
const run = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden', over: Partial<ScenarioProfile> = {}) =>
  calculate({
    team: { members: [member(skill, state)] },
    scenario: { ...scenario, ...over },
    bucketSeconds: 0,
  });
const model = (report: ReturnType<typeof run>, key: string) =>
  report.byModel.find((m) => m.modelId === key);
const fire = (over: Record<string, unknown> = {}) => kitMechanicsFor('oxi')({
  index: 3, stage: 0,
  effects: { atk: 1.2, heatwave_atk_scale: 1.75, normal_interval: 2.67, overload_interval: 2 },
  talents: e2,
  ...over,
});
const traitCtx = (at: number) => ({
  state: 'golden' as const, snowLayers: 0, at, alliesInRange: () => 0, stacks: () => 0, blocking: false,
});

test('塔露拉 S3 的簇火按完整技能和周期的时长摊算', () => {
  const report = calculate({
    team: { members: [member(3)] },
    scenario: { ...scenario, phases: [{ kind: 'wave', tickRate: 30, duration: 240 }] },
    bucketSeconds: 1,
  });
  const casts = report.battle!.skillCasts;
  const start = casts[0]!;
  const end = casts.at(-1)!;
  const windows = report.battle!.skillWindows.filter((w) => w.end <= end);
  assert.ok(windows.length > 1);
  const buckets = report.series!;
  const skillSeconds = windows.reduce((sum, w) => sum + w.end - w.start, 0);
  const skillDamage = buckets.filter((b) => windows.some((w) => b.start >= w.start && b.end <= w.end))
    .reduce((sum, b) => sum + b.damage, 0);
  const cycleDamage = buckets.filter((b) => b.start >= start && b.end <= end).reduce((sum, b) => sum + b.damage, 0);
  assert.ok(Math.abs(report.metrics.activeDps - skillDamage / skillSeconds) < 1e-8);
  assert.ok(Math.abs(report.metrics.cycleDps - cycleDamage / (end - start)) < 1e-8);
});

test('塔露拉注册了专属模型，并覆盖 3 技能 × 普通/精锐无模组', () => {
  const operator = store.getOperator(id)!;
  assert.equal(operator.name, '塔露拉');
  assert.equal(kitVariants(id).length, 6);
  for (const v of kitVariants(id)) {
    const report = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario, bucketSeconds: 0,
    });
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
  }
});

test('塔露拉普攻是法术伤害，独立 modelId 为 oxi.attack', () => {
  const report = run(1);
  assert.ok(report.byType.arts > 0);
  assert.equal(report.byType.physical, 0);
  assert.ok(model(report, 'oxi.attack'));
});

test('S1 照霎白夜：下次攻击强化（强力击），触发后有阻回窗口，8 SP 循环', () => {
  const report = run(1);
  const casts = report.battle!.skillCasts;
  assert.ok(casts.length >= 2);
  // 强力击触发后进入技能状态机，持有阻回（≈实际攻击间隔），周期 = 8 SP + 阻回。
  assert.ok(casts[1]! - casts[0]! > 8, `周期应大于 8s（含阻回）：${casts[1]! - casts[0]!}`);
  assert.ok(casts[1]! - casts[0]! < 11, `周期不应超过约 8+攻击间隔：${casts[1]! - casts[0]!}`);
  const windows = report.battle!.skillWindows;
  assert.equal(windows.length, casts.length, '每次强力击都应有一个阻回窗口');
  assert.ok(windows.every((w) => w.end - w.start > 0.5), '阻回窗口不是 0 持续时间');
  assert.equal(model(report, 'oxi.s1')!.hits, casts.length);
  assert.ok(model(report, 'oxi.s1')!.damage > 0);
  // 只有强化的那一次攻击是 oxi.s1，其余普攻仍是 oxi.attack。
  assert.ok(model(report, 'oxi.attack')!.hits > model(report, 'oxi.s1')!.hits);
  // 阻回窗口的相位近似写进 warning。
  assert.ok(report.warnings.some((w) => w.includes('阻回')), 'S1 应提示阻回窗口的相位近似');
});

test('S1 首次强化命中按 Rank 7 倍率结算', () => {
  const subject = member(1);
  const { events, main } = simulateBattle({ team: { members: [subject] }, scenario }, subject);
  const firstHit = events.find((event) => event.modelId === 'oxi.s1');
  const window = main.windows[0];
  assert.ok(firstHit && window);
  const expectedDamage = Math.round(831 * 1.1) * 4.9;
  assert.ok(Math.abs(firstHit.byType.arts - expectedDamage) < 1e-8);
  assert.equal(window.start, firstHit.t);
});

test('S1 普攻间隔随攻速变化，技能动作和阻回固定 1.2 秒', () => {
  const subject = member(1);
  for (const tickRate of [20, 30] as const) {
    for (const [aspd, interval] of [[50, 2.4], [100, 1.2], [200, 0.6], [600, 0.2]] as const) {
      const input = {
        team: { members: [subject] },
        scenario: { ...scenario, phases: [{ kind: 'wave' as const, tickRate, duration: 120 }] },
        customBuffs: [{ id: 'oxi-audit-aspd', kind: 'aspd' as const, value: aspd - 100, scope: { mode: 'all' as const } }],
      };
      const { events, main, panel } = simulateBattle(input, subject);
      const label = `${tickRate} fps / ${aspd} ASPD`;
      assert.ok(Math.abs(panel.atStart.interval! - interval) < 1e-8, label);
      const complete = main.windows.filter((window) => window.complete);
      assert.ok(complete.length > 1, label);
      assert.ok(complete.every(({ start, end }) => Math.abs(end - start - 1.2) < 1e-8), label);
      assert.equal(events.filter((event) => event.modelId === 'oxi.s1').length, main.casts.length, label);
      const firstWindow = complete[0]!;
      const nextAttack = events.find((event) => event.modelId === 'oxi.attack' && event.t > firstWindow.start);
      assert.ok(nextAttack && nextAttack.t + 1e-8 >= firstWindow.end, label);
      assert.ok(main.casts[1]! - firstWindow.end >= 8 - 1 / tickRate - 1e-8, label);
    }
  }
});

test('S2 阂断骤雪：受击触发，不空开；受击才反击并叠攻防', () => {
  const idle = run(2);
  assert.equal(idle.battle!.skillCasts.length, 0, '无受击事件不应自动施放');
  assert.equal(model(idle, 'oxi.s2.counter'), undefined);

  const events = [
    { at: 1, slotId: 's', kind: 'hit-by' as const, target: 0 },
    { at: 2, slotId: 's', kind: 'hit-by' as const, target: 0 },
  ];
  const hit = run(2, 'golden', { battle: { events } });
  // initSp 18、8 SP/次 → 两次受击各消耗一次充能。
  assert.deepEqual(hit.battle!.skillCasts, [1, 2]);
  const counter = model(hit, 'oxi.s2.counter')!;
  assert.equal(counter.hits, 2);
  assert.ok(counter.damage > 0);
  assert.ok(hit.warnings.some((w) => w.includes('受击触发')));
});

test('S2 叠层：受击后 5 秒内攻击力 +37%/层，最多 5 层', () => {
  const kit = kitMechanicsFor('oxi')({
    index: 2, stage: 0,
    effects: { retaliate_atk_scale: 2.3, atk: 0.47, def: 0.47, max_stack_cnt: 5, stack_duration: 5 },
    talents: e2,
  });
  let sp = 40;
  const ctx = {
    time: 1, targets: [0], eliteTarget: false,
    attack: () => 1000, debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {}, loweredDef: () => false,
    hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: () => {}, splash: () => [0],
    get sp() { return sp; }, cost: 8, interval: 1.6, healEvents: false,
    cast: () => { sp -= 8; }, heal: () => {},
    windowEnd: 0, selfAtk: 1000, selfMaxHp: 2000, selfDef: 400, inspire: () => {}, setDust: () => {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  for (let i = 1; i <= 6; i += 1) { ctx.time = i; kit.onHitBy!(ctx, 0); }
  const atkStacks = (at: number) => kit.traitModifiers!(traitCtx(at))
    .filter((m) => m.k === 'atkPct' && m.src.includes('阂断'))
    .reduce((n, m) => n + m.v / 47, 0);
  assert.ok(Math.abs(atkStacks(6) - 5) < 1e-9, `t=6 → ${atkStacks(6)}`);
  assert.equal(atkStacks(9.5), 1); // 只有 t=5 的受击仍在 5 秒窗口内
  assert.equal(atkStacks(10.5), 0);
});

test('怒火只作用于法术/元素伤害（类型化 damageMult），普通态也是精二', () => {
  const kit = fire();
  const mods = kit.traitModifiers!(traitCtx(3));
  const rage = mods.filter((m) => m.src === 'talent:oxi.rage');
  assert.equal(rage.length, 2);
  assert.deepEqual(rage.map((m) => m.damageType).sort(), ['arts', 'element']);
  assert.ok(rage.every((m) => m.k === 'damageMult' && Math.abs(m.v - 1.15) < 1e-9));

  const normal = run(1, 'normal');
  const normalRage = normal.panel?.atStart?.modifiers.filter((m) => m.src === 'talent:oxi.rage') ?? [];
  assert.equal(normalRage.length, 2, '普通态也是精二，应带怒火');
});

test('怒火：停攻后每 0.5s 涨 1 层，3 秒满层 +15% 并保持', () => {
  const kit = fire();
  const at = (t: number) => kit.traitModifiers!(traitCtx(t))
    .find((m) => m.src === 'talent:oxi.rage')?.v ?? 1;
  assert.ok(Math.abs(at(0.4) - 1) < 1e-9, `t=0.4 → ${at(0.4)}`);
  assert.ok(Math.abs(at(0.5) - 1.025) < 1e-9, `t=0.5 → ${at(0.5)}`);
  assert.ok(Math.abs(at(2.5) - 1.125) < 1e-9, `t=2.5 → ${at(2.5)}`);
  assert.ok(Math.abs(at(3.0) - 1.15) < 1e-9, `t=3.0 → ${at(3.0)}`);
  assert.ok(Math.abs(at(30) - 1.15) < 1e-9, `t=30 → ${at(30)}`);
});

test('怒火：每次普攻掉 1 层并锁 3 秒，停攻后能重新涨满', () => {
  const kit = fire();
  const noop = {
    eliteTarget: false, attack: () => 0, debuff: () => {}, element: () => {},
    bursting: () => false, accumulateBurning: () => ({ fired: false }),
    lastBurningBurst: () => -Infinity, snapshotAtk: () => 2000, cardAtk: () => 2000,
    cold: () => {}, loweredDef: () => false, hp: () => 1e9, atk: () => 2000,
    execute: () => {}, recover: () => {}, splash: () => [], sp: 0, cost: 8,
    interval: 1.2, healEvents: false, cast: () => {}, heal: () => {},
  };
  for (let t = 1; t <= 36; t += 1.2) kit.fire({ time: t, targets: [0], ...noop } as never, false);
  const at = (t: number) => kit.traitModifiers!(traitCtx(t))
    .find((m) => m.src === 'talent:oxi.rage')?.v ?? 1;
  assert.ok(at(20) < 1.15, `持续普攻 t=20 → ${at(20)}`);
  assert.ok(at(37) <= 1.05, `停攻初期 t=37 → ${at(37)}`);
  assert.ok(Math.abs(at(45) - 1.15) < 1e-9, `停攻 9 秒 t=45 → ${at(45)}`);
  assert.ok(Math.abs(at(200) - 1.15) < 1e-9, `远后续 t=200 → ${at(200)}`);
});

test('S3 簇火独立 modelId，且倍率随技能等级提升', () => {
  const normal = run(3, 'normal');
  const golden = run(3, 'golden');
  const waveNormal = model(normal, 'oxi.s3.heatwave');
  const waveGolden = model(golden, 'oxi.s3.heatwave');
  assert.ok(waveNormal && waveGolden);
  const ratio = (waveGolden!.damage / waveGolden!.hits) / (waveNormal!.damage / waveNormal!.hits);
  assert.ok(ratio > 1, `ratio=${ratio}`);
  assert.ok(golden.warnings.some((w) => w.includes('S3')));
});

test('S3 引导期间不普攻，技能结束后恢复', () => {
  const report = run(3, 'golden', { phases: [{ kind: 'wave', tickRate: 30, duration: 200 }] });
  assert.ok(model(report, 'oxi.attack')!.hits > 0, '非技能期应当普攻');
  assert.ok(model(report, 'oxi.s3.heatwave')!.hits > 0, '技能期应当生成簇火');
});

test('S3 过载按本次开技计时：第二轮先走 18 秒普通间隔，再立即切过载', () => {
  const target = member(3);
  const input = {
    team: { members: [target] },
    scenario: { ...scenario, phases: [{ kind: 'wave' as const, tickRate: 30 as const, duration: 240 }] },
  };
  const { events, main } = simulateBattle(input, target);
  const window = main.windows[1]!;
  assert.ok(window, '应有第二轮技能');
  const waveTimes = (modelId: string) => events
    .filter((e) => e.castIndex === window.castIndex && e.modelId === modelId).map((e) => e.t);
  const normalPhase = waveTimes('oxi.s3.heatwave');
  const overload = waveTimes('oxi.s3.overload');
  assert.equal(normalPhase.length, 7);
  assert.ok(normalPhase.slice(1).every((t, i) => Math.abs(t - normalPhase[i]! - 8 / 3) < 1e-8),
    '30 fps 下普通波次应严格相隔 80 帧');
  assert.equal(overload.length, 9);
  assert.ok(Math.abs((overload[1]! - overload[0]!) - 2.0) < 0.05, '过载间隔应约 2.0s');
  // 过载第一波紧贴 +18 秒。
  assert.ok(Math.abs(overload[0]! - (window.start + 18)) < 0.1);
});

test('S3 普通和过载分开配置单目标命中数，同波追加簇火各用 15% 倍率', () => {
  const target = member(3);
  const subject: TeamMember = {
    ...target, build: { ...target.build, params: { oxi_normal_hits_per_wave: 0, oxi_overload_hits_per_wave: 3 } },
  };
  const { events, main } = simulateBattle({ team: { members: [subject] }, scenario }, subject);
  const first = main.windows[0]!;
  assert.ok(!events.some((e) => e.castIndex === first.castIndex && e.modelId.startsWith('oxi.s3.heatwave')));
  const firstOverload = first.start + 18;
  const wave = events.filter((e) => e.t === firstOverload && e.modelId.startsWith('oxi.s3.overload'));
  assert.deepEqual(wave.map((e) => e.modelId), ['oxi.s3.overload', 'oxi.s3.overload.repeat', 'oxi.s3.overload.repeat']);
  assert.ok(wave.slice(1).every((e) => Math.abs(e.amount / wave[0]!.amount - 0.15) < 1e-9));
});

test('天赋 1 灼燃按实际伤害累积：法抗越高，爆发越慢', () => {
  const firstBurn = (res: number) => {
    const target = member(3);
    const { events } = simulateBattle({
      team: { members: [target] },
      scenario: { ...scenario, target: { hp: 1e9, def: 0, res },
        phases: [{ kind: 'wave', tickRate: 30, duration: 120 }] },
    }, target);
    return events.find((e) => e.modelId === 'talent:oxi.burning')?.t ?? Infinity;
  };
  const zero = firstBurn(0);
  const high = firstBurn(80);
  assert.ok(Number.isFinite(zero));
  assert.ok(high > zero, `80 法抗首爆 ${high}s 应晚于 0 法抗 ${zero}s`);
});

test('天赋 2 我即火焰：队友触发爆发、塔露拉不出手也会产生足迹', () => {
  const kit = fire({ index: 1, effects: { atk_scale: 4.9 } });
  const hits: { target: number; modelId?: string }[] = [];
  let burstAt = 0;
  const ctx = {
    time: 0, targets: [0], eliteTarget: false,
    attack: (target: number, s: { modelId?: string }) => { hits.push({ target, modelId: s.modelId }); return 100; },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => burstAt,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {}, loweredDef: () => false,
    hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: () => {}, splash: () => [0],
    sp: 0, cost: 8, interval: 1.6, healEvents: false, cast: () => {}, heal: () => {},
    windowEnd: 0, selfAtk: 1000, selfMaxHp: 2000, selfDef: 400, inspire: () => {}, setDust: () => {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  for (let t = 0.3; t <= 1; t += 0.3) { ctx.time = t; kit.update!(ctx, false, 0.3); }
  assert.ok(hits.filter((h) => h.modelId === 'oxi.field').length >= 2, '未出手也应踩出足迹');
  // 4 秒后的新爆发把铺设期刷新到 4+8=12 秒，10 秒时仍在跳。
  burstAt = 4;
  const before = hits.length;
  ctx.time = 4.1; kit.update!(ctx, false, 0.1);
  ctx.time = 10; kit.update!(ctx, false, 0.1);
  assert.ok(hits.length > before);
});

test('烛煌的灼燃爆发归烛煌，塔露拉获得完整足迹且只计自己的伤害', () => {
  const base = member(3);
  const subject: TeamMember = {
    ...base,
    build: { ...base.build, params: { oxi_normal_hits_per_wave: 0, oxi_overload_hits_per_wave: 0 } },
  };
  const source: TeamMember = {
    slotId: 'blaze', role: 'support', build: createKitBuild('char_1040_blaze2', 'golden', 1),
  };
  const input = {
    team: { members: [subject, source] },
    scenario: { ...scenario, phases: [{ kind: 'wave' as const, tickRate: 30 as const, duration: 30 }] },
    covenantMode: 'manual' as const,
  };
  const control = { ...input, team: { members: [subject, { ...source, away: true }] } };
  const controlReport = calculate(control);
  assert.equal(model(controlReport, 'oxi.field'), undefined);

  const battle = simulateTeamBattle(input, subject);
  const producer = battle.members.get(source.slotId)!;
  const receiver = battle.members.get(subject.slotId)!;
  const bursts = producer.events.filter((event) => event.modelId === 'blaze2.burning');
  assert.equal(bursts.length, 1);
  const burst = bursts[0]!;
  assert.equal(burst.amount, 7000);
  assert.ok(!receiver.events.some((event) => event.modelId === 'blaze2.burning' || event.modelId === 'talent:oxi.burning'));

  const footsteps = receiver.events.filter((event) => event.modelId === 'oxi.field');
  assert.equal(footsteps.length, Math.floor((5 + 3) / 0.3));
  // 足迹期间塔露拉处于 S3 窗口（atk +120%），实时攻击力为 914 × 2.2 = 2010.8。
  const damagePerTick = Math.round(831 * 1.1) * 2.2 * 0.12 * 1.15;
  for (const [index, event] of footsteps.entries()) {
    assert.ok(Math.abs(event.t - (burst.t + (index + 1) * 0.3)) < 1e-8);
    assert.ok(Math.abs(event.byType.arts - damagePerTick) < 1e-8);
  }
  assert.ok(!receiver.events.some((event) => event.modelId === 'oxi.attack' && event.t >= burst.t));
  const baselineDamage = 6 * Math.round(831 * 1.1);
  assert.ok(Math.abs(controlReport.metrics.battleDps - baselineDamage / 30) < 1e-8);
  const expectedDps = (baselineDamage + footsteps.length * damagePerTick) / 30;
  assert.ok(Math.abs(calculate(input).metrics.battleDps - expectedDps) < 1e-8);
});

test('天赋 1 灼燃累积接入统一爆发：固定 7000 元素伤害且归属塔露拉', () => {
  const report = run(3, 'golden', { phases: [{ kind: 'wave', tickRate: 30, duration: 400 }] });
  const burning = model(report, 'talent:oxi.burning');
  assert.ok(burning, '应有天赋灼燃爆发');
  assert.ok(report.byType.element > 0);
  assert.ok(Math.abs(burning!.damage - burning!.hits * 7000) < 1e-6,
    `damage=${burning!.damage} hits=${burning!.hits}`);
});

test('面板 atk = 白值 × 1.1 就近取整，模组固定属性不重复加', () => {
  const raw = store.getStatFrameLoosely(id, 2, 60)!;
  const report = run(1);
  assert.equal(report.panel?.frame.atk, raw.atk);
  assert.ok(Math.abs((report.panel?.atStart?.atk ?? 0) - Math.round(raw.atk * 1.1)) < 1e-9);
});

test('卫戍特质：塔露拉强化乌萨斯临时层数为 4/6（普通）6/8（精锐）', () => {
  const three = { id: 'ursusShip', active: true, contributors: 3, stacks: 0 };
  const six = { ...three, contributors: 6 };
  const normal = { build: { operatorId: id, state: 'normal' as const } };
  const golden = { build: { operatorId: id, state: 'golden' as const } };
  // 无塔露拉仍走通用 2/4。
  assert.equal(estimateUrsusStacks(three, { kills: 10 }), 20);
  assert.equal(estimateUrsusStacks(six, { kills: 10 }), 40);
  assert.equal(estimateUrsusStacks(three, { kills: 10 }, [normal]), 40);
  assert.equal(estimateUrsusStacks(three, { kills: 10 }, [golden]), 60);
  assert.equal(estimateUrsusStacks(six, { kills: 10 }, [normal]), 60);
  assert.equal(estimateUrsusStacks(six, { kills: 10 }, [golden]), 80);
  // 显式 stacksPerKill 优先。
  assert.equal(estimateUrsusStacks(three, { kills: 10, stacksPerKill: 8 }, [golden]), 80);
});

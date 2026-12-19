import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, kitVariants, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import type { ScenarioProfile, TargetProfile, TeamMember } from '../src/index.ts';

const id = 'char_1050_chen3';
const scenario = (target: TargetProfile = { hp: 1e9, def: 200, res: 20 }): ScenarioProfile => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target,
});
const run = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden',
  over: { target?: TargetProfile; projectile?: number } = {}) => calculate({
    team: { members: [{ slotId: 's', role: 'subject' as TeamMember['role'], build: {
      ...createKitBuild(id, state, skill),
      ...(over.projectile === undefined ? {} : { params: { chen3_projectile_damage: over.projectile } }),
    } }] },
    scenario: scenario(over.target), bucketSeconds: 0,
  });
const model = (report: ReturnType<typeof run>, key: string) => report.byModel.find((m) => m.modelId === key);

/** 只读 ctx 探针，收集 S2/S3 的产出。 */
const probe = (over: Record<string, unknown> = {}) => {
  const hits: { scale: number; modelId?: string; flat?: number; weakness?: boolean }[] = [];
  const ctx = {
    time: 0, targets: [0], eliteTarget: false,
    attack: (_t: number, s: { scale: number; modelId?: string; flat?: number; weakness?: boolean }) => {
      hits.push(s); return 1;
    },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {}, loweredDef: () => false,
    hp: () => 100_000, atk: () => 1000, execute: () => {}, recover: () => {}, splash: () => [0],
    sp: 0, cost: 23, interval: 1.25, healEvents: false, cast: () => {}, heal: () => {},
    windowEnd: 6, selfAtk: 1000, selfMaxHp: 3000, selfDef: 400, inspire: () => {}, setDust: () => {},
    ...over,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, hits };
};

test('赤刃明霄陈：外援数据（炎户口、天赋、默认 S3、3 技能 × 3 配装）', () => {
  assert.equal(store.getOperator(id)!.name, '赤刃明霄陈');
  const kit = getOperatorKit(id)!;
  // 炎户口来自训练场棋子卡 bondIds，不是 <战斗中> 卫戍特质。
  assert.deepEqual(kit.bonds, ['yanShip']);
  assert.equal(kit.talents!.golden.atk, 0.13);
  assert.equal(kit.talents!.golden.attack_speed, 13);
  assert.deepEqual(kit.talents!.normal, kit.talents!.golden);
  assert.equal(run(3, 'normal').panel.atStart.aspd, 113);
  assert.equal(kit.defaultSkill, 3);
  assert.equal(kitVariants(id).length, 9);
  for (const v of kitVariants(id)) {
    const report = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario: scenario(), bucketSeconds: 0,
    });
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
  }
});

test('形意洞照：攻击力 +13% 进 atkPct 桶，攻速 +13，X 模组未阻挡再 +8', () => {
  const kit = kitMechanicsFor('chen3')({
    index: 1, stage: 3, moduleType: 'X',
    effects: { atk: 0.8 }, talents: { atk: 0.13, attack_speed: 13 },
  });
  const at = (blocking: boolean) => kit.traitModifiers!({
    state: 'golden', at: 0, alliesInRange: () => 0, stacks: () => 0, blocking,
  });
  assert.equal(at(false).find((m) => m.k === 'atkPct')?.v, 13);
  assert.equal(at(false).find((m) => m.k === 'aspd')?.v, 21);
  assert.equal(at(true).find((m) => m.k === 'aspd')?.v, 13, '阻挡时取消模组 +8');
});

test('弱点伤害：法术初始类型会按目标防御/法抗换成物理，并按换完的类型记账', () => {
  // res 90 时理论物理远高于法术 → 必须换成 physical。
  const report = run(1, 'golden', { target: { hp: 1e9, def: 0, res: 90 } });
  assert.ok(report.byType.physical > 0, `physical=${report.byType.physical}`);
  assert.ok(report.byType.physical > report.byType.arts);
});

test('S1 赤霄·奔夜：每次出手两段、各走弱点，且与常态普攻分流', () => {
  const report = run(1);
  const strike = model(report, 'chen3.s1.strike')!;
  assert.ok(strike, 'S1 主伤害来源');
  assert.equal(strike.hits % 2, 0, `hits=${strike.hits} 应为 2 的倍数`);
  assert.ok(strike.damage > 0);
  // 技能外仍有常态普攻，但两者 modelId 分开。
  assert.ok(model(report, 'chen3.attack'));
});

test('S1 加攻 +80% 每段高于 +65%', () => {
  const r4 = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: createKitBuild(id, 'normal', 1) }] },
    scenario: scenario(), bucketSeconds: 0,
  });
  const r7 = run(1);
  const a = model(r4, 'chen3.s1.strike')!;
  const b = model(r7, 'chen3.s1.strike')!;
  assert.ok(b.damage / b.hits > a.damage / a.hits);
});

test('S2 在末斩后仍锁住普攻，落地时才恢复', () => {
  const kit = kitMechanicsFor('chen3')({
    index: 2, stage: 3, moduleType: 'X',
    effects: { atk_scale: 4.3, 'chen3_s2[respawn_buff].atk': 2.6 },
    talents: { atk: 0.13, attack_speed: 13 },
  });
  const { ctx, hits } = probe();
  kit.start!(ctx);
  assert.equal(kit.canAttack!(true), false, '斩击阶段不普攻');
  for (let t = 0; t <= 3.6 + 1e-9; t += 0.4) { ctx.time = t; kit.update!(ctx, true, 0.4); }
  assert.equal(hits.length, 10, `十段斩击, got ${hits.length}`);
  assert.ok(hits.every((h) => h.scale === 4.3));
  assert.equal(kit.canAttack!(true), false, '末斩当帧不允许普攻');
  ctx.time = 4;
  kit.update!(ctx, true, 0.4);
  assert.equal(kit.canAttack!(true), true, '落地以后恢复普攻');
});

test('S2：后半段叠加 +260% 加攻，窗口 6 秒后回落', () => {
  const kit = kitMechanicsFor('chen3')({
    index: 2, stage: 3, moduleType: 'X',
    effects: { atk_scale: 4.3, 'chen3_s2[respawn_buff].atk': 2.6 },
    talents: { atk: 0.13, attack_speed: 13 },
  });
  const { ctx } = probe();
  kit.start!(ctx);
  for (let t = 0; t <= 3.6 + 1e-9; t += 0.4) { ctx.time = t; kit.update!(ctx, true, 0.4); }
  const atkPct = (t: number) => kit.traitModifiers!({
    state: 'golden', at: t, alliesInRange: () => 0, stacks: () => 0, blocking: false,
  }).filter((m) => m.k === 'atkPct').reduce((sum, m) => sum + m.v, 0);
  assert.equal(atkPct(0), 13, '斩击阶段只有天赋');
  assert.equal(atkPct(4.2), 13 + 260, '强化普攻窗口内叠加');
  assert.equal(atkPct(11), 13, '6 秒窗口结束后回落');
});

test('S2 单 Boss 的十段斩击、六秒落地强化和下一次开技使用同一条时间轴', () => {
  for (const [state, firstCast, cost, slashScale, attackBonus] of [
    ['normal', 13, 24, 3.9, 2.3], ['golden', 11, 23, 4.3, 2.6],
  ] as const) {
    for (const tickRate of [20, 30] as const) {
      const subject: TeamMember = { slotId: 's', role: 'subject', build: createKitBuild(id, state, 2) };
      const input = {
        team: { members: [subject] },
        scenario: { ...scenario({ hp: 1e9, def: 0, res: 0 }), phases: [{ kind: 'wave' as const, tickRate, duration: 60 }] },
        covenantMode: 'manual' as const, covenants: [],
      };
      const { main, events } = simulateBattle(input, subject);
      const report = calculate(input);
      assert.deepEqual(main.windows[0], { start: firstCast, end: firstCast + 10, castIndex: 0, complete: true });
      assert.equal(main.casts[1], firstCast + 10 + cost);
      const second = events.filter((hit) => hit.castIndex === 1);
      assert.equal(second.filter((hit) => hit.modelId === 'chen3.s2.slash').length, 10);
      assert.equal(second.find((hit) => hit.modelId === 'chen3.s2.respawn')?.t, firstCast + 14 + cost);
      const first = events.filter((hit) => hit.castIndex === 0);
      const slash = first.filter((hit) => hit.modelId === 'chen3.s2.slash');
      const respawn = first.filter((hit) => hit.modelId === 'chen3.s2.respawn');
      const baseAtk = report.panel.atStart.atk / 1.13;
      assert.equal(slash.length, 10);
      slash.forEach((hit, i) => {
        assert.ok(Math.abs(hit.t - (firstCast + i * 0.4)) < 1e-8);
        assert.ok(Math.abs(hit.amount - baseAtk * 1.13 * slashScale) < 1e-8);
      });
      assert.equal(respawn[0]?.t, firstCast + 4);
      assert.ok(respawn.length > 0);
      for (const hit of respawn) {
        assert.ok(hit.t < firstCast + 10);
        assert.ok(Math.abs(hit.amount - baseAtk * (1.13 + attackBonus)) < 1e-8);
      }
      assert.equal(first.length, slash.length + respawn.length);
      assert.equal(report.skillDamage?.byModel.find((m) => m.modelId === 'chen3.s2.respawn')?.hits, respawn.length);
      assert.ok(Math.abs((report.skillDamage?.damage ?? 0) - first.reduce((sum, hit) => sum + hit.amount, 0)) < 1e-8);
    }
  }
});

test('S3：单木桩每次出手 3 段，未填写剑气基值时按攻击力保底', () => {
  const report = run(3, 'golden', { target: { hp: 1e6, def: 0, res: 0 } });
  const strike = model(report, 'chen3.s3.strike')!;
  assert.ok(strike);
  assert.equal(strike.hits % 3, 0, `hits=${strike.hits} 应为 3 的倍数`);
  const projectile = model(report, 'chen3.s3.projectile');
  assert.ok(projectile, '未填写基值也必须有一次保底剑气');
  assert.ok(projectile!.damage > 0);
  assert.ok(report.warnings.every((w) => !w.includes('剑气')));
});

test('S3 逐段出手，关技取消剩余段，541 攻速跨入 5 帧循环', () => {
  const member: TeamMember = { slotId: 's', role: 'subject', build: createKitBuild(id, 'golden', 3, null) };
  for (const [speed, cycle, offsets] of [[145, 17, [8, 9, 10]], [540, 6, [3, 4, 5]], [541, 5, [2, 3, 4]]] as const) {
    const result = simulateBattle({
      team: { members: [member] },
      covenantMode: 'manual',
      scenario: { ...scenario(), phases: [{ kind: 'boss', tickRate: 20, duration: 40 }] },
      customBuffs: [{ id: 'aspd', kind: 'aspd', value: speed - 113, scope: { mode: 'all' } }],
    }, member);
    const { start, end } = result.main.windows[0]!;
    const strikes = result.events.filter(({ modelId, castIndex }) => modelId === 'chen3.s3.strike' && castIndex === 0);
    assert.equal(result.panel.inSkill?.aspd, speed);
    assert.equal(result.panel.inSkill?.intervalSource, 'profile');
    assert.equal(result.panel.inSkill?.intervalFrames, cycle);
    assert.deepEqual(strikes.slice(0, 6).map(({ t }) => Math.round((t - start) * 20)),
      [...offsets, ...offsets.map((offset) => offset + cycle)]);
    assert.ok(strikes.every(({ t }) => t < end));
    if (speed === 145) assert.equal(Math.round((strikes.at(-1)!.t - start) * 20), 400);
    if (speed === 540) {
      // F396 起手，F1 首扣，F401 到期先于协程恢复，末轮只发 F399 和 F400。
      assert.equal(Math.round((end - start) * 20), 401);
      assert.equal(strikes.length, 66 * 3 + 2);
      assert.deepEqual(strikes.slice(-4).map(({ t }) => Math.round((t - start) * 20)), [394, 395, 399, 400]);
    }
  }
});

test('S3 剑气：手填基值在普通和精锐档都每次开技能结算一次，独立于目标血量', () => {
  for (const state of ['normal', 'golden'] as const) {
    const report = run(3, state, { target: { hp: 1e9, def: 0, res: 25, weakness: 'arts' }, projectile: 120_000 });
    const projectile = model(report, 'chen3.s3.projectile')!;
    assert.equal(projectile.hits, report.battle!.skillCasts.length);
    assert.equal(projectile.damage / projectile.hits, 90_000);
    assert.ok(report.warnings.every((w) => !w.includes('剑气')));
  }
});

test('S3 剑气：低于攻击力保底时取 5.3/5.5 倍，负数/0/非有限值也按保底', () => {
  for (const [golden, projectile, expected] of [
    [false, -1, 5300], [false, 0, 5300], [false, Infinity, 5300],
    [true, 0, 5500], [false, 400_000, 300_000],
  ] as const) {
    const kit = kitMechanicsFor('chen3')({
      index: 3, stage: 3, moduleType: 'X', golden,
      effects: { chen3_projectile_damage: projectile },
    });
    const { ctx, hits } = probe();
    kit.afterCast!(ctx);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.flat, expected);
    assert.equal(hits[0]?.weakness, true);
  }
  const report = run(2, 'golden', { projectile: 200_000 });
  assert.equal(model(report, 'chen3.s3.projectile'), undefined);
});

test('X 模组固定攻击力只加一次', () => {
  const build = createKitBuild(id, 'golden', 3);
  const raw = store.getStatFrameLoosely(id, build.elite, build.level)!;
  const kit = getOperatorKit(id)!;
  const stage = kit.moduleStage;
  assert.ok(stage > 0);
  const report = run(3);
  assert.equal(report.panel!.frame.atk, raw.atk + (kit.modules[kit.defaultModule!]!.stages[stage - 1]!.atk ?? 0));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, calculate } from '../src/index.ts';
import type { CalculateInput, CovenantState, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { covenantUsesStacks } from '../src/data/store.ts';

const scenario: CalculateInput['scenario'] = {
  phases: [{ kind: 'boss', tickRate: 30, duration: 60 }],
  target: { def: 0, res: 0, hp: 1e9 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
};
const subject: TeamMember = {
  slotId: 'subject', role: 'subject', build: createKitBuild('char_180_amgoat', 'golden', 3),
};
const ally: TeamMember = {
  slotId: 'ally', role: 'support', build: createKitBuild('char_202_demkni', 'normal', 1),
};
const indom = (contributors: number): CovenantState[] =>
  [{ id: 'indomShip', stacks: 30, active: true, contributors }];
const knockout = [{ at: 0.5, kind: 'knockout' as const, slotId: 'ally' }];
const run = (opts: { contributors?: number; events?: typeof knockout; interval?: number } = {}) => {
  const battle = {
    ...(opts.events ? { events: opts.events } : {}),
    ...(opts.interval !== undefined ? { indomKnockoutInterval: opts.interval } : {}),
  };
  const states = opts.contributors ? indom(opts.contributors) : [];
  const r = simulateBattle({
    team: { members: [subject, ally] },
    scenario: { ...scenario, ...(Object.keys(battle).length ? { battle } : {}) },
    covenants: states, covenantMode: 'manual',
  }, subject);
  return r.main.windows[0]?.start;
};

test('不屈层数纳入可结算盟约，UI/engine 不再清零', () => {
  assert.equal(covenantUsesStacks('indomShip'), true);
});

test('斥罪卫戍特质：叙拉古 + 不屈 合算，每 3 层 +1%（普通）/+2%（精锐）', () => {
  const traitAtk = (states: CovenantState[], state: 'normal' | 'golden' = 'normal') => {
    const subject: TeamMember = {
      slotId: 'judge', role: 'subject', build: createKitBuild('char_4065_judge', state, 1),
    };
    const r = calculate({
      team: { members: [subject] }, scenario,
      covenants: states, covenantMode: 'manual', bucketSeconds: 0,
    });
    return r.panel.atStart.modifiers
      .filter((mod) => mod.k === 'atkPct' && mod.src === 'trait:judge')
      .reduce((acc, mod) => acc + mod.v, 0);
  };
  const cov = (id: string, stacks: number): CovenantState =>
    ({ id, stacks, active: true, contributors: 2 });
  // 2 + 1 = 3 层跨盟约凑整，普通 +1%。
  assert.equal(traitAtk([cov('siracusaShip', 2), cov('indomShip', 1)]), 1);
  // 精锐同层 +2%。
  assert.equal(traitAtk([cov('siracusaShip', 2), cov('indomShip', 1)], 'golden'), 2);
  // 不满 3 层不生效。
  assert.equal(traitAtk([cov('indomShip', 2)]), 0);
  // 6 层两档。
  assert.equal(traitAtk([cov('siracusaShip', 3), cov('indomShip', 3)], 'golden'), 4);
  // 未激活的盟约层数不计入（管线 stackAttack 只累加 active）。
  assert.equal(traitAtk([{ id: 'indomShip', stacks: 6, active: false, contributors: 0 }]), 0);
});

test('敏感：不屈层数经 battle 管线进入斥罪特质', () => {
  const judgeSubject: TeamMember = {
    slotId: 'judge', role: 'subject', build: createKitBuild('char_4065_judge', 'normal', 1),
  };
  const traitAtk = (stacks: number) => {
    const r = calculate({
      team: { members: [judgeSubject] },
      scenario,
      covenants: [{ id: 'indomShip', stacks, active: true, contributors: 2 }],
      covenantMode: 'manual', bucketSeconds: 0,
    });
    return r.panel.atStart.modifiers
      .filter((mod) => mod.k === 'atkPct' && mod.src === 'trait:judge')
      .reduce((acc, mod) => acc + mod.v, 0);
  };
  assert.equal(traitAtk(2), 0, '不满 3 层不生效');
  assert.equal(traitAtk(3), 1, '3 层 +1%');
  assert.equal(traitAtk(6), 2, '6 层 +2%');
});

test('不屈 2 人档 warning 的再部署概率封顶 100%', () => {
  const r = calculate({
    team: { members: [subject] },
    scenario,
    covenants: [{ id: 'indomShip', stacks: 250, active: true, contributors: 2 }],
    covenantMode: 'manual', bucketSeconds: 0,
  });
  assert.ok(r.warnings.some((w) => w.includes('不屈 2 人档') && w.includes('100%')),
    `warning 应封顶 100%：${r.warnings.filter((w) => w.includes('不屈')).join(' | ')}`);
});

test('不屈 2 人档不回技力；3 人档显式 knockout 给全队 +5 SP', () => {
  const base = run()!;
  assert.equal(base, 29);
  assert.equal(run({ contributors: 2, events: knockout }), base, '2 人档不触发');
  const withThree = run({ contributors: 3, events: knockout });
  assert.ok(withThree !== undefined && withThree <= base - 5 + 1e-6, `3 人档应早约 5s，实际 ${withThree}`);
});

test('地面击倒间隔默认关闭；开启后周期回 5 SP，且只在 3 人档生效', () => {
  const base = run()!;
  assert.equal(run({ contributors: 3 }), base, '默认 0 不生效');
  assert.equal(run({ contributors: 2, interval: 5 }), base, '2 人档不生效');
  const periodic = run({ contributors: 3, interval: 5 });
  assert.ok(periodic !== undefined && periodic < base, `周期脉冲应提前开技，实际 ${periodic}`);
});

test('场景已有显式 knockout 时，击倒间隔参数不重复叠加', () => {
  const explicit = run({ contributors: 3, events: knockout });
  const both = run({ contributors: 3, events: knockout, interval: 5 });
  assert.equal(both, explicit);
});

test('自动模式的不屈提示使用实际参战成员和层数', () => {
  const members = [subject, ally].map(m => ({ ...m, covenantIds: ['indomShip'] }));
  const report = calculate({ team: { members }, scenario, covenants: indom(3), covenantMode: 'auto' });
  assert.ok(report.warnings.some(w => w.includes('不屈 2 人档') && w.includes('30%')));
  assert.ok(!report.warnings.some(w => w.includes('不屈 3 人档')));
});

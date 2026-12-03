/**
 * 引擎性能基准。
 *
 * 度量：单次 calculate() 的墙钟耗时（Node 24，Windows，单线程）。
 * 关注「8 干员 × 60 秒」这类交互场景是否够实时。
 *
 * 运行：node scripts/bench.mjs
 */
import { calculate, DEFAULT_FORMULA, DEFAULT_ROUNDING, emptySkillScheme } from '../src/index.ts';
import { allOperators, getStatFrameLoosely } from '../src/data/store.ts';

const OP_SBELL2 = 'char_1046_sbell2';

const t0 = performance.now();
const roster = allOperators();
const buildCostMs = performance.now() - t0;

// 选 8 个「有面板」的干员，优先放圣聆初雪
const usable = roster.filter(
  (o) => getStatFrameLoosely(o.id, 2, 60),
);
const picked = [
  ...usable.filter((o) => o.id === OP_SBELL2),
  ...usable.filter((o) => o.id !== OP_SBELL2).slice(0, 7),
];
if (picked.length < 8) throw new Error('可用干员不足 8 个: ' + picked.length);

const mkBuild = (o, golden = false) => ({
  operatorId: o.id,
  state: golden ? 'golden' : 'normal',
  level: golden ? 60 : 1,
  elite: 2,
  moduleStage: golden ? 1 : 0,
  modules: [],
  potential: 0,
  equipment: [],
  skillScheme: emptySkillScheme(),
});

const team = (members) => ({ members });
const solo = (o) => team([{ slotId: 'subject', build: mkBuild(o), role: 'subject' }]);
const eight = (subject) => ({
  members: picked.map((o) => ({
    slotId: o.id === subject.id ? 'subject' : `m_${o.id}`,
    build: mkBuild(o),
    role: o.id === subject.id ? 'subject' : 'support',
  })),
});

const scn = (d) => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: d }],
  target: { def: 300, res: 30, hp: 1e9 },
  rounding: DEFAULT_ROUNDING,
  formula: DEFAULT_FORMULA,
});

const bench = (label, fn, iters = 200) => {
  // 预热
  for (let i = 0; i < 20; i++) fn();
  const times = [];
  for (let i = 0; i < iters; i++) {
    const s = performance.now();
    fn();
    times.push(performance.now() - s);
  }
  times.sort((a, b) => a - b);
  const min = times[0];
  const p50 = times[Math.floor(iters * 0.5)];
  const p95 = times[Math.floor(iters * 0.95)];
  console.log(
    label.padEnd(42) +
    'min ' + min.toFixed(3).padStart(8) + 'ms' +
    '  p50 ' + p50.toFixed(3).padStart(8) + 'ms' +
    '  p95 ' + p95.toFixed(3).padStart(8) + 'ms',
  );
  return p50;
};

const first = picked[0];

console.log(`干员池 ${roster.length} 人，可用 ${usable.length} 人；数据加载 ${buildCostMs.toFixed(1)}ms\n`);

bench('A 单人 / 60s / 普通攻击', () =>
  calculate({ team: solo(first), scenario: scn(60), bucketSeconds: 5 }));

bench('B 单人 / 60s / 圣聆初雪 S3', () =>
  calculate({ team: solo(picked[0]), scenario: scn(60), activeSkill: 'sbell2.s3.r4', bucketSeconds: 5 }));

bench('C 8人队 / 60s / 主题=首位', () =>
  calculate({ team: eight(first), scenario: scn(60), bucketSeconds: 5 }));

bench('D 8人队 / 60s / 8人各算一次', () => {
  for (const o of picked) {
    calculate({
      team: eight(o), scenario: scn(60),
      activeSkill: o.id === OP_SBELL2 ? 'sbell2.s3.r4' : undefined,
      bucketSeconds: 5,
    });
  }
}, 100);

bench('E 单人 / 530s / 9回合标准模拟', () =>
  calculate({ team: solo(first), scenario: scn(530), bucketSeconds: 5 }), 100);

bench('F 8人队 / 530s / 8人各算一次', () => {
  for (const o of picked) {
    calculate({
      team: eight(o), scenario: scn(530),
      activeSkill: o.id === OP_SBELL2 ? 'sbell2.s3.r4' : undefined,
      bucketSeconds: 5,
    });
  }
}, 50);

console.log('\n--- 单次调用内部的量 ---');
const r = calculate({ team: eight(picked[0]), scenario: scn(530), activeSkill: 'sbell2.s3.r4', bucketSeconds: 5 });
console.log('命中数        ' + r.overall.hits);
console.log('series 桶数   ' + (r.series?.length ?? 0));
console.log('winning       ' + r.metrics.activeDps.toFixed(1) + ' / steady ' + r.metrics.steadyDps.toFixed(1));
console.log('warnings      ' + r.warnings.length);

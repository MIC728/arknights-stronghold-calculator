/**
 * 圣聆初雪 —— 度量口径对照。
 *
 * 目的：证明「DPS 随观测窗口变化」是一个口径混用问题，不是精度问题。
 *   activeDps / steadyDps  → 与窗口无关
 *   battleDps              → 随窗口变化（这正是旧 overall.sustained 的语义）
 *
 * 运行：node scripts/metrics-sbell2.mjs
 */
import { calculate } from '../src/index.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/domain/scenario.ts';
import { emptySkillScheme } from '../src/domain/build.ts';

const OP = 'char_1046_sbell2';

const build = (state) => ({
  operatorId: OP,
  state,
  level: state === 'golden' ? 60 : 1,
  elite: 2,
  moduleStage: state === 'golden' ? 1 : 0,
  modules: [],
  potential: 0,
  equipment: [],
  skillScheme: emptySkillScheme(),
});

const run = (skill, state, duration) =>
  calculate({
    team: { members: [{ slotId: 'subject', build: build(state), role: 'subject' }] },
    scenario: {
      phases: [{ kind: 'wave', tickRate: 30, duration }],
      target: { def: 0, res: 0, hp: 1e9 },
      rounding: DEFAULT_ROUNDING,
      formula: DEFAULT_FORMULA,
    },
    activeSkill: skill,
    bucketSeconds: 0,
  });

const pad = (v, n = 8, d = 1) => String(v.toFixed(d)).padStart(n);

const CASES = [
  ['S2 R4 (普通/无限)', 'sbell2.s2.r4', 'normal'],
  ['S2 R7 (精锐/无限)', 'sbell2.s2.r7', 'golden'],
  ['S3 R4 (普通/周期)', 'sbell2.s3.r4', 'normal'],
  ['S3 R7 (精锐/周期)', 'sbell2.s3.r7', 'golden'],
];

console.log('\n=== 1. 同一配置，不同观测窗口（30fps 单相位）===');
console.log('技能                窗口   activeDps   steadyDps    battleDps   period  cov');
for (const [label, skill, state] of CASES) {
  for (const d of [200, 400, 800]) {
    const m = run(skill, state, d).metrics;
    const period = Number.isFinite(m.period) ? m.period.toFixed(0) : 'inf';
    console.log(
      label.padEnd(18) + String(d).padStart(5) +
      pad(m.activeDps) + pad(m.steadyDps) + pad(m.battleDps) +
      period.padStart(8) + pad(m.coverage * 100, 6, 1) + '%',
    );
  }
  console.log('');
}

console.log('=== 2. 稳态值的窗口不变性（相对差）===');
for (const [label, skill, state] of CASES) {
  const vals = [200, 400, 800].map((d) => run(skill, state, d).metrics);
  const steady = vals.map((v) => v.steadyDps);
  const active = vals.map((v) => v.activeDps);
  const spread = (xs) => (Math.max(...xs) - Math.min(...xs)) / Math.max(...xs);
  console.log(
    label.padEnd(18) +
    'steady 漂移 ' + (spread(steady) * 100).toFixed(6) + '%   ' +
    'active 漂移 ' + (spread(active) * 100).toFixed(6) + '%',
  );
}

console.log('\n=== 3. 旧口径的错误示范 ===');
const s2 = run('sbell2.s2.r4', 'normal', 248);
console.log(
  'S2 R4 取 248 秒窗口：steadyDps=' + s2.metrics.steadyDps.toFixed(1) +
  '  而 overall.sustained=' + s2.overall.sustained.toFixed(1) +
  '（差 ' + (((s2.overall.sustained - s2.metrics.steadyDps) / s2.metrics.steadyDps) * 100).toFixed(2) + '%）',
);

/**
 * 端到端演示：真实数据里的鼓舞链路。
 * 运行： node scripts/demo.mjs
 */
import { calculate, store, phasesFromRounds, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';

const build = (operatorId, extra = {}) => ({
  operatorId,
  state: 'normal',
  level: 60,
  elite: 2,
  modules: [],
  potential: 0,
  equipment: [],
  skillScheme: { mode: 'auto', rules: [] },
  ...extra,
});

// 相位来自 PRTS 回合时长表（标准模拟 9 回合，第 9 回合为领袖轮 20 帧）
// 目标 DEF/RES 为示例参数，不是某个敌人的真实面板
const scenario = {
  phases: phasesFromRounds(),
  target: { def: 400, res: 30, elementRes: 0, hp: 500000, hpRatioBasis: 'local', size: 'boss' },
  rounding: DEFAULT_ROUNDING,
  formula: DEFAULT_FORMULA,
};

const byName = (n) => store.allOperators().find((o) => o.name === n);
const subjectOp = byName('魔王') ?? store.allOperators()[0];
const supportOp = byName('浊心斯卡蒂');
if (!subjectOp) throw new Error('没有干员数据');

// 鼓舞数值来自数据表（魔王 S2 100% / 浊心斯卡蒂 S2 60%），无需手写
const supportName = supportOp ? `${supportOp.name}（S2 · 60% 攻击力鼓舞）` : '无';

const covenants = [
  { id: 'preciShip', stacks: 200, active: true, contributors: 2 },
  { id: 'skillfulShip', stacks: 60, active: true, contributors: 2 },
  { id: 'arcaneShip', stacks: 120, active: true, contributors: 2 },
  { id: 'steadShip', stacks: 40, active: true, contributors: 3 },
];

const equipment = [
  { source: 'slot', itemId: 'gear_维式重锤', grade: 2 },
  { source: 'slot', itemId: 'gear_加速维式重锤', grade: 2 },
];

const members = [
  { slotId: 'subject', build: build(subjectOp.id, { equipment }), role: 'subject' },
];
if (supportOp) {
  members.push({ slotId: 'm1', build: build(supportOp.id), role: 'support' });
}

const r = calculate({ team: { members }, scenario, covenants, goldenCount: 2 });

const pad = (s, n) => String(s).padEnd(n);
const num = (x) => x.toLocaleString('en-US', { maximumFractionDigits: 1 });

console.log(`\n=== ${r.operator.name} (${r.operator.id}) ===`);
console.log(`支援: ${supportName}`);
console.log(`场景 ${scenario.phases.map((p) => `${p.kind}${p.duration}s@${p.tickRate}fps`).join(' + ')}`);
console.log(`目标 DEF=${scenario.target.def} RES=${scenario.target.res}` +
  (r.target
    ? `  → 结算后 DEF=${num(r.target.def)} RES=${num(r.target.res)}` +
      ` 脆弱(物/法/真/元)=${['physical', 'arts', 'true', 'element']
        .map((k) => r.target.fragility[k] + '%').join('/')}` +
      (r.target.flags.length ? ` 状态=${r.target.flags.join(',')}` : '')
    : ''));
console.log(`盟约 ${covenants.map((c) => `${c.id}×${c.stacks}`).join(', ')}\n`);

console.log(pad('相位', 8), pad('持续', 8), pad('命中', 8), pad('总伤害', 16), pad('持续DPS', 14), '峰值DPS');
for (const key of ['wave', 'boss']) {
  const p = r.phases[key];
  console.log(
    pad(key, 8), pad(`${p.duration}s`, 8), pad(p.hits, 8),
    pad(num(p.totalDamage), 16), pad(num(p.sustained), 14), num(p.peakBurst),
  );
}
console.log(pad('合计', 8), pad(`${r.overall.duration}s`, 8), pad(r.overall.hits, 8),
  pad(num(r.overall.totalDamage), 16), pad(num(r.overall.sustained), 14), '');

console.log('\n按伤害类型:');
for (const [k, v] of Object.entries(r.byType)) if (v > 0) console.log(`  ${pad(k, 10)} ${num(v)}`);

console.log('\n按模型拆账:');
for (const m of r.byModel) console.log(`  ${pad(m.modelId, 34)} ${pad(m.hits + ' 次', 10)} ${num(m.damage)}`);

if (r.warnings.length) {
  console.log('\n警告:');
  for (const w of r.warnings) console.log('  - ' + w);
}

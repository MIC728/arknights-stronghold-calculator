/**
 * S3 口径对账：把「攻击力来源 / 攻速量化 / DPS 定义」三项拆开比。
 * 运行： node scripts/reconcile-s3.mjs
 */
import { calculate, store, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';

const OP = 'char_1046_sbell2';
const SID = 'sbell2.s3.r7';
const sk = store.getSkill(SID);
const frame = store.getStatFrameLoosely(OP, 2, 60);

const build = {
  operatorId: OP, state: 'golden', level: 60, elite: 2,
  modules: [], potential: 0, equipment: [], skillScheme: { mode: 'auto', rules: [] },
};

const scen = (res) => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: 200 }],
  target: { def: 0, res, elementRes: 0, hp: 1e9, hpRatioBasis: 'local' },
  rounding: DEFAULT_ROUNDING, formula: DEFAULT_FORMULA,
});

const num = (x, d = 1) => x.toLocaleString('en-US', { maximumFractionDigits: d });
const pad = (s, n) => String(s).padEnd(n);

// ---- 三种攻击力来源
const atkBase = frame.atk;                 // E2 Lv60 面板
const atkMode = atkBase * 1.1;             // 卫戍：信赖强制 0% + 模拟加成 +10%
const atkTb = atkBase + 80;                // 常规：满信赖 +80，无模式加成

console.log(`\n=== S3 群山俯首 · Rank7 · E2 Lv60 ===\n`);
console.log(`${pad('量', 26)}${pad('数值', 14)}说明`);
console.log(`${pad('面板攻击力', 26)}${pad(num(atkBase, 2), 14)}operator-stats 关键帧插值`);
console.log(`${pad('卫戍口径攻击力', 26)}${pad(num(atkMode, 2), 14)}信赖=0 · 模拟加成+10%`);
console.log(`${pad('常规口径攻击力(对方用)', 26)}${pad(num(atkTb, 2), 14)}满信赖+80 · 无模式加成`);
console.log(`${pad('差', 26)}${pad(num(atkTb - atkMode, 2), 14)}${num((atkTb / atkMode - 1) * 100, 3)}%`);

// ---- 攻速换算：连续 vs 帧量化
const intervalCont = 2 / (1 + sk.aspd / 100);
const intervalQuant = Math.round(intervalCont * 30) / 30;

console.log(`\n攻速 ${100} → ${100 + sk.aspd}`);
console.log(`  连续间隔 = 2 / 1.3 = ${intervalCont.toFixed(5)}s`);
console.log(`  帧量化(30fps, round) = ${Math.round(intervalCont * 30)} 帧 = ${intervalQuant.toFixed(5)}s`);
console.log(`  差 ${num((intervalQuant / intervalCont - 1) * 100, 2)}%`);

// ---- 帧取整方向：PRTS 未记载，三种都算出来
console.log(`\n【帧取整方向 —— 已由实测校准为 round（8帧/5帧）】`);
const frames = intervalCont * 30;
console.log(`  连续帧数 = 2/(1+30/100)*30 = ${frames.toFixed(4)} 帧`);
console.log(`${pad('取整策略', 12)}${pad('帧数', 8)}${pad('间隔(s)', 12)}${pad('每击', 12)}技能期间DPS`);
for (const mode of ['floor', 'round', 'ceil']) {
  const f = mode === 'ceil' ? Math.ceil(frames - 1e-9)
    : mode === 'floor' ? Math.floor(frames + 1e-9)
      : Math.round(frames);
  const iv = f / 30;
  // 用引擎跑一次 RES=0 拿每击伤害
  const rr = calculate({
    team: { members: [{ slotId: 'subject', build, role: 'subject' }] },
    scenario: scen(0),
    activeSkill: SID,
    bucketSeconds: 0,
  });
  const perHit = rr.overall.hits > 0 ? rr.overall.totalDamage / rr.overall.hits : 0;
  console.log(
    pad(mode, 12) + pad(String(f), 8) + pad(iv.toFixed(5), 12) +
    pad(num(perHit, 2), 12) + num(perHit / iv, 0),
  );
}

// ---- 逐法抗对账
console.log(`\n${pad('法抗', 6)}${pad('引擎每击', 14)}${pad('帧量化DPS', 14)}${pad('连续DPS', 14)}${pad('对方(2033系)', 14)}差`);
const theirZero = (atkTb * 1.7 * 2.1) / intervalCont;
for (const res of [0, 10, 20, 30, 40, 50, 60]) {
  const r = calculate({
    team: { members: [{ slotId: 'subject', build, role: 'subject' }] },
    scenario: scen(res),
    activeSkill: SID,
    bucketSeconds: 0,
  });
  const perHit = r.overall.hits > 0 ? r.overall.totalDamage / r.overall.hits : 0;
  const dpsQ = perHit / intervalQuant;
  const dpsC = perHit / intervalCont;
  const resFactor = 1 - Math.max(0, res - 10) / 100;
  const theirs = theirZero * resFactor;
  console.log(
    pad(String(res), 6) + pad(num(perHit, 2), 14) + pad(num(dpsQ, 0), 14) +
    pad(num(dpsC, 0), 14) + pad(num(theirs, 0), 14) +
    `${num(((dpsQ / theirs) - 1) * 100, 1)}%`,
  );
}

// ---- 技能窗口内实测 DPS（第三种定义）
const r0 = calculate({
  team: { members: [{ slotId: 'subject', build, role: 'subject' }] },
  scenario: scen(0), activeSkill: SID, bucketSeconds: 0,
});
const inWin = (() => {
  // 只取第一个完整 35s 窗口（18→53s）
  return null;
})();
void inWin;
console.log(`\n技能窗口内实测(首个完整窗口) 需要按 hits 统计，见 timeline 脚本。`);
console.log(`本次运行总伤害 ${num(r0.overall.totalDamage)} / 命中 ${r0.overall.hits}`);

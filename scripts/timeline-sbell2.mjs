/** 圣聆初雪在 30 fps、裸木桩下的实际逐帧技能报告。 */
import { calculate, createKitBuild, store, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';

const operatorId = 'char_1046_sbell2';
const scenario = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 300 }],
  target: { def: 0, res: 0, hp: Infinity },
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
};
const format = (value) => Number.isFinite(value) ? value.toFixed(2) : '∞';

for (const skill of store.skillsForOperator(operatorId)) {
  const build = createKitBuild(operatorId, skill.rank === 7 ? 'golden' : 'normal');
  const report = calculate({
    team: { members: [{ slotId: 'subject', role: 'subject', build }] },
    scenario, activeSkill: skill.id, bucketSeconds: 0,
  });
  const { skillDamage, battle, metrics } = report;
  const sample = skillDamage && skillDamage.end > skillDamage.start
    ? format(skillDamage.damage / (skillDamage.end - skillDamage.start))
    : '—';
  console.log(`${skill.name} · Rank ${skill.rank} · 技能窗口 DPS ${sample} · 稳态 DPS ${format(metrics.steadyDps)}`);
  console.log(`  施放时刻 ${battle.skillCasts.map(format).join('、')} 秒 · 命中 ${report.overall.hits} 次`);
  if (skillDamage) {
    console.log(`  样本 ${format(skillDamage.start)}–${format(skillDamage.end)} 秒 · 总伤 ${format(skillDamage.damage)}`);
    for (const source of skillDamage.byModel) {
      console.log(`    ${source.modelId} · ${source.hits} 次 · ${format(source.damage)} 伤害`);
    }
  }
}

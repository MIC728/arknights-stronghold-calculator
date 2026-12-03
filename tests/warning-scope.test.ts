import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTeam } from '../src/engine/evaluate.ts';
import { createKitBuild } from '../src/data/kits.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/domain/scenario.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 30 }],
  target: { hp: 1e9, def: 0, res: 0 },
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  // 不给莱塔尼亚盟约却设置 6 人攻速 → 产生一条「全局」警告。
  battle: { resetEachPhase: false, lethania6Aspd: 100 },
};

test('警告按干员分开：只保留自身相关 + 全局，不含他人专属', () => {
  const members: TeamMember[] = [
    { slotId: 'w', role: 'subject', build: createKitBuild('char_113_cqbw', 'golden', 2) },
    { slotId: 'eyja', role: 'support', build: createKitBuild('char_180_amgoat', 'golden', 3) },
  ];
  const reports = calculateTeam({ team: { members }, scenario, bucketSeconds: 0 });
  const w = reports.get('w')!;
  const eyja = reports.get('eyja')!;

  // W 的粗模 / 待建模警告只挂在 W 身上。
  assert.ok(w.warnings.some((x) => x.includes('粗模') || x.includes('待建模')));
  assert.ok(!eyja.warnings.some((x) => x.includes('粗模') || x.includes('待建模')),
    `艾雅法拉不该看到 W 的专属警告：${eyja.warnings.join(' | ')}`);

  // 全局警告两人都保留。
  const global = '莱塔尼亚 6 人攻速未生效';
  assert.ok(w.warnings.some((x) => x.includes(global)), `W 应保留全局警告：${w.warnings.join(' | ')}`);
  assert.ok(eyja.warnings.some((x) => x.includes(global)), `艾雅法拉应保留全局警告：${eyja.warnings.join(' | ')}`);
});

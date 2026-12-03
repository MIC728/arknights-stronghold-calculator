import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 350, res: 35 },
};

const eye = { slotId: 'e', role: 'subject' as const, build: createKitBuild('char_180_amgoat', 'golden', 3) };
const bard = { slotId: 'b', role: 'support' as const, build: createKitBuild('char_4134_cetsyr', 'golden', 2) };

test('魔王 S2 鼓舞：按技能窗口记录，并计入主体 DPS', () => {
  const withBard = calculate({ team: { members: [eye, bard] }, scenario, covenants: [], bucketSeconds: 0 });
  const solo = calculate({ team: { members: [eye] }, scenario, covenants: [], bucketSeconds: 0 });
  const support = withBard.battle?.support ?? [];
  assert.ok(support.length > 0, '缺少支援窗口');
  assert.ok(support.every((b) => b.src === 'skill:魔王' && b.k === 'atkFinalAdd'));
  assert.ok(support.every((b) => b.end > b.start));
  assert.ok(support.some((b) => Math.abs(b.start - 25) < 2), `首个窗口起点 ${support[0]?.start}`);
  assert.ok(withBard.metrics.battleDps > solo.metrics.battleDps * 1.1);
});

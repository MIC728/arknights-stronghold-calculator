import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROUND_DURATIONS, phasesFromRounds, hpForRatio, hpRatioPercent, hasHpAmbiguity,
} from '../src/domain/scenario.ts';
import { buildTargetTimeline, baseTargetState } from '../src/engine/target.ts';
import { allTargetPresets, getTargetPreset, toTargetProfile, requireTargetProfile } from '../src/data/store.ts';

test('回合时长表：9 回合，第 9 回合为领袖轮', () => {
  assert.equal(ROUND_DURATIONS.length, 9);
  assert.deepEqual([...ROUND_DURATIONS], [45, 45, 55, 55, 55, 70, 85, 85, 120]);
});

test('phasesFromRounds：最后一相是 boss，且用 20 帧', () => {
  const p = phasesFromRounds();
  assert.equal(p.length, 9);
  assert.equal(p[8]!.kind, 'boss');
  assert.equal(p[8]!.tickRate, 20);
  assert.equal(p[8]!.duration, 120);
  for (let i = 0; i < 8; i++) {
    assert.equal(p[i]!.kind, 'wave');
    assert.equal(p[i]!.tickRate, 30);
  }
  assert.equal(p.reduce((a, x) => a + x.duration, 0), 45 + 45 + 55 + 55 + 55 + 70 + 85 + 85 + 120);
});

test('phasesFromRounds 支持超时追加与截断', () => {
  const short = phasesFromRounds(3);
  assert.equal(short.length, 3);
  assert.equal(short[2]!.kind, 'boss');
  const long = phasesFromRounds(9, { bossExtraSeconds: 30 });
  assert.equal(long[8]!.duration, 150);
});

test('血量口径：默认按本地血量', () => {
  const t = { def: 0, res: 0, hp: 1000, hpPooled: 5000 };
  assert.equal(hpForRatio(t), 1000);
  assert.equal(hasHpAmbiguity(t), true);
});

test('血量口径：可显式切到全队血量', () => {
  const t = { def: 0, res: 0, hp: 1000, hpPooled: 5000, hpRatioBasis: 'pooled' as const };
  assert.equal(hpForRatio(t), 5000);
});

test('hpPooled 缺省时视为单人，不产生估算告警', () => {
  const t = { def: 0, res: 0, hp: 1000 };
  assert.equal(hpForRatio(t), 1000);
  assert.equal(hasHpAmbiguity(t), false);
});

test('hpRatioPercent 按基准血量折算', () => {
  const t = { def: 0, res: 0, hp: 1000, hpPooled: 4000 };
  assert.equal(hpRatioPercent(t, 500), 50);
  assert.equal(hpRatioPercent({ ...t, hpRatioBasis: 'pooled' as const }, 1000), 25);
});

test('TargetState 暴露血量视图', () => {
  const s = baseTargetState({ def: 0, res: 0, hp: 800, hpPooled: 3200 });
  assert.equal(s.hp.local, 800);
  assert.equal(s.hp.pooled, 3200);
  assert.equal(s.hp.ratioBasis, 'local');
  assert.equal(s.hp.ratioBase, 800);
  assert.equal(s.hp.ambiguous, true);
});

test('单目标血量时不标记 ambiguous', () => {
  const s = buildTargetTimeline({ def: 10, res: 5, hp: 500 }, []).at(0);
  assert.equal(s.hp.ambiguous, false);
  assert.equal(s.hp.pooled, 500);
});

test('木桩预设可读取并转成 TargetProfile', () => {
  const presets = allTargetPresets();
  assert.ok(presets.length >= 2);
  const bare = getTargetPreset('dummy.bare');
  assert.ok(bare);
  const profile = toTargetProfile(bare!);
  assert.equal(profile.def, 0);
  assert.equal(profile.res, 0);
  assert.equal(profile.presetId, 'dummy.bare');
  // 未知预设必须抛错，不能静默用错靶子
  assert.throws(() => requireTargetProfile('dummy.nope'));
});

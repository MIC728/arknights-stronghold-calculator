import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bosses, modesForBoss } from '../src/api/engine.ts';
import { defaultScenarioSettings, loadBossPreference, loadLastBossId, storeBossPreference, withBossPreference } from '../src/lineup.ts';

const memory = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
    clear: () => { memory.clear(); },
  } satisfies Storage,
});

test('自定义木桩作为显式偏好持久化，且保留全局难度', () => {
  memory.clear();
  storeBossPreference({ bossId: 'boss_1', modeId: 'mode_multi_abyss', players: 4 });
  assert.equal(loadLastBossId(), 'boss_1');
  assert.deepEqual(loadBossPreference(), { modeId: 'mode_multi_abyss', players: 4 });

  storeBossPreference(undefined);
  assert.equal(loadLastBossId(), null);
  assert.deepEqual(loadBossPreference(), { modeId: 'mode_multi_abyss', players: 4 });
});

test('旧版 null 也按自定义木桩恢复；没有记录时才返回 undefined', () => {
  memory.clear();
  assert.equal(loadLastBossId(), undefined);
  memory.set('weishu.next.boss', 'null');
  assert.equal(loadLastBossId(), null);
});

test('载入方案时全局 Boss 偏好优先，未记录时回退自定义木桩', () => {
  const [preferred, planBoss] = bosses;
  const preferredMode = modesForBoss(preferred!.id)[0]!;
  const planMode = modesForBoss(planBoss!.id)[0]!;
  const planSettings = {
    ...defaultScenarioSettings(),
    boss: { bossId: planBoss!.id, modeId: planMode.id, players: 4 },
  };

  memory.clear();
  assert.equal(withBossPreference(planSettings).boss, undefined);

  storeBossPreference(undefined);
  assert.equal(withBossPreference(planSettings).boss, undefined);

  storeBossPreference({ bossId: preferred!.id, modeId: preferredMode.id, players: 4 });
  assert.equal(withBossPreference(planSettings).boss?.bossId, preferred!.id);
});

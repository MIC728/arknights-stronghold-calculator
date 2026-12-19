import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getPotential } from '../src/data/store.ts';

/**
 * 潜能天赋覆盖的销账表。
 *
 * 不是所有潜能差异都必须进 DPS：
 * - 生存/治疗/回血类只影响站场或治疗，不改变当前输出模型；
 * - 这里必须显式列出，不能静默漏掉。
 *
 * 其余差异 key 必须能在对应干员模型（或共享雪地结算）源码中找到消费点。
 */
const IGNORED = new Set([
  'etlchi:damage_resistance', // 濒死自救仅影响生存。
  'etlchi:etlchi_t_2[heal].hp_ratio',
  'brigid:prob', // 物理闪避仅影响生存。
  'clemnt:damage_resistance_normal',
  'clemnt:damage_resistance_seamonster',
  'tocka:heal_scale',
  'svash2:hp_recovery_per_sec_by_max_hp_ratio',
  'quercu:damage_resistance',
  'ghost:max_hp',
  'ghost:hp_recovery_per_sec_by_max_hp_ratio',
  'blaze2:hp_recovery_per_sec_by_max_hp_ratio',
  'cetsyr:damage_resistance',
  'chen3:heal_atk_scale_min',
  'chen3:heal_atk_scale_max',
  'sbell2:talent_magic_scale', // 天赋黑板值属于入雪 NORMAL 段；模型只保留 S2 周期段（20%/s）。
  'vvana:damage_resistance_pm', // 烛火的承伤减免，当前模型仅使用输出加成。
]);

const read = (path: string): string => readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
const json = (path: string): Record<string, any> =>
  JSON.parse(read(path)) as Record<string, any>;

test('所有干员的潜能 5 天赋差异都有消费点或显式销账', () => {
  const potentials = json('src/data/json/potentials.json').operators as Record<string, any>;
  const kitOperators = json('src/data/json/operator-kits.json').operators as Record<string, any>;
  const missing: string[] = [];

  for (const [operatorId, entry] of Object.entries(potentials)) {
    const talents = entry.talents as Record<string, readonly { values: Record<string, number> }[]> | undefined;
    if (!talents) continue;
    const short = operatorId.split('_').at(-1)!;
    const modelPath = `src/attack/builtin/operators/${short}.ts`;
    let source = '';
    try {
      source = read(modelPath);
    } catch {
      // 走通用模型的干员没有独立文件；它的天赋差异不可能被独立模型消费。
      if (Object.keys(talents).length) {
        // 只有存在可消费 key 时才需要报错；这里保留 key 由下方判定。
      }
    }
    // 圣聆初雪的雪地 DoT 在共享 battle 引擎里结算。
    const shared = short === 'sbell2' ? read('src/engine/battle.ts') : '';
    const haystack = `${source}\n${shared}`;
    const changed = new Set<string>();
    for (const state of ['normal', 'golden'] as const) {
      const levels = talents[state];
      if (!levels || levels.length < 2) continue;
      const first = levels[0]?.values ?? {};
      const last = levels.at(-1)?.values ?? {};
      for (const key of new Set([...Object.keys(first), ...Object.keys(last)])) {
        if (first[key] !== last[key]) changed.add(key);
      }
    }
    for (const key of changed) {
      const id = `${short}:${key}`;
      if (!haystack.includes(key) && !IGNORED.has(id)) missing.push(id);
    }
    // 保护一下：有独立模型的干员必须真有 talents 覆盖，不能只是空表。
    if (!source && kitOperators[operatorId]?.talents) {
      missing.push(`${short}:missing-model`);
    }
  }

  assert.deepEqual(missing, [], `潜能天赋未被消费：${missing.join(', ')}`);
});

test('铃兰潜能 4 的第二天赋覆盖仍会被读到', () => {
  const entry = getPotential('char_358_lisa');
  assert.ok(entry?.talents);
  const p0 = entry.talents!.golden[0]!.values;
  const p4 = entry.talents!.golden[4]!.values;
  assert.equal(p0.damage_scale, 1.2);
  assert.equal(p4.damage_scale, 1.23);
});

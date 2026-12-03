/**
 * 生成分享链接的版本化查找表：ui-next/src/share-tables.v1.json
 *
 * 规则（重要）：索引一旦分配就**永不重排、永不删除**，只允许在末尾追加新 ID。
 * 这样旧分享链接里的数字索引始终指向同一个字符串。数据更新后重新运行本脚本即可追加。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));

const operators = readJson('src/data/json/operators.json').operators.map((row) => row.id);
const equipment = readJson('src/data/json/equipment.json').equipment.map((row) => row.id);
const covenants = readJson('src/data/json/covenants.json').covenants.map((row) => row.id);

const kitOperators = readJson('src/data/json/operator-kits.json').operators;
const modules = [];
for (const kit of Object.values(kitOperators)) {
  for (const moduleId of Object.keys(kit.modules ?? {})) modules.push(moduleId);
}

const bossesJson = readJson('src/data/json/bosses.json');
const bosses = bossesJson.bosses.map((row) => row.id);
const modes = bossesJson.modes.map((row) => row.id);

const outPath = join(root, 'ui-next/src/share-tables.v1.json');
const previous = existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : {};

/** 保留旧顺序，只追加新 ID。 */
function appendOnly(name, fresh) {
  const list = [...(previous[name] ?? [])];
  const seen = new Set(list);
  for (const id of fresh) {
    if (!seen.has(id)) {
      seen.add(id);
      list.push(id);
    }
  }
  return list;
}

const table = {
  version: 1,
  operators: appendOnly('operators', operators),
  equipment: appendOnly('equipment', equipment),
  covenants: appendOnly('covenants', covenants),
  modules: appendOnly('modules', modules),
  bosses: appendOnly('bosses', bosses),
  modes: appendOnly('modes', modes),
};

writeFileSync(outPath, `${JSON.stringify(table, null, 2)}\n`);
console.log('wrote', outPath);
for (const [key, value] of Object.entries(table)) {
  console.log(` ${key}: ${Array.isArray(value) ? value.length : value}`);
}

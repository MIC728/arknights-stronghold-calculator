import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toCovenants } from '../src/api/engine.ts';
import { chooseOperator, covenantStage, setMode } from '../src/lineup.ts';
import { emptyDraft, emptyMember, makeCovenant } from '../src/state/draft.ts';

const arcane = ['char_328_cammou', 'char_4198_christ', 'char_195_glassb'] as const;

function draftWithArcane(level: 1 | 2 | null) {
  const draft = emptyDraft();
  draft.members = arcane.map((id) => chooseOperator(emptyMember(), id, 'golden'));
  // 模拟 CV/旧方案已经有一行，但没有保存自动推导出的二级档位。
  draft.covenants = [makeCovenant('arcaneShip', 0, true, level)];
  return draft;
}

test('自动推导切手动时，已存在的二级盟约不会降回一级', () => {
  const manual = setMode(draftWithArcane(null), 'manual');
  const row = manual.covenants.find((covenant) => covenant.id === 'arcaneShip');
  assert.equal(row?.level, 2);
  assert.equal(row?.active, true);

  const state = toCovenants(manual).find((covenant) => covenant.id === 'arcaneShip');
  assert.equal(state?.contributors, 3);
  assert.equal(state?.active, true);
  assert.equal(covenantStage(state), 2);
});

test('自动推导新增的二级盟约也写入手动档位', () => {
  const draft = draftWithArcane(1);
  draft.covenants = [];
  const manual = setMode(draft, 'manual');
  const row = manual.covenants.find((covenant) => covenant.id === 'arcaneShip');
  assert.equal(row?.level, 2);
  assert.equal(row?.active, true);
});

test('自动推导切手动时，一级盟约保持一级', () => {
  const draft = draftWithArcane(null);
  draft.members = draft.members.slice(0, 2);
  const manual = setMode(draft, 'manual');
  const row = manual.covenants.find((covenant) => covenant.id === 'arcaneShip');
  assert.equal(row?.level, 1);

  const state = toCovenants(manual).find((covenant) => covenant.id === 'arcaneShip');
  assert.equal(state?.contributors, 2);
  assert.equal(covenantStage(state), 1);
});

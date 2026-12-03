import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDraft, emptyMember, defaultCultivationNum } from '../src/state/draft.ts';
import { applyOperatorPrefs, chooseOperator, editMember, withPotentialPreference } from '../src/lineup.ts';
import {
  loadOperatorPrefs, loadTeamPotentialPref, saveOperatorPrefs, saveTeamPotentialPref, withOperatorPref,
} from '../src/prefs.ts';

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

test('全队潜能/养成偏好持久化，非法值逐项回退', () => {
  memory.clear();
  saveTeamPotentialPref({ mode: 'per', potential: 4, cultivationTier: 2001 });
  assert.deepEqual(loadTeamPotentialPref(), { mode: 'per', potential: 4, cultivationTier: 2001 });

  memory.set('weishu.next.potential-config', JSON.stringify({ mode: 'bad', potential: 9, cultivationTier: 999 }));
  assert.deepEqual(loadTeamPotentialPref(), {
    mode: 'team', potential: 0, cultivationTier: defaultCultivationNum(),
  });
});

test('干员偏好保存潜能/养成，并在载入干员时恢复', () => {
  memory.clear();
  const prefs = withOperatorPref({}, 'char_4211_snhunt', { skill: 2, potential: 3, cultivationTier: 1001 });
  saveOperatorPrefs(prefs);
  assert.deepEqual(loadOperatorPrefs()['char_4211_snhunt'], {
    skill: 2, potential: 3, cultivationTier: 1001,
  });

  const member = chooseOperator(emptyMember(), 'char_4211_snhunt', 'normal', prefs['char_4211_snhunt']);
  assert.equal(member.potential, 3);
  assert.equal(member.cultivationTier, 1001);
});

test('截图识别应用干员潜能/养成偏好；全队偏好套用到新草稿', () => {
  const preference = { mode: 'team' as const, potential: 2, cultivationTier: 2060 };
  const draft = withPotentialPreference(emptyDraft(), preference);
  assert.equal(draft.potentialMode, 'team');
  assert.equal(draft.teamPotential, 2);
  assert.equal(draft.teamCultivationTier, 2060);

  const base = emptyDraft();
  base.members = [chooseOperator(emptyMember(), 'char_4211_snhunt', 'normal')];
  const withPrefs = applyOperatorPrefs(base, { char_4211_snhunt: { potential: 4, cultivationTier: 2001 } });
  assert.equal(withPrefs.members[0]?.potential, 4);
  assert.equal(withPrefs.members[0]?.cultivationTier, 2001);
});

test('干员建模参数按键保存，显式零值和小数在重新选人后保留', () => {
  memory.clear();
  const id = 'char_4152_morphs';
  let prefs = withOperatorPref({}, id, { params: { morphsPrimarySplash: 1, morphsCollisionTailSeconds: 0.2 } });
  prefs = withOperatorPref(prefs, id, { params: { morphsPrimarySplash: 0, atk_scale: 123 } });
  saveOperatorPrefs(prefs);
  const loaded = loadOperatorPrefs()[id];
  assert.deepEqual(loaded?.params, { morphsPrimarySplash: 0, morphsCollisionTailSeconds: 0.2 });

  const first = chooseOperator(emptyMember(), id, 'golden', loaded);
  const edited = editMember(first, { params: { morphsPrimarySplash: 1 } });
  assert.deepEqual(edited.params, { morphsPrimarySplash: 1, morphsCollisionTailSeconds: 0.2 });
  assert.equal(chooseOperator(edited, 'char_4211_snhunt').params, undefined);
  assert.deepEqual(chooseOperator(emptyMember(), id, 'golden', loaded).params, first.params);
});

test('截图导入补齐干员的建模参数并保留编队已明确填写的值', () => {
  memory.clear();
  const id = 'char_4231_clemnt';
  const key = 'clemnt_s3_extra_salvo_interval';
  memory.set('weishu.next.operator-prefs', JSON.stringify({
    [id]: { skill: 3, params: { [key]: 4.5, atk_scale: 999 } },
    char_4152_morphs: { params: { morphsCollisionTailSeconds: '0.2' } },
  }));
  const prefs = loadOperatorPrefs();
  assert.deepEqual(prefs, { [id]: { skill: 3, params: { [key]: 4.5 } } });

  const member = chooseOperator(emptyMember(), id, 'golden');
  const draft = { ...emptyDraft(), members: [member] };
  const imported = applyOperatorPrefs(draft, prefs);
  assert.equal(imported.members[0]?.activeSkill, 'clemnt.s3.r7');
  assert.deepEqual(imported.members[0]?.params, { [key]: 4.5 });
  const explicit = editMember(imported.members[0]!, { params: { [key]: 0 } });
  const saved = { ...draft, members: [explicit] };
  assert.equal(applyOperatorPrefs(saved, prefs), saved);
});

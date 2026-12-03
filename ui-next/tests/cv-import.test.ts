import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toBuild } from '../src/api/engine.ts';
import type { CvCard, CvResponse } from '../src/api/cv.ts';
import { applyOperatorPrefs, chooseOperator, editMember } from '../src/lineup.ts';
import { emptyMember, fromCv, makeCovenant, mergePartialCvDraft } from '../src/state/draft.ts';

const id = 'char_1050_chen3';

function report(tier: CvCard['tier'], state: CvCard['state'] = 'golden'): CvResponse {
  return {
    schema_version: 1, scene: 'web_report', image_size: [100, 100], covenants: [],
    cards: [{
      bbox: [0, 0, 50, 50], detection_score: 0.9, operator_id: id, operator_name: '赤刃明霄陈',
      operator_candidates: [], state, tier, state_evidence: null, detected_equipment_count: 0, slots: [],
    }],
    inventory: [], unassigned_equipment: [],
  };
}

test('CV V and VI preserve their module stage through lineup preferences and build creation', () => {
  for (const [tier, stage] of [[5, 1], [6, 3]] as const) {
    const draft = applyOperatorPrefs(fromCv(report(tier)), { [id]: { moduleStage: stage === 1 ? 3 : 1 } });
    const [member] = draft.members;
    assert.ok(member);
    assert.equal(member.tier, tier);
    assert.equal(member.level, 60);
    assert.equal(member.elite, 2);
    assert.equal(member.moduleStage, stage);
    assert.equal(toBuild(member)?.moduleStage, stage);
    const normal = editMember(member, { state: 'normal' });
    assert.equal(normal.moduleStage, 0);
    assert.equal(editMember(normal, { state: 'golden' }).moduleStage, stage);
  }
});

test('CV 导入应用技能、潜能、养成和显式模组+等级偏好', () => {
  const cvId = 'char_180_amgoat';
  const source = report(6);
  const cv = { ...source, cards: [{ ...source.cards[0]!, operator_id: cvId, operator_name: '艾雅法拉' }] };
  const pref = {
    skill: 2 as const,
    potential: 4,
    cultivationTier: 2001,
    moduleId: 'uniequip_003_amgoat',
    moduleStage: 2 as const,
  };
  const [member] = applyOperatorPrefs(fromCv(cv), { [cvId]: pref }).members;
  assert.ok(member);
  assert.equal(member.activeSkill, 'amgoat.s2.r7');
  assert.equal(member.potential, 4);
  assert.equal(member.cultivationTier, 2001);
  assert.deepEqual(member.modules, ['uniequip_003_amgoat']);
  assert.equal(member.moduleStage, 2);
});

test('CV unknown tier stays unknown and flags golden module stage for review', () => {
  const [member] = fromCv(report(null)).members;
  assert.ok(member);
  assert.equal(member.tier, null);
  assert.ok(member.warnings.some((warning) => warning.level === 'warn' && warning.text.includes('等阶未读出')));
});

test('CV 只匹配干员时更新编队和装备，保留盟约及其模式', () => {
  const gear = { bbox: [10, 20, 30, 40], detection_score: 0.9, source: 'yolo', occupied: true,
    equipment_id: 'gear', equipment_name: null, grade: 2, grade_evidence: null, equipment_candidates: [] } as const;
  const source = report(6);
  const incoming = fromCv({ ...source, cards: [{ ...source.cards[0]!, slots: [gear] }] });
  const oldCovenant = { ...makeCovenant('arcaneShip', 123, false, 2), bbox: [1, 2, 3, 4] as const };
  for (const covenantMode of ['auto', 'manual'] as const) {
    const current = { ...fromCv(report(5)), covenantMode, covenants: [oldCovenant] };
    const merged = mergePartialCvDraft(current, incoming, 'members');
    assert.equal(merged.members, incoming.members);
    assert.deepEqual(merged.members[0]?.equipment, [{ itemId: 'gear', grade: 2, source: 'slot' }]);
    assert.equal(merged.covenantMode, covenantMode);
    assert.deepEqual(merged.covenants, [{ ...oldCovenant, bbox: null }]);
  }
});

test('CV 只匹配盟约时更新盟约，保留原干员、装备和上阵位', () => {
  const equipment = [{ itemId: 'gear', grade: 2, source: 'slot' }] as const;
  const current = { ...fromCv(report(5)), unassigned: [...equipment], teamPotential: 5 };
  const member = current.members[0]!;
  member.equipment = [...equipment];
  const covenant = { ...makeCovenant('arcaneShip', 456, true, 2), bbox: [1, 2, 3, 4] as const };
  const incoming = { ...fromCv(report(null)), members: [emptyMember()], covenants: [covenant], imageSize: [200, 200] as const };
  const merged = mergePartialCvDraft(current, incoming, 'covenants');
  assert.deepEqual(merged.members, [{ ...member, bbox: null }]);
  assert.equal(merged.unassigned, current.unassigned);
  assert.equal(merged.teamPotential, 5);
  assert.equal(merged.covenantMode, 'manual');
  assert.equal(merged.covenants, incoming.covenants);
  assert.equal(merged.imageSize, incoming.imageSize);
});

test('CV 导入莫菲丝后按识别到的外援等阶绑定模组和默认技能', () => {
  for (const [tier, stage] of [[5, 1], [6, 3]] as const) {
    const source = report(tier);
    const [member] = fromCv({ ...source, cards: [{ ...source.cards[0]!,
      operator_id: 'char_4152_morphs', operator_name: '莫菲丝',
    }] }).members;
    assert.equal(member?.operatorId, 'char_4152_morphs');
    assert.equal(member?.activeSkill, 'morphs.s3.r7');
    assert.equal(member?.level, 60);
    assert.equal(member?.moduleStage, stage);
  }
});

test('非等阶干员：普通→金恢复用户选过的模组档（不被默认档卡住）', () => {
  const id = 'char_180_amgoat';
  const golden = chooseOperator(emptyMember(), id, 'golden', { moduleStage: 2 });
  assert.equal(golden.moduleStage, 2);
  const normal = editMember(golden, { state: 'normal' });
  assert.equal(normal.moduleStage, 0);
  const back = editMember(normal, { state: 'golden' }, { moduleStage: 2 });
  assert.equal(back.moduleStage, 2);
});

test('模组选择纳入本地偏好：选过 Y 模组后重新选人/普通→金都保留', () => {
  const id = 'char_180_amgoat';
  const pref = { moduleId: 'uniequip_003_amgoat', moduleStage: 2 as const };
  const golden = chooseOperator(emptyMember(), id, 'golden', pref);
  assert.deepEqual(golden.modules, ['uniequip_003_amgoat']);
  assert.equal(golden.moduleStage, 2);

  const normal = editMember(golden, { state: 'normal' });
  assert.equal(normal.moduleStage, 0);
  const back = editMember(normal, { state: 'golden' }, pref);
  assert.deepEqual(back.modules, ['uniequip_003_amgoat']);
  assert.equal(back.moduleStage, 2);

  // 无偏好时回落到默认模组（modules 为空 = 用干员默认模组）
  assert.deepEqual(chooseOperator(emptyMember(), id, 'golden').modules, []);
});

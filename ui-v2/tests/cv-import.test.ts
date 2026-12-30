import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toBuild } from '../src/api/engine.ts';
import type { CvCard, CvCovenant, CvResponse } from '../src/api/cv.ts';
import { dedupCovenantBoxes, dedupCovenantResults } from '../src/cv/covenant-dedup.ts';
import { extractMultiplayerRows } from '../src/cv/report-schedule.ts';
import { applyOperatorPrefs, chooseOperator, editMember } from '../src/lineup.ts';
import { emptyMember, fromCv, fromCvTeam, makeCovenant, mergePartialCvDraft } from '../src/state/draft.ts';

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

test('战斗截图卡不因缺精锐/等阶报 warn，且 stateConfidence 归零', () => {
  const source = report(null, null);
  const [member] = fromCv({
    ...source,
    scene: 'battle',
    cards: [{
      ...source.cards[0]!,
      operator_candidates: [{ id, name: '赤刃明霄陈', score: 0.72 }],
      state_evidence: { source: 'battle_sprite' },
    }],
  }).members;
  assert.ok(member);
  assert.equal(member.state, 'golden');
  assert.equal(member.stateConfidence, 0);
  assert.equal(member.warnings.filter((w) => w.level === 'warn').length, 0);
  assert.ok(member.warnings.some((w) => w.level === 'info' && w.text.includes('战斗截图不含精锐标记')));
});

test('战斗截图卡带金光推定状态时透传 state/stateConfidence，且手动改档位后清除提示', () => {
  const source = report(null, null);
  const [golden, normal] = fromCv({
    ...source,
    scene: 'battle',
    cards: [
      {
        ...source.cards[0]!,
        state: 'golden',
        operator_candidates: [{ id, name: '赤刃明霄陈', score: 0.72 }],
        state_evidence: { source: 'battle_sprite', gold_score: 0.883, gold_threshold: 0.75 },
      },
      {
        ...source.cards[0]!,
        state: 'normal',
        operator_candidates: [{ id, name: '赤刃明霄陈', score: 0.72 }],
        state_evidence: { source: 'battle_sprite', gold_score: 0.175, gold_threshold: 0.75 },
      },
    ],
  }).members;
  assert.ok(golden && normal);
  assert.equal(golden.state, 'golden');
  assert.equal(golden.stateConfidence, 0.883);
  assert.equal(golden.warnings.filter((w) => w.level === 'warn').length, 0);
  assert.ok(golden.warnings.some((w) => w.level === 'info' && w.text.startsWith('战斗截图按金光推定为精锐')));

  assert.equal(normal.state, 'normal');
  assert.equal(normal.stateConfidence, 0.825);
  assert.ok(normal.warnings.some((w) => w.level === 'info' && w.text.startsWith('战斗截图按金光推定为普通')));

  const toggled = editMember(normal, { state: 'golden' });
  assert.equal(toggled.warnings.some((w) => w.text.startsWith('战斗截图')), false);
});

test('非战斗卡未确认干员不静默回填候选，且 portrait_v1 高间隔不误报低置信', () => {
  const base = report(6);
  const [unresolved] = fromCv({
    ...base,
    cards: [{
      ...base.cards[0]!,
      operator_id: null,
      operator_name: null,
      operator_candidates: [{ id, name: '赤刃明霄陈', score: 0.719 }],
    }],
  }).members;
  assert.ok(unresolved);
  assert.equal(unresolved.operatorId, null);
  assert.equal(unresolved.operatorName, null);
  assert.ok(unresolved.warnings.some((w) => w.level === 'warn' && w.text.includes('候选：赤刃明霄陈 72%')));

  const [pv1] = fromCv({
    ...base,
    cards: [{
      ...base.cards[0]!,
      operator_candidates: [
        { id, name: '赤刃明霄陈', score: 0.651, source: 'portrait_v1' },
        { id: 'char_180_amgoat', name: '艾雅法拉', score: 0.362, source: 'portrait_v1' },
      ],
    }],
  }).members;
  assert.ok(pv1);
  assert.equal(pv1.warnings.filter((w) => w.level === 'warn').length, 0);

  const [borderline] = fromCv({
    ...base,
    cards: [{
      ...base.cards[0]!,
      operator_candidates: [{ id, name: '赤刃明霄陈', score: 0.7484 }],
    }],
  }).members;
  assert.ok(borderline);
  assert.ok(borderline.warnings.some((w) => w.level === 'warn' && w.text.includes('74%')));
});

test('多个已占用未识别装备槽合并为单条计数告警', () => {
  const unknownSlot = {
    bbox: [10, 20, 30, 40], detection_score: 0.8, source: 'yolo', occupied: true,
    equipment_id: null, equipment_name: null, grade: null, grade_evidence: null, equipment_candidates: [],
  } as const;
  const source = report(6);
  const [member] = fromCv({
    ...source,
    cards: [{ ...source.cards[0]!, slots: [unknownSlot, unknownSlot] }],
  }).members;
  assert.ok(member);
  const gearWarns = member.warnings.filter((w) => w.level === 'warn' && w.text.includes('装备槽已占用'));
  assert.equal(gearWarns.length, 1);
  assert.ok(gearWarns[0]!.text.includes('2 个装备槽已占用'));
});

test('手动选人及修改精锐/模组档后清除对应过期告警', () => {
  const unknownSlot = {
    bbox: [10, 20, 30, 40], detection_score: 0.8, source: 'yolo', occupied: true,
    equipment_id: null, equipment_name: null, grade: null, grade_evidence: null, equipment_candidates: [],
  } as const;
  const source = report(null, null);
  const [member] = fromCv({
    ...source,
    cards: [{ ...source.cards[0]!, slots: [unknownSlot] }],
  }).members;
  assert.ok(member);
  assert.equal(member.stateConfidence, 0);

  const normal = editMember(member, { state: 'normal' });
  assert.equal(normal.warnings.some((w) => w.text.includes('稀有度未识别')), false);
  assert.equal(normal.warnings.some((w) => w.text.includes('等阶未读出')), false);
  assert.equal(normal.warnings.some((w) => w.text.includes('装备槽已占用')), true);

  const staged = editMember(member, { moduleStage: 2 });
  assert.equal(staged.warnings.some((w) => w.text.includes('等阶未读出')), false);
  assert.equal(staged.warnings.some((w) => w.text.includes('稀有度未识别')), true);
  assert.equal(staged.warnings.some((w) => w.text.includes('装备槽已占用')), true);

  const picked = chooseOperator(member, 'char_180_amgoat');
  assert.equal(picked.warnings.some((w) => w.text.includes('稀有度未识别')), false);
  assert.equal(picked.warnings.some((w) => w.text.includes('等阶未读出')), false);
  assert.equal(picked.warnings.some((w) => w.text.includes('装备槽已占用')), true);
});

test('dedupCovenantBoxes 抑制重叠/嵌套重复盟约框并保留相邻盟约', () => {
  const boxes = [
    { tag: 'low', xyxy: [533.1, 16.7, 613.1, 73.1] as const, score: 0.378 },
    { tag: 'high', xyxy: [532.0, 19.6, 594.1, 70.1] as const, score: 0.733 },
    { tag: 'nested', xyxy: [427.1, 14.0, 458.2, 50.9] as const, score: 0.466 },
    { tag: 'outer', xyxy: [404.5, 15.1, 459.2, 56.5] as const, score: 0.577 },
    { tag: 'neighbor', xyxy: [620.0, 16.0, 685.0, 74.0] as const, score: 0.61 },
  ];
  const kept = dedupCovenantBoxes(boxes).map((b) => b.tag);
  assert.deepEqual(kept, ['high', 'neighbor', 'outer']);
});

test('dedupCovenantResults 合并重复 ID 与精修后重叠项并保留首见顺序', () => {
  const mk = (xyxy: readonly [number, number, number, number], id: string | null, stacks_status: string, level: number | null, iconScore: number, det: number) => [
    { xyxy },
    { id, stacks_status, level, icon_candidates: [{ score: iconScore }], detection_score: det },
  ] as const;
  const out = dedupCovenantResults([
    [{ ...mk([0, 0, 50, 50], 'yanShip', 'not_displayed', 1, 0.70, 0.6)[0] }, mk([0, 0, 50, 50], 'yanShip', 'not_displayed', 1, 0.70, 0.6)[1]],
    [{ ...mk([80, 0, 130, 50], null, 'not_displayed', null, 0.40, 0.5)[0] }, mk([80, 0, 130, 50], null, 'not_displayed', null, 0.40, 0.5)[1]],
    [{ ...mk([82, 2, 128, 48], 'arcaneShip', 'uncertain', null, 0.65, 0.55)[0] }, mk([82, 2, 128, 48], 'arcaneShip', 'uncertain', null, 0.65, 0.55)[1]],
    [{ ...mk([160, 0, 210, 50], 'yanShip', 'not_displayed', 2, 0.88, 0.9)[0] }, mk([160, 0, 210, 50], 'yanShip', 'not_displayed', 2, 0.88, 0.9)[1]],
    [{ ...mk([240, 0, 290, 50], null, 'not_displayed', null, 0.35, 0.45)[0] }, mk([240, 0, 290, 50], null, 'not_displayed', null, 0.35, 0.45)[1]],
  ]);
  assert.deepEqual(out.map(([, f]) => [f.id, f.level]), [
    ['yanShip', 2],
    ['arcaneShip', null],
    [null, null],
  ]);
});

test('fromCv 对重复盟约 ID 去重，优先保留无告警且信息更完整的条目', () => {
  const mkCov = (overrides: Partial<CvCovenant>): CvCovenant => ({
    bbox: [0, 0, 50, 50], detection_score: 0.7, id: 'arcaneShip', name: '奥术',
    active: true, level: 1, active_status: 'read', level_status: 'read',
    stacks: null, stacks_status: 'unreadable', stacks_score: null,
    icon_candidates: [{ id: 'arcaneShip', name: '奥术', score: 0.72 }],
    ...overrides,
  });
  const base = report(6);
  const draft = fromCv({
    ...base,
    covenants: [
      mkCov({ bbox: [10, 10, 60, 60] }),
      mkCov({ id: 'yanShip', name: '炎', stacks_status: 'not_displayed', bbox: [70, 10, 120, 60], icon_candidates: [{ id: 'yanShip', name: '炎', score: 0.8 }] }),
      mkCov({ bbox: [12, 10, 62, 60], stacks: 42, stacks_status: 'read', level: 2, icon_candidates: [{ id: 'arcaneShip', name: '奥术', score: 0.85 }] }),
    ],
  });
  assert.deepEqual(draft.covenants.map((c) => [c.id, c.stacks, c.level]), [
    ['arcaneShip', 42, 2],
    ['yanShip', 0, 1],
  ]);
});

test('extractMultiplayerRows 拆分 1–4 队并过滤顶部盟约、最左头像与最右观战位', () => {
  const box = (x: number, y: number, s = 80) => ({ xyxy: [x, y, x + s, y + s] as const });
  const topHudCovenants = [box(500, 80, 60), box(600, 80, 60), box(700, 80, 60)];
  const rows = [220, 340, 460, 580];
  const cards = rows.flatMap((y) => [
    box(120, y, 80), // 最左玩家头像
    box(900, y, 80), box(990, y, 80), box(1080, y, 80), box(1170, y, 80), // 4 个干员
    box(1600, y, 80), // 最右放大镜观战位（大间距）
  ]);
  const covenants = [
    ...topHudCovenants,
    ...rows.flatMap((y) => [box(460, y, 64), box(540, y, 64), box(620, y, 64)]),
  ];
  const extracted = extractMultiplayerRows(cards, covenants);
  assert.equal(extracted.length, 4);
  for (let i = 0; i < 4; i++) {
    assert.equal(extracted[i]!.index, i + 1);
    assert.equal(extracted[i]!.covenants.length, 3);
    assert.equal(extracted[i]!.cards.length, 4);
    assert.equal(extracted[i]!.cards[0]!.xyxy[0], 900);
    assert.equal(extracted[i]!.cards[3]!.xyxy[0], 1170);
  }
});

test('fromCvTeam 按指定队伍构造独立 Draft', () => {
  const base = report(6);
  const team = { index: 2, covenants: [], cards: base.cards };
  const draft = fromCvTeam({ ...base, cards: [], teams: [team] }, team);
  assert.equal(draft.members.length, 1);
  assert.equal(draft.members[0]?.operatorId, id);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDraft } from '../src/api/engine.ts';
import type { EvaluateResult, MemberResult } from '../src/api/engine.ts';
import { buildSnapshots } from '../src/compare/snapshot.ts';
import { chooseOperator, defaultScenarioSettings } from '../src/lineup.ts';
import { decodeShare, encodeShare } from '../src/share.ts';
import { emptyDraft, emptyMember, memberLabels, updateDraftMembers } from '../src/state/draft.ts';
import type { Draft, DraftBuff } from '../src/state/draft.ts';
import { peakDamageWindow } from '../../src/engine/aggregate.ts';
import type { DpsReport } from '../../src/domain/report.ts';

const AMGOAT = 'char_180_amgoat';
const LOGOS = 'char_4133_logos';
const PALLAS = 'char_485_pallas';
const MLYNAR = 'char_4064_mlynar';

function makeMember(operatorId: string, skillSlot?: 1 | 2 | 3) {
  const m = chooseOperator(emptyMember(), operatorId);
  if (skillSlot) {
    const short = operatorId.split('_').at(-1)!;
    m.activeSkill = `${short}.s${skillSlot}.r7`;
  }
  return m;
}

test('#1 指定 Buff 不因删掉目标或未选目标而串到全队，且同名干员删除后正确重映射', () => {
  const settings = defaultScenarioSettings();
  const goat = makeMember(AMGOAT, 3);
  const logos = makeMember(LOGOS, 3);
  const baseDraft: Draft = { ...emptyDraft(), members: [goat, logos] };
  const baseLogosDps = evaluateDraft(baseDraft, settings).members.find((m) => m.slotId === logos.slotId)!.report.metrics.steadyDps;
  const soloLogosDps = evaluateDraft({ ...emptyDraft(), members: [logos] }, settings).members.find((m) => m.slotId === logos.slotId)!.report.metrics.steadyDps;

  // 给小羊单独加「造成伤害 +100%」
  const labels = memberLabels(baseDraft.members);
  const goatKey = labels.get(goat.slotId)!.key;
  const targetedBuff: DraftBuff = {
    id: 'b_goat',
    presetId: 'dmg_up',
    value: 100,
    scope: { mode: 'members', memberKeys: [goatKey] },
    enabled: true,
  };
  const buffedDraft: Draft = { ...baseDraft, buffs: [targetedBuff] };
  const logosWithGoatBuff = evaluateDraft(buffedDraft, settings).members.find((m) => m.slotId === logos.slotId)!.report.metrics.steadyDps;
  assert.ok(Math.abs(logosWithGoatBuff - baseLogosDps) < 1e-6, '指定给小羊的 Buff 不应影响逻各斯');

  // 删掉小羊后，逻各斯 DPS 必须等于无 Buff 单人基准（不能串成全队翻倍）
  const afterDelete = updateDraftMembers(buffedDraft, [logos]);
  assert.deepEqual(afterDelete.buffs![0]!.scope, { mode: 'members', memberKeys: [] });
  const logosAfterDelete = evaluateDraft(afterDelete, settings).members.find((m) => m.slotId === logos.slotId)!.report.metrics.steadyDps;
  assert.ok(Math.abs(logosAfterDelete - soloLogosDps) < 1e-6, '删掉目标后指定 Buff 不应回退到全队');

  // 未选目标（memberKeys: []）时同样不生效
  const emptyScopeDraft: Draft = {
    ...emptyDraft(),
    members: [logos],
    buffs: [{ ...targetedBuff, scope: { mode: 'members', memberKeys: [] } }],
  };
  const logosEmptyScope = evaluateDraft(emptyScopeDraft, settings).members.find((m) => m.slotId === logos.slotId)!.report.metrics.steadyDps;
  assert.ok(Math.abs(logosEmptyScope - soloLogosDps) < 1e-6, '未选目标的指定 Buff 不应回退到全队');

  // 同名干员：两个逻各斯，Buff 只给 #1；删掉 #1 后，存活的 #2 不应继承 #1 的 Buff
  const logos1 = makeMember(LOGOS, 3);
  const logos2 = makeMember(LOGOS, 3);
  const dupDraft: Draft = {
    ...emptyDraft(),
    members: [logos1, logos2],
    buffs: [
      { id: 'for_1', presetId: 'dmg_up', value: 100, scope: { mode: 'members', memberKeys: [`${LOGOS}#1`] }, enabled: true },
      { id: 'for_2', presetId: 'aspd', value: 50, scope: { mode: 'members', memberKeys: [`${LOGOS}#2`] }, enabled: true },
    ],
  };
  const afterRemoveFirst = updateDraftMembers(dupDraft, [logos2]);
  assert.deepEqual(afterRemoveFirst.buffs![0]!.scope, { mode: 'members', memberKeys: [] }, '#1 删除后其 Buff 不应被 #2 继承');
  assert.deepEqual(afterRemoveFirst.buffs![1]!.scope, { mode: 'members', memberKeys: [`${LOGOS}#1`] }, '原 #2 的 Buff 应随槽位重映射为 #1');
});

test('#3 帕拉斯 S3 指定队友经分享往返保留，删除队友后清理失效引用', async () => {
  const settings = defaultScenarioSettings();
  const pallas = makeMember(PALLAS, 3);
  const mlynar = makeMember(MLYNAR, 3);
  pallas.params = { s3Target: mlynar.slotId };
  const draft: Draft = { ...emptyDraft(), members: [pallas, mlynar] };

  const token = await encodeShare({ draft, settings });
  const decoded = await decodeShare(token);
  const decPallas = decoded.draft.members[0]!;
  const decMlynar = decoded.draft.members[1]!;
  assert.equal(decPallas.params?.s3Target, decMlynar.slotId, '分享解码后帕拉斯 S3 应仍指向玛恩纳的新 slotId');

  // 删除玛恩纳后，帕拉斯的 s3Target 应被清理（回退为默认自己）
  const afterRemoveMlynar = updateDraftMembers(decoded.draft, [decPallas]);
  assert.equal(afterRemoveMlynar.members[0]!.params?.s3Target, undefined);
});

test('#4 伤害比较页单人峰值直接使用引擎精确逐帧峰值，不因 0.1s 降采样排反', () => {
  // 构造 20 Hz、总伤同为 200 的两条事件流：
  // A: t=0.00 打 100，t=1.00 打 100 → 精确 1s 窗口 [0, 1) 或 [0.05, 1.05) 最高 100；
  //    但 0.1s 降采样会落入 bucket 0 (t=0.0) 和 bucket 10 (t=1.0)，若边界差半帧极易错算。
  //    这里直接复现 t=0.05 打 100 + t=1.05 打 100（精确 1s 峰值=100）vs t=0.05 打 150 + t=1.50 打 50（精确 1s 峰值=150），
  //    验证 buildSnapshots 直接采信 report.peaks 而不是 0.1s 降采样曲线。
  const eventsA = [{ t: 0.05, amount: 100 }, { t: 1.05, amount: 100 }];
  const eventsB = [{ t: 0.05, amount: 150 }, { t: 1.50, amount: 50 }];
  const exactA = peakDamageWindow(eventsA, 1, 0, 5);
  const exactB = peakDamageWindow(eventsB, 1, 0, 5);
  assert.equal(exactA.damage, 100);
  assert.equal(exactB.damage, 150);

  const makeMockResult = (slotId: string, opId: string, name: string, events: readonly { t: number; amount: number }[], exact: ReturnType<typeof peakDamageWindow>): EvaluateResult => {
    const series = Array.from({ length: 100 }, (_, i) => {
      const start = i * 0.05;
      const damage = events.filter((e) => Math.abs(e.t - start) < 1e-6).reduce((s, e) => s + e.amount, 0);
      return { start, end: start + 0.05, damage, dps: damage / 0.05 };
    });
    const report = {
      operator: { id: opId, name },
      byType: { physical: 200, arts: 0, true: 0, element: 0 },
      byModel: [],
      maxHit: exact.damage,
      peaks: [{ seconds: 1, ...exact }],
      phases: { wave: { totalDamage: 0, peakBurst: 0, hits: 0, duration: 0, sustained: 0, skillUptime: 0 }, boss: { totalDamage: 200, peakBurst: exact.dps, hits: 2, duration: 5, sustained: 40, skillUptime: 0 } },
      overall: { totalDamage: 200, peakBurst: exact.dps, hits: 2, duration: 5, sustained: 40, skillUptime: 0 },
      metrics: { activeDps: 40, steadyDps: 40, cycleDps: 40, period: Infinity, coverage: 0, battleDamage: 200, battleDps: 40 },
      warnings: [],
      series,
      panel: {} as DpsReport['panel'],
      battle: { combatDuration: 5, skillWindows: [], skillCasts: [], covenantStacks: {}, ursusTemporaryStacks: 0, healing: 0, selfLifeLoss: 0, support: [] },
    } as DpsReport;
    const member: MemberResult = { slotId, operatorId: opId, name, report };
    return {
      members: [member],
      covenants: [],
      frameSeconds: 0.05,
      totals: {
        steadyDps: 40,
        battleDamage: 200,
        battleDps: 40,
        combatDuration: 5,
        peaks: [{ seconds: 1, ...exact, damageBySlot: { [slotId]: exact.damage } }],
      },
    };
  };

  const settings = defaultScenarioSettings();
  const memberA = makeMember(LOGOS, 3);
  const memberB = makeMember(AMGOAT, 3);
  const snapA = buildSnapshots({
    draft: { ...emptyDraft(), members: [memberA] },
    settings,
    result: makeMockResult(memberA.slotId, LOGOS, 'A', eventsA, exactA),
    slotIds: [memberA.slotId],
  })[0]!;
  const snapB = buildSnapshots({
    draft: { ...emptyDraft(), members: [memberB] },
    settings,
    result: makeMockResult(memberB.slotId, AMGOAT, 'B', eventsB, exactB),
    slotIds: [memberB.slotId],
  })[0]!;

  const peakA1s = snapA.metrics.peaks.find((p) => p.seconds === 1)!.damage;
  const peakB1s = snapB.metrics.peaks.find((p) => p.seconds === 1)!.damage;
  assert.equal(peakA1s, 100);
  assert.equal(peakB1s, 150);
  assert.ok(peakB1s > peakA1s, '精确 1s 单人峰值应为 B(150) > A(100)');
});

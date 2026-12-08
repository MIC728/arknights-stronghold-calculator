import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseOperator, demoLineup } from '../src/lineup.ts';
import { decodeShare, encodeShare } from '../src/share.ts';
import { decodeShareBinary, encodeShareBinary } from '../src/share-binary.ts';
import type { BinMember } from '../src/share-binary.ts';
import { unpackBinary } from '../src/share-codec.ts';
import { operatorParams, paramValue } from '../src/components/LoadoutFields.ts';
import { SPECIAL_HEAVY_HAMMERS } from '../../src/domain/equipment.ts';

const V8_SINGLE = 'b42BkZJRjtGFiZGBgYLJjYjBnZGBmAIEPYJKhYcrrOxABCAAA';
const V8_BOSS = 'b42BkZJRjtGFiZGBgYLJjYjBnZGBmAIEPYJKhYcrrO8yMjJIs_xngAAA';

function singleMemberExample() {
  const snapshot = demoLineup();
  snapshot.draft.members = snapshot.draft.members.slice(0, 1);
  return snapshot;
}

test('默认木桩和 Boss 模板使用短链接，解码结果与已生成的 v8 链接一致', async () => {
  const snapshot = singleMemberExample();
  const token = await encodeShare(snapshot);
  assert.equal(token.length + '?s='.length, 18);
  assert.equal(token[0], 'x');
  assert.deepEqual(decodeShareBinary(await unpackBinary(token)), decodeShareBinary(await unpackBinary(V8_SINGLE)));

  snapshot.settings.boss = { bossId: 'boss_1', modeId: 'mode_multi_abyss', players: 4 };
  const bossToken = await encodeShare(snapshot);
  assert.equal(bossToken.length + '?s='.length, 20);
  assert.equal(bossToken[0], 'x');
  assert.deepEqual(decodeShareBinary(await unpackBinary(bossToken)), decodeShareBinary(await unpackBinary(V8_BOSS)));
});

test('新约能天使的外援配装可往返分享', async () => {
  const snapshot = singleMemberExample();
  const id = 'char_1041_angel2';
  snapshot.draft.members = [{
    ...chooseOperator(snapshot.draft.members[0]!, id, 'golden'),
    modules: ['uniequip_002_angel2'], moduleStage: 3,
  }];
  const restored = (await decodeShare(await encodeShare(snapshot))).draft.members[0]!;
  assert.equal(restored.operatorId, id);
  assert.equal(restored.activeSkill, 'angel2.s3.r7');
  assert.deepEqual(restored.modules, ['uniequip_002_angel2']);
  assert.equal(restored.moduleStage, 3);
  assert.equal(operatorParams(restored).length, 0);

  restored.activeSkill = 'angel2.s2.r7';
  const [aspd] = operatorParams(restored);
  assert.equal(aspd?.input, 'number');
  assert.equal(paramValue(aspd!, undefined), 70);
  const value = paramValue(aspd!, 82.5);
  assert.equal(value, 82.5);
  snapshot.draft.members = [{ ...restored, params: { [aspd!.key]: value } }];
  const s2 = (await decodeShare(await encodeShare(snapshot))).draft.members[0]!;
  assert.equal(s2.activeSkill, 'angel2.s2.r7');
  assert.deepEqual(s2.params, { angel2_s2_aspd: 82.5 });
});

test('场景覆盖值和 Boss 机制开关能完整往返，包括零、负数和小数', async () => {
  const snapshot = singleMemberExample();
  snapshot.settings = {
    phase: 'wave',
    duration: 777,
    targetDef: 1200,
    targetRes: -5.5,
    targetHp: 8000000,
    boss: { bossId: 'boss_1', modeId: 'mode_multi_abyss', players: 2, condition: false },
    ursusKills: 32,
    ursusStacksPerKill: 1.5,
    steadfastUptime: 0,
    elementBurstCoverage: 55,
    abnormalCoverage: 30,
    paralysisCoverage: 15,
    lethania6Aspd: 95,
    kazimierzExtraDeployments: 0,
    terminalHammerMode: 'auto',
    terminalHammers: [...SPECIAL_HEAVY_HAMMERS],
  };
  const restored = await decodeShare(await encodeShare(snapshot));
  assert.deepEqual(restored.settings, snapshot.settings);

  snapshot.settings.boss = { bossId: 'boss_1', modeId: 'mode_multi_abyss', condition: true };
  assert.deepEqual((await decodeShare(await encodeShare(snapshot))).settings, snapshot.settings);
});

test('卡西米尔部署次数区分自动、显式零和正数，旧链接默认自动', async () => {
  const snapshot = singleMemberExample();
  for (const deployments of [undefined, 0, 24]) {
    snapshot.settings.kazimierzExtraDeployments = deployments;
    const token = await encodeShare(snapshot);
    assert.equal((await decodeShare(token)).settings.kazimierzExtraDeployments, deployments);
  }
  assert.equal((await decodeShare(V8_SINGLE)).settings.kazimierzExtraDeployments, undefined);
});

test('终极维式重锤的默认组合随分享链接往返', async () => {
  const snapshot = singleMemberExample();
  snapshot.settings.terminalHammerMode = 'manual';
  snapshot.settings.terminalHammers = ['gear_坚固维式重锤', 'gear_灼燃维式重锤', 'gear_电流维式重锤'];
  const decoded = await decodeShare(await encodeShare(snapshot));
  assert.equal(decoded.settings.terminalHammerMode, 'manual');
  assert.deepEqual(decoded.settings.terminalHammers, snapshot.settings.terminalHammers);
});

test('紧凑编码支持长装备列表、内联 ID、大字典下标和可选区段', async () => {
  const { payload, tableVersion } = decodeShareBinary(await unpackBinary(V8_SINGLE));
  const member: BinMember = {
    ...payload.members[0]!,
    operatorId: 'custom_operator_干员',
    equipment: [
      ...Array.from({ length: 15 }, (_, itemId) => ({ itemId, grade: 2 as const, source: 0 as const })),
      { itemId: 126, grade: 2, source: 0 },
      { itemId: 127, grade: 2, source: 0 },
      { itemId: 'custom_equipment', grade: 1, source: 3 },
    ],
    modules: [211, 'custom_module'],
    skill: 'custom_skill',
    params: [['count', 12], ['rate', -1.25]],
  };
  payload.members = [member, { ...member, operatorId: 254 }, { ...member, operatorId: null }];
  payload.covenants = [{ id: 'custom_covenant', name: '自定义盟约', stacks: 999, level: 2, active: 1 }];
  payload.covenantMode = 1;
  payload.unassigned = [{ itemId: 10, grade: 1, source: 2 }];
  payload.potentialMode = 1;
  payload.teamPotential = 5;
  payload.teamCultivationTier = 1001;
  payload.settings.boss = { bossId: 32, modeId: 'custom_mode', players: null, condition: null };

  const bytes = encodeShareBinary(payload, tableVersion);
  assert.deepEqual(decodeShareBinary(bytes), { payload, tableVersion });
  assert.throws(() => decodeShareBinary(bytes.subarray(0, -1)), /截断/);
});

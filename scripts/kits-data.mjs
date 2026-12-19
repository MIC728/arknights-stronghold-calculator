import { basicAttack, basicSkill } from './basic-skill.mjs';

const DETAILED_IDS = new Set([
  'char_1037_amiya3',
  'char_180_amgoat', 'char_1046_sbell2', 'char_4179_monstr',
  'char_4231_clemnt', 'char_4133_logos', 'char_4134_cetsyr',
  'char_618_acrbot',
  'char_4247_oxi',
  'char_1050_chen3',
  'char_4211_snhunt',
  'char_332_archet',
  'char_1035_wisdel',
  'char_1041_angel2',
  'char_4152_morphs',
  'char_4027_heyak',
  'char_1045_svash2',
  'char_202_demkni',
  'char_174_slbell',
  'char_358_lisa',
  'char_1040_blaze2',
  'char_1038_whitw2',
  'char_4244_tocka',
  'char_4064_mlynar',
  'char_4116_blkkgt', 'char_4082_qiubai', 'char_4098_vvana',
  'char_4037_demetr', 'char_4065_judge', 'char_4010_etlchi',
  'char_4009_irene', 'char_4177_brigid', 'char_1012_skadi2',
  'char_350_surtr',
  'char_4193_lemuen',
  'char_4054_malist',
  'char_472_pasngr',
]);

// 「普通」默认取精英 0 档天赋；但雪猎(精英1解锁、普通档就是精英1)与
// 空弦(普通档是精英2)天赋更早解锁，需要按实际精英档取，否则天赋会被静默丢掉。
const NORMAL_TALENT_PHASE = {
  char_1037_amiya3: 2,
  // 艾雅法拉/逻各斯普通档也是精二 Lv.1，天赋按 E2 取，否则普通潜能 4/5 会掉回 E0 空白。
  char_180_amgoat: 2, char_4133_logos: 2,
  char_4211_snhunt: 1, char_332_archet: 2, char_4182_oblvns: 2,
  char_1035_wisdel: 2, char_4027_heyak: 2, char_1050_chen3: 2, char_4247_oxi: 2,
  char_1041_angel2: 2,
  // 克莱门莎普通档也是精二 Lv.1（天赋 1 在 E2 解锁，否则普通潜能 2+ 会退回 135%）。
  char_4231_clemnt: 2,
  // 圣聆初雪普通档也是精二（雪花/冰冻天赋按 E2 取，否则会掉到 E0）。
  char_1046_sbell2: 2,
  // 凛御银灰普通档就是精英 2（天赋 2「雪境先驱」E2 解锁）。
  char_1045_svash2: 2,
  // 塞雷娅普通档就是精英 2（天赋 1「莱茵充能护服」E1 解锁，取已解锁最高档）。
  char_202_demkni: 2,
  // Mon3tr 普通档就是精英 2：天赋 1「自我修复」E2 15%，天赋 2「战术协同」E1 解锁（否则 normal 取到 E0 的 3%）。
  char_4179_monstr: 2,
  // 铃兰普通档就是精英 2（天赋 2「画地为牢」E2 解锁）。
  char_358_lisa: 2,
  char_1040_blaze2: 2,
  char_1038_whitw2: 2,
  char_4244_tocka: 2,
  char_4064_mlynar: 2,
  char_4152_morphs: 2,
  char_4116_blkkgt: 2, char_4082_qiubai: 2, char_4098_vvana: 2,
  char_4037_demetr: 2, char_4065_judge: 2, char_4010_etlchi: 2,
  char_4009_irene: 2, char_4177_brigid: 2, char_1012_skadi2: 2,
  char_350_surtr: 2,
  char_4193_lemuen: 2,
  char_4054_malist: 2,
  char_472_pasngr: 2,
};

const values = (entries) => Object.fromEntries((entries ?? []).map(({ key, value }) => [key, value]));

export const SELF_SELECTED_OUTSIDERS = {
  char_1035_wisdel: { defaultUniEquipId: 'uniequip_002_wisdel', bondIds: ['emptyShip'] },
  char_1041_angel2: { defaultUniEquipId: 'uniequip_002_angel2', bondIds: ['emptyShip'] },
  char_4152_morphs: { defaultUniEquipId: 'uniequip_002_morphs', bondIds: ['victoriaShip'] },
};

/** 自选外援不在商店名单中，养成状态取客户端的自选槽位。 */
export function withSelfSelectedOutsiders(mode, chars) {
  const charChessDataDict = { ...mode.charChessDataDict };
  const charShopChessDatas = { ...mode.charShopChessDatas };
  const shopIds = new Set(Object.values(charShopChessDatas).map((row) => row.tmplId || row.charId));
  for (const [id, { defaultUniEquipId, bondIds }] of Object.entries(SELF_SELECTED_OUTSIDERS)) {
    if (!chars[id] || shopIds.has(id)) continue;
    const normal = charChessDataDict.chess_char_6_diy1_a;
    const golden = charChessDataDict[normal.upgradeChessId];
    const chessId = `${id}_diy_a`;
    const goldenChessId = `${id}_diy_b`;
    const desc = chars[id].description;
    charChessDataDict[chessId] = { ...normal, bondIds, desc };
    charChessDataDict[goldenChessId] = { ...golden, desc };
    charShopChessDatas[chessId] = {
      charId: id, chessId, goldenChessId, chessLevel: 6, diyTiers: [5, 6],
      defaultSkillIndex: 2, defaultUniEquipId,
    };
  }
  return { ...mode, charChessDataDict, charShopChessDatas };
}

export function seasonMembership(mode) {
  const rows = Object.values(mode.charShopChessDatas)
    .map((row) => [row.tmplId || row.charId, row])
    // 商店占位行没有干员 ID，会折叠成字面量 "null"；保留形态 ID（如 amiya3）。
    .filter(([id, row]) => Boolean(id) && id !== 'null' && mode.charChessDataDict[row.chessId]);
  return Object.fromEntries(rows.map(([id, row]) => [id, mode.charChessDataDict[row.chessId].bondIds]));
}

export function kitsData(mode, chars, skills, equipment, moduleNames, roster) {
  const shops = new Map(Object.values(mode.charShopChessDatas)
    .map((row) => [row.tmplId || row.charId, row])
    .filter(([id]) => roster.has(id) && chars[id]));
  return Object.fromEntries([...shops].map(([id, shop]) => {
    const normal = mode.charChessDataDict[shop.chessId];
    const golden = mode.charChessDataDict[shop.goldenChessId];
    const character = chars[id];
    const attack = DETAILED_IDS.has(id) ? undefined : basicAttack(character);
    const modules = Object.fromEntries(Object.entries(moduleNames.equipDict)
      .filter(([key, entry]) => (entry.tmplId || entry.charId) === id && equipment[key])
      .map(([key, entry]) => [key, {
        name: entry.uniEquipName,
        type: entry.typeName2,
        stages: equipment[key].phases.map((phase) => values(phase.attributeBlackboard)),
      }]));
    // 天赋 blackboard：普通 / 精锐各取「已解锁的最高精英档 + 0 潜」候选。
    // 精英档位由 unlockCondition.phase 决定，天赋数值不在 skill blackboard 里。
    const talentBundle = (phase) => Object.fromEntries(
      (character.talents ?? []).flatMap(({ candidates }) => {
        const usable = candidates.filter((c) => c.requiredPotentialRank === 0 &&
          ['PHASE_0', 'PHASE_1', 'PHASE_2'].indexOf(c.unlockCondition.phase) <= phase);
        const best = usable.at(-1);
        return best ? [values(best.blackboard)] : [];
      }).flatMap((bb) => Object.entries(bb)),
    );
    const progress = ({ evolvePhase, charLevel }) => ({ elite: Number(evolvePhase.at(-1)), level: charLevel });
    const stackAttack = (entry) => {
      const rune = mode.garrisonDataDict[entry.garrisonIds[0]];
      const board = rune.blackboard;
      const { divide_num, atk } = values(board);
      const bonds = board.find(({ key }) => key === 'bond_id').valueStr.split(',');
      return { bonds, divisor: divide_num, attackPct: atk * 100 };
    };
    const usesStackAttack = ['char_4193_lemuen', 'char_4037_demetr', 'char_4065_judge', 'char_4009_irene'].includes(id);
    const garrison = (entry) => {
      if (id === 'char_1037_amiya3') {
        const front = mode.garrisonDataDict[entry.garrisonIds[0]].blackboard;
        const granted = front.find(({ key }) => key === 'give_garrison_id');
        const extra = values(mode.garrisonDataDict[granted.valueStr].blackboard);
        return { extra_cnt: extra.extra_cnt };
      }
      if (!['char_1040_blaze2', 'char_1038_whitw2', 'char_4244_tocka', 'char_4064_mlynar'].includes(id)) return {};
      const board = mode.garrisonDataDict[entry.garrisonIds[0]].blackboard;
      const granted = board.find((row) => row.key === 'give_garrison_id');
      const fields = values(granted ? mode.garrisonDataDict[granted.valueStr].blackboard : board);
      if (id === 'char_4064_mlynar') return { garrison_divisor: fields.divide_num, garrison_atk: fields.atk,
        garrison_hp: fields.max_hp, garrison_duration: fields.duration };
      return { bond_add_count: fields.bond_add_count, max_add_count_per_battle: fields.max_add_count_per_battle };
    };
    return [id, {
      tier: shop.chessLevel,
      ...(shop.diyTiers ? { diyTiers: shop.diyTiers } : {}),
      defaultModule: shop.defaultUniEquipId,
      defaultSkill: (shop.defaultSkillIndex ?? 0) + 1,
      moduleStage: golden.status.equipLevel,
      progress: { normal: progress(normal.status), golden: progress(golden.status) },
      ...(character.isNotObtainable ? { ownCultivation: 'none' } : {}),
      bonds: normal.bondIds,
      ...(id === 'char_1038_whitw2' && { teamTalentTargets: Object.entries(chars)
        .filter(([, row]) => row.nationId === 'siracusa').map(([key]) => key) }),
      ...(id === 'char_4064_mlynar' && { teamTalentTargets: Object.entries(chars)
        .filter(([, row]) => [row.mainPower ?? row, ...(row.subPower ?? [])]
          .some((faction) => faction.nationId === 'kazimierz')).map(([key]) => key) }),
      ...((id === 'char_1041_angel2' || id === 'char_4193_lemuen') && { teamTalentTargets: Object.entries(chars)
        .filter(([, row]) => [row.mainPower ?? row, ...(row.subPower ?? [])]
          .some((faction) => faction.nationId === 'laterano')).map(([key]) => key) }),
      ...(id === 'char_1012_skadi2' && { teamTalentTargets: Object.entries(chars)
        .filter(([, row]) => [row.mainPower ?? row, ...(row.subPower ?? [])]
          .some((faction) => faction.groupId === 'abyssal')).map(([key]) => key) }),
      traits: [normal.desc, golden.desc].map((s) => s.replace(/<\/?@[^>]+>|<\/>/g, '')),
      ...(usesStackAttack && { stackAttack: {
        normal: stackAttack(normal), golden: stackAttack(golden),
      } }),
      ...(attack ? { basicAttack: attack } : { talents: {
        normal: { ...talentBundle(NORMAL_TALENT_PHASE[id] ?? 0), ...garrison(normal) },
        golden: { ...talentBundle(2), ...garrison(golden) },
      } }),
      modules,
      skills: character.skills.map(({ skillId }) => [4, 7].map((rank) => {
        const level = skills[skillId].levels[rank - 1];
        const effects = values(level.blackboard);
        return {
          skillId, name: level.name, rank,
          duration: skillId === 'skchr_blaze2_1' ? effects.max_duration : skillId === 'skchr_blkkgt_3' ? 5 : skillId === 'skchr_irene_3' ? 4.1 : level.duration,
          spCost: level.spData.spCost, initSp: level.spData.initSp,
          spType: level.spData.spType, effects: attack ? {} : effects,
          ...(attack && { basic: basicSkill(level, effects, attack) }),
          ...(skillId === 'skchr_vvana_1' && { basic: { mode: 'nextAttack', atkScale: effects.atk_scale } }),
        };
      })),
    }];
  }));
}

/** 客户端触发方式独立于场景技能方案。没有列出的已知技能均为手动。 */
export function kitSkillActivation(kit, skills) {
  const ids = [...new Set(Object.values(kit).flatMap((row) => row.skills.map(([skill]) => skill.skillId)))].sort();
  return {
    automaticSkills: ids.filter((id) => skills[id]?.levels[3]?.skillType === 'AUTO'),
    passiveSkills: ids.filter((id) => skills[id]?.levels[3]?.skillType === 'PASSIVE'),
    ammoSkills: ids.filter((id) => skills[id]?.levels[3]?.durationType === 'AMMO'),
  };
}

export function publicKitSkills(kit) {
  return Object.entries(kit).flatMap(([operatorId, { skills, basicAttack }]) =>
    skills.flatMap((ranks, index) => ranks.map((skill) => {
      const e = skill.effects;
      const short = operatorId.split('_').at(-1);
      const swordScale = short === 'blkkgt' ? e.atk_scale_s1 ?? e.dot_scale ?? e.d_atk_scale : undefined;
      const atkScale = skill.basic?.atkScale ?? e['attack@atk_scale_s2'] ?? e['attack@atk_scale_s3'] ??
        e['attack@atk_scale_ol'] ?? e['attack@atk_scale_3'] ??
        e['attack@atk_scale'] ?? e.atk_scale ?? swordScale ?? 1;
      return {
        id: `${short}.s${index + 1}.r${skill.rank}`, operatorId,
        skillId: skill.skillId, name: `S${index + 1} ${skill.name}`,
        rank: skill.rank, duration: skill.duration, spCost: skill.spCost, initSp: skill.initSp,
        spRate: skill.spType === 'INCREASE_WITH_TIME' ? 1 : 0,
        atkScale: short === 'blaze2' && index !== 0 ? 1 : atkScale,
        damageType: skill.basic?.damageType ?? basicAttack?.activeDamageType ?? basicAttack?.damageType ??
          (['clemnt', 'acrbot', 'wisdel', 'angel2', 'svash2', 'demkni', 'tocka', 'mlynar', 'blkkgt', 'irene', 'brigid', 'lemuen'].includes(short) || short === 'qiubai' && index !== 2
            ? 'physical' : short === 'monstr' || short === 'skadi2' && index === 2 ? 'true' : 'arts'),
        atkPct: skill.basic?.atkPct ?? (e.atk ?? 0) * 100,
        aspd: short === 'slbell' || short === 'tocka' && index === 1 ? 0 : skill.basic?.aspd ?? e.attack_speed ?? 0,
        resPenFlat: e.magic_resist_penetrate_fixed ?? 0,
        attacksWhenInactive: skill.basic?.attacksWhenInactive ?? basicAttack?.attacksWhenInactive ??
          !['sbell2', 'cetsyr', 'monstr', 'mlynar', 'skadi2'].includes(short),
        effects: e,
      };
    })));
}

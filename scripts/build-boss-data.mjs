import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const [activityPath, enemyPath, levelsDir] = process.argv.slice(2);
if (!activityPath || !enemyPath || !levelsDir) {
  throw new Error('用法：node scripts/build-boss-data.mjs <activity_table.json> <enemy_database.json> <act3autochess 关卡目录>');
}
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const activity = read(activityPath).activity.AUTOCHESS.act3autochess.V3_1_1;
if (!activity) throw new Error('活动表缺少 1.0.1 赛季数据 V3_1_1');
const enemies = new Map(read(enemyPath).enemies.map(({ Key, Value }) => [Key, Value]));

// bossInfoDict 仅给出活动 ID，通过关卡的敌人引用关联实际实体。
const enemyIds = {
  boss_1: 'enemy_9013_acstmk', boss_2: 'enemy_9017_achunt', boss_3: 'enemy_9021_acduml',
  boss_4: 'enemy_1521_dslily', boss_6: 'enemy_9032_aclionk', boss_7: 'enemy_9033_acdeer',
  boss_8: 'enemy_9013_acstmk_2', boss_9: 'enemy_9017_achunt_2', boss_10: 'enemy_9021_acduml_2',
  boss_11: 'enemy_9029_acfnc', boss_12: 'enemy_9035_acspider', boss_13: 'enemy_9037_aceel',
  boss_14: 'enemy_9029_acfnc_2', boss_15: 'enemy_9035_acspider_2', boss_16: 'enemy_9037_aceel_2',
  boss_17: 'enemy_2124_dyjsfg',
};
const immunityFields = {
  stunImmune: 'stunned', silenceImmune: 'silenced', sleepImmune: 'asleep', frozenImmune: 'frozen',
  levitateImmune: 'levitated', disarmedCombatImmune: 'disarmed', fearedImmune: 'feared',
  palsyImmune: 'paralyzed', attractImmune: 'attracted', teleportImmune: 'teleported',
  groundBoundImmune: 'groundBound',
};
const modes = Object.values(activity.modeDataDict)
  .filter(({ modeId }) => /^mode_(single|multi)_/.test(modeId))
  .sort((a, b) => a.sortId - b.sortId)
  .map(({ modeId: id, name, modeType }) => ({ id, name, party: modeType === 'MULTI' ? 'multi' : 'single' }));

const physicalArts = ['physical', 'arts'];
const reduction = (damageScale, trigger) => ({ damageScale, trigger, types: physicalArts });

/** 触发条件来自敌人机制，能在客户端黑板取到的倍率均从该关卡的有效值读出。 */
function mechanics(id, hidden, value, skillValue) {
  switch (id) {
    case 'boss_1': case 'boss_8':
      return { defenses: [reduction(value('1.damage_scale'), { below: value('1.hp_ratio') })] };
    case 'boss_9':
      return {
        condition: { label: '其他铳或碎铳之簧仍在场', initial: true },
        defenses: [{ ...reduction(value('4.damage_scale')), condition: true }],
        note: '同伴存活由设定指定。追逐时的无敌与多目标伤害传递暂不结算。',
      };
    case 'boss_3': case 'boss_10':
      return { defenses: [{ trigger: { below: value('1.hp_ratio') }, dodge: value('1.prob'), types: physicalArts }] };
    case 'boss_4':
      return { note: '器官与阶段机制暂不结算。' };
    case 'boss_6':
      return {
        defenses: [{ trigger: { below: value('advance.hp_ratio') }, defScale: 1 + value('advance.def'),
          resFlat: value('advance.magic_resistance') }],
        note: `阶段血线加防和法抗已结算。护盾侧减伤 ${skillValue('store', 'damage_resistance') * 100}%、${skillValue('store', 'dynamic')} 点屏障与失衡状态暂不结算。`,
      };
    case 'boss_7':
      return { defenses: [reduction(1 - value('Madness.damage_resistance'), { below: 0.5 })],
        note: '按剩余生命触发低血量减伤。空间稳定设施与阶段无敌暂不结算。' };
    case 'boss_11': case 'boss_14':
      return {
        condition: { label: '输出受到冲击之械侧翼护甲影响', initial: false },
        defenses: [{ damageScale: value('Armor.damage_scale'), condition: true,
          ...(hidden ? {} : { trigger: { below: value('Armor.hp_ratio') } }) }],
        note: '输出方向由设定指定。冲击之械的召唤时点、移动和破甲暂不结算。',
      };
    case 'boss_12': case 'boss_15': {
      const step = value('Evade.hp_ratio');
      return { defenses: [{ trigger: { crossings: [1 - step, 1 - step * 2, 1 - step * 3],
        seconds: value('Evade.duration') }, dodge: value('Evade.prob'), types: physicalArts }] };
    }
    case 'boss_13': case 'boss_16':
      return {
        condition: { label: '鳍盾生效（未被阻挡）', initial: true },
        defenses: [{ ...reduction(1 - skillValue('ShieldGen', 'damage_resistance')), condition: true }],
        note: '鳍盾生效由设定指定。阻挡与重新生成鳍盾暂不模拟。',
      };
    case 'boss_17':
      return {
        condition: { label: '正在移动且未被阻挡', initial: true },
        defenses: [
          { ...reduction(1 - value('Huge.enemy_dyjsfg_high_damage_resistance.damage_resistance')), condition: true },
          { ...reduction(1 - value('Huge.enemy_dyjsfg_low_damage_resistance.damage_resistance')), condition: false },
        ],
        note: '移动或被阻挡状态由设定指定。状态持续时间抵抗暂不折算。',
      };
    default:
      return {};
  }
}

function resolveVariant(bossId, hidden, enemyId, levelFile) {
  const { enemyDbRefs } = read(join(levelsDir, levelFile));
  const spawn = enemyDbRefs.find((ref) => ref.id === enemyId);
  const base = enemies.get(enemyId)?.find((entry) => entry.level === spawn?.level)?.enemyData;
  if (!spawn || !base) throw new Error(`缺少 ${levelFile} 的 ${enemyId} 配置`);
  const override = spawn.overwrittenData;
  const attr = (key) => {
    const field = override?.attributes?.[key];
    return field?.m_defined ? field.m_value : base.attributes[key]?.m_value;
  };
  const talents = new Map([...(base.talentBlackboard ?? []), ...(override?.talentBlackboard ?? [])]
    .map(({ key, value }) => [key, value]));
  const skills = new Map([...(base.skills ?? []), ...(override?.skills ?? [])]
    .map(({ prefabKey, blackboard }) => [prefabKey, new Map(blackboard?.map(({ key, value }) => [key, value]))]));
  const required = (value, key) => {
    if (!Number.isFinite(value)) throw new Error(`${enemyId} 在 ${levelFile} 缺少 ${key}`);
    return value;
  };
  const value = (key) => required(talents.get(key), key);
  const skillValue = (skill, key) => required(skills.get(skill)?.get(key), `${skill}.${key}`);
  return {
    name: base.name.m_value,
    variant: {
      levelFile,
      def: attr('def'), res: attr('magicResistance'), elementRes: attr('epDamageResistance') ?? 0,
      ...(attr('epResistance') ? { elementBuildupRes: attr('epResistance') } : {}),
      immunities: Object.entries(immunityFields).filter(([field]) => attr(field)).map(([, immunity]) => immunity),
      ...mechanics(bossId, hidden, value, skillValue),
    },
  };
}

const bosses = Object.values(activity.bossInfoDict).sort((a, b) => a.sortId - b.sortId).map((info) => {
  const { bossId: id, isHidingBoss: hidden, bloodDataDict } = info;
  const enemyId = enemyIds[id];
  if (!enemyId) throw new Error(`缺少 ${id} 的关卡敌人映射`);
  const hpByMode = {};
  const variants = {};
  let name;
  for (const mode of modes) {
    const rounds = Object.values(activity.battleDataDict[mode.id] ?? {}).flat();
    const levels = new Set(rounds.filter((entry) => entry.bossId === id)
      .map(({ levelId }) => basename(levelId).toLowerCase() + '.json'));
    if (!levels.size) continue;
    if (levels.size !== 1) throw new Error(`${mode.id} 有多个 ${id} 关卡`);
    const [levelFile] = levels;
    const hp = bloodDataDict[mode.id];
    if (!(hp > 0)) throw new Error(`缺少 ${id} / ${mode.id} 的生命值`);
    hpByMode[mode.id] = hp;
    const previous = variants[mode.party];
    if (previous) {
      if (previous.levelFile !== levelFile) throw new Error(`${id} 的 ${mode.party} 使用了多个不同关卡`);
      continue;
    }
    const decoded = resolveVariant(id, hidden, enemyId, levelFile);
    name = decoded.name;
    variants[mode.party] = decoded.variant;
  }
  if (!variants.single || !variants.multi) throw new Error(`${id} 缺少单人或多人关卡`);
  return { id, enemyId, name, hidden, hpByMode, variants };
});

const out = new URL('../src/data/json/bosses.json', import.meta.url);
writeFileSync(out, JSON.stringify({ modes, bosses }, null, 2) + '\n');
console.log(`已生成 ${bosses.length} 个领袖、${modes.length} 档难度`);

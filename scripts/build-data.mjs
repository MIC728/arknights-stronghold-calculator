#!/usr/bin/env node
/**
 * 生成 src/data/json/*.json
 *
 * 输入（原始档案目录通过 --tables 指定，默认为 data/raw）：
 *   --activity   activity_table.json   (autoChessData: 盟约/装备/常量)
 *   --chars      character_table.json  (干员面板)
 *   --char-patches char_patch_table.json (升变形态)
 *   --meta       assets/operators/pack/meta.json (156 人名单与别名)
 *   --equpng     assets/equipment 目录  (检查装备图标覆盖)
 *   --out        输出目录，同时读取已有数据保留外援与轮替干员
 *
 * 输出：src/data/json/{covenants,equipment,operators,operator-stats,mode-constants}.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { kitsData, kitSkillActivation, publicKitSkills, seasonMembership, SELF_SELECTED_OUTSIDERS,
  withSelfSelectedOutsiders } from './kits-data.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
// 没有商店行的外援配装只能从现有数据保留；重建时不允许静默丢失。
const OUTSIDER_KIT_IDS = new Set(['char_4182_oblvns', ...Object.keys(SELF_SELECTED_OUTSIDERS)]);

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const OUT = path.resolve(arg('out', path.join(ROOT, 'src', 'data', 'json')));

const TABLES = path.resolve(arg('tables', path.join(ROOT, 'data', 'raw')));
const SRC_ACTIVITY = arg('activity', path.join(TABLES, 'activity_table.json'));
const SRC_CHARS = arg('chars', path.join(TABLES, 'character_table.json'));
const SRC_CHAR_PATCHES = arg('char-patches', path.join(path.dirname(SRC_CHARS), 'char_patch_table.json'));
const SRC_META = arg('meta', path.join(ROOT, 'assets', 'operators', 'pack', 'meta.json'));
const SRC_EQUPNG = arg('equpng', path.join(ROOT, 'assets', 'equipment'));
const SRC_SKILLS = arg('skills', path.join(TABLES, 'skill_table.json'));
const SRC_BATTLE_EQUIP = arg('battle-equip', path.join(TABLES, 'battle_equip_table.json'));
const SRC_MODULES = arg('modules', path.join(TABLES, 'uniequip_table.json'));

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (name, obj) => {
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, name);
  fs.writeFileSync(file, JSON.stringify(obj, null, 1), 'utf8');
  return { file, bytes: fs.statSync(file).size };
};

// ---------------------------------------------------------------- 盟约效果
// 形式：mods 里 c = 常数，per = 每层系数，最终值 = c + per × stacks
// 全部来自 PRTS「卫戍协议·规程/PRTS盟约记录」的原文公式。
// verified=false 表示「数值来源可靠，但乘区归属是我推断的」。
const COVENANT_EFFECTS = {
  yanShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'atkPct', c: 23, per: 0.9, scope: 'self' }] }] },
  sargonShip: { verified: true, hooks: [] },
  victoriaShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'damageMult', c: 1.25, per: 0.008, scope: 'self' }] }] },
  kjeragShip: {
    verified: true,
    // 实战默认 100% 寒冷覆盖（谢拉格体系自带挂寒冷），直接吃「对寒冷/冻结」分支：
    // 伤害提升至 (135 + 1×层数)%。125% 基础分支不再单独保留。
    hooks: [
      { when: 'resolve', mods: [{ k: 'damageMult', c: 1.35, per: 0.01, scope: 'self', group: 'kjerag' }] },
    ],
  },
  egirShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'hpPct', c: 35, per: 1, scope: 'self' }] }] },
  // 部署相关属性与六人附伤在 covenant-state.ts 和 battle.ts 结算。
  siracusaShip: { verified: true, hooks: [] },
  kazimierzShip: { verified: true, hooks: [] },
  ursusShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'atkPct', c: 35, per: 0.75, scope: 'self' }, { k: 'hpPct', c: 10, per: 0.3, scope: 'self' }] }] },
  iberiaShip: { verified: true, hooks: [] },
  lethaniaShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'atkPct', c: 30, per: 1, scope: 'self' }] }] },
  docShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'healPct', c: 16, per: 0.12, scope: 'team' }] }] },
  preciShip: {
    verified: true,
    hooks: [
      { when: 'resolve', mods: [{ k: 'atkPct', c: 10, per: 1.2, scope: 'self' }] },
      { when: 'resolve', if: { contributors: 3 }, mods: [{ k: 'ignoreDefPct', value: 30, scope: 'self' }] },
    ],
  },
  swiftShip: { verified: true, hooks: [] },
  skillfulShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'aspd', c: 10, per: 1, scope: 'self' }] }] },
  steadShip: {
    verified: true,
    hooks: [
      { when: 'resolve', mods: [{ k: 'hpPct', c: 25, per: 1.2, scope: 'team' }] },
      {
        when: 'targetDebuff',
        if: { contributors: 3 },
        debuff: {
          k: 'fragility',
          value: 40,
          uptime: { mode: 'never' },
        },
        note: '仅在敌人攻击坚守干员后触发（持续5秒）；木桩目标下不成立，需手动设置覆盖率',
      },
    ],
  },
  deputShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'defPct', c: 15, per: 1.2, scope: 'team' }] }] },
  visiShip: { verified: true, hooks: [] },
  miraShip: { verified: true, hooks: [] },
  investShip: { verified: true, hooks: [] },
  raidShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'atkPct', c: 25, per: 1, scope: 'self' }] }] },
  indomShip: { verified: true, hooks: [] },
  maniShip: { verified: true, hooks: [] },
  emptyShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'damageMult', c: 1.2, per: 0, scope: 'self' }] }] },
  soloShip: { verified: true, hooks: [{ when: 'resolve', mods: [{ k: 'atkPct', c: 60, per: 0, scope: 'self' }] }] },
  suntShip: { verified: true, hooks: [{ when: 'resolve', if: { goldenCount: 2 }, mods: [{ k: 'atkPct', c: 30, per: 0, scope: 'self' }] }] },
  arcaneShip: { verified: true, needsModel: true, hooks: [{ when: 'perDamage', additional: { type: 'arts', atkScale: { c: 0.2, per: 0.004 } } }] },
  lateranoShip: { verified: false, hooks: [] },
};

// ---------------------------------------------------------------- 装备效果
const EQUIPMENT_EFFECTS = {
  维式重锤: [{ grade: 1, mods: [{ k: 'atkPct', value: 15 }] }, { grade: 2, mods: [{ k: 'atkPct', value: 25 }] }],
  坚守盾牌: [{ grade: 1, mods: [{ k: 'defPct', value: 20 }] }, { grade: 2, mods: [{ k: 'defPct', value: 35 }] }],
  源石溶剂: [{ grade: 1, mods: [{ k: 'atkPct', value: 40 }] }, { grade: 2, mods: [{ k: 'atkPct', value: 60 }] }],
  战栗维式重锤: [
    { grade: 1, mods: [{ k: 'atkPct', value: 20 }] },
    { grade: 2, mods: [{ k: 'atkPct', value: 35 }] },
  ],
  坚固维式重锤: [{ grade: 1, mods: [{ k: 'atkPct', value: 25 }] }, { grade: 2, mods: [{ k: 'atkPct', value: 45 }] }],
  加速维式重锤: [{ grade: 1, mods: [{ k: 'atkPct', value: 25 }, { k: 'aspd', value: 30 }] }, { grade: 2, mods: [{ k: 'atkPct', value: 45 }, { k: 'aspd', value: 30 }] }],
  灼燃维式重锤: [30, 50].map((value, i) => ({
    grade: i + 1, mods: [{ k: 'atkPct', value }],
    effects: [{ trigger: 'afterDamage', kind: 'burningFromArts', ratio: 0.1 }],
  })),
  迅捷作战粮: [3, 6].map((spPerMember, i) => ({
    grade: i + 1, mods: [], effects: [{ trigger: 'deploy', kind: 'spBySharedCovenant', spPerMember }],
  })),
  动能单手弩: [1, 2].map((grade) => ({
    grade, mods: [],
    effects: [{ trigger: 'beforeDamage', kind: 'attackPower', proc: { probability: 0.3, multiplier: 1.3 } }],
  })),
  电流维式重锤: [
    { grade: 1, mods: [
      { k: 'atkPct', value: 30 },
      { k: 'ignoreDefPct', value: 30, coverage: 'paralysis' },
    ] },
    { grade: 2, mods: [
      { k: 'atkPct', value: 50 },
      { k: 'ignoreDefPct', value: 30, coverage: 'paralysis' },
    ] },
  ],
  阿戈尔重刃: [{ grade: 1, mods: [{ k: 'atkPct', value: 40 }, { k: 'aspd', value: -10 }] }, { grade: 2, mods: [{ k: 'atkPct', value: 60 }, { k: 'aspd', value: -10 }] }],
  双模机械臂: [
    { grade: 1, mods: [{ k: 'atkPct', value: 30 }], effects: [{ trigger: 'passive', kind: 'weakness' }] },
    { grade: 2, mods: [{ k: 'atkPct', value: 50 }], effects: [{ trigger: 'passive', kind: 'weakness' }] },
  ],
  天马之枪: [{ grade: 1, mods: [{ k: 'atkPct', value: 50 }] }, { grade: 2, mods: [{ k: 'atkPct', value: 50 }] }],
  汲取者之心: [
    { grade: 1, mods: [{ k: 'atkPct', value: 30 }, { k: 'aspd', value: 30 }] },
    { grade: 2, mods: [{ k: 'atkPct', value: 30 }, { k: 'aspd', value: 30 }] },
  ],
  叙拉古正装: [{ grade: 1, mods: [{ k: 'aspd', value: 15 }] }, { grade: 2, mods: [{ k: 'aspd', value: 25 }] }],
  // ---- 单调叠层类：v = per × min(cap, 层数)，层数由引擎提供 ----
  汲取者之镰: [{ grade: 1, mods: [
    { k: 'atkPct', value: 30, skillDouble: true },
    { k: 'aspd', value: 30, skillDouble: true },
  ] }],
  佣兵名牌: [
    { grade: 1, mods: [
      { k: 'atkPct', value: 0, ramp: { source: 'activeCovenant', per: 6, cap: 8 } },
      { k: 'hpPct', value: 0, ramp: { source: 'activeCovenant', per: 6, cap: 8 } },
    ] },
    { grade: 2, mods: [
      { k: 'atkPct', value: 0, ramp: { source: 'activeCovenant', per: 12, cap: 8 } },
      { k: 'hpPct', value: 0, ramp: { source: 'activeCovenant', per: 12, cap: 8 } },
    ] },
  ],
  灵巧涡轮手套: [
    { grade: 1, mods: [{ k: 'aspd', value: 0, ramp: { source: 'second', per: 2, cap: 20 } }] },
    { grade: 2, mods: [{ k: 'aspd', value: 0, ramp: { source: 'second', per: 3, cap: 20 } }] },
  ],
  炎国短刀: [
    { grade: 1, mods: [{ k: 'atkPct', value: 0, ramp: { source: 'skillCast', per: 5, cap: 10 } }] },
    { grade: 2, mods: [{ k: 'atkPct', value: 0, ramp: { source: 'skillCast', per: 8, cap: 10 } }] },
  ],
  动能加速器: [
    { grade: 1, mods: [{ k: 'aspd', value: 0, ramp: { source: 'attackOrHeal', per: 2, cap: 60 } }] },
    { grade: 2, mods: [{ k: 'aspd', value: 0, ramp: { source: 'attackOrHeal', per: 2, cap: 60 } }] },
  ],
  动能轰击弩: [{
    grade: 1,
    mods: [{ k: 'aspd', value: 0, ramp: { source: 'attack', per: 2, cap: 60 } }],
    effects: [
      { trigger: 'beforeDamage', kind: 'attackPower', proc: { probability: 0.3, multiplier: 1.3 } },
      // PRTS/客户端：攻速叠满后每次攻击 30% 概率对范围内随机敌人造成 100% 攻击力物理伤害。
      { trigger: 'afterDamage', kind: 'splashProc', probability: 0.3, atkScale: 1, requiresAttacks: 60,
        modelId: 'equip:gear_动能轰击弩.splash' },
    ],
  }],
  // 条件型加伤：无法逐帧模拟，折成「覆盖率 × 增伤」的静态乘区（默认覆盖率 100%）。
  瓶装烈性反应: [
    { grade: 1, mods: [{ k: 'damageMult', value: 1.3, coverage: 'elementBurst' }] },
    { grade: 2, mods: [{ k: 'damageMult', value: 1.5, coverage: 'elementBurst' }] },
  ],
  驱逐者警棍: [
    { grade: 1, mods: [{ k: 'damageMult', value: 1.3, coverage: 'abnormal' }] },
    { grade: 2, mods: [{ k: 'damageMult', value: 1.3, coverage: 'abnormal' }] },
  ],
  驱逐者防暴装备: [{ grade: 1, mods: [{ k: 'damageMult', value: 1.3, coverage: 'abnormal' }] }],
  // 变形同构体本身无数值，只把「另一件装备的户口」转给携带者（见 membership）。
  变形同构体: [{ grade: 1, mods: [] }],
  // 终极维式重锤：特殊效果与 +20%/种 由 resolve 阶段读取场上装备计算。
  终极维式重锤: [{ grade: 1, mods: [] }],
  // 伊比利亚骨刺刀：每次造成伤害后追加 25% 攻击力的法术伤害；金档 2 次。
  伊比利亚骨刺刀: [
    { grade: 1, mods: [], effects: [
      { trigger: 'afterDamage', kind: 'additionalHit', atkScale: 0.25, damageType: 'arts',
        modelId: 'equip:gear_伊比利亚骨刺刀' },
    ] },
    { grade: 2, mods: [], effects: [
      { trigger: 'afterDamage', kind: 'additionalHit', atkScale: 0.25, damageType: 'arts',
        modelId: 'equip:gear_伊比利亚骨刺刀' },
      { trigger: 'afterDamage', kind: 'additionalHit', atkScale: 0.25, damageType: 'arts',
        modelId: 'equip:gear_伊比利亚骨刺刀' },
    ] },
  ],
  // 常驻被动：直接改引擎的技力/攻速状态。
  萨尔贡浓茶: [
    { grade: 1, mods: [], effects: [{ trigger: 'passive', kind: 'spRegen', perSecond: 0.15 }] },
    { grade: 2, mods: [], effects: [{ trigger: 'passive', kind: 'spRegen', perSecond: 0.25 }] },
  ],
  可靠怀表: [
    { grade: 1, mods: [], effects: [
      { trigger: 'passive', kind: 'costPct', pct: 0.2 },
      { trigger: 'passive', kind: 'skillAspd', aspd: -25 },
    ] },
    { grade: 2, mods: [], effects: [
      { trigger: 'passive', kind: 'costPct', pct: 0.4 },
      { trigger: 'passive', kind: 'skillAspd', aspd: -25 },
    ] },
  ],
  // 理想目标距离口径；每件狙击镜独立乘算。
  精准狙击镜: [
    { grade: 1, mods: [{ k: 'damageMultIndependent', value: 1.3 }] },
    { grade: 2, mods: [{ k: 'damageMultIndependent', value: 1.5 }] },
  ],
  // PRTS/客户端：15 秒后每 0.5 秒衰减 -0.04（金 -0.07），最低回到 1.0。
  卡西米尔竞技旗: [
    { grade: 1, mods: [{ k: 'damageMult', value: 1.35, decay: { start: 15, step: 0.5, perStep: -0.04, floor: 1 } }] },
    { grade: 2, mods: [{ k: 'damageMult', value: 1.6, decay: { start: 15, step: 0.5, perStep: -0.07, floor: 1 } }] },
  ],
  乌萨斯呼吸器: [{ grade: 1, mods: [{ k: 'atkPct', value: 20 }] }, { grade: 2, mods: [{ k: 'atkPct', value: 30 }] }],
  歌利亚头盔: [{ grade: 1, mods: [{ k: 'hpPct', value: 25 }] }, { grade: 2, mods: [{ k: 'hpPct', value: 45 }] }],
  天马之盔: [{ grade: 1, mods: [{ k: 'hpPct', value: 60 }] }, { grade: 2, mods: [{ k: 'hpPct', value: 60 }] }],
  蜂鸣器: [{ grade: 1, mods: [{ k: 'hpPct', value: 40 }] }, { grade: 2, mods: [{ k: 'hpPct', value: 60 }] }],
  雪祀之衣: [{ grade: 1, mods: [{ k: 'hpPct', value: 15 }] }, { grade: 2, mods: [{ k: 'hpPct', value: 25 }] }],
  聚合急救箱: [{ grade: 1, mods: [] }, { grade: 2, mods: [] }],
  // PRTS：造成非附加伤害时额外造成 30% 攻击力真实伤害；ADDITION 不再触发。
  天马之耀: [{ grade: 1, mods: [{ k: 'hpPct', value: 60 }, { k: 'atkPct', value: 50 }], effects: [
    { trigger: 'afterDamage', kind: 'additionalHit', atkScale: 0.3, damageType: 'true',
      modelId: 'equip:gear_天马之耀' },
  ] }],
};

const UNMODELED_EQUIPMENT_EFFECTS = {
  盟约之币: ['装备时销毁，普通／金色分别获得 1／2 资金'],
  奥术法阵: ['普通／金色分别增加 20／30 法术抗性，攻击使目标沉默 5 秒'],
  坚固维式重锤: ['首次致命伤害时的不死'],
  叙拉古正装: ['两侧队友攻速'],
  乌萨斯呼吸器: ['阻挡数增加与再部署叠加'],
  歌利亚头盔: ['前方空位时的生命上限'],
  汲取者之心: ['生命流失及组合装备'],
  天马之枪: ['组合装备'],
  天马之盔: ['组合装备'],
  天马之耀: ['每秒恢复 8% 最大生命'],
  源石溶剂: ['持续生命流失'],
  聚合急救箱: ['低血量首次触发的治疗'],
  蜂鸣器: ['更容易受到攻击'],
  雪祀之衣: ['阻挡数及索敌优先级变化'],
  // 下面几件已建模主体，仅剩无法在本模型内表达的附属段。
  汲取者之镰: ['每秒流失 1% 最大生命', '吸血'],
  灵巧涡轮手套: ['受到伤害时失去叠层'],
  驱逐者防暴装备: ['异常状态时长 +100%', '异常状态传递'],
  驱逐者瓦斯: ['异常状态时长 +100%（控制，不影响直伤）'],
};

// 对 DPS 没有直接影响的装备：不产出 warning；已建模的数值仍保留。
// 明确影响 DPS 的装备（乌萨斯呼吸器/叙拉古正装/天马组合/卫戍推荐信等）不在本表。
const SILENT_EQUIPMENT = new Set([
  'M3茧甲', '一次性促销券', '不屈弹射器', '不退者之盾', '不退者力场', '不退者卫护系统',
  '人事部文档', '人事部记录', '伪装服', '信标', '定期存折', '寻呼模块', '护盾无人机',
  '投机骰子', '拟态物质', '汲取者之喙', '盟约之币', '突袭手雷', '简易通讯机',
  '精打细算玩偶', '紧急调度券', '聚合急救箱', '虹彩活血饮料', '蜂鸣器', '见钱眼开玩偶',
  '驮兽储蓄罐', '驱逐者瓦斯', '奥术法阵', '坚固维式重锤', '天马之耀', '歌利亚头盔',
  '源石溶剂', '汲取者之镰', '雪祀之衣', '变形同构体', '终极维式重锤',
  '汲取者之心', '博士投影',
]);

// ---------------------------------------------------------------- 外援（训练场卡）
/**
 * 把「只存在于训练场」的棋子卡补进正式赛程数据。
 *
 * 背景：赤刃明霄陈不在正式赛程主表，只出现在 V3_1.trainingData.charShopChessDatas。
 * 主表里的 chess_char_6_01_a 是 thorn2（同一个 chessId 在两套表里指向不同干员），
 * 因此必须从 trainingData 读取她的棋子数据，并用独立 key 写入，绝不能覆盖主表行。
 *
 * 覆盖内容（evidence：activity_table V3_1.trainingData.charShopChessDatas.charId）：
 *   bondIds: ['yanShip']             —— 炎户口
 *   garrisonIds: ['garrison_40_a']   —— char_attribute_mul atk/max_hp ×1.3（精锐 ×1.6）
 *   desc: 攻击力和生命值 +30% / +60%  —— 不是「<战斗中>」卫戍特质，所以只进 traits 文本，
 *                                      不参与 char_attribute_mul 的相乘（卫戍特质才这么做）
 *   defaultSkillIndex 未改，仍取主表链路的默认值
 *
 * 返回一个只多出「外援行」的浅拷贝，主表对象不被修改。
 */
function withTrainingOutsiders(season) {
  const training = season.trainingData || {};
  const trainingShops = training.charShopChessDatas || {};
  const trainingChess = training.charChessDataDict || {};
  const mainCharIds = new Set(Object.values(season.charShopChessDatas || {}).map((row) => row.charId));
  const extraRows = Object.entries(trainingShops)
    .filter(([, row]) => row.charId && !mainCharIds.has(row.charId));
  if (!extraRows.length) return season;
  const charChessDataDict = { ...season.charChessDataDict };
  const charShopChessDatas = { ...season.charShopChessDatas };
  for (const [key, row] of extraRows) {
    const normal = trainingChess[row.chessId] ?? season.charChessDataDict[row.chessId];
    const golden = trainingChess[row.goldenChessId] ?? season.charChessDataDict[row.goldenChessId];
    if (!normal || !golden) throw new Error(`外援缺少棋子数据：${key}`);
    // 训练场行可能与正式赛程共用 chessId（如赤刃明霄陈与引星棘刺）；
    // 商店和数据都改用独立 key，避免把主表干员的配装覆盖掉。
    const shopKey = `${key}__training_${row.charId}`;
    const normalId = `${shopKey}_normal`;
    const goldenId = `${shopKey}_golden`;
    charChessDataDict[normalId] = normal;
    charChessDataDict[goldenId] = golden;
    charShopChessDatas[shopKey] = { ...row, chessId: normalId, goldenChessId: goldenId };
  }
  return { ...season, charChessDataDict, charShopChessDatas };
}

/**
 * 外援与轮替干员可能没有现役商店行。保留已有配装供旧编队读取。
 * 其他条目一旦减少就直接失败，
 * 避免再次出现“重建数据静默丢掉现有配装”。
 */
function preserveUnshoppedKits(kits, rotatedIds) {
  const previousPath = path.join(OUT, 'operator-kits.json');
  if (!fs.existsSync(previousPath)) return;
  const previous = readJson(previousPath).operators ?? {};
  for (const id of [...OUTSIDER_KIT_IDS, ...rotatedIds]) {
    if (!Object.hasOwn(kits, id) && previous[id]) kits[id] = previous[id];
  }
  const lost = Object.keys(previous).filter((id) => !Object.hasOwn(kits, id));
  if (lost.length) throw new Error(`生成结果会丢失现有配装：${lost.join('、')}`);
}

/** 外援没有商店行，membership 也要保留现有条目，否则重建会把户口一起删掉。 */
function preserveUnshoppedOutsiderMembership(membership, rotatedIds) {
  const previousPath = path.join(OUT, 'membership.json');
  if (!fs.existsSync(previousPath)) return;
  const previous = readJson(previousPath).membership ?? {};
  for (const id of OUTSIDER_KIT_IDS) {
    if (!Object.hasOwn(membership, id) && previous[id]) membership[id] = previous[id];
  }
  const lost = Object.keys(previous).filter((id) => !rotatedIds.has(id) && !Object.hasOwn(membership, id));
  if (lost.length) throw new Error(`生成结果会丢失现有户口：${lost.join('、')}`);
}

// ---------------------------------------------------------------- build
function main() {
  const activity = readJson(SRC_ACTIVITY);
  const ac = activity.autoChessData;
  if (!ac) throw new Error('activity_table.json 缺少 autoChessData');
  const meta = readJson(SRC_META);
  const patchChars = fs.existsSync(SRC_CHAR_PATCHES) ? readJson(SRC_CHAR_PATCHES).patchChars : {};
  const chars = { ...readJson(SRC_CHARS), ...patchChars };
  const season = activity.activity.AUTOCHESS.act3autochess.V3_1_1;
  if (!season) throw new Error('活动表缺少 1.0.1 赛季数据 V3_1_1');
  const shopRows = Object.values(season.charShopChessDatas);
  const shopIds = new Set(shopRows.map((row) => row.tmplId || row.charId));
  const replacedForms = new Set(shopRows
    .filter(({ charId, tmplId }) => tmplId && chars[tmplId] && !shopIds.has(charId))
    .map(({ charId }) => charId));
  const activeIds = new Set(meta.operators
    .map(({ id }) => id)
    .filter((id) => !replacedForms.has(id) && (!Object.hasOwn(patchChars, id) || shopIds.has(id))));
  const previousOperators = path.join(OUT, 'operators.json');
  const rotatedOperators = fs.existsSync(previousOperators)
    ? readJson(previousOperators).operators
      .filter(({ id, rotatedOut }) => (rotatedOut || replacedForms.has(id)) && !activeIds.has(id))
      .map((operator) => ({ ...operator, rotatedOut: true }))
    : [];
  const rotatedIds = new Set(rotatedOperators.map(({ id }) => id));
  // 外援（训练场卡）：正式赛程的 charShopChessDatas 里没有这些干员，他们只出现在
  // V3_1.trainingData。赤刃明霄陈（char_1050_chen3）就是其中之一——正式赛程把她当外援，
  // 训练场的棋子卡才是旁路来源，也是「有炎户口、无卫戍特质」的唯一证据。
  // 这里把训练场的棋子卡补进正式赛程，供 kitsData / seasonMembership 统一读取。
  const seasonForKits = withTrainingOutsiders(withSelfSelectedOutsiders(season, chars));
  const skills = readJson(SRC_SKILLS);
  const kits = kitsData(seasonForKits,
    chars, skills, readJson(SRC_BATTLE_EQUIP), readJson(SRC_MODULES),
    activeIds);
  preserveUnshoppedKits(kits, rotatedIds);
  const membership = seasonMembership(seasonForKits);
  for (const id of rotatedIds) delete membership[id];
  preserveUnshoppedOutsiderMembership(membership, rotatedIds);

  // 顶层 autoChessData.bondInfoDict 比本季 V3_1.bondInfoDict 多一条 lateranoShip（拉特兰）：
  // 本季没有该盟约、hooks 为空。保持原有顺序，只剔除本季不存在的 id。
  const seasonBonds = season.bondInfoDict || {};
  const bond = Object.fromEntries(
    Object.entries(ac.bondInfoDict || {}).filter(
      ([id]) => !Object.keys(seasonBonds).length || Boolean(seasonBonds[id]),
    ),
  );
  const bonds = Object.entries(bond).map(([id, v]) => {
    const eff = COVENANT_EFFECTS[id] || {};
    return {
      id,
      name: v.name,
      icon: v.icon,
      // 核心盟约需要 3 人；附加盟约 1~3 人，具体人数在 effects 里
      category: v.bondType === 'CORE' || /Ship/.test(id) ? 'core' : 'extra',
      hooks: eff.hooks || [],
      needsModel: eff.needsModel === true,
      verified: eff.verified ?? false,
    };
  });

  // 阵营核心盟约是 3 人，附加盟约按 wiki：精准/灵巧/坚守/助力/远见/奇迹/突袭/不屈/聚合/奥术=2，调和/独行=1，绝技/协防干员=2，投资人=3
  const EXTRA_ACTIVATE = {
    preciShip: 2, swiftShip: 2, skillfulShip: 2, steadShip: 2, deputShip: 2,
    visiShip: 2, miraShip: 2, investShip: 3, raidShip: 2, indomShip: 2,
    maniShip: 1, emptyShip: 2, soloShip: 1, suntShip: 2, docShip: 2, arcaneShip: 2,
  };
  for (const b of bonds) {
    const extra = EXTRA_ACTIVATE[b.id];
    b.activateCount = extra ?? 3;
    b.category = extra ? 'extra' : 'core';
  }

  // 英雄策略（band，effectType = BAND_SKILL）不是装备，之前 61 条被当成「专属装备」
  // 混进 equipment.json。这里单独输出 bands.json 保留原始数据，装备表只留真正的装备。
  const bands = Object.entries(ac.bandDataDict || {}).map(([id, v]) => ({
    id,
    name: v.bandName,
    icon: v.bandIconId,
  }));

  const shopEquipment = Object.values(season.trapShopChessDatas).filter((item) => item.itemType === 'EQUIP');
  const equipmentNames = shopEquipment.map(({ trapId }) => {
    const effect = season.effectInfoDataDict[`eff_${trapId.split('_').at(-1)}`];
    if (effect?.effectType !== 'EQUIP' || !effect.effectName) throw new Error(`缺少装备效果：${trapId}`);
    return effect.effectName;
  });
  if (new Set(equipmentNames).size !== shopEquipment.length) throw new Error('装备名称重复');
  if (fs.existsSync(SRC_EQUPNG)) {
    const icons = new Set(fs.readdirSync(SRC_EQUPNG));
    const missing = equipmentNames.filter((name) => !icons.has(`${name}.png`));
    if (missing.length) console.warn(`缺少装备图标：${missing.join('、')}`);
  }
  // 装备名 → 户口（giveBondId）。trapShopChessDatas 只有 shop 信息，
  // giveBondId 在 trapChessDataDict 上，靠 effectId 回查名称。
  const equipmentBond = {};
  for (const t of Object.values(season.trapChessDataDict || {})) {
    if (t.itemType !== 'EQUIP' || !t.giveBondId) continue;
    const name = season.effectInfoDataDict?.[t.effectId]?.effectName;
    if (name) equipmentBond[name] = t.giveBondId;
  }
  // 客户端 effectInfoDataDict 的 eff_acarmXXX / eff_acgarmXXX 是基础/金两档。
  // 生成器全量检查：基础与金描述不同的装备必须有两档，不再逐件手补。
  const stripTags = (text) => text.replace(/<[^>]+>/g, '');
  // 游戏内描述原文（保留 <@ba.vup> 之类的富文本标记），按 基础/金色 分档。
  // UI hover 直接展示 effectDesc，与游戏内文本完全一致。
  const descByName = new Map();
  for (const [id, effect] of Object.entries(season.effectInfoDataDict || {})) {
    const match = id.match(/^eff_(acg|ac)arm\d+$/);
    if (!match || effect.effectType !== 'EQUIP' || !effect.effectName) continue;
    if (!effect.effectDesc) continue;
    const bucket = descByName.get(effect.effectName) ?? {};
    if (match[1] === 'acg') bucket.gold = effect.effectDesc;
    else bucket.basic = effect.effectDesc;
    descByName.set(effect.effectName, bucket);
  }
  const goldDiff = new Map();
  for (const [name, { basic, gold }] of descByName) goldDiff.set(name, { basic, gold });
  const generic = equipmentNames.sort().map((name) => {
    let tiers = EQUIPMENT_EFFECTS[name] || [];
    const unmodeled = [...(UNMODELED_EQUIPMENT_EFFECTS[name] ?? [])];
    const silent = SILENT_EQUIPMENT.has(name);
    const diff = goldDiff.get(name);
    if (diff && diff.basic !== diff.gold && !tiers.some((tier) => tier.grade === 2)) {
      const fallback = tiers.at(-1) ?? { grade: 1, mods: [], effects: [] };
      tiers = [...(tiers.length ? tiers : [fallback]), { ...fallback, grade: 2 }];
      if (!tiers[0].mods?.length && !tiers[0].effects?.length) unmodeled.push(`基础：${stripTags(diff.basic ?? '')}`);
      unmodeled.push(`金档：${stripTags(diff.gold)}（未单独建模，按基础档估算）`);
    }
    return {
      id: `gear_${name}`,
      name,
      category: 'generic',
      tiers,
      needsModel: silent ? false : tiers.length === 0 || unmodeled.length > 0 ||
        tiers.every((tier) => !tier.mods?.length && !tier.effects?.length),
      ...(descByName.has(name)
        ? { desc: { basic: descByName.get(name).basic ?? null, gold: descByName.get(name).gold ?? null } }
        : {}),
      ...(!silent && unmodeled.length ? { unmodeledEffects: unmodeled } : {}),
      ...(equipmentBond[name] ? { bondId: equipmentBond[name] } : {}),
    };
  });

  const equipment = generic;

  // ---------------- operators ----------------
  // 只保留 character_table 里真实存在的干员。meta.json 里有 7 条 prts_* 占位 id
  // （Pith/Sharp/Stormeye/Touch/郁金香/预备干员-术师/-重装），在 character_table、
  // charChessDataDict、charShopChessDatas 里都查不到 → 没有属性帧，算不了。
  const roster = meta.operators.filter((o) => activeIds.has(o.id) && chars[o.id]);
  const operators = roster.map((o) => {
    const c = chars[o.id];
    return {
      id: o.id,
      name: o.name,
      aliases: o.aliases ?? [],
      profession: c?.profession ?? null,
      rarity: c?.rarity ?? null,
      subProfessionId: c?.subProfessionId ?? null,
      position: c?.position ?? null,
    };
  });
  operators.push(...rotatedOperators);

  const frames = [];
  for (const o of roster) {
    const c = chars[o.id];
    if (!c) continue;
    (c.phases || []).forEach((ph, elite) => {
      for (const kf of ph.attributesKeyFrames || []) {
        const d = kf.data || {};
        frames.push({
          id: o.id,
          elite,
          level: kf.level,
          hp: d.maxHp,
          atk: d.atk,
          def: d.def,
          res: d.magicResistance,
          cost: d.cost,
          blockCnt: d.blockCnt,
          baseAttackTime: d.baseAttackTime,
        });
      }
    });
  }
  if (rotatedIds.size) {
    const previousFrames = readJson(path.join(OUT, 'operator-stats.json')).frames;
    frames.push(...previousFrames.filter(({ id }) => rotatedIds.has(id)));
  }

  // ---------------- mode constants ----------------
  const cd = ac.constData || {};
  // 模拟作战属性加成：自持有养成走战前符文 char_attribute_mul，
  // 统一取最高档（E2 Lv60 = +10%）。0/10% 的开关由 OperatorBuild.ownCultivation 控制，
  // 中间档在本计算器没有意义。
  const cultivate = (ac.cultivateEffectList ?? []).reduce(
    (best, row) => (!best || row.cultivateNum > best.cultivateNum ? row : best), null);
  const simPct = (value) => 1 + (value ?? 10) / 100;
  const simBonus = {
    atkBaseMult: simPct(cultivate?.atkPer),
    defBaseMult: simPct(cultivate?.defPer),
    hpBaseMult: simPct(cultivate?.hpPer),
  };
  // 自持有养成的全部可选档：UI 可切换的具体档位（最高档 = 旧 simBonus）。
  const cultivationTiers = [...(ac.cultivateEffectList ?? [])]
    .sort((a, b) => b.cultivateNum - a.cultivateNum)
    .map((row) => ({
      cultivateNum: row.cultivateNum,
      atkPer: row.atkPer ?? 0,
      defPer: row.defPer ?? 0,
      hpPer: row.hpPer ?? 0,
    }));
  const modeConstants = {
    season: meta.season ?? null,
    tickRate: { wave: 30, boss: 20 },
    enemyScaling: {
      atkFactor: cd.enemyAtkFactor ?? null,
      defFactor: cd.enemyDefFactor ?? null,
      resFactor: cd.enemyMagicResistanceFactor ?? null,
      hpFactor: cd.enemyMaxHpFactor ?? 1,
    },
    maxLevelCnt: cd.maxLevelCnt ?? 15,
    trust: 0,
    simBonus,
    cultivationTiers,
    // 精锐 = 3 名同名干员合成
    goldenRule: { copies: 3, consumes: 2 },
  };

  // ---------------- target presets（木桩）----------------
  // 敌人本体面板未在 ArknightsGameData 中提供（enemy_database.json 不存在，
  // enemy_handbook_table.json 只有图鉴文本），因此这里只放**无需编造数值**的口径，
  // 真实敌人预设等接入敌人数据源后再生成。
  const TARGETS = [
    {
      id: 'dummy.bare',
      name: '裸木桩',
      def: 0, res: 0, elementRes: 0, hp: 100000000,
      hpRatioBasis: 'local', size: 'normal',
      source: '定义：无防御、无法抗、血量视为无限',
      note: '用于比较配置上限，不代表任何实际敌人',
    },
    {
      id: 'dummy.custom',
      name: '自定义木桩',
      def: 0, res: 0, elementRes: 0, hp: 1000000,
      hpRatioBasis: 'local', size: 'normal',
      source: '使用者填写',
      note: '多人 Boss 请同时填写 hpPooled；按血量百分比的效果默认按本地血量（估算口径）',
    },
  ];

  const out = [];
  out.push(['covenants.json', { schemaVersion: 1, covenants: bonds }]);
  out.push(['equipment.json', { schemaVersion: 1, equipment }]);
  out.push(['bands.json', { schemaVersion: 1, bands }]);
  out.push(['operators.json', { schemaVersion: 1, operators }]);
  out.push(['operator-stats.json', { schemaVersion: 1, frames }]);
  out.push(['mode-constants.json', { schemaVersion: 1, ...modeConstants }]);
  out.push(['operator-kits.json', { schemaVersion: 1, ...kitSkillActivation(kits, skills), operators: kits }]);
  out.push(['membership.json', { schemaVersion: 1, membership }]);
  out.push(['targets.json', { schemaVersion: 1, targets: TARGETS }]);
  out.push(['kit-skill-profiles.json', { schemaVersion: 1, skills: publicKitSkills(kits) }]);

  for (const [name, obj] of out) {
    const r = writeJson(name, obj);
    console.log(`${name.padEnd(24)} ${(r.bytes / 1024).toFixed(1)} KB`);
  }
  console.log(`\n干员 ${operators.length} / 面板帧 ${frames.length} / 盟约 ${bonds.length} / 装备 ${equipment.length}`);
  const missing = operators.filter((o) => !chars[o.id]).map((o) => o.name);
  if (missing.length) console.log('缺少面板:', missing.join(', '));
}

main();

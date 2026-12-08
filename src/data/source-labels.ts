import { getCovenant, getEquipment } from './store.ts';

/** 卫戍特质 short id → 中文。 */
const TRAIT_LABELS: Record<string, string> = {
  amiya3: '医疗阿米娅',
  acrbot: '暴躁铁皮',
  amgoat: '艾雅法拉',
  logos: '逻各斯',
  cetsyr: '魔王',
  snhunt: '雪猎',
  oxi: '塔露拉',
  whitw2: '荒芜拉普兰德',
  mlynar: '玛恩纳',
  lemuen: '蕾缪安',
};

/** 模组 short id → 中文。 */
const MODULE_LABELS: Record<string, string> = {
  blkkgt: '锏',
  qiubai: '仇白',
  vvana: '薇薇安娜',
  mlynar: '玛恩纳',
  blaze2: '烛煌',
  sbell2: '圣聆初雪',
  slbell: '初雪',
  amgoat: '艾雅法拉',
  cetsyr: '魔王',
  wisdel: '祖宗发射器',
};

const DAMAGE_MODEL_LABELS = new Map([
  ['equipment:burning', '灼燃爆发'],
  ['blkkgt.attack', '普攻'],
  ['blkkgt.s1', '技能 · 纯粹的武力'],
  ['blkkgt.s2', '技能 · 无声的嘲笑'],
  ['blkkgt.s3.slash', '技能 · 归于宁静（连斩）'],
  ['blkkgt.s3.finish', '技能 · 归于宁静（终结斩）'],
  ['qiubai.attack', '普攻'],
  ['qiubai.s1.attack', '技能 · 留羽（强化攻击）'],
  ['qiubai.s1.burst', '技能 · 留羽（束缚爆炸）'],
  ['qiubai.s2.start', '技能 · 承影（起手法斩）'],
  ['qiubai.s2.attack', '技能 · 承影（窗口内攻击）'],
  ['qiubai.s2.finish', '技能 · 承影（收尾物理斩击）'],
  ['qiubai.s3.attack', '技能 · 问雪'],
  ['qiubai.talent', '天赋 · 入隙'],
  ['qiubai.module.x', '模组 · 雪浸过的斗笠'],
  ['vvana.attack', '普攻'],
  ['vvana.s1', '技能 · 光影迅捷剑'],
  ['vvana.s2.attack', '技能 · 烛燃影息（单段）'],
  ['vvana.s2.double', '技能 · 烛燃影息（双段）'],
  ['vvana.s3', '技能 · 明灭'],
  ['vvana.module.delta', '模组 · 目不能及之处（元素附伤）'],
  ['vvana.burning', '元素 · 灼燃爆发'],
  ['mlynar.s1.attack', '技能 · 未声张的怒火'],
  ['mlynar.s2.attack', '技能 · 未宽解的悲哀'],
  ['mlynar.s3.attack', '技能 · 未照耀的荣光（物伤）'],
  ['mlynar.s3.additional', '技能 · 自身触发附加真伤'],
  ['mlynar.s3.additional.ally', '技能 · 队友触发附加真伤'],
  ['mlynar.reflect', '天赋 · 无动于衷（反伤）'],
  ['morphs.attack', '普攻 · 莫菲丝'],
  ['morphs.s1', '技能 · 群星高高挂'],
  ['morphs.s2.attack', '技能 · 闹钟静悄悄'],
  ['morphs.s2.wake', '技能 · 噩梦惊醒'],
  ['morphs.s3.attack', '技能 · 美梦无尽时（主目标）'],
  ['morphs.s3.splash', '技能 · 美梦无尽时（溅射）'],
  ['morphs.token.attack', '召唤物 · 卡尔顿攻击'],
  ['morphs.token.collision', '天赋 · 碰碰撞圆舞曲'],
  ['angel2.attack', '普攻'],
  ['angel2.s1', '技能 · 天空大扫除'],
  ['angel2.s2', '技能 · 开火成瘾症'],
  ['angel2.s3', '技能 · 使命必达！'],
  ['angel2.bomb', '天赋 · 火力电台'],
  ['amiya3.attack', '普攻'],
  ['amiya3.s1.attack', '技能 · 哀恸共情（法术攻击）'],
  ['amiya3.s2.opener', '技能 · 慈悲愿景（开场法伤）'],
  ['amiya3.s2.attack', '技能 · 慈悲愿景（真实攻击）'],
  ['whitw2.attack', '本体攻击'],
  ['whitw2.wolf', '普攻 · 狼群'],
  ['whitw2.s1.wolf', '技能 · 慵怠者悲鸣（狼群）'],
  ['whitw2.s2.wolf', '技能 · 逐猎狂飙（狼群）'],
  ['whitw2.s3.wolf', '技能 · 终幕·浩劫（狼群攻击）'],
  ['whitw2.s3.dot', '技能 · 终幕·浩劫（范围法伤）'],
  ['slbell.attack', '普攻'],
  ['tocka.attack', '普攻'],
  ['tocka.t2.attack', '天赋 · 雪的印痕（范围物伤）'],
  ['tocka.t2.dot', '天赋 · 雪的印痕（持续法伤）'],
  ['tocka.s3.attack', '技能 · 踽踽独行之春'],
  ['clemnt.attack', '普攻'],
  ['clemnt.s1.attack', '技能 · 冲蚀'],
  ['clemnt.s2.aoe', '技能 · 风暴潮（主击）'],
  ['clemnt.s2.splash', '技能 · 风暴潮（溅射）'],
  ['clemnt.s2.vortex', '技能 · 风暴潮（漩涡）'],
  ['clemnt.s3.attack', '技能 · 与海为敌（主击）'],
  ['clemnt.s3.salvo.phys', '技能 · 与海为敌（轰炸物理伤害）'],
  ['clemnt.s3.salvo.element', '技能 · 与海为敌（轰炸元素伤害）'],
  ['clemnt.s3.extraSalvo.phys', '技能 · 与海为敌（额外轰炸物理伤害）'],
  ['clemnt.s3.extraSalvo.element', '技能 · 与海为敌（额外轰炸元素伤害）'],
  ['blaze2.attack', '普攻'],
  ['blaze2.s1.aura', '技能 · 炙手之援（火圈）'],
  ['blaze2.s2.attack', '技能 · 沸血燎原（主击）'],
  ['blaze2.s2.trail', '技能 · 沸血燎原（灼烧地段）'],
  ['blaze2.s3.attack', '技能 · 众恶的焚场（主击）'],
  ['blaze2.s3.element', '技能 · 众恶的焚场（元素附伤）'],
  ['blaze2.t1', '天赋 · 熔点引爆'],
  ['blaze2.burning', '元素 · 灼燃爆发'],
  ['oxi.attack', '普攻'],
  ['oxi.field', '天赋 · 我即火焰（足迹）'],
  ['talent:oxi.burning', '天赋 · 绝不妥协（灼燃爆发）'],
  ['oxi.s3.heatwave', '技能 · 日冕重烈（普通簇火）'],
  ['oxi.s3.heatwave.repeat', '技能 · 日冕重烈（普通追加簇火）'],
  ['oxi.s3.overload', '技能 · 日冕重烈（过载簇火）'],
  ['oxi.s3.overload.repeat', '技能 · 日冕重烈（过载追加簇火）'],
  ['chen3.attack', '普攻'],
  ['chen3.s1.strike', '技能 · 赤霄·奔夜（二连击）'],
  ['chen3.s2.slash', '技能 · 赤霄·绝影-驰（斩击）'],
  ['chen3.s2.respawn', '技能 · 赤霄·绝影-驰（强化普攻）'],
  ['chen3.s3.strike', '技能 · 赤霄·天喟（三连击）'],
  ['chen3.s3.projectile', '技能 · 赤霄·天喟（剑气）'],
  ['wisdel.attack', '普攻 · 主击'],
  ['wisdel.aftershock', '普攻 · 余震'],
  ['wisdel.bomb', '天赋 · 好礼（残影爆炸）'],
  ['wisdel.s1', '技能 · 定点清算（主击）'],
  ['wisdel.s1.aftershock', '技能 · 定点清算（余震）'],
  ['wisdel.s1.bomb', '天赋 · 好礼（定点清算触发的残影爆炸）'],
  ['wisdel.s2.splash', '技能 · 饱和复仇（落地溅射）'],
  ['wisdel.s2.overload', '技能 · 饱和复仇（过载连发）'],
  ['wisdel.s2.overload.splash', '技能 · 饱和复仇（过载落地溅射）'],
  ['wisdel.s2.overload.aftershock', '技能 · 饱和复仇（过载余震）'],
  ['wisdel.s2.overload.bomb', '天赋 · 好礼（过载触发的残影爆炸）'],
  ['wisdel.s3', '技能 · 爆裂黎明（主击）'],
  ['wisdel.s3.aftershock', '技能 · 爆裂黎明（余震）'],
  ['wisdel.s3.bomb', '天赋 · 好礼（爆裂黎明触发的残影爆炸）'],
]);

const ELEMENT_LABELS: Record<string, string> = {
  erosion: '侵蚀',
  necrosis: '凋亡',
  burning: '灼燃',
  cold: '寒冷',
  frozen: '冻结',
  paralysis: '麻痹',
  palsy: '麻痹',
  tremble: '战栗',
};

const named = (value: string | null | undefined, fallback: string): string =>
  value && value.trim() ? value : fallback;

/**
 * 所有 buff / 伤害来源的唯一中文描述入口。
 *
 * 规则：具名实体直接返回名字（奥术、可靠怀表），技能/天赋/模组/特质/支援
 * 用「分类 · 名称」；未知来源显式标成「未知来源」，不再退回「盟约/装备」。
 */
export function describeSource(src: string): string {
  if (!src) return '未知来源';
  if (src === 'attack.normal') return '普通攻击';
  if (src.startsWith('snow.enter:')) return '积雪进入';
  if (src.startsWith('snow.dot:')) return '积雪 DoT';
  if (src === 'snow' || src.startsWith('snow.')) return '积雪';

  if (src === 'skill') return '技能';
  if (src.startsWith('skill:')) return `技能 · ${named(src.slice(6), '技能')}`;
  if (src.startsWith('support:')) return `支援 · ${named(src.slice(8), '支援')}`;
  if (src === 'mode:simBonus') return '自持有养成';
  if (src.startsWith('user.extra:')) {
    // 额外命中：`user.extra:${预设名}:${uuid}`。取预设名，标成「额外命中 · 预设名」。
    const rest = src.slice('user.extra:'.length);
    const separator = rest.indexOf(':');
    const presetLabel = named(separator > 0 ? rest.slice(0, separator) : '', '额外伤害');
    return `额外命中 · ${presetLabel}`;
  }
  if (src.startsWith('user:')) {
    const rest = src.slice('user:'.length);
    const separator = rest.indexOf(':');
    return named(separator > 0 ? rest.slice(0, separator) : '', '自定义 Buff');
  }

  if (src.startsWith('covenant:')) {
    const id = src.slice('covenant:'.length);
    return named(getCovenant(id)?.name, id);
  }
  if (src.startsWith('equip:') || src.startsWith('equipment:')) {
    const id = src.slice(src.indexOf(':') + 1);
    return named(getEquipment(id)?.name, id);
  }
  if (src.startsWith('trait:')) {
    const short = src.slice('trait:'.length);
    return `卫戍特质 · ${TRAIT_LABELS[short] ?? short}`;
  }
  if (src.startsWith('module:')) {
    const short = src.slice('module:'.length);
    return `模组 · ${MODULE_LABELS[short] ?? short}`;
  }
  if (src.startsWith('talent:')) {
    const rest = src.slice('talent:'.length);
    const name = rest.split(':')[0] ?? rest;
    const short = name.split('.')[0] ?? name;
    return `天赋 · ${TRAIT_LABELS[short] ?? name}`;
  }
  if (src.startsWith('element:')) {
    const kind = src.slice('element:'.length);
    return `元素 · ${ELEMENT_LABELS[kind] ?? kind}`;
  }
  if (src.startsWith('env:')) return '环境';

  // 直接是中文的 buff 名（奥术/寒冷/侵蚀等）原样返回。
  if (/[\u4e00-\u9fff]/.test(src)) return src;
  return `未知来源（${src}）`;
}

/** 伤害 modelId → 中文描述；通用技能来源使用当前技能名。 */
export function describeModel(modelId: string, skillName: string | null = null): string {
  const label = DAMAGE_MODEL_LABELS.get(modelId);
  if (label) return label;
  if (/\.s\d+/.test(modelId)) return skillName ? `技能 · ${skillName}` : '技能';
  return describeSource(modelId);
}

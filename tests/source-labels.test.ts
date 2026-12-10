import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeModel, describeSource } from '../src/data/source-labels.ts';
import { allCovenants, allEquipment } from '../src/data/store.ts';

const SRC_ROOT = fileURLToPath(new URL('../src/', import.meta.url));
/** 门禁只认「分类:名称」形式；`skill.combo`、`inspire:atk` 这类内部字段/分组不是来源。 */
const SOURCE_LITERAL =
  /(['"`])((?:talent|trait|module|skill|aura|equip|equipment|support|covenant|element|mode|env):[A-Za-z0-9_\u4e00-\u9fff.:-]+)\1/g;

test('所有盟约用具体名称，不再显示“盟约”', () => {
  for (const covenant of allCovenants()) {
    const label = describeSource(`covenant:${covenant.id}`);
    assert.equal(label, covenant.name);
    assert.notEqual(label, '盟约', `${covenant.id} -> ${label}`);
  }
  assert.equal(describeSource('covenant:arcaneShip'), '奥术');
});

test('所有装备用具体名称，不再显示“装备”', () => {
  for (const equipment of allEquipment()) {
    const label = describeSource(`equip:${equipment.id}`);
    assert.equal(label, equipment.name);
    assert.notEqual(label, '装备', `${equipment.id} -> ${label}`);
  }
  assert.equal(describeSource('equip:gear_可靠怀表'), '可靠怀表');
});

test('技能/天赋/模组/特质/支援用统一的「分类 · 名称」格式', () => {
  assert.equal(describeSource('skill:魔王'), '技能 · 魔王');
  assert.equal(describeSource('skill'), '技能');
  assert.equal(describeSource('support:魔王'), '支援 · 魔王');
  assert.equal(describeSource('talent:战术协同:x'), '天赋 · 战术协同');
  assert.equal(describeSource('talent:logos.extra'), '天赋 · 逻各斯');
  assert.equal(describeSource('talent:snhunt'), '天赋 · 雪猎');
  assert.equal(describeSource('trait:acrbot'), '卫戍特质 · 暴躁铁皮');
  // 模组：单模组取模组真名；多模组且未指明槽位时退回干员名（不猜槽位）。
  assert.equal(describeSource('module:sbell2'), '模组 · 千分之一的心');
  assert.equal(describeSource('module:slbell'), '模组 · 续针');
  assert.equal(describeSource('module:wisdel'), '模组 · 祖宗发射器');
  assert.equal(describeSource('module:pallas'), '模组 · 帕拉斯');
  assert.equal(describeSource('module:pallas.y'), '模组 · 赫里亚之辉');
  // 技能：解析 kits 里的技能真名；无编号时退回干员名。
  assert.equal(describeSource('skill:pallas.s3'), '技能 · 英勇的祝福');
  assert.equal(describeSource('skill:svash2'), '技能 · 凛御银灰');
});

test('光环/潜能/装备虚拟来源都有中文名，不落回裸英文 id', () => {
  assert.equal(describeSource('aura:aglina'), '光环 · 安洁莉娜');
  assert.equal(describeSource('potential'), '潜能');
  assert.equal(describeSource('equip:additional'), '装备 · 附加伤害');
  assert.equal(describeSource('equip:splash'), '装备 · 溅射伤害');
  assert.equal(describeSource('equip:passive'), '装备 · 被动效果');
  assert.equal(describeSource('equipment:burning'), '装备 · 灼燃爆发');
});

test('门禁：src/ 内所有带前缀的来源都能解析成中文，不泄漏裸英文 id', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (full.endsWith('.ts')) files.push(full);
    }
  };
  walk(SRC_ROOT);

  const expectedPrefix: Record<string, string> = {
    talent: '天赋 · ', trait: '卫戍特质 · ', module: '模组 · ', skill: '技能 · ',
    aura: '光环 · ', equip: '装备 · ', equipment: '装备 · ', support: '支援 · ', element: '元素 · ',
  };
  const bad: string[] = [];
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
      for (const match of line.matchAll(SOURCE_LITERAL)) {
        const src = match[2]!;
        const label = describeSource(src);
        const category = src.slice(0, src.indexOf(':'));
        const raw = src.slice(src.indexOf(':') + 1);
        const asciiId = /^[A-Za-z0-9._-]+$/.test(raw);
        if (label.startsWith('未知来源') || (asciiId && label.includes(raw))) {
          bad.push(`${file}:${index + 1} ${src} -> ${label}`);
          continue;
        }
        const expected = expectedPrefix[category];
        if (expected && !label.startsWith(expected)) {
          bad.push(`${file}:${index + 1} ${src} -> ${label}（缺少「${expected.trim()}」分类）`);
        }
      }
    });
  }
  assert.deepEqual(bad, [], `存在无法追溯到中文名的来源：\n${bad.join('\n')}`);
});

test('元素/环境/中文直写来源有稳定描述', () => {
  assert.equal(describeSource('element:erosion'), '元素 · 侵蚀');
  assert.equal(describeSource('element:necrosis'), '元素 · 凋亡');
  assert.equal(describeSource('env:any'), '环境');
  assert.equal(describeSource('奥术'), '奥术');
  assert.equal(describeSource('侵蚀'), '侵蚀');
  assert.equal(describeSource('snow.dot:sbell2'), '积雪 DoT');
  assert.equal(describeSource('attack.normal'), '普通攻击');
});

test('伤害来源与 buff 来源共用同一套描述', () => {
  assert.equal(describeModel('covenant:arcaneShip'), '奥术');
  assert.equal(describeModel('equip:gear_可靠怀表'), '可靠怀表');
  assert.equal(describeModel('amgoat.golden.s3.m1', '点燃'), '技能 · 点燃');
  assert.equal(describeModel('amgoat.golden.s3.m1', null), '技能');
  assert.equal(describeModel('clemnt.s3.salvo.element'), '技能 · 与海为敌（轰炸元素伤害）');
  assert.equal(describeModel('chen3.s2.respawn'), '技能 · 赤霄·绝影-驰（强化普攻）');
  assert.equal(describeModel('chen3.s3.projectile', '赤霄·天喟'), '技能 · 赤霄·天喟（剑气）');
  assert.equal(describeModel('chen3.s3.strike', '赤霄·天喟'), '技能 · 赤霄·天喟（三连击）');
});

test('维什戴尔的主击、余震和残影爆炸显示各自的来源', () => {
  const labels = {
    'wisdel.attack': '普攻 · 主击',
    'wisdel.aftershock': '普攻 · 余震',
    'wisdel.bomb': '天赋 · 好礼（残影爆炸）',
    'wisdel.s1': '技能 · 定点清算（主击）',
    'wisdel.s1.aftershock': '技能 · 定点清算（余震）',
    'wisdel.s1.bomb': '天赋 · 好礼（定点清算触发的残影爆炸）',
    'wisdel.s2.overload': '技能 · 饱和复仇（过载连发）',
    'wisdel.s2.overload.aftershock': '技能 · 饱和复仇（过载余震）',
    'wisdel.s2.overload.bomb': '天赋 · 好礼（过载触发的残影爆炸）',
    'wisdel.s3': '技能 · 爆裂黎明（主击）',
    'wisdel.s3.aftershock': '技能 · 爆裂黎明（余震）',
    'wisdel.s3.bomb': '天赋 · 好礼（爆裂黎明触发的残影爆炸）',
  };
  for (const [id, label] of Object.entries(labels)) {
    assert.equal(describeModel(id), label);
    assert.equal(describeModel(id, '爆裂黎明'), label);
  }
});

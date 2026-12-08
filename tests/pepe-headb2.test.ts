import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile } from '../src/index.ts';
import { hasKitMechanics, kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { AuraContext, OperatorConfig } from '../src/attack/builtin/operators/types.ts';
import type { BasicAttackProfile, BasicSkillProfile } from '../src/domain/build.ts';

const PEPE = 'char_4058_pepe';
const HEADB2 = 'char_1051_headb2';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
};

const basicAttack: BasicAttackProfile = {
  damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true,
};
const win = (atkPct: number, aspd = 0, intervalAdd?: number): BasicSkillProfile => ({
  mode: 'window', atkPct, aspd, attacksWhenInactive: true, attacksWhenActive: true,
  ...(intervalAdd !== undefined ? { intervalAdd } : {}),
});
const unsupported: BasicSkillProfile = { mode: 'unsupported', attacksWhenInactive: true };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {}, basicAttack, ...over,
});

const aura = (profession: string | null, active = true): AuraContext => ({ active, profession, inRange: true });

interface Hit { type: string; scale: number; tag: string; modelId?: string; additional?: boolean }
const makeCtx = () => {
  const hits: Hit[] = [];
  const ctx = { time: 0, targets: [0], attack: (_t: number, s: Hit) => { hits.push(s); return 1; } };
  return { ctx, hits };
};

const run = (id: string, state: 'normal' | 'golden', skill: 1 | 2 | 3, over: Record<string, unknown> = {}) => {
  const build: CalculateInput = {
    team: { members: [{ slotId: 's', role: 'subject', build: { ...createKitBuild(id, state, skill), ...over } }] },
    scenario, bucketSeconds: 0,
  };
  return calculate(build);
};

test('佩佩/怒潮凛冬：注册为专属模型，配装数量 = 技能 ×（普通 + 精锐无模组 + 精锐各模组）', () => {
  assert.equal(hasKitMechanics('pepe'), true);
  assert.equal(hasKitMechanics('headb2'), true);
  for (const id of [PEPE, HEADB2]) {
    const kit = getOperatorKit(id)!;
    assert.equal(kitVariants(id).length, kit.skills.length * (2 + Object.keys(kit.modules).length), id);
  }
});

test('佩佩：天赋 2「弥漫莲香」只给【近卫】+16%', () => {
  const kit = kitMechanicsFor('pepe')(cfg({ index: 1 }));
  assert.equal(sum(kit.auraModifiers!(aura('WARRIOR')), 'atkPct'), 16);
  assert.equal(sum(kit.auraModifiers!(aura('CASTER')), 'atkPct'), 0);
});

test('佩佩 S2：跨次施放攻速额外 +25/30，最多 2 层', () => {
  const kit = kitMechanicsFor('pepe')(cfg({ index: 2, golden: true, basicSkill: win(70, 70) }));
  assert.equal(sum(kit.activeModifiers!(0), 'aspd'), 70);
  kit.start!(makeCtx().ctx as never);
  assert.equal(sum(kit.activeModifiers!(1), 'aspd'), 70);
  kit.start!(makeCtx().ctx as never);
  assert.equal(sum(kit.activeModifiers!(2), 'aspd'), 100);
  kit.start!(makeCtx().ctx as never);
  assert.equal(sum(kit.activeModifiers!(3), 'aspd'), 130, '上限 2 层');
});

test('佩佩 S3：攻击间隔 +0.2s；每次攻击后 +16% 攻击力，最多 4 层', () => {
  const kit = kitMechanicsFor('pepe')(cfg({ index: 3, golden: true, basicSkill: win(180, 0, 0.2) }));
  assert.equal(sum(kit.activeModifiers!(0), 'intervalAdd'), 0.2);
  kit.start!(makeCtx().ctx as never);
  assert.equal(sum(kit.activeModifiers!(1), 'atkPct'), 180);
  const after = [196, 212, 228, 244, 244];
  for (const expected of after) {
    kit.fire!(makeCtx().ctx as never, true);
    assert.equal(sum(kit.activeModifiers!(1), 'atkPct'), expected);
  }
});

test('怒潮凛冬 天赋 2：技能窗口内自身 +28%（学生团翻倍），窗口外 0', () => {
  const s1 = kitMechanicsFor('headb2')(cfg({ index: 1, basicSkill: win(39, 40) }));
  assert.equal(sum(s1.auraModifiers!(aura('WARRIOR', true)), 'atkPct'), 28);
  assert.equal(sum(s1.auraModifiers!(aura('WARRIOR', false)), 'atkPct'), 0);
  // S3 把天赋烘焙进每段倍率，光环不再叠加，避免重复计算。
  const s3 = kitMechanicsFor('headb2')(cfg({ index: 3, basicSkill: unsupported }));
  assert.equal(sum(s3.auraModifiers!(aura('WARRIOR', true)), 'atkPct'), 0);
});

test('怒潮凛冬 S2：首次 +75%，第二次起翻倍 +150% 且持续时间无限', () => {
  const kit = kitMechanicsFor('headb2')(cfg({ index: 2, basicSkill: unsupported }));
  assert.equal(kit.canCast, true);
  kit.start!(makeCtx().ctx as never);
  assert.equal(sum(kit.activeModifiers!(1), 'atkPct'), 75);
  assert.equal(kit.skillExtend!(makeCtx().ctx as never), 0);
  kit.start!(makeCtx().ctx as never);
  assert.equal(sum(kit.activeModifiers!(2), 'atkPct'), 150);
  assert.equal(kit.skillExtend!(makeCtx().ctx as never), 1e6);
});

test('怒潮凛冬 S3：5 段固定连击（1.10/2.80/4.43/6.07/7.77s），每段 +30% 攻击力', () => {
  const kit = kitMechanicsFor('headb2')(cfg({ index: 3, basicSkill: unsupported }));
  assert.equal(kit.instant, true);
  const { ctx, hits } = makeCtx();
  kit.start!(ctx as never);
  assert.equal(kit.canAttack!(false), false, '连击期间不普攻');
  const times = [1.10, 2.80, 4.43, 6.07, 7.77];
  // golden: atk_scale 2.1，技能 +80%，天赋 +28%，每段 +30%。
  const scales = [4.368, 4.998, 5.628, 6.258, 6.888];
  for (let i = 0; i < times.length; i++) {
    ctx.time = times[i]!;
    kit.update!(ctx as never, false, 1 / 30);
    assert.equal(hits.length, i + 1, `第 ${i + 1} 段未触发`);
    assert.equal(hits[i]!.modelId, 'headb2.s3.hit');
    assert.ok(close(hits[i]!.scale, scales[i]!), `第 ${i + 1} 段倍率 ${hits[i]!.scale} ≠ ${scales[i]}`);
  }
  ctx.time = 9.24;
  kit.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, 5, '只有 5 段');
  assert.equal(kit.canAttack!(false), true, '连击结束恢复普攻');
});

test('两个干员全配装：calculate 可跑、frame.atk 对账、byModel 份额为 1', () => {
  for (const id of [PEPE, HEADB2]) {
    for (const v of kitVariants(id)) {
      const input: CalculateInput = {
        team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
        scenario, bucketSeconds: 0,
      };
      const report = calculate(input);
      assert.ok(Number.isFinite(report.metrics.battleDps), `${id} ${v.id} battleDps`);
      assert.ok(Number.isFinite(report.metrics.steadyDps), `${id} ${v.id} steadyDps`);
      const raw = store.getStatFrameLoosely(v.build.operatorId, v.build.elite, v.build.level)!;
      assert.equal(report.panel!.frame.atk, raw.atk + (v.attributes?.atk ?? 0), `${id} ${v.id} frame.atk`);
      if (report.metrics.battleDamage > 0) {
        const share = report.byModel.reduce((a, r) => a + r.share, 0);
        assert.ok(Math.abs(share - 1) < 1e-9, `${id} ${v.id} byModel share=${share}`);
      }
    }
  }
});

test('怒潮凛冬 S3 每轮施法产出 5 段 headb2.s3.hit', () => {
  const report = run(HEADB2, 'golden', 3);
  const hit = report.byModel.find((r) => r.modelId === 'headb2.s3.hit');
  assert.ok(hit, '缺少 headb2.s3.hit');
  const casts = report.battle!.skillCasts.length;
  assert.ok(casts > 0, '没有施法');
  const hits = Math.round(hit!.hits);
  // 最后一次连击可能被场景时长截断，但每轮最多 5 段、且段数只能来自完整连击。
  assert.ok(hits >= (casts - 1) * 5 && hits <= casts * 5, `hits=${hits} casts=${casts}`);
  assert.equal(Math.ceil(hits / 5), casts, `hits=${hits} casts=${casts}`);
});

test('两个干员的 warnings 覆盖特性与天赋缺口', () => {
  const pepe = run(PEPE, 'golden', 3);
  assert.ok(pepe.warnings.some((w) => w.includes('撼地者')));
  assert.ok(pepe.warnings.some((w) => w.includes('弥漫莲香')));
  const hb = run(HEADB2, 'golden', 3);
  assert.ok(hb.warnings.some((w) => w.includes('万众巨潮')));
  assert.ok(hb.warnings.some((w) => w.includes('无可抵挡')));
});

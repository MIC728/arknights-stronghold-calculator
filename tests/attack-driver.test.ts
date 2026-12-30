import assert from 'node:assert/strict';
import test from 'node:test';
import heyak from '../src/data/json/heyak-s2-attack-frames.json' with { type: 'json' };
import { prepareAttackFrame } from '../src/engine/attack-driver.ts';
import type { Actor } from '../src/engine/battle-setup.ts';
import type { BattleStats } from '../src/engine/attack-driver.ts';
import type { AttackFrameProfile } from '../src/timing/attack-frame-schedule.ts';

test('emit 模型切换帧率时替换计时器，未到攻击门槛不提前启动', () => {
  const profile = { ...heyak, tickRate: 20 } as unknown as AttackFrameProfile;
  const alternateProfile = { ...profile, tickRate: 30 };
  const actor = { kit: { frameAttack: { profile, alternateProfile, form: () => 's2', emit() {} } } } as unknown as Actor;
  const sample = () => ({ aspd: 100, interval: 1.6 } as BattleStats);
  const start = prepareAttackFrame(actor, 20, true, sample, true);
  assert.equal(start.schedule?.profile, profile);
  assert.equal(prepareAttackFrame(actor, 30, true, sample, false).schedule, undefined);
  const wave = prepareAttackFrame(actor, 30, true, sample, true);
  assert.equal(wave.schedule?.profile, alternateProfile);
  assert.equal(prepareAttackFrame(actor, 30, true, sample, false).schedule, wave.schedule);
  assert.equal(prepareAttackFrame(actor, 20, true, sample, true).schedule?.profile, profile);
});

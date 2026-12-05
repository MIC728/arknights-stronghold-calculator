import assert from 'node:assert/strict';
import test from 'node:test';
import { AttackFrameSchedule } from '../src/timing/attack-frame-schedule.ts';
import type { AttackFrameForm, AttackFrameProfile, AttackFrameRow, EmitAttackFrame } from '../src/timing/attack-frame-schedule.ts';

test('共享组件保留同一轮连击，替换组件取消剩余段并独立保留冷却', () => {
  const multi: AttackFrameRow = [6, 4, 50, 40, [1, 2, 2, 3], false];
  const single: AttackFrameRow = [6, 4, 50, 40, [2], false];
  const form: AttackFrameForm = {
    component: 'basic', baseInterval: 1, attachCooldown: 'keepElapsed', finishResetTolerance: null, rows: [multi],
  };
  const profile: AttackFrameProfile = {
    tickRate: 20, minimumAspd: 100, step: 10, readyTolerance: 0, durationTolerance: 0,
    forms: {
      normal: form,
      boost: { ...form, rows: [single] },
      replacement: { ...form, component: 'skill', rows: [single] },
    },
  };
  const schedule = new AttackFrameSchedule(profile);
  const start = { targets: [7], castIndex: 2 };
  const seen: unknown[] = [];
  const emit: EmitAttackFrame = (key, segment, context) => seen.push([key, segment, context]);
  schedule.sync(0, 'normal', multi);
  schedule.start(0, 'normal', multi, start);
  schedule.advance(1, 'normal', emit);
  schedule.sync(2, 'boost', single);
  schedule.advance(2, 'boost', emit);
  schedule.sync(3, 'replacement', single);
  schedule.advance(3, 'replacement', emit);
  assert.deepEqual(seen, [['normal', 0, start], ['normal', 1, start], ['normal', 2, start]]);
  assert.equal(schedule.nextStart, 3);
  schedule.sync(20, 'normal', multi);
  assert.equal(schedule.nextStart, 23);
});

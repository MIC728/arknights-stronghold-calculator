import assert from 'node:assert/strict';
import test from 'node:test';
import heyak from '../src/data/json/heyak-s2-attack-frames.json' with { type: 'json' };
import { AttackFrameSchedule, attackFrameRow } from '../src/timing/attack-frame-schedule.ts';
import type { AttackFrameForm, AttackFrameProfile, AttackFrameRow, EmitAttackFrame } from '../src/timing/attack-frame-schedule.ts';

test('å…±äº«ç»„ä»¶ä¿ç•™åŒä¸€è½®è¿žå‡»ï¼Œæ›¿æ¢ç»„ä»¶å–æ¶ˆå‰©ä½™æ®µå¹¶ç‹¬ç«‹ä¿ç•™å†·å´', () => {
  const multi: AttackFrameRow = [6, 4, 50, 40, [1, 2, 2, 3], false];
  const single: AttackFrameRow = [6, 4, 50, 40, [2], false];
  const form: AttackFrameForm = {
    component: 'basic', baseInterval: 1, attachCooldown: 'keepElapsed', finishResetTolerance: null,
    durationMode: 'cooldown', clipSeconds: null, maxAnimScale: null, affectedBySlowDown: false,
    uniqueRows: [[6, 4, [1, 2, 2, 3], false]], starts: [1_000_000],
  };
  const profile: AttackFrameProfile = {
    tickRate: 20, minimumAspd: 20, maximumAspd: 600, aspdScale: 1_000_000, step: 10,
    readyTolerance: 0, durationTolerance: 0,
    forms: {
      normal: form,
      boost: { ...form, uniqueRows: [[6, 4, [2], false]] },
      replacement: { ...form, component: 'skill', uniqueRows: [[6, 4, [2], false]] },
    },
  };
  const schedule = new AttackFrameSchedule(profile);
  const start = { targets: [7], castIndex: 2 };
  const seen: unknown[] = [];
  const emit: EmitAttackFrame = (key, segment, context) => seen.push([key, segment, context]);
  schedule.sync(0, 'normal', multi);
  schedule.start(0, 'normal', multi, start, emit);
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

test('»ô¶ûº£ÑÅ S2 µÄ 20.0627¨C20.0837 Õ­Âö³å°´¾«È·¶ÏµãÃüÖÐ', () => {
  const profile = heyak as unknown as AttackFrameProfile;
  const cycle = (aspd: number) => attackFrameRow(profile, 's2', aspd, 1.6 * 100 / aspd)![0];
  assert.equal(cycle(20.0626), 160);
  assert.equal(cycle(20.0627), 161);
  assert.equal(cycle(20.0836), 161);
  assert.equal(cycle(20.0838), 159);
});

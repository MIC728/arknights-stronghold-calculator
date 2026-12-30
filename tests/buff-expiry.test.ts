import assert from 'node:assert/strict';
import test from 'node:test';
import chen from '../src/data/json/chen3-attack-frames.json' with { type: 'json' };
import { AttackFrameSchedule, attackFrameRow, type AttackFrameProfile } from '../src/timing/attack-frame-schedule.ts';
import { expiryOffset, tickTimedBuffs, type TimedBuff } from '../src/timing/buff-expiry.ts';

const profile = chen as unknown as AttackFrameProfile;

test('自然到期按优先级与挂载序正向失效、正向 LateTick、逆向结束', () => {
  const log: string[] = [];
  const buff = (attachmentSequence: number, onEventPriority: number): TimedBuff => ({
    attachmentSequence, onEventPriority, remainingQ32: profile.step,
    onDisable() { log.push('off' + attachmentSequence); },
    onLateTick() { log.push('late' + attachmentSequence); },
    onFinish() { log.push('end' + attachmentSequence); },
  });
  tickTimedBuffs([buff(3, 5), buff(1, 0), buff(2, 5)], profile.step);
  assert.deepEqual(log, ['off2', 'off3', 'off1', 'late2', 'late3', 'late1', 'end1', 'end3', 'end2']);
});

test('20 秒首次扣时差一帧，重入普攻时同帧自然到期的加速已撤销', () => {
  assert.equal(profile.step, 214748364);
  for (const first of [0, 1]) {
    const schedule = new AttackFrameSchedule(profile);
    const skill = attackFrameRow(profile, 's3', 540, 125 / 540)!;
    schedule.sync(0, 's3', skill);
    let speed = 540;
    let frame = first;
    assert.equal(expiryOffset(20 * 2 ** 32, profile.step, first ? 'next' : 'mount'), first + 400);
    assert.equal(expiryOffset(profile.step * 40, profile.step, 'next'), 40);
    const hits: number[] = [];
    const emit = () => hits.push(frame);
    const mode: TimedBuff = {
      attachmentSequence: 2, onEventPriority: 0, remainingQ32: 20 * 2 ** 32,
      onDisable() {},
      onFinish() {
        assert.equal(speed, 100);
        const normal = attackFrameRow(profile, 'normal', speed, 125 / speed)!;
        schedule.sync(frame, 'normal', normal, { state: 'attack', phase: 'buffTick' });
        assert.equal(schedule.nextStart, first + 400);
        schedule.start(frame, 'normal', normal, { targets: [0], castIndex: null }, emit);
      },
    };
    const haste = { ...mode, attachmentSequence: 1, onDisable() { speed = 100; }, onFinish() {} };
    for (; frame < first + 400; frame++) tickTimedBuffs([mode, haste], profile.step);
    assert.equal(mode.remainingQ32, 320);
    tickTimedBuffs([mode, haste], profile.step);
    const firstHit = frame + attackFrameRow(profile, 'normal', 100, 1.25)![4][0]!;
    for (; frame <= firstHit; frame++) schedule.advance(frame, 'normal', emit);
    assert.deepEqual(hits, [firstHit]);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { aspdBreakpoint, attackFrames, attackInterval } from '../src/timing/model.ts';

test('烛煌 S3 在两种帧率下都至少间隔 3 帧', () => {
  const base = 0.3;
  const floor = 0.1;
  assert.equal(attackInterval(base, 600, floor), floor);
  assert.equal(attackFrames({ base, minInterval: floor, fps: 30 }, 600), 3);
  assert.equal(attackFrames({ base, minInterval: floor, fps: 20 }, 600), 3);
  assert.equal(attackFrames({ base, minInterval: floor, fps: 30 }, 300), 3);
});

test('三帧档在不同帧率下对应不同攻速，两帧档不可达', () => {
  assert.equal(aspdBreakpoint(0.3, 0.1, 3, 30), 300);
  assert.equal(aspdBreakpoint(0.3, 0.1, 2, 30), null);
  assert.equal(aspdBreakpoint(0.3, 0.1, 3, 20), 200);
  assert.equal(aspdBreakpoint(0.3, 0.1, 2, 20), null);
});

test('normal 1.6s at 600 total ASPD is 8 frames at 30fps', () => {
  assert.equal(attackFrames({ base: 1.6, fps: 30 }, 600), 8);
});

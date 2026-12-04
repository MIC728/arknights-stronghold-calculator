import assert from 'node:assert/strict';
import test from 'node:test';
import { displayDps, displaySeconds, timeNumber } from '../src/time-display.ts';

test('实际时间按 1.5 倍速显示，帧时间保留模拟秒数', () => {
  assert.equal(displaySeconds(0.05, 'frame'), 0.05);
  assert.equal(timeNumber(53.1, 'frame'), '53.1');
  assert.equal(timeNumber(53.1, 'real'), '35.4');
  assert.equal(timeNumber(1, 'real'), '0.67');
  assert.equal(timeNumber(3, 'real'), '2');
  assert.equal(timeNumber(0, 'real'), '0');
});

test('切换时间模式后，显示 DPS 乘交战时长仍等于整场伤害', () => {
  const frameSeconds = 62.25;
  const frameDps = 684270;
  const damage = frameDps * frameSeconds;

  assert.equal(displayDps(frameDps, 'frame'), frameDps);
  assert.equal(displayDps(frameDps, 'real'), 1026405);
  assert.equal(displaySeconds(frameSeconds, 'real'), 41.5);
  for (const mode of ['frame', 'real'] as const) {
    assert.equal(displayDps(frameDps, mode) * displaySeconds(frameSeconds, mode), damage);
  }
});

test('首帧击破按交战时长的六位小数显示仍能反算伤害', () => {
  const frameSeconds = 1 / 30;
  const damage = 500;
  const seconds = Number(timeNumber(frameSeconds, 'real', 6));
  const dps = displayDps(damage / frameSeconds, 'real');
  assert.ok(Math.abs(dps * seconds - damage) < 0.01);
});

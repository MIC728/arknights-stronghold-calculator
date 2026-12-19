import assert from 'node:assert/strict';
import test from 'node:test';
import chen from '../src/data/json/chen3-attack-frames.json' with { type: 'json' };
import { AttackFrameSchedule, attackFrameRow, type AttackFrameProfile, type AttackFrameRow } from '../src/timing/attack-frame-schedule.ts';

const profile = chen as unknown as AttackFrameProfile;

test('起手同步执行到第一个等待点，同帧协程推进不会重复发射', () => {
  const s = new AttackFrameSchedule(profile);
  const row: AttackFrameRow = [4, 3, 4 * profile.step, 3 * profile.step, [0, 0, 1], false];
  const hits: number[] = [];
  const emit = (_: string, index: number) => hits.push(index);
  s.sync(8, 's3', row);
  s.start(8, 's3', row, { targets: [0], castIndex: 0 }, emit);
  assert.deepEqual(hits, [0, 1]);
  s.advance(8, 's3', emit);
  assert.deepEqual(hits, [0, 1]);
  s.advance(9, 's3', emit);
  assert.deepEqual(hits, [0, 1, 2]);
});

test('同步首段切模式并重入时，旧动作不能继续发射或清掉新动作', () => {
  const s = new AttackFrameSchedule(profile);
  const old: AttackFrameRow = [1, 0, profile.step, 0, [0, 0], true];
  const next: AttackFrameRow = [5, 3, 5 * profile.step, 3 * profile.step, [0, 2], false];
  const hits: string[] = [];
  const emit = (form: string, index: number) => hits.push(form + index);
  s.sync(8, 's3', old);
  s.start(8, 's3', old, { targets: [0], castIndex: 0 }, (form, index) => {
    emit(form, index);
    s.sync(8, 'normal', next, { state: 'attack', phase: 'buffTick' });
    s.start(8, 'normal', next, { targets: [0], castIndex: null }, emit);
  });
  assert.equal(s.nextStart, 13);
  s.advance(10, 'normal', emit);
  assert.deepEqual(hits, ['s30', 'normal0', 'normal1']);
});

test('同一对象只改攻速保留连击，实际卸载再挂载才清理', () => {
  const row = attackFrameRow(profile, 's3', 540, 125 / 540)!;
  const faster = attackFrameRow(profile, 's3', 541, 125 / 541)!;
  for (const detach of [false, true]) {
    const s = new AttackFrameSchedule(profile);
    const hits: number[] = [];
    s.sync(0, 's3', row);
    s.start(0, 's3', row, { targets: [0], castIndex: 0 }, (_, segment) => hits.push(segment));
    s.advance(3, 's3', (_, segment) => hits.push(segment));
    s.sync(4, 's3', faster, detach ? { state: 'attack', phase: 'buffTick' } : undefined);
    s.advance(4, 's3', (_, segment) => hits.push(segment));
    s.advance(5, 's3', (_, segment) => hits.push(segment));
    assert.deepEqual(hits, detach ? [0] : [0, 1, 2]);
  }
});

test('陈 S3 切回普攻时，攻击态可以重入，待机态需要等下一次状态机检查', () => {
  const skill = attackFrameRow(profile, 's3', 540, 125 / 540)!;
  const normal = attackFrameRow(profile, 'normal', 540, 125 / 540)!;
  for (const [state, phase, first] of [
    ['attack', 'buffTick', 400], ['idle', 'buffTick', 401], ['idle', 'beforeFsm', 400],
  ] as const) {
    const s = new AttackFrameSchedule(profile);
    const hits: number[] = [];
    s.sync(396, 's3', skill);
    if (state === 'attack') {
      s.start(396, 's3', skill, { targets: [0], castIndex: 0 }, (_, segment) => hits.push(segment));
      s.advance(399, 's3', (_, segment) => hits.push(segment));
    }
    s.sync(400, 'normal', normal, { state, phase });
    s.advance(400, 'normal', (_, segment) => hits.push(segment));
    assert.deepEqual(hits, state === 'attack' ? [0] : []);
    assert.equal(s.nextStart, first);
  }
});

test('恢复未冷却的旧组件时，重入攻击态也不能跳过冷却', () => {
  const normal = attackFrameRow(profile, 'normal', 100, 1.25)!;
  const skill = attackFrameRow(profile, 's3', 100, 1.25)!;
  for (const phase of ['buffTick', 'afterCooldown'] as const) {
    const s = new AttackFrameSchedule(profile);
    s.sync(0, 'normal', normal);
    s.start(0, 'normal', normal, { targets: [0], castIndex: null }, () => assert.fail('unexpected immediate hit'));
    s.sync(5, 's3', skill, { state: 'attack', phase: 'buffTick' });
    s.sync(45, 'normal', normal, { state: 'attack', phase });
    const ticks = Math.ceil((normal[2] - 4 * profile.step - profile.readyTolerance) / profile.step);
    assert.equal(s.nextStart, 45 + ticks + Number(phase === 'afterCooldown'));
  }
});

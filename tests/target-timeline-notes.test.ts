import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTargetTimeline } from '../src/engine/target.ts';

test('时间窗覆盖提示仅属于本次查询', () => {
  const timeline = buildTargetTimeline({ def: 0, res: 0, hp: 100 }, [
    { k: 'defShred', v: 10, name: 'test', src: 'test', start: 1, end: 2, uptime: { mode: 'from-timeline' } },
  ]);
  assert.equal(timeline.at(1).notes.length, 1);
  assert.deepEqual(timeline.at(2).notes, []);
  assert.deepEqual(timeline.at(0).notes, []);
});

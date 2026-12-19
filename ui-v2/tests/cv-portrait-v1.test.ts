import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PORTRAIT_MIN_MARGIN,
  PORTRAIT_MIN_SCORE,
  confident,
  mergePortraitHints,
} from '../src/cv/portrait-v1.ts';
import {
  UNANCHORED_NATIVE_CARD_HEIGHT,
  cardFrameBottom,
  tallNativeCard,
} from '../src/cv/card-frame.ts';
import { expandPortraitCandidates } from '../src/cv/identity.ts';

test('confident accepts 0.60+ matches with >= 0.04 margin and rejects tight margins or low scores', () => {
  assert.equal(PORTRAIT_MIN_SCORE, 0.60);
  assert.equal(PORTRAIT_MIN_MARGIN, 0.04);
  assert.equal(confident([
    { id: 'char_358_lisa', name: '铃兰', score: 0.643 },
    { id: 'char_127_estell', name: '艾丝黛尔', score: 0.585 },
  ]), true);
  assert.equal(confident([
    { id: 'char_472_pasngr', name: '异客', score: 0.59 },
    { id: 'char_291_aglina', name: '安洁莉娜', score: 0.42 },
  ]), false);
  assert.equal(confident([
    { id: 'char_4014_lunacu', name: '夏栎', score: 0.677 },
    { id: 'char_4144_chilie', name: '忍冬', score: 0.668 },
  ]), false);
  assert.equal(confident([{ id: 'only', name: 'only', score: 0.9 }]), false);
});

test('mergePortraitHints interleaves both crops without duplicates up to the limit', () => {
  const a = ['a1', 'a2', 'shared', 'a4', 'a5'].map((id, i) => ({ id, name: id, score: 0.5 - i * 0.01 }));
  const b = ['b1', 'a2', 'b3', 'b4', 'b5'].map((id, i) => ({ id, name: id, score: 0.5 - i * 0.01 }));
  assert.deepEqual(mergePortraitHints(a, b, 6), ['a1', 'b1', 'a2', 'shared', 'b3', 'a4']);
  assert.deepEqual(mergePortraitHints(a, b, 2), ['a1', 'b1']);
});

test('cardFrameBottom keeps tall native height when a game_report row has no equipment slots', () => {
  const y0 = 133;
  const width = 194;
  // Unanchored game_report (e.g. all equipment slots empty) stays tall enough for matchTallOperator.
  const unanchored = cardFrameBottom('game_report', y0, width, undefined, undefined);
  assert.equal(unanchored, y0 + width * UNANCHORED_NATIVE_CARD_HEIGHT);
  assert.equal(tallNativeCard([293, y0, 293 + width, unanchored]), true);

  // Anchored game_report prefers the card's own slot top, then falls back to the row slot center.
  assert.equal(cardFrameBottom('game_report', y0, width, 374, 412), 374);
  assert.equal(cardFrameBottom('game_report', y0, width, undefined, 412), 412 - width * 0.22);

  // Non-native layouts stay square regardless of slot anchors.
  assert.equal(cardFrameBottom('web_report', y0, width, undefined, undefined), y0 + width);
  assert.equal(cardFrameBottom('web_report', y0, width, 374, 412), y0 + width);
  assert.equal(tallNativeCard([293, y0, 293 + width, y0 + width]), false);
});

test('expandPortraitCandidates retains descriptor top-k and appends unique embedding hints', () => {
  const order = ['op1', 'op2', 'op3', 'op4'];
  assert.deepEqual([...expandPortraitCandidates(order, 2, ['op2', 'char_346_aosta', 'char_150_snakek', 'op2'])], [
    'op1', 'op2', 'char_346_aosta', 'char_150_snakek',
  ]);
  assert.deepEqual([...expandPortraitCandidates(order, 3)], ['op1', 'op2', 'op3']);
  assert.deepEqual([...expandPortraitCandidates(order, 2, [])], ['op1', 'op2']);
});

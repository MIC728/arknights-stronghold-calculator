import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ICON_DY_SEARCH,
  ICON_SWEEP_MARGIN,
  ICON_SWEEP_OK,
  iconSweepCoarseSteps,
  iconSweepTailSteps,
  partitionReportCards,
  shouldAcceptHintPortrait,
  shouldPreloadHeadDescriptors,
  shouldStopIconSweep,
  shouldWarmIdentityPool,
} from '../src/cv/report-schedule.ts';

test('iconSweepCoarseSteps orders inner offsets, wide centers, then outer offsets', () => {
  const steps = iconSweepCoarseSteps(37, 100);
  assert.deepEqual(steps.slice(0, 4), [
    { radius: 37, dy: 2, trackDy: true },
    { radius: 37, dy: -2, trackDy: true },
    { radius: 37, dy: 4, trackDy: true },
    { radius: 37, dy: -4, trackDy: true },
  ]);
  assert.deepEqual(steps.slice(4, 6), [
    { radius: 43, dy: 0, trackDy: false },
    { radius: 47, dy: 0, trackDy: false },
  ]);
  assert.deepEqual(
    steps.slice(6).map((s) => s.dy),
    [6, -6, 8, -8, 10, -10],
  );
  // Wide steps are omitted when maxSide * frac <= radius + 1.
  const tight = iconSweepCoarseSteps(47, 100);
  assert.equal(tight.some((s) => !s.trackDy), false);
});

test('iconSweepTailSteps refines ±1 around bestDy within bounds and appends shifted wide steps', () => {
  const visited = new Set([0, 2, -2, 4, -4, 6, -6, 8, -8, 10, -10]);
  assert.deepEqual(iconSweepTailSteps(37, 100, -4, visited), [
    { radius: 37, dy: -5, trackDy: true },
    { radius: 37, dy: -3, trackDy: true },
    { radius: 43, dy: -4, trackDy: false },
    { radius: 43, dy: 4, trackDy: false },
    { radius: 47, dy: -4, trackDy: false },
    { radius: 47, dy: 4, trackDy: false },
  ]);
  // Clamped at ±ICON_DY_SEARCH.
  const edge = iconSweepTailSteps(37, 100, ICON_DY_SEARCH, visited).filter((s) => s.trackDy);
  assert.deepEqual(edge.map((s) => s.dy), [ICON_DY_SEARCH - 1]);
});

test('shouldStopIconSweep requires both score floor and margin', () => {
  assert.equal(shouldStopIconSweep([ICON_SWEEP_OK, ICON_SWEEP_OK - ICON_SWEEP_MARGIN]), true);
  assert.equal(shouldStopIconSweep([0.92, 0.40, 0.55]), true);
  assert.equal(shouldStopIconSweep([0.84, 0.30]), false);
  assert.equal(shouldStopIconSweep([0.88, 0.70]), false);
  assert.equal(shouldStopIconSweep([0.95]), false);
  assert.equal(shouldStopIconSweep([]), false);
});

test('shouldAcceptHintPortrait enforces strict score and margin with >= 2 candidates', () => {
  const top = { id: 'char_332_archet', name: '空弦', score: 0.86 };
  assert.equal(shouldAcceptHintPortrait({ top, candidates: [top, { score: 0.75 }] }, 0.84, 0.10), true);
  // Rejects relaxed margin (0.88 - 0.81 = 0.07 < 0.10) that full matchPortrait allows.
  assert.equal(shouldAcceptHintPortrait({ top, candidates: [{ score: 0.88 }, { score: 0.81 }] }, 0.84, 0.10), false);
  assert.equal(shouldAcceptHintPortrait({ top, candidates: [{ score: 0.83 }, { score: 0.50 }] }, 0.84, 0.10), false);
  assert.equal(shouldAcceptHintPortrait({ top, candidates: [top] }, 0.84, 0.10), false);
  assert.equal(shouldAcceptHintPortrait({ top: null, candidates: [{ score: 0.95 }, { score: 0.40 }] }, 0.84, 0.10), false);
});

test('shouldWarmIdentityPool skips battle and zero-equipment game reports', () => {
  assert.equal(shouldWarmIdentityPool('battle', 8, 0, 3), false);
  assert.equal(shouldWarmIdentityPool('game_report', 8, 0, 3), false);
  assert.equal(shouldWarmIdentityPool('game_report', 8, 2, 3), false);
  assert.equal(shouldWarmIdentityPool('game_report', 8, 3, 3), true);
  assert.equal(shouldWarmIdentityPool('web_report', 8, 0, 3), true);
  assert.equal(shouldWarmIdentityPool('web_report', 1, 1, 3), false);
});

test('partitionReportCards keeps resolved game_report cards local and web_report cards pooled', () => {
  const cards = [
    { operator_id: 'a' },
    { operator_id: null },
    { operator_id: 'b' },
  ];
  const game = partitionReportCards(cards, false, 'game_report');
  assert.deepEqual(game.localCards, [{ operator_id: 'a' }, { operator_id: 'b' }]);
  assert.deepEqual(game.poolCards, [{ operator_id: null }]);

  const web = partitionReportCards(cards, false, 'web_report');
  assert.deepEqual(web.localCards, []);
  assert.equal(web.poolCards.length, 3);

  const art = partitionReportCards(cards, true, 'game_report');
  assert.deepEqual(art, { localCards: [], poolCards: [] });
});

test('shouldPreloadHeadDescriptors triggers only when unresolved cards lack >= 2 hints', () => {
  assert.equal(shouldPreloadHeadDescriptors('game_report', false, true, []), false);
  assert.equal(shouldPreloadHeadDescriptors('game_report', true, true, [{}]), false);
  assert.equal(shouldPreloadHeadDescriptors('battle', false, true, [{}]), false);
  assert.equal(shouldPreloadHeadDescriptors('web_report', false, false, [{}]), false);
  assert.equal(
    shouldPreloadHeadDescriptors('game_report', false, true, [
      { portraitHints: ['a', 'b'] },
      { portraitHints: ['c', 'd', 'e'] },
    ]),
    false,
  );
  assert.equal(
    shouldPreloadHeadDescriptors('game_report', false, true, [
      { portraitHints: ['a', 'b'] },
      { portraitHints: ['c'] },
    ]),
    true,
  );
  assert.equal(shouldPreloadHeadDescriptors('game_report', false, true, [{}]), true);
});

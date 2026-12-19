import assert from 'node:assert/strict';
import test from 'node:test';
import type { CvCard } from '../src/api/cv.ts';
import {
  SPRITE_GOLD_MIN_SCORE,
  SPRITE_MIN_COS,
  SPRITE_MIN_COS_PLUS_MARGIN,
  SPRITE_MIN_MARGIN,
  classifySpriteGold,
  dedupSprites,
  filterBenchCards,
  goldProbFromFlipLogits,
  isSpriteMatchAccepted,
  shouldKeepBgOverride,
} from '../src/cv/sprite-id.ts';

function makeCard(id: string, bbox: readonly [number, number, number, number]): CvCard {
  return {
    bbox: [...bbox],
    detection_score: 0.9,
    operator_id: id,
    operator_name: id,
    operator_candidates: [],
    state: null,
    detected_equipment_count: 0,
    slots: [],
  };
}

test('shouldKeepBgOverride protects against low-similarity background boxes while keeping strong detections', () => {
  // High cosine similarity overrides BG gate regardless of detector score.
  assert.equal(shouldKeepBgOverride(0.56, 0.40, 40, 60, true), true);
  assert.equal(shouldKeepBgOverride(0.49, 0.40, 40, 60, false), true);
  assert.equal(shouldKeepBgOverride(0.50, 0.40, 40, 60, true), false);

  // Strong detector score (>= 0.80) requires both aspect ratio >= 0.65 and cos1 >= 0.25.
  assert.equal(shouldKeepBgOverride(0.31, 0.82, 40, 50, true), true);
  assert.equal(shouldKeepBgOverride(0.31, 0.79, 40, 50, true), false);
  assert.equal(shouldKeepBgOverride(0.24, 0.92, 40, 50, true), false);
  assert.equal(shouldKeepBgOverride(0.40, 0.92, 100, 60, true), false);
});

test('filterBenchCards drops multi-unit and single-unit bottom bench rows on widescreen battles', () => {
  const W = 1920;
  const H = 1080;
  const field1 = makeCard('f1', [600, 320, 680, 430]);
  const field2 = makeCard('f2', [780, 325, 860, 435]);
  const field3 = makeCard('f3', [700, 440, 780, 550]);
  const bench1 = makeCard('b1', [520, 760, 600, 870]);
  const bench2 = makeCard('b2', [680, 765, 760, 875]);

  const keptMulti = filterBenchCards([field1, field2, field3, bench1, bench2], W, H);
  assert.deepEqual(keptMulti.map((c) => c.operator_id), ['f1', 'f2', 'f3']);

  const keptSingle = filterBenchCards([field1, field2, field3, bench1], W, H);
  assert.deepEqual(keptSingle.map((c) => c.operator_id), ['f1', 'f2', 'f3']);
});

test('filterBenchCards preserves single-row crops, narrow screenshots, and normal field formations', () => {
  // Single row near the bottom (e.g. cropped field screenshot) is preserved.
  const cropRow = [
    makeCard('f1', [400, 620, 500, 760]),
    makeCard('f2', [600, 625, 700, 765]),
  ];
  assert.deepEqual(filterBenchCards(cropRow, 1560, 810).map((c) => c.operator_id), ['f1', 'f2']);

  // Narrow (non-widescreen) image is never bench-filtered.
  const narrow = [
    makeCard('f1', [200, 200, 280, 310]),
    makeCard('b1', [200, 780, 280, 890]),
  ];
  assert.deepEqual(filterBenchCards(narrow, 1000, 1000).map((c) => c.operator_id), ['f1', 'b1']);

  // Two field rows with normal vertical spacing stay intact.
  const normalField = [
    makeCard('f1', [600, 340, 680, 450]),
    makeCard('f2', [600, 460, 680, 570]),
    makeCard('f3', [600, 575, 680, 685]),
  ];
  assert.deepEqual(filterBenchCards(normalField, 1920, 1080).map((c) => c.operator_id), ['f1', 'f2', 'f3']);
});

test('dedupSprites removes tiny boxes, overlapping duplicates, and enclosing large boxes', () => {
  const result = dedupSprites([
    { xyxy: [100, 100, 150, 170] as const, score: 0.90 },
    { xyxy: [104, 102, 152, 172] as const, score: 0.80 }, // IoU >= 0.50 -> drop
    { xyxy: [85, 85, 170, 195] as const, score: 0.70 }, // large enclosing box IoS >= 0.70 -> drop
    { xyxy: [300, 100, 308, 130] as const, score: 0.95 }, // width < 12px -> drop
    { xyxy: [300, 100, 360, 180] as const, score: 0.85 }, // distinct -> keep
  ]);
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((r) => r.score), [0.90, 0.85]);
});

test('goldProbFromFlipLogits averages flip logits and matches softmax[:, 1]', () => {
  // avg logits: [(-1 + 1)/2, (3 + 1)/2] = [0, 2] -> sigmoid(2)
  const orig = new Float32Array([99, -99, -1, 3]);
  const flip = new Float32Array([-99, 99, 1, 1]);
  const p = goldProbFromFlipLogits(orig, flip, 2);
  assert.ok(Math.abs(p - 1 / (1 + Math.exp(-2))) < 1e-6);

  // Symmetric negative/positive extreme logits remain finite without overflow.
  assert.equal(goldProbFromFlipLogits([1000, -1000], [1000, -1000], 0), 0);
  assert.equal(goldProbFromFlipLogits([-1000, 1000], [-1000, 1000], 0), 1);
  assert.ok(Math.abs(goldProbFromFlipLogits([0.5, 0.5], [0.5, 0.5], 0) - 0.5) < 1e-12);
});

test('classifySpriteGold applies 0.55 default threshold and preserves null when absent', () => {
  assert.equal(SPRITE_GOLD_MIN_SCORE, 0.55);
  assert.equal(classifySpriteGold(null), null);
  assert.equal(classifySpriteGold(Number.NaN), null);
  assert.equal(classifySpriteGold(0.5499), 'normal');
  assert.equal(classifySpriteGold(0.55), 'golden');
  assert.equal(classifySpriteGold(0.883), 'golden');
  assert.equal(classifySpriteGold(0.70, 0.75), 'normal');
});

test('isSpriteMatchAccepted enforces cos floor by default and supports optional margin/sum overrides', () => {
  assert.equal(SPRITE_MIN_COS, 0.35);
  assert.equal(SPRITE_MIN_MARGIN, 0);
  assert.equal(SPRITE_MIN_COS_PLUS_MARGIN, 0);
  assert.equal(isSpriteMatchAccepted(0.55, 0.09), true);
  assert.equal(isSpriteMatchAccepted(0.43, 0.00), true);   // tight margin still auto-fills Top-1
  assert.equal(isSpriteMatchAccepted(0.35, 0.00), true);   // exact cos floor passes
  assert.equal(isSpriteMatchAccepted(0.349, 0.30), false); // cos < 0.35 rejected
  // Explicit custom overrides still work when requested.
  assert.equal(isSpriteMatchAccepted(0.547, 0.061, 0.40, 0.04, 0.64), false);
  assert.equal(isSpriteMatchAccepted(0.547, 0.061, 0.40, 0.04, 0.60), true);
});

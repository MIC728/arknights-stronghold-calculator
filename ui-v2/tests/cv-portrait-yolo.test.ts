import assert from 'node:assert/strict';
import test from 'node:test';
import { portraitEmbedding, portraitSearchBox } from '../src/cv/portrait-yolo.ts';

test('YOLO embedding preserves the spatial and channel order of the letterboxed face', () => {
  const channels = 2;
  const width = 4;
  const height = 4;
  const data = new Float32Array(channels * width * height);
  for (let c = 0; c < channels; c++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) data[c * width * height + y * width + x] = 100 * c + 10 * y + x;
    }
  }
  const vector = portraitEmbedding({
    data, channels, width, height, gain: 2, padX: 4, padY: 4, offset: [5, 7], sourceWidth: 16, sourceHeight: 16,
  }, [3, 5, 15, 17], 0);
  assert.deepEqual([...vector], [
    0, 100, 1, 101, 2, 102,
    10, 110, 11, 111, 12, 112,
    20, 120, 21, 121, 22, 122,
  ]);
});

test('context expansion is proportional and stops at the source image bounds', () => {
  const frame = { offset: [100, 200] as const, sourceWidth: 90, sourceHeight: 60 };
  assert.deepEqual(portraitSearchBox([130, 220, 160, 240], frame), [124, 216, 166, 244]);
  assert.deepEqual(portraitSearchBox([101, 227, 181, 258], frame), [100, 220.8, 190, 260]);
});

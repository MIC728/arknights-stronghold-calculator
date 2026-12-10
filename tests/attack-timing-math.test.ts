import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { durationQ32, intervalQ32 } from '../src/timing/attack-timing-math.ts';

interface FixtureForm {
  readonly name: string;
  readonly baseInterval: number;
  readonly baseQ32: number;
  readonly clipSeconds: number | null;
  readonly maxAnimScale: number | null;
  readonly affectedBySlowDown: boolean;
  readonly minimumAspd: number;
  readonly offset: number;
  readonly count: number;
}

const index = JSON.parse(readFileSync(new URL('./fixtures/attack-q32.json', import.meta.url), 'utf8')) as {
  forms: FixtureForm[];
};
const buffer = readFileSync(new URL('./fixtures/attack-q32.bin', import.meta.url));
const pairs = new Float64Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 8);

test('TS Q32 冷却与动作时长对全部 52,209 行逐 bit 一致', () => {
  let checked = 0;
  for (const form of index.forms) {
    for (let row = 0; row < form.count; row++) {
      const aspd = form.minimumAspd + row / 10;
      const cooldown = intervalQ32(form.baseQ32, aspd);
      const duration = form.clipSeconds == null
        ? cooldown
        : durationQ32(cooldown, form.clipSeconds, form.maxAnimScale, form.affectedBySlowDown);
      const offset = (form.offset + row) * 2;
      assert.equal(cooldown, pairs[offset], `${form.name} cooldown @${aspd}`);
      assert.equal(duration, pairs[offset + 1], `${form.name} duration @${aspd}`);
      checked += 1;
    }
  }
  assert.equal(checked, 52_209);
});

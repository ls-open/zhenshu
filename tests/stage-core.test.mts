import test from 'node:test';
import assert from 'node:assert/strict';
import {computeStage} from '../src/design-system/stage-core.ts';

test('landscape 1920x1080', () => {
  const s = computeStage(1920, 1080);
  assert.equal(s.portrait, false);
  assert.equal(s.square, false);
  assert.equal(s.k, 1);
  assert.equal(s.ts, 1);
  assert.equal(s.fs(80), 80);
  assert.equal(s.safeX, 125);
  assert.equal(s.safeY, 92);
});

test('portrait 1080x1920 scales type and margins', () => {
  const s = computeStage(1080, 1920);
  assert.equal(s.portrait, true);
  assert.equal(s.safeX, 70);
  assert.ok(s.ts > 1);
  assert.equal(s.fs(100), 128);
});

test('square and 2K', () => {
  assert.equal(computeStage(1080, 1080).square, true);
  const k = computeStage(1440, 2560);
  assert.equal(k.k, 1440 / 1080);
  assert.equal(k.portrait, true);
});

test('cols stay inside safe area', () => {
  for (const [w, h] of [[1920, 1080], [1080, 1920], [1440, 2560], [1080, 1080]]) {
    const s = computeStage(w, h);
    const first = s.cols(0);
    const last = s.cols(11);
    assert.ok(first.left >= s.safeX);
    assert.ok(last.left + last.width <= w - s.safeX + 1);
  }
});

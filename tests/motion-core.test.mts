import test from 'node:test';
import assert from 'node:assert/strict';
import {progress} from '../src/core/motion.ts';
import {createNarrationTimeline} from '../src/modules/narration/index.ts';

test('progress handles steps and named easing', () => {
  assert.equal(progress(9, 10, 0), 0);
  assert.equal(progress(10, 10, 0), 1);
  assert.equal(progress(5, 0, 10, 'linear'), 0.5);
  assert.ok(progress(5, 0, 10, 'out') > 0.5);
});

test('createNarrationTimeline preserves scene, line and total frame behavior', () => {
  const manifest = {
    lines: {
      s01: {text: 'one', file: 's01.wav', seconds: 1.1, framesAtFps: 33},
      s02: {text: 'two', file: 's02.wav', seconds: 0.5, framesAtFps: 15},
      s03: {text: 'three', file: 's03.wav', seconds: 0.4, framesAtFps: 12},
    },
  };
  const timeline = createNarrationTimeline({
    slug: 'demo',
    manifest,
    sceneDefs: [
      {id: 'a', lines: ['s01', 's02']},
      {id: 'b', lines: ['s03']},
    ],
  });

  assert.equal(timeline.LINES.s01.from, 0);
  assert.equal(timeline.LINES.s01.duration, 33);
  assert.equal(timeline.LINES.s02.from, 41);
  assert.equal(timeline.LINES.s03.from, 80);
  assert.equal(timeline.LINES.s03.audio, 'audio/demo/s03.wav');
  assert.deepEqual(timeline.SCENES.a, {id: 'a', from: 0, duration: 80});
  assert.deepEqual(timeline.SCENES.b, {id: 'b', from: 80, duration: 48});
  assert.equal(timeline.TOTAL_FRAMES, 128);
  assert.equal(timeline.SCENES.b.from + timeline.SCENES.b.duration, timeline.TOTAL_FRAMES);
  assert.equal(timeline.rel('a', 's02'), 41);
  assert.equal(timeline.rel('b', 's03'), 0);
  assert.equal(timeline.AUDIO_LINES.length, 3);
});

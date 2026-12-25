import test from 'node:test';
import assert from 'node:assert/strict';
import {computeNarrationTiming, diffPlanTiming, parseNarrationTimelineSource, syncPlanTiming} from '../scripts/lib/narration-plan.mjs';

const SOURCE = `
export const SCENE_DEFS: {id: string; lines: string[]}[] = [
  {id: 'hook', lines: ['s01']},
  {id: 'body', lines: ['s02']},
  {id: 'close', lines: ['s03']},
];
export const timeline = createNarrationTimeline({
  slug: 'demo',
  manifest,
  sceneDefs: SCENE_DEFS,
  fps: 30,
  leadIn: 0,
  lineGap: 4,
  sceneGap: 8,
  tail: 10,
});
`;

const MANIFEST = {lines: {
  s01: {seconds: 1.2, file: 's01.mp3', text: '一'},
  s02: {seconds: 2.01, file: 's02.mp3', text: '二'},
  s03: {seconds: 1, file: 's03.mp3', text: '三'},
}};

test('narration-plan: 解析 SCENE_DEFS 与时间线参数', () => {
  const parsed = parseNarrationTimelineSource(SOURCE);
  assert.deepEqual(parsed.sceneDefs, [{id: 'hook', lines: ['s01']}, {id: 'body', lines: ['s02']}, {id: 'close', lines: ['s03']}]);
  assert.deepEqual(parsed.options, {fps: 30, leadIn: 0, lineGap: 4, sceneGap: 8, tail: 10});
});

test('narration-plan: 按真实配音时长计算场景区间并检测计划漂移', async () => {
  const timing = await computeNarrationTiming({source: SOURCE, manifest: MANIFEST});
  assert.equal(timing.totalFrames, 153);
  assert.deepEqual(timing.scenes, [
    {id: 'hook', from: 0, to: 44},
    {id: 'body', from: 44, to: 113},
    {id: 'close', from: 113, to: 153},
  ]);
  const stale = {
    durationInFrames: 200,
    shots: [
      {id: 'a', from: 0, to: 50},
      {id: 'b', from: 50, to: 150},
      {id: 'c', from: 150, to: 200},
    ],
  };
  const drift = diffPlanTiming(stale, timing);
  assert.equal(drift.length, 4);
  assert.match(drift.join('\n'), /计划总帧数 200/);
  assert.match(drift.join('\n'), /第 1 镜 a/);
});

test('narration-plan: 同步只改帧边界与总帧，不修改原对象和镜头意图', async () => {
  const timing = await computeNarrationTiming({source: SOURCE, manifest: MANIFEST});
  const plan = {
    durationInFrames: 200,
    shots: [
      {id: 'hook', intent: '保留', from: 0, to: 50},
      {id: 'body', intent: '保留', from: 50, to: 150},
      {id: 'close', intent: '保留', from: 150, to: 200},
    ],
  };
  const next = syncPlanTiming(plan, timing);
  assert.deepEqual(next, {
    durationInFrames: 153,
    shots: [
      {id: 'hook', intent: '保留', from: 0, to: 44},
      {id: 'body', intent: '保留', from: 44, to: 113},
      {id: 'close', intent: '保留', from: 113, to: 153},
    ],
  });
  assert.equal(plan.durationInFrames, 200);
  assert.deepEqual(diffPlanTiming(next, timing), []);
  assert.throws(() => syncPlanTiming({durationInFrames: 1, shots: []}, timing), /镜头数/);
});

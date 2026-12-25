import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeShotPlan,
  buildSheetTiles,
  buildShotSamples,
  diffKey,
  formatReviewSummary,
  frameDiffFromLuma,
  frameStatsFromLuma,
  validateShotPlan,
} from '../scripts/lib/review-core.mjs';

function makePlan() {
  return {
    version: 1,
    composition: 'demo',
    title: '审片测试',
    fps: 30,
    durationInFrames: 40,
    shots: [
      {
        id: 'first',
        from: 0,
        to: 20,
        title: '第一镜',
        intent: '验证连续运动',
        compositionMode: 'focus',
        transition: 'open',
      },
      {
        id: 'second',
        from: 20,
        to: 40,
        title: '第二镜',
        intent: '验证切点与固定画面',
        compositionMode: 'comparison',
        transition: 'continuous',
      },
    ],
  };
}

test('shot-plan: 合法计划通过并生成唯一采样帧', () => {
  const plan = makePlan();
  assert.deepEqual(validateShotPlan(plan, {expectedComposition: 'demo'}), []);
  const sampled = buildShotSamples(plan);
  assert.deepEqual(sampled.frames, [0, 9, 10, 19, 20, 29, 30, 39]);
  assert.deepEqual(sampled.shots[0].samples, {entry: 0, start: 0, mid: 9, motionA: 9, motionB: 10, end: 19});
  assert.deepEqual(buildSheetTiles(plan).map((tile) => [tile.row, tile.col, tile.frame]), [
    [0, 0, 0],
    [0, 1, 9],
    [0, 2, 19],
    [1, 0, 20],
    [1, 1, 29],
    [1, 2, 39],
  ]);
});

test('shot-plan: 擦除转场跳过色块首帧，切点检查仍保留 entry', () => {
  const plan = makePlan();
  plan.durationInFrames = 60;
  plan.shots[1].to = 60;
  plan.shots[1].transition = 'wipe';
  const second = buildShotSamples(plan).shots[1].samples;
  assert.deepEqual(second, {entry: 20, start: 34, mid: 39, motionA: 39, motionB: 40, end: 59});
});

test('shot-plan: 拦截缺口、重叠与错误枚举', () => {
  const plan = makePlan();
  plan.composition = 'other';
  plan.fps = 0;
  plan.shots[0].from = 2;
  plan.shots[0].transition = 'open';
  plan.shots[1].from = 18;
  plan.shots[1].to = 41;
  plan.shots[1].transition = 'open';
  plan.shots[1].compositionMode = 'cards';

  const errors = validateShotPlan(plan, {expectedComposition: 'demo'});
  const rules = new Set(errors.map((error) => error.rule));
  assert.ok(rules.has('shot-plan-duration'));
  assert.ok(rules.has('shot-plan-composition'));
  assert.ok(rules.has('shot-plan-range'));
  assert.ok(rules.has('shot-plan-coverage'));
  assert.ok(rules.has('shot-plan-fields'));
  assert.match(errors.map((error) => error.msg).join('\n'), /只有第一个镜头可以使用 open/);
});

test('metrics: 亮度统计与帧差保持确定性', () => {
  const black = frameStatsFromLuma(new Uint8Array([0, 0, 0, 0]));
  assert.equal(black.mean, 0);
  assert.equal(black.stddev, 0);
  assert.equal(black.flat, true);
  assert.equal(black.black, true);

  const varied = frameStatsFromLuma(new Uint8Array([0, 100, 200, 255]));
  assert.ok(Math.abs(varied.stddev - 97.492) < 0.001);
  assert.equal(varied.flat, false);
  assert.equal(varied.black, false);
  assert.equal(varied.min, 0);
  assert.equal(varied.max, 255);

  const diff = frameDiffFromLuma(new Uint8Array([0, 10, 20, 30]), new Uint8Array([5, 10, 30, 20]));
  assert.equal(diff.meanAbs, 6.25);
  assert.equal(diff.changedRatio, 0.5);
});

function makeMetrics(plan, {motion = 2, boundary = 2, blackLast = false} = {}) {
  const sampled = buildShotSamples(plan);
  const frameStats = new Map();
  const frameDiffs = new Map();
  for (const frame of sampled.frames) frameStats.set(frame, {mean: 100, stddev: 20, min: 20, max: 220, flat: false, black: false});
  if (blackLast) frameStats.set(sampled.frames.at(-1), {mean: 0, stddev: 0, min: 0, max: 0, flat: true, black: true});
  for (const [index, shot] of sampled.shots.entries()) {
    const s = shot.samples;
    frameDiffs.set(diffKey(s.start, s.mid), {meanAbs: motion, changedRatio: 0.2});
    frameDiffs.set(diffKey(s.mid, s.end), {meanAbs: motion, changedRatio: 0.2});
    frameDiffs.set(diffKey(s.motionA, s.motionB), {meanAbs: motion / 2, changedRatio: 0.05});
    if (index > 0) {
      frameDiffs.set(diffKey(sampled.shots[index - 1].samples.end, s.entry), {meanAbs: boundary, changedRatio: 0.1});
    }
  }
  return {frameStats, frameDiffs};
}

test('review report: 有画面变化时不报静态提示', () => {
  const plan = makePlan();
  const report = analyzeShotPlan(plan, makeMetrics(plan));
  assert.equal(report.summary.shots, 2);
  assert.equal(report.summary.warnings, 0);
  assert.equal(report.contactSheet.columns, 3);
  assert.equal(report.contactSheet.tiles.length, 6);
  assert.match(formatReviewSummary(report), /结论: 无警告/);
});

test('review report: 黑帧成为警告，整镜无变化成为提示', () => {
  const plan = makePlan();
  const metrics = makeMetrics(plan, {motion: 0, boundary: 0, blackLast: true});
  const report = analyzeShotPlan(plan, metrics);
  const firstCodes = report.shots[0].findings.map((finding) => finding.code);
  const secondCodes = report.shots[1].findings.map((finding) => finding.code);
  assert.ok(firstCodes.includes('static-shot'));
  assert.ok(secondCodes.includes('black-frame'));
  assert.equal(report.summary.warnings, 1);
  assert.equal(report.summary.hints, 2);
  assert.equal(report.summary.passed, false);
});

test('review report: 保留高清复核清单，并提示自动指标不替代实际看画面', () => {
  const plan = makePlan();
  const inspection = {
    fullResolution: true,
    framesDir: 'out/review/demo/inspection-frames',
    manifestPath: 'out/review/demo/inspection-manifest.json',
    resolution: {width: 1920, height: 1080},
    frames: [
      {shotId: 'first', role: 'start', frame: 0, file: 'out/review/demo/inspection-frames/shot-01-start.png'},
      {shotId: 'first', role: 'mid', frame: 9, file: 'out/review/demo/inspection-frames/shot-01-mid.png'},
      {shotId: 'first', role: 'end', frame: 19, file: 'out/review/demo/inspection-frames/shot-01-end.png'},
    ],
  };
  const report = analyzeShotPlan(plan, makeMetrics(plan), {inspection});
  assert.deepEqual(report.review.inspection, inspection);
  assert.deepEqual(report.review.inspection.frames.map((item) => item.role), ['start', 'mid', 'end']);
  const summary = formatReviewSummary(report);
  assert.match(summary, /高清复核帧: out\/review\/demo\/inspection-frames/);
  assert.match(summary, /请实际查看高清帧检查文字裁切、重叠、构图与语义/);
});

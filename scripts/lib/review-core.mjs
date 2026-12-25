// 镜头计划校验、抽帧规则与审片指标。这里保持纯逻辑，渲染和 PNG 读写留给 scripts/review.mjs。

export const SHOT_PLAN_VERSION = 1;
export const MIN_SHOT_FRAMES = 4;
export const DEFAULT_REVIEW_SCALE = 0.25;
export const DEFAULT_TRANSITION_SAMPLE_OFFSET = 14;
export const SHEET_COLUMNS = 3;

export const COMPOSITION_MODES = Object.freeze([
  'focus',
  'comparison',
  'sequence',
  'spatial',
  'montage',
  'recap',
]);

export const ENTRY_TRANSITIONS = Object.freeze([
  'open',
  'cut',
  'wipe',
  'crossfade',
  'continuous',
]);

export const REVIEW_THRESHOLDS = Object.freeze({
  flatStddev: 1.5,
  blackMean: 4,
  blackStddev: 2,
  staticMeanAbs: 0.08,
  staticAdjacentMeanAbs: 0.03,
  abruptAdjacentMeanAbs: 25,
  abruptChangedRatio: 0.45,
  boundaryJumpMeanAbs: 35,
  boundaryJumpChangedRatio: 0.5,
  unchangedBoundaryMeanAbs: 0.1,
  unchangedBoundaryChangedRatio: 0.01,
});

const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

function pushError(errors, rule, msg) {
  errors.push({rule, msg});
}

/** 校验一份 shot-plan。返回空数组表示通过；规则名保持稳定，供 check 与 CLI 复用。 */
export function validateShotPlan(plan, {expectedComposition} = {}) {
  const errors = [];
  if (!isPlainObject(plan)) {
    pushError(errors, 'shot-plan-shape', '计划必须是 JSON 对象');
    return errors;
  }
  if (plan.version !== SHOT_PLAN_VERSION) {
    pushError(errors, 'shot-plan-version', `version 必须是 ${SHOT_PLAN_VERSION}`);
  }
  if (!isNonEmptyString(plan.composition)) {
    pushError(errors, 'shot-plan-composition', 'composition 不能为空');
  } else if (expectedComposition && plan.composition !== expectedComposition) {
    pushError(errors, 'shot-plan-composition', `composition 是 ${plan.composition}，预期 ${expectedComposition}`);
  }
  if (!isPositiveInteger(plan.fps)) {
    pushError(errors, 'shot-plan-duration', 'fps 必须是正整数');
  }
  if (!isPositiveInteger(plan.durationInFrames)) {
    pushError(errors, 'shot-plan-duration', 'durationInFrames 必须是正整数');
  }
  if (plan.width !== undefined && !isPositiveInteger(plan.width)) {
    pushError(errors, 'shot-plan-duration', 'width 存在时必须是正整数');
  }
  if (plan.height !== undefined && !isPositiveInteger(plan.height)) {
    pushError(errors, 'shot-plan-duration', 'height 存在时必须是正整数');
  }

  if (!Array.isArray(plan.shots) || plan.shots.length === 0) {
    pushError(errors, 'shot-plan-shots', 'shots 必须是非空数组');
    return errors;
  }

  const seenIds = new Set();
  let previousTo = null;
  for (const [index, shot] of plan.shots.entries()) {
    const label = `shots[${index}]`;
    if (!isPlainObject(shot)) {
      pushError(errors, 'shot-plan-shape', `${label} 必须是对象`);
      continue;
    }
    if (!isNonEmptyString(shot.id)) {
      pushError(errors, 'shot-plan-fields', `${label}.id 不能为空`);
    } else if (seenIds.has(shot.id)) {
      pushError(errors, 'shot-plan-fields', `shot id 重复: ${shot.id}`);
    } else {
      seenIds.add(shot.id);
    }

    if (!isNonEmptyString(shot.title)) {
      pushError(errors, 'shot-plan-fields', `${label}.title 不能为空`);
    }
    if (!isNonEmptyString(shot.intent)) {
      pushError(errors, 'shot-plan-fields', `${label}.intent 不能为空`);
    }
    if (!COMPOSITION_MODES.includes(shot.compositionMode)) {
      pushError(errors, 'shot-plan-fields', `${label}.compositionMode 无效，可选: ${COMPOSITION_MODES.join(', ')}`);
    }
    if (!ENTRY_TRANSITIONS.includes(shot.transition)) {
      pushError(errors, 'shot-plan-fields', `${label}.transition 无效，可选: ${ENTRY_TRANSITIONS.join(', ')}`);
    } else if (index > 0 && shot.transition === 'open') {
      pushError(errors, 'shot-plan-fields', `${label}.transition 只有第一个镜头可以使用 open`);
    }

    if (!Number.isSafeInteger(shot.from) || !Number.isSafeInteger(shot.to)) {
      pushError(errors, 'shot-plan-range', `${label} 的 from / to 必须是整数帧`);
      continue;
    }
    if (shot.from < 0 || shot.to > plan.durationInFrames || shot.to <= shot.from) {
      pushError(errors, 'shot-plan-range', `${label} 区间 [${shot.from}, ${shot.to}) 越界或为空`);
    }
    if (shot.to - shot.from < MIN_SHOT_FRAMES) {
      pushError(errors, 'shot-plan-range', `${label} 至少需要 ${MIN_SHOT_FRAMES} 帧，才能完成首中尾与相邻帧检查`);
    }
    if (shot.sampleOffset !== undefined && (!Number.isSafeInteger(shot.sampleOffset) || shot.sampleOffset < 0)) {
      pushError(errors, 'shot-plan-range', `${label}.sampleOffset 必须是非负整数帧`);
    }
    if (index === 0 && shot.from !== 0) {
      pushError(errors, 'shot-plan-coverage', `第一个镜头必须从第 0 帧开始，当前是 ${shot.from}`);
    }
    if (previousTo !== null && shot.from !== previousTo) {
      const kind = shot.from > previousTo ? '空隙' : '重叠';
      pushError(errors, 'shot-plan-coverage', `第 ${index + 1} 个镜头与前一个之间出现${kind}: ${previousTo} → ${shot.from}`);
    }
    previousTo = shot.to;
  }

  if (isPositiveInteger(plan.durationInFrames) && previousTo !== plan.durationInFrames) {
    pushError(errors, 'shot-plan-coverage', `最后一个镜头结束于 ${previousTo}，计划时长是 ${plan.durationInFrames}`);
  }

  return errors;
}

/**
 * 为每个镜头生成切点帧、联系表首帧、中帧、相邻运动对与尾帧。
 * 擦除/交叉淡化在前几帧必然被转场色块覆盖，联系表首帧默认跳过 14 帧，切点检查仍使用原始 entry。
 */
export function buildShotSamples(plan) {
  const shots = plan.shots.map((shot) => {
    const length = shot.to - shot.from;
    const halfOffset = Math.floor((length - 1) / 2);
    const defaultOffset = shot.transition === 'wipe' || shot.transition === 'crossfade' ? DEFAULT_TRANSITION_SAMPLE_OFFSET : 0;
    const startOffset = Math.min(shot.sampleOffset ?? defaultOffset, halfOffset);
    const start = shot.from + startOffset;
    const middle = shot.from + halfOffset;
    const motionB = Math.min(shot.to - 1, middle + 1);
    return {
      id: shot.id,
      from: shot.from,
      to: shot.to,
      samples: {
        entry: shot.from,
        start,
        mid: middle,
        motionA: middle,
        motionB,
        end: shot.to - 1,
      },
      compositionMode: shot.compositionMode,
      transition: shot.transition,
    };
  });
  const frameSet = new Set();
  for (const shot of shots) {
    Object.values(shot.samples).forEach((frame) => frameSet.add(frame));
  }
  return {shots, frames: [...frameSet].sort((a, b) => a - b)};
}

/** 联系表固定三列，每行恰好一个镜头，顺序为首 / 中 / 尾。 */
export function buildSheetTiles(plan) {
  const {shots} = buildShotSamples(plan);
  return shots.flatMap((shot, row) =>
    ['start', 'mid', 'end'].map((role, col) => ({
      row,
      col,
      role,
      shotId: shot.id,
      frame: shot.samples[role],
    })),
  );
}

export function diffKey(a, b) {
  return a <= b ? `${a}:${b}` : `${b}:${a}`;
}

/** 灰度帧统计。输入为 0..255 的亮度数组。 */
export function frameStatsFromLuma(luma) {
  if (!luma || luma.length === 0) throw new Error('luma 不能为空');
  let sum = 0;
  let sumSq = 0;
  let min = 255;
  let max = 0;
  for (const value of luma) {
    sum += value;
    sumSq += value * value;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const mean = sum / luma.length;
  const variance = Math.max(0, sumSq / luma.length - mean * mean);
  const stddev = Math.sqrt(variance);
  return {
    mean,
    stddev,
    min,
    max,
    flat: stddev <= REVIEW_THRESHOLDS.flatStddev,
    black: mean <= REVIEW_THRESHOLDS.blackMean && stddev <= REVIEW_THRESHOLDS.blackStddev,
  };
}

/** 两帧灰度差。meanAbs 为 0..255 平均绝对差，changedRatio 为差值 ≥8 的像素比例。 */
export function frameDiffFromLuma(a, b) {
  if (!a || !b || a.length === 0 || a.length !== b.length) throw new Error('两帧亮度数组长度必须一致且非空');
  let total = 0;
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = Math.abs(a[i] - b[i]);
    total += diff;
    if (diff >= 8) changed++;
  }
  return {meanAbs: total / a.length, changedRatio: changed / a.length};
}

const round = (value, digits = 4) => Number(value.toFixed(digits));

function readCollection(collection, key, label) {
  const value = collection instanceof Map ? collection.get(key) : collection?.[key];
  if (value === undefined) throw new Error(`缺少审片指标: ${label} (${String(key)})`);
  return value;
}

function summarizeFrameStats(stats) {
  return {
    mean: round(stats.mean, 3),
    stddev: round(stats.stddev, 3),
    min: stats.min,
    max: stats.max,
    flat: Boolean(stats.flat),
    black: Boolean(stats.black),
  };
}

function summarizeDiff(diff) {
  return {meanAbs: round(diff.meanAbs, 4), changedRatio: round(diff.changedRatio, 5)};
}

/**
 * 根据计划与已经算好的帧统计/帧差生成审片报告。
 * 指标只做可复现的几何检查，不替代人看构图、语义和节奏。
 */
export function analyzeShotPlan(plan, {frameStats, frameDiffs}, meta = {}) {
  const sampled = buildShotSamples(plan);
  const shots = [];
  let warningCount = 0;
  let hintCount = 0;

  for (const [index, shot] of plan.shots.entries()) {
    const samples = sampled.shots[index].samples;
    const statsByRole = {
      start: readCollection(frameStats, samples.start, 'frame stats'),
      mid: readCollection(frameStats, samples.mid, 'frame stats'),
      end: readCollection(frameStats, samples.end, 'frame stats'),
    };
    const startToMid = readCollection(frameDiffs, diffKey(samples.start, samples.mid), 'frame diff');
    const midToEnd = readCollection(frameDiffs, diffKey(samples.mid, samples.end), 'frame diff');
    const adjacentMotion = readCollection(frameDiffs, diffKey(samples.motionA, samples.motionB), 'frame diff');
    const previous = index > 0 ? shots[index - 1] : null;
    const boundary = previous
      ? readCollection(frameDiffs, diffKey(previous.samples.end, samples.entry), 'boundary diff')
      : null;

    const findings = [];
    const addFinding = (severity, code, message, frame) => {
      findings.push({severity, code, message, ...(frame === undefined ? {} : {frame})});
      if (severity === 'warning') warningCount++;
      else hintCount++;
    };

    for (const [role, frame] of [['start', samples.start], ['mid', samples.mid], ['end', samples.end]]) {
      const stats = statsByRole[role];
      if (stats.black) {
        addFinding('warning', 'black-frame', `采样帧 ${frame} 接近全黑，检查是否漏画面、尾部留黑或转场过早收黑`, frame);
      } else if (stats.flat) {
        addFinding('hint', 'flat-frame', `采样帧 ${frame} 接近纯色，确认是否为有意留白`, frame);
      }
    }

    if (
      startToMid.meanAbs < REVIEW_THRESHOLDS.staticMeanAbs &&
      midToEnd.meanAbs < REVIEW_THRESHOLDS.staticMeanAbs &&
      adjacentMotion.meanAbs < REVIEW_THRESHOLDS.staticAdjacentMeanAbs
    ) {
      addFinding('hint', 'static-shot', '整镜几乎无画面变化，确认这是有意停留而不是漏做动画');
    }

    if (
      adjacentMotion.meanAbs >= REVIEW_THRESHOLDS.abruptAdjacentMeanAbs &&
      adjacentMotion.changedRatio >= REVIEW_THRESHOLDS.abruptChangedRatio
    ) {
      addFinding(
        'warning',
        'abrupt-adjacent-jump',
        `镜头中段相邻帧 ${samples.motionA}→${samples.motionB} 变化过大，检查闪帧、跳切或穿帮`,
        samples.motionB,
      );
    }

    if (boundary) {
      if (shot.transition === 'continuous') {
        if (
          boundary.meanAbs >= REVIEW_THRESHOLDS.boundaryJumpMeanAbs &&
          boundary.changedRatio >= REVIEW_THRESHOLDS.boundaryJumpChangedRatio
        ) {
          addFinding(
            'warning',
            'continuous-boundary-jump',
            `声明为 ${shot.transition}，但切点前后帧 ${previous.samples.end}→${samples.start} 差异很大，检查连续性`,
            samples.start,
          );
        }
      } else if (
        boundary.meanAbs <= REVIEW_THRESHOLDS.unchangedBoundaryMeanAbs &&
        boundary.changedRatio <= REVIEW_THRESHOLDS.unchangedBoundaryChangedRatio
      ) {
        addFinding(
          'hint',
          'entry-frame-unchanged',
          `声明为 ${shot.transition}，但切点前后帧几乎相同，确认切点是否真的需要`,
          samples.start,
        );
      }
    }

    shots.push({
      id: shot.id,
      title: shot.title,
      intent: shot.intent,
      from: shot.from,
      to: shot.to,
      compositionMode: shot.compositionMode,
      transition: shot.transition,
      sheetRow: index,
      samples,
      metrics: {
        frameStats: Object.fromEntries(Object.entries(statsByRole).map(([role, stats]) => [role, summarizeFrameStats(stats)])),
        startToMid: summarizeDiff(startToMid),
        midToEnd: summarizeDiff(midToEnd),
        adjacentMotion: summarizeDiff(adjacentMotion),
        boundaryFromPrevious: boundary ? summarizeDiff(boundary) : null,
      },
      findings,
    });
  }

  const compositionModes = [...new Set(plan.shots.map((shot) => shot.compositionMode))];
  const report = {
    version: SHOT_PLAN_VERSION,
    planPath: meta.planPath ?? null,
    composition: plan.composition,
    title: plan.title ?? plan.composition,
    fps: plan.fps,
    durationInFrames: plan.durationInFrames,
    review: {
      scale: meta.scale ?? DEFAULT_REVIEW_SCALE,
      sampledFrames: sampled.frames.length,
      contactSheetPath: meta.contactSheetPath ?? null,
      framesDir: meta.framesDir ?? null,
      inspection: meta.inspection ?? null,
    },
    contactSheet: {
      columns: SHEET_COLUMNS,
      rows: plan.shots.length,
      order: '每行一个镜头，从左到右为首帧 / 中帧 / 尾帧',
      tiles: buildSheetTiles(plan),
    },
    shots,
    summary: {
      shots: plan.shots.length,
      warnings: warningCount,
      hints: hintCount,
      passed: warningCount === 0,
      compositionModes,
    },
  };
  return report;
}

/** 终端摘要。详细指标留在 review.json。 */
export function formatReviewSummary(report) {
  const lines = [];
  lines.push(`审片报告 ${report.composition} · ${report.title}`);
  lines.push(`${report.summary.shots} 个镜头 · ${report.review.sampledFrames} 个采样帧 · scale ${report.review.scale}`);
  if (report.review.contactSheetPath) lines.push(`联系表: ${report.review.contactSheetPath}`);
  const inspection = report.review.inspection;
  if (inspection?.framesDir) {
    const resolution = inspection.resolution ? `，${inspection.resolution.width}×${inspection.resolution.height}` : '';
    lines.push(`高清复核帧: ${inspection.framesDir}（每镜首 / 中 / 尾${resolution}）`);
    lines.push('复核提示: 自动指标只查黑帧、静态、邻帧跳变与切点，请实际查看高清帧检查文字裁切、重叠、构图与语义');
  }
  for (const shot of report.shots) {
    const motion = shot.metrics.adjacentMotion.meanAbs;
    lines.push(
      `行 ${shot.sheetRow + 1} ${shot.id} · ${shot.from}–${shot.to - 1} · ${shot.compositionMode}` +
        ` · 首→中 ${shot.metrics.startToMid.meanAbs} · 中→尾 ${shot.metrics.midToEnd.meanAbs} · 邻帧 ${motion}`,
    );
    for (const finding of shot.findings) {
      lines.push(`  ${finding.severity === 'warning' ? '⚠' : '提示'} [${finding.code}] ${finding.message}`);
    }
  }
  lines.push(`结论: ${report.summary.passed ? '无警告' : `${report.summary.warnings} 条警告`}，${report.summary.hints} 条提示`);
  return lines.join('\n');
}

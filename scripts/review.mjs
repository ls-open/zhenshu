#!/usr/bin/env node
// 按 shot-plan 抽帧审片：低分辨率采样生成联系表和 JSON 指标，再保留每镜首 / 中 / 尾全分辨率复核帧。
// 用法: node scripts/review.mjs <composition-id> [--plan <shot-plan.json>] [--out <dir>] [--scale=0.25] [--gl=angle] [--keep-frames] [--strict] [--json]
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import pngjs from 'pngjs';
import {parseArgs, ROOT} from './lib/cli.mjs';
import {discoverWorkspaceProjects, findProjectForComposition, resolveProjectEntryPath} from './lib/project-meta.mjs';
import {
  captureChildOutput,
  clearRemotionBundleCache,
  resolveRemotionCli,
  runWithRootTimeoutRecovery,
} from './lib/remotion-runner.mjs';
import {
  analyzeShotPlan,
  buildSheetTiles,
  buildShotSamples,
  DEFAULT_REVIEW_SCALE,
  diffKey,
  formatReviewSummary,
  frameDiffFromLuma,
  frameStatsFromLuma,
  SHEET_COLUMNS,
  validateShotPlan,
} from './lib/review-core.mjs';

const {PNG} = pngjs;
const VALID_GL_RENDERERS = new Set(['angle', 'swangle', 'egl', 'angle-egl', 'swiftshader', 'vulkan']);
const USAGE = '用法: node scripts/review.mjs <composition-id> [--plan <shot-plan.json>] [--out <dir>] [--scale=0.25] [--gl=angle|swangle|egl|angle-egl|swiftshader|vulkan] [--keep-frames] [--strict] [--json]';

function displayPath(absolutePath) {
  const relative = path.relative(ROOT, absolutePath);
  return relative.startsWith('..') ? absolutePath : relative.split(path.sep).join('/');
}

function resolvePlanPath(id, explicitPath, projects) {
  if (explicitPath) return path.resolve(process.cwd(), explicitPath);
  const project = findProjectForComposition(projects, id);
  const candidates = [
    ...(project ? [path.join(project.dirPath, 'shot-plan.json')] : []),
    path.join(ROOT, 'videos', id, 'shot-plan.json'),
    path.join(ROOT, 'labs', id, 'shot-plan.json'),
    path.join(ROOT, 'src', 'samples', 'shot-plans', `${id}.json`),
  ].filter((candidate, index, all) => all.indexOf(candidate) === index);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error(`找不到 ${id} 的 shot-plan。已查找 ${candidates.map(displayPath).join(' 与 ')}；也可用 --plan 指定路径`);
  }
  return found;
}

function resolveScale(value) {
  if (value === undefined) return DEFAULT_REVIEW_SCALE;
  if (!/^\d+(?:\.\d+)?$/.test(String(value))) throw new Error('--scale 必须是数字');
  const scale = Number(value);
  if (!Number.isFinite(scale) || scale < 0.05 || scale > 1.5) {
    throw new Error('--scale 必须在 0.05 到 1.5 之间');
  }
  return scale;
}

async function runRemotion(entryRelative, id, frames, framesDir, {scale, gl, purpose}) {
  const cli = resolveRemotionCli(ROOT);
  const argv = [
    cli,
    'render',
    entryRelative,
    id,
    framesDir,
    '--sequence',
    `--frames=${frames.join(',')}`,
    '--image-format=png',
    '--concurrency=1',
    '--log=error',
  ];
  if (scale !== null) argv.push(`--scale=${scale}`);
  if (gl) argv.push(`--gl=${gl}`);

  return runWithRootTimeoutRecovery(async () => {
    fs.rmSync(framesDir, {recursive: true, force: true});
    fs.mkdirSync(framesDir, {recursive: true});
    return new Promise((resolve, reject) => {
      let child;
      let captured;
      try {
        child = spawn(process.execPath, argv, {cwd: ROOT, stdio: ['inherit', 'pipe', 'pipe']});
        captured = captureChildOutput(child);
      } catch (error) {
        reject(error);
        return;
      }
      let settled = false;
      child.once('error', (error) => {
        if (settled) return;
        settled = true;
        const failure = new Error(`无法启动 Remotion: ${error.message}`);
        failure.output = captured.text();
        reject(failure);
      });
      child.once('close', (code, signal) => {
        if (settled) return;
        settled = true;
        resolve({code, signal, output: captured.text()});
      });
    });
  }, {
    clearCache: () => clearRemotionBundleCache(ROOT),
    onRecover: () => {
      console.warn(`警告: ${purpose}时检测到 Remotion 根组件加载超时，已清理 production Webpack 缓存并重试一次`);
    },
  });
}

function readPngDimensions(filePath) {
  const header = Buffer.alloc(24);
  const fd = fs.openSync(filePath, 'r');
  try {
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length) throw new Error('PNG 文件过短');
  } finally {
    fs.closeSync(fd);
  }
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!header.subarray(0, 8).equals(signature) || header.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error(`不是有效的 PNG: ${displayPath(filePath)}`);
  }
  const width = header.readUInt32BE(16);
  const height = header.readUInt32BE(20);
  if (width <= 0 || height <= 0) throw new Error(`PNG 尺寸无效: ${displayPath(filePath)}`);
  return {width, height};
}

function collectRenderedFrames(framesDir, expectedFrames) {
  const files = fs.readdirSync(framesDir, {withFileTypes: true}).filter((entry) => entry.isFile() && entry.name.endsWith('.png'));
  const byFrame = new Map();
  for (const entry of files) {
    const match = /^element-(\d+)\.png$/i.exec(entry.name);
    if (!match) continue;
    byFrame.set(Number(match[1]), path.join(framesDir, entry.name));
  }
  const missing = expectedFrames.filter((frame) => !byFrame.has(frame));
  if (missing.length) throw new Error(`Remotion 输出缺少采样帧: ${missing.join(', ')}`);
  return byFrame;
}

function decodeFrame(filePath) {
  const png = PNG.sync.read(fs.readFileSync(filePath));
  const luma = new Uint8Array(png.width * png.height);
  for (let index = 0, pixel = 0; index < png.data.length; index += 4, pixel++) {
    const alpha = png.data[index + 3] / 255;
    const r = png.data[index] * alpha;
    const g = png.data[index + 1] * alpha;
    const b = png.data[index + 2] * alpha;
    luma[pixel] = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
  }
  return {png, luma, width: png.width, height: png.height};
}

function buildFrameMetrics(plan, decodedByFrame) {
  const frameStats = new Map();
  for (const [frame, decoded] of decodedByFrame) {
    frameStats.set(frame, frameStatsFromLuma(decoded.luma));
  }

  const pairSet = new Set();
  const addPair = (a, b) => pairSet.add(diffKey(a, b));
  const samples = buildShotSamples(plan).shots;
  for (const [index, shot] of samples.entries()) {
    const s = shot.samples;
    addPair(s.start, s.mid);
    addPair(s.mid, s.end);
    addPair(s.motionA, s.motionB);
    if (index > 0) addPair(samples[index - 1].samples.end, s.entry);
  }

  const frameDiffs = new Map();
  for (const key of pairSet) {
    const [a, b] = key.split(':').map(Number);
    frameDiffs.set(key, frameDiffFromLuma(decodedByFrame.get(a).luma, decodedByFrame.get(b).luma));
  }
  return {frameStats, frameDiffs};
}

function composeContactSheet(decodedByFrame, tiles) {
  if (tiles.length === 0) throw new Error('联系表没有可排入的采样帧');
  const first = decodedByFrame.get(tiles[0].frame);
  const {width, height} = first;
  for (const tile of tiles) {
    const image = decodedByFrame.get(tile.frame);
    if (image.width !== width || image.height !== height) {
      throw new Error(`采样帧尺寸不一致: ${tile.frame} 为 ${image.width}×${image.height}，预期 ${width}×${height}`);
    }
  }

  const rows = Math.ceil(tiles.length / SHEET_COLUMNS);
  const gap = 12;
  const margin = 12;
  const sheetWidth = margin * 2 + SHEET_COLUMNS * width + (SHEET_COLUMNS - 1) * gap;
  const sheetHeight = margin * 2 + rows * height + (rows - 1) * gap;
  const sheet = new PNG({width: sheetWidth, height: sheetHeight});
  for (let i = 0; i < sheet.data.length; i += 4) {
    sheet.data[i] = 18;
    sheet.data[i + 1] = 18;
    sheet.data[i + 2] = 22;
    sheet.data[i + 3] = 255;
  }

  for (const tile of tiles) {
    const image = decodedByFrame.get(tile.frame).png;
    const targetX = margin + tile.col * (width + gap);
    const targetY = margin + tile.row * (height + gap);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const src = (y * width + x) * 4;
        const dst = ((targetY + y) * sheetWidth + targetX + x) * 4;
        const alpha = image.data[src + 3] / 255;
        sheet.data[dst] = Math.round(image.data[src] * alpha + sheet.data[dst] * (1 - alpha));
        sheet.data[dst + 1] = Math.round(image.data[src + 1] * alpha + sheet.data[dst + 1] * (1 - alpha));
        sheet.data[dst + 2] = Math.round(image.data[src + 2] * alpha + sheet.data[dst + 2] * (1 - alpha));
        sheet.data[dst + 3] = 255;
      }
    }
  }
  return PNG.sync.write(sheet);
}

function publishInspectionFrames({plan, id, renderedByFrame, tempDir, targetDir}) {
  const tiles = buildSheetTiles(plan);
  const entries = [];
  let resolution = null;
  for (const tile of tiles) {
    const source = renderedByFrame.get(tile.frame);
    if (!source) throw new Error(`高清复核帧缺失: 镜头 ${tile.shotId} 的 ${tile.frame}`);
    const dimensions = readPngDimensions(source);
    if (!resolution) resolution = dimensions;
    if (dimensions.width !== resolution.width || dimensions.height !== resolution.height) {
      throw new Error(
        `高清复核帧尺寸不一致: 镜头 ${tile.shotId} 为 ${dimensions.width}×${dimensions.height}，` +
        `预期 ${resolution.width}×${resolution.height}`,
      );
    }
    const fileName = `shot-${String(tile.row + 1).padStart(2, '0')}-${tile.role}.png`;
    fs.copyFileSync(source, path.join(tempDir, fileName));
    entries.push({
      shotId: tile.shotId,
      shotTitle: plan.shots[tile.row].title,
      role: tile.role,
      frame: tile.frame,
      file: displayPath(path.join(targetDir, fileName)),
      width: dimensions.width,
      height: dimensions.height,
    });
  }
  for (const source of new Set(renderedByFrame.values())) fs.rmSync(source, {force: true});
  fs.rmSync(targetDir, {recursive: true, force: true});
  fs.renameSync(tempDir, targetDir);
  return {
    version: 1,
    composition: id,
    fullResolution: true,
    purpose: '供代理实际查看文字裁切、元素重叠、构图、可读性与语义，自动指标不替代这一步',
    framesDir: displayPath(targetDir),
    resolution,
    frames: entries,
  };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2), ['plan', 'out', 'scale', 'gl'], ['keep-frames', 'strict', 'json']);
  } catch (error) {
    console.error(`错误: ${error.message}\n${USAGE}`);
    return 2;
  }
  if (args.positional.length !== 1) {
    console.error(`错误: 需要且只能提供一个 composition id\n${USAGE}`);
    return 2;
  }
  const id = args.positional[0];
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    console.error(`错误: composition id 含非法字符: ${id}`);
    return 2;
  }
  if (args.values.gl !== undefined && !VALID_GL_RENDERERS.has(args.values.gl)) {
    console.error(`错误: 未知 OpenGL 渲染器: ${args.values.gl}\n${USAGE}`);
    return 2;
  }

  const workspace = discoverWorkspaceProjects(ROOT);
  if (workspace.errors.length) {
    for (const error of workspace.errors) console.error(`✗ [project-meta] ${error}`);
    return 1;
  }
  const project = findProjectForComposition(workspace.projects, id);
  const entryRelative = path.relative(ROOT, resolveProjectEntryPath(ROOT, project)).split(path.sep).join('/');

  let scale;
  let planPath;
  let plan;
  try {
    scale = resolveScale(args.values.scale);
    planPath = resolvePlanPath(id, args.values.plan, workspace.projects);
    plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  } catch (error) {
    console.error(`错误: ${error.message}`);
    return 1;
  }

  const validation = validateShotPlan(plan, {expectedComposition: id});
  if (validation.length) {
    for (const error of validation) console.error(`✗ [${error.rule}] ${error.message}`);
    return 1;
  }

  const outDir = args.values.out ? path.resolve(process.cwd(), args.values.out) : path.join(ROOT, 'out', 'review', id);
  fs.mkdirSync(outDir, {recursive: true});
  const tempFramesDir = fs.mkdtempSync(path.join(outDir, 'frames-tmp-'));
  const tempInspectionDir = fs.mkdtempSync(path.join(outDir, 'inspection-tmp-'));
  const keptFramesDir = path.join(outDir, 'frames');
  const inspectionDir = path.join(outDir, 'inspection-frames');
  const inspectionManifestPath = path.join(outDir, 'inspection-manifest.json');
  const kept = Boolean(args.flags['keep-frames']);
  const log = args.flags.json ? console.error : console.log;
  let movedFrames = false;
  let movedInspection = false;

  try {
    const sampled = buildShotSamples(plan);
    log(`计划: ${displayPath(planPath)}`);
    log(`抽取 ${sampled.frames.length} 帧，scale ${scale}，单个 Remotion 会话`);
    await runRemotion(entryRelative, id, sampled.frames, tempFramesDir, {
      scale,
      gl: args.values.gl,
      purpose: '低分辨率指标抽样',
    });

    const filesByFrame = collectRenderedFrames(tempFramesDir, sampled.frames);
    const decodedByFrame = new Map();
    let dimensions = null;
    for (const frame of sampled.frames) {
      const decoded = decodeFrame(filesByFrame.get(frame));
      if (!dimensions) dimensions = {width: decoded.width, height: decoded.height};
      if (decoded.width !== dimensions.width || decoded.height !== dimensions.height) {
        throw new Error(`采样帧尺寸不一致: 第 ${frame} 帧为 ${decoded.width}×${decoded.height}`);
      }
      decodedByFrame.set(frame, decoded);
    }

    const {frameStats, frameDiffs} = buildFrameMetrics(plan, decodedByFrame);
    const sheetTiles = buildSheetTiles(plan);
    const sheetPath = path.join(outDir, 'contact-sheet.png');
    const reportPath = path.join(outDir, 'review.json');

    if (kept) {
      fs.rmSync(keptFramesDir, {recursive: true, force: true});
      fs.renameSync(tempFramesDir, keptFramesDir);
      movedFrames = true;
    }

    const inspectionFrames = [...new Set(sheetTiles.map((tile) => tile.frame))].sort((a, b) => a - b);
    log(`抽取 ${inspectionFrames.length} 个全分辨率复核帧，保留每个镜头的首 / 中 / 尾`);
    await runRemotion(entryRelative, id, inspectionFrames, tempInspectionDir, {
      scale: null,
      gl: args.values.gl,
      purpose: '高清复核帧输出',
    });
    const inspectionRendered = collectRenderedFrames(tempInspectionDir, inspectionFrames);
    const inspection = publishInspectionFrames({
      plan,
      id,
      renderedByFrame: inspectionRendered,
      tempDir: tempInspectionDir,
      targetDir: inspectionDir,
    });
    movedInspection = true;
    inspection.manifestPath = displayPath(inspectionManifestPath);
    const inspectionManifest = {
      ...inspection,
      frames: inspection.frames,
    };
    fs.writeFileSync(inspectionManifestPath, `${JSON.stringify(inspectionManifest, null, 2)}\n`, 'utf8');

    const sheetBuffer = composeContactSheet(decodedByFrame, sheetTiles);
    fs.writeFileSync(sheetPath, sheetBuffer);
    const report = analyzeShotPlan(
      plan,
      {frameStats, frameDiffs},
      {
        planPath: displayPath(planPath),
        scale,
        contactSheetPath: displayPath(sheetPath),
        framesDir: kept ? displayPath(keptFramesDir) : null,
        inspection,
      },
    );
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    if (args.flags.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      console.log(formatReviewSummary(report));
      console.log(`JSON: ${displayPath(reportPath)}`);
      if (dimensions) console.log(`采样分辨率: ${dimensions.width}×${dimensions.height}`);
      if (inspection.resolution) console.log(`高清复核分辨率: ${inspection.resolution.width}×${inspection.resolution.height}`);
    }
    return args.flags.strict && report.summary.warnings > 0 ? 1 : 0;
  } finally {
    if (!movedFrames && fs.existsSync(tempFramesDir)) {
      fs.rmSync(tempFramesDir, {recursive: true, force: true});
    }
    if (!movedInspection && fs.existsSync(tempInspectionDir)) {
      fs.rmSync(tempInspectionDir, {recursive: true, force: true});
    }
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`审片失败: ${error.message}`);
    process.exit(1);
  });

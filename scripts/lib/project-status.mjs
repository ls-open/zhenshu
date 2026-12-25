// 只读项目状态推导：从项目源码、配音、成片文件和渲染历史重建当前状态，不写缓存、不要求手工维护 stage 字段。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {checkDurations} from './check-core.mjs';
import {resolveTtsConfig, ttsIdentity} from './tts/registry.mjs';

const BASE_INPUT_DIRS = ['src/core', 'src/design-system', 'src/modules', 'src/three'];
const ROOT_INPUT_FILES = ['package.json', 'package-lock.json', 'remotion.config.ts'];
// 文档、调研、审片计划与问题记录不参与渲染；补写这些文件不应让成片失效。
const PROJECT_SKIP_FILES = new Set(['README.md', 'research.md', 'shot-plan.json', 'BASE_ISSUES.md']);

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..');
}

function walkFiles(dir, predicate = () => true) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      out.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

export function collectProjectInputPaths(root, project) {
  const files = [];
  for (const relative of ROOT_INPUT_FILES) {
    const file = path.join(root, relative);
    if (fs.existsSync(file)) files.push(file);
  }
  for (const relative of BASE_INPUT_DIRS) {
    for (const file of walkFiles(path.join(root, relative), (candidate) => /\.(ts|tsx)$/.test(candidate))) {
      files.push(file);
    }
  }
  for (const file of walkFiles(project.dirPath)) {
    const basename = path.basename(file);
    if (PROJECT_SKIP_FILES.has(basename)) continue;
    files.push(file);
  }
  const audioDir = path.join(root, 'public', 'audio', project.dirName);
  for (const file of walkFiles(audioDir)) files.push(file);
  const assetDir = path.join(root, 'public', 'assets', project.dirName);
  for (const file of walkFiles(assetDir)) files.push(file);

  // 解析 staticFile(...) 中声明的单文件素材，覆盖 BGM 与显式 staticFile 资源。
  for (const source of walkFiles(project.dirPath, (candidate) => /\.(ts|tsx)$/.test(candidate))) {
    let text = '';
    try {
      text = fs.readFileSync(source, 'utf8');
    } catch {
      continue;
    }
    const regex = /staticFile\(\s*['"]([^'"]+)['"]\s*\)/g;
    for (const match of text.matchAll(regex)) {
      const target = path.resolve(root, 'public', match[1]);
      if (inside(path.join(root, 'public'), target) && fs.existsSync(target) && fs.statSync(target).isFile()) files.push(target);
    }
  }

  return [...new Set(files.map((file) => path.resolve(file)))].filter((file) => inside(root, file)).sort();
}

export function fingerprintProjectInputs(root, project) {
  const files = collectProjectInputPaths(root, project);
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    hash.update(relative);
    hash.update('\0');
    hash.update(fs.readFileSync(file));
    hash.update('\0');
  }
  return {hash: hash.digest('hex'), files: files.map((file) => path.relative(root, file).split(path.sep).join('/'))};
}

export function readRenderHistory(historyPath) {
  if (!fs.existsSync(historyPath)) return [];
  const entries = [];
  for (const line of fs.readFileSync(historyPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // 历史是观察数据；坏行不应阻止查看当前文件状态。
    }
  }
  return entries;
}

export function classifyOutputFreshness({outputExists, historyEntry, currentHash}) {
  if (!outputExists) return 'missing';
  if (!historyEntry) return 'unverified';
  if (!historyEntry.sourceHash) return 'unverified';
  return historyEntry.sourceHash === currentHash ? 'fresh' : 'stale';
}

export function inspectAudioState(root, project) {
  const scriptPath = path.join(project.dirPath, 'script.json');
  if (!fs.existsSync(scriptPath)) return {state: 'none', present: 0, required: 0, missing: []};
  let script;
  try {
    script = JSON.parse(fs.readFileSync(scriptPath, 'utf8'));
  } catch {
    return {state: 'invalid', present: 0, required: 0, missing: []};
  }
  let expectedTts;
  try {
    expectedTts = ttsIdentity(resolveTtsConfig(script));
  } catch {
    return {state: 'invalid', present: 0, required: 0, missing: []};
  }
  const scriptLines = Array.isArray(script?.lines) ? script.lines : [];
  const audioDir = path.join(root, 'public', 'audio', project.dirName);
  const durationsPath = path.join(audioDir, 'durations.json');
  if (!fs.existsSync(durationsPath)) return {state: 'waiting', present: 0, required: 0, missing: []};
  let durations;
  try {
    durations = JSON.parse(fs.readFileSync(durationsPath, 'utf8'));
  } catch {
    return {state: 'invalid', present: 0, required: 0, missing: []};
  }
  const lines = Object.values(durations?.lines ?? {});
  const missing = [];
  let present = 0;
  for (const [id, line] of Object.entries(durations?.lines ?? {})) {
    if (line?.file && fs.existsSync(path.join(audioDir, line.file))) present++;
    else missing.push(id);
  }
  return {
    state: missing.length
      ? 'partial'
      : lines.length
        ? checkDurations(scriptLines, durations, {identity: expectedTts, fps: 30}).length
          ? 'outdated'
          : 'ready'
        : 'empty',
    present,
    required: lines.length,
    missing,
  };
}

function displayPath(root, file) {
  const relative = path.relative(root, file);
  return relative.startsWith('..') ? file : relative.split(path.sep).join('/');
}

export function deriveProjectStatus({root, project, history, renderTargets}) {
  const fingerprint = fingerprintProjectInputs(root, project);
  const scriptPath = path.join(project.dirPath, 'script.json');
  const shotPlanPath = path.join(project.dirPath, 'shot-plan.json');
  const audio = inspectAudioState(root, project);
  const outputs = Object.entries(project.outputs ?? {}).map(([composition, outputName]) => {
    const target = renderTargets({compositionId: composition, project});
    const outputPath = target.final;
    let exists = false;
    let bytes = null;
    try {
      const stat = fs.statSync(outputPath);
      exists = stat.isFile();
      bytes = exists ? stat.size : null;
    } catch {}
    const outputRelative = displayPath(root, outputPath);
    const historyEntry = [...history].reverse().find((entry) =>
      entry?.status === 'success' &&
      entry?.composition === composition &&
      entry?.outputPath === outputRelative
    ) ?? null;
    const freshness = classifyOutputFreshness({outputExists: exists, historyEntry, currentHash: fingerprint.hash});
    return {
      composition,
      outputName,
      outputPath: outputRelative,
      exists,
      bytes,
      freshness,
      latestRender: historyEntry ? {
        timestamp: historyEntry.timestamp,
        profile: historyEntry.profile,
        durationMs: historyEntry.durationMs,
        sourceHash: historyEntry.sourceHash ?? null,
      } : null,
    };
  });
  return {
    slug: project.dirName,
    kind: project.kind,
    title: project.title,
    entry: displayPath(root, project.entryPath),
    sourceHash: fingerprint.hash,
    inputCount: fingerprint.files.length,
    script: fs.existsSync(scriptPath),
    shotPlan: fs.existsSync(shotPlanPath),
    audio,
    outputs,
  };
}

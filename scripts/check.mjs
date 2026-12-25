#!/usr/bin/env node
// 预检：通用项目检查 + 有 script.json 时追加旁白检查。
// 用法: node scripts/check.mjs [project-or-composition ...] [--require-audio]
// 不传参数时检查 videos/ 下的全部项目。
import fs from 'node:fs';
import path from 'node:path';
import {resolveTtsConfig, ttsIdentity} from './lib/tts/registry.mjs';
import {ROOT} from './lib/cli.mjs';
import {
  checkAudioFiles,
  checkDurations,
  checkManifestCoverage,
  checkManifestFiles,
  checkTimeline,
  parseSceneLines,
  scanDeterminism,
  scriptHints,
  validateMediaManifest,
  validateScript,
} from './lib/check-core.mjs';
import {discoverWorkspaceProjects, findProjectForComposition, PROJECT_FILE} from './lib/project-meta.mjs';
import {computeNarrationTiming, diffPlanTiming} from './lib/narration-plan.mjs';
import {validateShotPlan} from './lib/review-core.mjs';

const rawArgs = process.argv.slice(2);
const requireAudio = rawArgs.includes('--require-audio');
const requested = rawArgs.filter((arg) => arg !== '--require-audio');
let errors = 0;
let hints = 0;

const report = (list) => {
  for (const item of list) {
    errors++;
    console.error(`✗ [${item.rule}] ${item.msg}`);
  }
};
const reportPrefixed = (prefix, list) => report(list.map((item) => ({...item, msg: `${prefix}: ${item.msg}`})));
const reportHints = (prefix, list) => {
  for (const item of list) {
    hints++;
    console.log(`提示（不拦）${prefix}: [${item.rule}] ${item.msg}`);
  }
};
const uniqueByRuleAndMessage = (list) => {
  const seen = new Set();
  return list.filter((item) => {
    const key = `${item.rule}\n${item.msg}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
const walk = (dir) => fs.readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
  if (entry.isDirectory()) {
    return entry.name === 'node_modules' || entry.name === '.git' ? [] : walk(path.join(dir, entry.name));
  }
  return [path.join(dir, entry.name)];
});
const hasCompositionId = (text, id) => text.includes(`id="${id}"`) || text.includes(`id='${id}'`);

// 仓库级：project.json 结构、输出名安全、入口文件与 composition 归属。
const projectDiscovery = discoverWorkspaceProjects(ROOT);
for (const error of projectDiscovery.errors) {
  errors++;
  console.error(`✗ [project-meta] ${error}`);
}
const projectDirs = new Set(projectDiscovery.projects.map((project) => project.dirPath));

// 没有 project.json 的旧目录仍可进入通用检查；只提示，不强制阻断。
const allProjects = [...projectDiscovery.projects];
for (const [rootName, kind] of [['videos', 'production']]) {
  const base = path.join(ROOT, rootName);
  if (!fs.existsSync(base)) continue;
  for (const entry of fs.readdirSync(base, {withFileTypes: true}).filter((item) => item.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const dirPath = path.join(base, entry.name);
    if (projectDirs.has(dirPath)) continue;
    hints++;
    console.log(`提示（不拦）${rootName}/${entry.name}: 缺少 ${PROJECT_FILE}（无法使用项目独立入口与成片名映射）`);
    allProjects.push({
      dirName: entry.name,
      dirPath,
      kind,
      title: entry.name,
      outputs: {},
      entry: null,
      entryPath: null,
      legacy: true,
    });
  }
}

// 仓库级：确定性扫描（src、videos、labs 下全部 ts/tsx）。
for (const sourceRoot of ['src', 'videos']) {
  const absoluteRoot = path.join(ROOT, sourceRoot);
  if (!fs.existsSync(absoluteRoot)) continue;
  for (const file of walk(absoluteRoot).filter((file) => /\.(ts|tsx)$/.test(file))) {
    report(scanDeterminism(path.relative(ROOT, file), fs.readFileSync(file, 'utf8')));
  }
}

// 仓库级：素材与 BGM 许可清单。清单存在才查，缺失素材文件是硬错，未登记文件只提示。
const manifestPaths = [];
const coverageBuckets = [];
const assetsRoot = path.join(ROOT, 'public', 'assets');
if (fs.existsSync(assetsRoot)) {
  for (const entry of fs.readdirSync(assetsRoot, {withFileTypes: true})) {
    if (!entry.isDirectory()) continue;
    const assetDir = path.join(assetsRoot, entry.name);
    const manifestPath = path.join(assetDir, 'manifest.json');
    const files = walk(assetDir)
      .map((file) => path.relative(assetDir, file).split(path.sep).join('/'))
      .filter((file) => file !== 'manifest.json' && !path.basename(file).startsWith('.'));
    coverageBuckets.push({label: `public/assets/${entry.name}`, hasManifest: fs.existsSync(manifestPath), files});
    if (fs.existsSync(manifestPath)) manifestPaths.push(manifestPath);
  }
}
const bgmManifestPath = path.join(ROOT, 'public', 'bgm', 'manifest.json');
const bgmRoot = path.join(ROOT, 'public', 'bgm');
if (fs.existsSync(bgmRoot)) {
  const files = walk(bgmRoot)
    .map((file) => path.relative(bgmRoot, file).split(path.sep).join('/'))
    .filter((file) => file !== 'manifest.json' && !path.basename(file).startsWith('.'));
  coverageBuckets.push({label: 'public/bgm', hasManifest: fs.existsSync(bgmManifestPath), files});
}
report(checkManifestCoverage(coverageBuckets));
if (fs.existsSync(bgmManifestPath)) manifestPaths.push(bgmManifestPath);

for (const manifestPath of manifestPaths.sort()) {
  const prefix = path.relative(ROOT, manifestPath).split(path.sep).join('/');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    reportPrefixed(prefix, [{rule: 'manifest-schema', msg: `不是合法 JSON（${error.message}）`}]);
    continue;
  }
  const validation = validateMediaManifest(manifest);
  const manifestDir = path.dirname(manifestPath);
  const availableFiles = walk(manifestDir).map((file) => path.relative(manifestDir, file).split(path.sep).join('/'));
  const fileChecks = checkManifestFiles(manifest, availableFiles);
  reportPrefixed(prefix, uniqueByRuleAndMessage([...validation.errors, ...fileChecks.errors]));
  reportHints(prefix, [...validation.hints, ...fileChecks.hints]);
}

// 镜头计划可选，存在时校验结构、完整覆盖和 composition 归属。
const planSpecs = [];
for (const project of allProjects) {
  const planPath = path.join(project.dirPath, 'shot-plan.json');
  if (!fs.existsSync(planPath)) continue;
  const allowedCompositions = Object.keys(project.outputs ?? {});
  planSpecs.push({
    planPath,
    expectedComposition: allowedCompositions.length === 1 ? allowedCompositions[0] : undefined,
    allowedCompositions: allowedCompositions.length ? allowedCompositions : [project.dirName],
  });
}
const samplePlansDir = path.join(ROOT, 'src', 'samples', 'shot-plans');
if (fs.existsSync(samplePlansDir)) {
  for (const file of fs.readdirSync(samplePlansDir, {withFileTypes: true})) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue;
    planSpecs.push({
      planPath: path.join(samplePlansDir, file.name),
      expectedComposition: path.basename(file.name, '.json'),
      allowedCompositions: null,
    });
  }
}
for (const spec of planSpecs.sort((a, b) => a.planPath.localeCompare(b.planPath))) {
  const prefix = path.relative(ROOT, spec.planPath).split(path.sep).join('/');
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(spec.planPath, 'utf8'));
  } catch (error) {
    reportPrefixed(prefix, [{rule: 'shot-plan-shape', msg: `不是合法 JSON（${error.message}）`}]);
    continue;
  }
  const planErrors = validateShotPlan(plan, {expectedComposition: spec.expectedComposition});
  if (spec.allowedCompositions?.length > 1 && typeof plan?.composition === 'string' && !spec.allowedCompositions.includes(plan.composition)) {
    planErrors.push({
      rule: 'shot-plan-composition',
      msg: `composition 是 ${plan.composition}，预期为 ${spec.allowedCompositions.join(' / ')} 之一`,
    });
  }
  reportPrefixed(prefix, planErrors);
}

// 选择本次要检查的项目：支持项目目录名或任一 composition id。
const selected = [];
if (requested.length) {
  for (const arg of requested) {
    let project = allProjects.find((item) => item.dirName === arg) ?? null;
    if (!project) project = findProjectForComposition(allProjects, arg);
    if (!project) {
      report([{rule: 'project-not-found', msg: `找不到项目或 composition: ${arg}`}]);
      continue;
    }
    if (!selected.includes(project)) selected.push(project);
  }
} else {
  selected.push(...allProjects);
}

let narrationProjects = 0;
for (const project of selected) {
  const label = project.dirName;
  const scriptPath = path.join(project.dirPath, 'script.json');
  const timelinePath = path.join(project.dirPath, 'timeline.ts');
  const audioDir = path.join(ROOT, 'public', 'audio', label);
  const durationsPath = path.join(audioDir, 'durations.json');

  // 通用 Composition 注册检查：优先检查项目自己的 entry，旧项目回退到工作区 Root。
  const compositions = Object.keys(project.outputs ?? {});
  const registrationTarget = project.entryPath ?? path.join(ROOT, 'src', 'Root.tsx');
  const registrationLabel = path.relative(ROOT, registrationTarget).split(path.sep).join('/');
  if (!fs.existsSync(registrationTarget)) {
    report([{rule: 'composition-unregistered', msg: `${label}: 入口文件不存在 ${registrationLabel}`}]);
  } else {
    const registrationText = fs.readFileSync(registrationTarget, 'utf8');
    const expectedIds = compositions.length ? compositions : fs.existsSync(scriptPath) ? [label] : [];
    for (const compositionId of expectedIds) {
      if (!hasCompositionId(registrationText, compositionId)) {
        report([{rule: 'composition-unregistered', msg: `${label}: ${registrationLabel} 里没有 id="${compositionId}" 的 Composition`}]);
      }
    }
  }

  // 旁白能力按文件存在性启用；无 script.json 的视觉、音乐或交互项目只跑通用检查。
  if (!fs.existsSync(scriptPath)) continue;
  narrationProjects++;
  let script;
  try {
    script = JSON.parse(fs.readFileSync(scriptPath, 'utf8'));
  } catch (error) {
    report([{rule: 'script-shape', msg: `${label}: script.json 不是合法 JSON（${error.message}）`}]);
    continue;
  }
  const shape = validateScript(script);
  report(shape.map((item) => ({...item, msg: `${label}: ${item.msg}`})));
  if (shape.length) continue;
  let ttsConfig;
  try {
    ttsConfig = resolveTtsConfig(script);
  } catch (error) {
    report([{rule: 'tts-config', msg: `${label}: ${error.message}`}]);
    continue;
  }
  const expectedTts = ttsIdentity(ttsConfig);
  const scriptIds = script.lines.map((line) => line.id);

  if (!fs.existsSync(timelinePath)) report([{rule: 'timeline-coverage', msg: `${label}: 缺少 timeline.ts`}]);
  else report(checkTimeline(scriptIds, parseSceneLines(fs.readFileSync(timelinePath, 'utf8'))).map((item) => ({...item, msg: `${label}: ${item.msg}`})));

  if (!fs.existsSync(durationsPath)) {
    report([{rule: 'durations-mismatch', msg: `${label}: 缺少 public/audio/${label}/durations.json（先跑 tts）`}]);
  } else {
    let durations;
    try {
      durations = JSON.parse(fs.readFileSync(durationsPath, 'utf8'));
    } catch (error) {
      report([{rule: 'durations-mismatch', msg: `${label}: durations.json 不是合法 JSON（${error.message}）`}]);
      continue;
    }
    report(checkDurations(script.lines, durations, {identity: expectedTts, fps: 30}).map((item) => ({...item, msg: `${label}: ${item.msg}`})));
    const planPath = path.join(project.dirPath, 'shot-plan.json');
    if (fs.existsSync(planPath) && fs.existsSync(timelinePath)) {
      try {
        const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
        const timing = await computeNarrationTiming({source: fs.readFileSync(timelinePath, 'utf8'), manifest: durations});
        for (const drift of diffPlanTiming(plan, timing)) {
          report([{rule: 'shot-plan-timing', msg: `${label}: ${drift}（运行 npm run plan:sync -- ${label}）`}]);
        }
      } catch (error) {
        report([{rule: 'shot-plan-timing', msg: `${label}: 无法核对镜头计划与真实时间线（${error.message}）`}]);
      }
    }
    const audioErrors = checkAudioFiles(durations, (file) => fs.existsSync(path.join(audioDir, file))).map((item) => ({...item, msg: `${label}: ${item.msg}`}));
    if (requireAudio) {
      report(audioErrors);
    } else if (audioErrors.length) {
      hints++;
      console.log(`提示（不拦）${label}: [audio-missing] 有 ${audioErrors.length} 个本地音频文件尚未生成（先跑 tts；正式渲染会强制检查）`);
    }
  }

  for (const hint of scriptHints(script)) {
    hints++;
    console.log(`提示（不拦）${label}: ${hint}`);
  }
}

if (errors) {
  console.error(`\n预检失败：${errors} 个硬错。先看报错对应的规则和输入文件，再判断是素材问题还是检查规则需要调整。`);
  process.exit(1);
}
console.log(
  `预检通过：${selected.length} 个项目` +
  (narrationProjects ? `（其中 ${narrationProjects} 个旁白项目）` : '') +
  (hints ? `，${hints} 条提示（不拦）` : ''),
);

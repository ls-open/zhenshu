#!/usr/bin/env node
// 只读状态：从项目文件、配音、成片与渲染历史推导当前状态。
// 用法: node scripts/status.mjs [project-or-composition ...] [--json]
import path from 'node:path';
import {parseArgs, ROOT} from './lib/cli.mjs';
import {discoverWorkspaceProjects, findProjectForComposition, resolveRenderTargets} from './lib/project-meta.mjs';
import {deriveProjectStatus, readRenderHistory} from './lib/project-status.mjs';

const USAGE = '用法: node scripts/status.mjs [project-or-composition ...] [--json]';

let args;
try {
  args = parseArgs(process.argv.slice(2), [], ['json']);
} catch (error) {
  console.error(error.message + '\n' + USAGE);
  process.exit(2);
}

const discovery = discoverWorkspaceProjects(ROOT);
if (discovery.errors.length) {
  for (const error of discovery.errors) console.error('✗ [project-meta] ' + error);
  process.exit(1);
}

const requested = args.positional;
const selected = [];
for (const arg of requested) {
  const project = discovery.projects.find((item) => item.dirName === arg) ?? findProjectForComposition(discovery.projects, arg);
  if (!project) {
    console.error('找不到项目或 composition: ' + arg);
    process.exit(1);
  }
  if (!selected.includes(project)) selected.push(project);
}
if (!requested.length) selected.push(...discovery.projects);

const history = readRenderHistory(path.join(ROOT, 'out', 'render-history.jsonl'));
const statuses = selected
  .sort((a, b) => a.dirName.localeCompare(b.dirName))
  .map((project) => deriveProjectStatus({
    root: ROOT,
    project,
    history,
    renderTargets: (options) => resolveRenderTargets({root: ROOT, ...options}),
  }));

if (args.flags.json) {
  process.stdout.write(JSON.stringify(statuses, null, 2) + '\n');
  process.exit(0);
}

const audioLabel = (audio) => {
  if (audio.state === 'none') return '无旁白';
  if (audio.state === 'waiting') return '待配音';
  if (audio.state === 'partial') return '缺 ' + audio.missing.length + ' 句';
  if (audio.state === 'invalid') return '时长表损坏';
  if (audio.state === 'outdated') return '录音待更新';
  return audio.present + '/' + audio.required + ' 句';
};
const freshnessLabel = {fresh: '最新', stale: '已过期', unverified: '未验证', missing: '未渲染'};

for (const item of statuses) {
  console.log(item.kind + ' / ' + item.slug + ' · ' + item.title);
  console.log('  输入: ' + item.inputCount + ' 个文件 · hash ' + item.sourceHash.slice(0, 10) + ' · 脚本 ' + (item.script ? '有' : '无') + ' · 镜头计划 ' + (item.shotPlan ? '有' : '无') + ' · 配音 ' + audioLabel(item.audio));
  for (const output of item.outputs) {
    const size = output.bytes === null ? '-' : (output.bytes / 1024 / 1024).toFixed(1) + ' MiB';
    const render = output.latestRender?.timestamp ? ' · 最近成功 ' + output.latestRender.timestamp : '';
    console.log('  ' + output.composition + ' → ' + output.outputPath + ' · ' + freshnessLabel[output.freshness] + ' · ' + size + render);
  }
}

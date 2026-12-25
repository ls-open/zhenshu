#!/usr/bin/env node
// 打开指定项目的 Remotion Studio；不传参数时打开工作区总览入口。
// 用法: node scripts/studio.mjs [project-or-composition]
import path from 'node:path';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {ROOT} from './lib/cli.mjs';
import {discoverWorkspaceProjects, findProjectForComposition, resolveProjectEntryPath} from './lib/project-meta.mjs';

const arg = process.argv[2];
let project = null;
if (arg) {
  const {projects, errors} = discoverWorkspaceProjects(ROOT);
  if (errors.length) {
    console.error(`项目元数据错误:\n${errors.map((error) => `  - ${error}`).join('\n')}`);
    process.exit(1);
  }
  project = projects.find((item) => item.dirName === arg) ?? findProjectForComposition(projects, arg);
  if (!project) {
    console.error(`找不到项目或 composition: ${arg}`);
    process.exit(1);
  }
}

const entry = path.relative(ROOT, resolveProjectEntryPath(ROOT, project)).split(path.sep).join('/');
const remotionCli = path.join(ROOT, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
if (!fs.existsSync(remotionCli)) {
  console.error(`找不到 Remotion CLI: ${remotionCli}`);
  process.exit(1);
}
console.log(`打开 Remotion Studio: ${entry}`);
const child = spawn(process.execPath, [remotionCli, 'studio', entry], {cwd: ROOT, stdio: 'inherit'});
child.once('error', (error) => {
  console.error(`无法启动 Remotion Studio: ${error.message}`);
  process.exit(1);
});
child.once('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});

#!/usr/bin/env node
// 按真实配音时长同步旁白项目的 shot-plan.json 帧边界。
// 用法: node scripts/sync-shot-plan.mjs <slug>
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from './lib/cli.mjs';
import {computeNarrationTiming, diffPlanTiming, projectNarrationPaths, syncPlanTiming} from './lib/narration-plan.mjs';

const slug = process.argv[2];
if (!slug || process.argv.length > 3) {
  console.error('用法: node scripts/sync-shot-plan.mjs <slug>');
  process.exit(1);
}

const paths = projectNarrationPaths(ROOT, slug);
if (!fs.existsSync(paths.timeline)) {
  console.error(`找不到 timeline: ${path.relative(ROOT, paths.timeline)}`);
  process.exit(1);
}
if (!fs.existsSync(paths.plan)) {
  console.log(`${slug}: 没有 shot-plan.json，跳过镜头计划同步`);
  process.exit(0);
}
if (!fs.existsSync(paths.manifest)) {
  console.error(`找不到配音时长清单: ${path.relative(ROOT, paths.manifest)}（先运行 npm run tts -- ${slug}）`);
  process.exit(1);
}

const source = fs.readFileSync(paths.timeline, 'utf8');
const manifest = JSON.parse(fs.readFileSync(paths.manifest, 'utf8'));
const plan = JSON.parse(fs.readFileSync(paths.plan, 'utf8'));
const timing = await computeNarrationTiming({source, manifest});
const drift = diffPlanTiming(plan, timing);
if (!drift.length) {
  console.log(`${slug}: shot-plan 已与真实配音时间线一致（${timing.totalFrames} 帧）`);
} else {
  const next = syncPlanTiming(plan, timing);
  const temp = `${paths.plan}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`);
  fs.renameSync(temp, paths.plan);
  console.log(`${slug}: 已同步 shot-plan，共 ${timing.scenes.length} 个镜头，${timing.totalFrames} 帧`);
  for (const shot of next.shots) console.log(`  ${shot.id}: [${shot.from}, ${shot.to})`);
}

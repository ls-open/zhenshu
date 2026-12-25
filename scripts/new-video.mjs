#!/usr/bin/env node
// 从模板生成项目骨架。模板只是起点，核心与模块按需在项目里显式导入。
// 用法: node scripts/new-video.mjs <slug> [--template blank|narration-explainer|three-model] [--ratio landscape|portrait|square] [--fps 30] [--seconds 5（仅非旁白）]
// 例: node scripts/new-video.mjs demo-reel --template blank --ratio landscape
// 例: node scripts/new-video.mjs explainer --template narration-explainer
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs, ROOT} from './lib/cli.mjs';

const USAGE = '用法: node scripts/new-video.mjs <slug> [--template blank|narration-explainer|three-model] [--ratio landscape|portrait|square] [--fps 30] [--seconds 5（仅非旁白）]';
const TEMPLATES = ['blank', 'narration-explainer', 'three-model'];
const RATIOS = {landscape: [1920, 1080], portrait: [1080, 1920], square: [1080, 1080]};

let args;
try {
  args = parseArgs(process.argv.slice(2), ['template', 'ratio', 'fps', 'seconds']);
} catch (error) {
  console.error(`${error.message}\n${USAGE}`);
  process.exit(1);
}

const slug = args.positional[0];
// 小写字母开头，连字符只能分隔非空段，保证文件名与自动生成的 Pascal 组件名合法。
if (!slug || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug)) {
  console.error(USAGE);
  process.exit(1);
}

const template = args.values.template ?? 'narration-explainer';
if (!TEMPLATES.includes(template)) {
  console.error(`未知模板: ${template}，可选: ${TEMPLATES.join(' / ')}`);
  process.exit(1);
}
const ratio = args.values.ratio ?? 'landscape';
if (!RATIOS[ratio]) {
  console.error(`未知画幅: ${ratio}，可选: ${Object.keys(RATIOS).join(' / ')}`);
  process.exit(1);
}
const [width, height] = RATIOS[ratio];
const fps = Number(args.values.fps ?? '30');
if (!Number.isInteger(fps) || fps <= 0 || fps > 120) {
  console.error('fps 必须是 1–120 的整数');
  process.exit(1);
}
if (template === 'narration-explainer' && fps !== 30) {
  console.error('narration-explainer 使用配音时间线，fps 固定为 30；其他帧率请用 blank 模板' );
  process.exit(1);
}
if (template === 'narration-explainer' && args.values.seconds !== undefined) {
  console.error('narration-explainer 的总时长由配音决定，--seconds 仅适用于 blank 与 three-model 模板');
  process.exit(1);
}
const seconds = Number(args.values.seconds ?? '5');
if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) {
  console.error('seconds 必须是大于 0 且不超过 3600 的数字');
  process.exit(1);
}
const durationFrames = Math.max(1, Math.round(seconds * fps));
const rootDir = 'videos';
const dest = path.join(ROOT, rootDir, slug);
if (fs.existsSync(dest)) {
  console.error(`已存在: ${rootDir}/${slug}`);
  process.exit(1);
}

const pascal = slug
  .split('-')
  .map((part) => part[0].toUpperCase() + part.slice(1))
  .join('');
const replacements = {
  __SLUG__: slug,
  __PASCAL__: pascal,
  __KIND__: 'production',
  __WIDTH__: String(width),
  __HEIGHT__: String(height),
  __FPS__: String(fps),
  __DURATION_FRAMES__: String(durationFrames),
};

function copy(src, dst) {
  fs.mkdirSync(dst, {recursive: true});
  for (const entry of fs.readdirSync(src, {withFileTypes: true})) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copy(from, to);
      continue;
    }
    let text = fs.readFileSync(from, 'utf8');
    for (const [token, value] of Object.entries(replacements)) text = text.replaceAll(token, value);
    fs.writeFileSync(to, text);
  }
}

copy(path.join(ROOT, 'templates', template), dest);

const relativeDest = `${rootDir}/${slug}`;
console.log(`已生成 ${relativeDest}/（模板: ${template}，画幅: ${ratio} ${width}×${height} @${fps}fps）`);

if (template === 'narration-explainer') {
  console.log(`
下一步：
  1. 改台词: ${relativeDest}/script.json；成片名在 ${relativeDest}/project.json 的 outputs 里改
  2. 免费试配: node scripts/tts.mjs ${slug}；文案确认后可在 script.json 切到付费 provider 并再跑一次
  3. 按题材重写 palette.ts，按 timeline.ts 的 SCENE_DEFS 拆场景，按需导入 src/design-system 与 src/modules
  4. 预览: npm run studio:project -- ${slug}
  5. 渲染: node scripts/render.mjs ${slug}
`);
} else if (template === 'three-model') {
  console.log(`
下一步：
  1. 改占位模型: ${relativeDest}/index.tsx；配色、材质、灯光与文字按题材设计
  2. 预览: npm run studio:project -- ${slug}
  3. 渲染: node scripts/render.mjs ${slug}
`);
} else {
  console.log(`
下一步：
  1. 从 ${relativeDest}/index.tsx 开始写画面；按需显式导入 src/design-system 与 src/modules
  2. 在 ${relativeDest}/entry.tsx 调整时长、画幅、fps 或增加多个 composition
  3. 预览: npm run studio:project -- ${slug}
  4. 渲染: node scripts/render.mjs ${slug}
`);
}

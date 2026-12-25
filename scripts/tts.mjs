#!/usr/bin/env node
// 按句合成旁白并记录真实时长。用法: node scripts/tts.mjs <slug> [--voice <音色>] [--force]
// script.tts.provider 决定服务商；未配置时使用免费 Edge。服务商差异由适配器声明。
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs, ROOT} from './lib/cli.mjs';
import {runTtsPipeline} from './lib/tts/pipeline.mjs';
import {getTtsProvider, resolveTtsConfig} from './lib/tts/registry.mjs';

const USAGE = '用法: node scripts/tts.mjs <slug> [--voice <音色>] [--force]';

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2), ['voice'], ['force']);
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`);
  }
  const slug = parsed.positional[0];
  const scriptPath = slug ? path.join(ROOT, 'videos', slug, 'script.json') : '';
  if (!scriptPath || !fs.existsSync(scriptPath)) {
    throw new Error(`找不到视频剧本: ${scriptPath || '(缺少 slug)'}\n${USAGE}`);
  }
  const script = JSON.parse(fs.readFileSync(scriptPath, 'utf8'));
  const config = resolveTtsConfig(script, {voiceOverride: parsed.values.voice});
  const provider = getTtsProvider(config.provider);
  await runTtsPipeline({root: ROOT, slug, script, config, provider, force: Boolean(parsed.flags.force)});
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

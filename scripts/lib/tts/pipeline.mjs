// TTS 通用逐句流水线：增量合成、重试、时长记录与身份校验。所有服务商差异都留在适配器。
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {findBin} from '../cli.mjs';
import {getProviderCapabilities, manifestMatchesIdentity, ttsIdentity} from './registry.mjs';

const execFileAsync = promisify(execFile);
const FFPROBE = findBin('ffprobe');

function readPreviousManifest(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function probeDuration(output) {
  const result = await execFileAsync(FFPROBE.cmd, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', output], {env: FFPROBE.env});
  return Number.parseFloat(result.stdout.trim());
}

export async function runTtsPipeline({
  root,
  slug,
  script,
  config,
  provider,
  force = false,
  probe = probeDuration,
  log = console.log,
  warn = console.warn,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (!provider || config?.provider !== provider.id) {
    throw new Error(`TTS provider 与配置不一致: ${provider?.id ?? '(缺少)'} / ${config?.provider ?? '(缺少)'}`);
  }
  if (!Array.isArray(script?.lines) || script.lines.length === 0) throw new Error('script.json 里没有 lines');

  const capabilities = getProviderCapabilities(provider, config);
  if (capabilities.summary) log(capabilities.summary);

  const audioDir = path.join(root, 'public', 'audio', slug);
  fs.mkdirSync(audioDir, {recursive: true});
  const manifestPath = path.join(audioDir, 'durations.json');
  const previous = readPreviousManifest(manifestPath);
  const identity = ttsIdentity(config);
  const manifest = {...identity, fps: 30, lines: {}};
  if (capabilities.reportsUsage) manifest.totalCharacters = 0;
  let totalSeconds = 0;
  let totalCharacters = 0;
  const apiKey = typeof provider.resolveApiKey === 'function' ? provider.resolveApiKey({root}) : null;

  function saveManifest({complete = false} = {}) {
    manifest.totalSeconds = Number(totalSeconds.toFixed(3));
    manifest.totalFramesAtFps = Math.ceil(totalSeconds * 30);
    if (capabilities.reportsUsage) manifest.totalCharacters = totalCharacters;
    const temp = `${manifestPath}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`);
    fs.renameSync(temp, manifestPath);
    if (complete) {
      const usage = capabilities.reportsUsage ? `，计费字符 ${totalCharacters}` : '';
      log(`完成: ${script.lines.length} 句，${manifest.totalSeconds}s${usage}，${manifest.totalFramesAtFps} 帧 @30fps`);
    }
  }

  for (const line of script.lines) {
    if (!line?.id || !line?.text || !/^[A-Za-z0-9_-]+$/.test(line.id)) {
      throw new Error(`无效台词: ${JSON.stringify(line)}`);
    }
    const file = `${line.id}.${capabilities.extension}`;
    const output = path.join(audioDir, file);
    const prior = previous?.lines?.[line.id];
    const reusable = manifestMatchesIdentity(previous, identity) && prior?.text === line.text && prior?.file === file && fs.existsSync(output);
    let usageCharacters = null;
    if (!force && reusable) {
      log(`  = ${line.id}`);
      if (capabilities.reportsUsage && Number.isSafeInteger(prior.usageCharacters)) usageCharacters = prior.usageCharacters;
    } else {
      const temp = `${output}.tmp.${capabilities.extension}`;
      let lastError = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          fs.rmSync(temp, {force: true});
          const result = await provider.synthesize({text: line.text, config, apiKey, tempPath: temp});
          if (!fs.existsSync(temp) || fs.statSync(temp).size === 0) throw new Error(`${config.provider} 未生成有效音频`);
          fs.renameSync(temp, output);
          if (capabilities.reportsUsage && Number.isSafeInteger(result?.usageCharacters)) usageCharacters = result.usageCharacters;
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          fs.rmSync(temp, {force: true});
          if (error?.retryable === false) break;
          if (attempt < 3) {
            warn(`配音重试 ${line.id}（${attempt}/3）: ${error.message}`);
            await wait(attempt * 1200);
          }
        }
      }
      if (lastError) {
        throw new Error(`配音失败 ${line.id}: ${lastError.message}。已保存此前完成的句子，修复后重跑同一命令即可续跑。`, {cause: lastError});
      }
      const usage = Number.isSafeInteger(usageCharacters) ? `（${usageCharacters} 计费字符）` : '';
      log(`  + ${line.id} -> public/audio/${slug}/${file}${usage}`);
    }

    let seconds;
    try {
      seconds = await probe(output);
    } catch (error) {
      throw new Error(`无法读取时长 ${output}: ${error.message}`, {cause: error});
    }
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`无法读取时长: ${output}`);
    totalSeconds += seconds;
    if (Number.isSafeInteger(usageCharacters)) totalCharacters += usageCharacters;
    manifest.lines[line.id] = {
      text: line.text,
      file,
      seconds: Number(seconds.toFixed(3)),
      framesAtFps: Math.ceil(seconds * 30),
      ...(Number.isSafeInteger(usageCharacters) ? {usageCharacters} : {}),
    };
    saveManifest();
  }

  saveManifest({complete: true});
  return manifest;
}

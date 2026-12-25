// Edge TTS 适配器：零配置免费兜底。合成需要联网，渲染与画面构建不依赖该服务。
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);
const EDGE_VOICE = /^zh-CN-[A-Za-z]+Neural$/;

/** 构造兼容 macOS、Linux 与 Windows 的 edge-tts 调用顺序。 */
export function edgeTtsInvocations({config, text, tempPath, platform = process.platform, env = process.env}) {
  const moduleArgs = ['-m', 'edge_tts', '--voice', config.voice, '--text', text, '--write-media', tempPath];
  const configured = env?.ZHENSHU_PYTHON?.trim();
  if (configured) return [{command: configured, args: moduleArgs}];
  const prefixes = platform === 'win32'
    ? [{command: 'py', args: ['-3']}, {command: 'python', args: []}, {command: 'python3', args: []}]
    : [{command: 'python3', args: []}, {command: 'python', args: []}];
  return prefixes.map(({command, args}) => ({command, args: [...args, ...moduleArgs]}));
}

export const edgeProvider = {
  id: 'edge',

  capabilities() {
    return {extension: 'mp3', reportsUsage: false, summary: null};
  },

  normalize(script, tts, voiceOverride) {
    const configured = tts && typeof tts === 'object' ? tts.voice : undefined;
    const voice = voiceOverride ?? configured ?? script.voice ?? 'zh-CN-YunxiNeural';
    if (typeof voice !== 'string' || !EDGE_VOICE.test(voice)) {
      throw new Error(`Edge TTS 仅支持 zh-CN-*Neural 音色，例如 zh-CN-YunxiNeural，收到: ${voice}`);
    }
    return {provider: 'edge', model: 'edge-tts', voice};
  },

  resolveApiKey() {
    return null;
  },

  async synthesize({text, config, tempPath}) {
    const invocations = edgeTtsInvocations({config, text, tempPath});
    const failures = [];
    for (const {command, args} of invocations) {
      try {
        await execFileAsync(command, args);
        return {usageCharacters: null};
      } catch (error) {
        failures.push(error);
      }
    }
    const detail = failures.map((error, index) => `${invocations[index].command}: ${(error.stderr || error.message || String(error)).trim()}`).join(' | ');
    const setupFailure = failures.every((error) => error?.code === 'ENOENT' || /No module named ['"]?edge_tts|ModuleNotFoundError/.test(String(error?.stderr || error?.message || '')));
    const error = new Error(`无法调用 Edge TTS。请按 README 安装 requirements.txt，或通过 ZHENSHU_PYTHON 指定 Python。${detail}`);
    if (setupFailure) error.retryable = false;
    throw error;
  },
};

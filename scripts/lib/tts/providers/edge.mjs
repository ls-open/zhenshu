// Edge TTS 适配器：零配置免费兜底。合成需要联网，渲染与画面构建不依赖该服务。
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);
const EDGE_VOICE = /^zh-CN-[A-Za-z]+Neural$/;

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
    await execFileAsync('python3', ['-m', 'edge_tts', '--voice', config.voice, '--text', text, '--write-media', tempPath]);
    return {usageCharacters: null};
  },
};

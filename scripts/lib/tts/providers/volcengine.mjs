// 火山引擎豆包语音合成 3.0 适配器。密钥只从环境变量或被 Git 忽略的本地 env 文件读取。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const VOLCENGINE_DEFAULT_MODEL = 'doubao-seed-tts-3.0';
export const VOLCENGINE_DEFAULT_BASE_URL = 'https://voice.cn-beijing.volces.com';
export const VOLCENGINE_API_KEY_ENV = 'VOLCENGINE_SPEECH_API_KEY';

const OUTPUT_FORMATS = new Set(['mp3']);
const SAMPLE_RATES = new Set([8000, 16000, 22050, 24000, 32000, 44100, 48000]);
const BIT_RATES = new Set([64000, 160000]);
const VOICE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const LANGUAGE_CODE = /^(?:auto|[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)$/;

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function objectOrEmpty(value, label) {
  if (value === undefined) return {};
  if (!isObject(value)) throw new Error(`${label} 必须是对象`);
  return value;
}

function numberInRange(value, fallback, min, max, label) {
  const actual = value ?? fallback;
  if (typeof actual !== 'number' || !Number.isFinite(actual) || actual < min || actual > max) {
    throw new Error(`${label} 必须是 ${min} 到 ${max} 之间的数字，收到: ${value}`);
  }
  return actual;
}

export function normalizeVolcengine(_script, tts, voiceOverride) {
  if (!isObject(tts)) throw new Error('script.tts 必须是对象');
  const model = tts.model ?? VOLCENGINE_DEFAULT_MODEL;
  if (model !== VOLCENGINE_DEFAULT_MODEL) {
    throw new Error(`volcengine 当前仅支持 ${VOLCENGINE_DEFAULT_MODEL}，收到: ${model}`);
  }
  const voice = voiceOverride ?? tts.voice;
  if (typeof voice !== 'string' || !VOICE_ID.test(voice)) {
    throw new Error('volcengine 需要合法的 script.tts.voice（豆包语音 3.0 音色 ID）');
  }
  const language = tts.language ?? 'auto';
  if (typeof language !== 'string' || !LANGUAGE_CODE.test(language)) {
    throw new Error(`script.tts.language 不是合法语种代码: ${language}`);
  }

  const outputIn = objectOrEmpty(tts.output, 'script.tts.output');
  const format = outputIn.format ?? 'mp3';
  if (!OUTPUT_FORMATS.has(format)) throw new Error(`豆包 TTS 输出格式仅支持 mp3，收到: ${format}`);
  const sampleRate = outputIn.sampleRate ?? 48000;
  if (!SAMPLE_RATES.has(sampleRate)) throw new Error(`豆包 TTS 不支持 sampleRate=${sampleRate}`);
  const bitRate = outputIn.bitRate ?? 160000;
  if (!BIT_RATES.has(bitRate) || (sampleRate === 8000 && bitRate !== 64000)) {
    throw new Error(`豆包 TTS 不支持 sampleRate=${sampleRate} 与 bitRate=${bitRate} 的组合`);
  }

  const settingsIn = objectOrEmpty(tts.voiceSettings, 'script.tts.voiceSettings');
  const speed = numberInRange(settingsIn.speed, 1, 0.5, 2, 'script.tts.voiceSettings.speed');
  const volume = numberInRange(settingsIn.volume, 1, 0.5, 2, 'script.tts.voiceSettings.volume');
  const pitch = settingsIn.pitch ?? 0;
  if (!Number.isInteger(pitch) || pitch < -12 || pitch > 12) {
    throw new Error(`script.tts.voiceSettings.pitch 必须是 -12 到 12 的整数，收到: ${pitch}`);
  }
  const rawInstructions = settingsIn.instructions ?? [];
  if (!Array.isArray(rawInstructions) || rawInstructions.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error('script.tts.voiceSettings.instructions 必须是非空字符串数组');
  }
  const instructions = rawInstructions.map((item) => item.trim());
  const fidelityBoost = settingsIn.fidelityBoost ?? true;
  if (typeof fidelityBoost !== 'boolean') {
    throw new Error('script.tts.voiceSettings.fidelityBoost 必须是布尔值');
  }

  return {
    provider: 'volcengine',
    model,
    voice,
    language,
    output: {format, sampleRate, bitRate},
    voiceSettings: {speed, volume, pitch, instructions, fidelityBoost},
  };
}

/** 解析简单的 KEY=VALUE 私有配置文件；不执行任何 shell 语法。 */
export function parseEnvFile(text) {
  const values = {};
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

/** 优先级：进程环境变量 > 显式 env 文件 > 仓库 .env.local > 仓库 .env。 */
export function resolveVolcengineApiKey({env = process.env, root = process.cwd(), fsImpl = fs} = {}) {
  const fromEnv = env?.[VOLCENGINE_API_KEY_ENV]?.trim();
  if (fromEnv) return fromEnv;
  const configured = env?.VIDEO_STUDIO_VOLCENGINE_ENV_FILE?.trim();
  const candidates = configured
    ? [path.resolve(root, configured)]
    : [path.join(root, '.env.local'), path.join(root, '.env')];
  for (const envFile of candidates) {
    try {
      if (fsImpl.existsSync(envFile)) {
        const parsed = parseEnvFile(fsImpl.readFileSync(envFile, 'utf8'));
        const value = parsed[VOLCENGINE_API_KEY_ENV]?.trim();
        if (value) return value;
      }
    } catch {
      // 读取失败时继续尝试下一候选；不在报错里暴露文件内容。
    }
  }
  return null;
}

export function buildVolcengineBody(config, text) {
  const {speed, volume, pitch, instructions, fidelityBoost} = config.voiceSettings;
  return {
    text,
    model_id: config.model,
    language_code: config.language,
    output_format: {
      format: config.output.format,
      sample_rate: config.output.sampleRate,
      bit_rate: config.output.bitRate,
    },
    voice_settings: {
      speed,
      volume,
      pitch,
      instructions,
      fidelity_boost: fidelityBoost,
    },
    enable_subtitle: false,
  };
}

export class VolcengineTtsError extends Error {
  constructor(message, {status = 0, code = '', retryable = false, cause} = {}) {
    super(message, {cause});
    this.name = 'VolcengineTtsError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

function readErrorEvent(raw, status) {
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      const error = parsed?.error ?? parsed;
      if (error?.message) return {message: String(error.message), code: String(error.code ?? error.type ?? '')};
    } catch {
      // 继续尝试下一行。
    }
  }
  return {message: String(raw ?? '').trim().slice(0, 300) || `HTTP ${status}`, code: ''};
}

export function parseVolcengineStream(raw) {
  const chunks = [];
  let usage = null;
  let finalReceived = false;
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch (error) {
      throw new VolcengineTtsError(`豆包 TTS 返回了无法解析的流事件: ${line.slice(0, 120)}`, {retryable: true, cause: error});
    }
    if (event.event === 'error') {
      const detail = event.error ?? {};
      const message = detail.message || detail.code || '未知错误';
      throw new VolcengineTtsError(`豆包 TTS 合成失败: ${message}`, {code: String(detail.code ?? detail.type ?? ''), retryable: false});
    }
    if (event.event === 'audio') {
      if (typeof event.audio !== 'string' || !event.audio) {
        throw new VolcengineTtsError('豆包 TTS 的 audio 事件缺少音频片段', {retryable: true});
      }
      const decoded = Buffer.from(event.audio, 'base64');
      if (!decoded.length) throw new VolcengineTtsError('豆包 TTS 的音频片段为空', {retryable: true});
      chunks.push(decoded);
    } else if (event.event === 'final') {
      finalReceived = true;
      usage = event.usage ?? null;
      if (event.reason && event.reason !== 'TTS_STREAM_FINAL_REASON_CLOSED') {
        throw new VolcengineTtsError(`豆包 TTS 未正常结束: ${event.reason}`, {retryable: false});
      }
    }
  }
  const audio = Buffer.concat(chunks);
  if (!audio.length) throw new VolcengineTtsError('豆包 TTS 没有返回音频', {retryable: true});
  if (!finalReceived) throw new VolcengineTtsError('豆包 TTS 的响应流提前结束', {retryable: true});
  const characters = Number.isSafeInteger(usage?.characters) ? usage.characters : null;
  return {audio, usageCharacters: characters};
}

export async function synthesizeVolcengine({
  text,
  config,
  apiKey,
  fetchImpl = globalThis.fetch,
  baseUrl = process.env.VIDEO_STUDIO_VOLCENGINE_BASE_URL || VOLCENGINE_DEFAULT_BASE_URL,
  requestId = crypto.randomUUID(),
  timeoutMs = 60000,
} = {}) {
  if (!apiKey) {
    throw new VolcengineTtsError(
      `缺少豆包语音密钥。请在仓库根目录 .env 或 .env.local 写入 ${VOLCENGINE_API_KEY_ENV}，或设置同名环境变量`,
      {retryable: false},
    );
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl 必须是函数');
  const endpoint = `${String(baseUrl).replace(/\/+$/, '')}/api/v3/text-to-speech/${encodeURIComponent(config.voice)}/streaming`;
  let response;
  let raw;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'X-Api-Key': apiKey,
        'Content-Type': 'application/json',
        'X-Request-Id': requestId,
      },
      body: JSON.stringify(buildVolcengineBody(config, text)),
      signal: AbortSignal.timeout(timeoutMs),
    });
    raw = await response.text();
  } catch (error) {
    throw new VolcengineTtsError(`豆包 TTS 网络请求失败: ${error.message}`, {retryable: true, cause: error});
  }
  if (!response.ok) {
    const detail = readErrorEvent(raw, response.status);
    throw new VolcengineTtsError(`豆包 TTS HTTP ${response.status}${detail.code ? ` ${detail.code}` : ''}: ${detail.message}`, {
      status: response.status,
      code: detail.code,
      retryable: response.status === 429 || response.status >= 500,
    });
  }
  return parseVolcengineStream(raw);
}

export const volcengineProvider = {
  id: 'volcengine',
  normalize: normalizeVolcengine,
  resolveApiKey: resolveVolcengineApiKey,

  capabilities(config) {
    return {
      extension: config.output.format,
      reportsUsage: true,
      summary: `豆包 TTS: ${config.model} | 音色 ${config.voice} | ${config.output.sampleRate}Hz / ${config.output.bitRate / 1000}kbps`,
    };
  },

  async synthesize({text, config, apiKey, tempPath, deps = {}}) {
    const result = await synthesizeVolcengine({text, config, apiKey, ...deps});
    fs.writeFileSync(tempPath, result.audio, {mode: 0o600});
    return {usageCharacters: result.usageCharacters};
  },
};

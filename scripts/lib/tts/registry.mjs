// TTS provider 注册表。新增服务商时实现 normalize / capabilities / synthesize 并在 PROVIDERS 注册即可。
import {edgeProvider} from './providers/edge.mjs';
import {volcengineProvider} from './providers/volcengine.mjs';

export const PROVIDERS = Object.freeze({
  [edgeProvider.id]: edgeProvider,
  [volcengineProvider.id]: volcengineProvider,
});

export function listTtsProviders() {
  return Object.keys(PROVIDERS);
}

export function getTtsProvider(providerId) {
  const provider = PROVIDERS[providerId];
  if (!provider) throw new Error(`未知 TTS provider: ${providerId}。可用: ${listTtsProviders().join(', ')}`);
  return provider;
}

/** 主流程只依赖这组统一能力，不读取任何服务商专属的 config 字段。 */
export function getProviderCapabilities(provider, config) {
  const raw = typeof provider.capabilities === 'function' ? provider.capabilities(config) : provider.capabilities;
  if (!raw || typeof raw !== 'object') throw new Error(`TTS provider ${provider.id} 缺少 capabilities`);
  const extension = raw.extension ?? 'mp3';
  if (typeof extension !== 'string' || !/^[a-z0-9]+$/.test(extension)) {
    throw new Error(`TTS provider ${provider.id} 的音频扩展名无效: ${extension}`);
  }
  return {
    extension,
    reportsUsage: raw.reportsUsage === true,
    summary: typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim() : null,
  };
}

/** 没有 script.tts 的旧项目继续走免费 Edge；有 script.tts 时按 provider 交给对应适配器。 */
export function resolveTtsConfig(script, {voiceOverride} = {}) {
  if (!script || typeof script !== 'object' || Array.isArray(script)) throw new Error('script.json 顶层必须是对象');
  const tts = script.tts;
  if (tts === undefined) return edgeProvider.normalize(script, {}, voiceOverride);
  if (!tts || typeof tts !== 'object' || Array.isArray(tts)) throw new Error('script.tts 必须是对象');
  const provider = getTtsProvider(tts.provider ?? 'edge');
  return provider.normalize(script, tts, voiceOverride);
}

export function ttsIdentity(config) {
  return JSON.parse(JSON.stringify(config));
}

export function manifestMatchesIdentity(manifest, identity) {
  if (!manifest || typeof manifest !== 'object') return false;
  return Object.entries(identity).every(([key, expected]) => JSON.stringify(manifest[key]) === JSON.stringify(expected));
}

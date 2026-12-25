import test from 'node:test';
import assert from 'node:assert/strict';
import {getProviderCapabilities, getTtsProvider, listTtsProviders, manifestMatchesIdentity, resolveTtsConfig, ttsIdentity} from '../scripts/lib/tts/registry.mjs';

const VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';

test('TTS registry: Edge 保持零配置免费兜底与旧项目兼容', () => {
  assert.deepEqual(listTtsProviders().sort(), ['edge', 'volcengine']);
  assert.deepEqual(resolveTtsConfig({lines: []}), {provider: 'edge', model: 'edge-tts', voice: 'zh-CN-YunxiNeural'});
  assert.deepEqual(resolveTtsConfig({voice: 'zh-CN-XiaoxiaoNeural', lines: []}), {provider: 'edge', model: 'edge-tts', voice: 'zh-CN-XiaoxiaoNeural'});
  assert.deepEqual(resolveTtsConfig({lines: [], tts: {provider: 'edge', voice: 'zh-CN-XiaoyiNeural'}}), {provider: 'edge', model: 'edge-tts', voice: 'zh-CN-XiaoyiNeural'});
  assert.deepEqual(resolveTtsConfig({lines: []}, {voiceOverride: 'zh-CN-YunyangNeural'}), {provider: 'edge', model: 'edge-tts', voice: 'zh-CN-YunyangNeural'});
  assert.throws(() => resolveTtsConfig({voice: 'not-a-voice', lines: []}), /Edge TTS 仅支持/);
});

test('TTS registry: 豆包 Volcengine 默认值与完整声音设置', () => {
  const minimal = resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE}});
  assert.deepEqual(minimal, {
    provider: 'volcengine',
    model: 'doubao-seed-tts-3.0',
    voice: VOICE,
    language: 'auto',
    output: {format: 'mp3', sampleRate: 48000, bitRate: 160000},
    voiceSettings: {speed: 1, volume: 1, pitch: 0, instructions: [], fidelityBoost: true},
  });

  const tuned = resolveTtsConfig({tts: {
    provider: 'volcengine',
    voice: VOICE,
    language: 'zh-CN-x-sichuan',
    output: {sampleRate: 24000, bitRate: 64000},
    voiceSettings: {speed: 1.1, volume: 0.95, pitch: -1, instructions: [' 温暖亲切 ', '像面对面讲解'], fidelityBoost: false},
  }});
  assert.equal(tuned.language, 'zh-CN-x-sichuan');
  assert.deepEqual(tuned.output, {format: 'mp3', sampleRate: 24000, bitRate: 64000});
  assert.deepEqual(tuned.voiceSettings, {speed: 1.1, volume: 0.95, pitch: -1, instructions: ['温暖亲切', '像面对面讲解'], fidelityBoost: false});
  assert.deepEqual(resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE}}, {voiceOverride: 'multi_female_zhixingnv_v3_uranus_bigtts'}).voice, 'multi_female_zhixingnv_v3_uranus_bigtts');
});

test('TTS registry: 主流程只读取统一能力声明', () => {
  const edge = getTtsProvider('edge');
  assert.deepEqual(getProviderCapabilities(edge, resolveTtsConfig({lines: []})), {extension: 'mp3', reportsUsage: false, summary: null});
  const volc = getTtsProvider('volcengine');
  const capabilities = getProviderCapabilities(volc, resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE}}));
  assert.equal(capabilities.extension, 'mp3');
  assert.equal(capabilities.reportsUsage, true);
  assert.match(capabilities.summary, /doubao-seed-tts-3\.0/);
});

test('TTS registry: 拒绝未知 provider 与越界设置', () => {
  assert.throws(() => resolveTtsConfig({tts: {provider: 'unknown', voice: VOICE}}), /未知 TTS provider/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine'}}), /音色 ID/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE, model: 'other-model'}}), /仅支持 doubao-seed-tts-3.0/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE, language: 'bad code'}}), /语种代码/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE, output: {format: 'pcm'}}}), /仅支持 mp3/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE, output: {sampleRate: 8000, bitRate: 160000}}}), /不支持/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE, voiceSettings: {speed: 3}}}), /0\.5 到 2/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE, voiceSettings: {volume: 0.1}}}), /0\.5 到 2/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE, voiceSettings: {pitch: 1.5}}}), /整数/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE, voiceSettings: {instructions: ['']}}}), /非空字符串数组/);
  assert.throws(() => resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE, voiceSettings: {fidelityBoost: 'yes'}}}), /布尔值/);
});

test('TTS identity: 任一声音设置变化都会使旧配音失效', () => {
  const config = resolveTtsConfig({tts: {provider: 'volcengine', voice: VOICE}});
  const identity = ttsIdentity(config);
  assert.notEqual(identity, config);
  assert.deepEqual(identity, config);
  const manifest = {...identity, fps: 30, totalSeconds: 1, lines: {}};
  assert.equal(manifestMatchesIdentity(manifest, identity), true);
  assert.equal(manifestMatchesIdentity({...manifest, voice: 'other'}, identity), false);
  assert.equal(manifestMatchesIdentity({...manifest, voiceSettings: {...manifest.voiceSettings, speed: 1.05}}, identity), false);
  assert.equal(manifestMatchesIdentity(null, identity), false);
});

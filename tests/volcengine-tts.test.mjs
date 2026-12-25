import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  buildVolcengineBody,
  normalizeVolcengine,
  parseEnvFile,
  parseVolcengineStream,
  resolveVolcengineApiKey,
  synthesizeVolcengine,
  VOLCENGINE_API_KEY_ENV,
  VolcengineTtsError,
} from '../scripts/lib/tts/providers/volcengine.mjs';

const VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';
const CONFIG = normalizeVolcengine({}, {provider: 'volcengine', voice: VOICE, language: 'zh', voiceSettings: {speed: 1.05, instructions: ['自然亲切']}}, undefined);
const jsonl = (events) => events.map((event) => JSON.stringify(event)).join('\n') + '\n';

test('Volcengine: 请求体包含模型、音质、语速与指令', () => {
  assert.deepEqual(buildVolcengineBody(CONFIG, '你好'), {
    text: '你好',
    model_id: 'doubao-seed-tts-3.0',
    language_code: 'zh',
    output_format: {format: 'mp3', sample_rate: 48000, bit_rate: 160000},
    voice_settings: {speed: 1.05, volume: 1, pitch: 0, instructions: ['自然亲切'], fidelity_boost: true},
    enable_subtitle: false,
  });
});

test('Volcengine: 解析 JSONL 音频分片、结束事件与计费字符', () => {
  const first = Buffer.from('hello ');
  const second = Buffer.from('audio');
  const raw = jsonl([
    {event: 'ready', session_id: 's'},
    {event: 'audio', audio: first.toString('base64')},
    {event: 'audio', audio: second.toString('base64')},
    {event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_CLOSED', usage: {characters: 22}},
  ]);
  const result = parseVolcengineStream(raw);
  assert.deepEqual(result.audio, Buffer.concat([first, second]));
  assert.equal(result.usageCharacters, 22);
});

test('Volcengine: 空流、缺失 audio 或异常结束都拒绝静默交付', () => {
  assert.throws(() => parseVolcengineStream(''), /没有返回音频/);
  assert.throws(() => parseVolcengineStream(jsonl([{event: 'ready'}, {event: 'final', reason: 'TTS_STREAM_FINAL_REASON_CLOSED'}])), /没有返回音频/);
  assert.throws(() => parseVolcengineStream(jsonl([{event: 'audio', audio: Buffer.from('x').toString('base64')}])), /提前结束/);
  assert.throws(() => parseVolcengineStream(jsonl([{event: 'audio', audio: Buffer.from('x').toString('base64')}, {event: 'final', reason: 'TTS_STREAM_FINAL_REASON_FAILED'}])), /未正常结束/);
  assert.throws(() => parseVolcengineStream('not-json'), /无法解析/);
});

test('Volcengine: HTTP 成功时发送正确地址、请求头和鉴权，不把密钥放到 URL', async () => {
  let captured;
  const fakeFetch = async (url, init) => {
    captured = {url, init};
    return new Response(jsonl([
      {event: 'ready'},
      {event: 'audio', audio: Buffer.from('mp3-bytes').toString('base64')},
      {event: 'final', reason: 'TTS_STREAM_FINAL_REASON_CLOSED', usage: {characters: 2}},
    ]), {status: 200});
  };
  const result = await synthesizeVolcengine({text: '你好', config: CONFIG, apiKey: 'test-secret', fetchImpl: fakeFetch, baseUrl: 'https://voice.example.test/', requestId: 'request-1'});
  assert.equal(captured.url, `https://voice.example.test/api/v3/text-to-speech/${VOICE}/streaming`);
  assert.equal(captured.init.method, 'POST');
  assert.deepEqual(captured.init.headers, {'X-Api-Key': 'test-secret', 'Content-Type': 'application/json', 'X-Request-Id': 'request-1'});
  assert.equal(captured.url.includes('test-secret'), false);
  assert.equal(JSON.parse(captured.init.body).model_id, 'doubao-seed-tts-3.0');
  assert.equal(JSON.parse(captured.init.body).voice_settings.speed, 1.05);
  assert.deepEqual(result.audio, Buffer.from('mp3-bytes'));
  assert.equal(result.usageCharacters, 2);
});

test('Volcengine: 鉴权失败不重试，限流与服务端错误可重试', async () => {
  const apiError = (status) => async () => new Response(JSON.stringify({event: 'error', error: {code: 'forbidden', message: 'requested resource not granted'}}), {status});
  await assert.rejects(() => synthesizeVolcengine({text: '你好', config: CONFIG, apiKey: 'k', fetchImpl: apiError(403)}), (error) => error instanceof VolcengineTtsError && error.status === 403 && error.retryable === false && /HTTP 403/.test(error.message));
  await assert.rejects(() => synthesizeVolcengine({text: '你好', config: CONFIG, apiKey: 'k', fetchImpl: apiError(429)}), (error) => error instanceof VolcengineTtsError && error.retryable === true);
  await assert.rejects(() => synthesizeVolcengine({text: '你好', config: CONFIG, apiKey: 'k', fetchImpl: apiError(503)}), (error) => error instanceof VolcengineTtsError && error.retryable === true);
  await assert.rejects(() => synthesizeVolcengine({text: '你好', config: CONFIG, apiKey: '', fetchImpl: apiError(500)}), /缺少豆包语音密钥/);
});

test('Volcengine: 密钥优先读环境变量，其次仓库内 .env.local / .env；显式路径最高', () => {
  const parsed = parseEnvFile('# comment\nexport VOLCENGINE_SPEECH_API_KEY="abc-123"\nOTHER=x=y\n');
  assert.equal(parsed[VOLCENGINE_API_KEY_ENV], 'abc-123');
  assert.equal(parsed.OTHER, 'x=y');
  assert.equal(resolveVolcengineApiKey({env: {[VOLCENGINE_API_KEY_ENV]: 'from-env'}, fsImpl: {existsSync: () => { throw new Error('should not read file'); }}}), 'from-env');
  const root = path.resolve('repo');
  const localPath = path.join(root, '.env.local');
  const dotenvPath = path.join(root, '.env');
  const customPath = path.resolve(root, 'custom.env');
  const files = {[localPath]: 'VOLCENGINE_SPEECH_API_KEY=from-local\n', [dotenvPath]: 'VOLCENGINE_SPEECH_API_KEY=from-dotenv\n', [customPath]: 'VOLCENGINE_SPEECH_API_KEY=from-custom\n'};
  const fakeFs = {existsSync: (file) => Object.hasOwn(files, file), readFileSync: (file) => files[file]};
  assert.equal(resolveVolcengineApiKey({env: {}, root, fsImpl: fakeFs}), 'from-local');
  delete files[localPath];
  assert.equal(resolveVolcengineApiKey({env: {}, root, fsImpl: fakeFs}), 'from-dotenv');
  assert.equal(resolveVolcengineApiKey({env: {VIDEO_STUDIO_VOLCENGINE_ENV_FILE: 'custom.env'}, root, fsImpl: fakeFs}), 'from-custom');
  delete files[dotenvPath]; delete files[customPath];
  assert.equal(resolveVolcengineApiKey({env: {}, root, fsImpl: fakeFs}), null);
});

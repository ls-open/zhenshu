import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runTtsPipeline} from '../scripts/lib/tts/pipeline.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createFakeProvider() {
  const calls = [];
  const provider = {
    id: 'fake-cloud',
    capabilities(config) {
      return {extension: 'mp3', reportsUsage: true, summary: `Fake TTS: ${config.voice}`};
    },
    resolveApiKey() {
      return 'test-key';
    },
    async synthesize({text, config, apiKey, tempPath}) {
      calls.push({text, config, apiKey, tempPath});
      fs.writeFileSync(tempPath, Buffer.from(`audio:${text}`));
      return {usageCharacters: [...text].length};
    },
  };
  return {provider, calls};
}

test('TTS pipeline: 任意 provider 按统一能力合成、续跑并在身份变化后失效', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-studio-tts-pipeline-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const {provider, calls} = createFakeProvider();
  const script = {
    lines: [
      {id: 's01', text: '你好'},
      {id: 's02', text: '世界和平'},
    ],
  };
  const config = {provider: 'fake-cloud', model: 'fake-v1', voice: 'warm', style: 'plain'};
  const logs = [];
  const probe = async (file) => (file.endsWith('s01.mp3') ? 1.234 : 2.3456);

  const first = await runTtsPipeline({root, slug: 'demo', script, config, provider, probe, log: (line) => logs.push(line)});
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.tempPath), [
    path.join(root, 'public', 'audio', 'demo', 's01.mp3.tmp.mp3'),
    path.join(root, 'public', 'audio', 'demo', 's02.mp3.tmp.mp3'),
  ]);
  assert.equal(calls[0].apiKey, 'test-key');
  assert.equal(fs.readFileSync(path.join(root, 'public', 'audio', 'demo', 's01.mp3'), 'utf8'), 'audio:你好');
  assert.deepEqual(first, {
    provider: 'fake-cloud',
    model: 'fake-v1',
    voice: 'warm',
    style: 'plain',
    fps: 30,
    lines: {
      s01: {text: '你好', file: 's01.mp3', seconds: 1.234, framesAtFps: 38, usageCharacters: 2},
      s02: {text: '世界和平', file: 's02.mp3', seconds: 2.346, framesAtFps: 71, usageCharacters: 4},
    },
    totalCharacters: 6,
    totalSeconds: 3.58,
    totalFramesAtFps: 108,
  });
  assert.equal(logs[0], 'Fake TTS: warm');
  assert.match(logs.at(-1), /完成: 2 句，3\.58s，计费字符 6，108 帧/);

  const second = await runTtsPipeline({root, slug: 'demo', script, config, provider, probe, log: () => {}});
  assert.equal(calls.length, 2, '相同配置与文案直接复用已有配音');
  assert.deepEqual(second, first);

  const changed = {...config, style: 'dramatic'};
  const third = await runTtsPipeline({root, slug: 'demo', script, config: changed, provider, probe, log: () => {}});
  assert.equal(calls.length, 4, '身份字段变化使旧配音全部失效');
  assert.equal(third.style, 'dramatic');
  assert.equal(third.totalCharacters, 6);
  assert.equal(third.lines.s01.usageCharacters, 2);
});

test('TTS pipeline: 可重试错误自动退避重试，不可重试错误立即停止', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-studio-tts-retry-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const script = {lines: [{id: 's01', text: '你好'}]};
  const config = {provider: 'fake-cloud', model: 'fake-v1', voice: 'warm'};
  const waits = [];
  let attempts = 0;
  const flaky = {
    id: 'fake-cloud',
    capabilities: {extension: 'mp3', reportsUsage: false},
    async synthesize({tempPath}) {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('temporary outage'), {retryable: true});
      fs.writeFileSync(tempPath, 'audio');
      return {usageCharacters: null};
    },
  };
  const warnings = [];
  const manifest = await runTtsPipeline({
    root,
    slug: 'retry',
    script,
    config,
    provider: flaky,
    probe: async () => 1,
    wait: async (ms) => waits.push(ms),
    warn: (line) => warnings.push(line),
    log: () => {},
  });
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [1200]);
  assert.match(warnings[0], /配音重试 s01/);
  assert.equal(manifest.totalCharacters, undefined, '不统计用量的 provider 不写计费字段');
  assert.equal(manifest.lines.s01.usageCharacters, undefined);

  let deniedAttempts = 0;
  const denied = {
    id: 'fake-cloud',
    capabilities: {extension: 'mp3', reportsUsage: false},
    async synthesize() {
      deniedAttempts += 1;
      throw Object.assign(new Error('forbidden'), {retryable: false});
    },
  };
  await assert.rejects(() => runTtsPipeline({root, slug: 'denied', script, config, provider: denied, probe: async () => 1, log: () => {}}), /配音失败 s01: forbidden.*续跑/);
  assert.equal(deniedAttempts, 1);
});

test('TTS pipeline: 通用主流程不包含具体服务商分支', () => {
  for (const relative of ['scripts/tts.mjs', 'scripts/lib/tts/pipeline.mjs']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    assert.doesNotMatch(source, /volcengine|豆包/i, `${relative} 不应硬编码服务商`);
  }
});

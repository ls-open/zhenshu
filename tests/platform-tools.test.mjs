import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {findBin} from '../scripts/lib/cli.mjs';
import {edgeTtsInvocations} from '../scripts/lib/tts/providers/edge.mjs';

function makeCompositor(t, packageName, executable) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhenshu-platform-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const dir = path.join(root, 'node_modules', '@remotion', packageName);
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, executable), 'test');
  return {root, dir};
}

test('findBin 使用 macOS 上 npm 安装的 Remotion 合成器', (t) => {
  const {root, dir} = makeCompositor(t, 'compositor-darwin-arm64', 'ffmpeg');
  const result = findBin('ffmpeg', {root, platform: 'darwin', env: {PATH: '/usr/bin', DYLD_LIBRARY_PATH: '/existing'}});
  assert.equal(result.cmd, path.join(dir, 'ffmpeg'));
  assert.equal(result.env.DYLD_LIBRARY_PATH, `${dir}${path.delimiter}/existing`);
});

test('findBin 使用 Windows .exe 并保留系统回退', (t) => {
  const {root, dir} = makeCompositor(t, 'compositor-win32-x64-msvc', 'ffprobe.exe');
  const found = findBin('ffprobe', {root, platform: 'win32', env: {Path: 'C:\\Windows'}});
  assert.equal(found.cmd, path.join(dir, 'ffprobe.exe'));
  const missing = findBin('ffmpeg', {root, platform: 'win32', env: {PATH: 'C:\\Windows'}});
  assert.equal(missing.cmd, 'ffmpeg');
});

test('findBin 在 Linux 合成器目录加入动态库搜索路径', (t) => {
  const {root, dir} = makeCompositor(t, 'compositor-linux-x64-gnu', 'ffmpeg');
  const result = findBin('ffmpeg', {root, platform: 'linux', env: {LD_LIBRARY_PATH: '/existing'}});
  assert.equal(result.cmd, path.join(dir, 'ffmpeg'));
  assert.equal(result.env.LD_LIBRARY_PATH, `${dir}${path.delimiter}/existing`);
});

test('Edge TTS 在 Windows 优先尝试 py -3，并允许显式指定解释器', () => {
  const options = {config: {voice: 'zh-CN-YunxiNeural'}, text: '你好', tempPath: '/tmp/a.mp3'};
  const windows = edgeTtsInvocations({...options, platform: 'win32', env: {}});
  assert.deepEqual(windows.map((item) => item.command), ['py', 'python', 'python3']);
  assert.deepEqual(windows[0].args.slice(0, 3), ['-3', '-m', 'edge_tts']);
  const configured = edgeTtsInvocations({...options, platform: 'win32', env: {ZHENSHU_PYTHON: '/custom/python'}});
  assert.deepEqual(configured.map((item) => item.command), ['/custom/python']);
  const unix = edgeTtsInvocations({...options, platform: 'linux', env: {}});
  assert.deepEqual(unix.map((item) => item.command), ['python3', 'python']);
});

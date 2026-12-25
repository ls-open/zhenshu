import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyOutputFreshness,
  collectProjectInputPaths,
  deriveProjectStatus,
  fingerprintProjectInputs,
  inspectAudioState,
} from '../scripts/lib/project-status.mjs';

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'project-status-'));
  const dirPath = path.join(root, 'videos', 'demo');
  fs.mkdirSync(dirPath, {recursive: true});
  fs.mkdirSync(path.join(root, 'public', 'audio', 'demo'), {recursive: true});
  fs.mkdirSync(path.join(root, 'out'), {recursive: true});
  const entryPath = path.join(dirPath, 'entry.tsx');
  fs.writeFileSync(entryPath, 'export const Demo = () => null;\n');
  fs.writeFileSync(path.join(dirPath, 'project.json'), JSON.stringify({kind: 'production', entry: './entry.tsx', outputs: {demo: '演示'}}));
  fs.writeFileSync(path.join(dirPath, 'script.json'), JSON.stringify({voice: 'zh-CN-YunxiNeural', lines: [{id: 's01', text: '测试'}]}));
  fs.writeFileSync(path.join(root, 'public', 'audio', 'demo', 'durations.json'), JSON.stringify({provider: 'edge', model: 'edge-tts', voice: 'zh-CN-YunxiNeural', fps: 30, lines: {s01: {text: '测试', file: 's01.mp3', seconds: 1, framesAtFps: 30}}}));
  fs.writeFileSync(path.join(root, 'public', 'audio', 'demo', 's01.mp3'), 'fake audio');
  const project = {dirName: 'demo', dirPath, kind: 'production', title: '演示', entryPath, outputs: {demo: '演示'}};
  return {root, dirPath, entryPath, project};
}

test('project fingerprint 收集项目与音频输入，并在源码变化后改变', () => {
  const {root, project, entryPath} = makeProject();
  try {
    const files = collectProjectInputPaths(root, project);
    assert.equal(files.includes(entryPath), true);
    assert.equal(files.some((file) => file.endsWith('durations.json')), true);
    assert.equal(files.some((file) => file.endsWith('s01.mp3')), true);
    const first = fingerprintProjectInputs(root, project);
    const second = fingerprintProjectInputs(root, project);
    assert.equal(first.hash.length, 64);
    assert.equal(first.hash, second.hash);
    for (const name of ['README.md', 'research.md', 'shot-plan.json', 'BASE_ISSUES.md']) {
      fs.writeFileSync(path.join(path.dirname(entryPath), name), `# ${name}\n`);
    }
    assert.equal(fingerprintProjectInputs(root, project).hash, first.hash);
    fs.appendFileSync(entryPath, '// changed\n');
    assert.notEqual(fingerprintProjectInputs(root, project).hash, first.hash);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('inspectAudioState 区分无旁白、待配音、部分缺失、齐全与台词过期', () => {
  const {root, project, dirPath} = makeProject();
  try {
    assert.deepEqual(inspectAudioState(root, project), {state: 'ready', present: 1, required: 1, missing: []});
    fs.writeFileSync(path.join(dirPath, 'script.json'), JSON.stringify({voice: 'zh-CN-YunxiNeural', lines: [{id: 's01', text: '改过的台词'}]}));
    assert.equal(inspectAudioState(root, project).state, 'outdated');
    fs.rmSync(path.join(root, 'public', 'audio', 'demo', 's01.mp3'));
    assert.equal(inspectAudioState(root, project).state, 'partial');
    fs.rmSync(path.join(dirPath, 'script.json'));
    assert.equal(inspectAudioState(root, project).state, 'none');
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('classifyOutputFreshness 使用输出文件与渲染历史中的源指纹', () => {
  const hash = 'b'.repeat(64);
  assert.equal(classifyOutputFreshness({outputExists: false, historyEntry: null, currentHash: hash}), 'missing');
  assert.equal(classifyOutputFreshness({outputExists: true, historyEntry: null, currentHash: hash}), 'unverified');
  assert.equal(classifyOutputFreshness({outputExists: true, historyEntry: {timestamp: 'x'}, currentHash: hash}), 'unverified');
  assert.equal(classifyOutputFreshness({outputExists: true, historyEntry: {sourceHash: hash}, currentHash: hash}), 'fresh');
  assert.equal(classifyOutputFreshness({outputExists: true, historyEntry: {sourceHash: 'c'.repeat(64)}, currentHash: hash}), 'stale');
});

test('project fingerprint 跟踪统一底座源码并跳过依赖目录', () => {
  const {root, project} = makeProject();
  try {
    const threeSource = path.join(root, 'src', 'three', 'index.tsx');
    fs.mkdirSync(path.dirname(threeSource), {recursive: true});
    fs.writeFileSync(threeSource, 'export const FixedThreeCanvas = null;\n');
    fs.mkdirSync(path.join(root, 'src', 'three', 'node_modules', 'three'), {recursive: true});
    fs.writeFileSync(path.join(root, 'src', 'three', 'node_modules', 'three', 'index.js'), 'ignored\n');

    const files = collectProjectInputPaths(root, project);
    assert.ok(files.includes(threeSource));
    assert.equal(files.some((file) => file.includes(`${path.sep}node_modules${path.sep}`)), false);
    const before = fingerprintProjectInputs(root, project).hash;
    fs.writeFileSync(threeSource, 'export const FixedThreeCanvas = 1;\n');
    assert.notEqual(fingerprintProjectInputs(root, project).hash, before);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('deriveProjectStatus 从文件与历史推导成片状态', () => {
  const {root, project} = makeProject();
  try {
    const outputPath = path.join(root, 'out', '演示.mp4');
    const current = fingerprintProjectInputs(root, project).hash;
    const history = [{timestamp: '2026-12-20T00:00:00.000Z', composition: 'demo', status: 'success', outputPath: 'out/演示.mp4', sourceHash: current, profile: 'delivery', durationMs: 1000}];
    const renderTargets = ({project: selected}) => ({final: path.join(root, 'out', selected.outputs.demo + '.mp4')});
    const missing = deriveProjectStatus({root, project, history, renderTargets});
    assert.equal(missing.outputs[0].freshness, 'missing');
    fs.writeFileSync(outputPath, 'video');
    const fresh = deriveProjectStatus({root, project, history, renderTargets});
    assert.equal(fresh.outputs[0].freshness, 'fresh');
    assert.equal(fresh.outputs[0].bytes, 5);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

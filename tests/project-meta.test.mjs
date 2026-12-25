import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  discoverWorkspaceProjects,
  findProjectForComposition,
  findProjectOutput,
  resolveRenderTargets,
  resolveProjectEntryPath,
  validateProjectMetadata,
} from '../scripts/lib/project-meta.mjs';

test('validateProjectMetadata 只接受统一的 production 项目', () => {
  assert.deepEqual(
    validateProjectMetadata({kind: 'production', title: 'Demo', entry: './entry.tsx', outputs: {'demo-video': '演示成片'}}),
    [],
  );
  assert.match(validateProjectMetadata({kind: 'lab', entry: './entry.tsx', outputs: {'lab-demo': '实验片'}})[0], /kind/);
});

test('validateProjectMetadata 拒绝错误类型、空 outputs 和路径穿越', () => {
  assert.match(validateProjectMetadata({kind: 'other', entry: './entry.tsx', outputs: {a: 'x'}})[0], /kind/);
  assert.match(validateProjectMetadata({kind: 'production', entry: './entry.tsx', outputs: {}})[0], /outputs/);
  assert.match(validateProjectMetadata({kind: 'production', entry: './entry.tsx', outputs: {a: '../escape'}})[0], /不能包含 \.\./);
  assert.match(validateProjectMetadata({kind: 'production', entry: './entry.tsx', outputs: {a: 'out.mp4'}})[0], /不要带 \.mp4/);
  assert.match(validateProjectMetadata({kind: 'production', entry: './entry.tsx', outputs: {a: 'nested/file'}})[0], /路径分隔符/);
  assert.match(validateProjectMetadata({kind: 'production', outputs: {a: 'x'}}).join('\n'), /entry 必须显式声明/);
  assert.match(validateProjectMetadata({kind: 'production', entry: '/tmp/entry.tsx', outputs: {a: 'x'}})[0], /不能是绝对路径/);
  assert.match(validateProjectMetadata({kind: 'production', entry: '../entry.tsx', outputs: {a: 'x'}})[0], /不能包含 \.\./);
  assert.match(validateProjectMetadata({kind: 'production', entry: './entry.js', outputs: {a: 'x'}})[0], /\.ts 或 \.tsx/);
});

test('resolveRenderTargets 根据 project.json 统一输出到 out', () => {
  const root = '/workspace';
  const production = {kind: 'production', outputs: {'ep1': '第一集'}};
  assert.deepEqual(resolveRenderTargets({root, compositionId: 'ep1', project: production, noMaster: false}), {
    raw: path.join(root, 'out', '第一集.mp4'),
    final: path.join(root, 'out', '第一集.mp4'),
    plannedOutput: path.join(root, 'out', '第一集.mp4'),
  });
});

test('resolveRenderTargets 支持显式路径与未登记项目回退', () => {
  const root = '/workspace';
  const explicit = resolveRenderTargets({
    root,
    compositionId: 'sample',
    explicitPath: 'out/review/sample.mp4',
    project: null,
    noMaster: false,
  });
  assert.equal(explicit.raw, path.resolve('out/review/sample.mp4'));
  assert.equal(explicit.final, path.resolve('out/review/sample-final.mp4'));
  const fallback = resolveRenderTargets({root, compositionId: 'sample', project: null, noMaster: false});
  assert.equal(fallback.raw, path.join(root, 'out', 'sample.mp4'));
  assert.equal(fallback.final, path.join(root, 'out', 'sample-final.mp4'));
  const unmastered = resolveRenderTargets({root, compositionId: 'sample', project: null, noMaster: true});
  assert.equal(unmastered.plannedOutput, path.join(root, 'out', 'sample.mp4'));
});

test('resolveRenderTargets 将 draft 默认放入 out/review，避免覆盖正式成片', () => {
  const root = '/workspace';
  const production = {kind: 'production', outputs: {'ep1': '第一集'}};
  const draft = resolveRenderTargets({
    root,
    compositionId: 'ep1',
    project: production,
    noMaster: false,
    profileName: 'draft',
  });
  assert.equal(draft.raw, path.join(root, 'out', 'review', '第一集-draft.mp4'));
  assert.equal(draft.final, path.join(root, 'out', 'review', '第一集-draft-final.mp4'));
  assert.equal(draft.plannedOutput, path.join(root, 'out', 'review', '第一集-draft-final.mp4'));
});

test('discoverWorkspaceProjects 读取目录并检测重复 composition', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'project-meta-'));
  try {
    fs.mkdirSync(path.join(root, 'videos', 'ep1'), {recursive: true});
    fs.writeFileSync(path.join(root, 'videos', 'ep1', 'entry.tsx'), 'export {};');
    fs.writeFileSync(path.join(root, 'videos', 'ep1', 'project.json'), JSON.stringify({kind: 'production', entry: './entry.tsx', outputs: {'ep1': '第一集'}}));
    const {projects, errors} = discoverWorkspaceProjects(root);
    assert.deepEqual(errors, []);
    assert.equal(projects.length, 1);
    assert.equal(findProjectOutput(projects, 'ep1').project.dirName, 'ep1');
    assert.equal(findProjectForComposition(projects, 'ep1-vertical').dirName, 'ep1');
    assert.equal(resolveProjectEntryPath(root, projects.find((project) => project.dirName === 'ep1')), path.join(root, 'videos', 'ep1', 'entry.tsx'));
    assert.equal(resolveProjectEntryPath(root, null), path.join(root, 'src', 'index.ts'));
    assert.equal(resolveProjectEntryPath(root, {entryPath: null}), path.join(root, 'src', 'index.ts'));

    fs.mkdirSync(path.join(root, 'videos', 'dup'), {recursive: true});
    fs.writeFileSync(path.join(root, 'videos', 'dup', 'entry.tsx'), 'export {};');
    fs.writeFileSync(path.join(root, 'videos', 'dup', 'project.json'), JSON.stringify({kind: 'production', entry: './entry.tsx', outputs: {'ep1': '重复'}}));
    const duplicate = discoverWorkspaceProjects(root);
    assert.match(duplicate.errors[0], /已由/);

    fs.mkdirSync(path.join(root, 'videos', 'missing-entry'), {recursive: true});
    fs.writeFileSync(path.join(root, 'videos', 'missing-entry', 'project.json'), JSON.stringify({kind: 'production', entry: './entry.tsx', outputs: {'missing-entry': '缺入口'}}));
    const missing = discoverWorkspaceProjects(root);
    assert.match(missing.errors.join('\n'), /entry 文件不存在/);

    fs.mkdirSync(path.join(root, 'videos', 'same-output'), {recursive: true});
    fs.writeFileSync(path.join(root, 'videos', 'same-output', 'entry.tsx'), 'export {};');
    fs.writeFileSync(path.join(root, 'videos', 'same-output', 'project.json'), JSON.stringify({kind: 'production', entry: './entry.tsx', outputs: {'same-output': '第一集'}}));
    const duplicateOutput = discoverWorkspaceProjects(root);
    assert.match(duplicateOutput.errors.join('\n'), /成片输出名 第一集 已被/);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

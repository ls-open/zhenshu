import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs} from '../scripts/lib/cli.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('parseArgs: --key value and positional', () => {
  const r = parseArgs(['video', '--label', 'demo', '--ratio', 'portrait'], ['label', 'ratio']);
  assert.deepEqual(r.values, {label: 'demo', ratio: 'portrait'});
  assert.deepEqual(r.positional, ['video']);
  assert.deepEqual(r.flags, {});
});

test('parseArgs: --key=value form', () => {
  const r = parseArgs(['--label=tech', '--force', 'slug'], ['label', 'voice'], ['force']);
  assert.equal(r.values.label, 'tech');
  assert.equal(r.flags.force, true);
  assert.deepEqual(r.positional, ['slug']);
});

test('parseArgs: rejects unknown options and missing values', () => {
  assert.throws(() => parseArgs(['--nope'], ['label']), /未知参数/);
  assert.throws(() => parseArgs(['--label'], ['label']), /需要一个值/);
  assert.throws(() => parseArgs(['--label', '--force'], ['label'], ['force']), /需要一个值/);
  assert.throws(() => parseArgs(['--voice=Kore'], ['label']), /未知参数/);
});

test('new-video rejects non-30fps narration projects before creating files', () => {
  const slug = `invalid-narration-fps-${process.pid}`;
  const target = path.join(ROOT, 'videos', slug);
  assert.equal(fs.existsSync(target), false);
  const result = spawnSync(process.execPath, ['scripts/new-video.mjs', slug, '--template', 'narration-explainer', '--fps', '60'], {cwd: ROOT, encoding: 'utf8'});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /fps 固定为 30/);
  assert.equal(fs.existsSync(target), false);
});

test('new-video rejects slugs that cannot form a safe Pascal component name', () => {
  for (const slug of ['123-demo', 'demo--reel', 'demo-', '-demo', 'Demo-reel', 'demo_reel']) {
    const result = spawnSync(process.execPath, ['scripts/new-video.mjs', slug, '--template', 'blank'], {cwd: ROOT, encoding: 'utf8'});
    assert.notEqual(result.status, 0, slug);
    assert.match(result.stderr, /用法:/, slug);
    assert.equal(fs.existsSync(path.join(ROOT, 'videos', slug)), false, slug);
  }
});

test('new-video generates all three templates and narration plan sync skips projects without a plan', (t) => {
  const cases = [
    {template: 'blank', slug: `smoke-blank-${process.pid}`, expected: 'durationInFrames={150}'},
    {template: 'narration-explainer', slug: `smoke-narration-${process.pid}`, expected: `SmokeNarration${process.pid}`},
    {template: 'three-model', slug: `smoke-three-${process.pid}`, expected: `SmokeThree${process.pid}`},
  ];
  for (const item of cases) {
    const target = path.join(ROOT, 'videos', item.slug);
    t.after(() => fs.rmSync(target, {recursive: true, force: true}));
    const args = ['scripts/new-video.mjs', item.slug, '--template', item.template];
    if (item.template === 'three-model') args.push('--seconds', '8');
    const result = spawnSync(process.execPath, args, {cwd: ROOT, encoding: 'utf8'});
    assert.equal(result.status, 0, `${item.template}: ${result.stderr}`);
    assert.equal(fs.existsSync(path.join(target, 'project.json')), true, item.template);
    assert.equal(fs.readFileSync(path.join(target, 'entry.tsx'), 'utf8').includes(item.expected), true, item.template);
  }

  const narrationSlug = cases[1].slug;
  const sync = spawnSync(process.execPath, ['scripts/sync-shot-plan.mjs', narrationSlug], {cwd: ROOT, encoding: 'utf8'});
  assert.equal(sync.status, 0, sync.stderr);
  assert.match(sync.stdout, /没有 shot-plan\.json，跳过镜头计划同步/);
});

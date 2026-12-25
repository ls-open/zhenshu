import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {discoverWorkspaceProjects} from '../scripts/lib/project-meta.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

const walk = (dir) => fs.readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
  if (entry.isDirectory()) {
    return entry.name === 'node_modules' || entry.name === '.git' ? [] : walk(path.join(dir, entry.name));
  }
  return [path.join(dir, entry.name)];
});

function layerOfFile(filePath) {
  const rel = path.relative(SRC, filePath).split(path.sep).join('/');
  if (rel.startsWith('..')) return null;
  if (!rel.includes('/')) return rel;
  return rel.split('/')[0];
}

function targetLayerOfImport(sourceFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const resolved = path.resolve(path.dirname(sourceFile), specifier);
  const fromRoot = path.relative(ROOT, resolved).split(path.sep).join('/');
  if (fromRoot.startsWith('videos/')) return 'videos';
  if (fromRoot.startsWith('public/')) return 'public';
  const rel = path.relative(SRC, resolved).split(path.sep).join('/');
  if (rel.startsWith('..')) return 'outside';
  if (!rel.includes('/')) return rel;
  return rel.split('/')[0];
}

const RULES = {
  core: new Set(['design-system', 'modules', 'three', 'videos', 'outside']),
  'design-system': new Set(['modules', 'three', 'videos', 'outside']),
  modules: new Set(['three', 'videos', 'outside']),
  three: new Set(['videos', 'outside']),
  'Root.tsx': new Set(['videos', 'outside']),
};

test('源码分层保持单向依赖，底座和入口不依赖任何具体作品', () => {
  const violations = [];
  const sourceFiles = walk(SRC).filter((file) => /\.(ts|tsx)$/.test(file));
  for (const file of sourceFiles) {
    const sourceLayer = layerOfFile(file);
    const forbidden = sourceLayer ? RULES[sourceLayer] : null;
    if (!forbidden) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
      const targetLayer = targetLayerOfImport(file, match[1]);
      if (targetLayer && forbidden.has(targetLayer)) {
        violations.push(`${path.relative(ROOT, file)} -> ${match[1]}（${sourceLayer} 不应依赖 ${targetLayer}）`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('底座脚本不内嵌具体项目的成片输出名', () => {
  const {projects, errors} = discoverWorkspaceProjects(ROOT);
  assert.deepEqual(errors, []);
  const outputNames = projects.flatMap((project) => Object.values(project.outputs));
  const scriptFiles = walk(path.join(ROOT, 'scripts')).filter((file) => /\.(m?js|py)$/.test(file));
  const violations = [];
  for (const file of scriptFiles) {
    const text = fs.readFileSync(file, 'utf8');
    for (const outputName of outputNames) {
      if (outputName.length >= 8 && text.includes(outputName)) {
        violations.push(`${path.relative(ROOT, file)} 包含具体成片名 ${outputName}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('共享底座只提供中性能能力，不携带成片视觉组件或表现字段', () => {
  const designSystemIndex = fs.readFileSync(path.join(SRC, 'design-system', 'index.tsx'), 'utf8');
  const forbiddenComponents = [
    'PageBg', 'AccentBg', 'DarkBg', 'Chrome', 'MaskUp', 'Marker',
    'HardCard', 'Stamp', 'SceneLayout', 'SceneFrame', 'BeatCut',
  ];
  for (const name of forbiddenComponents) {
    assert.equal(new RegExp(`export\\s+const\\s+${name}\\b`).test(designSystemIndex), false, `底座不应导出 ${name}`);
  }
  assert.equal(fs.existsSync(path.join(SRC, 'design-system', 'textures.tsx')), false);

  const paletteSource = fs.readFileSync(path.join(SRC, 'design-system', 'palette.ts'), 'utf8');
  for (const field of ['accentGradient', 'shadow', 'dot', 'grainOpacity', 'grainBlend']) {
    assert.equal(new RegExp(`\\b${field}\\s*:`).test(paletteSource), false, `Palette 不应预设 ${field}`);
  }
});

test('Three.js 是根工程的正式基础依赖，不再保留独立模块或实验目录', () => {
  const rootPackage = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPackage.dependencies.three, '0.188.0');
  assert.equal(rootPackage.devDependencies['@types/three'], '0.188.0');
  assert.equal(Object.hasOwn(rootPackage.dependencies, '@remotion/three'), false);
  assert.equal(Object.hasOwn(rootPackage.dependencies, '@react-three/fiber'), false);

  const rootLock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(rootLock.packages['node_modules/three'].version, '0.188.0');
  assert.equal(fs.existsSync(path.join(SRC, 'modules', 'three')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'labs')), false);
  assert.equal(fs.existsSync(path.join(SRC, 'three', 'index.tsx')), true);

  const importPattern = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s*)['"]([^'"]+)['"]/g;
  const forbiddenPackages = new Set(['@remotion/three', '@react-three/fiber']);
  const violations = [];
  for (const sourceRoot of ['src', 'videos', 'templates']) {
    const absoluteRoot = path.join(ROOT, sourceRoot);
    if (!fs.existsSync(absoluteRoot)) continue;
    for (const file of walk(absoluteRoot).filter((item) => /\.(ts|tsx)$/.test(item))) {
      const relative = path.relative(ROOT, file).split(path.sep).join('/');
      const text = fs.readFileSync(file, 'utf8');
      for (const match of text.matchAll(importPattern)) {
        const specifier = match[1];
        if (forbiddenPackages.has(specifier)) violations.push(`${relative} -> ${specifier}`);
        if (specifier === 'three' && !relative.startsWith('src/three/')) violations.push(`${relative} -> three（应通过 src/three 导入）`);
        if (specifier.includes('modules/three')) violations.push(`${relative} -> ${specifier}（旧可选模块路径）`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('派生时间线 JSON 随仓库保存，原始配音缓存保持忽略', (t) => {
  if (spawnSync('git', ['--version'], {stdio: 'ignore'}).status !== 0) {
    t.skip('当前环境没有 git，无法检查忽略规则');
    return;
  }
  const ignored = (relative) => spawnSync('git', ['check-ignore', '-q', '--', relative], {cwd: ROOT}).status === 0;
  assert.equal(ignored('public/audio/demo/durations.json'), false);
  assert.equal(ignored('public/audio/demo/waveforms.json'), false);
  assert.equal(ignored('public/audio/demo/s01.mp3'), true);
  assert.equal(ignored('.env'), true);
  assert.equal(ignored('.env.local'), true);
  assert.equal(ignored('.env.example'), false);
});

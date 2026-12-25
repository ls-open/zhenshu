import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveFixedThreeRendererConfig} from '../src/three/render-config.ts';

test('Three.js 渲染配置默认透明、抗锯齿、无色调映射', () => {
  assert.deepEqual(resolveFixedThreeRendererConfig(), {
    alpha: true,
    antialias: true,
    toneMapping: 'none',
    exposure: 1,
    shadowMap: 'none',
  });
});

test('Three.js 渲染配置保留作品显式选择并拒绝非法曝光', () => {
  assert.deepEqual(resolveFixedThreeRendererConfig({alpha: false, antialias: false, toneMapping: 'aces', exposure: 1.08, shadowMap: 'pcfSoft'}), {
    alpha: false,
    antialias: false,
    toneMapping: 'aces',
    exposure: 1.08,
    shadowMap: 'pcfSoft',
  });
  assert.throws(() => resolveFixedThreeRendererConfig({exposure: -1}), /非负有限数/);
  assert.throws(() => resolveFixedThreeRendererConfig({exposure: Number.NaN}), /非负有限数/);
});

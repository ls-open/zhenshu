import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveFixedCamera} from '../src/three/camera.ts';

test('透视固定机位保留位置、目标与视场角', () => {
  assert.deepEqual(resolveFixedCamera({position: [1, 2, 3], target: [0, 1, 0], fov: 35}, 1920, 1080), {
    projection: 'perspective',
    position: [1, 2, 3],
    target: [0, 1, 0],
    near: 0.1,
    far: 100,
    fov: 35,
  });
});

test('正交固定机位按画布宽高比推导世界坐标范围', () => {
  assert.deepEqual(resolveFixedCamera({projection: 'orthographic', position: [0, 0, 8], viewHeight: 6, zoom: 1.5}, 1920, 1080), {
    projection: 'orthographic',
    position: [0, 0, 8],
    target: [0, 0, 0],
    near: 0.1,
    far: 100,
    left: -16 / 3,
    right: 16 / 3,
    top: 3,
    bottom: -3,
    zoom: 1.5,
  });
});

test('固定机位拒绝非法尺寸、视场角与裁剪面', () => {
  assert.throws(() => resolveFixedCamera({position: [0, 0, 5], fov: 35}, 0, 1080), /正数宽高/);
  assert.throws(() => resolveFixedCamera({position: [0, 0, 5], fov: 180}, 1920, 1080), /fov/);
  assert.throws(() => resolveFixedCamera({projection: 'orthographic', position: [0, 0, 5], viewHeight: 0}, 1920, 1080), /viewHeight/);
  assert.throws(() => resolveFixedCamera({position: [0, 0, 5], fov: 35, near: 2, far: 1}, 1920, 1080), /near\/far/);
});

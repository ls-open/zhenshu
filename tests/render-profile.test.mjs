import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_CONCURRENCY,
  calculateAvailableRenderCapacity,
  calculateAutoConcurrency,
  calculateDiskReserve,
  evaluateDiskSpace,
  GIB,
  MIB,
  mergeRenderProfile,
  renderProfileToArgs,
  resolveConcurrency,
  resolveRenderProfile,
} from '../scripts/lib/render-profile.mjs';

test('profile: 默认 delivery，保持 CRF 17 + medium', () => {
  const profile = resolveRenderProfile();
  assert.equal(profile.profile, 'delivery');
  assert.equal(profile.crf, 17);
  assert.equal(profile.x264Preset, 'medium');
  assert.deepEqual(renderProfileToArgs(profile), ['--crf=17', '--x264-preset=medium']);
});

test('profile: --hq 兼容映射到 quality', () => {
  const profile = resolveRenderProfile({profile: 'draft', hq: true});
  assert.equal(profile.profile, 'quality');
  assert.equal(profile.imageFormat, 'png');
  assert.equal(profile.crf, 14);
  assert.equal(profile.x264Preset, 'slow');
  assert.deepEqual(renderProfileToArgs(profile), [
    '--image-format=png',
    '--crf=14',
    '--x264-preset=slow',
  ]);
});

test('profile: draft 使用轻量帧、缩放和编码参数', () => {
  const profile = resolveRenderProfile({profile: 'draft'});
  assert.equal(profile.imageFormat, 'jpeg');
  assert.equal(profile.jpegQuality, 70);
  assert.equal(profile.scale, 0.75);
  assert.equal(profile.crf, 23);
  assert.equal(profile.x264Preset, 'veryfast');
  assert.deepEqual(renderProfileToArgs(profile), [
    '--image-format=jpeg',
    '--jpeg-quality=70',
    '--scale=0.75',
    '--crf=23',
    '--x264-preset=veryfast',
  ]);
});

test('profile: 合并覆盖值不改动基础档位', () => {
  const custom = mergeRenderProfile({profile: 'delivery'}, {crf: 19, x264Preset: 'fast'});
  assert.equal(custom.profile, 'delivery');
  assert.equal(custom.crf, 19);
  assert.equal(custom.x264Preset, 'fast');
  assert.equal(custom.diskRequiredBytes, resolveRenderProfile().diskRequiredBytes);
  assert.equal(resolveRenderProfile().crf, 17);
  assert.throws(() => mergeRenderProfile({profile: 'delivery'}, {profile: 'quality'}), /不能通过覆盖值切换/);
  assert.throws(() => resolveRenderProfile({profile: 'ultra'}), /未知渲染档位/);
});

test('concurrency: 当前 2 CPU / 2 GiB 与低内存机器得到 1', () => {
  assert.equal(calculateAutoConcurrency({cpuCount: 2, availableMemoryBytes: 2 * GIB}), 1);
  assert.equal(calculateAutoConcurrency({cpuCount: 16, availableMemoryBytes: 1 * GIB}), 1);
});

test('concurrency: 高配置机器自动提升并受硬上限约束', () => {
  assert.equal(calculateAutoConcurrency({cpuCount: 4, availableMemoryBytes: 4 * GIB}), 3);
  assert.equal(calculateAutoConcurrency({cpuCount: 16, availableMemoryBytes: 64 * GIB}), AUTO_CONCURRENCY.maxConcurrency);
  assert.equal(calculateAutoConcurrency({cpuCount: 16, availableMemoryBytes: 64 * GIB, maxConcurrency: 2}), 2);
});

test('capacity: 机器负载升高时减少可同时提交的渲染并发，过载时返回 0', () => {
  const base = {cpuCount: 8, availableMemoryBytes: 8 * GIB};
  // floor(8 * 0.85 - 1) = floor(5.8) = 5；给运行中的代理与浏览器留出余量。
  assert.equal(calculateAvailableRenderCapacity({...base, loadAverage: 1}), 5);
  assert.equal(calculateAvailableRenderCapacity({...base, loadAverage: 4}), 2);
  assert.equal(calculateAvailableRenderCapacity({...base, loadAverage: 6.5}), 0);
  assert.equal(calculateAvailableRenderCapacity({...base, loadAverage: 8}), 0);
  // Windows 不提供 loadAverage 时保持原来的 CPU/内存估算。
  assert.equal(calculateAvailableRenderCapacity({...base, loadAverage: null}), 6);
});

test('concurrency: 默认 1，支持数字与 auto，非法值报错', () => {
  const system = {cpuCount: 4, availableMemoryBytes: 8 * GIB};
  assert.equal(resolveConcurrency(undefined, system), 1);
  assert.equal(resolveConcurrency('2', system), 2);
  assert.equal(resolveConcurrency('auto', system), 3);
  assert.throws(() => resolveConcurrency('0', system), /无效并发数/);
  assert.throws(() => resolveConcurrency('2.5', system), /无效并发数/);
  assert.throws(() => resolveConcurrency('5', system), /超过当前 CPU 数/);
  assert.throws(() => resolveConcurrency('auto'), /需要 cpuCount/);
});

test('disk: 按比例与最低余量判断并计算缺口', () => {
  assert.equal(calculateDiskReserve(100 * MIB), 512 * MIB);
  assert.equal(calculateDiskReserve(8 * GIB), Math.ceil(0.8 * GIB));

  const enough = evaluateDiskSpace({
    availableBytes: 2 * GIB,
    requiredBytes: 512 * MIB,
  });
  assert.equal(enough.ok, true);
  assert.equal(enough.reserveBytes, 512 * MIB);
  assert.equal(enough.requiredWithReserveBytes, 1 * GIB);
  assert.equal(enough.shortageBytes, 0);

  const short = evaluateDiskSpace({
    availableBytes: 768 * MIB,
    requiredBytes: 512 * MIB,
  });
  assert.equal(short.ok, false);
  assert.equal(short.shortageBytes, 256 * MIB);
});

test('disk: 支持直接指定安全余量并拒绝非法输入', () => {
  const result = evaluateDiskSpace({
    availableBytes: 1500,
    requiredBytes: 1000,
    safetyReserveBytes: 500,
  });
  assert.equal(result.ok, true);
  assert.equal(result.requiredWithReserveBytes, 1500);
  assert.throws(() => evaluateDiskSpace({availableBytes: -1, requiredBytes: 0}), /非负数/);
  assert.throws(() => evaluateDiskSpace({availableBytes: 0, requiredBytes: Number.NaN}), /非负数/);
});

// 渲染档位、并发与磁盘空间的纯逻辑；系统资源探测单独放在 getSystemResources。
import os from 'node:os';
import {readMemoryInfo} from './resource-monitor.mjs';

export const MIB = 1024 * 1024;
export const GIB = 1024 * MIB;

export const DEFAULT_PROFILE = 'delivery';
export const DEFAULT_CONCURRENCY = 1;
export const PROFILE_NAMES = Object.freeze(['draft', 'delivery', 'quality']);

// Remotion 4.0.550 支持这些字段对应的 CLI 参数：--image-format、--jpeg-quality、
// --scale、--crf 和 --x264-preset。delivery 保留原来的 CRF 17 + medium。
export const RENDER_PROFILES = Object.freeze({
  draft: Object.freeze({
    profile: 'draft',
    imageFormat: 'jpeg',
    jpegQuality: 70,
    scale: 0.75,
    crf: 23,
    x264Preset: 'veryfast',
    diskRequiredBytes: 256 * MIB,
  }),
  delivery: Object.freeze({
    profile: 'delivery',
    crf: 17,
    x264Preset: 'medium',
    diskRequiredBytes: 512 * MIB,
  }),
  quality: Object.freeze({
    profile: 'quality',
    imageFormat: 'png',
    crf: 14,
    x264Preset: 'slow',
    diskRequiredBytes: 1 * GIB,
  }),
});

export const AUTO_CONCURRENCY = Object.freeze({
  maxConcurrency: 6,
  cpuUtilization: 0.75,
  memoryPerWorkerBytes: 768 * MIB,
  memoryHeadroomBytes: 512 * MIB,
});

export const DISK_SPACE_POLICY = Object.freeze({
  reserveRatio: 0.1,
  minimumReserveBytes: 512 * MIB,
});

function assertFiniteNumber(value, name, {positive = false} = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || (positive ? value <= 0 : value < 0)) {
    throw new TypeError(`${name} 必须是${positive ? '正数' : '非负数'}`);
  }
}

function profileNameFromSelection(selection) {
  if (typeof selection === 'string') return selection;
  if (selection === undefined || selection === null) return DEFAULT_PROFILE;
  if (typeof selection !== 'object') throw new TypeError('渲染档位配置必须是对象或字符串');
  return selection.hq ? 'quality' : (selection.profile ?? DEFAULT_PROFILE);
}

/** 取单个档位的只读配置。 */
export function getRenderProfile(name = DEFAULT_PROFILE) {
  if (!PROFILE_NAMES.includes(name)) {
    throw new Error(`未知渲染档位: ${String(name)}。可选: ${PROFILE_NAMES.join(', ')}`);
  }
  return RENDER_PROFILES[name];
}

/**
 * 合并档位选择与覆盖值。selection 支持档位字符串或 {profile, hq}；
 * --hq 是 quality 的旧别名。返回值冻结，不会改动 RENDER_PROFILES。
 */
export function mergeRenderProfile(selection = {}, overrides = {}) {
  const name = profileNameFromSelection(selection);
  const base = getRenderProfile(name);
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new TypeError('档位覆盖值必须是对象');
  }
  if (overrides.profile !== undefined && overrides.profile !== name) {
    throw new Error('不能通过覆盖值切换渲染档位');
  }
  const {profile: _profile, ...safeOverrides} = overrides;
  return Object.freeze({...base, ...safeOverrides, profile: name});
}

/** 把 {profile, hq} 解析并合并成最终档位配置。 */
export function resolveRenderProfile(selection = {}) {
  return mergeRenderProfile(selection);
}

/** 把最终档位配置转换为 Remotion CLI 参数。 */
export function renderProfileToArgs(profile = DEFAULT_PROFILE) {
  const resolved = typeof profile === 'string'
    ? getRenderProfile(profile)
    : (profile?.profile ? profile : resolveRenderProfile(profile));
  const args = [];
  if (resolved.imageFormat !== undefined) args.push(`--image-format=${resolved.imageFormat}`);
  if (resolved.jpegQuality !== undefined) args.push(`--jpeg-quality=${resolved.jpegQuality}`);
  if (resolved.scale !== undefined) args.push(`--scale=${resolved.scale}`);
  if (resolved.crf !== undefined) args.push(`--crf=${resolved.crf}`);
  if (resolved.x264Preset !== undefined) args.push(`--x264-preset=${resolved.x264Preset}`);
  return args;
}

/**
 * 根据 CPU 与可用内存计算安全并发。CPU 只使用 75%，每个 worker 预留 768 MiB，
 * 另外给系统留 512 MiB，并设硬上限 6。2 CPU / 2 GiB 机器会稳定得到 1。
 */
export function calculateAutoConcurrency({
  cpuCount,
  availableMemoryBytes,
  maxConcurrency = AUTO_CONCURRENCY.maxConcurrency,
} = {}) {
  assertFiniteNumber(cpuCount, 'cpuCount', {positive: true});
  assertFiniteNumber(availableMemoryBytes, 'availableMemoryBytes');
  assertFiniteNumber(maxConcurrency, 'maxConcurrency', {positive: true});

  const cpuWorkers = Math.max(1, Math.floor(cpuCount * AUTO_CONCURRENCY.cpuUtilization));
  const usableMemory = Math.max(0, availableMemoryBytes - AUTO_CONCURRENCY.memoryHeadroomBytes);
  const memoryWorkers = Math.floor(usableMemory / AUTO_CONCURRENCY.memoryPerWorkerBytes);
  const cap = Math.max(1, Math.floor(maxConcurrency));
  return Math.max(1, Math.min(cpuWorkers, memoryWorkers, cap));
}

/**
 * 多渲染共存时的机器级容量。除 CPU 与内存外，Unix 还参考 1 分钟负载，
 * 给正在工作的代理和浏览器留出余量。返回值允许为 0，调用方应排队等待。
 */
export function calculateAvailableRenderCapacity(system, {maxConcurrency = AUTO_CONCURRENCY.maxConcurrency} = {}) {
  if (!system || typeof system !== 'object') throw new TypeError('system 必须是资源对象');
  const base = calculateAutoConcurrency({...system, maxConcurrency});
  let capacity = base;
  if (Number.isFinite(system.loadAverage) && system.loadAverage >= 0 && system.cpuCount > 0) {
    const cpuHeadroom = Math.floor(Math.max(0, system.cpuCount * 0.85 - system.loadAverage));
    capacity = Math.min(capacity, cpuHeadroom);
  }
  return Math.max(0, capacity);
}

/** 读取当前机器的 CPU 与当前可用内存。 */
export function getSystemResources() {
  let cpuCount = 0;
  try {
    if (typeof os.availableParallelism === 'function') cpuCount = os.availableParallelism();
  } catch {
    cpuCount = 0;
  }
  if (!Number.isFinite(cpuCount) || cpuCount <= 0) cpuCount = os.cpus().length;
  const memory = readMemoryInfo();
  const totalBytes = memory.ok ? memory.totalBytes : os.totalmem();
  const availableMemoryBytes = memory.ok
    ? memory.availableBytes
    : Math.max(os.freemem(), Math.floor(totalBytes * 0.25));
  let loadAverage = null;
  if (process.platform !== 'win32') {
    const [oneMinute] = os.loadavg();
    if (Number.isFinite(oneMinute) && oneMinute >= 0) loadAverage = oneMinute;
  }
  return {cpuCount, availableMemoryBytes, loadAverage};
}

/**
 * 解析 --concurrency。未指定时保留旧的稳定默认值 1；auto 使用纯函数计算。
 * 显式数字必须为正整数，且不能超过当前机器的 CPU 数。
 */
export function resolveConcurrency(value, system) {
  if (value === undefined || value === null || value === '') return DEFAULT_CONCURRENCY;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'auto') {
    if (!system) throw new TypeError('auto 并发需要 cpuCount 与 availableMemoryBytes');
    return calculateAutoConcurrency(system);
  }
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new Error(`无效并发数: ${value}。请使用正整数或 auto`);
  }
  const concurrency = Number(normalized);
  if (!Number.isSafeInteger(concurrency)) throw new Error(`并发数过大: ${value}`);
  if (system?.cpuCount && concurrency > Math.floor(system.cpuCount)) {
    throw new Error(`并发数 ${concurrency} 超过当前 CPU 数 ${Math.floor(system.cpuCount)}`);
  }
  return concurrency;
}

/** 按最低需求的 10% 计算安全余量，且至少保留 512 MiB。 */
export function calculateDiskReserve(requiredBytes, {
  reserveRatio = DISK_SPACE_POLICY.reserveRatio,
  minimumReserveBytes = DISK_SPACE_POLICY.minimumReserveBytes,
} = {}) {
  assertFiniteNumber(requiredBytes, 'requiredBytes');
  assertFiniteNumber(reserveRatio, 'reserveRatio');
  assertFiniteNumber(minimumReserveBytes, 'minimumReserveBytes');
  return Math.max(Math.ceil(requiredBytes * reserveRatio), Math.ceil(minimumReserveBytes));
}

/**
 * 纯函数磁盘判断。requiredBytes 为本次渲染的最低预留，safetyReserveBytes
 * 可直接指定安全余量；否则按比例与最小余量计算。
 */
export function evaluateDiskSpace({
  availableBytes,
  requiredBytes,
  safetyReserveBytes,
  reserveRatio = DISK_SPACE_POLICY.reserveRatio,
  minimumReserveBytes = DISK_SPACE_POLICY.minimumReserveBytes,
} = {}) {
  assertFiniteNumber(availableBytes, 'availableBytes');
  assertFiniteNumber(requiredBytes, 'requiredBytes');
  const normalizedRequired = Math.ceil(requiredBytes);
  let reserveBytes;
  if (safetyReserveBytes !== undefined) {
    assertFiniteNumber(safetyReserveBytes, 'safetyReserveBytes');
    reserveBytes = Math.ceil(safetyReserveBytes);
  } else {
    reserveBytes = calculateDiskReserve(normalizedRequired, {reserveRatio, minimumReserveBytes});
  }
  const requiredWithReserveBytes = normalizedRequired + reserveBytes;
  return Object.freeze({
    ok: availableBytes >= requiredWithReserveBytes,
    availableBytes,
    requiredBytes: normalizedRequired,
    reserveBytes,
    requiredWithReserveBytes,
    shortageBytes: Math.max(0, requiredWithReserveBytes - availableBytes),
  });
}

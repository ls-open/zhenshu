// 渲染资源监控、进程组终止与渲染历史记录辅助。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';

export const MIB = 1024 * 1024;
export const GIB = 1024 * MIB;

export const DEFAULT_WATCH_INTERVAL_MS = 500;
export const DEFAULT_KILL_GRACE_MS = 2000;

export const MEMORY_THRESHOLD_POLICY = Object.freeze({
  softMinimumBytes: 300 * MIB,
  softMaximumBytes: 1 * GIB,
  softRatio: 0.1,
  hardMinimumBytes: 160 * MIB,
  hardMaximumBytes: 512 * MIB,
  hardRatio: 0.05,
});

export const RENDER_STATUSES = Object.freeze(['success', 'failed', 'killed']);

function assertPositiveFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} 必须是正数`);
  }
}

function assertPositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} 必须是正整数`);
  }
}

function assertNonNegativeInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} 必须是非负整数`);
  }
}

/** 把字节数转成便于控制台阅读的 GiB/MiB。 */
export function formatMemoryBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '未知';
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GiB`;
  return `${(bytes / MIB).toFixed(1)} MiB`;
}

/** 解析 /proc/meminfo 中所需的 MemTotal 与 MemAvailable。 */
export function parseMeminfo(content) {
  if (typeof content !== 'string') return null;
  const values = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const match = /^(MemTotal|MemAvailable):\s+(\d+)(?:\s+kB)?\s*$/i.exec(rawLine.trim());
    if (!match) continue;
    const kib = Number(match[2]);
    const bytes = kib * 1024;
    if (!Number.isSafeInteger(bytes)) return null;
    const key = match[1].toLowerCase() === 'memtotal' ? 'MemTotal' : 'MemAvailable';
    values[key] = bytes;
  }
  if (!Number.isSafeInteger(values.MemTotal) || values.MemTotal <= 0) return null;
  if (!Number.isSafeInteger(values.MemAvailable) || values.MemAvailable < 0) return null;
  return Object.freeze({
    totalBytes: values.MemTotal,
    availableBytes: values.MemAvailable,
  });
}

/** 解析 macOS memory_pressure 的全系统可用内存百分比。 */
export function parseDarwinMemoryPressure(content, totalBytes) {
  if (typeof content !== 'string' || !Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const match = /System-wide memory free percentage:\s*(\d+)%/.exec(content);
  if (!match) return null;
  const percent = Number(match[1]);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  return Object.freeze({
    totalBytes: Math.floor(totalBytes),
    availableBytes: Math.round(totalBytes * percent / 100),
  });
}

function defaultReadCommand(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 2000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/**
 * 读取当前平台可用内存。Linux 使用 MemAvailable，macOS 使用 memory_pressure
 * 的全系统可用百分比，其它平台退回 os.freemem。读取失败时返回 ok:false，
 * 由调用方警告后继续执行，不把监控故障当成渲染故障。
 */
export function readMemoryInfo({
  platform = process.platform,
  filePath = '/proc/meminfo',
  readFile = fs.readFileSync,
  readCommand = defaultReadCommand,
  totalmem = os.totalmem,
  freemem = os.freemem,
} = {}) {
  if (platform === 'linux') {
    try {
      const content = readFile(filePath, 'utf8');
      const parsed = parseMeminfo(String(content));
      if (!parsed) {
        return Object.freeze({ok: false, reason: `无法解析 ${filePath} 中的 MemTotal/MemAvailable`});
      }
      return Object.freeze({ok: true, ...parsed});
    } catch (error) {
      return Object.freeze({ok: false, reason: error?.message ?? String(error)});
    }
  }

  if (platform === 'darwin') {
    try {
      const totalBytes = Number(totalmem());
      const output = readCommand('memory_pressure', ['-Q']);
      const parsed = parseDarwinMemoryPressure(String(output), totalBytes);
      if (!parsed) return Object.freeze({ok: false, reason: '无法解析 memory_pressure 的可用内存百分比'});
      return Object.freeze({ok: true, ...parsed});
    } catch (error) {
      return Object.freeze({ok: false, reason: `memory_pressure 读取失败: ${error?.message ?? String(error)}`});
    }
  }

  try {
    const totalBytes = Number(totalmem());
    const availableBytes = Number(freemem());
    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || !Number.isFinite(availableBytes) || availableBytes < 0) {
      return Object.freeze({ok: false, reason: 'os.totalmem/freemem 返回值无效'});
    }
    return Object.freeze({ok: true, totalBytes: Math.floor(totalBytes), availableBytes: Math.floor(availableBytes)});
  } catch (error) {
    return Object.freeze({ok: false, reason: error?.message ?? String(error)});
  }
}

/** 按总内存计算自适应阈值，同时保留最低安全值。 */
export function calculateMemoryThresholds(totalBytes) {
  assertPositiveFiniteNumber(totalBytes, 'totalBytes');
  const total = Math.floor(totalBytes);
  if (total <= 0) throw new RangeError('totalBytes 过小');

  const softBytes = Math.floor(Math.max(
    MEMORY_THRESHOLD_POLICY.softMinimumBytes,
    Math.min(MEMORY_THRESHOLD_POLICY.softMaximumBytes, total * MEMORY_THRESHOLD_POLICY.softRatio),
  ));
  const hardBytes = Math.floor(Math.max(
    MEMORY_THRESHOLD_POLICY.hardMinimumBytes,
    Math.min(MEMORY_THRESHOLD_POLICY.hardMaximumBytes, total * MEMORY_THRESHOLD_POLICY.hardRatio),
  ));
  if (!(hardBytes < softBytes)) {
    throw new RangeError(`硬阈值必须小于软阈值（hard=${hardBytes}, soft=${softBytes}）`);
  }
  return Object.freeze({softBytes, hardBytes});
}

function parseMemoryOverride(value, name) {
  if (value === undefined) return undefined;
  const text = String(value).trim();
  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    throw new RangeError(`${name} 必须是正数（单位 MiB）`);
  }
  const mib = Number(text);
  if (!Number.isFinite(mib) || mib <= 0) {
    throw new RangeError(`${name} 必须是正数（单位 MiB）`);
  }
  const bytes = Math.floor(mib * MIB);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new RangeError(`${name} 数值过大`);
  }
  return bytes;
}

/** 解析采样间隔（毫秒），未提供时使用默认 500ms，非法值直接报错。 */
export function resolveWatchIntervalMs(value) {
  if (value === undefined) return DEFAULT_WATCH_INTERVAL_MS;
  const text = String(value).trim();
  if (!/^[1-9]\d*$/.test(text)) {
    throw new RangeError('RENDER_WATCH_INTERVAL_MS 必须是正整数（毫秒）');
  }
  const intervalMs = Number(text);
  if (!Number.isSafeInteger(intervalMs)) {
    throw new RangeError('RENDER_WATCH_INTERVAL_MS 数值过大');
  }
  return intervalMs;
}

/** 计算最终内存策略，并校验 RENDER_SOFT_MEM_MB / RENDER_HARD_MEM_MB 覆盖值。 */
export function resolveMemoryPolicy({totalBytes, env = process.env} = {}) {
  const defaults = calculateMemoryThresholds(totalBytes);
  const softOverride = parseMemoryOverride(env?.RENDER_SOFT_MEM_MB, 'RENDER_SOFT_MEM_MB');
  const hardOverride = parseMemoryOverride(env?.RENDER_HARD_MEM_MB, 'RENDER_HARD_MEM_MB');
  const softBytes = softOverride ?? defaults.softBytes;
  const hardBytes = hardOverride ?? defaults.hardBytes;
  if (!(hardBytes < softBytes)) {
    throw new RangeError(
      `硬阈值必须小于软阈值（hard=${formatMemoryBytes(hardBytes)}, soft=${formatMemoryBytes(softBytes)}）`,
    );
  }
  return Object.freeze({
    totalBytes: Math.floor(totalBytes),
    softBytes,
    hardBytes,
    intervalMs: resolveWatchIntervalMs(env?.RENDER_WATCH_INTERVAL_MS),
  });
}

function normalizeSample(result) {
  if (typeof result === 'number') {
    if (!Number.isFinite(result) || result < 0) return {ok: false, reason: '可用内存数值无效'};
    return {ok: true, availableBytes: Math.floor(result)};
  }
  if (!result || typeof result !== 'object') {
    return {ok: false, reason: '内存读取结果为空'};
  }
  if (result.ok === false) {
    return {ok: false, reason: result.reason ?? '内存读取失败'};
  }
  if (typeof result.availableBytes !== 'number' || !Number.isFinite(result.availableBytes) || result.availableBytes < 0) {
    return {ok: false, reason: 'MemAvailable 数值无效'};
  }
  return {ok: true, availableBytes: Math.floor(result.availableBytes)};
}

/**
 * 创建固定间隔内存监控器。依赖都可注入，便于单元测试；readMemory 默认每次读取
 * /proc/meminfo。硬阈值回调由调用方绑定到当前 Remotion 进程组。
 */
export function createMemoryMonitor({
  totalBytes,
  softBytes,
  hardBytes,
  intervalMs = DEFAULT_WATCH_INTERVAL_MS,
  readMemory = () => readMemoryInfo(),
  onSoftLimit = () => {},
  onHardLimit = () => {},
  logger = console,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  assertPositiveFiniteNumber(totalBytes, 'totalBytes');
  assertPositiveFiniteNumber(softBytes, 'softBytes');
  assertPositiveFiniteNumber(hardBytes, 'hardBytes');
  if (!(hardBytes < softBytes)) {
    throw new RangeError(`硬阈值必须小于软阈值（hard=${hardBytes}, soft=${softBytes}）`);
  }
  assertPositiveInteger(intervalMs, 'intervalMs');
  if (typeof readMemory !== 'function') throw new TypeError('readMemory 必须是函数');
  if (typeof onSoftLimit !== 'function') throw new TypeError('onSoftLimit 必须是函数');
  if (typeof onHardLimit !== 'function') throw new TypeError('onHardLimit 必须是函数');

  const normalizedTotalBytes = Math.floor(totalBytes);
  let timer = null;
  let running = false;
  let samples = 0;
  let failedSamples = 0;
  let availableMemoryMinBytes = null;
  let availableMemoryMaxBytes = null;
  let peakMemoryUsedBytes = null;
  let softWarned = false;
  let hardTriggered = false;
  let readFailureWarned = false;

  const warn = (message) => {
    if (typeof logger?.warn === 'function') logger.warn(message);
  };

  const snapshot = () => Object.freeze({
    samples,
    failedSamples,
    availableMemoryMinBytes,
    availableMemoryMaxBytes,
    peakMemoryUsedBytes,
    softWarned,
    hardTriggered,
    running,
  });

  const warnReadFailureOnce = (reason) => {
    if (readFailureWarned) return;
    readFailureWarned = true;
    warn(`警告: 内存监控采样失败（${reason}），跳过本次采样并继续渲染`);
  };

  const invokeSafely = (callback, payload, label) => {
    try {
      const result = callback(payload);
      if (result && typeof result.then === 'function') {
        result.catch((error) => warn(`警告: 内存监控${label}回调失败（${error?.message ?? error}），继续渲染`));
      }
    } catch (error) {
      warn(`警告: 内存监控${label}回调失败（${error?.message ?? error}），继续渲染`);
    }
  };

  const sample = () => {
    let normalized;
    try {
      normalized = normalizeSample(readMemory());
    } catch (error) {
      normalized = {ok: false, reason: error?.message ?? String(error)};
    }

    if (!normalized.ok) {
      failedSamples += 1;
      warnReadFailureOnce(normalized.reason);
      return snapshot();
    }

    const availableBytes = normalized.availableBytes;
    samples += 1;
    availableMemoryMinBytes = availableMemoryMinBytes === null
      ? availableBytes
      : Math.min(availableMemoryMinBytes, availableBytes);
    availableMemoryMaxBytes = availableMemoryMaxBytes === null
      ? availableBytes
      : Math.max(availableMemoryMaxBytes, availableBytes);
    const usedBytes = Math.max(0, normalizedTotalBytes - availableBytes);
    peakMemoryUsedBytes = peakMemoryUsedBytes === null
      ? usedBytes
      : Math.max(peakMemoryUsedBytes, usedBytes);

    const payload = Object.freeze({
      ...snapshot(),
      availableBytes,
      softBytes,
      hardBytes,
    });

    if (availableBytes < hardBytes) {
      if (!hardTriggered) {
        hardTriggered = true;
        warn(
          `严重警告: 可用内存 ${formatMemoryBytes(availableBytes)} 低于硬阈值 ` +
          `${formatMemoryBytes(hardBytes)}，终止当前 Remotion 渲染进程组`,
        );
        invokeSafely(onHardLimit, payload, '硬阈值');
      }
    } else if (availableBytes < softBytes && !softWarned) {
      softWarned = true;
      warn(
        `警告: 可用内存 ${formatMemoryBytes(availableBytes)} 低于软阈值 ` +
        `${formatMemoryBytes(softBytes)}，继续渲染`,
      );
      invokeSafely(onSoftLimit, payload, '软阈值');
    }

    return snapshot();
  };

  const start = () => {
    if (running) return snapshot();
    running = true;
    timer = setIntervalFn(() => sample(), intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    sample();
    return snapshot();
  };

  const stop = () => {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
    running = false;
    return snapshot();
  };

  return Object.freeze({start, stop, sample, snapshot});
}

/**
 * 只终止给定 PID 对应的进程组。POSIX 下 Remotion 以 detached 启动，因此 -pid
 * 是当前渲染的独立进程组；不会向父进程或其它任务发信号。Windows 不支持负 PID 组信号。
 */
export async function terminateProcessGroup(pid, {
  platform = process.platform,
  graceMs = DEFAULT_KILL_GRACE_MS,
  kill = process.kill,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (platform === 'win32') return false;
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  assertPositiveInteger(graceMs, 'graceMs');

  try {
    kill(-pid, 'SIGTERM');
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    throw error;
  }

  await wait(graceMs);

  let groupAlive = true;
  try {
    kill(-pid, 0);
  } catch (error) {
    if (error?.code === 'ESRCH') groupAlive = false;
    else throw error;
  }
  if (!groupAlive) return true;

  try {
    kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
  return true;
}

function requireNonEmptyString(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${name} 必须是非空字符串`);
  }
  return value;
}

function optionalNonNegativeInteger(value, name) {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} 必须是非负整数或 null`);
  }
  return value;
}

/** 构造只包含本次渲染相关字段的 JSONL 历史记录。 */
export function buildRenderHistoryEntry({
  timestamp = new Date().toISOString(),
  composition,
  profile,
  concurrency,
  status,
  durationMs,
  availableMemoryMinBytes = null,
  peakMemoryUsedBytes = null,
  watchdogSamples = 0,
  outputPath,
  outputBytes = null,
  sourceHash = null,
  error = null,
} = {}) {
  requireNonEmptyString(timestamp, 'timestamp');
  if (Number.isNaN(Date.parse(timestamp))) throw new TypeError('timestamp 必须是有效时间');
  requireNonEmptyString(composition, 'composition');
  requireNonEmptyString(profile, 'profile');
  if (!Number.isSafeInteger(concurrency) || concurrency <= 0) {
    throw new RangeError('concurrency 必须是正整数');
  }
  if (!RENDER_STATUSES.includes(status)) {
    throw new RangeError(`status 必须是 ${RENDER_STATUSES.join('/')} 之一`);
  }
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    throw new RangeError('durationMs 必须是非负数');
  }
  assertNonNegativeInteger(watchdogSamples, 'watchdogSamples');
  requireNonEmptyString(outputPath, 'outputPath');
  if (outputBytes !== null && outputBytes !== undefined) {
    assertNonNegativeInteger(outputBytes, 'outputBytes');
  }
  if (error !== null && error !== undefined && typeof error !== 'string') {
    throw new TypeError('error 必须是字符串或 null');
  }
  if (sourceHash !== null && sourceHash !== undefined && (typeof sourceHash !== 'string' || !/^[0-9a-f]{64}$/.test(sourceHash))) {
    throw new TypeError('sourceHash 必须是 64 位小写十六进制字符串或 null');
  }

  return {
    timestamp,
    composition,
    profile,
    concurrency,
    status,
    durationMs: Math.round(durationMs),
    availableMemoryMinBytes: optionalNonNegativeInteger(availableMemoryMinBytes, 'availableMemoryMinBytes'),
    peakMemoryUsedBytes: optionalNonNegativeInteger(peakMemoryUsedBytes, 'peakMemoryUsedBytes'),
    watchdogSamples,
    outputPath,
    outputBytes: outputBytes === null || outputBytes === undefined ? null : Math.round(outputBytes),
    sourceHash: sourceHash ?? null,
    error: error ?? null,
  };
}

/** 追加一行渲染历史，目录不存在时自动创建。 */
export function appendRenderHistory(filePath, entry) {
  requireNonEmptyString(filePath, 'filePath');
  const record = buildRenderHistoryEntry(entry);
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
  return record;
}

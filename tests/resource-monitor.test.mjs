import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {
  appendRenderHistory,
  buildRenderHistoryEntry,
  calculateMemoryThresholds,
  createMemoryMonitor,
  DEFAULT_WATCH_INTERVAL_MS,
  GIB,
  MIB,
  parseDarwinMemoryPressure,
  parseMeminfo,
  readMemoryInfo,
  resolveMemoryPolicy,
  resolveWatchIntervalMs,
  terminateProcessGroup,
} from '../scripts/lib/resource-monitor.mjs';

test('thresholds: 按总内存自适应、保留最低安全值并支持环境变量覆盖', () => {
  assert.deepEqual(calculateMemoryThresholds(1 * GIB), {
    softBytes: 300 * MIB,
    hardBytes: 160 * MIB,
  });
  assert.deepEqual(calculateMemoryThresholds(2 * GIB), {
    softBytes: 300 * MIB,
    hardBytes: 160 * MIB,
  });
  assert.deepEqual(calculateMemoryThresholds(32 * GIB), {
    softBytes: 1 * GIB,
    hardBytes: 512 * MIB,
  });

  const custom = resolveMemoryPolicy({
    totalBytes: 2 * GIB,
    env: {
      RENDER_SOFT_MEM_MB: '768',
      RENDER_HARD_MEM_MB: '256',
      RENDER_WATCH_INTERVAL_MS: '250',
    },
  });
  assert.equal(custom.totalBytes, 2 * GIB);
  assert.equal(custom.softBytes, 768 * MIB);
  assert.equal(custom.hardBytes, 256 * MIB);
  assert.equal(custom.intervalMs, 250);
  assert.equal(DEFAULT_WATCH_INTERVAL_MS, 500);
  assert.equal(resolveWatchIntervalMs('125'), 125);

  assert.throws(() => resolveMemoryPolicy({totalBytes: 2 * GIB, env: {RENDER_SOFT_MEM_MB: '0'}}), /RENDER_SOFT_MEM_MB/);
  assert.throws(() => resolveMemoryPolicy({totalBytes: 2 * GIB, env: {RENDER_HARD_MEM_MB: 'abc'}}), /RENDER_HARD_MEM_MB/);
  assert.throws(() => resolveMemoryPolicy({totalBytes: 2 * GIB, env: {RENDER_HARD_MEM_MB: '300', RENDER_SOFT_MEM_MB: '300'}}), /硬阈值必须小于软阈值/);
  assert.throws(() => resolveMemoryPolicy({totalBytes: 2 * GIB, env: {RENDER_WATCH_INTERVAL_MS: '0'}}), /RENDER_WATCH_INTERVAL_MS/);
  assert.throws(() => calculateMemoryThresholds(0), /正数/);
});

test('memory: 解析 Linux MemAvailable 与 macOS memory_pressure，读取失败时安全返回', () => {
  const parsed = parseMeminfo('MemTotal:       2097152 kB\r\nMemFree: 100 kB\r\nMemAvailable:   1048576 kB\r\n');
  assert.deepEqual(parsed, {totalBytes: 2 * GIB, availableBytes: 1 * GIB});
  assert.equal(parseMeminfo('MemTotal: 2097152 kB'), null);

  const ok = readMemoryInfo({
    platform: 'linux',
    filePath: '/tmp/fake-meminfo',
    readFile: () => 'MemTotal: 1048576 kB\nMemAvailable: 524288 kB\n',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.totalBytes, 1 * GIB);
  assert.equal(ok.availableBytes, 512 * MIB);

  assert.deepEqual(parseDarwinMemoryPressure('System-wide memory free percentage: 37%\n', 8 * GIB), {
    totalBytes: 8 * GIB,
    availableBytes: Math.round(8 * GIB * 0.37),
  });
  assert.equal(parseDarwinMemoryPressure('unexpected', 8 * GIB), null);

  let darwinCommand = null;
  const darwin = readMemoryInfo({
    platform: 'darwin',
    totalmem: () => 8 * GIB,
    readCommand: (command, args) => {
      darwinCommand = [command, ...args];
      return 'The system has 8589934592 bytes.\nSystem-wide memory free percentage: 37%\n';
    },
  });
  assert.deepEqual(darwinCommand, ['memory_pressure', '-Q']);
  assert.equal(darwin.ok, true);
  assert.equal(darwin.availableBytes, Math.round(8 * GIB * 0.37));

  const fallback = readMemoryInfo({
    platform: 'win32',
    totalmem: () => 8 * GIB,
    freemem: () => 2 * GIB,
  });
  assert.deepEqual(fallback, {ok: true, totalBytes: 8 * GIB, availableBytes: 2 * GIB});

  const darwinFailed = readMemoryInfo({
    platform: 'darwin',
    totalmem: () => 8 * GIB,
    readCommand: () => {
      throw new Error('memory_pressure unavailable');
    },
  });
  assert.equal(darwinFailed.ok, false);
  assert.match(darwinFailed.reason, /memory_pressure unavailable/);

  let called = false;
  const missing = readMemoryInfo({
    platform: 'linux',
    readFile: () => {
      called = true;
      return '';
    },
  });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /无法解析/);
  assert.equal(called, true);

  const unreadable = readMemoryInfo({
    platform: 'linux',
    readFile: () => {
      throw new Error('permission denied');
    },
  });
  assert.equal(unreadable.ok, false);
  assert.match(unreadable.reason, /permission denied/);
});

test('monitor: 低于软阈值只告警一次，且不触发硬终止', () => {
  let softCalls = 0;
  let hardCalls = 0;
  const warnings = [];
  const monitor = createMemoryMonitor({
    totalBytes: 2 * GIB,
    softBytes: 300 * MIB,
    hardBytes: 160 * MIB,
    readMemory: () => ({ok: true, availableBytes: 200 * MIB}),
    onSoftLimit: () => { softCalls += 1; },
    onHardLimit: () => { hardCalls += 1; },
    logger: {warn: (message) => warnings.push(message)},
  });

  monitor.sample();
  monitor.sample();
  monitor.sample();

  assert.equal(softCalls, 1);
  assert.equal(hardCalls, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /低于软阈值/);
  assert.equal(monitor.snapshot().softWarned, true);
  assert.equal(monitor.snapshot().hardTriggered, false);
});

test('monitor: 低于硬阈值只触发一次终止，且重复采样不会重复终止', () => {
  let hardCalls = 0;
  const warnings = [];
  const monitor = createMemoryMonitor({
    totalBytes: 2 * GIB,
    softBytes: 300 * MIB,
    hardBytes: 160 * MIB,
    readMemory: () => ({ok: true, availableBytes: 100 * MIB}),
    onHardLimit: () => { hardCalls += 1; },
    logger: {warn: (message) => warnings.push(message)},
  });

  monitor.sample();
  monitor.sample();
  monitor.sample();

  assert.equal(hardCalls, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /低于硬阈值/);
  assert.equal(monitor.snapshot().hardTriggered, true);
  assert.equal(monitor.snapshot().samples, 3);
});

test('monitor: 记录最低/最高可用内存、峰值占用和采样数', () => {
  const readings = [700 * MIB, 500 * MIB, 600 * MIB];
  let index = 0;
  const monitor = createMemoryMonitor({
    totalBytes: 2 * GIB,
    softBytes: 300 * MIB,
    hardBytes: 160 * MIB,
    readMemory: () => ({ok: true, availableBytes: readings[index++]}),
    logger: {warn: () => {}},
  });

  for (let i = 0; i < readings.length; i += 1) monitor.sample();
  const snapshot = monitor.snapshot();
  assert.equal(snapshot.samples, 3);
  assert.equal(snapshot.failedSamples, 0);
  assert.equal(snapshot.availableMemoryMinBytes, 500 * MIB);
  assert.equal(snapshot.availableMemoryMaxBytes, 700 * MIB);
  assert.equal(snapshot.peakMemoryUsedBytes, 2 * GIB - 500 * MIB);
});

test('monitor: 固定间隔启动，读取失败只警告一次并安全降级', () => {
  let intervalCallback = null;
  let intervalMs = null;
  let unrefCalled = false;
  let cleared = false;
  const timer = {
    unref() {
      unrefCalled = true;
      return this;
    },
  };
  const monitor = createMemoryMonitor({
    totalBytes: 2 * GIB,
    softBytes: 300 * MIB,
    hardBytes: 160 * MIB,
    intervalMs: 250,
    readMemory: () => ({ok: true, availableBytes: 1 * GIB}),
    logger: {warn: () => {}},
    setIntervalFn: (callback, ms) => {
      intervalCallback = callback;
      intervalMs = ms;
      return timer;
    },
    clearIntervalFn: (value) => {
      assert.equal(value, timer);
      cleared = true;
    },
  });

  monitor.start();
  assert.equal(intervalMs, 250);
  assert.equal(unrefCalled, true);
  assert.equal(monitor.snapshot().samples, 1);
  intervalCallback();
  assert.equal(monitor.snapshot().samples, 2);
  monitor.stop();
  assert.equal(cleared, true);
  assert.equal(monitor.snapshot().running, false);

  let callbackCalls = 0;
  const warnings = [];
  const failing = createMemoryMonitor({
    totalBytes: 2 * GIB,
    softBytes: 300 * MIB,
    hardBytes: 160 * MIB,
    readMemory: () => ({ok: false, reason: '不可用'}),
    onSoftLimit: () => { callbackCalls += 1; },
    onHardLimit: () => { callbackCalls += 1; },
    logger: {warn: (message) => warnings.push(message)},
  });
  failing.sample();
  failing.sample();

  assert.equal(callbackCalls, 0);
  assert.equal(warnings.length, 1);
  assert.equal(failing.snapshot().samples, 0);
  assert.equal(failing.snapshot().failedSamples, 2);
  assert.equal(failing.snapshot().availableMemoryMinBytes, null);
});

test('termination: 只向当前进程组发 SIGTERM，宽限后按需发 SIGKILL', async () => {
  const calls = [];
  let waited = null;
  const terminated = await terminateProcessGroup(43210, {
    platform: 'linux',
    graceMs: 75,
    kill: (pid, signal) => { calls.push([pid, signal]); },
    wait: async (ms) => { waited = ms; },
  });
  assert.equal(terminated, true);
  assert.equal(waited, 75);
  assert.deepEqual(calls, [
    [-43210, 'SIGTERM'],
    [-43210, 0],
    [-43210, 'SIGKILL'],
  ]);
  assert.equal(calls.some(([pid]) => pid === 43210), false);

  const macCalls = [];
  assert.equal(await terminateProcessGroup(77, {
    platform: 'darwin',
    graceMs: 5,
    kill: (pid, signal) => { macCalls.push([pid, signal]); },
    wait: async () => {},
  }), true);
  assert.deepEqual(macCalls, [[-77, 'SIGTERM'], [-77, 0], [-77, 'SIGKILL']]);

  const ignored = [];
  assert.equal(await terminateProcessGroup(77, {
    platform: 'win32',
    kill: (pid, signal) => { ignored.push([pid, signal]); },
    wait: async () => {},
  }), false);
  assert.deepEqual(ignored, []);
});

test('history: 构造固定字段并追加 JSONL，不混入无关环境信息', () => {
  const entry = buildRenderHistoryEntry({
    timestamp: '2026-12-19T01:02:03.000Z',
    composition: 'sample-cinematic',
    profile: 'delivery',
    concurrency: 1,
    status: 'success',
    durationMs: 1234.6,
    availableMemoryMinBytes: 420 * MIB,
    peakMemoryUsedBytes: 1628 * MIB,
    watchdogSamples: 25,
    outputPath: 'out/sample-cinematic-final.mp4',
    outputBytes: 123456,
    sourceHash: 'a'.repeat(64),
    error: null,
  });
  assert.deepEqual(entry, {
    timestamp: '2026-12-19T01:02:03.000Z',
    composition: 'sample-cinematic',
    profile: 'delivery',
    concurrency: 1,
    status: 'success',
    durationMs: 1235,
    availableMemoryMinBytes: 420 * MIB,
    peakMemoryUsedBytes: 1628 * MIB,
    watchdogSamples: 25,
    outputPath: 'out/sample-cinematic-final.mp4',
    outputBytes: 123456,
    sourceHash: 'a'.repeat(64),
    error: null,
  });
  assert.deepEqual(Object.keys(entry), [
    'timestamp',
    'composition',
    'profile',
    'concurrency',
    'status',
    'durationMs',
    'availableMemoryMinBytes',
    'peakMemoryUsedBytes',
    'watchdogSamples',
    'outputPath',
    'outputBytes',
    'sourceHash',
    'error',
  ]);
  assert.throws(() => buildRenderHistoryEntry({...entry, status: 'other'}), /status/);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-studio-history-'));
  try {
    const historyPath = path.join(tempDir, 'nested', 'render-history.jsonl');
    appendRenderHistory(historyPath, entry);
    appendRenderHistory(historyPath, {
      ...entry,
      timestamp: '2026-12-19T01:03:03.000Z',
      status: 'failed',
      outputBytes: null,
      error: 'render failed',
    });
    const lines = fs.readFileSync(historyPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.deepEqual(JSON.parse(lines[0]), entry);
    assert.equal(JSON.parse(lines[1]).status, 'failed');
    assert.equal(JSON.parse(lines[1]).error, 'render failed');
  } finally {
    fs.rmSync(tempDir, {recursive: true, force: true});
  }
});

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
  if (process.platform !== 'linux') return true;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return !/\)\s+Z\s/.test(stat);
  } catch {
    return false;
  }
}

test('termination smoke: 硬终止能杀掉当前 detached 进程组且不影响测试父进程', {
  skip: !['linux', 'darwin'].includes(process.platform),
}, async () => {
  const childCode = "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)";
  const leaderCode = [
    "const {spawn}=require('node:child_process');",
    "process.on('SIGTERM',()=>{});",
    `const child=spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'ignore'});`,
    'process.stdout.write(String(child.pid));',
    'setInterval(()=>{},1000);',
  ].join('');
  const leader = spawn(process.execPath, ['-e', leaderCode], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let childPid = null;
  try {
    childPid = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('等待子进程 PID 超时')), 2000);
      leader.stdout.setEncoding('utf8');
      leader.stdout.on('data', (chunk) => {
        output += chunk;
        if (/^\d+$/.test(output.trim())) {
          clearTimeout(timer);
          resolve(Number(output.trim()));
        }
      });
      leader.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    assert.equal(Number.isSafeInteger(childPid), true);

    const leaderExit = once(leader, 'exit');
    await terminateProcessGroup(leader.pid, {graceMs: 100});
    await leaderExit;
    assert.equal(processIsAlive(process.pid), true);

    const deadline = Date.now() + 1500;
    while (processIsAlive(childPid) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(processIsAlive(childPid), false);
  } finally {
    if (leader.exitCode === null && leader.signalCode === null) {
      try { process.kill(-leader.pid, 'SIGKILL'); } catch {}
    }
    if (Number.isSafeInteger(childPid)) {
      try { process.kill(childPid, 'SIGKILL'); } catch {}
    }
  }
});

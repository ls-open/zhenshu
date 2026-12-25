#!/usr/bin/env node
// 一键渲染：预检 → 空间检查 → remotion render → 响度归一 → out/<中文名>.mp4。
// 用法: node scripts/render.mjs <composition-id> [out.mp4] [--profile=draft|delivery|quality] [--concurrency=N|auto，默认auto] [--gl=angle|swangle|egl|angle-egl|swiftshader|vulkan] [--browser-executable=/path/to/chrome] [--no-master] [--hq]
// 内存监控默认按总内存自适应；可用 RENDER_SOFT_MEM_MB / RENDER_HARD_MEM_MB / RENDER_WATCH_INTERVAL_MS 覆盖。
// 仅当 Remotion 明确报告根组件加载超时时，统一清理 production Webpack 缓存并重试一次。
// 每次渲染结果追加到 out/render-history.jsonl。
// 项目输出名来自 videos/<slug>/project.json。
// 例: node scripts/render.mjs <composition-id>
import fs from 'node:fs';
import {constants as osConstants} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {parseArgs, ROOT} from './lib/cli.mjs';
import {
  evaluateDiskSpace,
  getSystemResources,
  GIB,
  renderProfileToArgs,
  resolveConcurrency,
  resolveRenderProfile,
} from './lib/render-profile.mjs';
import {releaseRenderSlots, reserveRenderSlots} from './lib/render-scheduler.mjs';
import {
  appendRenderHistory,
  buildRenderHistoryEntry,
  createMemoryMonitor,
  DEFAULT_KILL_GRACE_MS,
  formatMemoryBytes,
  readMemoryInfo,
  resolveMemoryPolicy,
  terminateProcessGroup,
} from './lib/resource-monitor.mjs';
import {discoverWorkspaceProjects, findProjectForComposition, resolveProjectEntryPath, resolveRenderTargets} from './lib/project-meta.mjs';
import {fingerprintProjectInputs} from './lib/project-status.mjs';
import {
  captureChildOutput,
  clearRemotionBundleCache,
  resolveRemotionCli,
  runWithRootTimeoutRecovery,
} from './lib/remotion-runner.mjs';

const USAGE = '用法: node scripts/render.mjs <composition-id> [out.mp4] [--profile=draft|delivery|quality] [--concurrency=N|auto，默认auto] [--gl=angle|swangle|egl|angle-egl|swiftshader|vulkan] [--browser-executable=/path/to/chrome] [--no-master] [--hq]';
const VALID_GL_RENDERERS = new Set(['angle', 'swangle', 'egl', 'angle-egl', 'swiftshader', 'vulkan']);

let args;
try {
  args = parseArgs(process.argv.slice(2), ['profile', 'concurrency', 'gl', 'browser-executable'], ['no-master', 'hq']);
} catch (e) {
  console.error(`${e.message}\n${USAGE}`);
  process.exit(1);
}
const id = args.positional[0];
if (!id) {
  console.error(USAGE);
  process.exit(1);
}
if (args.values.gl !== undefined && !VALID_GL_RENDERERS.has(args.values.gl)) {
  console.error(`未知 OpenGL 渲染器: ${args.values.gl}\n${USAGE}`);
  process.exit(1);
}

let profile;
let concurrency = 1;
const requestedConcurrency = args.values.concurrency;
const autoConcurrency = requestedConcurrency === undefined || String(requestedConcurrency).toLowerCase() === 'auto';
try {
  profile = resolveRenderProfile({profile: args.values.profile, hq: !!args.flags.hq});
  if (!autoConcurrency) concurrency = resolveConcurrency(requestedConcurrency, getSystemResources());
} catch (e) {
  console.error(`${e.message}\n${USAGE}`);
  process.exit(1);
}

// 初始化内存策略。平台不支持、/proc 读取失败或环境变量非法时只警告并继续渲染。
let memoryPolicy = null;
const initialMemory = readMemoryInfo();
if (!initialMemory.ok) {
  console.warn(`警告: 无法读取系统内存信息（${initialMemory.reason}），跳过内存监控继续渲染`);
} else {
  try {
    memoryPolicy = resolveMemoryPolicy({totalBytes: initialMemory.totalBytes, env: process.env});
  } catch (e) {
    console.warn(`警告: 内存监控配置无效（${e.message}），跳过内存监控继续渲染`);
  }
}

// 成片输出名由项目目录的 project.json 声明。成功渲染直接替换同名文件。
const workspaceProjects = discoverWorkspaceProjects(ROOT);
if (workspaceProjects.errors.length) {
  console.error(`项目元数据错误:\n${workspaceProjects.errors.map((error) => `  - ${error}`).join('\n')}`);
  process.exit(1);
}
const compositionProject = findProjectForComposition(workspaceProjects.projects, id);
const explicit = args.positional[1];
const noMaster = !!args.flags['no-master'];
const {raw, final, plannedOutput} = resolveRenderTargets({
  root: ROOT,
  compositionId: id,
  explicitPath: explicit,
  project: compositionProject,
  noMaster,
  profileName: profile.profile,
});
const entryPath = resolveProjectEntryPath(ROOT, compositionProject);
const entryRelative = path.relative(ROOT, entryPath).split(path.sep).join('/');
const historyPath = path.join(ROOT, 'out', 'render-history.jsonl');
const sourceHash = compositionProject ? fingerprintProjectInputs(ROOT, compositionProject).hash : null;
const startedAt = Date.now();
let runStatus = 'failed';
let runError = null;
let renderMonitorSnapshot = null;
let renderReservation = null;
const formatGiB = (bytes) => `${(bytes / GIB).toFixed(2)} GiB`;

function exitCodeFromSignal(signal) {
  const signalNumber = signal ? osConstants.signals?.[signal] : null;
  return Number.isInteger(signalNumber) ? 128 + signalNumber : 1;
}

function processExitCode({code, signal}) {
  if (Number.isInteger(code) && code !== 0) return code;
  if (signal) return exitCodeFromSignal(signal);
  return 1;
}

function spawnAndWait(cmd, argv, options = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, argv, {cwd: ROOT, stdio: 'inherit', ...options});
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      resolve({code, signal});
    });
  });
}

async function runCommand(cmd, argv) {
  let result;
  try {
    result = await spawnAndWait(cmd, argv);
  } catch (error) {
    const wrapped = new Error(error.message);
    wrapped.exitCode = 1;
    throw wrapped;
  }
  if (result.code !== 0) {
    const exitCode = processExitCode(result);
    const detail = result.signal ? `信号 ${result.signal}` : `退出码 ${result.code ?? 'unknown'}`;
    const error = new Error(`${path.basename(cmd)} ${detail}`);
    error.exitCode = exitCode;
    throw error;
  }
}

function runWatchedRemotion(cmd, argv, policy) {
  return new Promise((resolve, reject) => {
    const detached = process.platform !== 'win32';
    let child;
    let captured;
    try {
      child = spawn(cmd, argv, {cwd: ROOT, stdio: ['inherit', 'pipe', 'pipe'], detached});
      captured = captureChildOutput(child);
    } catch (error) {
      error.exitCode = 1;
      reject(error);
      return;
    }

    let settled = false;
    let monitor = null;
    let killPromise = null;
    let watchdogKillRequested = false;
    let interruptedSignal = null;

    const startGroupKill = () => {
      if (killPromise) return;
      if (!detached || !Number.isSafeInteger(child.pid) || child.pid <= 0) return;
      killPromise = terminateProcessGroup(child.pid, {
        platform: process.platform,
        graceMs: DEFAULT_KILL_GRACE_MS,
      }).catch((error) => {
        console.warn(`警告: 终止 Remotion 进程组失败（${error.message}），等待进程自行退出`);
        return false;
      });
    };

    const requestWatchdogKill = () => {
      if (watchdogKillRequested || interruptedSignal) return;
      if (!detached) {
        console.warn('警告: 当前平台无法隔离并终止 Remotion 进程组，内存低于硬阈值时继续渲染');
        return;
      }
      watchdogKillRequested = true;
      startGroupKill();
    };

    const forwardSignal = (signal) => {
      if (settled || interruptedSignal) return;
      interruptedSignal = signal;
      console.warn(`警告: 收到 ${signal}，正在终止当前 Remotion 进程组`);
      startGroupKill();
    };
    const onSigint = () => forwardSignal('SIGINT');
    const onSigterm = () => forwardSignal('SIGTERM');
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
    const removeSignalHandlers = () => {
      process.removeListener('SIGINT', onSigint);
      process.removeListener('SIGTERM', onSigterm);
    };

    child.once('spawn', () => {
      if (!policy) return;
      try {
        monitor = createMemoryMonitor({
          totalBytes: policy.totalBytes,
          softBytes: policy.softBytes,
          hardBytes: policy.hardBytes,
          intervalMs: policy.intervalMs,
          readMemory: () => readMemoryInfo(),
          onHardLimit: requestWatchdogKill,
          logger: console,
        });
        monitor.start();
      } catch (error) {
        monitor = null;
        console.warn(`警告: 启动内存监控失败（${error.message}），继续渲染`);
      }
    });

    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      removeSignalHandlers();
      monitor?.stop();
      const wrapped = new Error(error.message);
      wrapped.exitCode = 1;
      reject(wrapped);
    });

    child.once('close', async (code, signal) => {
      if (settled) return;
      settled = true;
      removeSignalHandlers();
      if (monitor) monitor.stop();
      if (killPromise) await killPromise;
      resolve({
        code,
        signal,
        output: captured.text(),
        killedByWatchdog: watchdogKillRequested,
        interruptedSignal,
        watchdog: monitor?.snapshot() ?? null,
      });
    });
  });
}

function printResourceSummary() {
  const labels = {success: '成功', failed: '失败', killed: '已终止'};
  const durationMs = Math.max(0, Date.now() - startedAt);
  const parts = [`耗时 ${(durationMs / 1000).toFixed(1)}s`];
  if (memoryPolicy) {
    const samples = renderMonitorSnapshot?.samples ?? 0;
    parts.push(`最低可用内存 ${samples > 0 ? formatMemoryBytes(renderMonitorSnapshot.availableMemoryMinBytes) : '未采样'}`);
    if (samples > 0) {
      parts.push(`峰值占用 ${formatMemoryBytes(renderMonitorSnapshot.peakMemoryUsedBytes)}`);
    }
    parts.push(`soft ${formatMemoryBytes(memoryPolicy.softBytes)} / hard ${formatMemoryBytes(memoryPolicy.hardBytes)}`);
    parts.push(`采样 ${samples} 次`);
  } else {
    parts.push('内存监控不可用');
  }
  console.log(`渲染资源摘要（${labels[runStatus]}）: ${parts.join(' | ')}`);
}

let stageDir = null;
try {
  // 1) 预检：优先用 project.json 定位项目目录，未登记时再按 videos/ 目录名前缀回退。
  const videosDir = path.join(ROOT, 'videos');
  const fallbackSlug = fs.existsSync(videosDir)
    ? (fs.existsSync(path.join(videosDir, id))
        ? id
        : fs.readdirSync(videosDir).filter((d) => id.startsWith(`${d}-`)).sort((a, b) => b.length - a.length)[0])
    : null;
  const slug = compositionProject?.dirName ?? fallbackSlug;
  const projectDir = compositionProject?.dirPath ?? (slug ? path.join(videosDir, slug) : null);
  if (projectDir) {
    const checkArgs = [path.join(ROOT, 'scripts', 'check.mjs'), compositionProject?.dirName ?? slug];
    if (fs.existsSync(path.join(projectDir, 'script.json'))) checkArgs.push('--require-audio');
    await runCommand(process.execPath, checkArgs);
  } else if (!projectDir) {
    console.log(`（${id} 没有对应的 videos/<slug>，跳过单集预检）`);
  }

  const outputDir = path.dirname(final);
  fs.mkdirSync(outputDir, {recursive: true});

  // 2) 渲染前检查输出目录所在磁盘；平台无法读取 statfs 时只警告，不误拦截。
  let diskCheck = null;
  try {
    const stats = fs.statfsSync(outputDir);
    const blockSize = Number(stats.bsize);
    const availableBlocks = Number(stats.bavail);
    if (!Number.isFinite(blockSize) || blockSize <= 0 || !Number.isFinite(availableBlocks) || availableBlocks < 0) {
      throw new Error('statfs 返回的数据无效');
    }
    diskCheck = evaluateDiskSpace({
      availableBytes: blockSize * availableBlocks,
      requiredBytes: profile.diskRequiredBytes,
    });
  } catch (e) {
    console.warn(`警告: 无法判断输出目录剩余空间（${e.message}），跳过磁盘保护继续渲染`);
  }
  if (diskCheck && !diskCheck.ok) {
    throw new Error(
      `输出目录磁盘空间不足: 可用 ${formatGiB(diskCheck.availableBytes)}，` +
      `至少需要 ${formatGiB(diskCheck.requiredWithReserveBytes)}` +
      `（渲染最低预留 ${formatGiB(diskCheck.requiredBytes)} + 安全余量 ${formatGiB(diskCheck.reserveBytes)}）`,
    );
  }
  if (diskCheck) {
    console.log(`磁盘检查通过: 可用 ${formatGiB(diskCheck.availableBytes)}，预留 ${formatGiB(diskCheck.requiredWithReserveBytes)}`);
  }

  // 同一台机器、同一用户的渲染进程共享并发槽位；不同仓库与工作树也会互相避让。
  renderReservation = await reserveRenderSlots({
    composition: id,
    requested: autoConcurrency ? 'auto' : concurrency,
    onWait: ({capacity, occupied}) => {
      console.log(`并发调度: 机器容量 ${capacity}，已有 ${occupied} 个槽位在用，等待其它渲染释放...`);
    },
  });
  concurrency = renderReservation.slots;

  // 3) 渲染：完整成片先在目标目录的隐藏暂存区渲染和归一；全部成功后才替换现有成片。
  stageDir = noMaster ? null : fs.mkdtempSync(path.join(outputDir, '.render-'));
  // 暂存文件名必须与最终成片名隔离，slug 与 title 相同时也可能同名。
  const renderTarget = stageDir ? path.join(stageDir, 'render-' + path.basename(id) + '.mp4') : raw;
  const masterTarget = stageDir ? path.join(stageDir, 'master-' + path.basename(final)) : raw;
  const remotionCli = resolveRemotionCli(ROOT);
  console.log(`渲染档位: ${profile.profile} | 并发: ${concurrency}${autoConcurrency ? ' (adaptive)' : ' (explicit)'}`);
  console.log(`并发调度: 获得 ${concurrency}/${renderReservation.capacity} 个槽位，此前已占用 ${renderReservation.occupiedBefore} 个`);
  if (args.values.gl) console.log(`OpenGL 渲染器: ${args.values.gl}`);

  const remotionArgv = [
    remotionCli,
    'render',
    entryRelative,
    id,
    renderTarget,
    `--concurrency=${concurrency}`,
    '--log=error',
    ...(args.values.gl ? [`--gl=${args.values.gl}`] : []),
    ...(args.values['browser-executable'] ? [`--browser-executable=${args.values['browser-executable']}`] : []),
    ...renderProfileToArgs(profile),
  ];
  try {
    await runWithRootTimeoutRecovery(async (attempt) => {
      if (attempt > 1 && stageDir) {
        fs.rmSync(stageDir, {recursive: true, force: true});
        fs.mkdirSync(stageDir, {recursive: true});
      }
      const result = await runWatchedRemotion(process.execPath, remotionArgv, memoryPolicy);
      renderMonitorSnapshot = result.watchdog;
      return result;
    }, {
      clearCache: () => clearRemotionBundleCache(ROOT),
      onRecover: () => {
        console.warn('警告: 检测到 Remotion 根组件加载超时，已清理 production Webpack 缓存并重试一次');
      },
    });
  } catch (error) {
    const result = error?.result;
    if (result?.watchdog) renderMonitorSnapshot = result.watchdog;
    if (error?.recoveryReason === 'cache-clear-failed') throw error;
    if (result?.killedByWatchdog) {
      const minMemory = renderMonitorSnapshot?.availableMemoryMinBytes ?? null;
      const killed = new Error(
        `Remotion 渲染因可用内存低于硬阈值被终止` +
        `（最低可用 ${formatMemoryBytes(minMemory)}，硬阈值 ${formatMemoryBytes(memoryPolicy.hardBytes)}）`,
      );
      killed.exitCode = processExitCode(result);
      killed.renderStatus = 'killed';
      throw killed;
    }
    if (result?.interruptedSignal) {
      const interrupted = new Error(`收到 ${result.interruptedSignal}，已终止 Remotion 渲染进程组`);
      interrupted.exitCode = exitCodeFromSignal(result.interruptedSignal);
      throw interrupted;
    }
    if (result && (result.signal || result.code !== 0)) {
      const detail = result.signal ? `信号 ${result.signal}` : `退出码 ${result.code ?? 'unknown'}`;
      let recovery = '';
      if (error?.recoveryReason === 'root-timeout-after-retry') recovery = '（清理 production Webpack 缓存并重试一次后仍发生根组件加载超时）';
      else if (error?.recoveryReason === 'cache-missing') recovery = '（根组件加载超时，但没有可清理的 production Webpack 缓存）';
      const failed = new Error(`remotion ${detail}${recovery}`);
      failed.exitCode = processExitCode(result);
      throw failed;
    }
    throw error;
  }

  // 4) 响度归一
  if (noMaster) {
    console.log(`完成（未归一）: ${path.relative(ROOT, raw)}`);
  } else {
    await runCommand(process.execPath, [path.join(ROOT, 'scripts', 'master.mjs'), renderTarget, masterTarget]);
    // 视频可由源码与音频重新生成，不保留渲染归档；POSIX 下 rename 会直接原子替换旧文件。
    try {
      fs.renameSync(masterTarget, final);
    } catch (e) {
      if (e?.code !== 'EEXIST' && e?.code !== 'EPERM' && e?.code !== 'EACCES') throw e;
      fs.rmSync(final, {force: true});
      fs.renameSync(masterTarget, final);
    }
    console.log(`完成: ${path.relative(ROOT, final)}`);
  }
  runStatus = 'success';
} catch (e) {
  runStatus = e?.renderStatus === 'killed' ? 'killed' : 'failed';
  runError = e?.message ?? String(e);
  console.error(runStatus === 'killed' ? `渲染已终止: ${runError}` : `渲染失败: ${runError}`);
  process.exitCode = Number.isInteger(e?.exitCode) && e.exitCode !== 0 ? e.exitCode : 1;
} finally {
  if (renderReservation) {
    try {
      await releaseRenderSlots({id: renderReservation.id});
    } catch (e) {
      console.warn(`警告: 释放渲染并发槽位失败（${e.message}）`);
    }
    renderReservation = null;
  }
  if (stageDir) {
    try {
      fs.rmSync(stageDir, {recursive: true, force: true});
    } catch (e) {
      console.warn(`警告: 清理暂存目录失败（${path.relative(ROOT, stageDir)}）: ${e.message}`);
    }
  }

  const durationMs = Math.max(0, Date.now() - startedAt);
  let outputBytes = null;
  if (runStatus === 'success') {
    try {
      outputBytes = fs.statSync(plannedOutput).size;
    } catch (e) {
      console.warn(`警告: 无法读取成片大小（${e.message}）`);
    }
  }
  try {
    const entry = buildRenderHistoryEntry({
      timestamp: new Date().toISOString(),
      composition: id,
      profile: profile.profile,
      concurrency,
      status: runStatus,
      durationMs,
      availableMemoryMinBytes: renderMonitorSnapshot?.availableMemoryMinBytes ?? null,
      peakMemoryUsedBytes: renderMonitorSnapshot?.peakMemoryUsedBytes ?? null,
      watchdogSamples: renderMonitorSnapshot?.samples ?? 0,
      outputPath: path.relative(ROOT, plannedOutput),
      outputBytes,
      sourceHash,
      error: runError,
    });
    appendRenderHistory(historyPath, entry);
  } catch (e) {
    console.warn(`警告: 写入渲染历史失败（${e.message}）`);
  }

  printResourceSummary();
}

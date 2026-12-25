import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';

const OUTPUT_TAIL_BYTES = 128 * 1024;
const ANSI_ESCAPE = /[\u001b\u009b][[\\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

/** 统一解析项目内的 Remotion CLI，供渲染、审片和 Studio 共用。 */
export function resolveRemotionCli(root) {
  const cli = path.join(path.resolve(root), 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
  if (!fs.existsSync(cli)) throw new Error(`找不到 Remotion CLI: ${cli}。请先运行 npm ci`);
  return cli;
}

/** 把子进程 stdout/stderr 继续传给当前终端，同时只保留尾部用于识别可恢复错误。 */
export function captureChildOutput(child, {stdout = process.stdout, stderr = process.stderr, maxBytes = OUTPUT_TAIL_BYTES} = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('maxBytes 必须是非负整数');
  let chunks = [];
  let size = 0;

  const appendTail = (chunk) => {
    if (maxBytes === 0) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    if (buffer.length >= maxBytes) {
      chunks = [buffer.subarray(buffer.length - maxBytes)];
      size = maxBytes;
      return;
    }
    chunks.push(buffer);
    size += buffer.length;
    while (size > maxBytes) {
      const overflow = size - maxBytes;
      const first = chunks[0];
      if (first.length <= overflow) {
        chunks.shift();
        size -= first.length;
      } else {
        chunks[0] = first.subarray(overflow);
        size -= overflow;
      }
    }
  };

  const forward = (target, chunk) => {
    appendTail(chunk);
    if (target && typeof target.write === 'function') target.write(chunk);
  };
  child.stdout?.on('data', (chunk) => forward(stdout, chunk));
  child.stderr?.on('data', (chunk) => forward(stderr, chunk));
  return {text: () => Buffer.concat(chunks).toString('utf8')};
}

/** 只识别 Remotion 根组件等待超时，不把普通脚本、浏览器或资源错误当作可恢复故障。 */
export function isRootComponentTimeout(output) {
  const text = String(output ?? '').replace(ANSI_ESCAPE, '').toLowerCase();
  const marker = 'waiting for root component to load';
  let offset = text.indexOf(marker);
  while (offset !== -1) {
    const nearby = text.slice(offset, offset + marker.length + 700);
    if (/timeout|not cleared after\s+\d+\s*ms/.test(nearby)) return true;
    offset = text.indexOf(marker, offset + marker.length);
  }
  return false;
}

/** 清理 Remotion 自己的 production Webpack 缓存。只影响可重建的打包缓存。 */
export async function clearRemotionBundleCache(root, {bundler} = {}) {
  const resolvedRoot = path.resolve(root);
  let api = bundler;
  if (!api) {
    const requireFromRoot = createRequire(path.join(resolvedRoot, 'package.json'));
    api = requireFromRoot('@remotion/bundler');
  }
  const clearCache = api?.BundlerInternals?.clearCache;
  if (typeof clearCache !== 'function') throw new TypeError('当前 @remotion/bundler 不提供 BundlerInternals.clearCache');
  try {
    await clearCache(resolvedRoot, 'production');
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function isInterrupted({error, result}) {
  const attached = error?.result;
  return Boolean(
    error?.name === 'AbortError' ||
    error?.signal ||
    result?.signal ||
    result?.interruptedSignal ||
    result?.killedByWatchdog ||
    attached?.signal ||
    attached?.interruptedSignal ||
    attached?.killedByWatchdog,
  );
}

function isFailedResult(result) {
  if (result instanceof Error) return true;
  if (!result || typeof result !== 'object') return false;
  return Boolean(
    result.signal ||
    result.interruptedSignal ||
    result.killedByWatchdog ||
    ('code' in result && result.code !== 0),
  );
}

function failureOutput({error, result}) {
  if (typeof error?.output === 'string') return error.output;
  if (typeof error?.result?.output === 'string') return error.result.output;
  if (typeof result?.output === 'string') return result.output;
  return error?.message ?? '';
}

function recoveryMessage(reason) {
  if (reason === 'root-timeout-after-retry') return '；清理 production Webpack 缓存并重试一次后仍发生根组件加载超时';
  if (reason === 'cache-missing') return '；根组件加载超时，但没有可清理的 production Webpack 缓存';
  return '';
}

function normalizeFailure({error, result, attempt, reason}) {
  const actual = error ?? result;
  if (actual instanceof Error) {
    if (!actual.output) actual.output = failureOutput({error, result});
    if (!actual.result && result) actual.result = result;
    actual.attempts = attempt;
    actual.recoveryReason = reason;
    return actual;
  }
  const detail = result?.signal ? `信号 ${result.signal}` : `退出码 ${result?.code ?? '未知'}`;
  const normalized = new Error(`Remotion 执行失败（${detail}）${recoveryMessage(reason)}`);
  normalized.output = failureOutput({error, result});
  if (result) normalized.result = result;
  normalized.attempts = attempt;
  normalized.recoveryReason = reason;
  return normalized;
}

/**
 * Remotion 冷启动偶发把旧打包缓存带进根组件加载。只有精确命中该超时且进程未被中断时，
 * 才清理可重建的 production Webpack 缓存并重试一次。失败一律抛错，成功才返回运行结果。
 */
export async function runWithRootTimeoutRecovery(run, {
  clearCache,
  onRecover = () => {},
  maxAttempts = 2,
} = {}) {
  if (typeof run !== 'function') throw new TypeError('run 必须是函数');
  if (typeof clearCache !== 'function') throw new TypeError('clearCache 必须是函数');
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new RangeError('maxAttempts 必须是正整数');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let result;
    let error = null;
    try {
      result = await run(attempt);
    } catch (caught) {
      error = caught instanceof Error ? caught : new Error(String(caught));
    }
    if (!error && !isFailedResult(result)) return result;

    const output = failureOutput({error, result});
    const timeout = isRootComponentTimeout(output) && !isInterrupted({error, result});
    if (!timeout || attempt >= maxAttempts) {
      const reason = timeout && attempt > 1 ? 'root-timeout-after-retry' : 'not-recoverable';
      throw normalizeFailure({error, result, attempt, reason});
    }

    let cleared;
    try {
      cleared = await clearCache({attempt, output, result, error});
    } catch (cacheError) {
      const failure = new Error(`Remotion 根组件加载超时后清理 production Webpack 缓存失败: ${cacheError.message}`, {cause: cacheError});
      failure.output = output;
      if (result) failure.result = result;
      failure.attempts = attempt;
      failure.recoveryReason = 'cache-clear-failed';
      throw failure;
    }
    if (cleared === false) {
      throw normalizeFailure({error, result, attempt, reason: 'cache-missing'});
    }
    await onRecover({attempt, output, result, error});
  }
  throw new Error('Remotion 根组件超时恢复流程异常结束');
}

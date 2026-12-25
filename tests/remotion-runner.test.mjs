import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  captureChildOutput,
  clearRemotionBundleCache,
  isRootComponentTimeout,
  resolveRemotionCli,
  runWithRootTimeoutRecovery,
} from '../scripts/lib/remotion-runner.mjs';

const TIMEOUT_OUTPUT = [
  'A delayRender() "Waiting for root component to load - See',
  'https://remotion.dev/docs/troubleshooting/loading-root-component if you experience a timeout"',
  'was called but not cleared after 28000ms.',
].join('\n');

test('Remotion CLI 从项目根目录统一解析，缺失时给出 npm ci 提示', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhenshu-runner-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const cli = path.join(root, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
  fs.mkdirSync(path.dirname(cli), {recursive: true});
  fs.writeFileSync(cli, '// cli');
  assert.equal(resolveRemotionCli(root), cli);
  fs.rmSync(cli);
  assert.throws(() => resolveRemotionCli(root), /npm ci/);
});

test('子进程输出继续转发，错误识别只保留有界尾部', () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const stdout = [];
  const stderr = [];
  const captured = captureChildOutput(child, {
    maxBytes: 64,
    stdout: {write: (chunk) => stdout.push(Buffer.from(chunk).toString())},
    stderr: {write: (chunk) => stderr.push(Buffer.from(chunk).toString())},
  });
  child.stdout.emit('data', Buffer.from('normal stdout\n'));
  child.stderr.emit('data', Buffer.from(`${'x'.repeat(200)}${TIMEOUT_OUTPUT}`));
  assert.deepEqual(stdout, ['normal stdout\n']);
  assert.equal(stderr.length, 1);
  assert.ok(captured.text().length <= 64);
  assert.match(captured.text(), /timeout/i);
});

test('根组件超时识别精确匹配 Remotion 跨行报错，不匹配普通渲染错误', () => {
  assert.equal(isRootComponentTimeout(`prefix\n${TIMEOUT_OUTPUT}\nsuffix`), true);
  assert.equal(isRootComponentTimeout('Error: Cannot find module ./scene'), false);
  assert.equal(isRootComponentTimeout('Waiting for fonts to load before timeout'), false);
});

test('缓存清理使用项目依赖并只接受 production 缓存', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhenshu-cache-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const calls = [];
  const cleared = await clearRemotionBundleCache(root, {
    bundler: {
      BundlerInternals: {
        clearCache: async (...args) => {
          calls.push(args);
        },
      },
    },
  });
  assert.equal(cleared, true);
  assert.deepEqual(calls, [[root, 'production']]);

  const missing = await clearRemotionBundleCache(root, {
    bundler: {
      BundlerInternals: {
        clearCache: async () => {
          const error = new Error('missing');
          error.code = 'ENOENT';
          throw error;
        },
      },
    },
  });
  assert.equal(missing, false);
  await assert.rejects(
    clearRemotionBundleCache(root, {
      bundler: {
        BundlerInternals: {
          clearCache: async () => {
            throw new Error('permission denied');
          },
        },
      },
    }),
    /permission denied/,
  );
});

test('根组件超时只清一次 production 缓存并重试一次', async () => {
  const attempts = [];
  const cleared = [];
  const recovered = [];
  const result = await runWithRootTimeoutRecovery(async (attempt) => {
    attempts.push(attempt);
    if (attempt === 1) return {code: 1, signal: null, output: TIMEOUT_OUTPUT};
    return {code: 0, signal: null, output: 'done'};
  }, {
    clearCache: async (context) => {
      cleared.push(context.attempt);
      return true;
    },
    onRecover: (context) => recovered.push(context.attempt),
  });
  assert.deepEqual(attempts, [1, 2]);
  assert.deepEqual(cleared, [1]);
  assert.deepEqual(recovered, [1]);
  assert.deepEqual(result, {code: 0, signal: null, output: 'done'});
});

test('普通错误、资源失败和人工中断都不触发重试', async () => {
  for (const failure of [
    {code: 1, signal: null, output: 'Cannot find module ./scene'},
    {code: 1, signal: null, output: 'Failed to load resource: network reset after timeout'},
  ]) {
    let runs = 0;
    let clears = 0;
    await assert.rejects(
      runWithRootTimeoutRecovery(async () => {
        runs++;
        return failure;
      }, {
        clearCache: async () => {
          clears++;
          return true;
        },
      }),
      /Remotion 执行失败/,
    );
    assert.equal(runs, 1);
    assert.equal(clears, 0);
  }

  let interruptedRuns = 0;
  await assert.rejects(
    runWithRootTimeoutRecovery(async () => {
      interruptedRuns++;
      return {code: null, signal: 'SIGINT', interruptedSignal: 'SIGINT', output: TIMEOUT_OUTPUT};
    }, {clearCache: async () => true}),
    /信号 SIGINT/,
  );
  assert.equal(interruptedRuns, 1);
});

test('第二次仍超时时明确失败，最多执行两次', async () => {
  let runs = 0;
  let clears = 0;
  await assert.rejects(
    runWithRootTimeoutRecovery(async () => {
      runs++;
      return {code: 1, signal: null, output: TIMEOUT_OUTPUT};
    }, {
      clearCache: async () => {
        clears++;
        return true;
      },
    }),
    (error) => {
      assert.match(error.message, /重试一次后仍发生根组件加载超时/);
      assert.equal(error.attempts, 2);
      assert.equal(error.recoveryReason, 'root-timeout-after-retry');
      assert.match(error.output, /Waiting for root component/);
      return true;
    },
  );
  assert.equal(runs, 2);
  assert.equal(clears, 1);
});

test('没有缓存或清理失败时保留失败语义，不把失败结果当成功', async () => {
  let missingRuns = 0;
  await assert.rejects(
    runWithRootTimeoutRecovery(async () => {
      missingRuns++;
      return {code: 1, signal: null, output: TIMEOUT_OUTPUT};
    }, {clearCache: async () => false}),
    /没有可清理的 production Webpack 缓存/,
  );
  assert.equal(missingRuns, 1);

  await assert.rejects(
    runWithRootTimeoutRecovery(async () => ({code: 1, signal: null, output: TIMEOUT_OUTPUT}), {
      clearCache: async () => {
        throw new Error('disk is read-only');
      },
    }),
    (error) => {
      assert.match(error.message, /清理 production Webpack 缓存失败.*disk is read-only/);
      assert.equal(error.recoveryReason, 'cache-clear-failed');
      return true;
    },
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {extname, resolve as resolvePath} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import esbuild from 'esbuild';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && extname(specifier) === '' && context.parentURL?.startsWith('file:')) {
      const base = fileURLToPath(new URL(specifier, context.parentURL));
      for (const candidate of [`${base}.tsx`, `${base}.ts`, resolvePath(base, 'index.tsx'), resolvePath(base, 'index.ts')]) {
        if (existsSync(candidate)) return {url: pathToFileURL(candidate).href, shortCircuit: true};
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const filename = fileURLToPath(url);
      const result = esbuild.transformSync(readFileSync(filename, 'utf8'), {loader: 'tsx', format: 'esm', jsx: 'automatic', target: 'node24', sourcefile: filename});
      return {format: 'module', source: result.code, shortCircuit: true};
    }
    return nextLoad(url, context);
  },
});

const {resolveAudioTrackTiming} = await import('../src/design-system/audio-mix.tsx');

test('resolveAudioTrackTiming 规范化起点并把非法或零长窗口视为不渲染', () => {
  assert.deepEqual(resolveAudioTrackTiming({}), {startFrame: 0, durationInFrames: undefined, shouldRender: true});
  assert.deepEqual(resolveAudioTrackTiming({startFrame: -20, durationInFrames: 90}), {startFrame: 0, durationInFrames: 90, shouldRender: true});
  assert.deepEqual(resolveAudioTrackTiming({startFrame: 30, durationInFrames: 45.2}), {startFrame: 30, durationInFrames: 45, shouldRender: true});
  assert.deepEqual(resolveAudioTrackTiming({startFrame: 30, durationInFrames: 0}), {startFrame: 30, durationInFrames: 0, shouldRender: false});
  assert.deepEqual(resolveAudioTrackTiming({startFrame: Number.NaN, durationInFrames: Number.NaN}), {startFrame: 0, durationInFrames: 0, shouldRender: false});
});

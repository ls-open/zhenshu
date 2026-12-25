import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSilentMasterArgs, buildVideoOnlyRemuxArgs, hasAudioStream, isDeliveredLoudnessAcceptable, isSilentLoudnorm} from '../scripts/lib/master-core.mjs';

test('hasAudioStream 区分空输出与音频流索引', () => {
  assert.equal(hasAudioStream(''), false);
  assert.equal(hasAudioStream('\n'), false);
  assert.equal(hasAudioStream('0\n'), true);
  assert.equal(hasAudioStream('1\n'), true);
});

test('buildVideoOnlyRemuxArgs 复制视频并显式移除音频', () => {
  const args = buildVideoOnlyRemuxArgs('in.mp4', 'out.mp4');
  assert.deepEqual(args, ['-hide_banner', '-nostats', '-y', '-i', 'in.mp4', '-c', 'copy', '-an', '-movflags', '+faststart', 'out.mp4']);
});

test('静音 loudnorm 只识别 -inf 与低于 -70 LUFS，不把普通弱声当静音', () => {
  for (const value of ['-inf', '-INF', -100, '-70', -70]) assert.equal(isSilentLoudnorm(value), true);
  for (const value of ['-24.1', -24.1, '', 'NaN', null]) assert.equal(isSilentLoudnorm(value), false);
});

test('buildSilentMasterArgs 保留视频并输出 48kHz 双声道 AAC', () => {
  assert.deepEqual(buildSilentMasterArgs('in.mp4', 'out.mp4'), [
    '-hide_banner', '-nostats', '-y', '-i', 'in.mp4',
    '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k',
    '-movflags', '+faststart', 'out.mp4',
  ]);
});

test('最终成片必须落在交付响度区间且真峰值不高于 -1 dBTP', () => {
  assert.equal(isDeliveredLoudnessAcceptable('-14.37', '-2.18'), true);
  assert.equal(isDeliveredLoudnessAcceptable(-15.37, -2.17), true);
  assert.equal(isDeliveredLoudnessAcceptable(-13.1, -2.2), false);
  assert.equal(isDeliveredLoudnessAcceptable(-15.7, -2.2), false);
  assert.equal(isDeliveredLoudnessAcceptable(-14.3, -0.8), false);
  assert.equal(isDeliveredLoudnessAcceptable('NaN', '-2'), false);
});

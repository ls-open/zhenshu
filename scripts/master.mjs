#!/usr/bin/env node
// 成片响度归一：两遍 loudnorm → -14 LUFS / 真峰值 ≤ -1 dBTP / 48kHz AAC 192k（视频流直接拷贝）
// 目标值写成 I=-13.5:TP=-2.5:LRA=11，抵消 AAC 编码后的下探；最终成片必须通过下方交付区间复核。
// 用法: node scripts/master.mjs out/ep1.mp4 [out/ep1-master.mp4]
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {findBin, ROOT} from './lib/cli.mjs';
import {buildSilentMasterArgs, buildVideoOnlyRemuxArgs, hasAudioStream, isDeliveredLoudnessAcceptable, isSilentLoudnorm, LOUDNORM_TARGET} from './lib/master-core.mjs';

const FFMPEG = findBin('ffmpeg');
const FFPROBE = findBin('ffprobe');

const input = process.argv[2];
if (!input) {
  console.error('用法: node scripts/master.mjs <input.mp4> [output.mp4]');
  process.exit(1);
}
const absIn = path.resolve(input);
const out = path.resolve(process.argv[3] ?? absIn.replace(/\.mp4$/i, '') + '-master.mp4');
if (!fs.existsSync(absIn)) {
  console.error(`找不到文件: ${absIn}`);
  process.exit(1);
}
if (absIn === out) {
  console.error('输入与输出不能是同一个文件');
  process.exit(1);
}

// 没有音轨的纯视觉项目跳过响度归一，避免 loudnorm 因找不到音频流而失败。
const probe = spawnSync(FFPROBE.cmd, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', absIn], {
  env: FFPROBE.env,
  encoding: 'utf8',
});
if (probe.error) {
  console.error(`找不到可用的 ffprobe（${FFPROBE.cmd}）: ${probe.error.message}`);
  process.exit(1);
}
if (probe.status !== 0) {
  console.error(`读取音轨失败:\n${(probe.stderr ?? '').slice(-800)}`);
  process.exit(1);
}
if (!hasAudioStream(probe.stdout)) {
  const remux = spawnSync(FFMPEG.cmd, buildVideoOnlyRemuxArgs(absIn, out), {env: FFMPEG.env, encoding: 'utf8'});
  if (remux.status !== 0) {
    console.error('无音轨封装失败:\n' + (remux.stderr ?? '').slice(-800));
    process.exit(1);
  }
  console.log(`无音轨，跳过响度归一: ${path.relative(ROOT, out)}`);
  process.exit(0);
}

const TARGET = LOUDNORM_TARGET;

// 第一遍：测量
const pass1 = spawnSync(FFMPEG.cmd, ['-hide_banner', '-nostats', '-i', absIn, '-vn', '-af', `loudnorm=${TARGET}:print_format=json`, '-f', 'null', '-'], {
  env: FFMPEG.env,
  encoding: 'utf8',
});
if (pass1.error) {
  console.error(`找不到可用的 ffmpeg（${FFMPEG.cmd}）: ${pass1.error.message}`);
  process.exit(1);
}
const text = (pass1.stderr ?? '') + (pass1.stdout ?? '');
const m = text.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
if (!m) {
  console.error('loudnorm 测量失败:\n' + text.slice(-800));
  process.exit(1);
}
const d = JSON.parse(m[0]);
console.log(`输入: I=${d.input_i} LUFS, TP=${d.input_tp} dBTP, LRA=${d.input_lra}`);

if (isSilentLoudnorm(d.input_i)) {
  const silent = spawnSync(FFMPEG.cmd, buildSilentMasterArgs(absIn, out), {env: FFMPEG.env, encoding: 'utf8'});
  if (silent.status !== 0) {
    console.error('静音轨封装失败:\n' + (silent.stderr ?? '').slice(-800));
    process.exit(1);
  }
  console.log(`静音音轨跳过响度归一，保留 AAC 48kHz 双声道: ${path.relative(ROOT, out)}`);
  process.exit(0);
}

// 第二遍：按实测值线性归一
const filter =
  `loudnorm=${TARGET}:measured_I=${d.input_i}:measured_TP=${d.input_tp}:measured_LRA=${d.input_lra}` +
  `:measured_thresh=${d.input_thresh}:offset=${d.target_offset}:linear=true:print_format=summary`;
const pass2 = spawnSync(
  FFMPEG.cmd,
  ['-hide_banner', '-nostats', '-y', '-i', absIn, '-c:v', 'copy', '-af', filter, '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out],
  {env: FFMPEG.env, encoding: 'utf8'},
);
if (pass2.status !== 0) {
  console.error('归一失败:\n' + (pass2.stderr ?? '').slice(-800));
  process.exit(1);
}

// 验收：再测一遍成片
const check = spawnSync(FFMPEG.cmd, ['-hide_banner', '-nostats', '-i', out, '-vn', '-af', `loudnorm=${TARGET}:print_format=json`, '-f', 'null', '-'], {
  env: FFMPEG.env,
  encoding: 'utf8',
});
const cm = ((check.stderr ?? '') + (check.stdout ?? '')).match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
if (!cm) {
  console.error('母带验收失败：无法读取最终成片的响度');
  process.exit(1);
}
const c = JSON.parse(cm[0]);
if (!isDeliveredLoudnessAcceptable(c.input_i, c.input_tp)) {
  console.error(`母带验收失败：I=${c.input_i} LUFS, TP=${c.input_tp} dBTP，超出交付区间`);
  process.exit(1);
}
console.log(`成片: I=${c.input_i} LUFS, TP=${c.input_tp} dBTP → ${path.relative(ROOT, out)}`);

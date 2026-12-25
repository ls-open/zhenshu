export const LOUDNORM_TARGET = 'I=-13.5:TP=-2.5:LRA=11';
/** AAC 编码会让成片比滤波目标再低约 0.8 LU；交付复核区间覆盖跨机器的小幅偏差。 */
export const DELIVERED_LOUDNESS = Object.freeze({minI: -15.6, maxI: -13.2, maxTruePeak: -1});

export const isDeliveredLoudnessAcceptable = (inputI, inputTp) => {
  const i = typeof inputI === 'number' ? inputI : Number(inputI);
  const tp = typeof inputTp === 'number' ? inputTp : Number(inputTp);
  return Number.isFinite(i) && Number.isFinite(tp)
    && i >= DELIVERED_LOUDNESS.minI && i <= DELIVERED_LOUDNESS.maxI
    && tp <= DELIVERED_LOUDNESS.maxTruePeak;
};

/** ffprobe 的音频流索引输出为空，说明文件没有音轨。 */
export const hasAudioStream = (probeStdout) => typeof probeStdout === 'string' && probeStdout.trim().length > 0;

/** loudnorm 对数字静音会测得 -inf；这类文件只封装为静音 AAC，不强行拉高底噪。 */
export const isSilentLoudnorm = (inputI) => {
  if (typeof inputI === 'number') return inputI <= -70;
  if (typeof inputI !== 'string') return false;
  const normalized = inputI.trim().toLowerCase();
  return normalized === '-inf' || (normalized !== '' && Number.isFinite(Number(normalized)) && Number(normalized) <= -70);
};

/** 无音轨视频不做 loudnorm，只做无损封装和 faststart。 */
export const buildVideoOnlyRemuxArgs = (input, output) => [
  '-hide_banner',
  '-nostats',
  '-y',
  '-i',
  input,
  '-c',
  'copy',
  '-an',
  '-movflags',
  '+faststart',
  output,
];

/** 保留视频流，把静音音轨整理成 48kHz 双声道 AAC，保证成片容器仍符合交付约定。 */
export const buildSilentMasterArgs = (input, output) => [
  '-hide_banner',
  '-nostats',
  '-y',
  '-i',
  input,
  '-c:v',
  'copy',
  '-c:a',
  'aac',
  '-ar',
  '48000',
  '-ac',
  '2',
  '-b:a',
  '192k',
  '-movflags',
  '+faststart',
  output,
];

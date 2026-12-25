import React from 'react';
import {Audio, Sequence, staticFile} from 'remotion';

const MAX_SAFE_FRAME = Number.MAX_SAFE_INTEGER;

export type AudioTrackTimingInput = {
  startFrame?: number;
  durationInFrames?: number;
};

export type AudioTrackTiming = {
  startFrame: number;
  durationInFrames: number | undefined;
  shouldRender: boolean;
};

/** 把音轨起止帧规范化；非法或零长区间不渲染，避免 Sequence 抛错。 */
export const resolveAudioTrackTiming = ({startFrame = 0, durationInFrames}: AudioTrackTimingInput): AudioTrackTiming => {
  const start = Number.isFinite(startFrame) ? Math.min(MAX_SAFE_FRAME, Math.max(0, Math.round(startFrame))) : 0;
  if (durationInFrames === undefined) return {startFrame: start, durationInFrames: undefined, shouldRender: true};
  const duration = Number.isFinite(durationInFrames) && durationInFrames > 0
    ? Math.min(MAX_SAFE_FRAME, Math.max(1, Math.round(durationInFrames)))
    : 0;
  return {startFrame: start, durationInFrames: duration, shouldRender: duration > 0};
};

export type AudioTrackProps = AudioTrackTimingInput & {
  /** 本地素材相对于 public/ 传入；http(s)/data URL 原样使用。 */
  src: string;
};

/** 按成片时间线放置一条旁白或音轨，音量与混音继续交给 Remotion 或项目本身。 */
export const AudioTrack: React.FC<AudioTrackProps> = ({src, startFrame, durationInFrames}) => {
  const timing = resolveAudioTrackTiming({startFrame, durationInFrames});
  if (!timing.shouldRender) return null;
  const resolvedSrc = /^(?:https?:|data:)/i.test(src) ? src : staticFile(src);
  const audio = <Audio src={resolvedSrc} />;
  if (timing.startFrame === 0 && timing.durationInFrames === undefined) return audio;
  return (
    <Sequence from={timing.startFrame} durationInFrames={timing.durationInFrames} layout="none" showInTimeline={false}>
      {audio}
    </Sequence>
  );
};

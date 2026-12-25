import React, {useMemo} from 'react';
import {useCurrentFrame} from 'remotion';
import {SANS} from '../core/fonts';
import {usePalette} from './palette-context';
import {useStage} from './stage';

export type SubtitleCue = {
  start: number;
  end: number;
  text: string;
};

export type SubtitleTrackProps = {
  cues: readonly SubtitleCue[];
  fps: number;
  style?: React.CSSProperties;
  textStyle?: React.CSSProperties;
  background?: string;
  color?: string;
  maxWidth?: number;
};

type FrameCue = SubtitleCue & {from: number; to: number};

/** 通用字幕轨道：按半开帧区间只显示当前一句，边界帧直接切换，不做淡入淡出。 */
export const SubtitleTrack: React.FC<SubtitleTrackProps> = ({
  cues,
  fps,
  style,
  textStyle,
  background,
  color,
  maxWidth,
}) => {
  const frame = useCurrentFrame();
  const stage = useStage();
  const palette = usePalette();
  const timeline = useMemo<FrameCue[]>(() => {
    if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('fps 必须是正数');
    return cues
      .map((cue, index) => {
        const from = Math.max(0, Math.round(cue.start * fps));
        return {cue, index, from, to: Math.max(from + 1, Math.round(cue.end * fps))};
      })
      .sort((a, b) => a.from - b.from || a.to - b.to || a.index - b.index)
      .map(({cue, from, to}) => ({...cue, from, to}));
  }, [cues, fps]);

  const active = timeline.find((cue) => frame >= cue.from && frame < cue.to);
  if (!active?.text.trim()) return null;

  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: stage.safeY,
        padding: `0 ${stage.safeX}px`,
        display: 'flex',
        justifyContent: 'center',
        pointerEvents: 'none',
        ...style,
      }}
    >
      <div
        style={{
          boxSizing: 'border-box',
          maxWidth: maxWidth ?? stage.w - 2 * stage.safeX,
          padding: `${Math.round(10 * stage.k)}px ${Math.round(28 * stage.k)}px`,
          borderRadius: Math.round(10 * stage.k),
          background: background ?? (palette.isDark ? 'rgba(0,0,0,0.72)' : 'rgba(18,19,25,0.8)'),
          color: color ?? '#FFFFFF',
          fontFamily: SANS,
          fontSize: stage.fs(46),
          fontWeight: 700,
          lineHeight: 1.4,
          textAlign: 'center',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          wordBreak: 'break-word',
          ...textStyle,
        }}
      >
        {active.text}
      </div>
    </div>
  );
};

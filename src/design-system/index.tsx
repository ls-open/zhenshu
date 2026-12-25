/**
 * 底座只导出画幅、配色契约、素材适配、声音与确定性运动工具。
 * 页面骨架、卡片、标题条、纹理、转场和装饰都留在作品自己的视觉文件中。
 */
export {useStage, type Stage} from './stage';
export {MediaFrame, type MediaFit} from './media';
export {
  AudioTrack,
  resolveAudioTrackTiming,
  type AudioTrackProps,
  type AudioTrackTiming,
  type AudioTrackTimingInput,
} from './audio-mix';
export {SubtitleTrack, type SubtitleTrackProps} from './subtitles';
export {PaletteProvider, usePalette} from './palette-context';
export {requirePalette, type Palette} from './palette';
export {contrastRatio, gradientHexStops, parseCssColor, type Rgba} from './color';
export {CLAMP, applyEasing, clamp, countUp, lerp, lin, mix, pop, prog, progress, type EasingName} from '../core/motion';
export {MONO, SANS, SERIF} from '../core/fonts';

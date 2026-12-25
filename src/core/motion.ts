import {Easing, interpolate, spring} from 'remotion';

export const CLAMP = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;

export type EasingName = 'linear' | 'out' | 'in' | 'inOut' | 'snap' | 'enter' | 'exit' | 'dramatic';

const EASINGS: Record<EasingName, (value: number) => number> = {
  linear: (value) => value,
  out: Easing.out(Easing.cubic),
  in: Easing.in(Easing.cubic),
  inOut: Easing.inOut(Easing.cubic),
  snap: Easing.bezier(0.16, 1, 0.3, 1),
  enter: Easing.bezier(0.22, 1, 0.36, 1),
  exit: Easing.bezier(0.7, 0, 0.84, 0),
  dramatic: Easing.bezier(0.83, 0, 0.17, 1),
};

export const clamp = (value: number, min = 0, max = 1): number => Math.min(max, Math.max(min, value));
export const lerp = (from: number, to: number, progress: number): number => from + (to - from) * progress;
export const mix = lerp;
export const applyEasing = (name: EasingName, value: number): number => EASINGS[name](clamp(value));

/** Normalized 0..1 progress with a named easing. */
export const progress = (frame: number, start: number, length: number, easing: EasingName = 'out'): number => {
  if (length <= 0) return frame >= start ? 1 : 0;
  return applyEasing(easing, clamp((frame - start) / length));
};

/** Compact ease-out progress used throughout editorial scenes. */
export const prog = (frame: number, start: number, len = 16): number =>
  len <= 0 ? (frame >= start ? 1 : 0) : interpolate(frame, [start, start + len], [0, 1], {...CLAMP, easing: Easing.out(Easing.cubic)});

/** Linear 0→1, for continuous quantities such as rotation or path travel. */
export const lin = (frame: number, start: number, len: number): number =>
  len <= 0 ? (frame >= start ? 1 : 0) : interpolate(frame, [start, start + len], [0, 1], CLAMP);

/** Slightly springy 0→1 entrance, kept for compatibility with editorial scenes. */
export const pop = (frame: number, start: number, fps: number, damping = 13, mass = 0.7): number =>
  spring({frame: frame - start, fps, config: {damping, mass, stiffness: 140}});

export const countUp = (frame: number, start: number, len: number, to: number): number => {
  const p = prog(frame, start, len);
  return Math.round(to * p);
};

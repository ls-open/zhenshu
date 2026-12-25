import {useVideoConfig} from 'remotion';
import {computeStage, type Stage} from './stage-core';

export type {Stage} from './stage-core';

/**
 * 画幅自适应：横屏 1920×1080、竖屏 1080×1920、方形 1080×1080 或任意尺寸共用同一套代码。
 * - 单位基于短边缩放（1080 基准），竖屏字号额外放大 1.28 倍（手机观看距离更远、宽度更窄）
 * - safeX / safeY 为安全边距；cols() 按当前画幅算 12 栏（或自定栏数）
 * 场景里尽量用 stage 的数值，不写死 1920/1080 坐标；必须写死时以竖屏和横屏两张静帧都过为准。
 */
export const useStage = (): Stage => {
  const {width, height} = useVideoConfig();
  return computeStage(width, height);
};

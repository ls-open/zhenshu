// 画幅换算的纯函数（不依赖 React / Remotion，可单元测试）；用法见 stage.tsx。
export type Stage = {
  w: number;
  h: number;
  portrait: boolean;
  square: boolean;
  /** 短边 / 1080 */
  k: number;
  /** 字号缩放系数（横屏 = k，竖屏 = k × 1.28） */
  ts: number;
  safeX: number;
  safeY: number;
  /** 按 1080p 横屏设计稿字号换算到当前画幅：横屏原值返回，竖屏自动放大 */
  fs: (px: number) => number;
  /** 12 栏（可改）网格：第 i 栏（0 起），跨 span 栏 */
  cols: (i: number, span?: number, total?: number, gutter?: number) => {left: number; width: number};
};

export const computeStage = (w: number, h: number): Stage => {
  const portrait = h > w;
  const square = h === w;
  const k = Math.min(w, h) / 1080;
  const ts = k * (portrait ? 1.28 : 1);
  const safeX = Math.round(w * 0.065);
  const safeY = Math.round(h * 0.085);
  return {
    w,
    h,
    portrait,
    square,
    k,
    ts,
    safeX,
    safeY,
    fs: (px: number) => Math.round(px * ts),
    cols: (i, span = 1, total = 12, gutter = 24) => {
      const colW = (w - 2 * safeX - (total - 1) * gutter) / total;
      return {left: Math.round(safeX + i * (colW + gutter)), width: Math.round(span * colW + (span - 1) * gutter)};
    },
  };
};

/**
 * 每条视频自己的基础颜色契约。这里只描述文字、表面和强调之间的阅读关系，
 * 不预设渐变、颗粒、点阵、投影等表现手法；它们由具体作品自行声明。
 */
export type Palette = {
  /** 主背景 / 深一档背景 / 卡片面 */
  surface: string;
  surfaceDeep: string;
  card: string;
  /** 文字：主色 / 次色 / 极浅分隔 */
  ink: string;
  inkSoft: string;
  inkFaint: string;
  /** 唯一强调色及其上的文字颜色 */
  accent: string;
  accentDeep: string;
  accentOnDark: string;
  onAccent: string;
  onAccentSoft: string;
  onAccentFaint: string;
  line: string;
  isDark: boolean;
};

/** 明确要求调用方提供配色；核心不内置任何默认皮肤。 */
export const requirePalette = <T extends Palette>(palette: T | null | undefined): T => {
  if (!palette) {
    throw new Error('usePalette() 需要在 PaletteProvider 内使用。请在视频自己的 palette.ts 中定义并传入配色');
  }
  return palette;
};

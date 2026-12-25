export type Rgba = readonly [number, number, number, number];

/** 解析当前作品配色常用的 hex 与 rgb/rgba，供对比度和合成检查共用。 */
export const parseCssColor = (value: string): Rgba => {
  const input = value.trim();
  let match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input);
  if (match) {
    const hex = match[1].length === 3 ? match[1].split('').map((part) => part + part).join('') : match[1];
    const number = Number.parseInt(hex, 16);
    return [(number >> 16) & 255, (number >> 8) & 255, number & 255, 1];
  }
  match = /^rgba?\(([^)]+)\)$/i.exec(input);
  if (match) {
    const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts.length === 3 || parts.length === 4) {
      const [r, g, b, a = 1] = parts;
      if ([r, g, b, a].every((part) => Number.isFinite(part) && part >= 0 && part <= 255)) {
        if (a <= 1) return [r, g, b, a];
      }
    }
  }
  throw new Error(`无法解析颜色: ${value}`);
};

export const compositeColor = (foreground: Rgba, background: Rgba): Rgba => {
  const alpha = foreground[3] + background[3] * (1 - foreground[3]);
  if (alpha <= 0) return [0, 0, 0, 0];
  return [
    (foreground[0] * foreground[3] + background[0] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[1] * foreground[3] + background[1] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[2] * foreground[3] + background[2] * background[3] * (1 - foreground[3])) / alpha,
    alpha,
  ];
};

export const relativeLuminance = (color: Rgba): number => {
  const linear = (channel: number): number => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color[0]) + 0.7152 * linear(color[1]) + 0.0722 * linear(color[2]);
};

/** WCAG 对比度 1～21；半透明前景先按给定不透明背景合成。 */
export const contrastRatio = (foreground: string | Rgba, background: string | Rgba): number => {
  const parsedForeground = typeof foreground === 'string' ? parseCssColor(foreground) : foreground;
  const parsedBackground = typeof background === 'string' ? parseCssColor(background) : background;
  const opaqueBackground: Rgba = [parsedBackground[0], parsedBackground[1], parsedBackground[2], 1];
  const composed = compositeColor(parsedForeground, opaqueBackground);
  const a = relativeLuminance(composed);
  const b = relativeLuminance(opaqueBackground);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

export const gradientHexStops = (gradient: string): string[] => gradient.match(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi) ?? [];

import React from 'react';
import {Img, staticFile} from 'remotion';
import {usePalette} from './palette-context';

/**
 * 真实素材（截图 / 照片 / 录屏首帧）的通用包装原语。
 * 原则：保证放得进去、看得清、可追溯；用哪种外框、阴影由项目决定。
 * - 图片一律用 Remotion 的 <Img>（加载完成才渲染该帧，不闪）；放在 public/assets/<slug>/ 下，用 staticFile() 或直接传 URL。
 * - 精细 UI 截图的成片建议用 `--image-format=png` 渲静帧/视频，避免 JPEG 吃掉小字。
 */
export type MediaFit = 'cover' | 'contain';

export const MediaFrame: React.FC<{
  src: string;
  alt?: string;
  /** 图片在框内的适配：截图/UI 用 contain（不裁内容），照片用 cover；默认 contain */
  fit?: MediaFit;
  /** object-position，例如 '50% 20%'（照片焦点） */
  focus?: string;
  /** 内边距：给 UI 截图留一圈"相纸"衬底 */
  padding?: number;
  radius?: number;
  border?: string | number;
  background?: string;
  shadow?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({src, alt = '', fit = 'contain', focus = '50% 50%', padding = 0, radius = 14, border, background, shadow, style, children}) => {
  const p = usePalette();
  const resolved = /^(https?:|data:)/.test(src) ? src : staticFile(src);
  return (
    <div
      style={{
        position: 'relative',
        overflow: 'hidden',
        borderRadius: radius,
        padding,
        boxSizing: 'border-box',
        background: background ?? (p.isDark ? p.surfaceDeep : p.card),
        border: border === undefined ? undefined : typeof border === 'number' ? `${border}px solid ${p.line}` : border,
        boxShadow: shadow,
        ...style,
      }}
    >
      <Img
        src={resolved}
        alt={alt}
        style={{width: '100%', height: '100%', objectFit: fit, objectPosition: focus, display: 'block', borderRadius: Math.max(0, radius - padding)}}
      />
      {children}
    </div>
  );
};

import React from 'react';
import {AbsoluteFill} from 'remotion';
import {SANS, usePalette, useStage} from '../../../src/design-system';

/**
 * 最小内容占位，不带页眉、卡片、进度条或装饰样式。
 * 开始制作后按题材决定版式、图形与运动，不必保留这里的构图。
 */
export const MainScene: React.FC = () => {
  const p = usePalette();
  const st = useStage();

  return (
    <AbsoluteFill style={{background: p.surface, color: p.ink, fontFamily: SANS, padding: `${st.safeY}px ${st.safeX}px`, justifyContent: 'center'}}>
      <div style={{fontSize: st.fs(72), fontWeight: 600, lineHeight: 1.2}}>这一场要讲清什么？</div>
      <div style={{marginTop: st.fs(24), fontSize: st.fs(32), lineHeight: 1.5, color: p.inkSoft}}>替换成这条视频自己的内容。</div>
    </AbsoluteFill>
  );
};

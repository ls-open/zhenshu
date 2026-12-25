import React from 'react';
import {AbsoluteFill, Composition} from 'remotion';

const WorkspacePlaceholder: React.FC = () => (
  <AbsoluteFill
    style={{
      alignItems: 'center',
      background: '#111318',
      color: '#f4f3ee',
      fontFamily: 'sans-serif',
      fontSize: 42,
      fontWeight: 700,
      justifyContent: 'center',
    }}
  >
    帧述 · 用 npm run studio:project -- &lt;slug&gt; 预览具体作品
  </AbsoluteFill>
);

/** 工作区总入口不依赖任何具体作品。具体作品通过各自的 entry.tsx 独立预览和渲染。 */
export const RemotionRoot: React.FC = () => (
  <Composition id="video-studio-blank" component={WorkspacePlaceholder} durationInFrames={30} fps={30} width={1920} height={1080} />
);

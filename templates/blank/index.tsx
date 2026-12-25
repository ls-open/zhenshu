import React from 'react';
import {AbsoluteFill} from 'remotion';

/** 最小起点：不预设旁白、配色或版式。按项目需要从 src/core、src/design-system、src/modules 显式导入。 */
export const __PASCAL__: React.FC = () => (
  <AbsoluteFill
    style={{
      alignItems: 'center',
      background: '#111318',
      color: '#f4f3ee',
      fontFamily: 'sans-serif',
      fontSize: 48,
      fontWeight: 700,
      justifyContent: 'center',
    }}
  >
    __SLUG__
  </AbsoluteFill>
);

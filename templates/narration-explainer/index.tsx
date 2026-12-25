import React from 'react';
import {AbsoluteFill, Audio, Sequence, staticFile} from 'remotion';
import {AUDIO_LINES, SCENES} from './timeline';
import {PaletteProvider} from '../../src/design-system';
import {palette} from './palette';
import {MainScene} from './scenes/MainScene';

const SCENE_COMPONENTS: Record<string, React.FC> = {
  scene1: MainScene,
};

export const __PASCAL__: React.FC = () => {
  return (
    <PaletteProvider palette={palette}>
      <AbsoluteFill>
        {Object.values(SCENES).map((sc) => {
          const Comp = SCENE_COMPONENTS[sc.id];
          if (!Comp) throw new Error(`SCENE_COMPONENTS 里缺少场景: ${sc.id}`);
          return (
            <Sequence key={sc.id} from={sc.from} durationInFrames={sc.duration}>
              <Comp />
            </Sequence>
          );
        })}
        {AUDIO_LINES.map((l) => (
          <Sequence key={l.id} from={l.from} durationInFrames={l.duration + 6}>
            <Audio src={staticFile(l.audio)} />
          </Sequence>
        ))}
      </AbsoluteFill>
    </PaletteProvider>
  );
};

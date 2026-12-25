import manifest from '../../public/audio/__SLUG__/durations.json';
import {createNarrationTimeline} from '../../src/modules/narration';

export type {LineTiming, SceneTiming} from '../../src/modules/narration';

// 每个场景对应哪几句旁白。改这里就能调整分镜结构。
const SCENE_DEFS: {id: string; lines: string[]}[] = [
  {id: 'scene1', lines: ['s01', 's02']},
];

export const {
  FPS,
  LEAD_IN,
  LINE_GAP,
  SCENE_GAP,
  TAIL,
  LINES,
  SCENES,
  AUDIO_LINES,
  TOTAL_FRAMES,
  rel,
} = createNarrationTimeline({
  slug: '__SLUG__',
  manifest,
  sceneDefs: SCENE_DEFS,
});

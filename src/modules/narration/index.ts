export type NarrationRawLine = {
  text: string;
  file: string;
  seconds: number;
  framesAtFps: number;
};

export type NarrationManifest = {
  lines: Record<string, NarrationRawLine>;
};

export type LineTiming = {
  id: string;
  from: number;
  duration: number;
  end: number;
  audio: string;
  text: string;
};

export type SceneTiming = {
  id: string;
  from: number;
  duration: number;
};

export type SceneDefinition = {
  id: string;
  lines: string[];
};

/** Shared timing engine for all narration videos. Scene behavior stays local to each project. */
export const createNarrationTimeline = ({
  slug,
  manifest,
  sceneDefs,
  fps = 30,
  leadIn = 0,
  lineGap = 8,
  sceneGap = 24,
  tail = 36,
}: {
  slug: string;
  manifest: NarrationManifest;
  sceneDefs: SceneDefinition[];
  fps?: number;
  leadIn?: number;
  lineGap?: number;
  sceneGap?: number;
  tail?: number;
}) => {
  const LINES: Record<string, LineTiming> = {};
  const SCENES: Record<string, SceneTiming> = {};
  let cursor = leadIn;

  for (const scene of sceneDefs) {
    const start = cursor;
    for (const id of scene.lines) {
      const raw = manifest.lines[id];
      if (!raw) throw new Error('durations.json 里缺少 ' + id + '，先跑一次 tts 脚本');
      const duration = Math.ceil(raw.seconds * fps);
      LINES[id] = {
        id,
        from: cursor,
        duration,
        end: cursor + duration,
        audio: 'audio/' + slug + '/' + raw.file,
        text: raw.text,
      };
      cursor += duration + lineGap;
    }
    cursor = cursor - lineGap + sceneGap;
    SCENES[scene.id] = {id: scene.id, from: start, duration: cursor - start};
  }

  const AUDIO_LINES = Object.values(LINES);
  const TOTAL_FRAMES = cursor - sceneGap + tail;
  const lastScene = sceneDefs.at(-1);
  if (lastScene) {
    // 最后一个场景不需要为下一个场景预留 sceneGap，应一直覆盖到尾部预留结束。
    SCENES[lastScene.id].duration = TOTAL_FRAMES - SCENES[lastScene.id].from;
  }
  const rel = (sceneId: string, lineId: string): number => LINES[lineId].from - SCENES[sceneId].from;

  return {
    FPS: fps,
    LEAD_IN: leadIn,
    LINE_GAP: lineGap,
    SCENE_GAP: sceneGap,
    TAIL: tail,
    LINES,
    SCENES,
    AUDIO_LINES,
    TOTAL_FRAMES,
    rel,
  };
};

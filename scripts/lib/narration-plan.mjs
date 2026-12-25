// 从旁白时间线推导镜头计划边界，供同步命令与预检共用。
import path from 'node:path';

const NARRATION_MODULE_URL = new URL('../../src/modules/narration/index.ts', import.meta.url);
let narrationModulePromise;

function loadNarrationModule() {
  narrationModulePromise ??= import(NARRATION_MODULE_URL.href);
  return narrationModulePromise;
}

/** 解析项目 timeline.ts 的 SCENE_DEFS 与 createNarrationTimeline 参数。 */
export function parseNarrationTimelineSource(source) {
  const start = source.indexOf('SCENE_DEFS');
  if (start < 0) throw new Error('timeline.ts 里找不到 SCENE_DEFS');
  const end = source.indexOf('];', start);
  if (end < 0) throw new Error('timeline.ts 的 SCENE_DEFS 没有结束括号');
  const block = source.slice(start, end + 2);
  const sceneDefs = [];
  for (const match of block.matchAll(/\{\s*id\s*:\s*['"]([^'"]+)['"]\s*,\s*lines\s*:\s*\[([^\]]*)\]\s*\}/g)) {
    const lines = [...match[2].matchAll(/['"]([^'"]+)['"]/g)].map((item) => item[1]);
    sceneDefs.push({id: match[1], lines});
  }
  if (!sceneDefs.length) throw new Error('timeline.ts 的 SCENE_DEFS 为空或格式无法解析');

  const callStart = source.indexOf('createNarrationTimeline({');
  if (callStart < 0) throw new Error('timeline.ts 里找不到 createNarrationTimeline 调用');
  const callBlock = source.slice(callStart);
  const readNumber = (key, fallback) => {
    const found = callBlock.match(new RegExp(`\\b${key}\\s*:\\s*(\\d+)`));
    return found ? Number(found[1]) : fallback;
  };
  return {
    sceneDefs,
    options: {
      fps: readNumber('fps', 30),
      leadIn: readNumber('leadIn', 0),
      lineGap: readNumber('lineGap', 8),
      sceneGap: readNumber('sceneGap', 24),
      tail: readNumber('tail', 36),
    },
  };
}

/** 用与作品相同的 createNarrationTimeline 计算每场实际帧区间。 */
export async function computeNarrationTiming({source, manifest, createFn} = {}) {
  const parsed = parseNarrationTimelineSource(source);
  const createNarrationTimeline = createFn ?? (await loadNarrationModule()).createNarrationTimeline;
  const result = createNarrationTimeline({
    slug: 'shot-plan-sync',
    manifest,
    sceneDefs: parsed.sceneDefs,
    ...parsed.options,
  });
  const scenes = parsed.sceneDefs.map(({id}) => ({
    id,
    from: result.SCENES[id].from,
    to: result.SCENES[id].from + result.SCENES[id].duration,
  }));
  return {scenes, totalFrames: result.TOTAL_FRAMES};
}

/** 返回计划与真实时间线的差异说明；空数组表示一致。 */
export function diffPlanTiming(plan, timing) {
  const errors = [];
  if (!Array.isArray(plan?.shots)) return ['shot-plan 缺少 shots 数组'];
  if (plan.shots.length !== timing.scenes.length) {
    return [`镜头数 ${plan.shots.length} 与时间线场景数 ${timing.scenes.length} 不一致`];
  }
  if (plan.durationInFrames !== timing.totalFrames) {
    errors.push(`计划总帧数 ${plan.durationInFrames}，真实时间线 ${timing.totalFrames}`);
  }
  timing.scenes.forEach((scene, index) => {
    const shot = plan.shots[index];
    if (shot.from !== scene.from || shot.to !== scene.to) {
      errors.push(`第 ${index + 1} 镜 ${shot.id ?? '(无 id)'} 区间 [${shot.from}, ${shot.to})，真实场景 ${scene.id} 为 [${scene.from}, ${scene.to})`);
    }
  });
  return errors;
}

export function syncPlanTiming(plan, timing) {
  const errors = [];
  if (!Array.isArray(plan?.shots)) throw new Error('shot-plan 缺少 shots 数组');
  if (plan.shots.length !== timing.scenes.length) throw new Error(`镜头数 ${plan.shots.length} 与时间线场景数 ${timing.scenes.length} 不一致，无法自动同步`);
  const next = JSON.parse(JSON.stringify(plan));
  next.durationInFrames = timing.totalFrames;
  timing.scenes.forEach((scene, index) => {
    next.shots[index].from = scene.from;
    next.shots[index].to = scene.to;
  });
  return next;
}

export function projectNarrationPaths(root, slug) {
  return {
    script: path.join(root, 'videos', slug, 'script.json'),
    timeline: path.join(root, 'videos', slug, 'timeline.ts'),
    plan: path.join(root, 'videos', slug, 'shot-plan.json'),
    manifest: path.join(root, 'public', 'audio', slug, 'durations.json'),
  };
}

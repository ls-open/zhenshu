// 项目元数据与渲染输出解析。底座脚本只认识通用 schema，不认识具体作品名。
import fs from 'node:fs';
import path from 'node:path';

export const PROJECT_FILE = 'project.json';
export const PROJECT_KINDS = ['production'];

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateOutputName(value, label) {
  if (typeof value !== 'string' || value.trim() === '') return `${label} 必须是非空字符串`;
  if (path.isAbsolute(value)) return `${label} 不能是绝对路径`;
  if (value.includes('..')) return `${label} 不能包含 ..`;
  if (/[\\/]/.test(value)) return `${label} 只能是文件名，不能包含路径分隔符`;
  if (value.endsWith('.mp4')) return `${label} 不要带 .mp4 后缀`;
  return null;
}

function validateEntryPath(value, label) {
  if (typeof value !== 'string' || value.trim() === '') return `${label} 必须是非空字符串`;
  if (path.isAbsolute(value)) return `${label} 不能是绝对路径`;
  if (value.split(/[\\/]/).includes('..')) return `${label} 不能包含 ..`;
  if (!/\.(ts|tsx)$/.test(value)) return `${label} 必须是 .ts 或 .tsx 文件`;
  return null;
}

/** 校验单个 project.json。返回错误字符串数组，便于 check.mjs 统一报告。 */
export function validateProjectMetadata(meta, context = {}) {
  const errors = [];
  const prefix = context.label ? `${context.label}: ` : '';
  if (!isRecord(meta)) return [`${prefix}project.json 必须是对象`];

  if (!PROJECT_KINDS.includes(meta.kind)) {
    errors.push(`${prefix}kind 必须是 ${PROJECT_KINDS.join(' / ')}`);
  }
  if (context.kind && meta.kind !== context.kind) {
    errors.push(`${prefix}kind=${meta.kind ?? '缺失'}，但所在目录要求 ${context.kind}`);
  }
  if (meta.title !== undefined && (typeof meta.title !== 'string' || meta.title.trim() === '')) {
    errors.push(`${prefix}title 必须是非空字符串`);
  }
  if (meta.entry === undefined) {
    errors.push(`${prefix}entry 必须显式声明，不能回退到工作区总览入口`);
  } else {
    const entryError = validateEntryPath(meta.entry, `${prefix}entry`);
    if (entryError) errors.push(entryError);
  }
  if (!isRecord(meta.outputs) || Object.keys(meta.outputs).length === 0) {
    errors.push(`${prefix}outputs 必须是非空对象，键为 composition id，值为成片名`);
    return errors;
  }

  for (const [compositionId, output] of Object.entries(meta.outputs)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(compositionId)) {
      errors.push(`${prefix}outputs 的 composition id 非法: ${compositionId}`);
    }
    const outputError = validateOutputName(output, `${prefix}outputs.${compositionId}`);
    if (outputError) errors.push(outputError);
  }
  return errors;
}

/** 扫描 videos/ 下的 project.json，返回项目清单和结构错误。 */
export function discoverWorkspaceProjects(root) {
  const projects = [];
  const errors = [];
  const seenCompositions = new Map();
  const seenDirNames = new Map();
  const seenOutputs = new Map();

  for (const [dirName, kind] of [['videos', 'production']]) {
    const base = path.join(root, dirName);
    if (!fs.existsSync(base)) continue;
    const entries = fs.readdirSync(base, {withFileTypes: true}).filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const dirPath = path.join(base, entry.name);
      const metaPath = path.join(dirPath, PROJECT_FILE);
      if (!fs.existsSync(metaPath)) continue;
      const label = path.relative(root, metaPath).split(path.sep).join('/');
      let meta;
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch (error) {
        errors.push(`${label}: 不是合法 JSON（${error.message}）`);
        continue;
      }
      const validationErrors = validateProjectMetadata(meta, {kind, label});
      if (validationErrors.length) {
        errors.push(...validationErrors);
        continue;
      }
      const previousDir = seenDirNames.get(entry.name);
      if (previousDir) {
        errors.push(`${label}: 项目目录名 ${entry.name} 已由 ${previousDir} 使用`);
        continue;
      }
      seenDirNames.set(entry.name, label);
      for (const compositionId of Object.keys(meta.outputs)) {
        const previous = seenCompositions.get(compositionId);
        if (previous) {
          errors.push(`${label}: composition ${compositionId} 已由 ${previous} 声明`);
        } else {
          seenCompositions.set(compositionId, label);
        }
        const outputKey = `${meta.kind}:${meta.outputs[compositionId]}`;
        const previousOutput = seenOutputs.get(outputKey);
        if (previousOutput) {
          errors.push(`${label}: 成片输出名 ${meta.outputs[compositionId]} 已被 ${previousOutput} 使用`);
        } else {
          seenOutputs.set(outputKey, label);
        }
      }
      let entryPath = null;
      if (meta.entry !== undefined) {
        entryPath = path.resolve(dirPath, meta.entry);
        const insideProject = entryPath.startsWith(dirPath + path.sep);
        if (!insideProject) {
          errors.push(`${label}: entry 必须指向项目目录内的文件`);
          continue;
        }
        if (!fs.existsSync(entryPath)) {
          errors.push(`${label}: entry 文件不存在（${meta.entry}）`);
          continue;
        }
      }
      projects.push({
        dirName: entry.name,
        dirPath,
        kind,
        title: meta.title ?? entry.name,
        entry: meta.entry ?? null,
        entryPath,
        outputs: {...meta.outputs},
        metaPath,
      });
    }
  }

  return {projects, errors};
}

/** 项目独立入口；未声明 entry 或未指定项目时回退到工作区总入口。 */
export function resolveProjectEntryPath(root, project) {
  if (project?.entryPath) return project.entryPath;
  return path.join(root, 'src', 'index.ts');
}

/** 精确命中 outputs 中的 composition id；用于读取显式声明的成片名。 */
export function findProjectOutput(projects, compositionId) {
  for (const project of projects) {
    const output = project.outputs?.[compositionId];
    if (output) return {project, output};
  }
  return null;
}

/** 预检目录解析允许目录名前缀回退，例如 <slug>-vertical 落到 <slug>。 */
export function findProjectForComposition(projects, compositionId) {
  const exact = findProjectOutput(projects, compositionId);
  if (exact) return exact.project;
  return projects
    .filter((project) => compositionId === project.dirName || compositionId.startsWith(`${project.dirName}-`))
    .sort((a, b) => b.dirName.length - a.dirName.length)[0] ?? null;
}

/**
 * 解析渲染目标。
 * - 显式输出路径保持旧约定：原始文件写指定路径，母带后追加 -final。
 * - project.json 声明了输出时，成片进 out/。
 * - 未登记项目回退到 out/<id>.mp4 与 out/<id>-final.mp4。
 */
export function resolveRenderTargets({root, compositionId, explicitPath, project, noMaster, profileName = 'delivery'}) {
  if (explicitPath) {
    const raw = path.resolve(explicitPath);
    const final = raw.replace(/\.mp4$/i, '') + '-final.mp4';
    return {raw, final, plannedOutput: noMaster ? raw : final};
  }

  const declared = project ? project.outputs?.[compositionId] : undefined;
  // 草稿默认进入 out/review，避免 75% 缩放版覆盖正式成片。
  if (profileName === 'draft') {
    const baseName = declared ?? compositionId;
    const raw = path.join(root, 'out', 'review', baseName + '-draft.mp4');
    const final = path.join(root, 'out', 'review', baseName + '-draft-final.mp4');
    return {raw, final, plannedOutput: noMaster ? raw : final};
  }

  const final = declared
    ? path.join(root, 'out', `${declared}.mp4`)
    : path.join(root, 'out', `${compositionId}-final.mp4`);
  const raw = declared ? final : path.join(root, 'out', `${compositionId}.mp4`);
  return {raw, final, plannedOutput: noMaster ? raw : final};
}

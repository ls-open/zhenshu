// 预检的纯函数部分，不碰文件系统，可单元测试。

/** script.json 基本结构：{lines: [{id, text}]}，id 非空且唯一、text 非空 */
export function validateScript(script) {
  const errors = [];
  if (!script || !Array.isArray(script.lines) || script.lines.length === 0) {
    return [{rule: 'script-shape', msg: 'script.json 需要非空的 lines 数组'}];
  }
  const seen = new Set();
  script.lines.forEach((l, i) => {
    if (!l || typeof l.id !== 'string' || !l.id.trim()) errors.push({rule: 'script-shape', msg: `lines[${i}] 缺少 id`});
    else if (seen.has(l.id)) errors.push({rule: 'script-shape', msg: `id "${l.id}" 重复`});
    else seen.add(l.id);
    if (!l || typeof l.text !== 'string' || !l.text.trim()) errors.push({rule: 'script-shape', msg: `${l?.id ?? `lines[${i}]`} 缺少 text`});
  });
  return errors;
}

/** 从 timeline.ts 的 SCENE_DEFS 里取每场分配的句子 id（返回带重复的完整列表） */
export function parseSceneLines(timelineText) {
  const start = timelineText.indexOf('SCENE_DEFS');
  if (start < 0) return null;
  const end = timelineText.indexOf('];', start);
  const block = end >= 0 ? timelineText.slice(start, end) : timelineText.slice(start);
  const ids = [];
  for (const m of block.matchAll(/lines\s*:\s*\[([^\]]*)\]/g)) {
    for (const id of m[1].matchAll(/['"]([^'"]+)['"]/g)) ids.push(id[1]);
  }
  return ids;
}

/** 句子 ↔ 时间线：漏句（永不出声）、未知 id、同一句被分进两场（会播两次） */
export function checkTimeline(scriptIds, timelineIds) {
  const errors = [];
  if (timelineIds === null) return [{rule: 'timeline-coverage', msg: 'timeline.ts 里找不到 SCENE_DEFS'}];
  const scriptSet = new Set(scriptIds);
  const counts = new Map();
  for (const id of timelineIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const id of scriptIds) if (!counts.has(id)) errors.push({rule: 'timeline-coverage', msg: `${id} 没被分进任何场景（不会出声也不会出画面）`});
  for (const [id, n] of counts) {
    if (!scriptSet.has(id)) errors.push({rule: 'timeline-coverage', msg: `时间线引用了 script.json 里不存在的 ${id}`});
    if (n > 1) errors.push({rule: 'timeline-coverage', msg: `${id} 在 SCENE_DEFS 里出现 ${n} 次（会重复播放）`});
  }
  return errors;
}

/** script.json ↔ durations.json：句集、台词、TTS 身份、帧率与时长记录必须来自同一版配音。 */
export function checkDurations(scriptLines, durations, {voice, fps = 30, identity} = {}) {
  const errors = [];
  const lines = durations?.lines;
  if (!lines || typeof lines !== 'object') return [{rule: 'durations-mismatch', msg: 'durations.json 缺少 lines'}];
  const expected = {...(identity ?? {})};
  if (voice !== undefined) expected.voice = voice;
  const labels = {provider: 'provider', model: '模型', voice: '音色', language: '语言', output: '输出参数', voiceSettings: '声音设置'};
  for (const [key, wanted] of Object.entries(expected)) {
    const actual = durations[key];
    if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
      const show = (value) => value === undefined ? '(缺失)' : typeof value === 'string' ? value : JSON.stringify(value);
      errors.push({rule: 'durations-mismatch', msg: `durations.json 的 ${labels[key] ?? key} 是 ${show(actual)}，当前剧本需要 ${show(wanted)}（重新跑 tts）`});
    }
  }
  if (durations.fps !== fps) {
    errors.push({rule: 'durations-mismatch', msg: `durations.json fps 是 ${durations.fps ?? '(缺失)'}，当前约定是 ${fps}`});
  }
  const durSet = new Set(Object.keys(lines));
  const scriptSet = new Set(scriptLines.map((line) => line.id));
  for (const line of scriptLines) {
    const entry = lines[line.id];
    if (!entry) {
      errors.push({rule: 'durations-mismatch', msg: `${line.id} 在 durations.json 里没有时长（先跑一次 tts）`});
      continue;
    }
    if (entry.text !== line.text) {
      errors.push({rule: 'durations-mismatch', msg: `${line.id} 的台词已修改，但配音时长仍是旧文本（重新跑 tts）`});
    }
    if (!Number.isFinite(entry.seconds) || entry.seconds <= 0) {
      errors.push({rule: 'durations-mismatch', msg: `${line.id} 的 seconds 必须是正数`});
    }
    if (!Number.isSafeInteger(entry.framesAtFps) || entry.framesAtFps <= 0) {
      errors.push({rule: 'durations-mismatch', msg: `${line.id} 的 framesAtFps 必须是正整数`});
    }
  }
  for (const id of durSet) if (!scriptSet.has(id)) errors.push({rule: 'durations-mismatch', msg: `durations.json 里有旧的 ${id}（script.json 已无此句，重新跑 tts）`});
  return errors;
}

/** 每句的音频文件必须存在（缺了成片会静音） */
export function checkAudioFiles(durations, exists) {
  const errors = [];
  for (const [id, l] of Object.entries(durations?.lines ?? {})) {
    if (!l?.file) errors.push({rule: 'audio-missing', msg: `${id} 的 durations 记录缺少 file`});
    else if (!exists(l.file)) errors.push({rule: 'audio-missing', msg: `${id} 的音频 ${l.file} 不存在（先跑一次 tts）`});
  }
  return errors;
}

/** 提示（不拦）：台词里的阿拉伯数字，TTS 可能读错，也可能没问题 */
export function scriptHints(script) {
  const hints = [];
  for (const l of script?.lines ?? []) {
    const digits = (l.text ?? '').match(/[0-9]+/g);
    if (digits) hints.push(`[script-digits] ${l.id} 含阿拉伯数字 ${digits.join(' / ')}——确认 TTS 读法，必要时改成汉字读法`);
  }
  return hints;
}

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function normalizeLicenseText(value) {
  return value.toLowerCase().replace(/[_/-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function isSelfGeneratedLicense(license) {
  return /\bself\s+generated\b/.test(normalizeLicenseText(license));
}

function isCcByLicense(license) {
  const normalized = normalizeLicenseText(license);
  const isPublicDomain = /\bcc0\b/.test(normalized) || /\bpublic\s+domain\b/.test(normalized);
  return !isPublicDomain && /\bcc\s*by\b/.test(normalized);
}

function isNcLicense(license) {
  const normalized = normalizeLicenseText(license);
  return /\bnon\s*commercial\b/.test(normalized)
    || /\bby\s+nc\b/.test(normalized)
    || /\bcc\s+nc\b/.test(normalized)
    || /(?:^|\s)nc(?:\s|$)/.test(normalized);
}

function normalizeManifestPath(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || /^(?:[a-z]:)?[\\/]/i.test(raw)) return null;
  const parts = [];
  for (const part of raw.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return null;
    parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

function readManifestEntries(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return {schema: null, error: '清单顶层必须是对象'};
  }
  const hasFiles = hasOwn(manifest, 'files');
  const hasItems = hasOwn(manifest, 'items');
  if (!hasFiles && !hasItems) return {schema: null, error: '未知 schema：顶层需要 files 或 items 数组'};
  if (hasFiles && hasItems) return {schema: null, error: 'schema 不明确：files 与 items 只能存在一种'};
  const schema = hasFiles ? 'files' : 'items';
  if (!Array.isArray(manifest[schema])) return {schema, error: `${schema} 必须是数组`};
  if (manifest[schema].length === 0) return {schema, error: `${schema} 不能为空`};
  return {schema, entries: manifest[schema]};
}

/**
 * 校验单个素材/BGM 许可清单（纯函数）。支持 {files:[...]} 与 {items:[...]}。
 * 返回 {schema, errors, hints}；errors/hints 元素均为 {rule, msg}。
 */
export function validateMediaManifest(manifest) {
  const info = readManifestEntries(manifest);
  const errors = [];
  const hints = [];
  if (info.error) errors.push({rule: 'manifest-schema', msg: info.error});
  if (!info.entries) return {schema: info.schema, errors, hints};

  const seenFiles = new Map();
  info.entries.forEach((entry, index) => {
    const pos = `${info.schema}[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push({rule: 'manifest-fields', msg: `${pos} 必须是对象`});
      return;
    }

    const fileText = typeof entry.file === 'string' ? entry.file.trim() : '';
    const label = fileText ? `${pos}（${fileText}）` : pos;
    if (!fileText) errors.push({rule: 'manifest-fields', msg: `${pos} 缺少 file`});
    const normalizedFile = normalizeManifestPath(entry.file);
    if (fileText && !normalizedFile) {
      errors.push({rule: 'manifest-fields', msg: `${label} 的 file 必须是清单目录内的相对路径`});
    } else if (normalizedFile) {
      if (seenFiles.has(normalizedFile)) {
        errors.push({rule: 'manifest-fields', msg: `${label} 与 ${seenFiles.get(normalizedFile)} 登记了同一个文件`});
      } else {
        seenFiles.set(normalizedFile, label);
      }
    }

    const schemaField = info.schema === 'files' ? 'type' : 'title';
    for (const key of ['license', 'date', schemaField]) {
      if (typeof entry[key] !== 'string' || !entry[key].trim()) {
        errors.push({rule: 'manifest-fields', msg: `${label} 缺少 ${key}`});
      }
    }

    const license = typeof entry.license === 'string' ? entry.license.trim() : '';
    const ccBy = Boolean(license) && isCcByLicense(license);
    const selfGenerated = Boolean(license) && isSelfGeneratedLicense(license);
    const attribution = typeof entry.attribution === 'string' ? entry.attribution.trim() : '';
    if (!hasOwn(entry, 'attribution')) {
      if (ccBy) {
        errors.push({rule: 'manifest-attribution', msg: `${label} 使用 CC BY 许可，但缺少 attribution`});
      } else if (!selfGenerated) {
        errors.push({rule: 'manifest-fields', msg: `${label} 缺少 attribution（可为空字符串）`});
      }
    } else if (typeof entry.attribution !== 'string') {
      errors.push({rule: 'manifest-fields', msg: `${label} 的 attribution 必须是字符串`});
    } else if (ccBy && !attribution) {
      errors.push({rule: 'manifest-attribution', msg: `${label} 的许可 ${license} 需要非空 attribution`});
    }

    for (const key of ['author', 'source']) {
      if (hasOwn(entry, key) && typeof entry[key] !== 'string') {
        errors.push({rule: 'manifest-fields', msg: `${label} 的 ${key} 必须是字符串`});
      }
    }
    const hasAuthor = typeof entry.author === 'string' && Boolean(entry.author.trim());
    const hasSource = typeof entry.source === 'string' && Boolean(entry.source.trim());
    if (!hasAuthor && !hasSource) {
      errors.push({rule: 'manifest-provenance', msg: `${label} 至少需要 author 或 source，说明素材来源`});
    }

    if (license && isNcLicense(license)) {
      hints.push({rule: 'manifest-license-nc', msg: `${label} 的许可 ${license} 含 NC 限制；确认当前项目用途属于许可允许的非商用范围`});
    }
  });

  return {schema: info.schema, errors, hints};
}

const IGNORED_SIBLING_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

/**
 * 校验清单条目的文件是否存在，并提示清单所在目录中未登记的同级文件。
 * availableFiles 是相对清单目录的路径列表（纯函数，不读文件系统）。
 */
export function checkManifestFiles(manifest, availableFiles, {manifestFile = 'manifest.json'} = {}) {
  const errors = [];
  const hints = [];
  const info = readManifestEntries(manifest);
  if (info.error) {
    errors.push({rule: 'manifest-schema', msg: info.error});
    return {errors, hints};
  }
  if (!Array.isArray(availableFiles)) {
    errors.push({rule: 'manifest-files-input', msg: 'availableFiles 必须是路径数组'});
    return {errors, hints};
  }

  const available = new Set();
  for (const candidate of availableFiles) {
    if (typeof candidate !== 'string') continue;
    const raw = candidate.trim();
    if (!raw || /[\\/]$/.test(raw)) continue;
    const normalized = normalizeManifestPath(raw);
    if (normalized) available.add(normalized);
  }

  const registered = new Set();
  const reportedMissing = new Set();
  info.entries.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const normalized = normalizeManifestPath(entry.file);
    if (!normalized) return;
    registered.add(normalized);
    if (!available.has(normalized) && !reportedMissing.has(normalized)) {
      reportedMissing.add(normalized);
      errors.push({rule: 'manifest-file-missing', msg: `${info.schema}[${index}] 登记的 ${normalized} 不存在`});
    }
  });

  const normalizedManifestFile = normalizeManifestPath(manifestFile) ?? 'manifest.json';
  for (const file of [...available].sort()) {
    if (file.includes('/') || file === normalizedManifestFile) continue;
    const base = file.split('/').pop();
    if (base.startsWith('.') || IGNORED_SIBLING_FILES.has(base.toLowerCase())) continue;
    if (!registered.has(file)) {
      hints.push({rule: 'manifest-unregistered', msg: `${base} 在清单目录中存在，但没有登记`});
    }
  }

  return {errors, hints};
}

/** 确保含素材的 public 子目录存在清单，防止删掉 manifest.json 后绕过检查。 */
export function checkManifestCoverage(buckets) {
  const errors = [];
  for (const bucket of buckets ?? []) {
    if (!bucket || typeof bucket !== 'object') continue;
    if (!bucket.hasManifest && Array.isArray(bucket.files) && bucket.files.length > 0) {
      errors.push({rule: 'manifest-missing', msg: `${bucket.label}: 目录内存在文件，但缺少 manifest.json`});
    }
  }
  return errors;
}

const DETERMINISM_RULES = [
  {rule: 'determinism', re: /\bMath\.random\s*\(/, msg: 'Math.random() 会让逐帧渲染不确定'},
  {rule: 'determinism', re: /\bDate\.now\s*\(|\bnew\s+Date\s*\(/, msg: 'Date 读取实时时间会让渲染不确定'},
  {rule: 'css-animation', re: /\b(?:transition|animation)\s*:|@keyframes\b/, msg: 'CSS transition/animation 不会按帧渲染，动画必须来自 useCurrentFrame()'},
];

/** 确定性扫描：返回带行号的错误；所在行含 check-ignore 注释则跳过 */
export function scanDeterminism(file, text) {
  const errors = [];
  text.split('\n').forEach((line, i) => {
    if (line.includes('check-ignore')) return;
    for (const r of DETERMINISM_RULES) {
      if (r.re.test(line)) errors.push({rule: r.rule, msg: `${file}:${i + 1} ${r.msg}`});
    }
  });
  return errors;
}

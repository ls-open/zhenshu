// 脚本共用的小工具：参数解析、定位 ffmpeg/ffprobe。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * 解析 `--key value` / `--key=value` 与位置参数。
 * valueOpts 里的选项必须带值；flagOpts 里的选项是开关；其余 --xxx 报错。
 */
export function parseArgs(argv, valueOpts = [], flagOpts = []) {
  const values = {};
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
    if (eq >= 0) {
      if (!valueOpts.includes(name)) throw new Error(`未知参数: --${name}`);
      values[name] = a.slice(eq + 1);
    } else if (valueOpts.includes(name)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`--${name} 需要一个值`);
      values[name] = v;
      i++;
    } else if (flagOpts.includes(name)) {
      flags[name] = true;
    } else {
      throw new Error(`未知参数: --${name}`);
    }
  }
  return {values, flags, positional};
}

/** 优先用 npm 为当前平台安装的 Remotion 合成器，找不到再退回 PATH 里的 ffmpeg/ffprobe。 */
export function findBin(name, {root = ROOT, platform = process.platform, fsImpl = fs, env = process.env} = {}) {
  const scope = path.join(root, 'node_modules', '@remotion');
  try {
    const executable = platform === 'win32' ? `${name}.exe` : name;
    const packages = fsImpl.readdirSync(scope, {withFileTypes: true})
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('compositor-'))
      .map((entry) => entry.name)
      .sort();
    for (const packageName of packages) {
      const dir = path.join(scope, packageName);
      const local = path.join(dir, executable);
      if (!fsImpl.existsSync(local)) continue;
      const localEnv = {...env};
      if (platform === 'linux') {
        localEnv.LD_LIBRARY_PATH = [dir, env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
      } else if (platform === 'darwin') {
        localEnv.DYLD_LIBRARY_PATH = [dir, env.DYLD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
      }
      return {cmd: local, env: localEnv};
    }
  } catch {
    // 依赖目录或平台包不可用时，退回系统 PATH。
  }
  return {cmd: name, env: {...env}};
}

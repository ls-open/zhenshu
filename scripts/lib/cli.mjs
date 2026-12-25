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

/** 优先用项目里的 Remotion 合成器二进制，找不到就退回 PATH 里的 ffmpeg/ffprobe（如系统已装）。 */
export function findBin(name) {
  const dir = path.join(ROOT, 'node_modules', '@remotion', 'compositor-linux-x64-gnu');
  const local = path.join(dir, name);
  if (fs.existsSync(local)) {
    return {cmd: local, env: {...process.env, LD_LIBRARY_PATH: `${dir}:${process.env.LD_LIBRARY_PATH ?? ''}`}};
  }
  return {cmd: name, env: {...process.env}};
}

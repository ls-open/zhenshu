// 同一台机器、同一用户的多个渲染进程共享并发容量；自动模式为后来者保留空间。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {calculateAvailableRenderCapacity, getSystemResources} from './render-profile.mjs';

const STATE_FILE = 'render-reservations.json';
const LOCK_FILE = 'render-reservations.lock';
const STALE_LOCK_MS = 30_000;
const RESERVATION_TTL_MS = 6 * 60 * 60 * 1000;
const LOCK_WAIT_MS = 5_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 跨仓库、跨工作树共享的状态目录。可用环境变量为自动化或隔离测试改位置。 */
export function getRenderSchedulerStateDir({
  env = process.env,
  tmpdir = os.tmpdir(),
  uid = typeof process.getuid === 'function' ? process.getuid() : null,
  username,
} = {}) {
  const override = env?.VIDEO_STUDIO_RENDER_STATE_DIR;
  if (typeof override === 'string' && override.trim()) return path.resolve(override.trim());
  const fallbackName = username ?? os.userInfo().username;
  const owner = uid === null ? String(fallbackName || 'user').replace(/[^a-zA-Z0-9._-]/g, '_') : String(uid);
  return path.join(tmpdir, `video-studio-render-scheduler-${owner}`);
}

export function isProcessAlive(pid, kill = process.kill) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function readState(statePath, {now = Date.now(), isAlive = isProcessAlive, hostname = os.hostname()} = {}) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return {version: 1, reservations: []};
  }
  const reservations = Array.isArray(parsed?.reservations) ? parsed.reservations : [];
  return {
    version: 1,
    reservations: reservations.filter((item) => {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string') return false;
      if (!Number.isSafeInteger(item.pid) || item.pid <= 0) return false;
      if (!Number.isSafeInteger(item.slots) || item.slots <= 0) return false;
      if (!Number.isFinite(item.startedAt) || now - item.startedAt > RESERVATION_TTL_MS) return false;
      if (item.hostname === hostname) return isAlive(item.pid);
      return true;
    }),
  };
}

function writeState(statePath, state) {
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

async function acquireLock(lockPath, {now = Date.now, sleepFn = sleep} = {}) {
  const deadline = now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, `${process.pid}\n`, 'utf8');
      fs.closeSync(fd);
      return;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        const stat = fs.statSync(lockPath);
        if (now() - stat.mtimeMs > STALE_LOCK_MS) {
          fs.rmSync(lockPath, {force: true});
          continue;
        }
      } catch (statError) {
        if (statError?.code === 'ENOENT') continue;
      }
      if (now() >= deadline) throw new Error('等待渲染调度锁超时');
      await sleepFn(20);
    }
  }
}

async function withStateLock(stateDir, callback) {
  fs.mkdirSync(stateDir, {recursive: true});
  const statePath = path.join(stateDir, STATE_FILE);
  const lockPath = path.join(stateDir, LOCK_FILE);
  await acquireLock(lockPath);
  try {
    return await callback(statePath);
  } finally {
    fs.rmSync(lockPath, {force: true});
  }
}

/**
 * 获取一组渲染槽位。auto 模式最多拿机器当前容量的一半，留出空间给随后到达的渲染；
 * 显式并发数必须整体满足，否则排队等待。返回 null 表示超过 maxWaitMs。
 */
export async function reserveRenderSlots({
  stateDir = getRenderSchedulerStateDir(),
  composition,
  requested = 'auto',
  pid = process.pid,
  getResources = getSystemResources,
  capacityOf = calculateAvailableRenderCapacity,
  isAlive = isProcessAlive,
  pollIntervalMs = 500,
  maxWaitMs = Number.POSITIVE_INFINITY,
  onWait = () => {},
  now = Date.now,
  sleepFn = sleep,
  hostname = os.hostname(),
} = {}) {
  if (typeof stateDir !== 'string' || !stateDir.trim()) throw new TypeError('stateDir 必须是非空路径');
  const explicit = requested === 'auto' || requested === undefined || requested === null ? null : Number(requested);
  if (explicit !== null && (!Number.isSafeInteger(explicit) || explicit <= 0)) {
    throw new RangeError(`requested 必须是正整数或 auto，收到 ${requested}`);
  }
  const deadline = now() + maxWaitMs;
  let announcedWait = false;

  for (;;) {
    const outcome = await withStateLock(stateDir, async (statePath) => {
      const state = readState(statePath, {now: now(), isAlive, hostname});
      const resources = getResources();
      const capacity = Math.max(0, Math.floor(capacityOf(resources)));
      const occupied = state.reservations.reduce((sum, item) => sum + item.slots, 0);
      const available = Math.max(0, capacity - occupied);
      const fairShare = Math.max(1, Math.ceil(capacity / 2));
      const slots = explicit === null ? Math.min(fairShare, available) : (available >= explicit ? explicit : 0);
      if (slots <= 0) return {capacity, occupied, reservation: null};
      const reservation = {
        id: crypto.randomUUID(),
        pid,
        hostname,
        composition,
        slots,
        requested: explicit === null ? 'auto' : explicit,
        startedAt: now(),
      };
      state.reservations.push(reservation);
      writeState(statePath, state);
      return {capacity, occupied, reservation};
    });

    if (outcome.reservation) return {...outcome.reservation, capacity: outcome.capacity, occupiedBefore: outcome.occupied};
    if (!announcedWait) {
      announcedWait = true;
      onWait({...outcome, requested});
    }
    if (now() >= deadline) return null;
    await sleepFn(pollIntervalMs);
  }
}

export async function releaseRenderSlots({
  stateDir = getRenderSchedulerStateDir(),
  id,
  now = Date.now,
  isAlive = isProcessAlive,
} = {}) {
  if (typeof stateDir !== 'string' || !stateDir.trim() || !id) return false;
  return withStateLock(stateDir, async (statePath) => {
    if (!fs.existsSync(statePath)) return false;
    const state = readState(statePath, {now: now(), isAlive});
    const next = state.reservations.filter((item) => item.id !== id);
    const removed = next.length !== state.reservations.length;
    if (removed) writeState(statePath, {...state, reservations: next});
    return removed;
  });
}

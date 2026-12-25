import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getRenderSchedulerStateDir,
  releaseRenderSlots,
  reserveRenderSlots,
} from '../scripts/lib/render-scheduler.mjs';

const makeStateDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'render-scheduler-'));
const cleanup = (stateDir) => fs.rmSync(stateDir, {recursive: true, force: true});

test('scheduler: 默认状态目录按机器临时目录与用户隔离，并允许显式覆盖', () => {
  const tmpdir = path.join(os.tmpdir(), 'render-state-root');
  assert.equal(
    getRenderSchedulerStateDir({env: {}, tmpdir, uid: 503, username: 'ignored'}),
    path.join(tmpdir, 'video-studio-render-scheduler-503'),
  );
  assert.equal(
    getRenderSchedulerStateDir({env: {}, tmpdir, uid: null, username: 'name with spaces'}),
    path.join(tmpdir, 'video-studio-render-scheduler-name_with_spaces'),
  );
  assert.equal(
    getRenderSchedulerStateDir({env: {VIDEO_STUDIO_RENDER_STATE_DIR: './custom-state'}, tmpdir, uid: 503}),
    path.resolve('./custom-state'),
  );
});

test('scheduler: 自动模式把机器容量公平分给同时到达的渲染', async () => {
  const stateDir = makeStateDir();
  try {
    const options = {
      stateDir,
      composition: 'demo',
      requested: 'auto',
      getResources: () => ({}),
      capacityOf: () => 3,
      isAlive: () => true,
      pollIntervalMs: 1,
    };
    const [first, second] = await Promise.all([
      reserveRenderSlots(options),
      reserveRenderSlots({...options, composition: 'demo-2'}),
    ]);
    assert.deepEqual([first.slots, second.slots].sort((a, b) => a - b), [1, 2]);
    assert.equal(first.capacity, 3);

    let waitCalls = 0;
    const third = await reserveRenderSlots({
      ...options,
      composition: 'demo-3',
      maxWaitMs: 0,
      onWait: () => { waitCalls += 1; },
    });
    assert.equal(third, null);
    assert.equal(waitCalls, 1);

    assert.equal(await releaseRenderSlots({stateDir, id: first.id}), true);
    const fourth = await reserveRenderSlots({...options, composition: 'demo-4'});
    assert.equal(fourth.slots, 2);
    assert.equal(await releaseRenderSlots({stateDir, id: second.id}), true);
    assert.equal(await releaseRenderSlots({stateDir, id: fourth.id}), true);
    const state = JSON.parse(fs.readFileSync(path.join(stateDir, 'render-reservations.json'), 'utf8'));
    assert.deepEqual(state.reservations, []);
  } finally {
    cleanup(stateDir);
  }
});

test('scheduler: 显式并发整体预约，容量不足时等待，释放后可继续', async () => {
  const stateDir = makeStateDir();
  try {
    const base = {
      stateDir,
      requested: 2,
      getResources: () => ({}),
      capacityOf: () => 3,
      isAlive: () => true,
      pollIntervalMs: 1,
    };
    const first = await reserveRenderSlots({...base, composition: 'explicit-a'});
    assert.equal(first.slots, 2);
    const blocked = await reserveRenderSlots({...base, composition: 'explicit-b', maxWaitMs: 0});
    assert.equal(blocked, null);
    await releaseRenderSlots({stateDir, id: first.id});
    const next = await reserveRenderSlots({...base, composition: 'explicit-b'});
    assert.equal(next.slots, 2);
    await releaseRenderSlots({stateDir, id: next.id});
  } finally {
    cleanup(stateDir);
  }
});

test('scheduler: 清理已退出进程留下的预约并重新分配容量', async () => {
  const stateDir = makeStateDir();
  try {
    fs.writeFileSync(path.join(stateDir, 'render-reservations.json'), JSON.stringify({
      version: 1,
      reservations: [{
        id: 'dead-render',
        pid: 987654,
        hostname: os.hostname(),
        composition: 'crashed',
        slots: 2,
        requested: 'auto',
        startedAt: Date.now(),
      }],
    }));
    const reservation = await reserveRenderSlots({
      stateDir,
      composition: 'after-crash',
      requested: 'auto',
      getResources: () => ({}),
      capacityOf: () => 3,
      isAlive: (pid) => pid === process.pid,
      pollIntervalMs: 1,
    });
    assert.equal(reservation.slots, 2);
    const state = JSON.parse(fs.readFileSync(path.join(stateDir, 'render-reservations.json'), 'utf8'));
    assert.equal(state.reservations.length, 1);
    assert.equal(state.reservations[0].id, reservation.id);
    await releaseRenderSlots({stateDir, id: reservation.id});
  } finally {
    cleanup(stateDir);
  }
});

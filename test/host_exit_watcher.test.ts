import test from 'node:test';
import assert from 'node:assert/strict';
import { HostExitWatcher } from '../src/watchers/host_exit_watcher.js';

test('HostExitWatcher', async (t) => {
  await t.test('does not fire before host has been seen alive', async () => {
    let exited = 0;
    const watcher = new HostExitWatcher({
      isAlive: async () => false,
      onHostExited: () => {
        exited++;
      },
      missThreshold: 2,
    });

    await watcher.tick();
    await watcher.tick();
    await watcher.tick();
    assert.equal(exited, 0);
  });

  await t.test('resets miss counter after a single transient miss', async () => {
    const states = [true, false, true, false, true];
    let idx = 0;
    let exited = 0;
    const watcher = new HostExitWatcher({
      isAlive: async () => states[idx++] ?? true,
      onHostExited: () => {
        exited++;
      },
      missThreshold: 2,
    });

    for (let i = 0; i < states.length; i++) {
      await watcher.tick();
    }
    assert.equal(exited, 0);
  });

  await t.test('fires onHostExited exactly once after consecutive misses once host was alive', async () => {
    const states = [true, true, false, false, false];
    let idx = 0;
    let exited = 0;
    const watcher = new HostExitWatcher({
      isAlive: async () => states[idx++] ?? false,
      onHostExited: () => {
        exited++;
      },
      missThreshold: 2,
    });

    for (let i = 0; i < states.length; i++) {
      await watcher.tick();
    }
    assert.equal(exited, 1);
  });
});

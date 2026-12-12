import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from '../src/queue.ts';

describe('TaskQueue', () => {
  it('executes concurrent tasks in strict FIFO order and tracks pendingCount', async () => {
    const queue = new TaskQueue();
    const order: string[] = [];
    const seenPending: number[] = [];

    const p1 = queue.enqueue('t1', async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push('t1');
      return 1;
    });
    const p2 = queue.enqueue('t2', async () => {
      seenPending.push(queue.pendingCount);
      order.push('t2');
      return 2;
    });
    const p3 = queue.enqueue('t3', async () => {
      seenPending.push(queue.pendingCount);
      order.push('t3');
      return 3;
    });

    assert.equal(queue.isBusy, true);
    assert.equal(queue.pendingCount, 3);

    const results = await Promise.all([p1, p2, p3]);
    assert.deepEqual(results, [1, 2, 3]);
    assert.deepEqual(order, ['t1', 't2', 't3']);
    assert.deepEqual(seenPending, [1, 0]);
    assert.equal(queue.isBusy, false);
    assert.equal(queue.pendingCount, 0);
  });

  it('continues processing subsequent tasks when an earlier task rejects', async () => {
    const queue = new TaskQueue();

    const p1 = queue.enqueue('fail', async () => {
      throw new Error('boom');
    });
    const p2 = queue.enqueue('ok', async () => 'recovered');

    await assert.rejects(p1, /boom/);
    assert.equal(await p2, 'recovered');
    assert.equal(queue.isBusy, false);
  });
});

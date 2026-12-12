import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StateStore } from '../src/state.ts';

describe('StateStore', () => {
  it('persists mappings atomically and looks up by conversationId or topicId', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-state-'));
    try {
      const file = join(dir, 'nested', 'state.json');
      const store = new StateStore(file);
      await store.load();

      await store.upsertMapping({
        conversationId: 'conv-1',
        topicId: 101,
        title: 'New Chat',
        titleSynced: false,
        archived: false,
      });

      const reopened = new StateStore(file);
      await reopened.load();

      assert.equal(reopened.getByConversation('conv-1')?.topicId, 101);
      assert.equal(reopened.getByTopic(101)?.conversationId, 'conv-1');
      assert.equal(reopened.listActive().length, 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('syncs title once and archives by topicId without deleting the record', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-state-'));
    try {
      const file = join(dir, 'state.json');
      const store = new StateStore(file);
      await store.load();

      await store.upsertMapping({
        conversationId: 'conv-2',
        topicId: 202,
        title: 'New Chat',
        titleSynced: false,
        archived: false,
      });

      await store.markTitleSynced('conv-2', 'Fix Auth');
      assert.equal(store.getByConversation('conv-2')?.title, 'Fix Auth');
      assert.equal(store.getByConversation('conv-2')?.titleSynced, true);

      await store.archiveByTopic(202);
      const archived = store.getByConversation('conv-2');
      assert.ok(archived);
      assert.equal(archived.archived, true);
      assert.equal(store.getByTopic(202), undefined);
      assert.equal(store.listActive().length, 0);

      // Recreating a topic for the same conversation updates topicId cleanly
      await store.upsertMapping({
        conversationId: 'conv-2',
        topicId: 303,
        title: 'Fix Auth',
        titleSynced: true,
        archived: false,
      });
      assert.equal(store.getByConversation('conv-2')?.topicId, 303);
      assert.equal(store.getByTopic(303)?.archived, false);

      // Rekeying draft conversationId to real UUID preserves topicId
      await store.rekeyConversation('conv-2', 'real-uuid-123');
      assert.equal(store.getByConversation('conv-2'), undefined);
      assert.equal(store.getByConversation('real-uuid-123')?.topicId, 303);
      assert.equal(store.getByTopic(303)?.conversationId, 'real-uuid-123');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('tracks, deduplicates, persists, and clears General-topic message IDs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-state-gen-'));
    try {
      const file = join(dir, 'state.json');
      const store = new StateStore(file);
      await store.load();

      await store.addGeneralMessageId(10);
      await store.addGeneralMessageId(20);
      await store.addGeneralMessageId(10);
      await store.addGeneralMessageId(-5);
      assert.deepEqual(store.getGeneralMessageIds(), [10, 20]);

      const reopened = new StateStore(file);
      await reopened.load();
      assert.deepEqual(reopened.getGeneralMessageIds(), [10, 20]);

      await reopened.clearGeneralMessageIds();
      assert.deepEqual(reopened.getGeneralMessageIds(), []);

      const afterClear = new StateStore(file);
      await afterClear.load();
      assert.deepEqual(afterClear.getGeneralMessageIds(), []);

      // Concurrent writes coalesce safely without temp-file collisions
      await Promise.all(Array.from({ length: 20 }, (_, i) => reopened.addGeneralMessageId(100 + i)));
      const afterBurst = new StateStore(file);
      await afterBurst.load();
      assert.equal(afterBurst.getGeneralMessageIds().length, 20);
      assert.equal(afterBurst.getGeneralMessageIds()[0], 100);
      assert.equal(afterBurst.getGeneralMessageIds()[19], 119);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

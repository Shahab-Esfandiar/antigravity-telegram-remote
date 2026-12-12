import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findDeletedMappings } from '../src/telegram/topics.ts';
import type { TopicMapping } from '../src/state.ts';

const mk = (conversationId: string, topicId: number): TopicMapping => ({
  conversationId,
  topicId,
  title: conversationId,
  titleSynced: true,
  archived: false,
});

describe('findDeletedMappings', () => {
  it('reports a mapping only after two consecutive misses and resets when the chat reappears', () => {
    const misses = new Map<string, number>();
    const active = [mk('a', 1), mk('b', 2), mk('draft-1', 3)];

    assert.deepEqual(findDeletedMappings(active, new Set(['a']), misses), []);
    assert.deepEqual(findDeletedMappings(active, new Set(['a', 'b']), misses), []);
    assert.deepEqual(findDeletedMappings(active, new Set(['a']), misses), []);
    assert.deepEqual(
      findDeletedMappings(active, new Set(['a']), misses).map((m) => m.conversationId),
      ['b'],
    );
  });

  it('never deletes when the live set is unreadable or empty', () => {
    const misses = new Map<string, number>();
    const active = [mk('a', 1)];
    for (let i = 0; i < 4; i++) {
      assert.deepEqual(findDeletedMappings(active, null, misses), []);
      assert.deepEqual(findDeletedMappings(active, new Set(), misses), []);
    }
  });
});

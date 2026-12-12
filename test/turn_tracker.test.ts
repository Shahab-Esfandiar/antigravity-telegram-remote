import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hashTurnText, waitForTurnCompletion, type TurnPollState } from '../src/cdp/turn_tracker.ts';

describe('turn_tracker', () => {
  it('never returns a stale previous reply even when idle immediately', async () => {
    const prevText = 'Previous assistant reply';
    const prevHash = hashTurnText(prevText);
    let clock = 0;
    let call = 0;

    const states: TurnPollState[] = [
      { isGenerating: false, assistantTurnCount: 2, lastAssistantText: prevText, lastAssistantHash: prevHash, modal: null },
      { isGenerating: true, assistantTurnCount: 2, lastAssistantText: prevText, lastAssistantHash: prevHash, modal: null },
      { isGenerating: false, assistantTurnCount: 3, lastAssistantText: 'Fresh reply', lastAssistantHash: hashTurnText('Fresh reply'), modal: null },
    ];

    const res = await waitForTurnCompletion({
      before: { assistantTurnCount: 2, lastAssistantHash: prevHash, capturedAt: 0 },
      poll: async () => states[Math.min(call++, states.length - 1)],
      pollIntervalMs: 500,
      sleep: async (ms) => { clock += ms; },
      now: () => clock,
    });

    assert.equal(res.status, 'completed');
    if (res.status === 'completed') {
      assert.equal(res.text, 'Fresh reply');
      assert.equal(res.snapshot.assistantTurnCount, 3);
    }
  });

  it('returns fast replies (<500ms) when fingerprint already advanced', async () => {
    const prevHash = hashTurnText('Old');
    const res = await waitForTurnCompletion({
      before: { assistantTurnCount: 1, lastAssistantHash: prevHash, capturedAt: 0 },
      poll: async () => ({
        isGenerating: false,
        assistantTurnCount: 2,
        lastAssistantText: 'Instant reply',
        lastAssistantHash: hashTurnText('Instant reply'),
        modal: null,
      }),
      sleep: async () => {},
      now: () => 100,
    });

    assert.equal(res.status, 'completed');
    if (res.status === 'completed') assert.equal(res.text, 'Instant reply');
  });

  it('fires onStatus every statusIntervalMs while generating and handles modal interruption', async () => {
    const prevHash = hashTurnText('Old');
    let clock = 0;
    let step = 0;
    const statusTicks: number[] = [];

    const res = await waitForTurnCompletion({
      before: { assistantTurnCount: 1, lastAssistantHash: prevHash, capturedAt: 0 },
      poll: async () => {
        step++;
        if (step <= 12) {
          return { isGenerating: true, assistantTurnCount: 1, lastAssistantText: 'Old', lastAssistantHash: prevHash, modal: null };
        }
        return {
          isGenerating: false,
          assistantTurnCount: 1,
          lastAssistantText: 'Old',
          lastAssistantHash: prevHash,
          modal: { header: 'Pick one', options: ['Red', 'Blue'], hasWriteIn: false },
        };
      },
      pollIntervalMs: 1000,
      statusIntervalMs: 5000,
      onStatus: (sec) => { statusTicks.push(sec); },
      sleep: async (ms) => { clock += ms; },
      now: () => clock,
    });

    assert.equal(res.status, 'modal');
    assert.deepEqual(statusTicks, [5, 10]);
  });

  it('returns timeout when generation exceeds timeoutMs', async () => {
    const prevHash = hashTurnText('Old');
    let clock = 0;

    const res = await waitForTurnCompletion({
      before: { assistantTurnCount: 1, lastAssistantHash: prevHash, capturedAt: 0 },
      poll: async () => ({
        isGenerating: true,
        assistantTurnCount: 1,
        lastAssistantText: 'Old',
        lastAssistantHash: prevHash,
        modal: null,
      }),
      timeoutMs: 3000,
      pollIntervalMs: 1000,
      sleep: async (ms) => { clock += ms; },
      now: () => clock,
    });

    assert.equal(res.status, 'timeout');
  });

  it('yields permission when a permission card interrupts the turn', async () => {
    const prevHash = hashTurnText('Old');
    const res = await waitForTurnCompletion({
      before: { assistantTurnCount: 1, lastAssistantHash: prevHash, capturedAt: 0 },
      poll: async () => ({
        isGenerating: true,
        assistantTurnCount: 1,
        lastAssistantText: 'Old',
        lastAssistantHash: prevHash,
        modal: null,
        permission: {
          header: 'Run npm test?',
          actions: [{ label: 'Allow Once', role: 'allow' }, { label: 'Deny', role: 'deny' }],
        },
      }),
      sleep: async () => {},
      now: () => 100,
    });

    assert.equal(res.status, 'permission');
    if (res.status === 'permission') {
      assert.equal(res.permission.header, 'Run npm test?');
    }
  });

  it('yields modal even while isGenerating is true', async () => {
    const prevHash = hashTurnText('Old');
    const res = await waitForTurnCompletion({
      before: { assistantTurnCount: 1, lastAssistantHash: prevHash, capturedAt: 0 },
      poll: async () => ({
        isGenerating: true,
        assistantTurnCount: 1,
        lastAssistantText: 'Old',
        lastAssistantHash: prevHash,
        modal: { header: 'Pick one', options: ['A', 'B'], hasWriteIn: false },
      }),
      sleep: async () => {},
      now: () => 100,
    });

    assert.equal(res.status, 'modal');
  });
});

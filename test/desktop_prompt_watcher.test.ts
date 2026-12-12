import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DesktopPromptWatcher, type DetectedDesktopPrompt } from '../src/watchers/desktop_prompt_watcher.ts';

describe('DesktopPromptWatcher', () => {
  it('waits >=20s before notifying and notifies only once while open', async () => {
    let clock = 0;
    const due: DetectedDesktopPrompt[] = [];
    const prompt: DetectedDesktopPrompt = {
      kind: 'permission',
      header: 'Run curl.exe?',
      actions: [{ label: 'Allow', role: 'allow' }, { label: 'Deny', role: 'deny' }],
      conversationId: 'conv-1',
      conversationTitle: 'Auth Fix',
    };

    const watcher = new DesktopPromptWatcher({
      delayMs: 20_000,
      now: () => clock,
      detectPrompt: async () => prompt,
      isBusy: () => false,
      onPromptDue: async (p) => { due.push(p); },
      onResolvedOnDesktop: async () => {},
    });

    await watcher.tick();
    clock = 19_000;
    await watcher.tick();
    assert.equal(due.length, 0);

    clock = 20_000;
    await watcher.tick();
    assert.equal(due.length, 1);

    clock = 30_000;
    await watcher.tick();
    assert.equal(due.length, 1);
  });

  it('calls onResolvedOnDesktop unless resolved by Telegram first', async () => {
    let clock = 0;
    let current: DetectedDesktopPrompt | null = {
      kind: 'modal',
      header: 'Pick color',
      actions: [],
      options: ['Red', 'Blue'],
      conversationId: 'conv-1',
    };
    let desktopResolved = 0;
    let sentId = '';

    const watcher = new DesktopPromptWatcher({
      delayMs: 20_000,
      now: () => clock,
      detectPrompt: async () => current,
      isBusy: () => false,
      onPromptDue: async (p) => { sentId = p.requestId; },
      onResolvedOnDesktop: async () => { desktopResolved++; },
    });

    await watcher.tick();
    clock = 20_000;
    await watcher.tick();
    assert.ok(sentId);

    // Desktop resolves first
    current = null;
    await watcher.tick();
    assert.equal(desktopResolved, 1);

    // Telegram resolves first -> suppresses onResolvedOnDesktop
    clock = 30_000;
    current = { kind: 'permission', header: 'Run test?', actions: [{ label: 'Allow', role: 'allow' }] };
    await watcher.tick();
    clock = 50_000;
    await watcher.tick();
    watcher.markResolvedByTelegram(watcher.getActiveRequestId()!);
    current = null;
    await watcher.tick();
    assert.equal(desktopResolved, 1);
  });

  it('defers while isBusy() is true and resets timer when prompt changes', async () => {
    let clock = 0;
    let busy = true;
    const due: string[] = [];
    let current: DetectedDesktopPrompt = { kind: 'permission', header: 'First', actions: [{ label: 'Allow', role: 'allow' }] };

    const watcher = new DesktopPromptWatcher({
      delayMs: 20_000,
      now: () => clock,
      detectPrompt: async () => current,
      isBusy: () => busy,
      onPromptDue: async (p) => { due.push(p.header); },
      onResolvedOnDesktop: async () => {},
    });

    await watcher.tick();
    clock = 25_000;
    await watcher.tick();
    assert.equal(due.length, 0);

    busy = false;
    await watcher.tick(); // first seen while not busy at t=25s
    clock = 35_000;
    current = { kind: 'permission', header: 'Second', actions: [{ label: 'Allow', role: 'allow' }] };
    await watcher.tick(); // changed -> timer resets to t=35s
    clock = 45_000;
    await watcher.tick();
    assert.equal(due.length, 0);

    clock = 55_000;
    await watcher.tick();
    assert.deepEqual(due, ['Second']);
  });

  it('suppresses duplicate notification when prompt was already surfaced inline', async () => {
    let clock = 0;
    const due: string[] = [];
    let current: DetectedDesktopPrompt | null = {
      kind: 'modal',
      header: 'Pick color',
      actions: [],
      options: ['Red', 'Blue'],
    };

    const watcher = new DesktopPromptWatcher({
      delayMs: 20_000,
      now: () => clock,
      detectPrompt: async () => current,
      isBusy: () => false,
      onPromptDue: async (p) => { due.push(p.header); },
      onResolvedOnDesktop: async () => {},
    });

    watcher.suppressPrompt(current);
    await watcher.tick();
    clock = 30_000;
    await watcher.tick();
    assert.equal(due.length, 0);

    // Once cleared, a new prompt notifies normally
    current = null;
    await watcher.tick();
    current = { kind: 'modal', header: 'New question', actions: [], options: ['Yes', 'No'] };
    clock = 31_000;
    await watcher.tick();
    clock = 51_000;
    await watcher.tick();
    assert.deepEqual(due, ['New question']);
  });

  it('retries on the next tick when onPromptDue rejects', async () => {
    let clock = 0;
    let attempts = 0;
    const delivered: string[] = [];
    const prompt: DetectedDesktopPrompt = {
      kind: 'permission',
      header: 'Run git status?',
      actions: [{ label: 'Allow', role: 'allow' }],
      conversationId: 'conv-retry',
    };

    const watcher = new DesktopPromptWatcher({
      delayMs: 10_000,
      now: () => clock,
      detectPrompt: async () => prompt,
      isBusy: () => false,
      onPromptDue: async (p) => {
        attempts++;
        if (attempts === 1) throw new Error('Transient Telegram error');
        delivered.push(p.header);
      },
      onResolvedOnDesktop: async () => {},
    });

    await watcher.tick();
    clock = 10_000;
    await watcher.tick();
    assert.equal(attempts, 1);
    assert.equal(delivered.length, 0);

    clock = 12_000;
    await watcher.tick();
    assert.equal(attempts, 2);
    assert.deepEqual(delivered, ['Run git status?']);
  });
});

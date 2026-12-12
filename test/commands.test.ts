import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildControlPanelKeyboard,
  buildModePanel,
  buildModelListPanel,
  buildModelTiersPanel,
  MENU_COMMANDS,
} from '../src/telegram/commands.ts';

describe('commands', () => {
  it('exposes /btw and omits /new from Telegram menu commands', () => {
    const names: string[] = MENU_COMMANDS.map((c) => c.command);
    assert.equal(names.includes('btw'), true);
    assert.equal(names.includes('new'), false);
  });

  it('builds main control panel without New Chat button', () => {
    const kb = buildControlPanelKeyboard();
    const callbacks = kb.inline_keyboard
      .flat()
      .map((btn) => ('callback_data' in btn ? btn.callback_data : undefined))
      .filter(Boolean);

    assert.equal(callbacks.includes('menu:new'), false);
    for (const expected of [
      'menu:chats',
      'menu:model',
      'menu:mode',
      'menu:quota',
      'menu:accounts',
      'menu:screenshot',
      'menu:status',
    ]) {
      assert.equal(callbacks.includes(expected), true, `Missing ${expected} button`);
    }
  });

  it('builds in-place mode panel with exactly 3 modes marking only the active one', () => {
    const { html, kb } = buildModePanel('Request Review');
    assert.equal(html.includes('<code>Request Review</code>'), true);
    const buttons = kb.inline_keyboard.flat();
    assert.deepEqual(
      buttons.map((b) => ('callback_data' in b ? b.callback_data : '')),
      ['mode:set:request_review', 'mode:set:auto', 'mode:set:turbo'],
    );
    assert.deepEqual(buttons.map((b) => b.text), ['✅ 🔒 Request Review', '⚡ Auto', '🚀 Turbo']);
  });

  it('builds in-place model list and tier panels marking active model and tier', () => {
    const groups = [
      { baseName: 'Gemini 4 Neon', tiers: ['Low', 'Medium', 'High', 'Extra High'], isCurrent: false },
      {
        baseName: 'Orchestrator (Gemini 4 Neon)',
        tiers: ['Low', 'Medium', 'High', 'Extra High'],
        isCurrent: true,
        activeTier: 'High',
      },
    ];
    const list = buildModelListPanel('Orchestrator Gemini 4 Neon High', groups);
    const listBtns = list.kb.inline_keyboard.flat();
    assert.equal(listBtns[0].text, 'Gemini 4 Neon');
    assert.equal(listBtns[1].text, '✅ Orchestrator (Gemini 4 Neon)');

    const tiers = buildModelTiersPanel('Orchestrator Gemini 4 Neon High', 1, groups[1]);
    const tierBtns = tiers.kb.inline_keyboard.flat();
    assert.equal(tierBtns.filter((b) => b.text.startsWith('✅')).length, 1);
    assert.equal(tierBtns.some((b) => b.text === '✅ High'), true);
    assert.equal(tierBtns.some((b) => 'callback_data' in b && b.callback_data === 'menu:model'), true);
  });
});

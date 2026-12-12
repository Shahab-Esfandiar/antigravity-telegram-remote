import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RESERVED_BOT_COMMANDS, routeIncomingMessage } from '../src/telegram/router.ts';

describe('router', () => {
  const base = { allowedUserId: 100, forumChatId: -100999 };

  it('ignores unauthorized users and redirects allowed user in private DM', () => {
    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 999, chatId: -100999, chatType: 'supergroup', text: 'hi' }),
      { kind: 'ignore' },
    );
    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 100, chatId: 100, chatType: 'private', text: 'hi' }),
      { kind: 'dm_redirect' },
    );
    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 100, chatId: -100888, chatType: 'supergroup', text: 'hi' }),
      { kind: 'ignore' },
    );
  });

  it('routes reserved bot commands vs native Antigravity slash commands vs chat text', () => {
    assert.equal(RESERVED_BOT_COMMANDS.size, 11);
    assert.equal(RESERVED_BOT_COMMANDS.has('new'), false);

    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 100, chatId: -100999, chatType: 'supergroup', text: '/btw side question' }),
      { kind: 'passthrough_slash', text: '/btw side question' },
    );

    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 100, chatId: -100999, chatType: 'supergroup', text: '/skills' }),
      { kind: 'passthrough_slash', text: '/skills' },
    );

    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 100, chatId: -100999, chatType: 'supergroup', text: '/menu' }),
      { kind: 'bot_command', command: 'menu', args: '' },
    );

    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 100, chatId: -100999, chatType: 'supergroup', text: '/quota@MyBot' }),
      { kind: 'bot_command', command: 'quota', args: '' },
    );
    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 100, chatId: -100999, chatType: 'supergroup', text: '/plan fix auth' }),
      { kind: 'passthrough_slash', text: '/plan fix auth' },
    );
    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 100, chatId: -100999, chatType: 'supergroup', text: '   ' }),
      { kind: 'ignore' },
    );
    assert.deepEqual(
      routeIncomingMessage({ ...base, userId: 100, chatId: -100999, chatType: 'supergroup', text: 'Hello agent' }),
      { kind: 'chat_message', text: 'Hello agent' },
    );
  });
});

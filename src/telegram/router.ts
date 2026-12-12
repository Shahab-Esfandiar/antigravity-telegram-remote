export const RESERVED_BOT_COMMANDS = new Set([
  'chats',
  'model',
  'mode',
  'stop',
  'latest',
  'screenshot',
  'status',
  'restart',
  'quota',
  'accounts',
  'menu',
]);

export interface IncomingMessageInput {
  allowedUserId: number;
  forumChatId: number;
  userId?: number;
  chatId?: number;
  chatType?: string;
  text?: string;
}

export type RouteDecision =
  | { kind: 'ignore' }
  | { kind: 'dm_redirect' }
  | { kind: 'bot_command'; command: string; args: string }
  | { kind: 'passthrough_slash'; text: string }
  | { kind: 'chat_message'; text: string };

/** Enforce single-user + Forum group guard and classify commands vs native Antigravity slash pass-through. */
export function routeIncomingMessage(input: IncomingMessageInput): RouteDecision {
  if (input.userId !== input.allowedUserId) {
    return { kind: 'ignore' };
  }
  if (input.chatType === 'private') {
    return { kind: 'dm_redirect' };
  }
  if (input.chatId !== input.forumChatId) {
    return { kind: 'ignore' };
  }

  const text = input.text?.trim() ?? '';
  if (!text) {
    return { kind: 'ignore' };
  }

  const slashMatch = text.match(/^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
  if (slashMatch) {
    const command = slashMatch[1].toLowerCase();
    const args = (slashMatch[2] ?? '').trim();
    if (RESERVED_BOT_COMMANDS.has(command)) {
      return { kind: 'bot_command', command, args };
    }
    return { kind: 'passthrough_slash', text };
  }

  return { kind: 'chat_message', text };
}

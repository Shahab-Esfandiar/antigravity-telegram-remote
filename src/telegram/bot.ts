import { Bot, InlineKeyboard, InputFile } from 'grammy';
import type { AppConfig } from '../config.js';
import type { StateStore } from '../state.js';
import { TaskQueue } from '../queue.js';
import { AntigravityDriver } from '../cdp/driver.js';
import { CdpUnreachableError, closeCdpConnections } from '../cdp/client.js';
import { waitForTurnCompletion, type TurnSnapshot } from '../cdp/turn_tracker.js';
import { DesktopPromptWatcher } from '../watchers/desktop_prompt_watcher.js';
import { escapeHtml, prepareTelegramOutput } from './formatter.js';
import { routeIncomingMessage } from './router.js';
import { findDeletedMappings, TopicManager } from './topics.js';
import { buildControlPanelKeyboard, MENU_COMMANDS, registerBotCommands } from './commands.js';

export function isGeneralThread(threadId: unknown): boolean {
  return threadId === undefined || threadId === null || Number(threadId) === 1;
}

export function createTelegramApp(config: AppConfig, store: StateStore) {
  const bot = new Bot(config.botToken);
  const queue = new TaskQueue();
  const driver = new AntigravityDriver(config.cdpPort);
  const topics = new TopicManager(bot.api, config.forumChatId, store);

  bot.api.config.use(async (prev, method, payload, signal) => {
    const res = await prev(method, payload, signal);
    if (method.startsWith('send') && res.ok) {
      const p = payload as Record<string, unknown>;
      if (Number(p.chat_id) === config.forumChatId && isGeneralThread(p.message_thread_id)) {
        const result = res.result as { message_id?: unknown } | undefined;
        if (result && typeof result.message_id === 'number') {
          await store.addGeneralMessageId(result.message_id).catch(() => undefined);
        }
      }
    }
    return res;
  });

  /** Close + archive Topics whose Antigravity chat was deleted on desktop (2 consecutive misses, never on unreadable store). */
  const missCounts = new Map<string, number>();
  let chatSyncTimer: NodeJS.Timeout | null = null;
  async function syncDeletedChats(): Promise<void> {
    if (sendingToAntigravity || queue.isBusy) return;
    const activeMappings = store.listActive();
    if (activeMappings.length === 0) return;
    const live = await driver.getLiveConversationIds().catch(() => null);
    for (const m of findDeletedMappings(activeMappings, live, missCounts)) {
      await bot.api.closeForumTopic(config.forumChatId, m.topicId).catch(() => undefined);
      await store.archiveByTopic(m.topicId);
    }
  }

  async function clearGeneralHistory(): Promise<void> {
    const ids = store.getGeneralMessageIds();
    if (ids.length === 0) return;
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      try {
        await bot.api.deleteMessages(config.forumChatId, chunk);
      } catch {
        for (const id of chunk) {
          await bot.api.deleteMessage(config.forumChatId, id).catch(() => undefined);
        }
      }
    }
    await store.clearGeneralMessageIds().catch(() => undefined);
  }

  const promptMessages = new Map<string, number>();
  let sendingToAntigravity = false;

  const watcher = new DesktopPromptWatcher({
    delayMs: config.desktopPromptDelaySec * 1000,
    pollIntervalMs: 2000,
    detectPrompt: () => driver.getDesktopPrompt(),
    isBusy: () => sendingToAntigravity || queue.isBusy,
    onPromptDue: async (prompt) => {
      const convId =
        prompt.conversationId && prompt.conversationId !== 'draft'
          ? prompt.conversationId
          : `draft-${Date.now()}`;
      const kb = new InlineKeyboard();
      if (prompt.kind === 'permission') {
        const allows = prompt.actions.map((a, i) => ({ a, i })).filter((x) => x.a.role === 'allow');
        const denies = prompt.actions.map((a, i) => ({ a, i })).filter((x) => x.a.role === 'deny');
        for (const { a, i } of allows) {
          kb.text(`✅ ${a.label}`, `dp_perm:${prompt.requestId}:${i}`).row();
        }
        if (denies.length > 0) {
          for (const { a, i } of denies) {
            kb.text(`❌ ${a.label}`, `dp_perm:${prompt.requestId}:${i}`);
          }
          kb.row();
        }
      } else if (prompt.options && prompt.options.length > 0) {
        prompt.options.forEach((opt, i) => {
          kb.text(`${i + 1}\uFE0F\u20E3 ${opt.slice(0, 40)}`, `dp_opt:${prompt.requestId}:${i}`).row();
        });
      }

      const body =
        prompt.kind === 'permission'
          ? `🔐 <b>Permission Required</b> <i>(Desktop · ${config.desktopPromptDelaySec}s)</i>\n<blockquote>${escapeHtml(prompt.header)}</blockquote>`
          : `❓ <b>Question from Antigravity</b> <i>(Desktop · ${config.desktopPromptDelaySec}s)</i>\n${escapeHtml(prompt.header)}`;

      await topics.sendToTopicWithRecreate(convId, prompt.conversationTitle, async (topicId) => {
        const sent = await bot.api.sendMessage(config.forumChatId, body, {
          parse_mode: 'HTML',
          message_thread_id: topicId,
          reply_markup: kb,
        });
        promptMessages.set(prompt.requestId, sent.message_id);
        if (promptMessages.size > 50) {
          const oldestKey = promptMessages.keys().next().value;
          if (oldestKey !== undefined) promptMessages.delete(oldestKey);
        }
      });
    },
    onResolvedOnDesktop: async (prompt) => {
      const messageId = promptMessages.get(prompt.requestId);
      if (!messageId) return;
      promptMessages.delete(prompt.requestId);
      await bot.api
        .editMessageReplyMarkup(config.forumChatId, messageId, {
          reply_markup: new InlineKeyboard().text('✅ Answered on Desktop', 'noop'),
        })
        .catch(() => undefined);
    },
  });

  async function awaitAndRenderTurn(
    topicId: number,
    mappedConvId: string | null,
    initialStatusMsgId: number | null,
    beforeSnap: TurnSnapshot,
  ): Promise<void> {
    let statusMsgId = initialStatusMsgId;
    if (statusMsgId) {
      await bot.api
        .editMessageText(config.forumChatId, statusMsgId, '⏳ Thinking · 0s', { parse_mode: 'HTML' })
        .catch(() => undefined);
    } else {
      const sMsg = await bot.api.sendMessage(config.forumChatId, '⏳ Thinking · 0s', {
        parse_mode: 'HTML',
        message_thread_id: topicId,
      });
      statusMsgId = sMsg.message_id;
    }

    const result = await waitForTurnCompletion({
      before: beforeSnap,
      poll: () => driver.pollTurnState({ skipTextWhileGenerating: true }),
      onStatus: async (sec) => {
        if (!statusMsgId) return;
        await bot.api
          .editMessageText(config.forumChatId, statusMsgId, `⏳ Thinking · ${sec}s`, { parse_mode: 'HTML' })
          .catch(() => undefined);
      },
    });

    if (result.status === 'timeout') {
      if (statusMsgId) {
        await bot.api.editMessageText(
          config.forumChatId,
          statusMsgId,
          '⚠️ Timed out after 450s. Use /latest or /stop.',
        );
      }
      return;
    }

    if (result.status === 'permission') {
      watcher.suppressPrompt({ kind: 'permission', header: result.permission.header, actions: result.permission.actions });
      const kb = new InlineKeyboard();
      const denies = result.permission.actions.filter((a) => a.role === 'deny');
      result.permission.actions.forEach((a, i) => {
        if (a.role === 'allow') kb.text(`✅ ${a.label}`, `dp_perm:inline:${i}`).row();
      });
      if (denies.length > 0) {
        result.permission.actions.forEach((a, i) => {
          if (a.role === 'deny') kb.text(`❌ ${a.label}`, `dp_perm:inline:${i}`);
        });
        kb.row();
      }
      const permHtml = `🔐 <b>Permission Required</b>\n<blockquote>${escapeHtml(result.permission.header)}</blockquote>`;
      if (statusMsgId) {
        await bot.api.editMessageText(config.forumChatId, statusMsgId, permHtml, {
          parse_mode: 'HTML',
          reply_markup: kb,
        });
      }
      return;
    }

    if (result.status === 'modal') {
      watcher.suppressPrompt({ kind: 'modal', header: result.modal.header, options: result.modal.options });
      const kb = new InlineKeyboard();
      result.modal.options.forEach((opt, i) => {
        kb.text(`${i + 1}\uFE0F\u20E3 ${opt.slice(0, 40)}`, `dp_opt:inline:${i}`).row();
      });
      const modalHtml = `❓ <b>Question from Antigravity</b>\n${escapeHtml(result.modal.header)}`;
      if (statusMsgId) {
        await bot.api.editMessageText(config.forumChatId, statusMsgId, modalHtml, {
          parse_mode: 'HTML',
          reply_markup: kb,
        });
      }
      return;
    }

    const output = prepareTelegramOutput(result.text);
    if (output.kind === 'document') {
      if (statusMsgId) {
        await bot.api.deleteMessage(config.forumChatId, statusMsgId).catch(() => undefined);
      }
      await bot.api.sendDocument(
        config.forumChatId,
        new InputFile(Buffer.from(output.content, 'utf8'), output.filename),
        {
          caption: output.summaryHtml,
          parse_mode: 'HTML',
          message_thread_id: topicId,
        },
      );
    } else {
      const [first, ...rest] = output.chunks;
      if (statusMsgId) {
        await bot.api.editMessageText(config.forumChatId, statusMsgId, first, { parse_mode: 'HTML' });
      } else {
        await bot.api.sendMessage(config.forumChatId, first, {
          parse_mode: 'HTML',
          message_thread_id: topicId,
        });
      }
      for (const chunk of rest) {
        await bot.api.sendMessage(config.forumChatId, chunk, {
          parse_mode: 'HTML',
          message_thread_id: topicId,
        });
      }
    }

    const activeAfter = await driver.getActiveConversation().catch(() => null);
    if (activeAfter && activeAfter.conversationId && !activeAfter.conversationId.startsWith('draft')) {
      let effectiveConvId = mappedConvId;
      if (mappedConvId && mappedConvId.startsWith('draft') && mappedConvId !== activeAfter.conversationId) {
        await store.rekeyConversation(mappedConvId, activeAfter.conversationId);
        effectiveConvId = activeAfter.conversationId;
      }
      if (effectiveConvId === activeAfter.conversationId) {
        await topics.maybeSyncTopicTitle(effectiveConvId, activeAfter.title);
      }
    }
  }

  async function sendPromptToConversation(topicId: number, mappedConvId: string | null, text: string): Promise<void> {
    let statusMsgId: number | null = null;
    if (queue.isBusy) {
      const qMsg = await bot.api.sendMessage(config.forumChatId, `🕒 Queued (#${queue.pendingCount + 1})`, {
        message_thread_id: topicId,
      });
      statusMsgId = qMsg.message_id;
    }

    await queue.enqueue('chat-turn', async () => {
      sendingToAntigravity = true;
      try {
        if (mappedConvId && !mappedConvId.startsWith('draft')) {
          const active = await driver.getActiveConversation();
          if (!active || active.conversationId !== mappedConvId) {
            await driver.switchConversation(mappedConvId);
            await new Promise((r) => setTimeout(r, 350));
          }
        }

        const beforeState = await driver.pollTurnState();
        const beforeSnap: TurnSnapshot = {
          assistantTurnCount: beforeState.assistantTurnCount,
          lastAssistantHash: beforeState.lastAssistantHash,
          capturedAt: Date.now(),
        };

        const sent = await driver.sendPrompt(text);
        if (!sent) {
          throw new Error('Antigravity chat input box not found.');
        }

        await awaitAndRenderTurn(topicId, mappedConvId, statusMsgId, beforeSnap);
      } catch (err) {
        const msg =
          err instanceof CdpUnreachableError
            ? err.message
            : `⚠️ ${escapeHtml(err instanceof Error ? err.message : String(err))}`;
        if (statusMsgId) {
          await bot.api.editMessageText(config.forumChatId, statusMsgId, msg, { parse_mode: 'HTML' }).catch(() => undefined);
        } else {
          await bot.api.sendMessage(config.forumChatId, msg, {
            parse_mode: 'HTML',
            message_thread_id: topicId,
          });
        }
      } finally {
        sendingToAntigravity = false;
      }
    });
  }

  async function continueTurnInTopic(topicId: number, mappedConvId: string | null, beforeSnap: TurnSnapshot): Promise<void> {
    await queue.enqueue('continue-turn', async () => {
      sendingToAntigravity = true;
      try {
        await awaitAndRenderTurn(topicId, mappedConvId, null, beforeSnap);
      } catch (err) {
        const msg =
          err instanceof CdpUnreachableError
            ? err.message
            : `⚠️ ${escapeHtml(err instanceof Error ? err.message : String(err))}`;
        await bot.api.sendMessage(config.forumChatId, msg, { parse_mode: 'HTML', message_thread_id: topicId }).catch(() => undefined);
      } finally {
        sendingToAntigravity = false;
      }
    });
  }

  // Auth + DM guard middleware
  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (userId !== config.allowedUserId) return;

    const chatType = ctx.chat?.type;
    if (chatType === 'private') {
      await ctx.reply('💬 Please use the Antigravity Forum group so each chat stays in its own Topic.');
      return;
    }

    if (ctx.chat?.id !== config.forumChatId) return;
    if (ctx.message && isGeneralThread(ctx.message.message_thread_id)) {
      void store.addGeneralMessageId(ctx.message.message_id).catch(() => undefined);
    }
    await next();
  });

  // Archive Topic mapping locally when user closes/deletes a Forum Topic (never deletes Antigravity chat)
  bot.on('message:forum_topic_closed', async (ctx) => {
    const topicId = ctx.message.message_thread_id;
    if (topicId) await store.archiveByTopic(topicId);
  });

  let shutdownNotified = false;
  async function notifyShutdown(): Promise<void> {
    if (shutdownNotified) return;
    shutdownNotified = true;
    await Promise.race([
      bot.api.sendMessage(config.forumChatId, '🔴 <b>Antigravity Remote v2 Stopped</b>', { parse_mode: 'HTML' }),
      new Promise((r) => setTimeout(r, 4000)),
    ]).catch(() => undefined);
  }

  registerBotCommands(bot, {
    config,
    store,
    queue,
    driver,
    topics,
    watcher,
    sendPromptToConversation,
    continueTurnInTopic,
    notifyShutdown,
    syncChats: syncDeletedChats,
    clearPromptMessage: (requestId: string) => {
      promptMessages.delete(requestId);
    },
  });

  // Forward non-reserved slash commands and regular messages from a Topic into its Antigravity conversation
  bot.on('message:text', async (ctx) => {
    const decision = routeIncomingMessage({
      allowedUserId: config.allowedUserId,
      forumChatId: config.forumChatId,
      userId: ctx.from?.id,
      chatId: ctx.chat?.id,
      chatType: ctx.chat?.type,
      text: ctx.message.text,
    });

    if (decision.kind !== 'passthrough_slash' && decision.kind !== 'chat_message') {
      return;
    }

    const topicId = ctx.message.message_thread_id;
    if (!topicId) {
      await ctx.reply('ℹ️ Send messages inside a chat Topic, or open one from /chats.');
      return;
    }

    let mapping = store.getByTopic(topicId);
    if (!mapping) {
      const active = await driver.getActiveConversation().catch(() => null);
      if (active) {
        await store.upsertMapping({
          conversationId: active.conversationId,
          topicId,
          title: active.title,
          titleSynced: active.title !== 'New Chat',
          archived: false,
        });
        mapping = store.getByTopic(topicId);
      }
    }

    await sendPromptToConversation(topicId, mapping?.conversationId ?? null, decision.text);
  });

  bot.catch((err) => {
    console.error('[TelegramBot] error:', err.error);
  });

  return {
    bot,
    watcher,
    notifyShutdown,
    async start(): Promise<void> {
      const cmds = [...MENU_COMMANDS];
      await bot.api.setMyCommands(cmds);
      await bot.api.setMyCommands(cmds, { scope: { type: 'all_group_chats' } }).catch(() => undefined);
      await bot.api.setMyCommands(cmds, { scope: { type: 'chat', chat_id: config.forumChatId } }).catch(() => undefined);
      watcher.start();
      chatSyncTimer = setInterval(() => void syncDeletedChats().catch(() => undefined), 15_000);
      chatSyncTimer.unref();
      await bot.start({
        onStart: async (info) => {
          console.log(`[Antigravity Remote v2] @${info.username} listening on forum ${config.forumChatId}`);
          await clearGeneralHistory().catch(() => undefined);
          const health = await driver.checkHealth().catch(() => ({ ok: false }));
          const statusLine = health.ok ? `🟢 Connected (port ${config.cdpPort})` : `🔴 CDP Offline (port ${config.cdpPort})`;
          await bot.api
            .sendMessage(
              config.forumChatId,
              `🟢 <b>Antigravity Remote v2 Online</b>\nCDP: ${statusLine}\n\n🎛️ <b>Antigravity Control Panel</b>`,
              { parse_mode: 'HTML', reply_markup: buildControlPanelKeyboard() },
            )
            .catch(() => undefined);
        },
      });
    },
    async stop(): Promise<void> {
      watcher.stop();
      if (chatSyncTimer) clearInterval(chatSyncTimer);
      await notifyShutdown();
      await closeCdpConnections().catch(() => undefined);
      await bot.stop();
    },
  };
}

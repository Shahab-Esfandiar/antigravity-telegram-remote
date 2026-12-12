import { InlineKeyboard, InputFile, type Bot, type Context } from 'grammy';
import type { AppConfig } from '../config.js';
import type { StateStore } from '../state.js';
import type { TaskQueue } from '../queue.js';
import type { AntigravityDriver, ConversationInfo, ModelGroup } from '../cdp/driver.js';
import type { TurnSnapshot } from '../cdp/turn_tracker.js';
import type { DesktopPromptWatcher } from '../watchers/desktop_prompt_watcher.js';
import { CdpUnreachableError } from '../cdp/client.js';
import { escapeHtml, formatQuotaCard, prepareTelegramOutput } from './formatter.js';
import type { TopicManager } from './topics.js';

export interface CommandDeps {
  config: AppConfig;
  store: StateStore;
  queue: TaskQueue;
  driver: AntigravityDriver;
  topics: TopicManager;
  watcher: DesktopPromptWatcher;
  sendPromptToConversation: (topicId: number, conversationId: string | null, text: string) => Promise<void>;
  continueTurnInTopic: (topicId: number, conversationId: string | null, beforeSnap: TurnSnapshot) => Promise<void>;
  notifyShutdown?: () => Promise<void>;
  syncChats?: () => Promise<void>;
  clearPromptMessage?: (requestId: string) => void;
}

export const MENU_COMMANDS = [
  { command: 'menu', description: 'Open quick-action control panel' },
  { command: 'chats', description: 'Open an existing chat in a Topic' },
  { command: 'plan', description: 'Plan before coding (Antigravity)' },
  { command: 'goal', description: 'Autonomous goal mode (Antigravity)' },
  { command: 'btw', description: 'Quick side question (Antigravity)' },
  { command: 'model', description: 'Switch AI model and effort' },
  { command: 'mode', description: 'Switch permission mode (Auto/Review/Turbo)' },
  { command: 'stop', description: 'Stop current generation' },
  { command: 'latest', description: 'Fetch latest assistant reply' },
  { command: 'screenshot', description: 'Capture Antigravity screenshot' },
  { command: 'quota', description: 'Check live model quota' },
  { command: 'accounts', description: 'View or switch Google account' },
  { command: 'status', description: 'Connection and queue status' },
  { command: 'restart', description: 'Restart Telegram bot' },
] as const;

export function buildControlPanelKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text('💬 Chats', 'menu:chats')
    .row()
    .text('🧠 Model', 'menu:model')
    .text('🛡️ Mode', 'menu:mode')
    .row()
    .text('🔋 Quota', 'menu:quota')
    .text('👤 Accounts', 'menu:accounts')
    .row()
    .text('📸 Screenshot', 'menu:screenshot')
    .text('📊 Status', 'menu:status');
}

function tierBadge(tier: string, isActive: boolean): string {
  const t = tier.toLowerCase();
  const dot = t.includes('low')
    ? '🟢'
    : t.includes('med')
      ? '🟡'
      : t.includes('high') && !t.includes('extra') && !t.includes('x')
        ? '🟠'
        : t.includes('extra') || t.includes('xhigh') || t.includes('max')
          ? '🔴'
          : '⚪';
  return `${isActive ? '✅ ' : `${dot} `}${tier}`;
}

export function buildModePanel(current: string | null): { html: string; kb: InlineKeyboard } {
  const norm = (current ?? '').trim().toLowerCase();
  const mark = (match: boolean, label: string) => (match ? `✅ ${label}` : label);
  const kb = new InlineKeyboard()
    .text(mark(norm.includes('review'), '🔒 Request Review'), 'mode:set:request_review')
    .row()
    .text(mark(norm.includes('auto'), '⚡ Auto'), 'mode:set:auto')
    .text(mark(norm.includes('turbo'), '🚀 Turbo'), 'mode:set:turbo');
  return {
    html: `🛡️ <b>Permission Mode</b>\nCurrent: <code>${escapeHtml(current ?? 'Unknown')}</code>`,
    kb,
  };
}

export function buildModelListPanel(
  current: string | null,
  groups: ModelGroup[],
): { html: string; kb: InlineKeyboard } {
  const kb = new InlineKeyboard();
  groups.slice(0, 12).forEach((g, idx) => {
    const mark = g.isCurrent ? '✅ ' : '';
    kb.text(`${mark}${g.baseName}`, `model:pick:${idx}`).row();
  });
  return {
    html: `🧠 <b>Model</b>\nCurrent: <code>${escapeHtml(current ?? 'Unknown')}</code>`,
    kb,
  };
}

export function buildModelTiersPanel(
  current: string | null,
  idx: number,
  grp: ModelGroup,
): { html: string; kb: InlineKeyboard } {
  const kb = new InlineKeyboard();
  grp.tiers.forEach((tier, tIdx) => {
    const isActive = grp.isCurrent && grp.activeTier?.toLowerCase() === tier.toLowerCase();
    kb.text(tierBadge(tier, isActive), `model:tier:${idx}:${tIdx}`);
  });
  kb.row().text('⬅️ Back to Models', 'menu:model');
  return {
    html: `🧠 <b>${escapeHtml(grp.baseName)}</b>\nCurrent: <code>${escapeHtml(current ?? 'Unknown')}</code>\nSelect effort level:`,
    kb,
  };
}

export function registerBotCommands(bot: Bot, deps: CommandDeps): void {
  let cachedChats: ConversationInfo[] = [];
  let cachedModels: ModelGroup[] = [];
  let cachedCurrentModel: string | null = null;

  const threadIdOf = (ctx: Context): number | undefined =>
    ctx.message?.message_thread_id ?? ctx.callbackQuery?.message?.message_thread_id;

  const replyInThread = (ctx: Context, html: string, replyMarkup?: InlineKeyboard) =>
    ctx.reply(html, {
      parse_mode: 'HTML',
      message_thread_id: threadIdOf(ctx),
      reply_markup: replyMarkup,
    });

  const withBack = (kb?: InlineKeyboard): InlineKeyboard => (kb ?? new InlineKeyboard()).row().text('⬅️ Back to Menu', 'menu:home');

  const sendOrEditPanel = async (ctx: Context, html: string, kb?: InlineKeyboard) => {
    const markup = withBack(kb);
    if (ctx.callbackQuery) {
      await ctx.editMessageText(html, { parse_mode: 'HTML', reply_markup: markup }).catch(() => replyInThread(ctx, html, markup));
    } else {
      await replyInThread(ctx, html, markup);
    }
  };

  const handleCdpError = async (ctx: Context, err: unknown) => {
    const msg =
      err instanceof CdpUnreachableError
        ? err.message
        : `⚠️ ${escapeHtml(err instanceof Error ? err.message : String(err))}`;
    await replyInThread(ctx, msg).catch(() => undefined);
  };

  const showChats = async (ctx: Context) => {
    try {
      await deps.syncChats?.().catch(() => undefined);
      cachedChats = await deps.driver.listConversations(30);
      if (cachedChats.length === 0) return sendOrEditPanel(ctx, 'ℹ️ No recent chats found in Antigravity.');
      const kb = new InlineKeyboard();
      cachedChats.forEach((c, idx) => {
        kb.text(`💬 ${c.title.slice(0, 36)}`, `chats:open:${idx}`).row();
      });
      await sendOrEditPanel(ctx, '<b>Recent Antigravity Chats</b>\nPick one to open in its own Topic:', kb);
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  };

  const showModel = async (ctx: Context, arg?: string) => {
    try {
      if (arg) {
        const ok = await deps.queue.enqueue('switch-model', () => deps.driver.switchModel(arg));
        return replyInThread(
          ctx,
          ok ? `✅ Switched model to <b>${escapeHtml(arg)}</b>` : `⚠️ Model "${escapeHtml(arg)}" not found.`,
        );
      }
      const { current, groups } = await deps.driver.listModels();
      cachedModels = groups;
      cachedCurrentModel = current;
      if (groups.length === 0) {
        return sendOrEditPanel(ctx, `🧠 <b>Model</b>\nCurrent: <code>${escapeHtml(current ?? 'Unknown')}</code>\n⚠️ No models discovered from Antigravity.`);
      }
      const { html, kb } = buildModelListPanel(current, groups);
      await sendOrEditPanel(ctx, html, kb);
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  };

  const showMode = async (ctx: Context) => {
    const current = await deps.driver.getCurrentMode().catch(() => null);
    const { html, kb } = buildModePanel(current);
    await sendOrEditPanel(ctx, html, kb);
  };

  const showScreenshot = async (ctx: Context) => {
    try {
      const png = await deps.driver.takeScreenshot();
      await ctx.replyWithPhoto(new InputFile(png, 'antigravity.png'), {
        message_thread_id: threadIdOf(ctx),
      });
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  };

  const showStatus = async (ctx: Context) => {
    const health = await deps.driver.checkHealth();
    const active = health.ok ? await deps.driver.getActiveConversation().catch(() => null) : null;
    const topicsCount = deps.store.listActive().length;
    const lines = [
      '📊 <b>Antigravity Remote v2</b>',
      `CDP (${deps.config.cdpPort}): ${health.ok ? `🟢 Connected (${escapeHtml(health.browser ?? 'Antigravity')})` : '🔴 Disconnected'}`,
      `Active Chat: ${active ? escapeHtml(active.title) : '—'}`,
      `Queue: ${deps.queue.isBusy ? `🔄 Busy (${deps.queue.pendingCount} pending)` : '✅ Idle'}`,
      `Tracked Topics: ${topicsCount}`,
    ];
    await sendOrEditPanel(ctx, lines.join('\n'));
  };

  const showQuota = async (ctx: Context) => {
    try {
      const q = await deps.driver.getQuota();
      if (!q.email && q.families.length === 0) {
        return sendOrEditPanel(ctx, '⚠️ Could not read live quota from Antigravity CDP.');
      }
      await sendOrEditPanel(ctx, formatQuotaCard(q));
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  };

  const showAccounts = async (ctx: Context) => {
    try {
      const info = await deps.driver.getAccounts();
      const kb = new InlineKeyboard();
      info.availableEmails.forEach((email, idx) => {
        const mark = email === info.activeEmail ? '✅ ' : '';
        kb.text(`${mark}${email}`, `acc:switch:${idx}`).row();
      });
      kb.text('🔄 Switch Account in Desktop UI', 'acc:switch:menu');
      await sendOrEditPanel(
        ctx,
        `👤 <b>Google Accounts</b>\nActive: <code>${escapeHtml(info.activeEmail ?? 'Unknown')}</code>`,
        kb,
      );
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  };

  bot.command('menu', (ctx) => replyInThread(ctx, '🎛️ <b>Antigravity Control Panel</b>', buildControlPanelKeyboard()));
  bot.command('chats', showChats);
  bot.command('model', (ctx) => showModel(ctx, ctx.match?.trim()));
  bot.command('mode', showMode);
  bot.command('screenshot', showScreenshot);
  bot.command('status', showStatus);
  bot.command('quota', showQuota);
  bot.command('accounts', showAccounts);

  const menuActions: Record<string, (ctx: Context) => Promise<unknown>> = {
    home: (ctx) =>
      ctx
        .editMessageText('🎛️ <b>Antigravity Control Panel</b>', {
          parse_mode: 'HTML',
          reply_markup: buildControlPanelKeyboard(),
        })
        .catch(() => replyInThread(ctx, '🎛️ <b>Antigravity Control Panel</b>', buildControlPanelKeyboard())),
    chats: showChats,
    model: (ctx) => showModel(ctx),
    mode: showMode,
    screenshot: showScreenshot,
    status: showStatus,
    quota: showQuota,
    accounts: showAccounts,
  };

  bot.callbackQuery(/^menu:([a-z]+)$/, async (ctx) => {
    const handler = menuActions[ctx.match[1]];
    await ctx.answerCallbackQuery().catch(() => undefined);
    if (handler) await handler(ctx);
  });

  bot.callbackQuery(/^chats:open:(\d+)$/, async (ctx) => {
    const idx = Number(ctx.match[1]);
    const chat = cachedChats[idx];
    await ctx.answerCallbackQuery().catch(() => undefined);
    if (!chat) return ctx.reply('⚠️ Chat list expired. Run /chats again.');
    try {
      await deps.queue.enqueue('switch-chat', () => deps.driver.switchConversation(chat.conversationId));
      await deps.topics.sendToTopicWithRecreate(chat.conversationId, chat.title, async (topicId) => {
        await bot.api.sendMessage(deps.config.forumChatId, `💬 Linked to <b>${escapeHtml(chat.title)}</b>`, {
          parse_mode: 'HTML',
          message_thread_id: topicId,
        });
      });
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  });

  bot.callbackQuery(/^model:pick:(\d+)$/, async (ctx) => {
    const idx = Number(ctx.match[1]);
    const grp = cachedModels[idx];
    if (!grp) {
      await ctx.answerCallbackQuery('Model list expired').catch(() => undefined);
      return showModel(ctx);
    }
    if (grp.tiers.length <= 1) {
      const tier = grp.tiers.length === 1 ? grp.tiers[0] : undefined;
      try {
        const ok = await deps.queue.enqueue('switch-model', () => deps.driver.switchModel(grp.baseName, tier));
        const label = tier ? `${grp.baseName} (${tier})` : grp.baseName;
        if (!ok) {
          await ctx
            .answerCallbackQuery({
              text: '⚠️ Could not switch model. Make sure Antigravity window is visible.',
              show_alert: true,
            })
            .catch(() => undefined);
          return;
        }
        await ctx.answerCallbackQuery(`✅ ${label}`).catch(() => undefined);
        cachedCurrentModel = await deps.driver.getCurrentModel().catch(() => label);
        cachedModels = cachedModels.map((m, i) => ({
          ...m,
          isCurrent: i === idx,
          activeTier: i === idx ? tier : undefined,
        }));
        const { html, kb } = buildModelListPanel(cachedCurrentModel, cachedModels);
        await ctx
          .editMessageText(html, {
            parse_mode: 'HTML',
            reply_markup: withBack(kb),
          })
          .catch(() => undefined);
      } catch (err) {
        await handleCdpError(ctx, err);
      }
      return;
    }

    await ctx.answerCallbackQuery(grp.baseName).catch(() => undefined);
    const { html, kb } = buildModelTiersPanel(cachedCurrentModel, idx, grp);
    await ctx
      .editMessageText(html, {
        parse_mode: 'HTML',
        reply_markup: withBack(kb),
      })
      .catch(() => undefined);
  });

  bot.callbackQuery(/^model:tier:(\d+):(\d+)$/, async (ctx) => {
    const idx = Number(ctx.match[1]);
    const tIdx = Number(ctx.match[2]);
    const grp = cachedModels[idx];
    const tier = grp?.tiers[tIdx];
    if (!grp || !tier) {
      await ctx.answerCallbackQuery('Expired').catch(() => undefined);
      return showModel(ctx);
    }
    try {
      const ok = await deps.queue.enqueue('switch-model', () => deps.driver.switchModel(grp.baseName, tier));
      if (!ok) {
        await ctx
          .answerCallbackQuery({
            text: '⚠️ Could not switch model. Make sure Antigravity window is visible.',
            show_alert: true,
          })
          .catch(() => undefined);
        return;
      }
      await ctx.answerCallbackQuery(`✅ ${grp.baseName} (${tier})`).catch(() => undefined);
      cachedCurrentModel = await deps.driver.getCurrentModel().catch(() => `${grp.baseName} ${tier}`);
      cachedModels = cachedModels.map((m, i) => ({
        ...m,
        isCurrent: i === idx,
        activeTier: i === idx ? tier : undefined,
      }));
      const { html, kb } = buildModelTiersPanel(cachedCurrentModel, idx, cachedModels[idx]);
      await ctx
        .editMessageText(html, {
          parse_mode: 'HTML',
          reply_markup: withBack(kb),
        })
        .catch(() => undefined);
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  });

  bot.callbackQuery(/^mode:set:(.+)$/, async (ctx) => {
    const mode = ctx.match[1];
    try {
      const res = await deps.driver.switchMode(mode);
      await ctx
        .answerCallbackQuery(res.ok ? `✅ Mode: ${res.current || mode}` : '⚠️ Mode control not found')
        .catch(() => undefined);
      if (res.ok) {
        const { html, kb } = buildModePanel(res.current || mode);
        await ctx
          .editMessageText(html, {
            parse_mode: 'HTML',
            reply_markup: withBack(kb),
          })
          .catch(() => undefined);
      }
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  });

  bot.command('stop', async (ctx) => {
    try {
      const ok = await deps.driver.stopGeneration();
      await replyInThread(ctx, ok ? '⏹️ Stopped active generation.' : 'ℹ️ Antigravity is not currently generating.');
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  });

  bot.command('latest', async (ctx) => {
    try {
      const topicId = threadIdOf(ctx);
      const mapping = topicId ? deps.store.getByTopic(topicId) : undefined;
      if (mapping && !mapping.conversationId.startsWith('draft')) {
        await deps.queue.enqueue('latest-switch', () => deps.driver.switchConversation(mapping.conversationId));
      }
      const raw = await deps.driver.getLatestResponse();
      const formatted = prepareTelegramOutput(raw || '(No response found)');
      if (formatted.kind === 'document') {
        await ctx.replyWithDocument(new InputFile(Buffer.from(formatted.content, 'utf8'), formatted.filename), {
          caption: formatted.summaryHtml,
          parse_mode: 'HTML',
          message_thread_id: topicId,
        });
      } else {
        for (const chunk of formatted.chunks) {
          await replyInThread(ctx, chunk);
        }
      }
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  });

  bot.callbackQuery(/^acc:switch:(.+)$/, async (ctx) => {
    const target = ctx.match[1];
    try {
      const info = await deps.driver.getAccounts();
      const email = target === 'menu' ? undefined : info.availableEmails[Number(target)];
      if (email && email === info.activeEmail) {
        await ctx.answerCallbackQuery(`✅ ${email} is already active`).catch(() => undefined);
        return;
      }
      const res = await deps.driver.switchAccountViaUi(email);
      if (res.status === 'not_found') {
        await ctx.answerCallbackQuery('Switch account inside Antigravity Desktop').catch(() => undefined);
        return;
      }
      await ctx.answerCallbackQuery(res.status === 'switched' ? 'Switched' : 'Check Desktop').catch(() => undefined);
      await replyInThread(ctx, `👤 ${escapeHtml(res.message)}`);
    } catch (err) {
      await handleCdpError(ctx, err);
    }
  });

  bot.command('restart', async (ctx) => {
    await replyInThread(ctx, '♻️ Restarting bot...');
    await deps.notifyShutdown?.();
    setTimeout(() => process.exit(0), 400);
  });

  bot.callbackQuery(/^dp_perm:([^:]+):(\d+)$/, async (ctx) => {
    const requestId = ctx.match[1];
    const idx = Number(ctx.match[2]);
    const isInline = requestId === 'inline';
    const prompt = isInline ? null : deps.watcher.getPromptByRequestId(requestId);
    let actionLabel = prompt?.actions[idx]?.label;
    if (isInline && !actionLabel) {
      const rows = ctx.callbackQuery.message?.reply_markup?.inline_keyboard ?? [];
      for (const row of rows) {
        const btn = row.find((b) => 'callback_data' in b && b.callback_data === ctx.callbackQuery.data);
        if (btn) {
          actionLabel = btn.text.replace(/^[✅❌]\s*/, '').trim();
          break;
        }
      }
    }
    if ((!isInline && !prompt) || !actionLabel) {
      await ctx.answerCallbackQuery('Already resolved').catch(() => undefined);
      return ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard().text('✅ Already resolved', 'noop') }).catch(() => undefined);
    }
    if (!isInline) {
      deps.watcher.markResolvedByTelegram(requestId);
      deps.clearPromptMessage?.(requestId);
    }

    const topicId = threadIdOf(ctx);
    const mapping = topicId ? deps.store.getByTopic(topicId) : undefined;
    const beforeState = await deps.driver.pollTurnState().catch(() => null);
    let ok = await deps.driver.clickPermissionButton(actionLabel).catch(() => false);
    if (!ok && mapping && !mapping.conversationId.startsWith('draft')) {
      await deps.driver.switchConversation(mapping.conversationId).catch(() => false);
      await new Promise((r) => setTimeout(r, 350));
      ok = await deps.driver.clickPermissionButton(actionLabel).catch(() => false);
    }
    const label = ok ? `✅ ${actionLabel} (Telegram)` : '✅ Already resolved on Desktop';
    await ctx.answerCallbackQuery(ok ? `Sent: ${actionLabel}` : 'Already resolved').catch(() => undefined);
    await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard().text(label, 'noop') }).catch(() => undefined);

    if (ok && topicId && beforeState) {
      void deps.continueTurnInTopic(topicId, mapping?.conversationId ?? null, {
        assistantTurnCount: beforeState.assistantTurnCount,
        lastAssistantHash: beforeState.lastAssistantHash,
        capturedAt: Date.now(),
      });
    }
  });

  bot.callbackQuery(/^dp_opt:([^:]+):(\d+)$/, async (ctx) => {
    const requestId = ctx.match[1];
    const idxOneBased = Number(ctx.match[2]) + 1;
    const isInline = requestId === 'inline';
    const prompt = isInline ? null : deps.watcher.getPromptByRequestId(requestId);
    if (!isInline && !prompt) {
      await ctx.answerCallbackQuery('Already resolved').catch(() => undefined);
      return ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard().text('✅ Already resolved', 'noop') }).catch(() => undefined);
    }
    if (!isInline) {
      deps.watcher.markResolvedByTelegram(requestId);
      deps.clearPromptMessage?.(requestId);
    }

    const topicId = threadIdOf(ctx);
    const mapping = topicId ? deps.store.getByTopic(topicId) : undefined;
    const beforeState = await deps.driver.pollTurnState().catch(() => null);
    let ok = await deps.driver.answerModalOption(idxOneBased).catch(() => false);
    if (!ok && mapping && !mapping.conversationId.startsWith('draft')) {
      await deps.driver.switchConversation(mapping.conversationId).catch(() => false);
      await new Promise((r) => setTimeout(r, 350));
      ok = await deps.driver.answerModalOption(idxOneBased).catch(() => false);
    }
    const chosen = prompt?.options?.[idxOneBased - 1] ?? `Option ${idxOneBased}`;
    const label = ok ? `✅ ${chosen} (Telegram)` : '✅ Already resolved on Desktop';
    await ctx.answerCallbackQuery(ok ? `Selected: ${chosen}` : 'Already resolved').catch(() => undefined);
    await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard().text(label, 'noop') }).catch(() => undefined);

    if (ok && topicId && beforeState) {
      void deps.continueTurnInTopic(topicId, mapping?.conversationId ?? null, {
        assistantTurnCount: beforeState.assistantTurnCount,
        lastAssistantHash: beforeState.lastAssistantHash,
        capturedAt: Date.now(),
      });
    }
  });

  bot.callbackQuery('noop', (ctx) => ctx.answerCallbackQuery().catch(() => undefined));
}

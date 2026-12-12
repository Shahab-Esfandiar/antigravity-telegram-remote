import { captureScreenshotPng, CdpUnreachableError, checkCdpVersion, evalAcrossTargets, evalInAntigravity, withCdpClient } from './client.js';
import { hashTurnText, type InteractiveModalInfo, type TurnPollState } from './turn_tracker.js';
import type { DetectedDesktopPrompt, PromptAction } from '../watchers/desktop_prompt_watcher.js';

export interface ConversationInfo {
  conversationId: string;
  title: string;
  workspace: string | null;
}

export interface QuotaBucket {
  window: string;
  remainingPercent: number;
  resetTime?: string;
  disabled?: boolean;
}

export interface QuotaFamily {
  name: string;
  buckets: QuotaBucket[];
}

export interface QuotaReport {
  email: string | null;
  tier: string | null;
  families: QuotaFamily[];
}

export interface ModelGroup {
  baseName: string;
  tiers: string[];
  isCurrent: boolean;
  activeTier?: string;
}

export interface ParsedModelLabel {
  isOrchestrator: boolean;
  baseName: string;
  tier?: string;
}

const MODEL_TIER_SUFFIX_RE =
  /(?:\s*\((Extra High|XHigh|Extra|High|Medium|Low|Minimal|Max)\)|\s+(Extra High|XHigh|High|Medium|Low|Minimal|Max))$/i;

function normalizeModelToken(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Parse a model trigger label (e.g. "Orchestrator Gemini 4 Neon High") into base name, tier, and orchestrator flag. */
export function parseCurrentModelLabel(raw: string | null): ParsedModelLabel | null {
  if (!raw) return null;
  let cleaned = raw
    .replace(/\.\s*Applies to[\s\S]*$/i, '')
    .replace(/^(?:current|当前)[：:]\s*/i, '')
    .trim();
  if (!cleaned) return null;

  let isOrchestrator = false;
  const orchParen = cleaned.match(/^orchestrator\s*\((.+)\)$/i);
  if (orchParen) {
    isOrchestrator = true;
    cleaned = orchParen[1].trim();
  } else {
    const orchPrefix = cleaned.match(/^orchestrator\s+(.+)$/i);
    if (orchPrefix) {
      isOrchestrator = true;
      cleaned = orchPrefix[1].trim();
    }
  }

  let tier: string | undefined;
  const tierMatch = cleaned.match(MODEL_TIER_SUFFIX_RE);
  if (tierMatch) {
    tier = (tierMatch[1] || tierMatch[2] || '').trim();
    cleaned = cleaned.slice(0, tierMatch.index).trim();
  }

  if (!cleaned) return null;
  return { isOrchestrator, baseName: cleaned, ...(tier ? { tier } : {}) };
}

/** Determine whether a model group matches the active model label without cross-matching Orchestrator vs regular rows. */
export function isModelGroupCurrent(
  currentLabel: string | null,
  groupBaseName: string,
  isOrchestrator: boolean,
): { isCurrent: boolean; activeTier?: string } {
  const parsed = parseCurrentModelLabel(currentLabel);
  if (!parsed || parsed.isOrchestrator !== isOrchestrator) {
    return { isCurrent: false };
  }
  const cleanGroup = isOrchestrator
    ? groupBaseName.replace(/^orchestrator\s*\((.+)\)$/i, '$1').trim()
    : groupBaseName.trim();
  if (normalizeModelToken(parsed.baseName) !== normalizeModelToken(cleanGroup)) {
    return { isCurrent: false };
  }
  return { isCurrent: true, ...(parsed.tier ? { activeTier: parsed.tier } : {}) };
}

export interface AccountInfo {
  activeEmail: string | null;
  availableEmails: string[];
  note?: string;
}

const PERM_EXCLUDED =
  '.titlebar, .menubar, .statusbar, .activitybar, .settings-editor, .monaco-editor, pre, code, [data-testid="agent-input-box"], [id*="SidePanelInputBox"], [role="tree"], .conversation-list, .chat-list, .sidebar-list';

const MODAL_EXCLUDED =
  '.titlebar, .monaco-workbench .menubar, .monaco-workbench .statusbar, .monaco-workbench .activitybar, .monaco-editor, .editor-widget, .find-widget, .quick-input-widget, .monaco-menu-container, .context-view, .tabs-container, .monaco-action-bar, .actions-container';

const SHARED_DOM_HELPERS = `
  const isVisible = (el) => {
    if (!el) return false;
    if (el.classList && el.classList.contains('sr-only') && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return true;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = window.getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity || '1') > 0;
  };
  const getChatInput = () => {
    const excluded = (el) => !el || !isVisible(el) || String(el.className || '').includes('xterm') ||
      !!el.closest('.monaco-editor, .editor-widget, .find-widget, .quick-input-widget, .rename-box, [role="dialog"], .modal');
    const sels = [
      '[data-testid="agent-input-box"] [data-lexical-editor="true"]',
      '[id*="SidePanelInputBox"] [data-lexical-editor="true"]',
      '[data-testid="agent-input-box"] [contenteditable="true"]',
      '[data-testid="agent-input-box"] textarea',
      '[data-lexical-editor="true"][contenteditable="true"]'
    ];
    for (const sel of sels) {
      const m = [...document.querySelectorAll(sel)].filter(el => !excluded(el));
      if (m.length) return m[m.length - 1];
    }
    return null;
  };
  const getStopButton = () => {
    const editor = getChatInput();
    const card = editor?.closest('[data-testid="agent-input-box"], [id*="SidePanelInputBox"], .bg-card, form') || document;
    const btn = card.querySelector('button[data-testid="input-cancel-button"], button[aria-label*="Cancel" i], button[aria-label*="Stop" i], button[title*="Stop" i]');
    if (btn && isVisible(btn)) return btn;
    const icon = card.querySelector('svg.lucide-square, svg.lucide-circle-stop');
    const iconBtn = icon ? icon.closest('button') : null;
    return iconBtn && isVisible(iconBtn) ? iconBtn : null;
  };
  const getChatContainer = () =>
    document.querySelector('.relative.flex.flex-col.gap-y-3, .chat-messages, [data-testid="autoscroll-viewport"]') ||
    document.querySelector('.theme-standalone') || document.getElementById('root') || document.body;
`;

const FIBER_TIERS_HELPER = `
  const extractFiberTiers = (rowEl) => {
    try {
      const rfk = Object.keys(rowEl).find(k => k.startsWith('__reactFiber'));
      if (!rfk) return null;
      let cur = rowEl[rfk];
      for (let d = 0; d < 14 && cur; d++) {
        const p = cur.memoizedProps;
        if (d >= 1 && p && p.children) {
          const opts = [];
          const seenOpt = new Set();
          const extractText = (node, depth) => {
            if (!node || depth > 6) return '';
            if (typeof node === 'string' || typeof node === 'number') return String(node);
            if (Array.isArray(node)) return node.map(n => extractText(n, depth + 1)).join('');
            if (typeof node === 'object' && node.props) return extractText(node.props.children, depth + 1);
            return '';
          };
          const walkEl = (el, depth) => {
            if (!el || depth > 14) return;
            if (Array.isArray(el)) { for (const ch of el) walkEl(ch, depth + 1); return; }
            if (typeof el !== 'object' || !el.props) return;
            const pr = el.props;
            const isOpt = pr['data-testid'] === 'model-selector-effort-option' || typeof pr['data-effort'] === 'string' || typeof pr['data-tier'] === 'string';
            if (isOpt && !pr.disabled) {
              const rawLbl = extractText(pr.children, 0).trim();
              if (rawLbl && !seenOpt.has(rawLbl.toLowerCase())) {
                seenOpt.add(rawLbl.toLowerCase());
                opts.push(rawLbl);
              }
              return;
            }
            if (pr.children) walkEl(pr.children, depth + 1);
          };
          walkEl(p.children, 0);
          if (opts.length > 0) return opts;
        }
        cur = cur.return;
      }
    } catch (_) {}
    return null;
  };
`;

/** Clean CDP driver for Antigravity 2.0 Standalone (port 9333). */
export class AntigravityDriver {
  readonly port: number;
  private lastPromptCdpOfflineAt = 0;

  constructor(port = 9333) {
    this.port = port;
  }

  checkHealth(): Promise<{ ok: boolean; browser?: string }> {
    return checkCdpVersion(this.port);
  }

  takeScreenshot(): Promise<Buffer> {
    return captureScreenshotPng(this.port);
  }

  async getActiveConversation(): Promise<ConversationInfo | null> {
    return evalInAntigravity<ConversationInfo | null>(
      this.port,
      `(() => {
        const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
        let conversationId = null;
        let workspace = null;
        let title = null;

        const urlMatch = window.location.href.match(/\\/c\\/([0-9a-f-]{36})/i);
        if (urlMatch) conversationId = urlMatch[1];

        const selected = document.querySelector('[data-testid="conversation-row-sidebar"][data-selected="true"]');
        if (selected) {
          if (!conversationId) {
            const cid = selected.getAttribute('data-cascade-id') || selected.querySelector('a')?.getAttribute('href') || '';
            const m = cid.match(uuidRe);
            if (m) conversationId = m[0];
          }
          const sub = (selected.getAttribute('data-subtext') || '').split('/')[0].trim();
          if (sub) workspace = sub;
        }

        if (!conversationId) {
          try {
            const root = document.getElementById('root');
            const fk = root && Object.keys(root).find(k => k.startsWith('__reactContainer') || k.startsWith('__reactFiber'));
            const q = [root && fk ? root[fk] : null];
            const seen = new Set();
            let steps = 0;
            while (q.length && steps++ < 6000) {
              const n = q.shift();
              if (!n || seen.has(n)) continue;
              seen.add(n);
              const v = n.memoizedProps && n.memoizedProps.value;
              if (v && v.store && typeof v.store.getState === 'function') {
                const st = v.store.getState();
                const cs = st?.conversation?.convoState;
                if (cs?.cascadeId && uuidRe.test(cs.cascadeId)) {
                  conversationId = cs.cascadeId.match(uuidRe)[0];
                  const sum = st?.trajectorySummaries?.summaries?.[conversationId];
                  const stTitle = (sum?.annotations?.title || sum?.summary || '').trim();
                  if (stTitle && !title) title = stTitle;
                }
                break;
              }
              if (n.child) q.push(n.child);
              if (n.sibling) q.push(n.sibling);
            }
          } catch (_) {}
        }

        const crumbs = Array.from(document.querySelectorAll('[data-testid="breadcrumb-segment"]'));
        if (crumbs.length >= 2) {
          workspace = workspace || crumbs[0].textContent.trim();
          title = crumbs[1].textContent.trim();
        } else if (crumbs.length === 1) {
          const seg = crumbs[0].textContent.trim();
          if (seg && seg.toLowerCase() !== 'antigravity') title = seg;
        }

        if (!title) {
          title = (document.title || 'New Chat').replace(/\\s+-\\s+Antigravity$/i, '').trim() || 'New Chat';
        }
        if (!conversationId) {
          const hasComposer = !!document.querySelector('[data-testid="agent-input-box"], [id*="SidePanelInputBox"]');
          if (!hasComposer) return null;
          return { conversationId: 'draft', title: title || 'New Chat', workspace };
        }
        return { conversationId, title, workspace };
      })()`,
    );
  }

  /** Read chats exactly as Antigravity lists them plus active conversation in one CDP round-trip. */
  private async readConversations(limit: number): Promise<{
    fromStore: boolean;
    items: ConversationInfo[];
    active: ConversationInfo | null;
  }> {
    return evalInAntigravity<{ fromStore: boolean; items: ConversationInfo[]; active: ConversationInfo | null }>(
      this.port,
      `(() => {
        const limit = ${limit};
        const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
        const results = [];
        let fromStore = false;
        let activeId = null;
        let activeTitle = null;
        let activeWorkspace = null;

        const urlMatch = window.location.href.match(/\\/c\\/([0-9a-f-]{36})/i);
        if (urlMatch) activeId = urlMatch[1];
        const selected = document.querySelector('[data-testid="conversation-row-sidebar"][data-selected="true"]');
        if (selected) {
          if (!activeId) {
            const cid = selected.getAttribute('data-cascade-id') || selected.querySelector('a')?.getAttribute('href') || '';
            const m = cid.match(uuidRe);
            if (m) activeId = m[0];
          }
          const sub = (selected.getAttribute('data-subtext') || '').split('/')[0].trim();
          if (sub) activeWorkspace = sub;
        }

        try {
          const root = document.getElementById('root');
          const fk = root && Object.keys(root).find(k => k.startsWith('__reactContainer') || k.startsWith('__reactFiber'));
          let reduxStore = null;
          const seen = new Set();
          const q = [root && fk ? root[fk] : null];
          let steps = 0;
          while (q.length && !reduxStore && steps++ < 6000) {
            const n = q.shift();
            if (!n || seen.has(n)) continue;
            seen.add(n);
            const p = n.memoizedProps;
            const cand = (p && p.value && p.value.store) || (p && p.store);
            if (cand && typeof cand.getState === 'function') {
              reduxStore = cand;
              break;
            }
            if (n.child) q.push(n.child);
            if (n.sibling) q.push(n.sibling);
          }

          const st = reduxStore ? reduxStore.getState() : null;
          const cs = st?.conversation?.convoState;
          if (!activeId && cs?.cascadeId && uuidRe.test(cs.cascadeId)) {
            activeId = cs.cascadeId.match(uuidRe)[0];
          }
          const summaries = st?.trajectorySummaries?.summaries;
          if (summaries && typeof summaries === 'object') {
            fromStore = true;
            if (activeId && summaries[activeId]) {
              const sum = summaries[activeId];
              const stTitle = String(sum?.annotations?.title || sum?.summary || '').trim();
              if (stTitle) activeTitle = stTitle;
            }
            const entries = [];
            for (const [cascadeId, v] of Object.entries(summaries)) {
              if (!v || v.annotations?.archived === true) continue;
              if (v.forkParentConversationId && v.trajectoryType && v.trajectoryType !== 4) continue;
              const rawTitle = String(v.annotations?.title || v.summary || '').trim();
              if (!rawTitle) continue;
              const title = rawTitle.replace(/\\s+/g, ' ').slice(0, 80);
              const sec = Number(v.lastModifiedTime?.seconds ?? v.createdTime?.seconds ?? 0);
              const nanos = Number(v.lastModifiedTime?.nanos ?? 0);
              const updatedAt = sec > 0 ? (sec * 1000 + Math.floor(nanos / 1e6)) : 0;
              let workspace = null;
              const rawUri = v.workspaces?.[0]?.workspaceFolderAbsoluteUri || '';
              if (rawUri) {
                try {
                  const wsPath = decodeURIComponent(rawUri).replace(/^file:\\/\\//i, '').replace(/\\/+$/, '');
                  workspace = wsPath.split('/').filter(Boolean).pop() || null;
                } catch (_) {}
              }
              entries.push({ conversationId: cascadeId, title, workspace, updatedAt });
            }
            entries.sort((a, b) => b.updatedAt - a.updatedAt);
            for (const e of entries.slice(0, limit)) {
              results.push({ conversationId: e.conversationId, title: e.title, workspace: e.workspace });
            }
          }
        } catch (_) {}

        const buildActive = () => {
          if (!activeId) return null;
          if (!activeTitle) {
            const crumbs = Array.from(document.querySelectorAll('[data-testid="breadcrumb-segment"]'));
            if (crumbs.length >= 2) {
              activeWorkspace = activeWorkspace || crumbs[0].textContent.trim();
              activeTitle = crumbs[1].textContent.trim();
            } else if (crumbs.length === 1) {
              const seg = crumbs[0].textContent.trim();
              if (seg && seg.toLowerCase() !== 'antigravity') activeTitle = seg;
            }
          }
          if (!activeTitle) {
            activeTitle = (document.title || 'New Chat').replace(/\\s+-\\s+Antigravity$/i, '').trim() || 'New Chat';
          }
          return { conversationId: activeId, title: activeTitle, workspace: activeWorkspace };
        };

        if (fromStore) return { fromStore, items: results, active: buildActive() };

        const seenIds = new Set();
        for (const row of Array.from(document.querySelectorAll('[data-testid="conversation-row-sidebar"]'))) {
          const a = row.querySelector('a[href*="/c/"]');
          const rawId = row.getAttribute('data-cascade-id') || (a && a.getAttribute('href')) || '';
          const m = rawId.match(uuidRe);
          if (!m || seenIds.has(m[0])) continue;
          seenIds.add(m[0]);
          const title = ((a && (a.getAttribute('aria-label') || a.textContent)) || row.textContent || 'Chat').replace(/\\s+/g, ' ').trim().slice(0, 80);
          const ws = (row.getAttribute('data-subtext') || '').split('/')[0].trim() || null;
          results.push({ conversationId: m[0], title: title || 'Chat', workspace: ws });
          if (results.length >= limit) return { fromStore, items: results, active: buildActive() };
        }
        for (const a of Array.from(document.querySelectorAll('a[href*="/c/"]'))) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/c\\/([0-9a-f-]{36})/i);
          if (!m || seenIds.has(m[1])) continue;
          seenIds.add(m[1]);
          const title = (a.getAttribute('aria-label') || a.textContent || 'Chat').replace(/\\s+/g, ' ').trim().slice(0, 80);
          results.push({ conversationId: m[1], title: title || 'Chat', workspace: null });
          if (results.length >= limit) break;
        }
        return { fromStore, items: results, active: buildActive() };
      })()`,
    );
  }

  /** IDs of every chat currently alive in Antigravity, or null when its store cannot be read (never treat null as "all deleted"). */
  async getLiveConversationIds(): Promise<Set<string> | null> {
    const { fromStore, items, active } = await this.readConversations(100_000);
    if (!fromStore) return null;
    const ids = new Set(items.map((c) => c.conversationId));
    if (active?.conversationId && !active.conversationId.startsWith('draft')) ids.add(active.conversationId);
    return ids;
  }

  async listConversations(limit = 30): Promise<ConversationInfo[]> {
    const { items, active } = await this.readConversations(limit);
    if (
      active &&
      active.conversationId &&
      active.conversationId !== 'draft' &&
      !active.conversationId.startsWith('draft-') &&
      !items.some((c) => c.conversationId === active.conversationId)
    ) {
      return [active, ...items].slice(0, limit);
    }
    return items;
  }

  async switchConversation(conversationId: string): Promise<boolean> {
    return evalInAntigravity<boolean>(
      this.port,
      `(async () => {
        const targetId = ${JSON.stringify(conversationId)};
        if (window.location.href.includes(targetId)) return true;
        const clickLink = (a) => {
          a.scrollIntoView({ block: 'nearest' });
          a.focus();
          const r = a.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          a.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, pointerType: 'mouse' }));
          a.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
          a.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, pointerType: 'mouse' }));
          a.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
          a.click();
          return true;
        };
        let link = document.querySelector('[data-testid="conversation-row-sidebar"][data-cascade-id="' + targetId + '"] a') ||
                   document.querySelector('a[href*="/c/' + targetId + '"]');
        if (link) return clickLink(link);

        try {
          const root = document.getElementById('root');
          const fk = root && Object.keys(root).find(k => k.startsWith('__reactContainer') || k.startsWith('__reactFiber'));
          const seen = new Set();
          const q = [root && fk ? root[fk] : null];
          let steps = 0;
          while (q.length && steps++ < 6000) {
            const n = q.shift();
            if (!n || seen.has(n)) continue;
            seen.add(n);
            const v = n.memoizedProps && n.memoizedProps.value;
            if (v && typeof v === 'object' && typeof v.navigate === 'function' && typeof v.buildLocation === 'function') {
              await v.navigate({ to: '/c/' + targetId });
              return true;
            }
            if (n.child) q.push(n.child);
            if (n.sibling) q.push(n.sibling);
          }
        } catch (_) {}

        const scrollEl = document.querySelector('.relative.w-full.h-full.overflow-y-auto');
        if (scrollEl) {
          for (let pos = 0; pos <= scrollEl.scrollHeight; pos += 280) {
            scrollEl.scrollTop = pos;
            await new Promise(r => setTimeout(r, 50));
            link = document.querySelector('[data-testid="conversation-row-sidebar"][data-cascade-id="' + targetId + '"] a') ||
                   document.querySelector('a[href*="/c/' + targetId + '"]');
            if (link) return clickLink(link);
          }
        }
        window.location.href = window.location.origin + '/c/' + targetId + (window.location.search || '');
        return true;
      })()`,
    );
  }

  async pollTurnState(opts?: { skipTextWhileGenerating?: boolean }): Promise<TurnPollState> {
    const skipTextWhileGenerating = Boolean(opts?.skipTextWhileGenerating);
    const raw = await evalInAntigravity<{
      isGenerating: boolean;
      assistantTurnCount: number;
      lastAssistantText: string;
      modal: InteractiveModalInfo | null;
      permission: { header: string; actions: PromptAction[] } | null;
    }>(
      this.port,
      `(() => {
        ${SHARED_DOM_HELPERS}
        const chat = getChatContainer();
        const isGenerating = !!getStopButton();
        const skipText = ${JSON.stringify(skipTextWhileGenerating)} && isGenerating;

        // Primary Antigravity 2.39+ Standalone assistant response selector, with fallback
        let msgNodes = Array.from(chat.querySelectorAll('[role="article"][aria-label="Agent response"], [data-testid="agent-response"]'))
          .filter(el => !el.closest('[data-testid="agent-input-box"], [id*="SidePanelInputBox"]') && isVisible(el));
        if (msgNodes.length === 0) {
          msgNodes = Array.from(chat.querySelectorAll('[data-message-author-role="assistant"], [data-testid*="assistant-message"], .prose, .markdown-body'))
            .filter(el => !el.closest('[data-testid="agent-input-box"], [id*="SidePanelInputBox"]') && isVisible(el));
        }

        const topNodes = msgNodes.filter(n => !msgNodes.some(other => other !== n && other.contains(n)));
        const lastNode = topNodes[topNodes.length - 1] || null;
        let lastAssistantText = '';
        if (lastNode && !skipText) {
          const clone = lastNode.cloneNode(true);
          clone.querySelectorAll('style, .sr-only, .katex-mathml, math, annotation, .material-icons, .material-symbols-outlined, .material-symbols-rounded, .google-symbols, .codicon, [class*="icon"], [data-testid*="thought"], [class*="thought"]').forEach(el => el.remove());
          clone.querySelectorAll('button, [role="button"]').forEach(b => {
            const bt = (b.textContent || '').trim().toLowerCase();
            if (/^(apply|copy|run|accept|reject|review changes|cancel|submit)/.test(bt) || !bt) b.remove();
          });
          const nodeToMd = (node) => {
            if (!node) return '';
            if (node.nodeType === 3) return node.nodeValue || '';
            if (node.nodeType !== 1) return '';
            const tag = node.tagName.toLowerCase();
            if (tag === 'pre') {
              const codeEl = node.querySelector('code');
              const cls = codeEl ? (codeEl.className || '') : '';
              const lm = cls.match(/language-([a-z0-9_-]+)/i);
              const lang = lm ? lm[1] : '';
              const raw = (node.innerText || node.textContent || '').trim();
              return '\\n\`\`\`' + lang + '\\n' + raw + '\\n\`\`\`\\n';
            }
            if (tag === 'code') {
              const raw = (node.textContent || '').trim();
              return raw ? '\`' + raw + '\`' : '';
            }
            if (tag === 'br') return '\\n';
            let inner = '';
            for (const child of Array.from(node.childNodes)) inner += nodeToMd(child);
            if (tag === 'strong' || tag === 'b') return inner.trim() ? '**' + inner.trim() + '**' : '';
            if (tag === 'em' || tag === 'i') return inner.trim() ? '*' + inner.trim() + '*' : '';
            if (tag === 'a') {
              const href = node.getAttribute('href') || '';
              return href.startsWith('http') ? '[' + inner.trim() + '](' + href + ')' : inner;
            }
            if (/^h[1-6]$/.test(tag)) return inner.trim() ? '\\n### ' + inner.trim() + '\\n' : '';
            if (tag === 'li') {
              const parent = node.parentElement;
              if (parent && parent.tagName.toLowerCase() === 'ol') {
                const idx = Array.from(parent.children).indexOf(node) + 1;
                return idx + '. ' + inner.trim() + '\\n';
              }
              return '• ' + inner.trim() + '\\n';
            }
            if (tag === 'ul' || tag === 'ol') return '\\n' + inner + '\\n';
            if (tag === 'p' || tag === 'blockquote') return inner.trim() ? inner.trim() + '\\n\\n' : '';
            if (tag === 'div' || tag === 'section') return inner.endsWith('\\n') ? inner : inner + '\\n';
            return inner;
          };
          lastAssistantText = nodeToMd(clone)
            .replace(/^(Worked|Thought) for \\d+[ms](?:\\s+\\d+s)?\\s*$/gmi, '')
            .replace(/^\\s*Agent said\\s*$/gmi, '')
            .replace(/[ \\t]+\\n/g, '\\n')
            .replace(/\\n{3,}/g, '\\n\\n')
            .trim();
        }

        // Check interactive ask_question modal across document (matching antigravity-telegram-suite getInteractiveModalState)
        const modalExcluded = ${JSON.stringify(MODAL_EXCLUDED)};
        const isModalVis = (el) => {
          if (!el || el.closest(modalExcluded)) return false;
          if (el.classList && el.classList.contains('sr-only') && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'BUTTON')) return true;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          const s = window.getComputedStyle(el);
          return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity || '1') > 0;
        };
        const allRadios = Array.from(document.querySelectorAll('[role="radio"], input[type="radio"]')).filter(isModalVis);
        const allCheckboxes = Array.from(document.querySelectorAll('[role="checkbox"], input[type="checkbox"]')).filter(isModalVis);
        const radiogroups = Array.from(document.querySelectorAll('[role="radiogroup"], textarea[data-testid*="ask-question" i]')).filter(isModalVis);
        const interactiveEls = [...allRadios, ...allCheckboxes, ...radiogroups];
        let modal = null;
        let box = null;
        if (interactiveEls.length > 0) {
          let anc = interactiveEls[0].parentElement;
          while (anc && anc !== document.body) {
            if (interactiveEls.every(el => anc.contains(el))) {
              if (anc.tagName === 'FORM' || anc.tagName === 'FIELDSET' || anc.getAttribute('role') === 'dialog' || anc.classList.contains('modal') || (anc.className && String(anc.className).includes('bg-card-border'))) {
                box = anc;
                break;
              }
              if (Array.from(anc.querySelectorAll('p, h2, h3, h4, legend')).some(t => (t.textContent || '').trim().length > 5)) {
                box = anc;
                break;
              }
            }
            anc = anc.parentElement;
          }
          if (!box) {
            box = interactiveEls[0].closest('form, fieldset, [role="dialog"], .modal, [class*="bg-card-border"], div.p-4, div.p-3, div.p-2, div.border') || interactiveEls[0].parentElement?.parentElement;
          }
        }
        if (!box) {
          box = Array.from(document.querySelectorAll('.modal, [role="dialog"], .interactive-session, [data-testid*="interactive-modal"], [data-testid*="question"]')).find(isModalVis) || null;
        }
        if (!box) {
          const submitBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find(b => {
            const t = (b.textContent || '').trim().toLowerCase();
            return (t === 'submit' || t === 'skip' || t === 'proceed' || t === 'confirm') && isModalVis(b);
          });
          if (submitBtn) {
            const cand = submitBtn.closest('form, fieldset, [class*="rounded"], div.p-4, div.p-3, div.border') || submitBtn.parentElement?.parentElement;
            if (cand && !cand.querySelector('[data-lexical-editor="true"]')) box = cand;
          }
        }
        if (box && !box.querySelector('[data-lexical-editor="true"]')) {
          const cleanBox = box.cloneNode(true);
          cleanBox.querySelectorAll('style, script, svg, [class*="icon"]').forEach(s => s.remove());
          const hEl = Array.from(cleanBox.querySelectorAll('.modal-header, [data-testid*="interactive-modal"] h2, h2, h3, h4, legend, .leading-relaxed p, p, .font-semibold, .font-medium')).find(el => {
            if (el.tagName === 'BUTTON' || el.closest('button, [role="button"], [role="radiogroup"]')) return false;
            return (el.textContent || '').trim().length > 0;
          });
          const header = (hEl?.textContent || 'Question from Antigravity').trim();
          const optEls = Array.from(cleanBox.querySelectorAll('label, [role="radio"], [role="checkbox"], input[type="radio"], input[type="checkbox"], [data-testid*="option"]'));
          const options = [...new Set(optEls.map(el => {
            const c = el.cloneNode(true);
            c.querySelectorAll('textarea, input, .rounded.bg-border, span.font-mono').forEach(b => b.remove());
            return (c.textContent || '').trim().replace(/^[0-9]+[\\s.)-]+/, '').replace(/\\b\\(Recommended\\)\\b/gi, '').trim();
          }).filter(t => t && !/^(Other|Other \\(write your answer\\)|Other \\(write in\\)|Submit|Skip|Proceed|\\d+)$/i.test(t)))];
          if (options.length > 0 || box.querySelector('textarea:not([disabled]), input[type="text"]:not([disabled])')) {
            modal = { header, options, hasWriteIn: !!box.querySelector('textarea:not([disabled]), input[type="text"]:not([disabled])') };
          }
        }

        const detectPermission = () => {
          const EXCLUDED = ${JSON.stringify(PERM_EXCLUDED)};
          const APPROVE = ['allow once', 'allow this conversation', 'allow this chat', 'always allow', 'allow', 'approve', 'permit', 'run', 'accept'];
          const DENY = ['deny', 'reject', 'decline', 'cancel', 'dismiss'];
          const norm = (s) => (s || '').toLowerCase().replace(/\\s+/g, ' ').trim();
          const matchesText = (raw, list) => {
            const t = norm(raw).replace(/\\s*(alt|ctrl|shift|cmd|⌘|⌥|⇧|enter|↵).*$/i, '');
            return list.some(p => t === p || t.startsWith(p + ' '));
          };
          const buttons = [];
          for (const b of document.querySelectorAll('button')) {
            if (b.disabled) continue;
            const rawTxt = (b.textContent || '').trim();
            if (!rawTxt || rawTxt.length >= 60) continue;
            const isApp = matchesText(rawTxt, APPROVE);
            const isDen = !isApp && matchesText(rawTxt, DENY);
            if (!isApp && !isDen) continue;
            if (b.closest(EXCLUDED) || !isVisible(b)) continue;
            buttons.push({ b, isApp, isDen, label: rawTxt });
          }
          for (const entry of buttons) {
            if (!entry.isApp) continue;
            let el = entry.b.parentElement;
            for (let i = 0; i < 5 && el && el !== document.body; i++, el = el.parentElement) {
              if (el.querySelector('[data-lexical-editor="true"]')) break;
              const inCard = buttons.filter(x => el.contains(x.b));
              if (inCard.some(x => x.isDen)) {
                const seen = new Set();
                const actions = [];
                for (const x of inCard) {
                  if (!x.label || seen.has(x.label) || actions.length >= 5) continue;
                  seen.add(x.label);
                  actions.push({ label: x.label, role: x.isDen ? 'deny' : 'allow' });
                }
                const clone = el.cloneNode(true);
                clone.querySelectorAll('button, style, script, svg').forEach(n => n.remove());
                const header = (clone.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 400) || 'Permission Required';
                return { header, actions };
              }
            }
          }
          return null;
        };

        return {
          isGenerating,
          assistantTurnCount: topNodes.length,
          lastAssistantText,
          modal,
          permission: detectPermission(),
        };
      })()`,
    );

    return {
      isGenerating: raw.isGenerating,
      assistantTurnCount: raw.assistantTurnCount,
      lastAssistantText: raw.lastAssistantText,
      lastAssistantHash: raw.lastAssistantText ? hashTurnText(raw.lastAssistantText) : '',
      modal: raw.modal,
      permission: raw.permission,
    };
  }

  async sendPrompt(text: string): Promise<boolean> {
    const focused = await evalInAntigravity<boolean>(
      this.port,
      `(() => {
        ${SHARED_DOM_HELPERS}
        const editor = getChatInput();
        if (!editor) return false;
        editor.focus();
        return true;
      })()`,
    );
    if (!focused) return false;

    const sendEnter = async (client: { Input: { dispatchKeyEvent: (p: { type: 'keyDown' | 'keyUp'; key: string; code: string; windowsVirtualKeyCode: number }) => Promise<void> } }) => {
      await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    };

    await withCdpClient(this.port, async (client) => {
      const { Input } = client;
      const slashMatch = text.match(/^(\/[a-zA-Z0-9_-]+)(?:\s+([\s\S]+))?$/);
      if (slashMatch) {
        await Input.insertText({ text: slashMatch[1] });
        await new Promise((r) => setTimeout(r, 250));
        await sendEnter(client);
        await new Promise((r) => setTimeout(r, 150));
        if (slashMatch[2]) {
          await Input.insertText({ text: ` ${slashMatch[2]}` });
          await new Promise((r) => setTimeout(r, 80));
          await sendEnter(client);
        }
      } else {
        await Input.insertText({ text });
        await new Promise((r) => setTimeout(r, 80));
        await sendEnter(client);
      }
    });
    return true;
  }

  async stopGeneration(): Promise<boolean> {
    return evalInAntigravity<boolean>(
      this.port,
      `(() => {
        ${SHARED_DOM_HELPERS}
        const btn = getStopButton();
        if (!btn) return false;
        btn.click();
        return true;
      })()`,
    );
  }

  async getLatestResponse(): Promise<string> {
    const state = await this.pollTurnState();
    return state.lastAssistantText;
  }

  async getDesktopPrompt(): Promise<DetectedDesktopPrompt | null> {
    if (this.lastPromptCdpOfflineAt && Date.now() - this.lastPromptCdpOfflineAt < 5_000) {
      return null;
    }
    let found: DetectedDesktopPrompt | null;
    try {
      found = await evalAcrossTargets<DetectedDesktopPrompt | null>(
        this.port,
        `(() => {
        const isVisible = (el) => {
          if (!el) return false;
          if (el.classList && el.classList.contains('sr-only') && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'BUTTON')) return true;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          const s = window.getComputedStyle(el);
          return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity || '1') > 0;
        };
        const getConvMeta = () => {
          const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
          let conversationId = null;
          let conversationTitle = null;
          const urlMatch = window.location.href.match(/\\/c\\/([0-9a-f-]{36})/i);
          if (urlMatch) conversationId = urlMatch[1];
          const selected = document.querySelector('[data-testid="conversation-row-sidebar"][data-selected="true"]');
          if (selected && !conversationId) {
            const cid = selected.getAttribute('data-cascade-id') || selected.querySelector('a')?.getAttribute('href') || '';
            const m = cid.match(uuidRe);
            if (m) conversationId = m[0];
          }
          if (!conversationId || !conversationTitle) {
            try {
              const root = document.getElementById('root');
              const fk = root && Object.keys(root).find(k => k.startsWith('__reactContainer') || k.startsWith('__reactFiber'));
              const q = [root && fk ? root[fk] : null];
              const seen = new Set();
              let steps = 0;
              while (q.length && steps++ < 6000) {
                const n = q.shift();
                if (!n || seen.has(n)) continue;
                seen.add(n);
                const p = n.memoizedProps;
                const cand = (p && p.value && p.value.store) || (p && p.store);
                if (cand && typeof cand.getState === 'function') {
                  const st = cand.getState();
                  const cs = st?.conversation?.convoState;
                  const cid = cs?.cascadeId && uuidRe.test(cs.cascadeId) ? cs.cascadeId.match(uuidRe)[0] : conversationId;
                  if (cid && !conversationId) conversationId = cid;
                  if (cid && !conversationTitle) {
                    const sum = st?.trajectorySummaries?.summaries?.[cid];
                    const stTitle = (sum?.annotations?.title || sum?.summary || '').trim();
                    if (stTitle) conversationTitle = stTitle;
                  }
                  break;
                }
                if (n.child) q.push(n.child);
                if (n.sibling) q.push(n.sibling);
              }
            } catch (_) {}
          }
          const crumbs = Array.from(document.querySelectorAll('[data-testid="breadcrumb-segment"]'));
          if (crumbs.length >= 2) {
            conversationTitle = crumbs[1].textContent.trim();
          } else if (crumbs.length === 1) {
            const seg = crumbs[0].textContent.trim();
            if (seg && seg.toLowerCase() !== 'antigravity') conversationTitle = conversationTitle || seg;
          }
          if (!conversationTitle) {
            conversationTitle = (document.title || 'New Chat').replace(/\\s+-\\s+Antigravity$/i, '').trim() || 'New Chat';
          }
          return { conversationId: conversationId || undefined, conversationTitle };
        };

        const modalExcluded = ${JSON.stringify(MODAL_EXCLUDED)};
        const isModalVis = (el) => !!el && !el.closest(modalExcluded) && isVisible(el);
        const allRadios = Array.from(document.querySelectorAll('[role="radio"], input[type="radio"]')).filter(isModalVis);
        const allCheckboxes = Array.from(document.querySelectorAll('[role="checkbox"], input[type="checkbox"]')).filter(isModalVis);
        const radiogroups = Array.from(document.querySelectorAll('[role="radiogroup"], textarea[data-testid*="ask-question" i]')).filter(isModalVis);
        const interactiveEls = [...allRadios, ...allCheckboxes, ...radiogroups];
        let box = null;
        if (interactiveEls.length > 0) {
          let anc = interactiveEls[0].parentElement;
          while (anc && anc !== document.body) {
            if (interactiveEls.every(el => anc.contains(el))) {
              if (anc.tagName === 'FORM' || anc.tagName === 'FIELDSET' || anc.getAttribute('role') === 'dialog' || anc.classList.contains('modal') || (anc.className && String(anc.className).includes('bg-card-border'))) {
                box = anc;
                break;
              }
              if (Array.from(anc.querySelectorAll('p, h2, h3, h4, legend')).some(t => (t.textContent || '').trim().length > 5)) {
                box = anc;
                break;
              }
            }
            anc = anc.parentElement;
          }
          if (!box) {
            box = interactiveEls[0].closest('form, fieldset, [role="dialog"], .modal, [class*="bg-card-border"], div.p-4, div.p-3, div.p-2, div.border') || interactiveEls[0].parentElement?.parentElement;
          }
        }
        if (!box) {
          box = Array.from(document.querySelectorAll('.modal, [role="dialog"], .interactive-session, [data-testid*="interactive-modal"], [data-testid*="question"]')).find(isModalVis) || null;
        }
        if (!box) {
          const submitBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find(b => {
            const t = (b.textContent || '').trim().toLowerCase();
            return (t === 'submit' || t === 'skip' || t === 'proceed' || t === 'confirm') && isModalVis(b);
          });
          if (submitBtn) {
            const cand = submitBtn.closest('form, fieldset, [class*="rounded"], div.p-4, div.p-3, div.border') || submitBtn.parentElement?.parentElement;
            if (cand && !cand.querySelector('[data-lexical-editor="true"]')) box = cand;
          }
        }
        if (box && !box.querySelector('[data-lexical-editor="true"]')) {
          const cleanBox = box.cloneNode(true);
          cleanBox.querySelectorAll('style, script, svg, [class*="icon"]').forEach(s => s.remove());
          const hEl = Array.from(cleanBox.querySelectorAll('.modal-header, [data-testid*="interactive-modal"] h2, h2, h3, h4, legend, .leading-relaxed p, p, .font-semibold, .font-medium')).find(el => {
            if (el.tagName === 'BUTTON' || el.closest('button, [role="button"], [role="radiogroup"]')) return false;
            return (el.textContent || '').trim().length > 0;
          });
          const header = (hEl?.textContent || 'Question from Antigravity').trim();
          const optEls = Array.from(cleanBox.querySelectorAll('label, [role="radio"], [role="checkbox"], input[type="radio"], input[type="checkbox"], [data-testid*="option"]'));
          const options = [...new Set(optEls.map(el => {
            const c = el.cloneNode(true);
            c.querySelectorAll('textarea, input, .rounded.bg-border, span.font-mono').forEach(b => b.remove());
            return (c.textContent || '').trim().replace(/^[0-9]+[\\s.)-]+/, '').replace(/\\b\\(Recommended\\)\\b/gi, '').trim();
          }).filter(t => t && !/^(Other|Other \\(write your answer\\)|Other \\(write in\\)|Submit|Skip|Proceed|\\d+)$/i.test(t)))];
          if (options.length > 0) {
            return { kind: 'modal', header, actions: [], options, ...getConvMeta() };
          }
        }

        const EXCLUDED = ${JSON.stringify(PERM_EXCLUDED)};
        const APPROVE = ['allow once', 'allow this conversation', 'allow this chat', 'always allow', 'allow', 'approve', 'permit', 'run', 'accept'];
        const DENY = ['deny', 'reject', 'decline', 'cancel', 'dismiss'];
        const norm = (s) => (s || '').toLowerCase().replace(/\\s+/g, ' ').trim();
        const matchesText = (raw, list) => {
          const t = norm(raw).replace(/\\s*(alt|ctrl|shift|cmd|⌘|⌥|⇧|enter|↵).*$/i, '');
          return list.some(p => t === p || t.startsWith(p + ' '));
        };
        const buttons = [];
        for (const b of document.querySelectorAll('button')) {
          if (b.disabled) continue;
          const rawTxt = (b.textContent || '').trim();
          if (!rawTxt || rawTxt.length >= 60) continue;
          const isApp = matchesText(rawTxt, APPROVE);
          const isDen = !isApp && matchesText(rawTxt, DENY);
          if (!isApp && !isDen) continue;
          if (b.closest(EXCLUDED) || !isVisible(b)) continue;
          buttons.push({ b, isApp, isDen, label: rawTxt });
        }
        for (const entry of buttons) {
          if (!entry.isApp) continue;
          let el = entry.b.parentElement;
          for (let i = 0; i < 5 && el && el !== document.body; i++, el = el.parentElement) {
            if (el.querySelector('[data-lexical-editor="true"]')) break;
            const inCard = buttons.filter(x => el.contains(x.b));
            if (inCard.some(x => x.isDen)) {
              const seen = new Set();
              const actions = [];
              for (const x of inCard) {
                if (!x.label || seen.has(x.label) || actions.length >= 5) continue;
                seen.add(x.label);
                actions.push({ label: x.label, role: x.isDen ? 'deny' : 'allow' });
              }
              const clone = el.cloneNode(true);
              clone.querySelectorAll('button, style, script, svg').forEach(n => n.remove());
              const header = (clone.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 400) || 'Permission Required';
              return { kind: 'permission', header, actions, ...getConvMeta() };
            }
          }
        }
        return null;
      })()`,
        (val) => Boolean(val),
      );
      this.lastPromptCdpOfflineAt = 0;
    } catch (err) {
      if (err instanceof CdpUnreachableError) {
        this.lastPromptCdpOfflineAt = Date.now();
        return null;
      }
      throw err;
    }
    return found ?? null;
  }

  async clickPermissionButton(label: string): Promise<boolean> {
    const res = await evalAcrossTargets<boolean>(
      this.port,
      `(() => {
        const EXCLUDED = ${JSON.stringify(PERM_EXCLUDED)};
        const want = ${JSON.stringify(label)};
        const btns = Array.from(document.querySelectorAll('button')).filter(b => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && !b.disabled && !b.closest(EXCLUDED);
        });
        const btn = btns.find(x => (x.textContent || '').trim() === want)
          || btns.find(x => (x.textContent || '').trim().toLowerCase() === want.toLowerCase());
        if (!btn) return false;
        btn.scrollIntoView({ block: 'nearest' });
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
        btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
        btn.click();
        return true;
      })()`,
      (val) => val === true,
    );
    return res === true;
  }

  async answerModalOption(optionIndexOneBased: number): Promise<boolean> {
    const res = await evalAcrossTargets<boolean>(
      this.port,
      `(async () => {
        const modalExcluded = ${JSON.stringify(MODAL_EXCLUDED)};
        const isModalVis = (el) => {
          if (!el || el.closest(modalExcluded)) return false;
          if (el.classList && el.classList.contains('sr-only') && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'BUTTON')) return true;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          const s = window.getComputedStyle(el);
          return s.display !== 'none' && s.visibility !== 'hidden';
        };
        const fireClick = (el) => {
          el.scrollIntoView({ block: 'nearest' });
          el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
          el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
          el.click();
        };
        const radios = Array.from(document.querySelectorAll('[role="radio"], input[type="radio"], [role="checkbox"], input[type="checkbox"]')).filter(isModalVis);
        const target = radios[${optionIndexOneBased - 1}];
        if (!target) return false;
        const clickTarget = target.closest('label, [role="radio"], [role="checkbox"]') || target;
        fireClick(clickTarget);
        await new Promise(r => setTimeout(r, 200));
        const allBtns = Array.from(document.querySelectorAll('button')).filter(b => isModalVis(b) && !b.disabled);
        const submit = allBtns.find(b => {
          const t = (b.textContent || '').trim().toLowerCase();
          return t.includes('submit') || t.includes('proceed') || t.includes('confirm') || t.includes('continue') || t === 'send';
        });
        if (submit) {
          fireClick(submit);
        }
        return true;
      })()`,
      (val) => val === true,
    );
    return res === true;
  }

  async getCurrentModel(): Promise<string | null> {
    return evalInAntigravity<string | null>(
      this.port,
      `(() => {
        const lbl = document.querySelector('[data-testid="model-selector-trigger-label"]');
        const lblTxt = lbl ? (lbl.textContent || '').trim() : '';
        if (lblTxt) return lblTxt;
        const trig = document.querySelector('[data-testid="model-selector-trigger"]');
        if (!trig) return null;
        const aria = trig.getAttribute('aria-label') || '';
        const m = aria.match(/(?:current|当前)[：:]\\s*(.+)$/i);
        const raw = (m && m[1] ? m[1] : trig.textContent || '').trim();
        const cleaned = raw.replace(/\\.\\s*Applies to[\\s\\S]*$/i, '').trim();
        return cleaned || null;
      })()`,
    );
  }

  private async cdpClickPoint(
    input: { dispatchMouseEvent: (p: { type: 'mousePressed' | 'mouseReleased' | 'mouseMoved'; x: number; y: number; button?: 'none' | 'left' | 'middle' | 'right'; clickCount?: number }) => Promise<void> },
    x: number,
    y: number,
  ): Promise<void> {
    await input.dispatchMouseEvent({ type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await input.dispatchMouseEvent({ type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  private async cdpEscapeMenus(
    input: { dispatchKeyEvent: (p: { type: 'keyDown' | 'keyUp' | 'rawKeyDown' | 'char'; key?: string; code?: string; windowsVirtualKeyCode?: number }) => Promise<void> },
    times = 3,
  ): Promise<void> {
    for (let i = 0; i < times; i++) {
      await input.dispatchKeyEvent({ type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  private async openModelPanel(
    runtime: { evaluate: (p: { expression: string; awaitPromise?: boolean; returnByValue?: boolean }) => Promise<{ result: { value?: unknown } }> },
    input: { dispatchMouseEvent: (p: { type: 'mousePressed' | 'mouseReleased' | 'mouseMoved'; x: number; y: number; button?: 'none' | 'left' | 'middle' | 'right'; clickCount?: number }) => Promise<void> },
  ): Promise<{ opened: boolean; mainMenuId: string | null }> {
    const checkPanel = async () => {
      const res = await runtime.evaluate({
        expression: `(() => {
          const panel = document.querySelector('[data-testid="model-selector-panel"]');
          if (panel && panel.offsetWidth > 0 && panel.offsetHeight > 0) {
            const menu = panel.closest('[role="menu"]');
            return { opened: true, mainMenuId: menu ? (menu.id || null) : null };
          }
          const trig = document.querySelector('[data-testid="model-selector-trigger"]');
          if (!trig) return { opened: false, pt: null };
          const r = trig.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return { opened: false, pt: null };
          return { opened: false, pt: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } };
        })()`,
        returnByValue: true,
      });
      return res.result?.value as { opened: boolean; mainMenuId?: string | null; pt?: { x: number; y: number } | null };
    };

    const initial = await checkPanel();
    if (initial.opened) return { opened: true, mainMenuId: initial.mainMenuId ?? null };
    if (!initial.pt) return { opened: false, mainMenuId: null };

    await this.cdpClickPoint(input, initial.pt.x, initial.pt.y);
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const state = await checkPanel();
      if (state.opened) return { opened: true, mainMenuId: state.mainMenuId ?? null };
    }
    return { opened: false, mainMenuId: null };
  }

  private async readEffortMenuOptions(
    runtime: { evaluate: (p: { expression: string; awaitPromise?: boolean; returnByValue?: boolean }) => Promise<{ result: { value?: unknown } }> },
    excludeMenuIds: string[],
  ): Promise<{ menuId: string; options: { label: string; effort: string; checked: boolean; x: number; y: number }[] } | null> {
    const res = await runtime.evaluate({
      expression: `(() => {
        const exclude = new Set(${JSON.stringify(excludeMenuIds)});
        const menus = Array.from(document.querySelectorAll('[role="menu"]')).filter(m => {
          if (m.offsetWidth === 0 || m.offsetHeight === 0) return false;
          if (m.id && exclude.has(m.id)) return false;
          return !!m.querySelector('[role="menuitemradio"]');
        });
        const menu = menus[menus.length - 1];
        if (!menu) return null;
        const options = Array.from(menu.querySelectorAll('[role="menuitemradio"]'))
          .filter(el => el.offsetWidth > 0 && el.getAttribute('aria-disabled') !== 'true' && !el.hasAttribute('data-disabled'))
          .map(el => {
            const inner = el.querySelector('[data-testid="model-selector-effort-option"], [data-effort], [data-tier]') || el;
            const r = el.getBoundingClientRect();
            return {
              label: (inner.textContent || el.textContent || '').trim(),
              effort: (inner.getAttribute('data-effort') || inner.getAttribute('data-tier') || '').trim(),
              checked: el.getAttribute('aria-checked') === 'true' || el.hasAttribute('data-checked'),
              x: Math.round(r.left + r.width / 2),
              y: Math.round(r.top + r.height / 2),
            };
          })
          .filter(o => o.label.length > 0);
        if (options.length === 0) return null;
        return { menuId: menu.id || '', options };
      })()`,
      returnByValue: true,
    });
    return (res.result?.value as { menuId: string; options: { label: string; effort: string; checked: boolean; x: number; y: number }[] } | null) ?? null;
  }

  private async pollEffortMenuOptions(
    runtime: { evaluate: (p: { expression: string; awaitPromise?: boolean; returnByValue?: boolean }) => Promise<{ result: { value?: unknown } }> },
    excludeMenuIds: string[],
    maxWaitMs = 450,
  ) {
    const steps = Math.max(1, Math.ceil(maxWaitMs / 45));
    for (let i = 0; i < steps; i++) {
      await new Promise((r) => setTimeout(r, 45));
      const found = await this.readEffortMenuOptions(runtime, excludeMenuIds);
      if (found) return found;
    }
    return null;
  }

  private async readOrchestratorRows(
    runtime: { evaluate: (p: { expression: string; awaitPromise?: boolean; returnByValue?: boolean }) => Promise<{ result: { value?: unknown } }> },
    excludeMenuIds: string[],
  ): Promise<{ menuId: string; rows: { baseName: string; x: number; y: number; fiberTiers: string[] | null }[] } | null> {
    const res = await runtime.evaluate({
      expression: `(() => {
        ${FIBER_TIERS_HELPER}
        const exclude = new Set(${JSON.stringify(excludeMenuIds)});
        const rows = Array.from(document.querySelectorAll('[data-testid="orchestrator-picker-row"]'))
          .filter(el => el.offsetWidth > 0 && el.getAttribute('aria-disabled') !== 'true' && !el.hasAttribute('data-disabled'));
        if (rows.length === 0) return null;
        const menu = rows[0].closest('[role="menu"]');
        const menuId = menu ? (menu.id || '') : '';
        if (menuId && exclude.has(menuId)) return null;
        return {
          menuId,
          rows: rows.map(el => {
            const r = el.getBoundingClientRect();
            const baseName = (el.getAttribute('data-model-base') || el.textContent || '').trim();
            return {
              baseName,
              x: Math.round(r.left + r.width / 2),
              y: Math.round(r.top + r.height / 2),
              fiberTiers: extractFiberTiers(el),
            };
          }).filter(r => r.baseName.length > 0),
        };
      })()`,
      returnByValue: true,
    });
    return (res.result?.value as { menuId: string; rows: { baseName: string; x: number; y: number; fiberTiers: string[] | null }[] } | null) ?? null;
  }

  private matchEffortOption<T extends { label: string; effort: string }>(options: T[], wanted?: string): T | undefined {
    if (!wanted) return undefined;
    const aliasGroups = [
      ['extra', 'xhigh', 'x-high', 'extrahigh', 'extra-high', 'extra high', 'extra_high'],
      ['minimal', 'min'],
      ['medium', 'med'],
      ['maximum', 'max'],
    ];
    const lower = wanted.trim().toLowerCase();
    const compact = normalizeModelToken(wanted);
    const aliases = new Set([lower, compact]);
    for (const grp of aliasGroups) {
      if (grp.some((g) => g === lower || normalizeModelToken(g) === compact)) {
        for (const a of grp) {
          aliases.add(a);
          aliases.add(normalizeModelToken(a));
        }
      }
    }
    return (
      options.find((o) => {
        const vals = [o.effort, o.label].map((v) => v.trim().toLowerCase()).filter(Boolean);
        return vals.some((v) => aliases.has(v) || aliases.has(normalizeModelToken(v)));
      }) ||
      options.find((o) => {
        const vals = [o.effort, o.label].map((v) => normalizeModelToken(v)).filter(Boolean);
        return vals.some((v) => Array.from(aliases).some((a) => a.length >= 2 && v.startsWith(a)));
      })
    );
  }

  async listModels(): Promise<{ current: string | null; groups: ModelGroup[] }> {
    return withCdpClient(this.port, async (client) => {
      const { Runtime, Input } = client;

      const currentRes = await Runtime.evaluate({
        expression: `(() => {
          const lbl = document.querySelector('[data-testid="model-selector-trigger-label"]');
          const lblTxt = lbl ? (lbl.textContent || '').trim() : '';
          if (lblTxt) return lblTxt;
          const trig = document.querySelector('[data-testid="model-selector-trigger"]');
          if (!trig) return null;
          const aria = trig.getAttribute('aria-label') || '';
          const m = aria.match(/(?:current|当前)[：:]\\s*(.+)$/i);
          const raw = (m && m[1] ? m[1] : trig.textContent || '').trim();
          return raw.replace(/\\.\\s*Applies to[\\s\\S]*$/i, '').trim() || null;
        })()`,
        returnByValue: true,
      });
      const current = (currentRes.result?.value as string | null) ?? null;

      let hoveredNested = false;
      try {
        const { opened, mainMenuId } = await this.openModelPanel(Runtime, Input);
        if (!opened) {
          return { current, groups: [] };
        }

        const topRowsRes = await Runtime.evaluate({
          expression: `(() => {
            ${FIBER_TIERS_HELPER}
            const panel = document.querySelector('[data-testid="model-selector-panel"]');
            if (!panel) return [];
            const isDis = (el) => !el || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled');
            const out = [];
            for (const row of Array.from(panel.querySelectorAll('[role="menuitem"]'))) {
              if (isDis(row) || row.offsetWidth === 0 || row.offsetHeight === 0) continue;
              const tid = row.getAttribute('data-testid') || '';
              if (tid === 'model-selector-view-usage' || tid === 'model-selector-plan-footer') continue;
              const r = row.getBoundingClientRect();
              const pt = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
              if (tid === 'model-selector-effort-group-row' || row.querySelector('[data-testid="model-selector-effort-group"]')) {
                const baseName = (row.getAttribute('data-model-base') || row.querySelector('[data-model-base]')?.getAttribute('data-model-base') || row.textContent || '').trim();
                if (baseName) out.push({ kind: 'effort', baseName, fiberTiers: extractFiberTiers(row), ...pt });
              } else if (tid === 'model-selector-orchestrator') {
                out.push({ kind: 'orchestrator', baseName: 'Orchestrator', fiberTiers: null, ...pt });
              } else if (tid === 'model-selector-item') {
                const baseName = (row.getAttribute('data-model-label') || row.textContent || '').replace(/(Notice|New|Unavailable)$/i, '').trim();
                if (baseName) out.push({ kind: 'direct', baseName, fiberTiers: null, ...pt });
              }
            }
            return out;
          })()`,
          returnByValue: true,
        });
        const topRows =
          (topRowsRes.result?.value as {
            kind: 'effort' | 'orchestrator' | 'direct';
            baseName: string;
            fiberTiers: string[] | null;
            x: number;
            y: number;
          }[]) ?? [];

        const groups: ModelGroup[] = [];
        const baseExclude = mainMenuId ? [mainMenuId] : [];
        let lastSubmenuId: string | null = null;

        for (const row of topRows) {
          if (row.kind === 'direct') {
            groups.push({
              baseName: row.baseName,
              tiers: [],
              ...isModelGroupCurrent(current, row.baseName, false),
            });
            continue;
          }

          if (row.kind === 'effort') {
            let tiers = row.fiberTiers && row.fiberTiers.length > 0 ? row.fiberTiers : null;
            if (!tiers) {
              hoveredNested = true;
              const ex = lastSubmenuId ? [...baseExclude, lastSubmenuId] : baseExclude;
              await Input.dispatchMouseEvent({ type: 'mouseMoved', x: row.x, y: row.y });
              let sub = await this.pollEffortMenuOptions(Runtime, ex, 250);
              if (!sub) {
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: row.x + 2, y: row.y });
                sub = await this.pollEffortMenuOptions(Runtime, ex, 300);
              }
              if (sub?.menuId) lastSubmenuId = sub.menuId;
              tiers = sub ? sub.options.map((o) => o.label) : ['Low', 'Medium', 'High'];
            }
            groups.push({
              baseName: row.baseName,
              tiers,
              ...isModelGroupCurrent(current, row.baseName, false),
            });
            continue;
          }

          if (row.kind === 'orchestrator') {
            hoveredNested = true;
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: row.x, y: row.y });
            let orchMenu: {
              menuId: string;
              rows: { baseName: string; x: number; y: number; fiberTiers: string[] | null }[];
            } | null = null;
            for (let i = 0; i < 14; i++) {
              if (i === 4 || i === 9) {
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: row.x, y: Math.max(0, row.y - 28) });
                await new Promise((r) => setTimeout(r, 30));
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: row.x, y: row.y });
              }
              await new Promise((r) => setTimeout(r, 45));
              orchMenu = await this.readOrchestratorRows(Runtime, baseExclude);
              if (orchMenu) break;
            }
            if (!orchMenu) continue;
            const orchExcludeBase = orchMenu.menuId ? [...baseExclude, orchMenu.menuId] : [...baseExclude];
            let lastOrchSubId: string | null = null;
            for (const oRow of orchMenu.rows) {
              let tiers = oRow.fiberTiers && oRow.fiberTiers.length > 0 ? oRow.fiberTiers : null;
              if (!tiers) {
                const ex = lastOrchSubId ? [...orchExcludeBase, lastOrchSubId] : orchExcludeBase;
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: oRow.x, y: oRow.y });
                let sub = await this.pollEffortMenuOptions(Runtime, ex, 250);
                if (!sub) {
                  await Input.dispatchMouseEvent({ type: 'mouseMoved', x: oRow.x + 2, y: oRow.y });
                  sub = await this.pollEffortMenuOptions(Runtime, ex, 300);
                }
                if (sub?.menuId) lastOrchSubId = sub.menuId;
                tiers = sub ? sub.options.map((o) => o.label) : ['Low', 'Medium', 'High'];
              }
              groups.push({
                baseName: `Orchestrator (${oRow.baseName})`,
                tiers,
                ...isModelGroupCurrent(current, oRow.baseName, true),
              });
            }
            lastSubmenuId = orchMenu.menuId || lastSubmenuId;
          }
        }

        return { current, groups };
      } finally {
        await this.cdpEscapeMenus(Input, hoveredNested ? 3 : 2).catch(() => undefined);
      }
    });
  }

  async switchModel(baseName: string, effort?: string): Promise<boolean> {
    return withCdpClient(this.port, async (client) => {
      const { Runtime, Input } = client;

      const orchMatch = baseName.trim().match(/^orchestrator\s*\((.+)\)$/i);
      const isOrch = Boolean(orchMatch);
      const targetBase = (orchMatch ? orchMatch[1] : baseName).trim();
      const targetNorm = normalizeModelToken(targetBase);

      let switched = false;
      try {
        const { opened, mainMenuId } = await this.openModelPanel(Runtime, Input);
        if (!opened) return false;
        const excludeIds = mainMenuId ? [mainMenuId] : [];

        if (isOrch) {
          const orchPtRes = await Runtime.evaluate({
            expression: `(() => {
              const el = document.querySelector('[data-testid="model-selector-panel"] [data-testid="model-selector-orchestrator"]');
              if (!el || el.offsetWidth === 0) return null;
              const r = el.getBoundingClientRect();
              return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            })()`,
            returnByValue: true,
          });
          const orchPt = orchPtRes.result?.value as { x: number; y: number } | null;
          if (!orchPt) return false;

          await Input.dispatchMouseEvent({ type: 'mouseMoved', x: orchPt.x, y: orchPt.y });
          let orchMenu: { menuId: string; rows: { baseName: string; x: number; y: number }[] } | null = null;
          for (let i = 0; i < 11; i++) {
            await new Promise((r) => setTimeout(r, 45));
            orchMenu = await this.readOrchestratorRows(Runtime, excludeIds);
            if (orchMenu) break;
          }
          if (!orchMenu) return false;

          const matchedOrchRow =
            orchMenu.rows.find((r) => normalizeModelToken(r.baseName) === targetNorm) ||
            orchMenu.rows.find((r) => normalizeModelToken(r.baseName).includes(targetNorm));
          if (!matchedOrchRow) return false;

          await Input.dispatchMouseEvent({ type: 'mouseMoved', x: matchedOrchRow.x, y: matchedOrchRow.y });
          const orchExclude = orchMenu.menuId ? [...excludeIds, orchMenu.menuId] : [...excludeIds];
          const sub = await this.pollEffortMenuOptions(Runtime, orchExclude, 500);
          if (!sub) return false;

          const eff =
            this.matchEffortOption(sub.options, effort) ||
            sub.options.find((o) => o.checked) ||
            this.matchEffortOption(sub.options, 'Medium') ||
            sub.options[0];
          if (!eff) return false;

          await this.cdpClickPoint(Input, eff.x, eff.y);
          await new Promise((r) => setTimeout(r, 200));
          switched = true;
          return true;
        }

        const rowRes = await Runtime.evaluate({
          expression: `(() => {
            const panel = document.querySelector('[data-testid="model-selector-panel"]');
            if (!panel) return null;
            const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
            const wantNorm = ${JSON.stringify(targetNorm)};
            const isDis = (el) => !el || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled');

            const direct = Array.from(panel.querySelectorAll('[data-testid="model-selector-item"]')).find(el => {
              if (isDis(el) || el.offsetWidth === 0) return false;
              const lbl = el.getAttribute('data-model-label') || (el.textContent || '').replace(/(Notice|New|Unavailable)$/i, '').trim();
              return norm(lbl) === wantNorm;
            });
            if (direct) {
              const r = direct.getBoundingClientRect();
              return { kind: 'direct', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }

            const effortRow = Array.from(panel.querySelectorAll('[data-testid="model-selector-effort-group-row"]')).find(el => {
              if (isDis(el) || el.offsetWidth === 0) return false;
              const base = el.getAttribute('data-model-base') || el.querySelector('[data-model-base]')?.getAttribute('data-model-base') || el.textContent || '';
              return norm(base) === wantNorm;
            });
            if (effortRow) {
              const r = effortRow.getBoundingClientRect();
              return { kind: 'effort', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }
            return null;
          })()`,
          returnByValue: true,
        });
        const row = rowRes.result?.value as { kind: 'direct' | 'effort'; x: number; y: number } | null;
        if (!row) return false;

        if (row.kind === 'direct') {
          await this.cdpClickPoint(Input, row.x, row.y);
          await new Promise((r) => setTimeout(r, 200));
          switched = true;
          return true;
        }

        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: row.x, y: row.y });
        const sub = await this.pollEffortMenuOptions(Runtime, excludeIds, 500);
        if (!sub) return false;

        const eff =
          this.matchEffortOption(sub.options, effort) ||
          this.matchEffortOption(sub.options, 'Medium') ||
          sub.options[0];
        if (!eff) return false;

        await this.cdpClickPoint(Input, eff.x, eff.y);
        await new Promise((r) => setTimeout(r, 200));
        switched = true;
        return true;
      } finally {
        if (!switched) {
          await this.cdpEscapeMenus(Input).catch(() => undefined);
        }
      }
    });
  }

  async getCurrentMode(): Promise<string | null> {
    return evalInAntigravity<string | null>(
      this.port,
      `(() => {
        const btn = document.querySelector('[data-testid="permissions-selector-trigger"]');
        return btn ? (btn.textContent || '').trim() || null : null;
      })()`,
    );
  }

  async switchMode(modeInput: string): Promise<{ ok: boolean; current?: string }> {
    const raw = modeInput.trim().toLowerCase();
    // Antigravity's "Request Review" preset has the testid `permissions-preset-option-default`.
    let modeKey = 'default';
    if (raw.includes('turbo')) modeKey = 'turbo';
    else if (raw.includes('auto')) modeKey = 'auto';

    return withCdpClient(this.port, async (client) => {
      const { Runtime, Input } = client;
      const centerOf = async (selector: string) =>
        (
          await Runtime.evaluate({
            expression: `(() => {
              const el = document.querySelector(${JSON.stringify(selector)});
              if (!el || el.offsetWidth === 0) return null;
              const r = el.getBoundingClientRect();
              return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            })()`,
            returnByValue: true,
          })
        ).result?.value as { x: number; y: number } | null;

      const trigger = await centerOf('[data-testid="permissions-selector-trigger"]');
      if (!trigger) return { ok: false };

      let picked = false;
      try {
        await this.cdpClickPoint(Input, trigger.x, trigger.y);
        const optSel = `[data-testid="permissions-preset-option-${modeKey}"]`;
        let opt: { x: number; y: number } | null = null;
        for (let i = 0; i < 10 && !opt; i++) {
          await new Promise((r) => setTimeout(r, 50));
          opt = await centerOf(optSel);
        }
        if (!opt) return { ok: false };
        await this.cdpClickPoint(Input, opt.x, opt.y);
        picked = true;
        await new Promise((r) => setTimeout(r, 250));
        const current = (
          await Runtime.evaluate({
            expression: `(document.querySelector('[data-testid="permissions-selector-trigger"]')?.textContent || '').trim()`,
            returnByValue: true,
          })
        ).result?.value as string | undefined;
        return { ok: true, current: current || undefined };
      } finally {
        if (!picked) await this.cdpEscapeMenus(Input).catch(() => undefined);
      }
    });
  }

  async getQuota(): Promise<QuotaReport> {
    const rawJson = await evalInAntigravity<string>(
      this.port,
      `(async () => {
        const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
        const normReset = (raw) => {
          if (!raw) return undefined;
          if (typeof raw === 'string') {
            const ms = Date.parse(raw);
            return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
          }
          if (typeof raw === 'object' && raw.seconds != null) {
            const secs = Number(raw.seconds);
            if (Number.isFinite(secs) && secs > 0) return new Date(secs * 1000).toISOString();
          }
          return undefined;
        };
        const normPct = (b) => {
          const val = typeof b?.remainingFraction === 'number'
            ? b.remainingFraction
            : (typeof b?.remaining_fraction === 'number'
              ? b.remaining_fraction
              : (typeof b?.remaining?.value === 'number' ? b.remaining.value : 1));
          return Math.round(Math.max(0, Math.min(1, Number(val))) * 100);
        };

        const root = document.getElementById('root') || document.body;
        const fk = root && Object.keys(root).find(k => k.startsWith('__reactContainer') || k.startsWith('__reactFiber'));
        let ls = null;
        let store = null;
        if (fk) {
          const q = [root[fk]];
          const seen = new Set();
          let steps = 0;
          while (q.length && steps++ < 6000) {
            const f = q.shift();
            if (!f || seen.has(f)) continue;
            seen.add(f);
            const p = f.memoizedProps;
            if (p && p.store && typeof p.store.getState === 'function' && !store) store = p.store;
            const val = p && p.value;
            const cand = val?.core?.projectManagementService?.lsClient || val?.core?.authService?._lsClient || val?.core?.lsClient;
            if (cand && !ls) ls = cand;
            if (store && ls) break;
            if (f.child) q.push(f.child);
            if (f.sibling) q.push(f.sibling);
          }
        }

        let liveStatus = null;
        let liveSummary = null;
        if (ls) {
          const tasks = [];
          if (typeof ls.getUserStatus === 'function') {
            tasks.push(withTimeout(ls.getUserStatus({ metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' } }), 3500)
              .then(r => { liveStatus = r?.userStatus || r || null; }).catch(() => {}));
          }
          if (typeof ls.retrieveUserQuotaSummary === 'function') {
            tasks.push(withTimeout(ls.retrieveUserQuotaSummary({ forceRefresh: true, bypassCache: true }).catch(() => ls.retrieveUserQuotaSummary({})), 3500)
              .then(r => { liveSummary = r?.response || r || null; }).catch(() => {}));
          }
          await Promise.all(tasks);
        }

        const redux = store ? store.getState() : null;
        const st = liveStatus || redux?.userStatus || {};
        const summary = (liveSummary && Array.isArray(liveSummary.groups) && liveSummary.groups.length > 0)
          ? liveSummary
          : (redux?.modelQuotaApi?.queries?.all?.data || liveSummary);

        const families = [];
        if (summary && Array.isArray(summary.groups) && summary.groups.length > 0) {
          for (const g of summary.groups) {
            const name = String(g.displayName || g.display_name || '').trim();
            if (!name || /orchestrator|image|autocomplete/i.test(name)) continue;
            const buckets = [];
            for (const b of (g.buckets || [])) {
              const bid = String(b.bucketId || b.bucket_id || '').toLowerCase();
              const bwin = String(b.window || '').toLowerCase();
              const bname = String(b.displayName || b.display_name || '').toLowerCase();
              const is5h = bwin === '5h' || /5h|five.?hour|5-hour/.test(bid + ' ' + bname);
              const isWeekly = bwin === 'weekly' || /weekly/.test(bid + ' ' + bname);
              if (!is5h && !isWeekly) continue;
              buckets.push({
                window: is5h ? '5h' : 'weekly',
                remainingPercent: normPct(b),
                resetTime: normReset(b.resetTime ?? b.reset_time),
                disabled: Boolean(b.disabled),
              });
            }
            if (buckets.length > 0) families.push({ name, buckets });
          }
        }

        if (families.length === 0) {
          const configs = st?.cascadeModelConfigData?.clientModelConfigs || [];
          const famMap = new Map();
          for (const c of configs) {
            const label = String(c.label || c.modelOrAlias?.model || '').trim();
            if (!label || /(autocomplete|inline|^tab_|tab_flash|tab_jump|orchestrator|image|imagen)/i.test(label)) continue;
            let fam = null;
            if (/^gemini/i.test(label)) fam = 'Gemini';
            else if (/^claude/i.test(label)) fam = 'Claude';
            else if (/^gpt/i.test(label)) fam = 'GPT';
            if (!fam) continue;
            const pct = normPct(c.quotaInfo);
            const reset = normReset(c.quotaInfo?.resetTime);
            const prev = famMap.get(fam);
            if (!prev || pct < prev.remainingPercent) {
              famMap.set(fam, { window: '5h', remainingPercent: pct, resetTime: reset });
            }
          }
          for (const [name, bucket] of famMap.entries()) {
            families.push({ name, buckets: [bucket] });
          }
        }

        return JSON.stringify({
          email: st.email ? String(st.email) : null,
          tier: st.userTier?.name ? String(st.userTier.name) : null,
          families,
        });
      })()`,
    );
    try {
      return JSON.parse(rawJson) as QuotaReport;
    } catch {
      return { email: null, tier: null, families: [] };
    }
  }

  /** Inspect signed-in accounts via Antigravity UI/CDP only (never touches state.vscdb or OS credential stores). */
  async getAccounts(): Promise<AccountInfo> {
    const fast = await evalInAntigravity<{ reduxEmail: string | null; uiEmails: string[] }>(
      this.port,
      `(() => {
        let reduxEmail = null;
        try {
          const root = document.getElementById('root') || document.body;
          const fk = root && Object.keys(root).find(k => k.startsWith('__reactContainer') || k.startsWith('__reactFiber'));
          if (fk) {
            const q = [root[fk]];
            const seen = new Set();
            let steps = 0;
            while (q.length && steps++ < 6000) {
              const f = q.shift();
              if (!f || seen.has(f)) continue;
              seen.add(f);
              const p = f.memoizedProps;
              const cand = (p && p.store) || (p && p.value && p.value.store);
              if (cand && typeof cand.getState === 'function') {
                const email = cand.getState()?.userStatus?.email;
                if (email) reduxEmail = String(email);
                break;
              }
              if (f.child) q.push(f.child);
              if (f.sibling) q.push(f.sibling);
            }
          }
        } catch (_) {}
        const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
        const profileBtn = btns.find(b => /account|profile|@/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')));
        const text = profileBtn ? ((profileBtn.textContent || '') + ' ' + (profileBtn.getAttribute('aria-label') || '')) : '';
        const uiEmails = text.match(/[\\w.+-]+@[\\w.-]+\\.[a-z]{2,}/gi) || [];
        return { reduxEmail, uiEmails };
      })()`,
    ).catch(() => ({ reduxEmail: null, uiEmails: [] }));

    let activeEmail = fast.reduxEmail;
    if (!activeEmail && fast.uiEmails.length === 0) {
      const quota = await this.getQuota().catch(() => ({ email: null, tier: null, families: [] }));
      activeEmail = quota.email;
    }

    const emails = [...new Set([activeEmail, ...fast.uiEmails].filter((x): x is string => Boolean(x)))];
    return {
      activeEmail: activeEmail ?? emails[0] ?? null,
      availableEmails: emails,
    };
  }

  /** Trigger Antigravity UI account switcher via CDP only; never writes state.vscdb or OS credentials. */
  async switchAccountViaUi(targetEmail?: string): Promise<{ status: 'switched' | 'requires_browser_auth' | 'not_found'; message: string }> {
    const result = await evalInAntigravity<{ status: 'switched' | 'requires_browser_auth' | 'not_found'; message: string }>(
      this.port,
      `(async () => {
        const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
        const profileBtn = btns.find(b => /account|profile|@/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')));
        if (!profileBtn) return { status: 'not_found', message: 'Account menu button not found in Antigravity UI.' };
        profileBtn.click();
        await new Promise(r => setTimeout(r, 250));
        const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], button'));
        const target = ${JSON.stringify((targetEmail ?? '').toLowerCase())};
        const match = target
          ? items.find(el => (el.textContent || '').toLowerCase().includes(target))
          : items.find(el => /switch account|sign in|add account/i.test((el.textContent || '').trim()));
        if (!match) return { status: 'requires_browser_auth', message: 'Opened Account menu on Desktop. Select or sign in to your second Google account there.' };
        match.click();
        return { status: 'switched', message: 'Triggered account switch in Antigravity UI.' };
      })()`,
    );
    return result;
  }
}

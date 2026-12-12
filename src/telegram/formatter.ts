import type { QuotaReport } from '../cdp/driver.js';

export type FormattedOutput =
  | { kind: 'chunks'; chunks: string[] }
  | { kind: 'document'; summaryHtml: string; filename: 'response.md'; content: string };

const MAX_CHUNK_CHARS = 4000;
const DOCUMENT_THRESHOLD_CHARS = 12_000;
const SUMMARY_RAW_CHARS = 1500;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Remove <thought>...</thought> and similar hidden reasoning blocks by default. */
export function stripThinkingBlocks(raw: string): string {
  return raw
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatInlineMarkdown(escapedLine: string): string {
  const inlineCodes: string[] = [];
  let s = escapedLine.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = inlineCodes.push(`<code>${code}</code>`) - 1;
    return `\u0000CODE${idx}\u0000`;
  });

  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
  s = s.replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>');

  return s.replace(/\u0000CODE(\d+)\u0000/g, (_m, i: string) => inlineCodes[Number(i)] ?? '');
}

/** Convert Markdown to Telegram-safe HTML while preserving fenced code blocks. */
export function markdownToTelegramHtml(md: string): string {
  const blocks: string[] = [];
  const withPlaceholders = md.replace(/```[^\n]*\n([\s\S]*?)```/g, (_m, code: string) => {
    const idx = blocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`) - 1;
    return `\n\u0000BLOCK${idx}\u0000\n`;
  });

  const escaped = escapeHtml(withPlaceholders);
  const formatted = formatInlineMarkdown(escaped);
  return formatted
    .replace(/\u0000BLOCK(\d+)\u0000/g, (_m, i: string) => blocks[Number(i)] ?? '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function splitLongPreBlock(preBlock: string, maxLen: number): string[] {
  const match = preBlock.match(/^<pre><code>([\s\S]*)<\/code><\/pre>$/);
  if (!match) return [preBlock.slice(0, maxLen)];
  const inner = match[1];
  const wrapperLen = '<pre><code></code></pre>'.length;
  const budget = Math.max(200, maxLen - wrapperLen);
  const out: string[] = [];
  let pos = 0;
  while (pos < inner.length) {
    let end = Math.min(pos + budget, inner.length);
    if (end < inner.length) {
      const nl = inner.lastIndexOf('\n', end);
      if (nl > pos + 50) end = nl + 1;
    }
    out.push(`<pre><code>${inner.slice(pos, end).replace(/\n$/, '')}</code></pre>`);
    pos = end;
  }
  return out;
}

function splitHtmlCleanly(html: string, maxLen = MAX_CHUNK_CHARS): string[] {
  if (html.length <= maxLen) return [html];

  // Tokenize into standalone <pre>...</pre> blocks vs prose segments so code blocks are never broken mid-tag
  const segments = html.split(/(<pre><code>[\s\S]*?<\/code><\/pre>)/g).filter(Boolean);
  const units: string[] = [];
  for (const seg of segments) {
    if (seg.startsWith('<pre><code>')) {
      if (seg.length <= maxLen) units.push(seg);
      else units.push(...splitLongPreBlock(seg, maxLen));
    } else {
      for (const para of seg.split(/\n\n+/)) {
        const trimmed = para.trim();
        if (!trimmed) continue;
        if (trimmed.length <= maxLen) {
          units.push(trimmed);
        } else {
          let p = 0;
          while (p < trimmed.length) {
            let end = Math.min(p + maxLen, trimmed.length);
            if (end < trimmed.length) {
              const nl = trimmed.lastIndexOf('\n', end);
              if (nl > p + 100) end = nl;
            }
            units.push(trimmed.slice(p, end).trim());
            p = end;
          }
        }
      }
    }
  }

  const chunks: string[] = [];
  let current = '';
  for (const unit of units) {
    const sep = current ? '\n\n' : '';
    if (current.length + sep.length + unit.length <= maxLen) {
      current += sep + unit;
    } else {
      if (current) chunks.push(current);
      current = unit;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Render a thin, seamless half-height bar (block glyphs touch in monospace) led by a capacity-colored dot. */
export function formatQuotaBar(percent: number): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const total = 14;
  const filled = Math.round((clamped / 100) * total);
  const dot = clamped >= 60 ? '🟢' : clamped >= 25 ? '🟡' : '🔴';
  return `${dot} <code>${'▄'.repeat(filled)}${'▁'.repeat(total - filled)}</code>`;
}

/** Format an ISO-8601 reset timestamp into a concise relative duration (e.g. "2h 15m", "3d 4h"). */
export function formatRelativeReset(isoTime?: string, nowMs = Date.now()): string {
  if (!isoTime) return '';
  const target = Date.parse(isoTime);
  if (!Number.isFinite(target)) return '';
  const diffMs = target - nowMs;
  if (diffMs <= 0) return 'soon';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return '<1m';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
}

/** Render Antigravity's 5-hour and weekly family quota limits as a clean Telegram HTML card. */
export function formatQuotaCard(report: QuotaReport, nowMs = Date.now()): string {
  const headerLines = [
    '🔋 <b>Antigravity Quota</b>',
    `👤 <code>${escapeHtml(report.email ?? 'Unknown')}</code>${report.tier ? ` · <i>${escapeHtml(report.tier)}</i>` : ''}`,
    '<code>──────────────</code>',
  ];

  const blocks = report.families.map((fam) => {
    const icon = /gemini/i.test(fam.name) ? '✦' : /claude/i.test(fam.name) ? '◈' : /gpt/i.test(fam.name) ? '◉' : '◆';
    const weeklyExhausted = fam.buckets.some((b) => b.window === 'weekly' && b.remainingPercent <= 0);
    const lines = [`${icon} <b>${escapeHtml(fam.name)}</b>`];

    for (const b of fam.buckets) {
      const winLabel = b.window === 'weekly' ? '📅 Weekly' : '⏱ 5-Hour';
      if (b.disabled || (b.window === '5h' && weeklyExhausted)) {
        lines.push(`  ${winLabel}: ⏸ <i>Paused (weekly limit reached)</i>`);
        continue;
      }
      const rel = formatRelativeReset(b.resetTime, nowMs);
      const resetPart = rel ? ` · ⏳ ${escapeHtml(rel)}` : '';
      lines.push(`  ${winLabel}  <b>${b.remainingPercent}%</b>${resetPart}`);
      lines.push(`  ${formatQuotaBar(b.remainingPercent)}`);
    }
    return lines.join('\n');
  });

  return `${headerLines.join('\n')}\n\n${blocks.join('\n\n')}`;
}

/** Format Antigravity markdown response for Telegram, splitting or attaching .md when oversized. */
export function prepareTelegramOutput(rawMarkdown: string): FormattedOutput {
  const cleaned = stripThinkingBlocks(rawMarkdown);
  if (cleaned.length > DOCUMENT_THRESHOLD_CHARS) {
    const preview = cleaned.slice(0, SUMMARY_RAW_CHARS).trimEnd();
    const summaryHtml = `${markdownToTelegramHtml(preview)}\n\n<i>📄 Full response attached as response.md (${cleaned.length.toLocaleString()} chars).</i>`;
    return {
      kind: 'document',
      summaryHtml,
      filename: 'response.md',
      content: cleaned,
    };
  }

  const html = markdownToTelegramHtml(cleaned);
  return {
    kind: 'chunks',
    chunks: splitHtmlCleanly(html || '<i>(Empty response)</i>', MAX_CHUNK_CHARS),
  };
}

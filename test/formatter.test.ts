import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatQuotaBar, formatQuotaCard, formatRelativeReset, markdownToTelegramHtml, prepareTelegramOutput, stripThinkingBlocks } from '../src/telegram/formatter.ts';

describe('formatter', () => {
  it('strips thinking blocks and escapes HTML safely', () => {
    const raw = '<thought>\ninternal reasoning\n</thought>\n\nHello <b>world</b> & `a < b`';
    const stripped = stripThinkingBlocks(raw);
    assert.equal(stripped.includes('internal reasoning'), false);

    const html = markdownToTelegramHtml(stripped);
    assert.equal(html.includes('&lt;b&gt;world&lt;/b&gt; &amp; <code>a &lt; b</code>'), true);
  });

  it('splits >4000 char responses cleanly without leaving unclosed <pre><code> tags', () => {
    const codeBlock = '```ts\n' + 'const x = 1;\n'.repeat(220) + '```';
    const para = 'Paragraph text.\n\n' + 'More text line.\n'.repeat(120);
    const combined = `${para}\n\n${codeBlock}\n\nFinal conclusion.`;

    const out = prepareTelegramOutput(combined);
    assert.equal(out.kind, 'chunks');
    if (out.kind === 'chunks') {
      assert.equal(out.chunks.length >= 2, true);
      for (const chunk of out.chunks) {
        assert.equal(chunk.length <= 4000, true, `Chunk exceeded 4000 chars: ${chunk.length}`);
        const preOpen = (chunk.match(/<pre>/g) || []).length;
        const preClose = (chunk.match(/<\/pre>/g) || []).length;
        assert.equal(preOpen, preClose, 'Unbalanced <pre> tags in chunk');
      }
    }
  });

  it('switches to summary + .md attachment when raw response exceeds 12000 chars', () => {
    const huge = '# Big Report\n\n' + 'Line of output with details.\n'.repeat(500);
    assert.equal(huge.length > 12000, true);

    const out = prepareTelegramOutput(huge);
    assert.equal(out.kind, 'document');
    if (out.kind === 'document') {
      assert.equal(out.filename, 'response.md');
      assert.equal(out.content, huge.trim());
      assert.equal(out.summaryHtml.length <= 2000, true);
    }
  });

  it('renders thin seamless quota bars led by a capacity-colored dot', () => {
    const bar = (dot: string, filled: number) => `${dot} <code>${'▄'.repeat(filled)}${'▁'.repeat(14 - filled)}</code>`;
    assert.equal(formatQuotaBar(80), bar('🟢', 11));
    assert.equal(formatQuotaBar(40), bar('🟡', 6));
    assert.equal(formatQuotaBar(10), bar('🔴', 1));
    assert.equal(formatQuotaBar(0), bar('🔴', 0));
    assert.equal(formatQuotaBar(100), bar('🟢', 14));
  });

  it('formats 5h and weekly family quota cards with relative reset times', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    assert.equal(formatRelativeReset('2026-12-11T14:15:00Z', now), '2h 15m');
    assert.equal(formatRelativeReset('2026-12-14T16:00:00Z', now), '3d 4h');

    const card = formatQuotaCard(
      {
        email: 'user@example.com',
        tier: 'Pro',
        families: [
          {
            name: 'Gemini',
            buckets: [
              { window: '5h', remainingPercent: 80, resetTime: '2026-12-11T14:15:00Z' },
              { window: 'weekly', remainingPercent: 50, resetTime: '2026-12-14T16:00:00Z' },
            ],
          },
          {
            name: 'Claude',
            buckets: [
              { window: '5h', remainingPercent: 0 },
              { window: 'weekly', remainingPercent: 0 },
            ],
          },
        ],
      },
      now,
    );

    assert.equal(card.includes('Gemini'), true);
    assert.equal(card.includes('⏱ 5-Hour  <b>80%</b> · ⏳ 2h 15m'), true);
    assert.equal(card.includes('📅 Weekly  <b>50%</b> · ⏳ 3d 4h'), true);
    assert.equal(card.includes('Paused (weekly limit reached)'), true);
    assert.equal(card.includes('Orchestrator'), false);
  });
});

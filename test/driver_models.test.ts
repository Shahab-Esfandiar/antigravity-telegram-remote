import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isModelGroupCurrent, parseCurrentModelLabel } from '../src/cdp/driver.ts';

describe('driver model parsing and matching', () => {
  it('parses regular, orchestrator, and aria-label suffixed model strings', () => {
    assert.deepEqual(
      parseCurrentModelLabel('Orchestrator Gemini 4 Neon High. Applies to /btw and messages sent after this turn'),
      { isOrchestrator: true, baseName: 'Gemini 4 Neon', tier: 'High' },
    );
    assert.deepEqual(parseCurrentModelLabel('Gemini 4 Neon Extra High'), {
      isOrchestrator: false,
      baseName: 'Gemini 4 Neon',
      tier: 'Extra High',
    });
    assert.deepEqual(parseCurrentModelLabel('Claude Opus 5.5 Medium'), {
      isOrchestrator: false,
      baseName: 'Claude Opus 5.5',
      tier: 'Medium',
    });
    assert.equal(parseCurrentModelLabel(null), null);
  });

  it('matches Orchestrator groups separately from regular model groups', () => {
    const activeOrch = 'Orchestrator Gemini 4 Neon High';
    assert.deepEqual(isModelGroupCurrent(activeOrch, 'Gemini 4 Neon', true), {
      isCurrent: true,
      activeTier: 'High',
    });
    assert.deepEqual(isModelGroupCurrent(activeOrch, 'Orchestrator (Gemini 4 Neon)', true), {
      isCurrent: true,
      activeTier: 'High',
    });
    assert.deepEqual(isModelGroupCurrent(activeOrch, 'Gemini 4 Neon', false), {
      isCurrent: false,
    });

    const activeRegular = 'Claude Opus 5.5 Medium';
    assert.deepEqual(isModelGroupCurrent(activeRegular, 'Claude Opus 5.5', false), {
      isCurrent: true,
      activeTier: 'Medium',
    });
    assert.deepEqual(isModelGroupCurrent(activeRegular, 'Claude Opus 5.5', true), {
      isCurrent: false,
    });
  });
});

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GROK_BOT_URL } from './accessSnippets';
import { ALTERNATIVES } from '../../lib/agent/router.js';
import { GROK_BOT_URL as SHARED_GROK_BOT_URL } from '../../lib/agent/publicUrls.js';

describe('Grok Bot URL single source of truth & quota copy accuracy (PR-10a)', () => {
  it('pins GROK_BOT_URL across frontend accessSnippets and backend router ALTERNATIVES', () => {
    const grokAlt = ALTERNATIVES.find((entry) => entry.id === 'grok');
    expect(grokAlt).toBeDefined();
    expect(GROK_BOT_URL).toBe(SHARED_GROK_BOT_URL);
    expect(grokAlt?.url).toBe(GROK_BOT_URL);
  });

  it('never promises unlimited / no-queue reviews for Grok Bot or hosted CLI/MCP', () => {
    const ownModelSrc = readFileSync(resolve('src/coach/OwnModel.tsx'), 'utf8');
    const homeBlocksSrc = readFileSync(resolve('src/coach/HomeBlocks.tsx'), 'utf8');
    const snippetsSrc = readFileSync(resolve('src/coach/accessSnippets.ts'), 'utf8');

    expect(snippetsSrc).not.toMatch(/Grok Bot.*unlimited/i);
    expect(ownModelSrc).not.toMatch(/Grok Bot.*(?:no daily limit|不限次|без очереди|límite diario)/i);
    expect(homeBlocksSrc).not.toMatch(/(?:past that|超出后)[^'\n]*Grok Bot/i);
  });
});

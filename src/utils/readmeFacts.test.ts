import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { reviewToolkit } from '../../lib/agent/review/toolkit.js';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/review/schema.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { parseScoreboardArgs } from '../../packages/cli/src/coach.js';
import { MCP_TOOLS } from '../coach/accessSnippets';

/**
 * The READMEs state facts about the code that went stale twice (#418: 28 tools when there were 30, a CLI
 * language it does not take). They are read here against the code, so a change to either is seen.
 */
const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const tools: string[] = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' })!.tools.map((t: any) => t.name ?? t.function?.name).sort();
const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');

const ruToolWord = (n: number) => {
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod10 === 1 && mod100 !== 11) return 'инструмент поиска';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'инструмента поиска';
  return 'инструментов поиска';
};

const EXPECTED_COUNT_TEXT: Record<string, string> = {
  'README.md': `${tools.length} lookup tools`,
  'README.zh-CN.md': `${tools.length} 个查询工具`,
  'README.ru.md': `${tools.length} ${ruToolWord(tools.length)}`,
  'README.es.md': `${tools.length} herramientas de consulta`,
};

const EXPECTED_MCP_COUNT_TEXT: Record<string, string> = {
  'README.md': `**${MCP_TOOLS.length} tools**`,
  'README.zh-CN.md': `**${MCP_TOOLS.length} 个工具**`,
  'README.ru.md': `**${MCP_TOOLS.length} инструментами**`,
  'README.es.md': `**${MCP_TOOLS.length} herramientas**`,
};

describe.each(['README.md', 'README.zh-CN.md', 'README.ru.md', 'README.es.md'])('%s says what the code does', (file) => {
  const text = read(file);

  it('lists exactly the review agent\'s tools, and counts them right', () => {
    const table = text.slice(text.indexOf('<details>'), text.indexOf('</details>'));
    const listed = [...table.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]).sort();
    expect(listed).toEqual(tools);
    expect(text).toContain(EXPECTED_COUNT_TEXT[file]);
  });

  it('gives the CLI only the languages it takes', () => {
    // Every list of languages it states for --lang ("--lang en|zh|ru|es"), not one example of a single language.
    const claimed = [...new Set([...text.matchAll(/--lang ([a-z]+(?:\|[a-z]+)+)/g)].flatMap((m) => m[1].split('|')))];
    expect(claimed.length).toBeGreaterThan(0);
    expect(claimed.sort()).toEqual(['en', 'es', 'ru', 'zh']);
    // The CLI's own parser, as `dota2ai scoreboard <match> --lang <lang>` runs it (no network).
    for (const lang of claimed) expect(() => parseScoreboardArgs(['scoreboard', '9091400302', '--lang', lang]), `--lang ${lang}`).not.toThrow();
  });

  it('tracks the live DEEP_REVIEW_PROMPT_VERSION and every hosted MCP tool', () => {
    expect(text).toContain(`\`v${DEEP_REVIEW_PROMPT_VERSION}\``);
    expect(text).toContain(EXPECTED_MCP_COUNT_TEXT[file]);
    for (const tool of MCP_TOOLS) {
      expect(text, `${file} missing MCP tool ${tool}`).toContain(`\`${tool}\``);
    }
  });
});

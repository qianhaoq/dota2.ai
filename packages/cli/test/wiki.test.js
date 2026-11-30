import { describe, expect, it, vi } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';
import { clearWikiCache } from '../../../lib/data/wiki/query.js';

async function invoke(args, options = {}) {
  const stdout = { write: vi.fn() };
  const stderr = { write: vi.fn() };
  const code = await run(args, { stdout, stderr, ...options });
  return { code, out: stdout.write.mock.calls.flat().join(''), err: stderr.write.mock.calls.flat().join('') };
}

describe('dota2ai wiki CLI', () => {
  it('prints wiki help cleanly', async () => {
    const res = await invoke(['wiki', 'help']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('dota2ai wiki search');
    expect(res.out).toContain('dota2ai wiki sync');
  });

  it('runs offline search, mechanic, hero, item, table, and list with --json', async () => {
    const s = await invoke(['wiki', 'search', '驱散', '--json']);
    expect(s.code).toBe(0);
    expect(JSON.parse(s.out).results[0].name).toBe('驱散');

    const m = await invoke(['wiki', 'mechanic', 'strong dispel', '--json']);
    expect(m.code).toBe(0);
    const mJson = JSON.parse(m.out);
    expect(mJson.name).toBe('驱散');
    expect(mJson.redirected_from).toBe('强驱散');

    const h = await invoke(['wiki', 'hero', 'antimage', '--ability', '闪烁', '--json']);
    expect(h.code).toBe(0);
    expect(JSON.parse(h.out).ability.key).toBe('antimage_blink');

    const itRes = await invoke(['wiki', 'item', 'bkb', '--json']);
    expect(itRes.code).toBe(0);
    expect(JSON.parse(itRes.out).key).toBe('black_king_bar');

    const tbl = await invoke(['wiki', 'table', '1', '--hero', 'hoodwink', '--json']);
    expect(tbl.code).toBe(0);
    expect(JSON.parse(tbl.out).rows.every((r) => r.hero === 'hoodwink')).toBe(true);

    const ls = await invoke(['wiki', 'list', 'categories', '--json']);
    expect(ls.code).toBe(0);
    expect(JSON.parse(ls.out).categories.length).toBeGreaterThanOrEqual(5);
  });

  it('returns exit 2 for invalid input and exit 3 for unknown entries', async () => {
    const bad = await invoke(['wiki', 'unknown_sub']);
    expect(bad.code).toBe(2);

    const missingArg = await invoke(['wiki', 'search']);
    expect(missingArg.code).toBe(2);

    const notFound = await invoke(['wiki', 'item', 'definitely_not_a_dota_item_999', '--json']);
    expect(notFound.code).toBe(3);
  });

  it('prefers newer DOTA2AI_WIKI_CACHE_DIR over bundled snapshot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-wiki-cache-'));
    try {
      cpSync(new URL('../../../lib/data/wiki/data/', import.meta.url), dir, { recursive: true });
      const metaPath = join(dir, 'meta.json');
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
      meta.wiki_patch = '7.99-test-cache';
      meta.max_update_time = Number(meta.max_update_time) + 100000;
      writeFileSync(metaPath, JSON.stringify(meta));
      clearWikiCache();

      const res = await invoke(['wiki', 'search', '驱散', '--json'], { env: { ...process.env, DOTA2AI_WIKI_CACHE_DIR: dir } });
      expect(res.code).toBe(0);
      const body = JSON.parse(res.out);
      expect(body.wiki_patch).toBe('7.99-test-cache');
      expect(body.source_origin).toBe('cache');
    } finally {
      clearWikiCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

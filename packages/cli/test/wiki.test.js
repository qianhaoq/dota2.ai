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
    expect(res.out).toContain('--section <heading>');
    expect(res.out).toContain('dota2ai wiki interact');
    expect(res.out).toContain('dota2ai wiki sync');

    const rootHelp = await invoke(['help']);
    expect(rootHelp.code).toBe(0);
    expect(rootHelp.out).toContain('interact');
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

    expect((await invoke(['wiki', 'search', 'bkb', '--type', 'bogus'])).code).toBe(2);
    expect((await invoke(['wiki', 'search', 'bkb', '--limit', '0'])).code).toBe(2);
    expect((await invoke(['wiki', 'search', 'bkb', '--limit', '201'])).code).toBe(2);
    expect((await invoke(['wiki', 'search', 'bkb', '--limit', 'abc'])).code).toBe(2);
    expect((await invoke(['wiki', 'mechanic', '驱散', '--offset', '-5'])).code).toBe(2);
    expect((await invoke(['wiki', 'mechanic', '驱散', '--offset', 'abc'])).code).toBe(2);
    expect((await invoke(['wiki', 'table', '1', '--limit', '0'])).code).toBe(2);
    expect((await invoke(['wiki', 'table', '1', '--offset', 'nope'])).code).toBe(2);
    expect((await invoke(['wiki', 'interact'])).code).toBe(2);
    expect((await invoke(['wiki', 'interact', 'axe', '--topics', 'totally_unknown_topic'])).code).toBe(2);

    const notFound = await invoke(['wiki', 'item', 'definitely_not_a_dota_item_999', '--json']);
    expect(notFound.code).toBe(3);

    const badAbility = await invoke(['wiki', 'hero', 'antimage', '--ability', 'no_such_spell_999']);
    expect(badAbility.code).toBe(3);
    expect(badAbility.err).toContain('Available abilities');
    expect(badAbility.err).toContain('antimage_blink');

    const badHero = await invoke(['wiki', 'hero', 'anti']);
    expect(badHero.code).toBe(3);
    expect(badHero.err).toContain('antimage');
  });

  it('supports interact subcommand, --heroes on table, --links --json without body, and --lang en|zh|ru|es', async () => {
    const inter = await invoke(['wiki', 'interact', 'axe,bristleback', '--items', 'bkb', '--topics', 'bkb,break', '--lang', 'en', '--json']);
    expect(inter.code).toBe(0);
    const interJson = JSON.parse(inter.out);
    expect(interJson.kind).toBe('interact');
    expect(interJson.heroes).toEqual(['axe', 'bristleback']);
    expect(interJson.items).toEqual(['black_king_bar']);
    expect(interJson.interactions.breakable?.some((e) => e.hero === 'bristleback')).toBe(true);

    const interTextZh = await invoke(['wiki', 'interact', 'axe,bristleback', '--topics', 'bkb,break', '--lang', 'zh']);
    expect(interTextZh.code).toBe(0);
    expect(interTextZh.out).toContain('刀塔百科交互矩阵');
    expect(interTextZh.out).toContain('bristleback');

    const interTextRu = await invoke(['wiki', 'interact', 'axe,bristleback', '--topics', 'bkb,break', '--lang', 'ru']);
    expect(interTextRu.code).toBe(0);
    expect(interTextRu.out).toContain('Матрица взаимодействий Dota 2 Вики');

    const interTextEs = await invoke(['wiki', 'interact', 'axe,bristleback', '--topics', 'bkb,break', '--lang', 'es']);
    expect(interTextEs.code).toBe(0);
    expect(interTextEs.out).toContain('Matriz de interacciones de Dota 2 Wiki');

    const tblMulti = await invoke(['wiki', 'table', '1', '--heroes', 'hoodwink,axe', '--json']);
    expect(tblMulti.code).toBe(0);
    const tblMultiJson = JSON.parse(tblMulti.out);
    expect(tblMultiJson.filtered_heroes).toEqual(expect.arrayContaining(['hoodwink', 'axe']));
    expect(tblMultiJson.rows.length).toBeGreaterThan(0);

    const linksOnly = await invoke(['wiki', 'mechanic', '伤害传递', '--links', '--json']);
    expect(linksOnly.code).toBe(0);
    const linksJson = JSON.parse(linksOnly.out);
    expect(linksJson.body).toBeUndefined();
    expect(linksJson.related_links.length).toBeGreaterThan(0);

    const enMech = await invoke(['wiki', 'mechanic', 'strong dispel', '--lang', 'en', '--json']);
    expect(enMech.code).toBe(0);
    const enJson = JSON.parse(enMech.out);
    expect(enJson.body).not.toContain('wiki:mechanic:');
    expect(enJson.en_glossary?.['强驱散']).toBe('strong dispel');
    expect(enJson.ru_glossary).toBeUndefined();

    const ruMech = await invoke(['wiki', 'mechanic', 'strong dispel', '--lang', 'ru', '--json']);
    expect(ruMech.code).toBe(0);
    const ruJson = JSON.parse(ruMech.out);
    expect(ruJson.body).not.toContain('wiki:mechanic:');
    expect(ruJson.ru_glossary).toBeTruthy();
    expect(ruJson.en_glossary).toBeTruthy();

    const esMech = await invoke(['wiki', 'mechanic', 'disipación fuerte', '--lang', 'es', '--json']);
    expect(esMech.code).toBe(0);
    const esJson = JSON.parse(esMech.out);
    expect(esJson.body).not.toContain('wiki:mechanic:');
    expect(esJson.es_glossary).toBeTruthy();
    expect(esJson.en_glossary).toBeTruthy();
    expect(esJson.ru_glossary).toBeUndefined();

    const zhMech = await invoke(['wiki', 'mechanic', 'strong dispel', '--lang', 'zh', '--json']);
    expect(zhMech.code).toBe(0);
    const zhJson = JSON.parse(zhMech.out);
    expect(zhJson.en_glossary).toBeUndefined();
    expect(zhJson.ru_glossary).toBeUndefined();
    expect(zhJson.es_glossary).toBeUndefined();
  });

  it('renders readable plain-text output across search, mechanic, hero, item, table, and list', async () => {
    const sZh = await invoke(['wiki', 'search', '护甲公式', '--lang', 'zh']);
    expect(sZh.code).toBe(0);
    expect(sZh.out).toContain('刀塔百科搜索');

    const mRu = await invoke(['wiki', 'mechanic', 'strong dispel', '--lang', 'ru']);
    expect(mRu.code).toBe(0);
    expect(mRu.out).toContain('перенаправлено с');
    expect(mRu.out).not.toContain('wiki:mechanic:');

    const mEs = await invoke(['wiki', 'mechanic', 'strong dispel', '--lang', 'es']);
    expect(mEs.code).toBe(0);
    expect(mEs.out).toContain('redirigido desde');
    expect(mEs.out).not.toContain('wiki:mechanic:');

    const hEn = await invoke(['wiki', 'hero', 'antimage', '--ability', '闪烁', '--lang', 'en']);
    expect(hEn.code).toBe(0);
    expect(hEn.out).toContain('Anti-Mage');

    const itEn = await invoke(['wiki', 'item', 'bkb', '--lang', 'en']);
    expect(itEn.code).toBe(0);
    expect(itEn.out).toContain('Black King Bar');

    const tblEn = await invoke(['wiki', 'table', '184', '--lang', 'en']);
    expect(tblEn.code).toBe(0);
    expect(tblEn.out).toContain('unknown, not none');

    const lsZh = await invoke(['wiki', 'list', 'categories', '--lang', 'zh']);
    expect(lsZh.code).toBe(0);
    expect(lsZh.out).toContain('刀塔百科目录');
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

  it('supports mechanic --section filtering, toc/selected_section plain-text rendering, and exit 3 on section_not_found', async () => {
    const secJsonRes = await invoke(['wiki', 'mechanic', 'damage order', '--section', '概要', '--lang', 'en', '--json']);
    expect(secJsonRes.code).toBe(0);
    const secJson = JSON.parse(secJsonRes.out);
    expect(secJson.name).toBe('伤害结算流程');
    expect(secJson.selected_section).toBe('概要');
    expect(Array.isArray(secJson.toc) && secJson.toc.length).toBeGreaterThan(5);
    expect(secJson.body).toContain('### 概要');

    const secTextEn = await invoke(['wiki', 'mechanic', 'damage order', '--section', '概要', '--lang', 'en']);
    expect(secTextEn.code).toBe(0);
    expect(secTextEn.out).toContain('Selected section: 概要');
    expect(secTextEn.out).toContain('Table of contents');

    const secTextZh = await invoke(['wiki', 'mechanic', 'damage order', '--section', '概要', '--lang', 'zh']);
    expect(secTextZh.code).toBe(0);
    expect(secTextZh.out).toContain('当前章节: 概要');
    expect(secTextZh.out).toContain('章节目录');

    const missJson = await invoke(['wiki', 'mechanic', 'damage order', '--section', 'no_such_heading_999', '--json']);
    expect(missJson.code).toBe(3);
    expect(JSON.parse(missJson.out).error).toBe('section_not_found');

    const missText = await invoke(['wiki', 'mechanic', 'damage order', '--section', 'no_such_heading_999', '--lang', 'en']);
    expect(missText.code).toBe(3);
    expect(missText.err).toContain('Available sections');
    expect(missText.err).toContain('概要');
  });
});

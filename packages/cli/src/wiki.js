/**
 * Local-first, progressive Dota 2 Wiki CLI (`dota2ai wiki ...`):
 *
 *   dota2ai wiki search   <query>            [--type mechanic|hero|item] [--limit N] [--json]
 *   dota2ai wiki mechanic <name|id>          [--tables] [--links] [--offset N] [--live] [--json]
 *   dota2ai wiki hero     <hero>             [--ability <name>] [--full] [--live] [--json]
 *   dota2ai wiki item     <item>             [--live] [--json]
 *   dota2ai wiki table    <tableId>          [--hero <hero>] [--ability <name>] [--offset N] [--limit N] [--json]
 *   dota2ai wiki list     [categories|mechanisms|heroes|items] [--json]
 *   dota2ai wiki sync                        [--out <dir>] [--force] [--json]
 *
 * Reads the newest valid local snapshot (`~/.dota2ai/wiki-cache/` or bundled `data/wiki/`)
 * offline in <5 ms with zero network calls. Pass `--live` for a single-entry real-time fetch
 * (with automatic fallback to local snapshot) or run `dota2ai wiki sync` to refresh the cache.
 *
 * Exit codes: 0 ok, 2 invalid input, 3 not found, 4 upstream/sync error.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseFlags } from './agent.js';
import { apiError, EXIT } from './coachApi.js';

export const WIKI_HELP = `dota2ai wiki — offline-first Dota 2 Wiki (wiki.dota2.com.cn) progressive lookup

  dota2ai wiki search   <query>       [--type mechanic|hero|item] [--limit N] [--json]
  dota2ai wiki mechanic <name|id>     [--tables] [--links] [--offset N] [--live] [--json]
  dota2ai wiki hero     <hero>        [--ability <name>] [--full] [--live] [--json]
  dota2ai wiki item     <item>        [--live] [--json]
  dota2ai wiki table    <tableId>     [--hero <hero>] [--ability <name>] [--offset N] [--limit N] [--json]
  dota2ai wiki list     [categories|mechanisms|heroes|items] [--json]
  dota2ai wiki sync                   [--out <dir>] [--force] [--json]

Reads bundled/cached snapshot offline (<5ms). Use --live for real-time lookup or \`sync\` to refresh cache.`;

async function loadWikiModule(file) {
  for (const rel of [`./vendor/wiki/${file}`, `../../../lib/data/wiki/${file}`]) {
    const url = new URL(rel, import.meta.url);
    if (existsSync(url)) return import(url.href);
  }
  return null;
}

function renderSearch(res) {
  const lines = [`Wiki search "${res.query}" (patch ${res.wiki_patch ?? '?'}, ${res.total_matches} matches, ${res.source_origin}):`];
  for (const r of res.results ?? []) {
    if (r.kind === 'mechanic') {
      lines.push(`  [mechanic] ${r.name} (${r.section})${r.tables_count ? ` · ${r.tables_count} tables` : ''}${r.links_count ? ` · ${r.links_count} links` : ''}${r.desc ? ` — ${r.desc}` : ''}`);
    } else if (r.kind === 'hero') {
      lines.push(`  [hero] ${r.zh} / ${r.en} (${r.hero})${r.matched_ability ? ` · ability: ${r.matched_ability}` : ''}`);
    } else if (r.kind === 'item') {
      lines.push(`  [item] ${r.zh} / ${r.en} (${r.item})${r.cost != null ? ` · ${r.cost}g` : ''}${r.cate?.length ? ` · ${r.cate.join('/')}` : ''}`);
    }
  }
  if (!res.results?.length) lines.push('  (no matches)');
  return lines.join('\n');
}

function renderMechanic(res, { linksOnly = false } = {}) {
  const lines = [
    `# ${res.name}${res.redirected_from ? ` (redirected from ${res.redirected_from})` : ''}`,
    `Section: ${res.section ?? '—'} | Patch: ${res.wiki_patch ?? '?'} | Source: ${res.source_origin}${res.updated ? ` | Updated: ${res.updated}` : ''}`,
    `URL: ${res.url}`,
  ];
  if (!linksOnly && res.body) lines.push('', res.body);
  if (res.related_links?.length) {
    lines.push('', `Related jump links (${res.related_links.length}): ${res.related_links.join(' · ')}`);
  }
  if (res.tables?.length) {
    lines.push('', `Embedded tables (${res.tables.length}):`);
    for (const t of res.tables) {
      lines.push(`  #${t.id}  ${t.name}${t.upstream_empty ? ' (upstream empty)' : t.rows != null ? ` (${t.rows} rows)` : ''}`);
    }
  }
  if (res.expanded_tables?.length) {
    for (const t of res.expanded_tables) {
      lines.push('', renderTable(t));
    }
  }
  if (res.live_fallback) lines.push('', `[note] --live failed (${res.live_error}); fell back to local snapshot.`);
  return lines.join('\n');
}

function renderHero(res) {
  if (res.kind === 'hero_ability') {
    const a = res.ability;
    const lines = [
      `# ${res.zh} (${res.en}) — ${a.zh ?? a.key}${a.en ? ` / ${a.en}` : ''}`,
      `Patch: ${res.wiki_patch ?? '?'} | Source: ${res.source_origin} | URL: ${res.url}`,
    ];
    if (a.desc) lines.push('', a.desc);
    if (a.scepter) lines.push(`Scepter: ${a.scepter}`);
    if (a.shard) lines.push(`Shard: ${a.shard}`);
    if (a.detail_tags?.length) lines.push(`Tags: ${a.detail_tags.join(', ')}`);
    if (a.effects?.length) {
      lines.push('', 'Effects:');
      for (const e of a.effects) lines.push(`  - ${e.name}: ${(e.tags ?? []).join(', ')}`);
    }
    if (a.mechanisms?.length) {
      lines.push('', 'Mechanisms:');
      for (const m of a.mechanisms) lines.push(`  - [${m.tag ?? '机制'}] ${m.text}`);
    }
    if (a.notes?.length) {
      lines.push('', `Notes (${a.notes.length}):`);
      for (const n of a.notes) lines.push(`  - ${n}`);
    }
    return lines.join('\n');
  }
  const lines = [
    `# ${res.zh} / ${res.en} (${res.hero}) [${res.attr ?? '?'}]`,
    `Patch: ${res.wiki_patch ?? '?'} | Source: ${res.source_origin} | URL: ${res.url}`,
  ];
  if (res.facets?.length) {
    lines.push('', 'Facets:');
    for (const f of res.facets) lines.push(`  - ${f.name}: ${f.desc}`);
  }
  lines.push('', `Abilities (${res.abilities?.length ?? 0}):`);
  for (const a of res.abilities ?? []) {
    const flags = [a.innate ? 'innate' : '', a.granted_by ?? ''].filter(Boolean).join(',');
    lines.push(`  - ${a.zh ?? a.key}${a.en ? ` (${a.en})` : ''} [${a.key}]${flags ? ` {${flags}}` : ''} · ${a.notes?.length ?? a.notes_count ?? 0} notes`);
    for (const m of a.mechanisms ?? []) lines.push(`      [${m.tag ?? '机制'}] ${m.text}`);
    for (const n of a.notes ?? a.notes_preview ?? []) lines.push(`      · ${n}`);
  }
  if (res.drill_down_hint) lines.push('', res.drill_down_hint);
  return lines.join('\n');
}

function renderItem(res) {
  const lines = [
    `# ${res.zh} / ${res.en} (${res.key})${res.cost != null ? ` — ${res.cost}g` : ''}`,
    `Category: ${(res.cate ?? []).join(' / ') || '—'} | Patch: ${res.wiki_patch ?? '?'} | Source: ${res.source_origin}`,
    `URL: ${res.url}`,
  ];
  if (res.stats?.length) lines.push(`Stats: ${res.stats.join(' · ')}`);
  if (res.components?.length) lines.push(`Components: ${res.components.join(' + ')}${res.recipe_cost ? ` (+recipe ${res.recipe_cost}g)` : ''}`);
  if (res.builds_into?.length) lines.push(`Builds into: ${res.builds_into.join(', ')}`);
  const metaFlags = [
    res.cooldown ? `CD: ${res.cooldown}` : '',
    res.mana_cost ? `Mana: ${res.mana_cost}` : '',
    res.shareability ?? '',
    res.disassemble ?? '',
    typeof res.tempest_clonable === 'boolean' ? `Tempest Double: ${res.tempest_clonable ? 'yes' : 'no'}` : '',
  ].filter(Boolean);
  if (metaFlags.length) lines.push(metaFlags.join(' | '));
  if (res.desc) lines.push('', res.desc);
  if (res.notes?.length) {
    lines.push('', 'Item notes:');
    for (const n of res.notes) lines.push(`  - ${n}`);
  }
  if (res.extra) lines.push('', `Extra: ${res.extra}`);
  for (const ab of res.abilities ?? []) {
    lines.push('', `## Ability: ${ab.zh ?? ab.key ?? ab.id}`);
    if (ab.desc) lines.push(ab.desc);
    for (const m of ab.mechanisms ?? []) lines.push(`  - [${m.tag ?? '机制'}] ${m.text}`);
    for (const n of ab.notes ?? []) lines.push(`  - ${n}`);
  }
  if (res.live_fallback) lines.push('', `[note] --live failed (${res.live_error}); fell back to local snapshot.`);
  return lines.join('\n');
}

function renderTable(res) {
  const lines = [`## Table #${res.id}: ${res.name} (${res.total_rows ?? res.rows?.length ?? 0} rows)`];
  if (res.upstream_empty) {
    lines.push(`  (upstream wiki table is empty — unknown, not none)`);
    return lines.join('\n');
  }
  for (const r of res.rows ?? []) {
    if (Array.isArray(r.entries)) {
      const lhs = r.entries.map((e) => `${e.hero_zh ?? e.hero ?? ''}${e.ability_zh ? `·${e.ability_zh}` : ''}${e.tag ? `[${e.tag}]` : ''}`).join(', ');
      lines.push(`  - ${lhs}${r.desc ? ` => ${r.desc}` : ''}`);
    } else {
      const vals = (r.values ?? []).join(' | ');
      lines.push(`  - ${r.hero_zh ?? r.hero ?? '?'} / ${r.ability_zh ?? r.ability ?? '?'}${r.tag ? ` [${r.tag}]` : ''}${vals ? ` — ${vals}` : ''}`);
    }
  }
  if (res.truncated) lines.push(`  … (${res.total_rows - (res.offset ?? 0) - res.rows.length} more rows; pass --offset ${res.next_offset})`);
  return lines.join('\n');
}

function renderList(res) {
  const lines = [`Dota 2 Wiki (${res.scope}, patch ${res.wiki_patch ?? '?'})`];
  if (res.scope === 'categories') {
    for (const c of res.categories ?? []) {
      const names = (c.items ?? []).map((x) => x.title).join(' · ');
      lines.push(`- ${c.title}: ${names}`);
    }
  } else if (res.scope === 'mechanisms') {
    for (const [sec, arr] of Object.entries(res.sections ?? {})) {
      lines.push(`\n[${sec}] (${arr.length}): ${arr.map((x) => x.name).join(' · ')}`);
    }
  } else if (res.scope === 'heroes') {
    lines.push(`Total: ${res.total}`);
    for (const h of res.heroes ?? []) lines.push(`  ${h.slug.padEnd(22)} ${h.zh} (${h.en}) [${h.attr ?? '?'}]`);
  } else if (res.scope === 'items') {
    lines.push(`Total: ${res.total}`);
    for (const [cate, arr] of Object.entries(res.categories ?? {})) {
      lines.push(`\n[${cate}] (${arr.length}): ${arr.map((x) => `${x.zh}(${x.key})`).join(' · ')}`);
    }
  }
  return lines.join('\n');
}

export async function runWiki(args, { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  const sub = args[1];
  if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
    stdout.write(`${WIKI_HELP}\n`);
    return 0;
  }

  try {
    const queryMod = await loadWikiModule('query.js');
    if (!queryMod) throw apiError('UPSTREAM', 'Local wiki query module is not installed.');
    const opts = { env };

    if (sub === 'sync') {
      const { flags } = parseFlags(args.slice(2), { values: ['--out', '--lang'], booleans: ['--json', '--force'] });
      const liveMod = await loadWikiModule('live.js');
      if (!liveMod) throw apiError('UPSTREAM', 'Wiki sync module is not available.');
      const res = await liveMod.syncWikiCache({
        outDir: flags.out ? resolve(flags.out) : null,
        force: Boolean(flags.force),
        log: flags.json ? () => {} : (m) => stderr.write(`${m}\n`),
      });
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`Wiki cache synced (${res.changed ? 'updated' : 'up to date'}, patch ${res.meta?.wiki_patch ?? '?'}) -> ${res.cache_dir}\n`);
      return 0;
    }

    if (sub === 'search') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--type', '--limit', '--lang'], booleans: ['--json'] });
      const q = pos.join(' ').trim();
      if (!q) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki search <query> [--type mechanic|hero|item] [--limit N] [--json]');
      const res = queryMod.wikiSearch({ query: q, type: flags.type ?? 'all', limit: flags.limit ? Number(flags.limit) : 10 }, opts);
      if (res.error) throw apiError(res.error.includes('missing') ? 'UPSTREAM' : 'INVALID_INPUT', res.error);
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderSearch(res)}\n`);
      return 0;
    }

    if (sub === 'mechanic') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--lang', '--offset'], booleans: ['--json', '--tables', '--links', '--live'] });
      const name = pos.join(' ').trim();
      if (!name) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki mechanic <name|id> [--tables] [--links] [--offset N] [--live] [--json]');
      const offset = flags.offset ? Number(flags.offset) : 0;
      let res;
      if (flags.live) {
        const liveMod = await loadWikiModule('live.js');
        res = liveMod ? await liveMod.fetchLiveWikiEntry({ mode: 'mechanic', name, offset, opts }) : queryMod.wikiMechanic({ name, includeTables: Boolean(flags.tables), offset }, opts);
      } else {
        res = queryMod.wikiMechanic({ name, includeTables: Boolean(flags.tables), offset }, opts);
      }
      if (res.error) {
        if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
        else stderr.write(`Mechanic not found: ${name}${res.suggestions?.length ? ` (try: ${res.suggestions.map((s) => s.name).join(', ')})` : ''}\n`);
        return EXIT.NOT_FOUND;
      }
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderMechanic(res, { linksOnly: Boolean(flags.links) })}\n`);
      return 0;
    }

    if (sub === 'hero') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--ability', '--lang'], booleans: ['--json', '--full', '--live'] });
      const hero = pos.join(' ').trim();
      if (!hero) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki hero <hero> [--ability <name>] [--full] [--live] [--json]');
      let res;
      if (flags.live) {
        const liveMod = await loadWikiModule('live.js');
        res = liveMod ? await liveMod.fetchLiveWikiEntry({ mode: 'hero', hero, ability: flags.ability ?? null, opts }) : queryMod.wikiHero({ hero, ability: flags.ability ?? null, detail: flags.full ? 'full' : null }, opts);
      } else {
        res = queryMod.wikiHero({ hero, ability: flags.ability ?? null, detail: flags.full ? 'full' : null }, opts);
      }
      if (res.error) {
        if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
        else stderr.write(`Not found: ${res.error} (${hero}${flags.ability ? ` / ${flags.ability}` : ''})\n`);
        return EXIT.NOT_FOUND;
      }
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderHero(res)}\n`);
      return 0;
    }

    if (sub === 'item') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--lang'], booleans: ['--json', '--live'] });
      const item = pos.join(' ').trim();
      if (!item) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki item <item> [--live] [--json]');
      let res;
      if (flags.live) {
        const liveMod = await loadWikiModule('live.js');
        res = liveMod ? await liveMod.fetchLiveWikiEntry({ mode: 'item', item, opts }) : queryMod.wikiItem({ item }, opts);
      } else {
        res = queryMod.wikiItem({ item }, opts);
      }
      if (res.error) {
        if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
        else stderr.write(`Item not found: ${item}${res.suggestions?.length ? ` (try: ${res.suggestions.map((s) => `${s.zh}/${s.item}`).join(', ')})` : ''}\n`);
        return EXIT.NOT_FOUND;
      }
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderItem(res)}\n`);
      return 0;
    }

    if (sub === 'table') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--hero', '--ability', '--offset', '--limit', '--lang'], booleans: ['--json'] });
      const id = pos[0];
      if (!id) throw apiError('INVALID_INPUT', 'Usage: dota2ai wiki table <tableId> [--hero <hero>] [--ability <name>] [--offset N] [--limit N] [--json]');
      const res = queryMod.wikiTable({
        id,
        hero: flags.hero ?? null,
        ability: flags.ability ?? null,
        offset: flags.offset ? Number(flags.offset) : 0,
        limit: flags.limit ? Number(flags.limit) : 60,
      }, opts);
      if (res.error) {
        if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
        else stderr.write(`Table not found: ${id}\n`);
        return EXIT.NOT_FOUND;
      }
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderTable(res)}\n`);
      return 0;
    }

    if (sub === 'list') {
      const { pos, flags } = parseFlags(args.slice(2), { values: ['--lang'], booleans: ['--json'] });
      const scope = pos[0] ?? 'categories';
      if (!['categories', 'mechanisms', 'heroes', 'items'].includes(scope)) {
        throw apiError('INVALID_INPUT', `Unknown list scope: ${scope} (expected categories|mechanisms|heroes|items)`);
      }
      const res = queryMod.wikiList({ scope }, opts);
      if (res.error) throw apiError('UPSTREAM', res.error);
      if (flags.json) stdout.write(`${JSON.stringify(res)}\n`);
      else stdout.write(`${renderList(res)}\n`);
      return 0;
    }

    throw apiError('INVALID_INPUT', `Unknown wiki subcommand: ${sub}\nRun "dota2ai wiki help" to see available subcommands.`);
  } catch (e) {
    stderr.write(`${e.message}\n`);
    return EXIT[e.code] ?? 4;
  }
}

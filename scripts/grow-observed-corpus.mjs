#!/usr/bin/env node
/**
 * Grow the observed-effects corpus (lib/data/reference/data/observed-effects.json, #510) where it is thin, so build_check
 * can say from observation what an item does to a hero (#508: "Eul's on Ursa removes Overpower" was claimed only once a
 * replay showed it). One run:
 *
 * 1. Gaps: heroes whose abilities Valve marks dispellable (basic or strong) and whose modifiers were observed on the hero
 *    itself, but which no item in the corpus was seen dispelling off them; and heroes the corpus has never seen.
 * 2. For each gap hero, OpenDota's explorer: a recent game (last --days, default 14 — Valve keeps replays about two
 *    weeks) with that hero and, on the other side, an item that dispels the enemy it is cast on (--items).
 * 3. Each game: download the replay (only from an address that names this match, no redirects), dota-extract it,
 *    archive the replay in agent/golden/replays/ with its manifest entry, then scripts/observe-effects.mjs --add, and
 *    delete the raw extract.
 *
 *   node scripts/grow-observed-corpus.mjs [--max 10] [--days 14] [--items cyclone,nullifier,diffusal_blade,disperser,wind_waker]
 *                                         [--work <dir>] [--extract ~/.local/opt/dota-extract/dota-extract] [--dry-run]
 *
 * --dry-run lists the gaps and the games it would take, and downloads nothing. Needs gcloud for the archive (skipped
 * with --no-archive). No model is called. A game already in the corpus is skipped.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OBSERVED = path.join(ROOT, 'lib/data/reference/data/observed-effects.json');
const BUCKET = 'gs://aegis-assistant-488913-replay-facts-t348u/agent/golden/replays';
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt; };
const MAX = Number(opt('max', 10));
const DAYS = Number(opt('days', 14));
const ITEM_KEYS = opt('items', 'cyclone,nullifier,diffusal_blade,disperser,wind_waker').split(',');
const WORK = opt('work', path.join(tmpdir(), 'grow-observed'));
const EXTRACT = opt('extract', path.join(homedir(), '.local/opt/dota-extract/dota-extract'));
const DRY = args.includes('--dry-run');
const ARCHIVE = !args.includes('--no-archive');

const items = JSON.parse(readFileSync(path.join(ROOT, 'lib/data/constants/items.json'), 'utf8'));
const heroes = JSON.parse(readFileSync(path.join(ROOT, 'lib/data/constants/heroes.json'), 'utf8'));
const { patchData } = await import(path.join(ROOT, 'lib/agent/patchData.js'));
const { observedPlacement } = await import(path.join(ROOT, 'lib/agent/situationTools.js'));
const { replayUrlIsFor } = await import(path.join(ROOT, 'lib/agent/tracePipeline.js'));
const observed = JSON.parse(readFileSync(OBSERVED, 'utf8'));
const pd = patchData();
const itemIds = ITEM_KEYS.map((k) => items[k]?.id).filter(Number.isFinite);
if (!itemIds.length) { console.error('no known items in --items'); process.exit(2); }

// 1. Gaps.
const keyOf = (h) => String(h.name ?? '').replace(/^npc_dota_hero_/, '');
const removedEver = new Set(Object.values(observed.removals ?? {}).flatMap((r) => Object.entries(r).filter(([, v]) => v.on?.enemy_hero > 0).map(([m]) => m)));
// A hero is seen when any of its own abilities is a source in the corpus (Sand King's are sandking_*, his key sand_king).
const seenAbilities = new Set(Object.keys(observed.sources ?? {}).filter((s) => s.startsWith('ability:')).map((s) => s.slice('ability:'.length)));
const gaps = [];
for (const h of Object.values(heroes)) {
  const kit = pd.heroAbilities?.(h.id);
  if (!Array.isArray(kit)) continue;
  const key = keyOf(h);
  const buffs = kit.filter((a) => (a.dispel === 'basic' || a.dispel === 'strong') && observedPlacement(a.id, observed)?.sits === 'on_them');
  const unseenRemovals = buffs.filter((a) => !Object.keys(observed.sources?.[`ability:${a.id}`]?.modifiers ?? {}).some((m) => removedEver.has(m)));
  const never = !kit.some((a) => seenAbilities.has(a.id));
  if (unseenRemovals.length || never) gaps.push({ hero: key, id: h.id, why: never ? 'never_observed' : `no_dispel_seen_on: ${unseenRemovals.map((a) => a.id).join(', ')}` });
}
console.error(`${gaps.length} gap heroes; taking at most ${MAX} games`);

// 2. A recent replay per gap hero.
// One row per match (several enemies may hold such an item), so the limit counts distinct games.
const sql = (heroId) => `SELECT m.match_id, m.start_time FROM matches m
JOIN player_matches p ON p.match_id = m.match_id AND p.hero_id = ${heroId}
WHERE m.start_time > extract(epoch from now() - interval '${DAYS} days')
AND EXISTS (SELECT 1 FROM player_matches e WHERE e.match_id = m.match_id AND (e.player_slot < 128) <> (p.player_slot < 128)
  AND (${[0, 1, 2, 3, 4, 5].map((s) => `e.item_${s} IN (${itemIds.join(',')})`).join(' OR ')}))
ORDER BY m.start_time DESC LIMIT 5`;
const have = new Set((observed.games ?? []).map(String));
const picks = [];
for (const g of gaps) {
  if (picks.length >= MAX) break;
  try {
    const res = await fetch(`https://api.opendota.com/api/explorer?sql=${encodeURIComponent(sql(g.id))}`);
    const rows = (await res.json())?.rows ?? [];
    const row = rows.find((r) => !have.has(String(r.match_id)) && !picks.some((p) => p.match_id === r.match_id));
    if (row) picks.push({ ...g, match_id: row.match_id, start_time: row.start_time });
  } catch (e) { console.error(`explorer failed for ${g.hero}: ${e.message}`); }
}
for (const p of picks) console.error(`  ${p.hero} → ${p.match_id} (${p.why})`);
if (DRY || !picks.length) process.exit(0);

// 3. Download, extract, observe, archive.
mkdirSync(WORK, { recursive: true });
const manifestFile = path.join(WORK, 'manifest.json');
let manifest = null;
if (ARCHIVE) { execFileSync('gcloud', ['storage', 'cp', '-q', `${BUCKET}/manifest.json`, manifestFile], { stdio: 'inherit' }); manifest = JSON.parse(readFileSync(manifestFile, 'utf8')); }
let added = 0;
for (const p of picks) {
  const dir = path.join(WORK, String(p.match_id));
  try {
    const m = await (await fetch(`https://api.opendota.com/api/matches/${p.match_id}`)).json();
    // The replay address must be Valve's (or Perfect World's) and name this very match, and no redirect is followed:
    // the replay-download invariant the trace pipeline keeps (tracePipeline.js replayUrlIsFor).
    if (!replayUrlIsFor(m?.replay_url, p.match_id)) { console.error(`${p.match_id}: no replay address for this match (${m?.replay_url ?? 'none'})`); continue; }
    mkdirSync(dir, { recursive: true });
    const dem = path.join(dir, `${p.match_id}.dem.bz2`);
    const res = await fetch(m.replay_url, { redirect: 'manual' });
    if (res.status !== 200) { console.error(`${p.match_id}: replay ${res.status} (redirects are not followed)`); continue; }
    const bytes = Buffer.from(await res.arrayBuffer());
    writeFileSync(dem, bytes);
    execFileSync(EXTRACT, [dem, path.join(dir, 'out'), '--max-bytes', '536870912', '--quiet'], { stdio: 'ignore' });
    // Archive first: a game enters the corpus only with its replay kept, so a failed upload leaves it out (and a later
    // run can take it again) rather than in the corpus with no source.
    if (manifest && !manifest.games.some((g) => String(g.match_id) === String(p.match_id))) {
      execFileSync('gcloud', ['storage', 'cp', '-q', dem, `${BUCKET}/${p.match_id}.dem.bz2`], { stdio: 'inherit' });
      manifest.games.push({ match_id: p.match_id, start_time: p.start_time, host: new URL(m.replay_url).host, bytes: bytes.length,
        packing: bytes.subarray(0, 4).equals(Buffer.from('28b52ffd', 'hex')) ? 'zstd' : bytes.subarray(0, 3).toString() === 'BZh' ? 'bzip2' : 'unknown',
        sha256: createHash('sha256').update(bytes).digest('hex'), status: 'archived', why: `observed-effects gap: ${p.hero} (${p.why})` });
    }
    execFileSync('node', [path.join(ROOT, 'scripts/observe-effects.mjs'), path.join(dir, 'out'), '--out', OBSERVED, '--add'], { stdio: 'inherit' });
    added += 1;
  } catch (e) {
    console.error(`${p.match_id}: ${e.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (manifest && added) { writeFileSync(manifestFile, JSON.stringify(manifest, null, 2)); execFileSync('gcloud', ['storage', 'cp', '-q', manifestFile, `${BUCKET}/manifest.json`], { stdio: 'inherit' }); }
if (existsSync(manifestFile)) rmSync(manifestFile);
console.error(`added ${added} games; corpus now ${JSON.parse(readFileSync(OBSERVED, 'utf8')).games.length}`);

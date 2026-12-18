#!/usr/bin/env node
/**
 * Says whether the game files the Midway (PVE) pages are built from have changed upstream since the revision
 * lib/data/midway/catalog.json is pinned to. Read-only: it changes nothing here, it only reports.
 *
 * The pin moves by hand (docs/MIDWAY.md, "Updating and checking the data"), because advice written against one
 * snapshot has to be read again against the next. During the event Valve changed souvenirs on three days running
 * and nothing here noticed (#772). This asks GitHub, for every path the two generators read, which commit last
 * touched it at the pin and which one last touched it now. A different answer means that path changed.
 *
 *   node scripts/midway-drift.mjs            the report, as text
 *   node scripts/midway-drift.mjs --issue    open, update or close this repository's one issue about it (needs `gh`
 *                                            and GH_TOKEN; what it would do is decided by `issuePlan`)
 *
 * GITHUB_TOKEN is used when set (the public API allows 60 requests an hour without one; a run makes 16).
 */
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const UPSTREAM = 'SteamTracking/GameTracking-Dota2';
export const ISSUE_TITLE = 'PVE：游戏数据的固定版本落后上游（自动检查）';
// Only an issue this script opened is ever edited or closed: it carries this line.
export const MARKER = '<!-- midway-drift -->';

/**
 * What scripts/midway-data.mjs, scripts/midway-combat.mjs and scripts/midway-souvenirs.mjs read from the pinned
 * revision, below `game/`. The event's unit, ability and item tables are watched as a folder: the generators read
 * most of them and the rest (the enemies' own numbers) is what the boss pages describe. The two shared tables
 * (every ability's id, the base items) change with any patch of the main game and are left out: a change there
 * alone is no reason to read the event again, and `node scripts/midway-data.mjs --check` reads them at the next pin.
 */
export const WATCHED = [
  'dota_addons/dark_carnival/scripts/npc',
  'dota_addons/dark_carnival/resource/addon_english.txt',
  'dota/pak01_dir/scripts/dark_carnival_game_mode.vdata',
  'dota/pak01_dir/scripts/dark_carnival_game_mode_item_pool.vdata',
  'dota/pak01_dir/scripts/dark_carnival_game_mode_encounters.vdata',
  'dota/pak01_dir/scripts/events/dark_carnival/blessings.vdata',
  'dota/pak01_dir/resource/localization/dark_carnival_game_mode_english.txt',
];
export const SHARED = ['dota/pak01_dir/scripts/npc/npc_ability_ids.txt', 'dota/pak01_dir/scripts/npc/items.txt'];

/**
 * @param {Array<{ path: string, pinned: { sha: string } | null, latest: { sha: string, date: string } | null }>} rows
 *   For each watched path, the commit that last touched it as of the pin and as of now. `null` is "GitHub listed
 *   no commit": at the pin that is a path the event did not have yet, now it is a path that is gone.
 * @returns the paths whose last commit differs, newest first.
 */
export function changedPaths(rows) {
  return rows
    .filter(({ pinned, latest }) => (pinned?.sha ?? null) !== (latest?.sha ?? null))
    .map(({ path, latest }) => ({ path, sha: latest?.sha ?? null, date: latest?.date ?? null }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.path.localeCompare(b.path));
}

/** The issue text: what moved, since when, and what happens about it. Empty when nothing moved. */
export function reportBody({ pin, pinDate, changed }) {
  if (!changed.length) return '';
  const link = sha => '[`' + sha.slice(0, 8) + '`](https://github.com/' + UPSTREAM + '/commit/' + sha + ')';
  const day = date => date ? date.slice(0, 16).replace('T', ' ') + ' UTC' : '—';
  return [
    MARKER,
    'PVE（迷乱奇境）页面的数据固定在上游 ' + link(pin) + '（' + day(pinDate) + '）。下面这些它读的文件在那之后又改过：',
    '',
    '| 文件 | 最近一次改动 | 时间 |',
    '|---|---|---|',
    ...changed.map(({ path, sha, date }) => '| `game/' + path + '` | ' + (sha ? link(sha) : '已不存在') + ' | ' + day(date) + ' |'),
    '',
    '[对比固定版本和上游](https://github.com/' + UPSTREAM + '/compare/' + pin + '...master)',
    '',
    '页面上的纪念品说明、强化数值和打法可能有一部分已经不是现在的游戏。',
    '',
    '`.github/workflows/midway-update.yml` 每天跑一次 `node scripts/midway-update.mjs`：只是数值变了的，直接开出更新 PR（合并后这条 issue 自动关闭）；它停下时会在这里留言说明停在哪一步。手工步骤见 `docs/MIDWAY.md` 的「Updating and checking the data」。',
    '',
    '这条 issue 由 `.github/workflows/midway-drift.yml` 每天更新，固定版本跟上后自动关闭。',
  ].join('\n');
}

/**
 * What to do with this repository's issue, given the open ones with the title.
 * @param {Array<{ number: number, body: string }>} open
 * @param {{ body: string }} result
 * @returns {{ create: string } | { update: number, body: string } | { close: number } | null}
 */
export function issuePlan(open, { body }) {
  const mine = open.filter(issue => issue.body?.includes(MARKER)).sort((a, b) => a.number - b.number)[0];
  if (body) return !mine ? { create: body } : mine.body.trim() === body.trim() ? null : { update: mine.number, body };
  return mine ? { close: mine.number } : null;
}

async function api(path, params) {
  const url = new URL('https://api.github.com/repos/' + UPSTREAM + path);
  for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, value);
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'midway-drift', ...(token ? { authorization: 'Bearer ' + token } : {}) },
  });
  if (!response.ok) throw Error(url.pathname + ' ' + response.status);
  return response.json();
}
const lastCommit = async (path, at) => {
  const [commit] = await api('/commits', { path: 'game/' + path, per_page: '1', ...(at ? { sha: at } : {}) });
  return commit ? { sha: commit.sha, date: commit.commit.committer.date } : null;
};

/** When a commit of the game files was made. */
export const commitDate = async sha => (await api('/commits/' + sha)).commit.committer.date;

/** The revision catalog.json is pinned to. */
export async function pinnedRevision() {
  const { revision: pin } = JSON.parse(await readFile(resolve(root, 'lib/data/midway/catalog.json'), 'utf8'));
  if (!/^[0-9a-f]{40}$/.test(pin)) throw Error('catalog.json has no pinned revision');
  return pin;
}

/** Each watched path's last commit at the pin and upstream now, and the paths that have moved. */
export async function upstreamState(pin) {
  const rows = [];
  // One path at a time: the unauthenticated API answers a burst of parallel requests with 403.
  for (const path of WATCHED) rows.push({ path, pinned: await lastCommit(path, pin), latest: await lastCommit(path) });
  return { pin, pinDate: await commitDate(pin), rows, changed: changedPaths(rows) };
}

/**
 * The newest commit among the changed paths: where the pin goes next. Null when nothing moved.
 * @param {Array<{ path: string, sha: string | null, date: string | null }>} changed
 */
export const newest = changed => changed.find(row => row.sha) ?? null;

async function main() {
  const pin = await pinnedRevision();
  const [{ pinDate, changed }, head] = [await upstreamState(pin), await api('/commits', { per_page: '1' })];
  const result = { changed, body: reportBody({ pin, pinDate, changed }) };
  console.log(changed.length ? result.body : 'Midway pin ' + pin.slice(0, 10) + ' is current: none of ' + WATCHED.length + ' watched paths changed upstream');
  if (!process.argv.includes('--issue')) return;
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' });
  const open = JSON.parse(gh('issue', 'list', '--state', 'open', '--search', 'in:title "' + ISSUE_TITLE + '"', '--json', 'number,title,body', '--limit', '50'))
    .filter(issue => issue.title === ISSUE_TITLE);
  const plan = issuePlan(open, result);
  if (!plan) console.log('Issue: nothing to change');
  else if ('create' in plan) console.log('Issue opened:', gh('issue', 'create', '--title', ISSUE_TITLE, '--body', plan.create).trim());
  else if ('update' in plan) console.log('Issue updated:', gh('issue', 'edit', String(plan.update), '--body', plan.body).trim());
  else console.log('Issue closed:', gh('issue', 'close', String(plan.close), '--comment', '固定版本已跟上上游 `' + head[0].sha.slice(0, 8) + '` 时这些文件的内容，关闭。').trim());
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();

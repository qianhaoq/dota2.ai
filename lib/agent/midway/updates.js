import { book, catalog } from './data.js';
import { nameOf } from './guide.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { EVENT_START } from './identity.js';
import { N5_MIN_RUNS } from './n5.js';
import { normalizeMatchId } from '../../../packages/review-engine/src/parseMatchId.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CINEMA = 'UCNRQ-DWUXf4UVN9L31Y9f3Q';
const STEAM = { en: 'english', zh: 'schinese', ru: 'russian', es: 'spanish' };
const EVENT = /midway (?:of )?madness|cogliacci|迷乱奇境|科里奥克奇|балаган.{0,3} безумия|кольяччи|circo de la locura/i;
const PUPPET = /\b(?:[nd]\s*5|difficulty\s*5|puppet king|rey marioneta)\b|木偶王|[难難]度?\s*[五5]|n5|корол[ья] кукол|5 сложност/i;
const PUPPET_DAY = '2026-12-09'; // Steam announcement day (UTC).
const dateOf = ms => new Date(ms).toISOString().slice(0, 10);
const clean = value => typeof value === 'string' ? value.replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, 160) : '';

// No caller-supplied host, redirect, header or query. Bound the decoded body too.
async function publicText(fetchImpl, url, timeoutMs, signal, accept = 'application/json') {
  const timeout = AbortSignal.timeout(timeoutMs);
  const resp = await fetchImpl(url, {
    redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    headers: { Accept: accept, 'User-Agent': 'dota2.ai Midway guide' },
  });
  const max = 512 * 1024;
  if (!resp.ok || !resp.body || Number(resp.headers.get('content-length')) > max) {
    await resp.body?.cancel();
    throw new Error('midway_source_unavailable');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of resp.body) {
    bytes += chunk.length;
    if (bytes > max) throw new Error('midway_source_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function publicJson(fetchImpl, url, timeoutMs, signal) {
  return JSON.parse(await publicText(fetchImpl, url, timeoutMs, signal));
}

// Only read the four scalar fields in YouTube's fixed Atom format. No XML
// entity resolution, HTML, arbitrary URL or description is used.
function cinemaPosts(xml, now) {
  if (!xml.includes('<feed ') || !xml.includes('</feed>')) return null;
  const posts = [];
  for (const part of xml.split('<entry>').slice(1, 31)) {
    const entry = part.split('</entry>')[0];
    if (!entry.includes('<yt:channelId>' + CINEMA + '</yt:channelId>')) continue;
    const id = /<yt:videoId>([\w-]{11})<\/yt:videoId>/.exec(entry)?.[1];
    const title = clean(/<title>([^<]+)<\/title>/.exec(entry)?.[1]).replaceAll('&amp;', '&').replaceAll('&#39;', "'");
    const date = Date.parse(/<published>([^<]+)<\/published>/.exec(entry)?.[1]);
    if (!id || !EVENT.test(title) || !Number.isFinite(date) || date < EVENT_START * 1000 || date > now) continue;
    posts.push({ title, date: dateOf(date), url: 'https://www.youtube.com/watch?v=' + id });
  }
  return posts.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
}

function announcements(data, lang, now) {
  if (!Array.isArray(data?.events)) return null;
  const news = [];
  for (const entry of data.events) {
    const gid = entry?.gid;
    if (entry?.appid !== 570 || entry.clan_steamid !== '103582791433224455' || !/^\d{12,22}$/.test(gid)) continue;
    const title = clean(entry.event_name);
    const at = entry.rtime32_start_time;
    if (!title || !Number.isInteger(at) || at < EVENT_START || at * 1000 > now) continue;
    if (!EVENT.test((title + ' ' + entry.announcement_body?.body).replace(/\s+/g, ' '))) continue;
    news.push({ title, url: 'https://store.steampowered.com/news/app/570/view/' + gid + '?l=' + STEAM[lang], date: dateOf(at * 1000) });
  }
  return news.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
}

// Always keep the item's own denominator. Midway Stats samples inventory and
// starting souvenirs separately, and does not expose a difficulty split.
function choices(rows, total, keyOf) {
  if (!Array.isArray(rows) || !Number.isSafeInteger(total) || total <= 0) return null;
  const accepted = new Map();
  for (const row of rows) {
    if (!Number.isSafeInteger(row?.runs) || row.runs < 1 || row.runs > total) continue;
    const key = keyOf(row);
    if (key && !accepted.has(key)) accepted.set(key, { key, runs: row.runs });
  }
  const picks = [...accepted.values()].sort((a, b) => b.runs - a.runs).slice(0, 3);
  return picks.length ? { total, picks } : null;
}

export function sampleOf(data, hero, now) {
  const at = Date.parse(data?.updated);
  const since = Date.parse(data?.since);
  if (data?.hero_id !== hero.id || !Number.isFinite(at) || !Number.isFinite(since) ||
      since > at || at > now + 5 * MINUTE || at < Date.UTC(2026, 11, 2)) return null;
  const pool = catalog.roster[hero.key];
  const opening = choices(data.souvenirs?.starting, data.souvenirs?.runs, row => {
    const key = row.key?.startsWith?.('item_dark_carnival_relic_') ? row.key.slice('item_dark_carnival_relic_'.length) : '';
    return pool.opening.includes(key) ? key : null;
  });
  const final = choices(data.items?.final, data.items?.runs, row => {
    const key = book.itemKeys.get(row.item_id);
    return pool.store.includes(key) || pool.antiques.includes(key) ? key : null;
  });
  return opening || final ? { since: dateOf(since), updated: new Date(at).toISOString(), opening, final } : null;
}

/**
 * One hero's N5-only sample (Midway Stats, `/data/levels/5/heroes/<id>.json`): how many N5 runs it holds
 * and how many were won, and the same two counts for each opening souvenir of this hero's own pool.
 *
 * Only the opening is read: it is chosen before the result exists. What a run ends with (inventory, later
 * souvenirs, augments) depends on how long it lasted, so its win rate would say more about surviving than
 * about the choice.
 *
 * A row keeps its own denominator. The source gives a rate; the win count is read back from it and kept
 * only when it is a whole number, so every figure given is a count the file holds. A row that does not add
 * up, or with fewer than N5_MIN_RUNS runs, is left out — absent, never 0. `opening: null` therefore says only
 * that no row can be given (no table, no denominator, or no row that holds): not that no souvenir has enough
 * runs. The level label of the source was checked against our own replay parse (#797).
 * @returns {{ since: string, updated: string, runs: number, wins: number,
 *   opening: { total: number, rows: { key: string, runs: number, wins: number }[] } | null } | null}
 */
export function n5Of(data, hero, now) {
  const at = Date.parse(data?.updated);
  const since = Date.parse(data?.since);
  if (data?.level !== 5 || data?.hero_id !== hero.id || !Number.isFinite(at) || !Number.isFinite(since) ||
      since > at || at > now + 5 * MINUTE || at < Date.UTC(2026, 11, 2)) return null;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (!count(data.runs) || data.runs < 1 || !count(data.wins) || data.wins > data.runs) return null;
  const winsOf = row => {
    if (!count(row?.runs) || row.runs < 1 || typeof row.win_rate !== 'number' || !(row.win_rate >= 0 && row.win_rate <= 1)) return null;
    const exact = row.runs * row.win_rate;
    const wins = Math.round(exact);
    return Math.abs(exact - wins) < 0.01 ? wins : null;
  };
  const pool = catalog.roster[hero.key].opening;
  const total = data.souvenirs?.runs;
  const seen = new Set();
  const rows = [];
  for (const row of Array.isArray(data.souvenirs?.starting) && count(total) && total >= 1 ? data.souvenirs.starting : []) {
    const key = row?.key?.startsWith?.('item_dark_carnival_relic_') ? row.key.slice('item_dark_carnival_relic_'.length) : '';
    const wins = winsOf(row);
    if (!pool.includes(key) || seen.has(key) || wins == null || row.runs > total || row.runs < N5_MIN_RUNS) continue;
    seen.add(key);
    rows.push({ key, runs: row.runs, wins });
  }
  rows.sort((a, b) => b.runs - a.runs || a.key.localeCompare(b.key));
  return {
    since: dateOf(since), updated: new Date(at).toISOString(), runs: data.runs, wins: data.wins,
    opening: rows.length ? { total, rows } : null,
  };
}

/**
 * The N5-only table of all heroes (Midway Stats, `/data/levels/5/heroes.json`, #800): per hero of the roster,
 * its N5 runs and how many were won. A run has four heroes, so a hero's rate is the rate of the teams that
 * had it. Same reading as `n5Of`: level 5 only, whole counts only, a hero with fewer than N5_MIN_RUNS runs or
 * with counts that cannot be is left out — absent, never 0.
 * @returns {{ since: string, updated: string, runs: number, heroes: Record<string, { runs: number, wins: number }> } | null}
 */
export function n5HeroesOf(data, now) {
  const at = Date.parse(data?.updated);
  const since = Date.parse(data?.since);
  if (data?.level !== 5 || !Number.isFinite(at) || !Number.isFinite(since) ||
      since > at || at > now + 5 * MINUTE || at < Date.UTC(2026, 11, 2)) return null;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (!count(data.runs) || data.runs < 1 || !Array.isArray(data.heroes)) return null;
  const heroes = {};
  for (const row of data.heroes) {
    const hero = book.heroById(row?.hero_id);
    if (!hero || heroes[hero.key] || !count(row.runs) || row.runs < N5_MIN_RUNS || row.runs > data.runs ||
        !count(row.wins) || row.wins > row.runs) continue;
    heroes[hero.key] = { runs: row.runs, wins: row.wins };
  }
  return Object.keys(heroes).length
    ? { since: dateOf(since), updated: new Date(at).toISOString(), runs: data.runs, heroes } : null;
}

// This public, hero-indexed feed lists clears but has no difficulty. Keep
// only the links and recognized inventory, and recheck the actual match
// and hero when a reader opens one. Never pass this list to the advisor.
export function clearsOf(data, hero, now) {
  const updated = Date.parse(data?.updated);
  if (!Number.isFinite(updated) || updated > now + 5 * MINUTE || !Array.isArray(data.matches)
    || (data.hero_id != null && data.hero_id !== hero.id)) return null;
  const { store, antiques } = catalog.roster[hero.key];
  const seen = new Set();
  const cleared = [];
  for (const m of data.matches) {
    if (m?.won !== true || m.boss3 !== 'Cogliacci' || !Number.isSafeInteger(m.match_id)
      || !Number.isSafeInteger(m.start_time) || m.start_time < EVENT_START
      || !Number.isSafeInteger(m.duration) || m.duration < 1 || (m.start_time + m.duration) * 1000 > updated) continue;
    const id = normalizeMatchId(m.match_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const items = Array.isArray(m.items) ? m.items.slice(0, 6).map(n => book.itemKeys.get(n))
      .filter(key => store.includes(key) || antiques.includes(key)) : null;
    cleared.push({ id, start: m.start_time, duration: m.duration, items: items?.length ? items : null });
  }
  return cleared.sort((a, b) => b.start - a.start).slice(0, 3);
}

// Only link to known publication paths. Do not fetch search hits, ingest their
// text into the model or expose a search-result URL as a redirect.
const PUBLICATIONS = {
  'www.bilibili.com': /^\/(?:video\/(?:BV\w+|av\d+)|read\/cv\d+)\/?$/,
  'www.youtube.com': /^\/(?:watch|shorts\/[\w-]+)\/?$/,
  'youtu.be': /^\/[\w-]+$/,
  'www.reddit.com': /^\/r\/dota2\/comments\/\w+(?:\/[\w-]*)?\/?$/i,
  'steamcommunity.com': /^\/sharedfiles\/filedetails\/?$/,
  'www.douyin.com': /^\/video\/\d+\/?$/,
  'www.dotaflix.com.br': /^\/(?:\w+\/)?guias\/[\w-]+\/?$/,
  'midwaymadness.org': /^\/(?:\w+\/)?(?:heroes\/[\w-]+|best-heroes|bosses|leaderboard|publications\/[a-f0-9]+)\/?$/,
  'esports.ru': /^\/dota-2\/(?:articles|guides)\/[\w-]+\/?$/,
  'cyber.sports.ru': /^\/dota2\/blogs\/\d+\.html$/,
  'www.hotspawn.com': /^\/dota2\/(?:news|guides)\/[\w-]+\/?$/,
  'esport.vision': /^\/news\/dota-2-[\w-]+\/?$/,
  'battlepass.ru': /^\/dota2\/temnyy-karnaval\/balagan-bezumiya\/[\w-]+\/?$/,
  'www.dota2.com.cn': /^\/(?:article|news)\/[\w./-]+$/,
};

export function publicationUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !Object.hasOwn(PUBLICATIONS, url.hostname) || !PUBLICATIONS[url.hostname].test(url.pathname)) return null;
    const base = url.origin + url.pathname;
    if (url.hostname === 'www.youtube.com' && url.pathname === '/watch') {
      const video = url.searchParams.get('v');
      return /^[\w-]{11}$/.test(video ?? '') ? base + '?v=' + video : null;
    }
    if (url.hostname === 'steamcommunity.com') {
      const id = url.searchParams.get('id');
      return /^\d{1,16}$/.test(id ?? '') ? base + '?id=' + id : null;
    }
    return base;
  } catch { return null; }
}

function community(results, now) {
  if (!Array.isArray(results)) return null;
  const seen = new Set();
  const guides = [], basics = [];
  for (const hit of results) {
    const url = publicationUrl(hit?.url);
    const title = clean(hit?.title);
    const summary = title + ' ' + clean(hit?.summary);
    const date = hit?.date;
    if (!url || !title || seen.has(url) || typeof date !== 'string') continue;
    // Standalone guides from launch week often predate N5. They are useful
    // separately, but cannot substantiate a Puppet King build.
    const timestamp = Date.parse(date);
    if (!Number.isFinite(timestamp) || timestamp < Date.UTC(2026, 11, 2) || timestamp > now) continue;
    const event = EVENT.test(summary);
    const puppet = dateOf(timestamp) >= PUPPET_DAY && PUPPET.test(summary) && (event || /dota\s*2/i.test(summary));
    if (!puppet && !event) continue;
    seen.add(url);
    (puppet ? guides : basics).push({ title, url, date: dateOf(timestamp) });
  }
  const newest = posts => posts.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  return { guides: newest(guides), basics: newest(basics) };
}

function queryFor(hero, lang) {
  const topic = { en: 'Midway of Madness Puppet King N5 guide', zh: '迷乱奇境 木偶王 N5 通关 纪念品 攻略',
    ru: 'Балаган безумия Король кукол 5 сложность гайд', es: 'Circo de la Locura Rey Marioneta N5 guía' };
  return 'Dota 2 ' + topic[lang] + ' ' + nameOf(hero, lang);
}

/**
 * Read-through cache. Keys come exclusively from the roster and four locales.
 * No cron, user history or per-visitor search. A failed refresh never changes
 * the timestamp on the last good record. Expired snapshots are labelled.
 */
export function createUpdates({ fetchImpl = globalThis.fetch, search = null, now = Date.now } = {}) {
  const entries = new Map();
  const read = async (key, ttl, load) => {
    const prev = entries.get(key);
    if (prev?.pending) return prev.pending;
    if (prev && prev.retryAt > now()) return prev.record;
    const pending = Promise.resolve().then(async () => {
      let value;
      try { value = await load(); } catch { value = null; }
      const at = now();
      const record = value != null
        ? { data: value, checked: new Date(at).toISOString(), stale: false }
        : prev?.record ? { ...prev.record, stale: true } : null;
      entries.set(key, { record, retryAt: at + (value != null ? ttl : 10 * MINUTE) });
      return record;
    });
    entries.set(key, { pending, record: prev?.record });
    return pending;
  };
  /** One dated file of the community site, kept an hour. `select` reads it; what it cannot read is "none". */
  const dated = async (key, path, select) => {
    const record = await read(key, HOUR, async () => {
      const data = await publicJson(fetchImpl, 'https://midwaystats.com/data/' + path + '.json', 4500);
      const selected = select(data);
      return selected && { selected, updated: Date.parse(data.updated) };
    });
    if (!record) return null;
    // A successful HTTP response can still be an old upstream snapshot.
    return { ...record, data: record.data.selected, stale: record.stale || now() - record.data.updated > 24 * HOUR };
  };
  const heroData = (path, select) => hero => dated(path + ':' + hero.key, path + '/' + hero.id, data => select(data, hero, now()));
  const n5Heroes = () => dated('levels/5/heroes', 'levels/5/heroes', data => n5HeroesOf(data, now()));
  const sample = heroData('heroes', sampleOf);
  const n5 = heroData('levels/5/heroes', n5Of);
  const clears = heroData('matches', clearsOf);
  async function get(key, language, { discover = false } = {}) {
    const hero = book.heroFor(key);
    if (!hero) return null;
    const lang = normalizeUiLang(language);
    const index = 'search:' + key + ':' + lang;
    const cached = entries.get(index);
    const [stats, n5Sample, valve, videos, results] = await Promise.all([
      sample(hero),
      n5(hero),
      read('valve:' + lang, 30 * MINUTE, async () => {
        const url = 'https://store.steampowered.com/events/ajaxgetpartnereventspageable/?appid=570&offset=0&count=12&l=' + STEAM[lang];
        return announcements(await publicJson(fetchImpl, url, 4500), lang, now());
      }),
      read('cinema', HOUR, async () => {
        const url = 'https://www.youtube.com/feeds/videos.xml?channel_id=' + CINEMA;
        return cinemaPosts(await publicText(fetchImpl, url, 4500, null, 'application/atom+xml'), now());
      }),
      search && discover ? read(index, 6 * HOUR, async () => {
        const result = await search({ query: queryFor(hero, lang) }, { signal: AbortSignal.timeout(5000) });
        return community(result?.results, now());
      }) : cached?.record ? { ...cached.record, stale: cached.record.stale || now() >= cached.retryAt } : null,
    ]);
    const puppetVideos = videos && { ...videos, data: videos.data.filter(v => v.date >= PUPPET_DAY && PUPPET.test(v.title)) };
    return {
      hero: key, stats, n5: n5Sample, valve, videos, puppetVideos,
      guides: results && { ...results, data: results.data.guides },
      basics: results && { ...results, data: results.data.basics },
      canSearch: Boolean(search),
    };
  }
  return { get, sample, n5, n5Heroes, clears };
}

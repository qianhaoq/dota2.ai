import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { buildScoreboard } from '../../lib/agent/scoreboard.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { GENERIC, injectMeta, previewMeta, shareUrl } from '../../lib/agent/sharePreview.js';
import { validateAnalyticsEvent } from '../../lib/analyticsEvents.js';
import { shareLinks } from '../coach/CoachApp';

const express = createRequire(import.meta.url)('express');

const fixture = () => JSON.parse(readFileSync(path.join(process.cwd(), 'src/fixtures/coach/match9091400302.parsed.json'), 'utf8'));
// A real match carries names; a preview must never show them.
const withNames = () => {
  const m = fixture();
  m.players.forEach((p: Record<string, unknown>, i: number) => { p.personaname = `SecretName${i}`; p.account_id = 1000 + i; });
  return m;
};
const INDEX = `<!DOCTYPE html><html><head><meta charset="UTF-8" /><title>old</title><meta name="description" content="old" /><meta property="og:title" content="old" /></head><body><div id="root"></div></body></html>`;
const tag = (html: string, attr: string) => html.match(new RegExp(`<meta (?:name|property)="${attr}" content="([^"]*)"`))?.[1];

describe('share preview meta', () => {
  const report = buildScoreboard(withNames());

  it('previews one seat: hero, KDA, result and match line (with fallback when no review verdict exists)', () => {
    const p = report.players[4];
    const meta = previewMeta(report, { slot: 4, lang: 'zh', url: shareUrl(report.match.id, { slot: 4, lang: 'zh' }) });
    expect(meta.title).toContain(p.hero.zh);
    expect(meta.title).toContain(p.kda.join('/'));
    expect(meta.description).toContain('录像');
    expect(meta.description).toContain('34–75');
    expect(meta.image).toBe(p.hero.img);
    expect(meta.url).toBe('https://dota2.ai/r/9091400302?p=4&lang=zh');
  });

  it('uses Russian hero names (with English fallback) in lang=ru share previews', () => {
    const custom = {
      ...report,
      players: report.players.map((p: any, idx: number) => (idx === 4 ? { ...p, hero: { ...p.hero, ru: 'Призрачный Убийца' } } : p)),
    };
    const seatMeta = previewMeta(custom, { slot: 4, lang: 'ru', url: shareUrl(report.match.id, { slot: 4, lang: 'ru' }) });
    expect(seatMeta.title).toContain('Призрачный Убийца');
    expect(seatMeta.title).toContain('разбор #9091400302');
    const matchMeta = previewMeta(custom, { lang: 'ru', url: shareUrl(report.match.id, { lang: 'ru' }) });
    expect(matchMeta.description).toContain('Призрачный Убийца');
    expect(matchMeta.description).toContain('Силы Света:');
  });

  it('uses Spanish copy and hero names (with English fallback) in lang=es share previews', () => {
    const custom = {
      ...report,
      players: report.players.map((p: any, idx: number) => (idx === 4 ? { ...p, hero: { ...p.hero, es: 'Phantom Assassin' } } : p)),
    };
    const seatMeta = previewMeta(custom, { slot: 4, lang: 'es', url: shareUrl(report.match.id, { slot: 4, lang: 'es' }) });
    expect(seatMeta.title).toContain('Phantom Assassin');
    expect(seatMeta.title).toContain('análisis #9091400302');
    expect(seatMeta.url).toBe('https://dota2.ai/r/9091400302?p=4&lang=es');
    const matchMeta = previewMeta(custom, { lang: 'es', url: shareUrl(report.match.id, { lang: 'es' }) });
    expect(matchMeta.title).toContain('Victoria de Dire');
    expect(matchMeta.description).toContain('Elige tu héroe');
  });

  it('previews the whole match without a seat', () => {
    const meta = previewMeta(report, { lang: 'en', url: shareUrl(report.match.id) });
    expect(meta.title).toMatch(/^#9091400302 Dire victory 34–75/);
    expect(meta.description).toContain('Pick your hero');
    expect(meta.image).toBeNull();
  });

  it('never leaks player names or account ids', () => {
    for (const slot of [null, 0, 4, 9]) {
      const json = JSON.stringify(previewMeta(report, { slot, lang: 'en', url: 'u' }));
      expect(json).not.toMatch(/SecretName|"100\d"/);
    }
  });

  it('replaces the static tags once and escapes everything', () => {
    const html = injectMeta(INDEX, { title: 'A <b>"x"</b> & y', description: 'd"<', image: 'https://cdn/x.png?a=1&b=2', url: 'https://dota2.ai/r/1' });
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html).toContain('<title>A &lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; y</title>');
    expect(html.match(/name="description"/g)).toHaveLength(1);
    expect(html.match(/property="og:title"/g)).toHaveLength(1);
    expect(tag(html, 'og:image')).toBe('https://cdn/x.png?a=1&amp;b=2');
    expect(tag(html, 'twitter:card')).toBe('summary_large_image');
    expect(html).not.toContain('content="old"');
  });

  it('cuts a long verdict at a word, and keeps a short one whole', () => {
    const p = report.players[4];
    const long = `${'The fight at thirty minutes was started without the stun ready, '.repeat(4)}end.`;
    const d = previewMeta(report, { slot: p.slot, lang: 'en', url: 'u', verdict: long }).description;
    expect(d.startsWith('The fight at thirty minutes')).toBe(true);
    expect(d).toMatch(/^[^…]{100,180}… /);
    expect(d).not.toContain('end.');
    expect(previewMeta(report, { slot: p.slot, lang: 'zh', url: 'u', verdict: '短。' }).description.startsWith('短。 ')).toBe(true);
    // No seat, no verdict: the match preview.
    expect(previewMeta(report, { lang: 'en', url: 'u', verdict: 'x' }).description).not.toContain('x ');
  });

  it('builds team and personal share links', () => {
    expect(shareLinks('https://dota2.ai', 9091400302, 4, 'zh')).toEqual({
      team: 'https://dota2.ai/r/9091400302?ref=team&lang=zh',
      self: 'https://dota2.ai/r/9091400302?p=4&ref=share&lang=zh',
    });
    expect(shareLinks('https://dota2.ai', 1, null, 'en').team).toBe('https://dota2.ai/r/1?ref=team');
    // A corrected role travels with the personal link (it changes the review), never with the team link.
    expect(shareLinks('https://dota2.ai', 9091400302, 4, 'en', 2)).toEqual({
      team: 'https://dota2.ai/r/9091400302?ref=team',
      self: 'https://dota2.ai/r/9091400302?p=4&pos=2&ref=share',
    });
  });

  it('accepts the share analytics events and nothing looser', () => {
    expect(validateAnalyticsEvent({ event: 'report_shared', props: { target: 'team', method: 'native', matchId: '9091400302' } }).ok).toBe(true);
    const v = validateAnalyticsEvent({ event: 'review_viewed', props: { matchId: '1', ui: 'coach', ref: 'team', extra: 'x' } });
    expect(v.ok && v.props).toEqual({ matchId: '1', ui: 'coach', ref: 'team' });
    const bad = validateAnalyticsEvent({ event: 'report_shared', props: { target: 'everyone' } });
    expect(bad.ok && bad.props).toEqual({});
  });
});

describe('server-rendered page metadata', () => {
  let server: Server | null = null;
  const logs: string[] = [];
  afterEach(() => { server?.close(); server = null; logs.length = 0; });
  async function start(opts: { match?: () => Promise<object>; html?: string | null; limited?: boolean; timeoutMs?: number; review?: (...a: any[]) => Promise<any> } = {}) {
    const app = express();
    app.use(createAgentRouter({
      service: {} as never,
      getMatchDetail: opts.match ?? (async () => withNames()),
      resolveClientIp: () => '1.2.3.4',
      mapError: () => ({ status: 502, body: { error: 'x' } }),
      log: (m: string) => logs.push(m),
      page: {
        html: () => (opts.html === undefined ? INDEX : opts.html),
        timeoutMs: opts.timeoutMs ?? 1000,
        limiter: { tryConsume: () => ({ ok: !opts.limited, retryAfterSec: 1 }) },
        ...(opts.review ? { review: opts.review } : {}),
      },
    }));
    app.get('*', (_req: unknown, res: { send: (s: string) => void }) => res.send('spa-fallback'));
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server!.once('listening', r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  }

  it('serves only a published study, varies compressed reads and never starts an upstream job', async () => {
    let calls = 0;
    const base = await start({match: async () => {calls++; return withNames()},review:async()=>{calls++;return {}}});
    const path = base + '/api/agent/study/';
    const zh = await fetch(path+'tidehunter?lang=zh',{headers:{'accept-encoding':'gzip'}});
    expect(zh.status).toBe(200);
    expect(zh.headers.get('content-encoding')).toBe('gzip');
    expect(zh.headers.get('vary')).toContain('Accept-Encoding');
    expect(zh.headers.get('cache-control')).toBe('public, max-age=300');
    const data = await zh.json();
    expect(data.names.tidehunter).toBe('潮汐猎人');
    expect(data.reads).toEqual([9184640052,9184611878,9184600146]);
    const en = await fetch(path+'tidehunter',{headers:{'accept-encoding':'identity'}});
    expect(en.headers.get('content-encoding')).toBeNull();
    expect((await en.json()).names.tidehunter).toBe('Tidehunter');
    for (const bad of ['no_such_hero','%2Fetc','__proto__',
      'tidehunter/plays/9184640052?snapshot=wrong','tidehunter/plays/9184640052',
      'tidehunter/plays/1?snapshot='+data.snapshot,'tidehunter/plays/..%2F123?snapshot='+data.snapshot]) {
      const result=await fetch(path+bad);
      expect(result.status).toBe(404);
      expect(await result.json()).toEqual({code:'study_unavailable'});
    }
    expect(calls).toBe(0);
  });

  it('serves the app with this match in the preview', async () => {
    const base = await start();
    const res = await fetch(`${base}/r/9091400302?p=4&lang=zh&ref=team`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    const html = await res.text();
    expect(html).toContain('<div id="root"></div>');
    expect(tag(html, 'og:title')).toContain('#9091400302');
    expect(tag(html, 'og:url')).toBe('https://dota2.ai/r/9091400302?p=4&amp;lang=zh');
    expect(html).not.toContain('SecretName');
    expect(logs).toContain('share-visit ref=team match=9091400302');
  });

  it('preserves canonical ?p=&pos= share url', async () => {
    const base = await start();
    const html = await (await fetch(`${base}/r/9091400302?p=4&pos=1`)).text();
    expect(tag(html, 'og:url')).toBe('https://dota2.ai/r/9091400302?p=4&amp;pos=1');
    expect(tag(html, 'og:description')).toContain('Dire victory 34–75');
  });

  it('a review page link (?hero=) previews that player, led by the verdict of their stored review', async () => {
    const asked: unknown[][] = [];
    const base = await start({ review: async (...a: unknown[]) => { asked.push(a); return { verdict: 'Ravage <late> & "alone" — every fight started a step behind.' }; } });
    const p = buildScoreboard(withNames()).players[4];
    const html = await (await fetch(`${base}/r/9091400302?hero=${p.hero.slug}&plan=push&lang=zh&ref=share`)).text();
    expect(asked).toEqual([[9091400302, p.hero.slug, 'zh', null]]);
    expect(tag(html, 'og:title')).toContain(p.hero.zh);
    expect(tag(html, 'og:description')?.startsWith('Ravage &lt;late&gt; &amp; &quot;alone&quot; — every fight started a step behind.')).toBe(true);
    expect(tag(html, 'og:image')).toBe(p.hero.img);
    // The canonical link keeps what makes the review this one, and drops tracking ref and legacy plan.
    expect(tag(html, 'og:url')).toBe(`https://dota2.ai/r/9091400302?hero=${p.hero.slug}&amp;lang=zh`);
    expect(html).not.toContain('SecretName');
  });

  it('a link with ?model= accepts deepseek-flash and drops removed or unknown models', async () => {
    const asked: unknown[][] = [];
    const base = await start({ review: async (...a: unknown[]) => { asked.push(a); return { verdict: 'Written by DeepSeek.' }; } });
    const p = buildScoreboard(withNames()).players[4];
    const html = await (await fetch(`${base}/r/9091400302?hero=${p.hero.slug}&model=deepseek-flash&ref=share`)).text();
    expect(asked).toEqual([[9091400302, p.hero.slug, 'en', 'deepseek-flash']]);
    expect(tag(html, 'og:description')?.startsWith('Written by DeepSeek.')).toBe(true);
    expect(tag(html, 'og:url')).toBe(`https://dota2.ai/r/9091400302?hero=${p.hero.slug}&amp;model=deepseek-flash`);
    // Anything that is not a model of the list (including removed models like glm-5.3-flash) is dropped.
    asked.length = 0;
    const removed = await (await fetch(`${base}/r/9091400302?hero=${p.hero.slug}&model=glm-5.3-flash&ref=share`)).text();
    expect(asked).toEqual([[9091400302, p.hero.slug, 'en', null]]);
    expect(tag(removed, 'og:url')).toBe(`https://dota2.ai/r/9091400302?hero=${p.hero.slug}`);
    asked.length = 0;
    const odd = await (await fetch(`${base}/r/9091400302?hero=${p.hero.slug}&model=%3Cscript%3E&model=x`)).text();
    expect(asked).toEqual([[9091400302, p.hero.slug, 'en', null]]);
    expect(tag(odd, 'og:url')).toBe(`https://dota2.ai/r/9091400302?hero=${p.hero.slug}`);
  });

  it('a hero whose replay key is not its scoreboard slug (queen_of_pain / queenofpain) is still found, and its review read by the replay key', async () => {
    const asked: unknown[][] = [];
    const qop = () => { const m = withNames(); m.players[4].hero_id = 39; return m; };
    const base = await start({ match: async () => qop(), review: async (...a: unknown[]) => { asked.push(a); return { verdict: 'Blinked in before the stun.' }; } });
    const html = await (await fetch(`${base}/r/9091400302?hero=queen_of_pain`)).text();
    expect(asked).toEqual([[9091400302, 'queen_of_pain', 'en', null]]);
    expect(tag(html, 'og:title')).toContain('Queen of Pain');
    expect(tag(html, 'og:description')?.startsWith('Blinked in before the stun.')).toBe(true);
  });

  it('without a stored review (or with one that fails or is slow) the hero link still previews the player', async () => {
    const p = buildScoreboard(withNames()).players[4];
    for (const review of [async () => null, async () => { throw new Error('gcs'); }, () => new Promise(() => {})]) {
      const base = await start({ review, timeoutMs: 300 });
      const html = await (await fetch(`${base}/r/9091400302?hero=${p.hero.slug}`)).text();
      expect(tag(html, 'og:title')).toContain(p.hero.en);
      expect(tag(html, 'og:description')).toContain('Dire victory 34–75');
      server?.close(); server = null;
    }
  });

  it('a hero not in this game, or not a hero key, previews the match and asks for no review', async () => {
    const asked: unknown[] = [];
    const base = await start({ review: async (...a: unknown[]) => { asked.push(a); return { verdict: 'x' }; } });
    const html = await (await fetch(`${base}/r/9091400302?hero=crystal_maiden_x`)).text();
    expect(tag(html, 'og:title')).toContain('match review');
    expect(tag(html, 'og:description')).not.toContain('x Radiant');
    await fetch(`${base}/r/9091400302?hero=${encodeURIComponent('../../etc')}`);
    expect(asked).toHaveLength(1);
  });

  it('QQ\'s card tags (itemprop) say what Open Graph says, and a link with no picture of its own gets the site card', async () => {
    const base = await start();
    const html = await (await fetch(`${base}/r/9091400302?lang=zh`)).text();
    const item = (k: string) => html.match(new RegExp(`<meta itemprop="${k}" content="([^"]*)"`))?.[1];
    expect(item('name')).toBe(tag(html, 'og:title'));
    expect(item('description')).toBe(tag(html, 'og:description'));
    expect(tag(html, 'og:image')).toBe('https://dota2.ai/og-card.png');
    expect(item('image')).toBe('https://dota2.ai/og-card.png');
    expect(tag(html, 'twitter:card')).toBe('summary_large_image');
    // A player's link keeps the hero's own art.
    const p = buildScoreboard(withNames()).players[4];
    const own = await (await fetch(`${base}/r/9091400302?hero=${p.hero.slug}`)).text();
    expect(own.match(/<meta itemprop="image" content="([^"]*)"/)?.[1]).toBe(p.hero.img);
    // The page's own static tags are replaced, never doubled.
    expect(html.match(/itemprop="name"/g)).toHaveLength(1);
  });

  it('the home page previews in the link\'s language, with the site card', async () => {
    const base = await start({ html: INDEX.replace('</head>', '<meta itemprop="name" content="old" /></head>') });
    const zh = await (await fetch(`${base}/?lang=zh`)).text();
    expect(tag(zh, 'og:title')).toBe(GENERIC.zh.title);
    expect(tag(zh, 'og:url')).toBe('https://dota2.ai/?lang=zh');
    expect(zh.match(/<meta itemprop="name" content="([^"]*)"/g)).toEqual([`<meta itemprop="name" content="${GENERIC.zh.title}"`]);
    expect(zh).toContain('<div id="root"></div>');
    const en = await (await fetch(`${base}/`)).text();
    expect(tag(en, 'og:title')).toBe(GENERIC.en.title);
    expect(tag(en, 'og:image')).toBe('https://dota2.ai/og-card.png');
  });

  it('serves the Chinese community page with its own title and canonical in the initial HTML', async () => {
    const base = await start({ html: readFileSync('index.html', 'utf8') });
    const res = await fetch(`${base}/community?lang=zh`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(html).toContain('<html lang="zh-CN">');
    expect(html).toContain('<title>玩家讨论区 · dota2.ai</title>');
    expect(tag(html, 'description')).toContain('讨论');
    expect(tag(html, 'og:title')).toBe('玩家讨论区 · dota2.ai');
    expect(tag(html, 'og:url')).toBe('https://dota2.ai/community?lang=zh');
    expect(html.match(/<link rel="canonical"[^>]*>/g)).toEqual([
      '<link rel="canonical" href="https://dota2.ai/community?lang=zh" />',
    ]);
    expect(html).toContain('<div id="root"></div>');
    expect(html).not.toContain('noindex');
  });

  it('links all language variants reciprocally without carrying tracking or arbitrary query data', async () => {
    const base = await start({ html: INDEX.replace('</head>', '<link rel="canonical" href="old" /><link rel="alternate" hreflang="en" href="old" /></head>') });
    for (const path of ['/', '/community', '/patch', '/study', '/developers', '/stats']) {
      const en = `https://dota2.ai${path}`;
      const variants = { en, zh: `${en}?lang=zh`, ru: `${en}?lang=ru`, es: `${en}?lang=es` };
      for (const [lang, url] of Object.entries(variants)) {
        const res = await fetch(`${base}${path}?utm_source=private&lang=${lang}&ref=share&internal=1`, {
          headers: { 'X-Forwarded-Host': 'outside.example' },
        });
        const html = await res.text();
        const head = html.split('</head>')[0];
        expect(head, path).not.toMatch(/private|\b(?:utm_source|internal|ref)=|outside\.example|href="old"/);
        expect(tag(head, 'og:url')).toBe(url);
        expect(head.match(/<link rel="canonical" href="([^"]+)"/g)).toEqual([`<link rel="canonical" href="${url}"`]);
        const alternates = [...head.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)];
        expect(alternates).toHaveLength(5);
        expect(Object.fromEntries(alternates.map(([, l, href]) => [l, href]))).toEqual({ ...variants, 'x-default': en });
      }
    }
  });

  it('serves crawler discovery files with exactly the canonical public URLs, never the SPA shell', async () => {
    const base = await start();
    const robots = await fetch(base + '/robots.txt');
    expect(robots.status).toBe(200);
    expect(robots.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await robots.text()).toContain('Sitemap: https://dota2.ai/sitemap.xml');
    const sitemap = await fetch(base + '/sitemap.xml');
    expect(sitemap.status).toBe(200);
    expect(sitemap.headers.get('content-type')).toMatch(/^application\/xml/);
    const xml = await sitemap.text();
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);
    const expected = ['/', '/community', '/patch', '/study', '/developers', '/stats'].flatMap(path =>
      ['', '?lang=zh', '?lang=ru', '?lang=es'].map(search => `https://dota2.ai${path}${search}`));
    expect(urls.sort()).toEqual(expected.sort());
  });

  it('normalizes aliases and invalid languages without declaring unrelated SPA paths as duplicates', async () => {
    const base = await start();
    for (const [path, url] of [
      ['/community', 'https://dota2.ai/community'],
      ['/COMMUNITY/?lang=xx', 'https://dota2.ai/community'],
      ['/community/?lang=es&lang=ru', 'https://dota2.ai/community?lang=es'],
      ['/index.html?lang=ru', 'https://dota2.ai/?lang=ru'],
    ]) {
      expect(await (await fetch(base + path)).text()).toContain(`<link rel="canonical" href="${url}"`);
    }
    for (const path of ['/community/abcd-01234567', '/p/123456', '/unknown']) {
      expect(await (await fetch(base + path)).text()).toBe('spa-fallback');
    }
  });

  it('falls back to the generic preview when the match is slow, missing or rate-limited', async () => {
    for (const opts of [
      { match: () => new Promise<object>((r) => setTimeout(() => r(withNames()), 500)), timeoutMs: 50 },
      { match: async () => { throw Object.assign(new Error('nope'), { status: 404 }); } },
      { limited: true },
    ]) {
      const base = await start(opts);
      const res = await fetch(`${base}/r/9091400302`);
      expect(res.status).toBe(200);
      expect(tag(await res.text(), 'og:title')).toBe(GENERIC.en.title);
      server?.close(); server = null;
    }
  });

  it('serves the generic preview for a bad id and defers to Vite in dev (no built index)', async () => {
    let base = await start();
    expect(tag(await (await fetch(`${base}/r/abc`)).text(), 'og:title')).toBe(GENERIC.en.title);
    server?.close(); server = null;
    base = await start({ html: null });
    expect(await (await fetch(`${base}/r/9091400302`)).text()).toBe('spa-fallback');
    expect(await (await fetch(`${base}/?lang=zh`)).text()).toBe('spa-fallback');
    expect(await (await fetch(`${base}/community?lang=zh`)).text()).toBe('spa-fallback');
  });
});

it('keeps missing data distinct from zero across the scoreboard and shared previews',()=>{
  const raw=fixture();
  delete raw.radiant_score;
  raw.dire_score=0;
  delete raw.radiant_win;
  delete raw.duration;
  delete raw.players[0].deaths;
  delete raw.players[0].xp_per_min;
  raw.players[0].kills=0;
  const partial=buildScoreboard(raw);
  expect(partial.match).toMatchObject({score:[null,0],radiant_win:null,duration:null});
  expect(partial.players[0].kda.slice(0,2)).toEqual([0,null]);
  expect(partial.players[0].xpm).toBeNull();
  for (const lang of ['zh','en','es','ru'] as const) {
    for(const slot of [0,null]) {
      const {title,description}=previewMeta(partial,{url:'https://dota2.ai/',lang,slot});
      expect(title+' '+description).not.toMatch(/0–0|00:00|0:00|null|undefined|胜|负|victory|loss|derrota|поражение/);
    }
  }
  raw.radiant_score=0;
  raw.radiant_win=false;
  expect(previewMeta(buildScoreboard(raw),{url:'https://dota2.ai/'}).title).toContain('Dire victory 0–0');
});

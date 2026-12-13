import { describe, expect, it } from 'vitest';
// @ts-expect-error express has no bundled .d.ts in devDependencies
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDiscussionService,
  createDiscussionsRouter,
  parseCreateReplyBody,
  parseCreateTopicBody,
} from '../../lib/discussions.js';
import { createFileStore, createJsonStore } from '../../lib/agent/stores.js';
import { validateReviewPostRequest } from '../../lib/matchReview/reviewRequestGuard.js';

async function withServer(app: any, fn: (base: string) => Promise<void>) {
  const srv = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

describe('discussion payload validation', () => {
  it('validates topics, normalizes OpenDota/Dotabuff URLs & hero aliases, and strips control chars', () => {
    const ok = parseCreateTopicBody({
      category: 'replay',
      title: '  Should I buy BKB\u0007 before Blink?  ',
      body: 'Minute 22 fight felt impossible.\r\n\r\nWhat should I have done?',
      author: '  InvokerFan ',
      matchId: 'https://www.opendota.com/matches/9091400302',
      hero: '兽王',
      lang: 'zh',
    });
    expect(ok).toEqual({
      ok: true,
      value: {
        category: 'replay',
        title: 'Should I buy BKB before Blink?',
        body: 'Minute 22 fight felt impossible.\n\nWhat should I have done?',
        author: 'InvokerFan',
        matchId: '9091400302',
        hero: 'beastmaster',
        lang: 'zh',
      },
    });
  });

  it('rejects honeypot spam, short/long inputs, invalid match IDs, and unknown heroes', () => {
    expect(parseCreateTopicBody({ title: 'hi there', body: 'valid body text', website: 'https://spam.example' }))
      .toEqual({ ok: false, code: 'spam_rejected' });
    expect(parseCreateTopicBody({ title: 'a', body: 'valid body text' }))
      .toEqual({ ok: false, code: 'title_too_short' });
    expect(parseCreateTopicBody({ title: 'ok title', body: 'abc' }))
      .toEqual({ ok: false, code: 'body_too_short' });
    expect(parseCreateTopicBody({ title: 'ok title', body: 'valid body', matchId: 'not-a-match' }))
      .toEqual({ ok: false, code: 'invalid_match_id' });
    expect(parseCreateTopicBody({ title: 'ok title', body: 'valid body', hero: 'nonexistent_hero_xyz' }))
      .toEqual({ ok: false, code: 'invalid_hero' });
    expect(parseCreateTopicBody({ title: 'ok title', body: 'valid body', category: 'random' }))
      .toEqual({ ok: false, code: 'invalid_category' });

    expect(parseCreateReplyBody({ body: 'a' })).toEqual({ ok: false, code: 'body_too_short' });
    expect(parseCreateReplyBody({ body: 'good reply', website: 'bot' })).toEqual({ ok: false, code: 'spam_rejected' });
    expect(parseCreateReplyBody({ body: 'Nice BKB timing!', lang: 'en' })).toEqual({
      ok: true,
      value: { body: 'Nice BKB timing!', author: null, lang: 'en' },
    });
  });
});

describe('discussion service & Express router (file-store CAS + rate limits)', () => {
  it('validates request IDs and forwards them for all three write endpoints', async () => {
    const app = express();
    app.use(express.json());
    app.use(createDiscussionsRouter({ resolveClientIp: () => '127.0.0.1' }));
    await withServer(app, async (base) => {
      const send = (path: string, body: object) => fetch(base + '/api/discussions' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const payload = { title: 'Retry test', body: 'Original post', requestId: 'abcdabcdabcdabcd' };
      expect((await send('', { ...payload, requestId: 42 })).status).toBe(400);
      const first = await (await send('', payload)).json();
      const second = await (await send('', payload)).json();
      expect(first.topic.id).toBe(second.topic.id);
      const path = '/' + first.topic.id;
      for (let i = 0; i < 2; i++) {
        expect((await send(path + '/replies', payload)).status).toBe(201);
        expect((await send(path + '/like', payload)).status).toBe(200);
      }
      const { topic } = await (await fetch(base + '/api/discussions' + path)).json();
      expect(topic.likes).toBe(1);
      expect(topic.replies).toHaveLength(1);
      expect(JSON.stringify(topic)).not.toContain(payload.requestId);
      expect(topic).not.toHaveProperty('likeOperations');
    });
  });

  it('persists topics, concurrent replies, likes, search, category filters, and enforces rate limits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-disc-'));
    try {
      const store = createJsonStore(createFileStore(dir));
      const service = createDiscussionService({ store, storageKind: 'file' });
      const logs: string[] = [];
      const app = express();
      app.use(express.json());
      app.use(createDiscussionsRouter({
        service,
        resolveClientIp: (req: any) => String(req.headers['x-test-ip'] ?? '127.0.0.1'),
        guard: (req: any) => {
          const g = validateReviewPostRequest(req);
          return g.ok ? { ok: true as const } : { ok: false as const, status: g.status ?? 403, error: g.errorEn ?? 'Forbidden' };
        },
        log: (line: string) => logs.push(line),
      }));

      await withServer(app, async (base) => {
        // Empty initially
        const list0 = await (await fetch(`${base}/api/discussions`)).json();
        expect(list0.total).toBe(0);
        expect(list0.storage).toBe('file');

        // Reject cross-origin POST
        const crossOrigin = await fetch(`${base}/api/discussions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
          body: JSON.stringify({ title: 'bad', body: 'cross origin attempt' }),
        });
        expect(crossOrigin.status).toBe(403);

        // Create two topics
        const created1 = await fetch(`${base}/api/discussions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-ip': '203.0.113.1' },
          body: JSON.stringify({
            category: 'replay',
            title: '9091400302 Tidehunter late Ravage',
            body: 'Held Ravage too long at Roshan pit — looking for feedback.',
            matchId: '9091400302',
            hero: 'tidehunter',
            lang: 'en',
          }),
        });
        expect(created1.status).toBe(201);
        const t1 = (await created1.json()).topic;
        expect(t1.matchId).toBe('9091400302');
        expect(t1.hero).toBe('tidehunter');

        const created2 = await fetch(`${base}/api/discussions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-ip': '203.0.113.2' },
          body: JSON.stringify({
            category: 'tools',
            title: 'DSH plugin tips on macOS',
            body: 'Works super fast with local replay archive enabled.',
            author: 'CoachAlex',
            lang: 'en',
          }),
        });
        expect(created2.status).toBe(201);
        const t2 = (await created2.json()).topic;

        // Add concurrent replies to topic 1 (verifies CAS retry safety)
        const [r1, r2] = await Promise.all([
          fetch(`${base}/api/discussions/${t1.id}/replies`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-ip': '203.0.113.3' },
            body: JSON.stringify({ body: 'Blink + Ravage as soon as BKB expires.', author: 'P4', lang: 'en' }),
          }),
          fetch(`${base}/api/discussions/${t1.id}/replies`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-ip': '203.0.113.4' },
            body: JSON.stringify({ body: 'Also smoke earlier before pit spawn.', lang: 'en' }),
          }),
        ]);
        expect(r1.status).toBe(201);
        expect(r2.status).toBe(201);

        // Like topic 1 twice
        const like1 = await (await fetch(`${base}/api/discussions/${t1.id}/like`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-ip': '203.0.113.5' },
          body: '{}',
        })).json();
        expect(like1.likes).toBe(1);

        // Fetch topic detail
        const detail = await (await fetch(`${base}/api/discussions/${t1.id}`)).json();
        expect(detail.topic.replies).toHaveLength(2);
        expect(detail.topic.likes).toBe(1);

        // Filter by category, search by matchId, and sort by popular
        const onlyTools = await (await fetch(`${base}/api/discussions?category=tools`)).json();
        expect(onlyTools.items).toHaveLength(1);
        expect(onlyTools.items[0].id).toBe(t2.id);
        expect(onlyTools.counts).toEqual({ all: 2, replay: 1, strategy: 0, feedback: 0, tools: 1 });

        const searchMatch = await (await fetch(`${base}/api/discussions?q=9091400302`)).json();
        expect(searchMatch.items).toHaveLength(1);
        expect(searchMatch.items[0].id).toBe(t1.id);

        const popular = await (await fetch(`${base}/api/discussions?sort=popular`)).json();
        expect(popular.items[0].id).toBe(t1.id);

        // Rate limit: 6th post from same IP within 10 min returns 429
        for (let i = 0; i < 4; i += 1) {
          const ok = await fetch(`${base}/api/discussions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-ip': '203.0.113.1' },
            body: JSON.stringify({ category: 'strategy', title: `Post #${i}`, body: 'Enough body text here.' }),
          });
          expect(ok.status).toBe(201);
        }
        const limited = await fetch(`${base}/api/discussions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-ip': '203.0.113.1' },
          body: JSON.stringify({ category: 'strategy', title: 'One too many', body: 'Rate limited body.' }),
        });
        expect(limited.status).toBe(429);

        // Privacy audit: structured logs never contain any client IP
        expect(logs.join('\n')).not.toContain('203.0.113.');
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prevents slower out-of-order index updates from overwriting newer replyCount or likes', async () => {
    const raw = new Map<string, { value: any; gen: number }>();
    let seq = 0;
    let delayFirstIndexPut = true;
    let releaseDelayedIndexPut: () => void = () => {};
    const store = {
      async get(key: string) {
        const e = raw.get(key);
        return e ? structuredClone(e.value) : null;
      },
      async put(key: string, value: any) {
        seq += 1;
        raw.set(key, { value: structuredClone(value), gen: seq });
      },
      async getWithMeta(key: string) {
        const e = raw.get(key);
        if (!e) return { exists: false, value: null, generation: '0' };
        return { exists: true, value: structuredClone(e.value), generation: String(e.gen) };
      },
      async putIfMatch(key: string, value: any, expectedGeneration: string) {
        // Delay the very first index update after topic creation (reply #1's index write) so reply #2 finishes first.
        if (key === 'index.json' && delayFirstIndexPut && value?.topics?.[0]?.replyCount === 1) {
          delayFirstIndexPut = false;
          await new Promise<void>((r) => { releaseDelayedIndexPut = r; });
        }
        const e = raw.get(key);
        const cur = e ? String(e.gen) : '0';
        if (String(expectedGeneration) !== cur) return { ok: false, conflict: true };
        seq += 1;
        raw.set(key, { value: structuredClone(value), gen: seq });
        return { ok: true, generation: String(seq) };
      },
    };
    const svc = createDiscussionService({ store, storageKind: 'file' });
    const topic = await svc.createTopic({ category: 'strategy', title: 'Concurrency test', body: 'Testing index order', lang: 'en' });

    const p1 = svc.addReply(topic.id, { body: 'First reply', lang: 'en' });
    await new Promise((r) => setTimeout(r, 10));
    const p2 = svc.addReply(topic.id, { body: 'Second reply', lang: 'en' });
    await p2;
    releaseDelayedIndexPut();
    await p1;

    const listed = await svc.listTopics();
    expect(listed.items[0].replyCount).toBe(2);
    const full = await svc.getTopic(topic.id);
    expect(full?.replies).toHaveLength(2);
  });

  it('retries read-side 412 generation conflicts from getWithMeta instead of failing with 503', async () => {
    const raw = new Map<string, { value: any; gen: number }>();
    let seq = 0;
    let readConflictsRemaining = 2;
    const store = {
      async get(key: string) {
        const e = raw.get(key);
        return e ? structuredClone(e.value) : null;
      },
      async put(key: string, value: any) {
        seq += 1;
        raw.set(key, { value: structuredClone(value), gen: seq });
      },
      async getWithMeta(key: string) {
        if (key === 'index.json' && readConflictsRemaining > 0) {
          readConflictsRemaining -= 1;
          throw Object.assign(new Error('Precondition Failed'), { code: 412 });
        }
        const e = raw.get(key);
        if (!e) return { exists: false, value: null, generation: '0' };
        return { exists: true, value: structuredClone(e.value), generation: String(e.gen) };
      },
      async putIfMatch(key: string, value: any, expectedGeneration: string) {
        const e = raw.get(key);
        const cur = e ? String(e.gen) : '0';
        if (String(expectedGeneration) !== cur) return { ok: false, conflict: true };
        seq += 1;
        raw.set(key, { value: structuredClone(value), gen: seq });
        return { ok: true, generation: String(seq) };
      },
    };
    const svc = createDiscussionService({ store, storageKind: 'gcs' });
    const topic = await svc.createTopic({ category: 'feedback', title: 'Read 412 retry test', body: 'Should succeed after 412 read retries.', lang: 'en' });
    expect(readConflictsRemaining).toBe(0);
    const listed = await svc.listTopics();
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0].id).toBe(topic.id);
  });
});

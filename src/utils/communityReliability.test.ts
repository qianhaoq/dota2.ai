import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBucketStore, createFileStore, createJsonStore } from '../../lib/agent/stores.js';
import { createDiscussionService } from '../../lib/discussions.js';
import { createUsageStatsService } from '../../lib/usageStats.js';

const dirs: string[] = [];
function files() {
  const dir = mkdtempSync(join(tmpdir(), 'community-reliability-'));
  dirs.push(dir);
  return createFileStore(dir);
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const post = { title: 'My question', category: 'strategy', body: 'What happened?', lang: 'en' };
const requestId = 'c3857945-efb0-4253-a267-c51be85e149b';

describe('discussion recovery', () => {
  it('lets a burst of identical submissions complete without rewriting an up-to-date index', async () => {
    const store = createJsonStore(files());
    let writes = 0;
    const board = createDiscussionService({ store: {
      ...store,
      async putIfMatch(key: string, value: unknown, generation: string) {
        const result = await store.putIfMatch!(key, value, generation);
        if (key === 'index.json' && result.ok) writes++;
        return result;
      },
    } });
    const burst = <T>(run: () => Promise<T>) => Promise.all(Array.from({ length: 12 }, run));
    const topics = await burst(() => board.createTopic(post, requestId));
    const id = topics[0].id;
    expect(new Set(topics.map((topic) => topic.id)).size).toBe(1);
    await burst(() => board.addReply(id, { body: 'Once', lang: 'en' }, requestId));
    await burst(() => board.likeTopic(id, requestId));
    expect(writes).toBe(3);
    expect((await board.listTopics()).items).toMatchObject([{ likes: 1, replyCount: 1 }]);
  });

  it('preserves corrupt index bytes and reconciles both primary documents after restoring the backup', async () => {
    const blobs = files();
    const board = createDiscussionService({ store: createJsonStore(blobs) });
    await board.createTopic(post);
    const backup = await blobs.get('index.json');
    const truncated = Buffer.from('{"topics":[');
    await blobs.put('index.json', truncated);
    await expect(board.createTopic({ ...post, title: 'Second' }, requestId)).rejects.toThrow();
    expect(await blobs.get('index.json')).toEqual(truncated);
    await expect(board.listTopics()).rejects.toThrow();
    await blobs.put('index.json', backup!);
    expect(await board.reconcileIndex()).toBe(2);
    expect((await board.listTopics()).total).toBe(2);
  });

  it('retries after each failed index write, including concurrent retries on another instance', async () => {
    const store = createJsonStore(files());
    const broken = createDiscussionService({ store: {
      ...store,
      async putIfMatch(key: string, value: unknown, generation: string) {
        if (key === 'index.json') throw new Error('index unavailable');
        return store.putIfMatch!(key, value, generation);
      },
    } });
    const board = createDiscussionService({ store });
    await expect(broken.createTopic(post, requestId)).rejects.toThrow('index unavailable');
    const { id } = await board.createTopic(post, requestId);
    expect(await store.list!('topic-')).toHaveLength(1);
    const reply = { body: 'A reply', lang: 'en' };
    await expect(broken.addReply(id, reply, requestId)).rejects.toThrow('index unavailable');
    const results = await Promise.all([board.addReply(id, reply, requestId), board.addReply(id, reply, requestId)]);
    expect(results[0]).toEqual(results[1]);
    await expect(broken.likeTopic(id, requestId)).rejects.toThrow('index unavailable');
    expect(await board.likeTopic(id, requestId)).toEqual({ ok: true, likes: 1 });
    const topic = await board.getTopic(id);
    expect(topic?.replies).toHaveLength(1);
    expect(topic).not.toHaveProperty('likeOperations');
    expect((await board.listTopics()).items[0]).toMatchObject({ likes: 1, replyCount: 1 });
    await board.addReply(id, reply, requestId + '2');
    expect((await board.getTopic(id))?.replies).toHaveLength(2);
  });
});

describe('stats recovery', () => {
  it('retains new events through corrupt daily JSON and applies them once after restoration', async () => {
    const blobs = files();
    const stats = createUsageStatsService({ store: createJsonStore(blobs), now: () => Date.UTC(2026, 11, 1) });
    const key = 'day-2026-12-01.json';
    stats.recordUsage({ action: 'reviews' });
    await stats.flush();
    const backup = await blobs.get(key);
    await blobs.put(key, Buffer.from('{'));
    stats.recordUsage({ action: 'reviews' });
    await stats.flush();
    expect(await blobs.get(key)).toEqual(Buffer.from('{'));
    await expect(stats.getStats(7)).rejects.toThrow();
    await blobs.put(key, backup!);
    await stats.flush();
    expect((await stats.getStats(7)).summary.window_reviews).toBe(2);
  });

  it('distinguishes GCS outages from missing days, and drops the rejected request', async () => {
    let code = 503;
    const store = createJsonStore(createBucketStore({
      file: () => ({ download: async () => { throw Object.assign(new Error('read failed'), { code }); } }),
    }));
    const stats = createUsageStatsService({ store });
    await expect(stats.getStats(7)).rejects.toThrow('read failed');
    code = 404;
    expect((await stats.getStats(7)).summary.window_uses).toBe(0);
  });

  it('shares one bounded 90-day read across five concurrent callers', async () => {
    let active = 0;
    let peak = 0;
    const keys: string[] = [];
    const store = {
      async get(key: string) {
        keys.push(key);
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        return null;
      },
      async put() {},
    };
    const stats = createUsageStatsService({ store });
    const results = await Promise.all(Array.from({ length: 5 }, () => stats.getStats(90)));
    expect(keys).toHaveLength(90);
    expect(new Set(keys).size).toBe(90);
    expect(peak).toBeLessThanOrEqual(8);
    expect(results.every((r) => r.daily.length === 90)).toBe(true);
  });

  it('reuses historical days across windows and invalidates just the dates written locally', async () => {
    let now = Date.UTC(2026, 11, 10);
    const store = createJsonStore(files());
    const keys: string[] = [];
    const stats = createUsageStatsService({ now: () => now, store: {
      ...store,
      async readStrict(key: string) {
        keys.push(key);
        return store.readStrict(key);
      },
    } });
    await stats.getStats(30);
    expect(keys.splice(0)).toHaveLength(30);
    await stats.getStats(7);
    expect(keys.splice(0)).toEqual(['day-2026-12-10.json']);
    stats.recordUsage({ action: 'reviews', ts: now - 86_400_000 });
    await stats.flush();
    expect((await stats.getStats(7)).summary.window_reviews).toBe(1);
    expect(keys.splice(0)).toEqual(['day-2026-12-09.json', 'day-2026-12-10.json']);
    now += 31_000;
    await stats.getStats(7);
    expect(keys).toHaveLength(7);
  });
});

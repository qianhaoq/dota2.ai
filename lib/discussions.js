/**
 * In-site anonymous community discussion board (`/api/discussions`).
 *
 * Endpoints:
 *   GET  /api/discussions              list topics (filter by category/search, sort by latest/newest/popular)
 *   GET  /api/discussions/:id          fetch a topic with all chronological replies
 *   POST /api/discussions              create a new topic (optional matchId & hero link)
 *   POST /api/discussions/:id/replies  add a reply to an existing topic
 *   POST /api/discussions/:id/like     upvote a topic
 *
 * Persistence:
 *   Backed by the same GCS / file JSON store interface (`createJsonStore` over `discussions/`
 *   in `AGENT_BUCKET` or `AGENT_REVIEW_DIR/discussions`), with CAS optimistic concurrency
 *   (`getWithMeta` + `putIfMatch`) so concurrent replies across Cloud Run instances never
 *   clobber each other. Falls back to an in-memory store when unconfigured.
 *
 * Privacy (ADR-003):
 *   Anonymous posting only — zero account PII. Client IP is used strictly as an in-memory
 *   rate-limiting key (never persisted or logged).
 */
import express from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { asyncHandler } from './asyncHandler.js';
import { normalizeUiLang } from './aiLanguage.js';
import { createSlots } from './agent/slots.js';
import { createSlidingWindowLimiter } from './rateLimiter.js';
import { rateLimitKey } from './rateLimitKey.js';
import { normalizeMatchId } from '../packages/review-engine/src/parseMatchId.js';
import { heroByInput } from '../packages/review-engine/src/staticHeroes.js';

export const DISCUSSION_SCHEMA = 'dota2.ai/discussion@1';
export const DISCUSSION_LIST_SCHEMA = 'dota2.ai/discussions-list@1';
export const DISCUSSION_CATEGORIES = Object.freeze(['replay', 'strategy', 'feedback', 'tools']);
export const DISCUSSION_SORTS = Object.freeze(['latest', 'newest', 'popular']);

export const DISCUSSION_LIMITS = Object.freeze({
  minTitle: 2,
  maxTitle: 120,
  minBody: 4,
  maxBody: 3000,
  minReply: 2,
  maxReply: 1500,
  maxAuthor: 32,
  maxRepliesPerTopic: 200,
  maxIndexTopics: 500,
  excerptChars: 180,
});

const TOPIC_ID_RE = /^[a-z0-9]{4,16}-[a-f0-9]{8}$/;
const INDEX_KEY = 'index.json';
const topicKey = (id) => `topic-${id}.json`;

// Scope a retry to the same operation and normalized payload. Never store client identifiers.
function operationId(requestId, scope, input) {
  if (!requestId) return null;
  const hash = createHash('sha256').update(JSON.stringify([requestId, scope, input])).digest('hex');
  return hash.slice(0, 16) + '-' + hash.slice(16, 24);
}

function publicTopic({ likeOperations, ...topic }) {
  return topic;
}

function indexTopics(doc) {
  if (doc == null) return [];
  if (doc.schema !== DISCUSSION_LIST_SCHEMA || !Array.isArray(doc.topics)) throw new Error('invalid_index');
  return doc.topics;
}

/** Strip unsafe C0/DEL control characters while keeping normal whitespace/newlines. */
function cleanText(raw, { multiline = false } = {}) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/\r\n?/g, '\n');
  if (multiline) {
    // Strip C0 control chars except \n (0x0A) and \t (0x09), plus DEL (0x7F).
    // eslint-disable-next-line no-control-regex
    text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    // Collapse excessive blank lines so posts stay readable.
    text = text.replace(/\n{4,}/g, '\n\n\n');
  } else {
    // eslint-disable-next-line no-control-regex
    text = text.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ');
  }
  return text.trim();
}

function makeExcerpt(body) {
  const single = String(body || '').replace(/\s+/g, ' ').trim();
  if (single.length <= DISCUSSION_LIMITS.excerptChars) return single;
  return `${single.slice(0, DISCUSSION_LIMITS.excerptChars - 1).trimEnd()}…`;
}

/** Validate and normalize a new-topic request payload. */
export function parseCreateTopicBody(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  if (!b) return { ok: false, code: 'invalid_body' };

  // Silent honeypot field: automated spam bots often fill hidden `website` inputs.
  if (typeof b.website === 'string' && b.website.trim().length > 0) {
    return { ok: false, code: 'spam_rejected' };
  }

  const rawMatch = b.matchId == null ? '' : String(b.matchId).trim();
  let matchId = null;
  if (rawMatch) {
    const norm = normalizeMatchId(rawMatch);
    if (!norm) return { ok: false, code: 'invalid_match_id' };
    matchId = norm;
  }

  const rawCat = b.category == null || b.category === ''
    ? (matchId ? 'replay' : 'strategy')
    : b.category;
  if (typeof rawCat !== 'string' || !DISCUSSION_CATEGORIES.includes(rawCat)) {
    return { ok: false, code: 'invalid_category' };
  }

  const title = cleanText(b.title, { multiline: false });
  if (title.length < DISCUSSION_LIMITS.minTitle) return { ok: false, code: 'title_too_short' };
  if (title.length > DISCUSSION_LIMITS.maxTitle) return { ok: false, code: 'title_too_long' };

  const text = cleanText(b.body, { multiline: true });
  if (text.length < DISCUSSION_LIMITS.minBody) return { ok: false, code: 'body_too_short' };
  if (text.length > DISCUSSION_LIMITS.maxBody) return { ok: false, code: 'body_too_long' };

  const rawAuthor = b.author == null ? '' : typeof b.author === 'string' ? cleanText(b.author, { multiline: false }) : null;
  if (rawAuthor === null || rawAuthor.length > DISCUSSION_LIMITS.maxAuthor) {
    return { ok: false, code: 'invalid_author' };
  }

  const rawHero = b.hero == null ? '' : typeof b.hero === 'string' ? b.hero.trim() : null;
  let hero = null;
  if (rawHero === null) return { ok: false, code: 'invalid_hero' };
  if (rawHero) {
    const resolved = heroByInput(rawHero);
    if (!resolved?.internalSlug) return { ok: false, code: 'invalid_hero' };
    hero = resolved.internalSlug;
  }

  return {
    ok: true,
    value: {
      category: rawCat,
      title,
      body: text,
      author: rawAuthor || null,
      matchId,
      hero,
      lang: normalizeUiLang(b.lang),
    },
  };
}

/** Validate and normalize a new-reply request payload. */
export function parseCreateReplyBody(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  if (!b) return { ok: false, code: 'invalid_body' };

  if (typeof b.website === 'string' && b.website.trim().length > 0) {
    return { ok: false, code: 'spam_rejected' };
  }

  const text = cleanText(b.body, { multiline: true });
  if (text.length < DISCUSSION_LIMITS.minReply) return { ok: false, code: 'body_too_short' };
  if (text.length > DISCUSSION_LIMITS.maxReply) return { ok: false, code: 'body_too_long' };

  const rawAuthor = b.author == null ? '' : typeof b.author === 'string' ? cleanText(b.author, { multiline: false }) : null;
  if (rawAuthor === null || rawAuthor.length > DISCUSSION_LIMITS.maxAuthor) {
    return { ok: false, code: 'invalid_author' };
  }

  return {
    ok: true,
    value: {
      body: text,
      author: rawAuthor || null,
      lang: normalizeUiLang(b.lang),
    },
  };
}

/** In-memory CAS JSON store fallback when no GCS bucket or local directory is configured. */
function createMemoryJsonStore() {
  const map = new Map();
  let gen = 0;
  return {
    async get(key) {
      const entry = map.get(key);
      return entry ? structuredClone(entry.value) : null;
    },
    async put(key, value) {
      gen += 1;
      map.set(key, { value: structuredClone(value), generation: String(gen) });
    },
    async getWithMeta(key) {
      const entry = map.get(key);
      if (!entry) return { exists: false, value: null, generation: '0' };
      return { exists: true, value: structuredClone(entry.value), generation: entry.generation };
    },
    async putIfMatch(key, value, expectedGeneration) {
      const entry = map.get(key);
      const currentGen = entry ? entry.generation : '0';
      if (String(expectedGeneration) !== currentGen) return { ok: false, conflict: true };
      gen += 1;
      const nextGen = String(gen);
      map.set(key, { value: structuredClone(value), generation: nextGen });
      return { ok: true, generation: nextGen };
    },
  };
}

function summarizeTopic(topic) {
  return {
    id: topic.id,
    revision: Number.isInteger(topic.revision) && topic.revision > 0 ? topic.revision : 1,
    category: topic.category,
    title: topic.title,
    excerpt: makeExcerpt(topic.body),
    author: topic.author ?? null,
    lang: topic.lang,
    matchId: topic.matchId ?? null,
    hero: topic.hero ?? null,
    createdAt: topic.createdAt,
    updatedAt: topic.updatedAt,
    replyCount: Array.isArray(topic.replies) ? topic.replies.length : (Number(topic.replyCount) || 0),
    likes: Number(topic.likes) || 0,
  };
}

/**
 * Create the discussion storage service.
 *
 * @param {{
 *   store?: { get: Function, put: Function, readStrict?: Function, list?: Function, getWithMeta?: Function, putIfMatch?: Function } | null,
 *   storageKind?: 'gcs' | 'file' | 'memory',
 *   now?: () => number,
 *   idGenerator?: (ts: number) => string,
 * }} [options]
 */
export function createDiscussionService(options = {}) {
  const store = options.store ?? createMemoryJsonStore();
  const storageKind = options.storageKind ?? (options.store ? 'file' : 'memory');
  const now = options.now ?? (() => Date.now());
  const makeId = options.idGenerator ?? ((ts) => `${ts.toString(36)}-${randomBytes(4).toString('hex')}`);
  const hasCas = typeof store.getWithMeta === 'function' && typeof store.putIfMatch === 'function';
  const read = (key) => store.readStrict ? store.readStrict(key) : store.get(key);

  async function mutateJson(key, mutator, { retries = 6 } = {}) {
    if (!hasCas) {
      const cur = await read(key);
      const res = mutator(cur);
      if (res?.abort) return res;
      await store.put(key, res.next);
      return res;
    }
    for (let attempt = 0; attempt < retries; attempt += 1) {
      let cur;
      try {
        cur = await store.getWithMeta(key);
      } catch (err) {
        if (err?.code === 412 && attempt < retries - 1) continue;
        throw err;
      }
      if (cur.exists && cur.value == null) throw new Error('corrupt_document');
      const res = mutator(cur.exists ? cur.value : null);
      if (res?.abort) return res;
      try {
        const put = await store.putIfMatch(key, res.next, cur.generation);
        if (put.ok) return res;
      } catch (err) {
        if (err?.code === 412 && attempt < retries - 1) continue;
        throw err;
      }
    }
    throw Object.assign(new Error('Concurrent write conflict'), { code: 'conflict' });
  }

  async function readIndex() {
    return indexTopics(await read(INDEX_KEY));
  }

  async function upsertIndex(summary) {
    await mutateJson(INDEX_KEY, (cur) => {
      const existingList = indexTopics(cur);
      const prev = existingList.find((t) => t.id === summary.id) ?? null;
      // Never let a slower out-of-order summary overwrite a newer topic revision in index.json.
      if (prev) {
        const prevRev = Number.isInteger(prev.revision) ? prev.revision : 0;
        const nextRev = Number.isInteger(summary.revision) ? summary.revision : 0;
        // Identical retries can all succeed without contending on a new index generation.
        if (prevRev > nextRev || (prevRev === nextRev && JSON.stringify(prev) === JSON.stringify(summary))) {
          return { abort: true, code: 'stale' };
        }
      }
      const mergedSummary = prev
        ? {
            ...summary,
            replyCount: Math.max(Number(prev.replyCount) || 0, Number(summary.replyCount) || 0),
            likes: Math.max(Number(prev.likes) || 0, Number(summary.likes) || 0),
            updatedAt: String(prev.updatedAt || '') > String(summary.updatedAt || '') ? prev.updatedAt : summary.updatedAt,
          }
        : summary;
      const list = existingList.filter((t) => t.id !== summary.id);
      list.unshift(mergedSummary);
      list.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
      return {
        next: {
          schema: DISCUSSION_LIST_SCHEMA,
          updatedAt: new Date(now()).toISOString(),
          topics: list.slice(0, DISCUSSION_LIMITS.maxIndexTopics),
        },
      };
    });
  }

  async function listTopics({ category = 'all', sort = 'latest', q = '', limit = 30, offset = 0 } = {}) {
    const all = await readIndex();
    const counts = { all: all.length, replay: 0, strategy: 0, feedback: 0, tools: 0 };
    for (const item of all) {
      if (DISCUSSION_CATEGORIES.includes(item.category)) counts[item.category] += 1;
    }

    let filtered = all;
    if (category && category !== 'all' && DISCUSSION_CATEGORIES.includes(category)) {
      filtered = filtered.filter((t) => t.category === category);
    }

    const query = String(q ?? '').trim().toLowerCase();
    if (query) {
      filtered = filtered.filter((t) => (
        String(t.title ?? '').toLowerCase().includes(query)
        || String(t.excerpt ?? '').toLowerCase().includes(query)
        || String(t.author ?? '').toLowerCase().includes(query)
        || String(t.matchId ?? '').includes(query)
        || String(t.hero ?? '').toLowerCase().includes(query)
      ));
    }

    const sorted = [...filtered];
    if (sort === 'newest') {
      sorted.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    } else if (sort === 'popular') {
      sorted.sort((a, b) => {
        const scoreB = (Number(b.likes) || 0) * 2 + (Number(b.replyCount) || 0);
        const scoreA = (Number(a.likes) || 0) * 2 + (Number(a.replyCount) || 0);
        if (scoreB !== scoreA) return scoreB - scoreA;
        return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
      });
    } else {
      sorted.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
    }

    const safeLimit = Math.max(1, Math.min(50, Number.isInteger(limit) ? limit : 30));
    const safeOffset = Math.max(0, Number.isInteger(offset) ? offset : 0);

    return {
      schema: DISCUSSION_LIST_SCHEMA,
      storage: storageKind,
      total: sorted.length,
      counts,
      items: sorted.slice(safeOffset, safeOffset + safeLimit),
    };
  }

  async function getTopic(id) {
    if (!TOPIC_ID_RE.test(String(id ?? ''))) return null;
    const topic = await read(topicKey(id));
    if (!topic || topic.schema !== DISCUSSION_SCHEMA) return null;
    return publicTopic(topic);
  }

  async function createTopic(input, requestId = '') {
    const ts = now();
    const iso = new Date(ts).toISOString();
    const id = operationId(requestId, 'topic', input) ?? makeId(ts);
    const topic = {
      schema: DISCUSSION_SCHEMA,
      id,
      revision: 1,
      category: input.category,
      title: input.title,
      body: input.body,
      author: input.author ?? null,
      lang: input.lang,
      matchId: input.matchId ?? null,
      hero: input.hero ?? null,
      createdAt: iso,
      updatedAt: iso,
      likes: 0,
      replies: [],
    };
    const saved = await mutateJson(topicKey(id), (cur) => {
      if (cur == null) return { next: topic };
      if (!requestId || cur.schema !== DISCUSSION_SCHEMA || cur.id !== id) throw new Error('topic_conflict');
      return { abort: true, next: cur };
    });
    await upsertIndex(summarizeTopic(saved.next));
    return publicTopic(saved.next);
  }

  async function addReply(id, input, requestId = '') {
    if (!TOPIC_ID_RE.test(String(id ?? ''))) return { ok: false, code: 'not_found' };
    const ts = now();
    const iso = new Date(ts).toISOString();
    const reply = {
      id: operationId(requestId, 'reply:' + id, input) ?? makeId(ts),
      author: input.author ?? null,
      body: input.body,
      lang: input.lang,
      createdAt: iso,
    };

    const mutated = await mutateJson(topicKey(id), (cur) => {
      if (!cur || cur.schema !== DISCUSSION_SCHEMA) return { abort: true, code: 'not_found' };
      if (!Array.isArray(cur.replies)) throw new Error('invalid_replies');
      const replies = [...cur.replies];
      const prior = requestId && replies.find((r) => r.id === reply.id);
      if (prior) return { abort: true, next: cur, prior };
      if (replies.length >= DISCUSSION_LIMITS.maxRepliesPerTopic) {
        return { abort: true, code: 'topic_full' };
      }
      replies.push(reply);
      return {
        next: {
          ...cur,
          revision: (Number.isInteger(cur.revision) ? cur.revision : 1) + 1,
          updatedAt: iso,
          replies,
        },
      };
    });

    if (mutated?.abort && !mutated.next) return { ok: false, code: mutated.code };
    const updated = mutated.next;
    await upsertIndex(summarizeTopic(updated));
    return {
      ok: true,
      reply: mutated.prior ?? reply,
      replyCount: updated.replies.length,
      updatedAt: updated.updatedAt,
    };
  }

  async function likeTopic(id, requestId = '') {
    if (!TOPIC_ID_RE.test(String(id ?? ''))) return { ok: false, code: 'not_found' };
    const op = operationId(requestId, 'like:' + id, null);
    const mutated = await mutateJson(topicKey(id), (cur) => {
      if (!cur || cur.schema !== DISCUSSION_SCHEMA) return { abort: true, code: 'not_found' };
      const operations = cur.likeOperations ?? [];
      if (op && operations.includes(op)) return { abort: true, next: cur };
      const likes = (Number(cur.likes) || 0) + 1;
      return {
        next: {
          ...cur,
          revision: (Number.isInteger(cur.revision) ? cur.revision : 1) + 1,
          likes,
          ...(op ? { likeOperations: [...operations.slice(-2047), op] } : {}),
        },
      };
    });
    if (mutated?.abort && !mutated.next) return { ok: false, code: mutated.code };
    const updated = mutated.next;
    await upsertIndex(summarizeTopic(updated));
    return { ok: true, likes: updated.likes };
  }

  return {
    storageKind,
    // Explicit maintenance operation. Reconcile from primary documents without deleting
    // entries on a partial listing or overwriting newer concurrent revisions.
    async reconcileIndex() {
      if (!store.list) throw new Error('listing_unavailable');
      const keys = await store.list('topic-');
      let count = 0;
      for (const key of keys) {
        const topic = await getTopic(key.slice(6, -5));
        if (topic && topicKey(topic.id) === key) {
          await upsertIndex(summarizeTopic(topic));
          count++;
        }
      }
      return count;
    },
    listTopics,
    getTopic,
    createTopic,
    addReply,
    likeTopic,
  };
}

/**
 * Express router for `/api/discussions`.
 *
 * @param {{
 *   service?: ReturnType<typeof createDiscussionService>,
 *   store?: { get: Function, put: Function, readStrict?: Function, list?: Function, getWithMeta?: Function, putIfMatch?: Function } | null,
 *   storageKind?: 'gcs' | 'file' | 'memory',
 *   resolveClientIp: (req: object) => string,
 *   guard?: (req: object) => { ok: true } | { ok: false, status: number, error: string },
 *   readLimiter?: { tryConsume: Function },
 *   postLimiter?: { tryConsume: Function },
 *   replyLimiter?: { tryConsume: Function },
 *   likeLimiter?: { tryConsume: Function },
 *   dailyPostMax?: number,
 *   dailyReplyMax?: number,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} deps
 */
export function createDiscussionsRouter(deps) {
  const { resolveClientIp } = deps;
  const service = deps.service ?? createDiscussionService({
    store: deps.store ?? null,
    storageKind: deps.storageKind,
    now: deps.now,
  });
  const log = deps.log ?? (() => {});

  const readLimiter = deps.readLimiter ?? createSlidingWindowLimiter({ limit: 120, globalLimit: 3000, windowMs: 60_000 });
  const postLimiter = deps.postLimiter ?? createSlots({ limit: 5, windowMs: 600_000 });
  const replyLimiter = deps.replyLimiter ?? createSlots({ limit: 15, windowMs: 600_000 });
  const likeLimiter = deps.likeLimiter ?? createSlots({ limit: 30, windowMs: 600_000 });
  const dailyPosts = createSlots({ limit: deps.dailyPostMax ?? 200, windowMs: 86_400_000 });
  const dailyReplies = createSlots({ limit: deps.dailyReplyMax ?? 1000, windowMs: 86_400_000 });

  const router = express.Router();
  router.use('/api/discussions', (req, res, next) => {
    if (req.method === 'POST' && req.body?.requestId !== undefined &&
        (typeof req.body.requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,64}$/.test(req.body.requestId))) {
      return res.status(400).json({ code: 'invalid_request_id', error: 'Invalid request ID' });
    }
    return next();
  });

  router.get('/api/discussions', asyncHandler(async (req, res) => {
    const allowed = readLimiter.tryConsume(rateLimitKey(resolveClientIp(req)));
    if (!allowed.ok) {
      res.set('Retry-After', String(allowed.retryAfterSec ?? 60));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many requests' });
    }
    const rawCat = String(req.query?.category || 'all').trim().toLowerCase();
    const category = rawCat === 'all' || DISCUSSION_CATEGORIES.includes(rawCat) ? rawCat : 'all';
    const rawSort = String(req.query?.sort || 'latest').trim().toLowerCase();
    const sort = DISCUSSION_SORTS.includes(rawSort) ? rawSort : 'latest';
    const q = typeof req.query?.q === 'string' ? req.query.q.slice(0, 80) : '';
    const limit = req.query?.limit != null ? Number(req.query.limit) : 30;
    const offset = req.query?.offset != null ? Number(req.query.offset) : 0;

    const data = await service.listTopics({ category, sort, q, limit, offset });
    res.set('Cache-Control', 'no-store');
    return res.status(200).json(data);
  }));

  router.get('/api/discussions/:id', asyncHandler(async (req, res) => {
    const allowed = readLimiter.tryConsume(rateLimitKey(resolveClientIp(req)));
    if (!allowed.ok) {
      res.set('Retry-After', String(allowed.retryAfterSec ?? 60));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many requests' });
    }
    const topic = await service.getTopic(req.params.id);
    if (!topic) return res.status(404).json({ code: 'not_found', error: 'Discussion topic not found' });
    res.set('Cache-Control', 'no-store');
    return res.status(200).json({ schema: DISCUSSION_SCHEMA, storage: service.storageKind, topic });
  }));

  router.post('/api/discussions', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });

    const parsed = parseCreateTopicBody(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ code: parsed.code, error: 'Invalid discussion topic' });
    }
    if (dailyPosts.full?.('all')) {
      const retryAfterSec = dailyPosts.retryAfterSec?.('all') ?? 3600;
      res.set('Retry-After', String(retryAfterSec));
      return res.status(503).json({ code: 'busy', error: 'Daily post capacity reached; try again later', retryAfterSec });
    }
    const g = postLimiter.tryConsume(rateLimitKey(resolveClientIp(req)));
    if (!g.ok) {
      res.set('Retry-After', String(g.retryAfterSec ?? 60));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many posts; please wait a few minutes', retryAfterSec: g.retryAfterSec });
    }
    dailyPosts.tryConsume('all');

    try {
      const topic = await service.createTopic(parsed.value, req.body.requestId);
      log(JSON.stringify({
        type: 'discussion_created',
        id: topic.id,
        category: topic.category,
        lang: topic.lang,
        ...(topic.matchId ? { matchId: topic.matchId } : {}),
        ...(topic.hero ? { hero: topic.hero } : {}),
        at: topic.createdAt,
      }));
      return res.status(201).json({ status: 'ok', topic });
    } catch {
      return res.status(503).json({ code: 'unavailable', error: 'Could not save topic right now' });
    }
  }));

  router.post('/api/discussions/:id/replies', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });

    const parsed = parseCreateReplyBody(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ code: parsed.code, error: 'Invalid reply' });
    }
    if (dailyReplies.full?.('all')) {
      const retryAfterSec = dailyReplies.retryAfterSec?.('all') ?? 3600;
      res.set('Retry-After', String(retryAfterSec));
      return res.status(503).json({ code: 'busy', error: 'Daily reply capacity reached; try again later', retryAfterSec });
    }
    const g = replyLimiter.tryConsume(rateLimitKey(resolveClientIp(req)));
    if (!g.ok) {
      res.set('Retry-After', String(g.retryAfterSec ?? 60));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many replies; please wait a few minutes', retryAfterSec: g.retryAfterSec });
    }
    dailyReplies.tryConsume('all');

    try {
      const result = await service.addReply(req.params.id, parsed.value, req.body.requestId);
      if (!result.ok) {
        if (result.code === 'not_found') return res.status(404).json({ code: 'not_found', error: 'Discussion topic not found' });
        if (result.code === 'topic_full') return res.status(409).json({ code: 'topic_full', error: 'This topic has reached the reply limit' });
        return res.status(400).json({ code: result.code, error: 'Could not add reply' });
      }
      log(JSON.stringify({
        type: 'discussion_replied',
        topicId: req.params.id,
        replyId: result.reply.id,
        lang: result.reply.lang,
        at: result.reply.createdAt,
      }));
      return res.status(201).json({
        status: 'ok',
        reply: result.reply,
        replyCount: result.replyCount,
        updatedAt: result.updatedAt,
      });
    } catch {
      return res.status(503).json({ code: 'unavailable', error: 'Could not save reply right now' });
    }
  }));

  router.post('/api/discussions/:id/like', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });

    const g = likeLimiter.tryConsume(rateLimitKey(resolveClientIp(req)));
    if (!g.ok) {
      res.set('Retry-After', String(g.retryAfterSec ?? 60));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many likes; please slow down', retryAfterSec: g.retryAfterSec });
    }

    try {
      const result = await service.likeTopic(req.params.id, req.body?.requestId);
      if (!result.ok) return res.status(404).json({ code: 'not_found', error: 'Discussion topic not found' });
      return res.status(200).json({ status: 'ok', likes: result.likes });
    } catch {
      return res.status(503).json({ code: 'unavailable', error: 'Could not update like right now' });
    }
  }));

  return router;
}

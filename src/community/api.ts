import { internalHeaders } from '../services/analytics';
import { runtimeFetch } from '../runtime/dota2aiRuntime';
import type { Lang } from '../coach/ui';

export type DiscussionCategory = 'replay' | 'strategy' | 'feedback' | 'tools';
export type DiscussionSort = 'latest' | 'newest' | 'popular';

export interface DiscussionSummary {
  id: string;
  category: DiscussionCategory;
  title: string;
  excerpt: string;
  author: string | null;
  lang: Lang;
  matchId: string | null;
  hero: string | null;
  createdAt: string;
  updatedAt: string;
  replyCount: number;
  likes: number;
}

export interface DiscussionReply {
  id: string;
  author: string | null;
  body: string;
  lang: Lang;
  createdAt: string;
}

export interface DiscussionTopic {
  schema: string;
  id: string;
  category: DiscussionCategory;
  title: string;
  body: string;
  author: string | null;
  lang: Lang;
  matchId: string | null;
  hero: string | null;
  createdAt: string;
  updatedAt: string;
  likes: number;
  replies: DiscussionReply[];
}

export interface DiscussionListResponse {
  schema: string;
  storage: 'gcs' | 'file' | 'memory';
  total: number;
  counts: {
    all: number;
    replay: number;
    strategy: number;
    feedback: number;
    tools: number;
  };
  items: DiscussionSummary[];
}

export class DiscussionApiError extends Error {
  code: string;
  status: number;
  retryAfterSec?: number;

  constructor(code: string, status: number, message?: string, retryAfterSec?: number) {
    super(message || code);
    this.name = 'DiscussionApiError';
    this.code = code;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

async function readJson<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new DiscussionApiError(
      String(body?.code ?? 'failed'),
      res.status,
      typeof body?.error === 'string' ? body.error : undefined,
      typeof body?.retryAfterSec === 'number' ? body.retryAfterSec : undefined,
    );
  }
  if (!body) throw new DiscussionApiError('invalid_response', res.status);
  return body as T;
}

export async function fetchDiscussions(params: {
  category?: DiscussionCategory | 'all';
  sort?: DiscussionSort;
  q?: string;
  limit?: number;
  offset?: number;
} = {}, signal?: AbortSignal): Promise<DiscussionListResponse> {
  const sp = new URLSearchParams();
  if (params.category && params.category !== 'all') sp.set('category', params.category);
  if (params.sort) sp.set('sort', params.sort);
  if (params.q && params.q.trim()) sp.set('q', params.q.trim());
  if (params.limit != null) sp.set('limit', String(params.limit));
  if (params.offset != null) sp.set('offset', String(params.offset));
  const qs = sp.toString();
  const res = await runtimeFetch(`/api/discussions${qs ? `?${qs}` : ''}`, { signal });
  return readJson<DiscussionListResponse>(res);
}

export async function fetchDiscussionTopic(id: string, signal?: AbortSignal): Promise<{ storage: 'gcs' | 'file' | 'memory'; topic: DiscussionTopic }> {
  const res = await runtimeFetch(`/api/discussions/${encodeURIComponent(id)}`, { signal });
  return readJson<{ storage: 'gcs' | 'file' | 'memory'; topic: DiscussionTopic }>(res);
}

// Keep only random operation IDs in browser storage. The server scopes each ID
// to the normalized payload, so editing a failed submission creates a different operation.
const pendingIds = new Map<string, string>();
async function postDiscussion<T>(path: string, payload: object): Promise<T> {
  const key = 'dota2ai.community.pending.' + path;
  let requestId = pendingIds.get(key);
  let storage: Storage | undefined;
  try {
    storage = path.endsWith('/like') ? window.localStorage : window.sessionStorage;
    requestId ??= storage.getItem(key) ?? undefined;
  } catch { /* in-memory retries still work */ }
  if (!requestId || !/^[a-f0-9]{32}$/.test(requestId)) {
    requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, '0')).join('');
  }
  pendingIds.set(key, requestId);
  try { storage?.setItem(key, requestId); } catch { /* storage disabled */ }
  const res = await runtimeFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders() },
    body: JSON.stringify({ ...payload, requestId }),
  });
  const result = await readJson<T & { status: string }>(res);
  if (result.status !== 'ok') throw new DiscussionApiError('invalid_response', res.status);
  if (pendingIds.get(key) === requestId) pendingIds.delete(key);
  try {
    if (storage?.getItem(key) === requestId) storage.removeItem(key);
  } catch { /* storage disabled */ }
  return result;
}

export async function createDiscussionTopic(payload: {
  category: DiscussionCategory;
  title: string;
  body: string;
  author?: string;
  matchId?: string;
  hero?: string;
  lang: Lang;
  website?: string;
}): Promise<{ status: 'ok'; topic: DiscussionTopic }> {
  return postDiscussion('/api/discussions', payload);
}

export async function createDiscussionReply(topicId: string, payload: {
  body: string;
  author?: string;
  lang: Lang;
  website?: string;
}): Promise<{ status: 'ok'; reply: DiscussionReply; replyCount: number; updatedAt: string }> {
  return postDiscussion(`/api/discussions/${encodeURIComponent(topicId)}/replies`, payload);
}

export async function likeDiscussionTopic(topicId: string): Promise<{ status: 'ok'; likes: number }> {
  return postDiscussion(`/api/discussions/${encodeURIComponent(topicId)}/like`, {});
}

const AUTHOR_KEY = 'dota2ai.community.author';
const LIKED_KEY = 'dota2ai.community.liked';

export function loadSavedAuthor(): string {
  try {
    return window.localStorage.getItem(AUTHOR_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveAuthor(name: string): void {
  try {
    const trimmed = name.trim().slice(0, 32);
    if (trimmed) window.localStorage.setItem(AUTHOR_KEY, trimmed);
    else window.localStorage.removeItem(AUTHOR_KEY);
  } catch { /* ignore storage errors */ }
}

export function loadLikedTopicIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(LIKED_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x) => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

export function markTopicLiked(id: string): Set<string> {
  const next = loadLikedTopicIds();
  next.add(id);
  try {
    window.localStorage.setItem(LIKED_KEY, JSON.stringify([...next].slice(-200)));
  } catch { /* ignore storage errors */ }
  return next;
}

import { readChatStream, type ChatEvents } from './api';
import { byokHeaders } from './byokStore';
import { runtimeFetch } from '../runtime/dota2aiRuntime';
import { anonHeaders, internalHeaders } from '../services/analytics';

/** A DeepSeek key is only attached to an explicit, same-site advisor POST. */
export async function askOnSurface(
  path: '/api/patch/chat' | '/api/pve/chat' | '/api/pve/guide',
  body: object,
  ev: ChatEvents,
  signal?: AbortSignal,
  opts?: { allowByok?: boolean },
): Promise<void> {
  const extra = opts?.allowByok === false ? {} : byokHeaders();
  let res = await runtimeFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders(), ...(Object.keys(extra).length > 0 ? anonHeaders() : {}), ...extra },
    body: JSON.stringify(body),
    signal,
  });
  if (path === '/api/patch/chat' && res.status === 501 && Object.keys(extra).length > 0) {
    const errBody = await res.clone().json().catch(() => ({}));
    if (errBody?.code === 'byok_not_enabled') {
      res = await runtimeFetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...internalHeaders() },
        body: JSON.stringify(body),
        signal,
      });
    }
  }
  return readChatStream(res, ev);
}

// Reads get an independent quota. A missing/invalid delay leaves the
// retry button enabled. Only accept whole seconds from our server.
export async function readDelay(response: Response): Promise<number | undefined> {
  const header = response.headers?.get?.('Retry-After')?.trim();
  if (header && /^\d+$/.test(header)) return Number(header);
  const json = await response.json().catch(() => null);
  const seconds = json?.retryAfterSec ?? json?.retry_in_sec;
  return typeof seconds === 'number' ? seconds : undefined;
}

export function retryDeadline(seconds: unknown): number | null {
  if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds <= 0) return null;
  const until = Date.now() + seconds * 1000;
  return Number.isSafeInteger(until) ? until : null;
}

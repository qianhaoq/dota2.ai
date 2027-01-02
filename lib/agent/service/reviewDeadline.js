/**
 * Bound one stage of a review to its remaining share of the job. Node 20's
 * composite signal keeps weak references to its inputs. A temporary
 * AbortSignal.timeout can be collected before the deadline. Keep the
 * controller reachable from an actual timer until this stage settles.
 *
 * @template T
 * @param {AbortSignal} parent
 * @param {number} ms
 * @param {(signal: AbortSignal) => T | Promise<T>} run
 * @returns {Promise<T>}
 */
export async function withinReviewBudget(parent, ms, run) {
  parent.throwIfAborted();
  if (!Number.isFinite(ms) || ms <= 0) throw new DOMException('The operation timed out.', 'TimeoutError');
  const stage = new AbortController();
  const timer = setTimeout(() => stage.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
  timer.unref?.();
  try {
    return await run(AbortSignal.any([parent, stage.signal]));
  } finally {
    clearTimeout(timer);
  }
}

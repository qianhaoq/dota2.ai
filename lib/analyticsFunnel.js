/**
 * The review page's funnel from /api/events log lines (server.js writes one
 * `{ type: 'analytics', event, props, anonId, ts }` line per event): how many
 * browsers reached each step. Counted by anonId; an event without one cannot
 * be followed and is only counted in `anonymous`. Pure: no IO.
 *
 * Steps, each counted among browsers that opened a match page:
 *   opened     match_opened
 *   requested  review_requested
 *   refused    review_refused (a leak, not a step)
 *   viewed     review_viewed  (any review page that finished loading)
 *   own        review_ready   (the review they asked for, waited out)
 *   asked      chat_asked
 *   returned   return_visit; among those who opened, only one on a later day than their first match page
 *   shared     report_shared  (sent the game to the team, or their own review)
 *   arrived    match_opened with a `ref`: came in by someone's shared link
 *   goalOffered goal_offered (a review showed a goal card)
 *   goalSeen   goal_seen     (that card was on screen)
 *   goal       goal_set       (made a review's goal their next-game goal)
 *   checked    goal_checked   (that goal was judged on a later game: the loop closed)
 *   goalOnly   goal_check_requested (asked to check a goal without a review: not counted as `requested`)
 *   played     moment_played  (replayed a moment on the map: in a review, or while waiting for one)
 *   rated      finding_rated  (said whether a finding was right)
 *   failed     review_failed  (asked, and the page said it could not be had: a leak, not a step)
 *   notifyOn   ready_callback granted  (allowed a notification for when the review is ready)
 *   calledBack ready_callback returned / clicked  (left the tab while it was written, and came back to it)
 *   focusPinned focus_pinned  (pinned a next-game Focus Card from a review)
 *   focusChecked focus_checked (checked a pinned Focus Card on a later match)
 *   activeRecall active_recall_picked (selected a game plan or turning-point fight before running a review)
 *   proItems   pro_items_opened (opened the progressive-disclosure pro items drawer)
 *
 * `ratings`: what was said, counted by event — right / wrong / useless, and how many of them were about the
 * finding the page leads with. A change of mind is a second event; the word itself, one per reader per finding,
 * is kept by /api/agent/:id/feedback (scripts/feedback-report.mjs).
 *
 * `failures`: for each stage (parse, review) and reason, how many browsers were shown it. `outcome`: of the browsers
 * that asked for a review, how many got one they asked for (`own`), were only shown a failure (`failed`), or
 * neither (`neither`: left while it was being made, or refused) — "5 asked, 2 got it" and where the other 3 went (#369).
 *
 * `internal`: events left out, and from how many browsers. A browser that sent one event marked `internal: true`
 * (it was opened with `?internal=1`: the owner's, a session's check) is left out whole, also for what it did
 * before it was marked — five browsers asked for a review in the week of 2026-11-20 and nobody could say how
 * many were ours (#369).
 *
 * `loop`: the plan's north star — of the browsers that set a next-game goal, how many had it checked on a later
 * game within 7 days of setting it (goal_set, then goal_checked by the same browser). A goal set less than 7 days
 * before the last event of the window may still be checked: those are counted apart (`pending`), not as failures.
 *
 * `focusLoop`: Phase 2 Focus Card north star — of the browsers that pinned a Focus Card (`focus_pinned`), how many
 * ran a Focus Check on a later match (`focus_checked`) within 7 days (same `pending` / `not_checked` semantics).
 *
 * `bySource`: for each community a post linked from (`?src=`, the `arrived` event), how many browsers came,
 * opened a match page, got the review they asked for, and shared. A browser counts for the first source it
 * came by in the window.
 */
const STEPS = [
  'opened', 'requested', 'refused', 'viewed', 'own', 'asked', 'returned', 'shared', 'arrived',
  'goalOffered', 'goalSeen', 'goal', 'checked', 'goalOnly', 'played', 'rated', 'failed', 'notifyOn', 'calledBack',
  'focusPinned', 'focusChecked', 'activeRecall', 'proItems',
];
const RATINGS = ['right', 'wrong', 'useless'];
const FOCUS_VERDICTS = ['practiced', 'needs_work', 'not_triggered'];

/** The analytics payload of a log entry: a Cloud Logging entry (jsonPayload) or the line itself. */
const payloadOf = (entry) => {
  const p = entry?.jsonPayload ?? entry;
  return p && p.type === 'analytics' && typeof p.event === 'string' ? p : null;
};

/**
 * @param {Iterable<unknown>} entries
 * @returns {{ browsers: Record<string, number>, ofOpened: Record<string, number>, anonymous: number, events: Record<string, number>, days: string[], bySource: Record<string, { came: number, opened: number, own: number, shared: number }> , ratings: { right: number, wrong: number, useless: number, on_the_first_finding: number }, internal: { events: number, browsers: number } , loop: { set: number, checked_within_7_days: number, pending: number, not_checked: number }, focusLoop: { pinned: number, checked_within_7_days: number, pending: number, not_checked: number }, focusVerdicts: { practiced: number, needs_work: number, not_triggered: number }, activeRecallByKind: { plan: number, fight: number }, failures: { parse: Record<string, number>, review: Record<string, number> }, outcome: { asked: number, own: number, failed: number, neither: number } }}
 */
export function summarizeFunnel(entries) {
  /** @type {Map<string, Set<string>>} */
  const reached = new Map(STEPS.map((s) => [s, new Set()]));
  const failures = { parse: new Map(), review: new Map() };
  const events = {};
  const days = new Set();
  /** Per browser: the first day it opened a match page, and the days it came back. */
  const firstOpen = new Map();
  const returns = new Map();
  let anonymous = 0;
  /** Per browser: when it first set a goal, and every time a goal of its was checked. */
  const goalSetAt = new Map(); const checkedAt = new Map(); let lastTs = null;
  /** Per browser: when it first pinned a Focus Card, and every time a Focus Check completed. */
  const focusPinnedAt = new Map(); const focusCheckedAt = new Map();
  const focusVerdicts = { practiced: 0, needs_work: 0, not_triggered: 0 };
  const activeRecallKind = { plan: new Set(), fight: new Set() };
  const ratings = { right: 0, wrong: 0, useless: 0, on_the_first_finding: 0 };
  /** Per browser: the earliest community source it came by, and when (logs come newest first from gcloud). */
  const sourceOf = new Map();
  // A browser of ours (one event of it says internal: true) is left out whole: also its events from before it was
  // marked. Its events are counted, apart, so the reader of the funnel sees how much was left out.
  const all = [...entries];
  const ourBrowsers = new Set();
  for (const entry of all) { const p = payloadOf(entry); if (p?.internal === true && typeof p.anonId === 'string' && p.anonId) ourBrowsers.add(p.anonId); }
  let internalEvents = 0;
  for (const entry of all) {
    const p = payloadOf(entry);
    if (!p) continue;
    if (p.internal === true || ourBrowsers.has(p.anonId)) { internalEvents += 1; continue; }
    events[p.event] = (events[p.event] ?? 0) + 1;
    if (typeof p.ts === 'string') days.add(p.ts.slice(0, 10));
    // Counted with or without a browser id: a rating or focus verdict is still counted.
    if (p.event === 'finding_rated' && RATINGS.includes(p.props?.rating)) { ratings[p.props.rating] += 1; if (p.props.first === true) ratings.on_the_first_finding += 1; }
    if (p.event === 'focus_checked' && FOCUS_VERDICTS.includes(p.props?.verdict)) { focusVerdicts[p.props.verdict] += 1; }
    if (typeof p.anonId !== 'string' || !p.anonId) { anonymous += 1; continue; }
    const step = {
      match_opened: 'opened',
      review_requested: 'requested',
      review_refused: 'refused',
      review_viewed: 'viewed',
      review_ready: 'own',
      chat_asked: 'asked',
      return_visit: 'returned',
      report_shared: 'shared',
      goal_set: 'goal',
      goal_checked: 'checked',
      goal_check_requested: 'goalOnly',
      goal_offered: 'goalOffered',
      goal_seen: 'goalSeen',
      moment_played: 'played',
      finding_rated: 'rated',
      review_failed: 'failed',
      focus_pinned: 'focusPinned',
      focus_checked: 'focusChecked',
      active_recall_picked: 'activeRecall',
      pro_items_opened: 'proItems',
    }[p.event];
    if (step) reached.get(step).add(p.anonId);
    if (p.event === 'active_recall_picked' && (p.props?.kind === 'plan' || p.props?.kind === 'fight')) {
      activeRecallKind[p.props.kind].add(p.anonId);
    }
    if (p.event === 'review_failed' && (p.props?.stage === 'parse' || p.props?.stage === 'review') && typeof p.props?.reason === 'string') {
      // A Map: the reason is a word the browser sent (validated, but `constructor` is a word too).
      const by = failures[p.props.stage]; if (!by.has(p.props.reason)) by.set(p.props.reason, new Set()); by.get(p.props.reason).add(p.anonId);
    }
    if (p.event === 'match_opened' && (p.props?.ref === 'team' || p.props?.ref === 'share')) reached.get('arrived').add(p.anonId);
    if (p.event === 'ready_callback' && p.props?.kind === 'granted') reached.get('notifyOn').add(p.anonId);
    if (p.event === 'ready_callback' && (p.props?.kind === 'returned' || p.props?.kind === 'clicked')) reached.get('calledBack').add(p.anonId);
    const src = typeof p.props?.src === 'string' && /^[a-z]{1,16}$/.test(p.props.src) ? p.props.src : null;
    // Earliest by time, whatever order the log lines come in; an entry without a time only fills a gap.
    const at = typeof p.ts === 'string' ? p.ts : null;
    const had = sourceOf.get(p.anonId);
    if (src && (!had || (at && (!had.at || at < had.at)))) sourceOf.set(p.anonId, { src, at });
    const day = typeof p.ts === 'string' ? p.ts.slice(0, 10) : null;
    if (day && p.event === 'match_opened' && !(firstOpen.get(p.anonId) <= day)) firstOpen.set(p.anonId, day);
    if (day && p.event === 'return_visit') returns.set(p.anonId, [...(returns.get(p.anonId) ?? []), day]);
    if (typeof p.ts === 'string' && (!lastTs || p.ts > lastTs)) lastTs = p.ts;
    if (typeof p.ts === 'string' && p.event === 'goal_set' && !(goalSetAt.get(p.anonId) <= p.ts)) goalSetAt.set(p.anonId, p.ts);
    if (typeof p.ts === 'string' && p.event === 'goal_checked') checkedAt.set(p.anonId, [...(checkedAt.get(p.anonId) ?? []), p.ts]);
    if (typeof p.ts === 'string' && p.event === 'focus_pinned' && !(focusPinnedAt.get(p.anonId) <= p.ts)) focusPinnedAt.set(p.anonId, p.ts);
    if (typeof p.ts === 'string' && p.event === 'focus_checked') focusCheckedAt.set(p.anonId, [...(focusCheckedAt.get(p.anonId) ?? []), p.ts]);
  }
  const opened = reached.get('opened');
  const browsers = Object.fromEntries(STEPS.map((s) => [s, reached.get(s).size]));
  const ofOpened = Object.fromEntries(STEPS.map((s) => [s, [...reached.get(s)].filter((id) => opened.has(id)).length]));
  // A return the same day as the first match page (or before it) is not coming back after it.
  ofOpened.returned = [...firstOpen].filter(([id, first]) => (returns.get(id) ?? []).some((d) => d > first)).length;
  const bySource = {};
  for (const [id, { src }] of sourceOf) {
    const row = (bySource[src] ??= { came: 0, opened: 0, own: 0, shared: 0 });
    row.came += 1;
    if (opened.has(id)) row.opened += 1;
    if (reached.get('own').has(id)) row.own += 1;
    if (reached.get('shared').has(id)) row.shared += 1;
  }
  const WEEK = 7 * 86_400_000;
  const loop = { set: goalSetAt.size, checked_within_7_days: 0, pending: 0, not_checked: 0 };
  for (const [id, set] of goalSetAt) {
    const t0 = Date.parse(set);
    if ((checkedAt.get(id) ?? []).some((c) => { const t = Date.parse(c); return t >= t0 && t - t0 <= WEEK; })) loop.checked_within_7_days += 1;
    else if (lastTs && Date.parse(lastTs) - t0 < WEEK) loop.pending += 1;
    else loop.not_checked += 1;
  }
  const focusLoop = { pinned: focusPinnedAt.size, checked_within_7_days: 0, pending: 0, not_checked: 0 };
  for (const [id, pinned] of focusPinnedAt) {
    const t0 = Date.parse(pinned);
    if ((focusCheckedAt.get(id) ?? []).some((c) => { const t = Date.parse(c); return t >= t0 && t - t0 <= WEEK; })) focusLoop.checked_within_7_days += 1;
    else if (lastTs && Date.parse(lastTs) - t0 < WEEK) focusLoop.pending += 1;
    else focusLoop.not_checked += 1;
  }
  const activeRecallByKind = { plan: activeRecallKind.plan.size, fight: activeRecallKind.fight.size };
  const asked = [...reached.get('requested')];
  const outcome = { asked: asked.length, own: asked.filter((id) => reached.get('own').has(id)).length, failed: asked.filter((id) => !reached.get('own').has(id) && reached.get('failed').has(id)).length };
  outcome.neither = outcome.asked - outcome.own - outcome.failed;
  const counted = Object.fromEntries(Object.entries(failures).map(([stage, by]) => [stage, Object.fromEntries([...by].map(([r, ids]) => [r, ids.size]).sort((a, b) => b[1] - a[1]))]));
  return {
    browsers, ofOpened, anonymous, events, days: [...days].sort(), bySource, ratings,
    internal: { events: internalEvents, browsers: ourBrowsers.size },
    loop, focusLoop, focusVerdicts, activeRecallByKind,
    failures: counted, outcome,
  };
}

/** Log text as `gcloud logging read --format=json` prints it (one JSON array), or one JSON object per line. */
export function parseLogText(text) {
  const t = String(text ?? '').trim();
  if (!t) return [];
  if (t.startsWith('[')) { try { const a = JSON.parse(t); return Array.isArray(a) ? a : []; } catch { return []; } }
  return t.split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
}

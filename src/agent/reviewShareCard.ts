import type { DeepReview } from './api';

type Lang = 'en' | 'zh' | 'ru';

export type ClockSegment =
  | { kind: 'text'; text: string }
  | { kind: 'clock'; text: string; sec: number };

const COPY = {
  header: {
    en: 'Dota 2 Review · {hero} (#{id})',
    zh: 'Dota 2 复盘战报 · {hero}（#{id}）',
    ru: 'Разбор Dota 2 · {hero} (#{id})',
  },
  verdict: { en: 'Verdict', zh: '核心结论', ru: 'Главный вывод' },
  highlights: { en: 'What went well', zh: '做得好的', ru: 'Что получилось хорошо' },
  findings: { en: 'Key fixes', zh: '核心改进', ru: 'Ключевые ошибки' },
  fix: { en: 'Do instead', zh: '改法', ru: 'Как исправить' },
  focus: { en: 'Next-game focus', zh: '下局练习课题', ru: 'Фокус на следующую игру' },
  link: { en: 'Full review', zh: '完整复盘', ru: 'Полный разбор' },
  win: { en: 'Win', zh: '胜利', ru: 'Победа' },
  loss: { en: 'Loss', zh: '失利', ru: 'Поражение' },
} as const;

const MIN_PREHORN_SEC = -90;
const MAX_MATCH_SEC = 10800; // 180:00 upper sanity bound

// Match either a URL (to keep intact as plain text) or a candidate Dota 2 clock token.
const TOKEN_RE = /https?:\/\/\S+|(-?)(\d{1,3}):([0-5]\d)/g;

const BEFORE_BLOCK_RE = /[A-Za-z0-9_/:]/;
const NEG_PREFIX_BLOCK_RE = /[A-Za-z0-9_/:.-]/;
const AFTER_BLOCK_RE = /[:0-9]/;

/**
 * Split plain coaching prose into text runs and clickable Dota 2 match clock tokens (`m:ss`,
 * plus pre-horn `-0:01`..`-1:30`). Avoids false matches inside URLs, `hh:mm:ss` timestamps,
 * version/ratio prefixes (`v1:05`), range dashes (`0-10:00` → `'0-'` + `10:00`), or decimals (`2:15.5`).
 */
export function splitClockSegments(text: string): ClockSegment[] {
  if (!text) return [];
  const out: ClockSegment[] = [];
  let cursor = 0;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = out[out.length - 1];
    if (prev && prev.kind === 'text') prev.text += chunk;
    else out.push({ kind: 'text', text: chunk });
  };

  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    const end = start + raw.length;

    // Preserve URLs intact so host ports or path segments never split into clocks.
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      pushText(text.slice(cursor, end));
      cursor = end;
      continue;
    }

    let neg = match[1] === '-';
    let tokenStart = start;
    const minStr = match[2];
    const secStr = match[3];
    const minutes = Number(minStr);
    const seconds = Number(secStr);
    const nextChar = text[end] ?? '';
    const nextTwo = text.slice(end, end + 2);

    // Reject if immediately followed by `:`, digit, or decimal `.d` (e.g. 12:34:56 or 2:15.5).
    if (AFTER_BLOCK_RE.test(nextChar) || /^\.\d/.test(nextTwo)) {
      pushText(text.slice(cursor, end));
      cursor = end;
      continue;
    }

    // Leading `-`:
    // - If immediately after a digit (e.g. `0-10:00` or `10:00-15:00`), `-` is a range dash, so keep
    //   the dash as text and parse the positive clock after it.
    // - Otherwise `-` is a minus sign: accept ONLY real pre-horn clocks (-1:30..-0:01) not attached
    //   to an identifier/path; out-of-range negative clocks like `-1:45` or `-0:00` stay plain text.
    if (neg) {
      const prevBeforeDash = start > 0 ? text[start - 1] : '';
      if (prevBeforeDash && /[0-9]/.test(prevBeforeDash)) {
        neg = false;
        tokenStart = start + 1;
      } else {
        const rawNegSec = -(minutes * 60 + seconds);
        if (
          (prevBeforeDash && NEG_PREFIX_BLOCK_RE.test(prevBeforeDash))
          || rawNegSec > -1
          || rawNegSec < MIN_PREHORN_SEC
        ) {
          pushText(text.slice(cursor, end));
          cursor = end;
          continue;
        }
      }
    }

    const prevChar = tokenStart > 0 ? text[tokenStart - 1] : '';
    if (!neg && prevChar && BEFORE_BLOCK_RE.test(prevChar)) {
      pushText(text.slice(cursor, end));
      cursor = end;
      continue;
    }

    const totalSec = neg ? -(minutes * 60 + seconds) : minutes * 60 + seconds;
    if (totalSec < MIN_PREHORN_SEC || totalSec > MAX_MATCH_SEC) {
      pushText(text.slice(cursor, end));
      cursor = end;
      continue;
    }

    if (tokenStart > cursor) pushText(text.slice(cursor, tokenStart));
    out.push({ kind: 'clock', text: text.slice(tokenStart, end), sec: totalSec });
    cursor = end;
  }

  if (cursor < text.length) pushText(text.slice(cursor));
  return out;
}

/**
 * Format a verified `DeepReview` into a clean, paste-ready Markdown/text summary card
 * for Discord / WeChat / QQ / NGA sharing. Uses ONLY fields already present on the verified
 * review (zero invented facts or numbers).
 */
export function formatReviewShareCard(
  review: DeepReview,
  opts: {
    matchId: string;
    lang: Lang;
    url?: string | null;
    heroName?: string | null;
    won?: boolean | null;
    kda?: readonly [number, number, number] | null;
    durationSec?: number | null;
  },
): string {
  const lang: Lang = opts.lang === 'zh' || opts.lang === 'ru' ? opts.lang : 'en';
  const hero = (opts.heroName ?? '').trim() || (review.hero ?? '').trim() || 'Hero';
  const sep = lang === 'zh' ? '：' : ': ';
  const lines: string[] = [];

  const metaBits: string[] = [];
  if (typeof opts.won === 'boolean') metaBits.push(COPY[opts.won ? 'win' : 'loss'][lang]);
  if (Array.isArray(opts.kda) && opts.kda.length >= 3 && opts.kda.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    metaBits.push(`${opts.kda[0]}/${opts.kda[1]}/${opts.kda[2]}`);
  }
  if (typeof opts.durationSec === 'number' && Number.isFinite(opts.durationSec) && opts.durationSec >= 0) {
    const mins = Math.floor(opts.durationSec / 60);
    const secs = Math.floor(opts.durationSec) % 60;
    metaBits.push(`${mins}:${String(secs).padStart(2, '0')}`);
  }

  const baseHeader = COPY.header[lang]
    .replace('{hero}', hero)
    .replace('{id}', String(opts.matchId || review.match_id || ''));
  lines.push(metaBits.length > 0 ? `${baseHeader} · ${metaBits.join(' · ')}` : baseHeader);

  const verdict = typeof review.verdict === 'string' ? review.verdict.trim() : '';
  if (verdict) {
    lines.push('');
    lines.push(`${COPY.verdict[lang]}${sep}${verdict}`);
  }

  const highlights = (Array.isArray(review.highlights) ? review.highlights : [])
    .filter((h) => h && typeof h.title === 'string' && h.title.trim())
    .slice(0, 3);
  if (highlights.length > 0) {
    lines.push('');
    lines.push(`${COPY.highlights[lang]}${sep.trimEnd()}`);
    for (const h of highlights) {
      const detail = typeof h.detail === 'string' ? h.detail.trim() : '';
      lines.push(detail ? `- ${h.title.trim()}${sep}${detail}` : `- ${h.title.trim()}`);
    }
  }

  const findings = (Array.isArray(review.findings) ? review.findings : [])
    .filter((f) => f && typeof f.title === 'string' && f.title.trim())
    .slice(0, 3);
  if (findings.length > 0) {
    lines.push('');
    lines.push(`${COPY.findings[lang]}${sep.trimEnd()}`);
    for (const f of findings) {
      const claim = typeof f.claim === 'string' ? f.claim.trim() : '';
      const fix = typeof f.fix === 'string' ? f.fix.trim() : '';
      lines.push(claim ? `- ${f.title.trim()}${sep}${claim}` : `- ${f.title.trim()}`);
      if (fix) lines.push(`  ${COPY.fix[lang]}${sep}${fix}`);
    }
  }

  const nf = review.next_game_focus;
  if (nf && typeof nf.title === 'string' && nf.title.trim()) {
    const cue = typeof nf.cue === 'string' ? nf.cue.trim() : '';
    const action = typeof nf.action === 'string' ? nf.action.trim() : '';
    const detail = cue && action ? ` (${cue} → ${action})` : '';
    lines.push('');
    lines.push(`${COPY.focus[lang]}${sep}${nf.title.trim()}${detail}`);
  }

  const url = typeof opts.url === 'string' ? opts.url.trim() : '';
  if (url) {
    lines.push('');
    lines.push(`${COPY.link[lang]}${sep}${url}`);
  }

  return lines.join('\n');
}

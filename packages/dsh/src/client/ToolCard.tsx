import React from 'react';
import { normalizeMatchId } from '../../../../packages/review-engine/src/parseMatchId.js';
import { formatUsageSummary, parseReviewRunMeta } from '../../../../src/agent/usageFormat';
import type { ChapterTopic, ReviewRunMeta } from '../../../../src/agent/api';
import { en, ru, zh, type LocaleKey } from './locales';

export function NavIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <rect x="4" y="4" width="56" height="56" rx="13" fill="#0e1219" stroke="#e5ae4e" strokeOpacity="0.45" strokeWidth="2.5" />
      <polygon points="9,55 9,28 36,55" fill="#52c972" fillOpacity="0.22" />
      <polygon points="55,9 28,9 55,36" fill="#e86452" fillOpacity="0.22" />
      <path d="M12 52 L52 12" stroke="#e5ae4e" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="17" cy="47" r="4" fill="#52c972" />
      <circle cx="47" cy="17" r="4" fill="#e86452" />
    </svg>
  );
}

export interface ToolCardProps {
  toolName: string;
  block: any;
  t: (key: LocaleKey) => string;
  openPath: (path: string) => void;
}

interface PreviewHighlight {
  title: string;
  detail: string;
}

interface PreviewChapter {
  topic: ChapterTopic;
  title: string;
}

const CHAPTER_ORDER: Record<ChapterTopic, number> = {
  draft: 0,
  game_plan: 1,
  laning: 2,
  midgame: 3,
  vision_and_macro: 4,
  skills_and_items: 5,
  other: 6,
};

const TOPIC_KEYS: Record<ChapterTopic, LocaleKey> = {
  draft: 'topicDraft',
  game_plan: 'topicGamePlan',
  laning: 'topicLaning',
  midgame: 'topicMidgame',
  vision_and_macro: 'topicVisionAndMacro',
  skills_and_items: 'topicSkillsAndItems',
  other: 'topicOther',
};

const TOOL_TITLES: Record<string, { en: string; zh: string; ru: string }> = {
  dota2ai_replay_review: { en: 'dota2.ai · Replay Review', zh: 'dota2.ai · 录像深度复盘', ru: 'dota2.ai · Разбор реплея' },
  dota2ai_recent_matches: { en: 'dota2.ai · Recent Games', zh: 'dota2.ai · 最近比赛', ru: 'dota2.ai · Недавние матчи' },
  dota2ai_match_scoreboard: { en: 'dota2.ai · Scoreboard', zh: 'dota2.ai · 比赛记分板', ru: 'dota2.ai · Таблица матча' },
  dota2ai_replay_ask: { en: 'dota2.ai · Replay Q&A', zh: 'dota2.ai · 追问教练', ru: 'dota2.ai · Вопрос тренеру' },
  dota2ai_hero_matchup: { en: 'dota2.ai · Hero Matchup', zh: 'dota2.ai · 英雄对位', ru: 'dota2.ai · Матчап героев' },
};

const normHero = (raw: string) => raw.trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');

export const ToolCard: React.FC<ToolCardProps> = ({ toolName, block, t, openPath }) => {
  const openLabel = typeof t === 'function' ? t('open') : '';
  const uiLang: 'en' | 'zh' | 'ru' = typeof openLabel === 'string' && openLabel.includes('打开')
    ? 'zh'
    : typeof openLabel === 'string' && openLabel.includes('Открыть')
      ? 'ru'
      : 'en';
  const fallbackDict = uiLang === 'zh' ? zh : uiLang === 'ru' ? ru : en;
  const tr = (key: LocaleKey): string => {
    const value = typeof t === 'function' ? t(key) : '';
    return typeof value === 'string' && value ? value : fallbackDict[key];
  };
  const head = block?.call ?? block;
  let matchId: string | null = null;
  let hero: string | null = null;
  let account: string | null = null;
  let lang: string = uiLang;

  try {
    const rawArgs = typeof head?.argsRaw === 'string'
      ? JSON.parse(head.argsRaw)
      : (head?.arguments && typeof head.arguments === 'object' ? head.arguments : null);
    if (rawArgs && typeof rawArgs === 'object') {
      const normalizedId = normalizeMatchId(rawArgs.match_id);
      if (normalizedId) {
        matchId = normalizedId;
      }
      if (typeof rawArgs.hero === 'string' && rawArgs.hero.trim()) {
        hero = normHero(rawArgs.hero);
      }
      if (typeof rawArgs.account === 'string' && /^\d{1,10}$/.test(rawArgs.account.trim())) {
        account = rawArgs.account.trim();
      }
      if (rawArgs.lang === 'zh' || rawArgs.lang === 'en' || rawArgs.lang === 'ru') {
        lang = rawArgs.lang;
      }
    }
  } catch {
    // Partial streaming arguments; ignore until complete.
  }

  const content = Array.isArray(block?.content)
    ? block.content
    : Array.isArray(block?.result?.content)
      ? block.result.content
      : [];
  const rawText = content.map((c: any) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('\n');
  let verdict: string | null = null;
  let statusBadge: string | null = null;
  let cachedBadge: string | null = null;
  let cachedTitle: string | null = null;
  let isLocalCache = false;
  let highlights: PreviewHighlight[] = [];
  let chapters: PreviewChapter[] = [];
  let runMeta: ReviewRunMeta | null = null;

  if (rawText) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const parsedId = normalizeMatchId(parsed.match_id);
        if (!matchId && parsedId) {
          matchId = parsedId;
        }
        if (typeof parsed.hero === 'string' && parsed.hero.trim()) {
          hero = normHero(parsed.hero);
        }
        if (parsed.lang === 'zh' || parsed.lang === 'en' || parsed.lang === 'ru') {
          lang = parsed.lang;
        }
        if (typeof parsed.verdict === 'string' && parsed.verdict.trim()) verdict = parsed.verdict.trim();
        else if (
          ['failed', 'replay_unavailable', 'unavailable', 'no_parsed_match'].includes(parsed.status)
          && typeof parsed.message === 'string'
          && parsed.message.trim()
        ) {
          verdict = parsed.message.trim();
        }
        if (parsed.status === 'ready') statusBadge = tr('statusReady');
        else if (parsed.status === 'parsing' || parsed.status === 'reviewing') statusBadge = tr('statusWorking');
        else if (parsed.status === 'pick_hero') statusBadge = tr('statusPick');
        else if (parsed.status === 'failed') statusBadge = tr('statusFailed');
        else if (parsed.status === 'replay_unavailable' || parsed.status === 'unavailable') statusBadge = tr('statusUnavailable');
        else if (parsed.status === 'no_parsed_match') statusBadge = tr('statusNoParsed');

        if (toolName === 'dota2ai_replay_review' && parsed.status === 'ready') {
          if (parsed.cache_scope === 'dsh_local') isLocalCache = true;
          if (parsed.stale_version === true && Number.isInteger(parsed.prompt_version)) {
            cachedBadge = tr('statusCachedVersion').replace('{v}', String(parsed.prompt_version));
            cachedTitle = Number.isInteger(parsed.latest_prompt_version)
              ? tr('statusCachedTitle').replace('{v}', String(parsed.prompt_version)).replace('{latest}', String(parsed.latest_prompt_version))
              : cachedBadge;
          }
          if (Array.isArray(parsed.highlights)) {
            const rawHighlights: unknown[] = parsed.highlights;
            highlights = rawHighlights
              .filter((h): h is Record<string, unknown> => Boolean(h) && typeof h === 'object' && !Array.isArray(h))
              .map((h): PreviewHighlight => ({
                title: typeof h.title === 'string' ? h.title.trim() : '',
                detail: typeof h.detail === 'string' ? h.detail.trim() : '',
              }))
              .filter((h) => Boolean(h.title || h.detail));
          }
          if (Array.isArray(parsed.chapters)) {
            const rawChapters: unknown[] = parsed.chapters;
            chapters = rawChapters
              .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === 'object' && !Array.isArray(c))
              .map((c): PreviewChapter | null => {
                const rawTopic = typeof c.topic === 'string' ? c.topic.trim() : '';
                const title = typeof c.title === 'string' ? c.title.trim() : '';
                const analysis = typeof c.analysis === 'string' ? c.analysis.trim() : '';
                if (!rawTopic && !title && !analysis) return null;
                const topic: ChapterTopic = Object.prototype.hasOwnProperty.call(TOPIC_KEYS, rawTopic)
                  ? (rawTopic as ChapterTopic)
                  : 'other';
                return { topic, title };
              })
              .filter((c): c is PreviewChapter => c !== null)
              .map((chapter, originalIndex) => ({ chapter, originalIndex }))
              .sort((a, b) => {
                const oa = CHAPTER_ORDER[a.chapter.topic] ?? CHAPTER_ORDER.other;
                const ob = CHAPTER_ORDER[b.chapter.topic] ?? CHAPTER_ORDER.other;
                return oa !== ob ? oa - ob : a.originalIndex - b.originalIndex;
              })
              .map(({ chapter }) => chapter);
          }
          runMeta = parseReviewRunMeta(parsed);
        }
      }
    } catch {
      // Plain text error or non-JSON content.
    }
  }

  const targetPath = matchId
    ? `/r/${encodeURIComponent(matchId)}?lang=${lang}${hero && /^[a-z0-9_]+$/.test(hero) ? `&hero=${encodeURIComponent(hero)}` : ''}`
    : account
      ? `/p/${encodeURIComponent(account)}?lang=${lang}`
      : `/?lang=${lang}`;

  const titlePair = TOOL_TITLES[toolName];
  const title = titlePair ? titlePair[uiLang] : toolName;
  const topHighlight = highlights.find((h) => h.title)?.title ?? highlights[0]?.detail ?? '';
  const highlightsBadge = highlights.length === 1
    ? tr('highlightCountOne')
    : tr('highlightCountMany').replace('{n}', String(highlights.length));
  const hasCoachPreview = highlights.length > 0 || chapters.length > 0;
  const formattedUsage = formatUsageSummary(runMeta, uiLang);

  return (
    <div className="dota2ai-tool-card">
      <div className="dota2ai-tool-head">
        <span className="dota2ai-tool-brand">
          <NavIcon size={16} />
          <strong>{title}</strong>
          {matchId && <span className="dota2ai-tool-id">#{matchId}</span>}
          {statusBadge && <span className="dota2ai-tool-badge">{statusBadge}</span>}
          {cachedBadge && <span className="dota2ai-tool-badge is-cached" title={cachedTitle ?? undefined}>{cachedBadge}</span>}
        </span>
        <button type="button" className="dota2ai-tool-open" onClick={() => openPath(targetPath)}>
          {matchId || account ? tr('open') : tr('openHome')} →
        </button>
      </div>
      {verdict && <p className="dota2ai-tool-verdict">{verdict}</p>}
      {hasCoachPreview && (
        <div className="dota2ai-tool-preview">
          {highlights.length > 0 && (
            <div className="dota2ai-tool-highlights">
              <span className="dota2ai-tool-highlight-badge">
                <span className="dota2ai-tool-highlight-dot" aria-hidden="true" />
                {highlightsBadge}
              </span>
              {topHighlight && (
                <span className="dota2ai-tool-highlight-top" title={topHighlight}>
                  {topHighlight}
                </span>
              )}
            </div>
          )}
          {chapters.length > 0 && (
            <div className="dota2ai-tool-chapters" role="list" aria-label={tr('chaptersLabel')}>
              {chapters.map((ch, idx) => {
                const topicLabel = tr(TOPIC_KEYS[ch.topic]);
                const num = String(idx + 1).padStart(2, '0');
                return (
                  <span
                    key={`${ch.topic}-${idx}`}
                    role="listitem"
                    className="dota2ai-tool-chapter"
                    title={ch.title || topicLabel}
                  >
                    <span className="dota2ai-tool-chapter-num" aria-hidden="true">{num}</span>
                    {topicLabel}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}
      {formattedUsage && (
        <div className="dota2ai-tool-usage" aria-label={tr('usageLabel')}>
          <span className="dota2ai-tool-usage-stats">{formattedUsage.summary}</span>
          <span className="dota2ai-tool-usage-source">{formattedUsage.sourceLabel}</span>
        </div>
      )}
      {isLocalCache && <p className="dota2ai-tool-cache-note">{tr('localCacheNote')}</p>}
      {(rawText || head?.argsRaw) && (
        <details className="dota2ai-tool-details">
          <summary>{tr('details')}</summary>
          <pre>{rawText || String(head?.argsRaw ?? '')}</pre>
        </details>
      )}
    </div>
  );
};

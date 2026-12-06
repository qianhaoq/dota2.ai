import React from 'react';
import { normalizeMatchId } from '../../../../packages/review-engine/src/parseMatchId.js';
import { formatUsageSummary, parseReviewRunMeta } from '../../../../src/agent/usageFormat';
import type { ChapterTopic, ReviewRunMeta } from '../../../../src/agent/api';
import { en, es, ru, zh, type LocaleKey } from './locales';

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

type TempoPhase = 'early' | 'mid' | 'late';

interface PreviewTempo {
  phase: TempoPhase;
  actual: string;
}

const TEMPO_PHASE_KEYS: Record<TempoPhase, LocaleKey> = {
  early: 'phaseEarly',
  mid: 'phaseMid',
  late: 'phaseLate',
};

interface WikiPreview {
  entryTitle: string | null;
  wikiPatch: string | null;
  redirectedFrom: string | null;
  totalMatches: number | null;
  totalRows: number | null;
  tablesCount: number | null;
  upstreamEmpty: boolean;
  interactCount: number | null;
  url: string | null;
}

function safeWikiUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' && u.hostname === 'wiki.dota2.com.cn') {
      return u.toString();
    }
  } catch {
    // Ignore malformed external URLs.
  }
  return null;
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

const TOOL_TITLES: Record<string, { en: string; zh: string; ru: string; es: string }> = {
  dota2ai_replay_review: { en: 'dota2.ai · Replay Review', zh: 'dota2.ai · 录像深度复盘', ru: 'dota2.ai · Разбор реплея', es: 'dota2.ai · Análisis de repetición' },
  dota2ai_recent_matches: { en: 'dota2.ai · Recent Games', zh: 'dota2.ai · 最近比赛', ru: 'dota2.ai · Недавние матчи', es: 'dota2.ai · Partidas recientes' },
  dota2ai_match_scoreboard: { en: 'dota2.ai · Scoreboard', zh: 'dota2.ai · 比赛记分板', ru: 'dota2.ai · Таблица матча', es: 'dota2.ai · Marcador' },
  dota2ai_replay_ask: { en: 'dota2.ai · Replay Q&A', zh: 'dota2.ai · 追问教练', ru: 'dota2.ai · Вопрос тренеру', es: 'dota2.ai · Preguntar al entrenador' },
  dota2ai_hero_matchup: { en: 'dota2.ai · Hero Matchup', zh: 'dota2.ai · 英雄对位', ru: 'dota2.ai · Матчап героев', es: 'dota2.ai · Enfrentamiento' },
  dota2ai_wiki_lookup: { en: 'dota2.ai · Dota 2 Wiki', zh: 'dota2.ai · 刀塔百科', ru: 'dota2.ai · Dota 2 Вики', es: 'dota2.ai · Wiki de Dota 2' },
  dota2ai_mechanics_lookup: { en: 'dota2.ai · Mechanics KB', zh: 'dota2.ai · 机制知识库', ru: 'dota2.ai · База механик', es: 'dota2.ai · Base de mecánicas' },
  dota2ai_player_history: { en: 'dota2.ai · Local Match History', zh: 'dota2.ai · 本地历史记录', ru: 'dota2.ai · Локальная история', es: 'dota2.ai · Historial local' },
  dota2ai_player_trends: { en: 'dota2.ai · Player Trends', zh: 'dota2.ai · 跨场习惯趋势', ru: 'dota2.ai · Тренды игрока', es: 'dota2.ai · Tendencias del jugador' },
  dota2ai_patch_advisor: { en: 'dota2.ai · Patch Advisor', zh: 'dota2.ai · 版本顾问', ru: 'dota2.ai · Советник по патчу', es: 'dota2.ai · Asesor de parche' },
};

const normHero = (raw: string) => raw.trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');

export const ToolCard: React.FC<ToolCardProps> = ({ toolName, block, t, openPath }) => {
  const openLabel = typeof t === 'function' ? t('open') : '';
  const uiLang: 'en' | 'zh' | 'ru' | 'es' = typeof openLabel === 'string' && openLabel.includes('打开')
    ? 'zh'
    : typeof openLabel === 'string' && openLabel.includes('Открыть')
      ? 'ru'
      : typeof openLabel === 'string' && openLabel.includes('Abrir')
        ? 'es'
        : 'en';
  const fallbackDict = uiLang === 'zh' ? zh : uiLang === 'ru' ? ru : uiLang === 'es' ? es : en;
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
      if (rawArgs.lang === 'zh' || rawArgs.lang === 'en' || rawArgs.lang === 'ru' || rawArgs.lang === 'es') {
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
  const isWikiTool = toolName === 'dota2ai_wiki_lookup' || toolName === 'dota2ai_mechanics_lookup';
  let verdict: string | null = null;
  let statusBadge: string | null = null;
  let cachedBadge: string | null = null;
  let cachedTitle: string | null = null;
  let isLocalCache = false;
  let highlights: PreviewHighlight[] = [];
  let chapters: PreviewChapter[] = [];
  let tempoRows: PreviewTempo[] = [];
  let runMeta: ReviewRunMeta | null = null;
  let wikiPreview: WikiPreview | null = null;

  if (rawText) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (isWikiTool) {
          const kind = typeof parsed.kind === 'string' ? parsed.kind : '';
          const zhName = typeof parsed.zh === 'string' && parsed.zh.trim() ? parsed.zh.trim() : '';
          const enName = typeof parsed.en === 'string' && parsed.en.trim() ? parsed.en.trim() : '';
          const rawName = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : '';
          let entryTitle: string | null = null;
          if (kind === 'hero_ability') {
            const heroPair = [zhName, enName].filter(Boolean).join(' · ');
            const ab = parsed.ability && typeof parsed.ability === 'object' ? parsed.ability : null;
            const abName = [
              typeof ab?.zh === 'string' ? ab.zh.trim() : '',
              typeof ab?.en === 'string' ? ab.en.trim() : '',
            ].filter(Boolean).join(' / ');
            entryTitle = [heroPair, abName].filter(Boolean).join(' — ') || null;
          } else if (zhName || enName) {
            entryTitle = [zhName, enName].filter(Boolean).join(' · ');
          } else if (kind === 'table' && rawName) {
            entryTitle = `${parsed.id != null ? `#${parsed.id} ` : ''}${rawName}`;
          } else if (rawName) {
            entryTitle = rawName;
          } else if (kind === 'search' && typeof parsed.query === 'string' && parsed.query.trim()) {
            entryTitle = `"${parsed.query.trim()}"`;
          } else if (kind === 'interact') {
            const entities = [
              ...(Array.isArray(parsed.heroes) ? parsed.heroes.filter((x: unknown): x is string => typeof x === 'string' && Boolean(x.trim())) : []),
              ...(Array.isArray(parsed.items) ? parsed.items.filter((x: unknown): x is string => typeof x === 'string' && Boolean(x.trim())) : []),
            ];
            entryTitle = entities.length ? entities.join(', ') : null;
          } else if (kind === 'list' && typeof parsed.scope === 'string' && parsed.scope.trim()) {
            entryTitle = parsed.scope.trim();
          }

          let interactCount: number | null = null;
          if (parsed.interactions && typeof parsed.interactions === 'object' && !Array.isArray(parsed.interactions)) {
            interactCount = Object.values(parsed.interactions).reduce<number>(
              (sum, bucket) => sum + (Array.isArray(bucket) ? bucket.length : 0),
              0,
            );
          }

          wikiPreview = {
            entryTitle,
            wikiPatch: typeof parsed.wiki_patch === 'string' && parsed.wiki_patch.trim() ? parsed.wiki_patch.trim() : null,
            redirectedFrom: typeof parsed.redirected_from === 'string' && parsed.redirected_from.trim() ? parsed.redirected_from.trim() : null,
            totalMatches: typeof parsed.total_matches === 'number' && Number.isFinite(parsed.total_matches) ? parsed.total_matches : null,
            totalRows: typeof parsed.total_rows === 'number' && Number.isFinite(parsed.total_rows) ? parsed.total_rows : null,
            tablesCount: Array.isArray(parsed.tables) && parsed.tables.length > 0 ? parsed.tables.length : null,
            upstreamEmpty: parsed.upstream_empty === true,
            interactCount,
            url: safeWikiUrl(parsed.url),
          };
        } else {
          const parsedId = normalizeMatchId(parsed.match_id);
          if (!matchId && parsedId) {
            matchId = parsedId;
          }
          if (!account && typeof parsed.account_id === 'number' && Number.isInteger(parsed.account_id) && parsed.account_id > 0) {
            account = String(parsed.account_id);
          }
          if (typeof parsed.hero === 'string' && parsed.hero.trim()) {
            hero = normHero(parsed.hero);
          }
          if (parsed.lang === 'zh' || parsed.lang === 'en' || parsed.lang === 'ru' || parsed.lang === 'es') {
            lang = parsed.lang;
          }
          if (toolName === 'dota2ai_player_history') {
            if (typeof parsed.sample_games === 'number' && Number.isFinite(parsed.sample_games)) {
              statusBadge = tr('trendsGames').replace('{n}', String(parsed.sample_games));
            }
          } else if (toolName === 'dota2ai_player_trends') {
            if (typeof parsed.games_parsed === 'number' && Number.isFinite(parsed.games_parsed)) {
              statusBadge = tr('trendsGames').replace('{n}', String(parsed.games_parsed));
            }
          } else if (toolName === 'dota2ai_patch_advisor') {
            if (typeof parsed.answer === 'string' && parsed.answer.trim()) {
              const firstLine = parsed.answer.trim().split(/\r?\n/)[0] ?? '';
              verdict = firstLine.length > 200 ? `${firstLine.slice(0, 199)}…` : firstLine;
            }
          } else if (typeof parsed.verdict === 'string' && parsed.verdict.trim()) verdict = parsed.verdict.trim();
          else if (
            ['failed', 'replay_unavailable', 'unavailable', 'no_parsed_match'].includes(parsed.status)
            && typeof parsed.message === 'string'
            && parsed.message.trim()
          ) {
            verdict = parsed.message.trim();
          }
          if (!statusBadge) {
            if (parsed.status === 'ready') statusBadge = tr('statusReady');
            else if (parsed.status === 'parsing' || parsed.status === 'reviewing') statusBadge = tr('statusWorking');
            else if (parsed.status === 'pick_hero') statusBadge = tr('statusPick');
            else if (parsed.status === 'failed') statusBadge = tr('statusFailed');
            else if (parsed.status === 'replay_unavailable' || parsed.status === 'unavailable') statusBadge = tr('statusUnavailable');
            else if (parsed.status === 'no_parsed_match') statusBadge = tr('statusNoParsed');
          }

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
            const rawTempo: unknown[] = parsed.game_plan && typeof parsed.game_plan === 'object' && Array.isArray(parsed.game_plan.tempo_check)
              ? parsed.game_plan.tempo_check
              : [];
            if (rawTempo.length > 0) {
              tempoRows = rawTempo
                .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object' && !Array.isArray(row))
                .map((row): PreviewTempo | null => {
                  const phase = row.phase === 'early' || row.phase === 'mid' || row.phase === 'late' ? row.phase : null;
                  if (!phase) return null;
                  const actual = typeof row.actual === 'string' ? row.actual.trim() : '';
                  return { phase, actual };
                })
                .filter((row): row is PreviewTempo => row !== null);
            }
            runMeta = parseReviewRunMeta(parsed);
          }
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
  const title = isWikiTool ? tr('wikiTitle') : (titlePair ? titlePair[uiLang] : toolName);
  const topHighlight = highlights.find((h) => h.title)?.title ?? highlights[0]?.detail ?? '';
  const highlightsBadge = highlights.length === 1
    ? tr('highlightCountOne')
    : tr('highlightCountMany').replace('{n}', String(highlights.length));
  const hasCoachPreview = highlights.length > 0 || chapters.length > 0 || tempoRows.length > 0;
  const formattedUsage = formatUsageSummary(runMeta, uiLang);

  const wikiStatPills: string[] = [];
  if (wikiPreview) {
    if (wikiPreview.totalMatches !== null) wikiStatPills.push(tr('wikiMatches').replace('{n}', String(wikiPreview.totalMatches)));
    if (wikiPreview.totalRows !== null) wikiStatPills.push(tr('wikiRows').replace('{n}', String(wikiPreview.totalRows)));
    if (wikiPreview.tablesCount !== null) wikiStatPills.push(tr('wikiTables').replace('{n}', String(wikiPreview.tablesCount)));
    if (wikiPreview.interactCount !== null) wikiStatPills.push(tr('wikiInteractCount').replace('{n}', String(wikiPreview.interactCount)));
    if (wikiPreview.upstreamEmpty) wikiStatPills.push(tr('wikiUpstreamEmpty'));
  }
  const hasWikiPreview = Boolean(wikiPreview && (wikiPreview.entryTitle || wikiStatPills.length > 0));

  return (
    <div className="dota2ai-tool-card">
      <div className="dota2ai-tool-head">
        <span className="dota2ai-tool-brand">
          <NavIcon size={16} />
          <strong>{title}</strong>
          {!isWikiTool && matchId && <span className="dota2ai-tool-id">#{matchId}</span>}
          {wikiPreview?.wikiPatch && <span className="dota2ai-tool-badge is-cached">{tr('wikiPatch').replace('{p}', wikiPreview.wikiPatch)}</span>}
          {wikiPreview?.redirectedFrom && <span className="dota2ai-tool-badge">{tr('wikiRedirected').replace('{from}', wikiPreview.redirectedFrom)}</span>}
          {statusBadge && <span className="dota2ai-tool-badge">{statusBadge}</span>}
          {cachedBadge && <span className="dota2ai-tool-badge is-cached" title={cachedTitle ?? undefined}>{cachedBadge}</span>}
        </span>
        {isWikiTool ? (
          wikiPreview?.url ? (
            <a className="dota2ai-tool-open" href={wikiPreview.url} target="_blank" rel="noreferrer">
              {tr('openWiki')} ↗
            </a>
          ) : null
        ) : (
          <button type="button" className="dota2ai-tool-open" onClick={() => openPath(targetPath)}>
            {matchId || account ? tr('open') : tr('openHome')} →
          </button>
        )}
      </div>
      {verdict && <p className="dota2ai-tool-verdict">{verdict}</p>}
      {hasWikiPreview && wikiPreview && (
        <div className="dota2ai-tool-preview">
          {wikiPreview.entryTitle && (
            <div className="dota2ai-tool-highlights">
              <span className="dota2ai-tool-highlight-top" title={wikiPreview.entryTitle}>
                {wikiPreview.entryTitle}
              </span>
            </div>
          )}
          {wikiStatPills.length > 0 && (
            <div className="dota2ai-tool-chapters">
              {wikiStatPills.map((pill, idx) => (
                <span key={idx} className="dota2ai-tool-chapter">
                  {pill}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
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
          {tempoRows.length > 0 && chapters.length === 0 && (
            <div className="dota2ai-tool-chapters" role="list" aria-label={tr('tempoLabel')}>
              {tempoRows.map((row, idx) => {
                const phaseLabel = tr(TEMPO_PHASE_KEYS[row.phase]);
                const num = String(idx + 1).padStart(2, '0');
                return (
                  <span
                    key={`${row.phase}-${idx}`}
                    role="listitem"
                    className="dota2ai-tool-chapter"
                    title={row.actual || phaseLabel}
                  >
                    <span className="dota2ai-tool-chapter-num" aria-hidden="true">{num}</span>
                    {phaseLabel}
                  </span>
                );
              })}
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
          <pre tabIndex={0}>{rawText || String(head?.argsRaw ?? '')}</pre>
        </details>
      )}
    </div>
  );
};

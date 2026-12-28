import { InkScene } from '../coach/InkScene';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { moveSelection } from '../coach/selectionKeys';
import { Search } from '../coach/Icons';
import { Shell } from '../coach/Shell';
import type { Bi } from '../coach/types';
import { heroMiniIconUrl } from '../agent/dotaAssets';
import { SafeImg, useLang, type Lang } from '../coach/ui';
import { STATIC_HEROES, heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import {
  DiscussionApiError,
  createDiscussionReply,
  createDiscussionTopic,
  fetchDiscussionTopic,
  fetchDiscussions,
  likeDiscussionTopic,
  loadLikedTopicIds,
  loadSavedAuthor,
  markTopicLiked,
  saveAuthor,
  type DiscussionCategory,
  type DiscussionListResponse,
  type DiscussionSort,
  type DiscussionTopic,
} from './api';
import './community.css';

const CATEGORIES: readonly DiscussionCategory[] = ['replay', 'strategy', 'feedback', 'tools'];
const PAGE_SIZE = 40;
const FILTERS = ['all', ...CATEGORIES] as const;
type ListFilters = { category: typeof FILTERS[number]; sort: DiscussionSort; search: string };
const DEFAULT_FILTERS: ListFilters = { category: 'all', sort: 'latest', search: '' };

const ALL_HEROES = Object.values(STATIC_HEROES);

const T = {
  title: {
    en: 'Community Discussions',
    zh: '玩家讨论区',
    ru: 'Обсуждения сообщества',
    es: 'Foro de la comunidad',
  },
  newTopic: { en: 'New topic', zh: '发布新帖', ru: 'Новая тема', es: 'Nuevo tema' },
  closeComposer: { en: 'Cancel', zh: '收起发帖', ru: 'Свернуть', es: 'Cancelar' },
  composerTitle: { en: 'Start a discussion', zh: '发起新讨论', ru: 'Создать обсуждение', es: 'Iniciar una discusión' },
  catAll: { en: 'All', zh: '全部', ru: 'Все', es: 'Todo' },
  cat: {
    replay: { en: 'Match Review', zh: '对局复盘', ru: 'Разбор матча', es: 'Análisis' },
    strategy: { en: 'Strategy & Meta', zh: '打法与版本', ru: 'Тактика и мета', es: 'Estrategia y meta' },
    feedback: { en: 'Feedback & Bugs', zh: '产品建议', ru: 'Отзывы и баги', es: 'Sugerencias' },
    tools: { en: 'DSH · MCP · CLI', zh: '桌面端与工具', ru: 'DSH · MCP · CLI', es: 'DSH · MCP · CLI' },
  } as Record<DiscussionCategory, Bi>,
  sortLatest: { en: 'Active', zh: '最新回复', ru: 'Активные', es: 'Activos' },
  sortNewest: { en: 'Newest', zh: '最新发布', ru: 'Новые', es: 'Recientes' },
  sortPopular: { en: 'Popular', zh: '热门点赞', ru: 'Популярные', es: 'Populares' },
  searchPh: { en: 'Search topics, match ID, hero…', zh: '搜索标题、比赛 ID 或英雄…', ru: 'Поиск тем, ID матча, героя…', es: 'Buscar temas, ID o héroe…' },
  titleLabel: { en: 'Title', zh: '标题', ru: 'Заголовок', es: 'Título' },
  titlePh: {
    en: 'e.g. Match 9091400302 — should I have bought BKB before Blink?',
    zh: '例如：9091400302 局兽王 22 分钟该先 BKB 还是跳刀？',
    ru: 'Напр.: Матч 9091400302 — стоило ли брать BKB до Blink?',
    es: 'Ej.: Partida 9091400302 — ¿debí comprar BKB antes que Blink?',
  },
  bodyLabel: { en: 'Details', zh: '正文内容', ru: 'Текст', es: 'Contenido' },
  bodyPh: {
    en: 'Describe the situation, question, or feedback…',
    zh: '写下你的对局疑问、复盘心得、版本看法或建议…',
    ru: 'Опишите ситуацию, вопрос или отзыв…',
    es: 'Describe la situación, pregunta o comentario…',
  },
  authorLabel: { en: 'Nickname (optional)', zh: '昵称（选填）', ru: 'Никнейм (необязательно)', es: 'Apodo (opcional)' },
  authorPh: { en: 'Anonymous Player', zh: '留空显示为「匿名玩家」', ru: 'Анонимный игрок', es: 'Jugador anónimo' },
  matchLabel: { en: 'Match ID or link (optional)', zh: '关联比赛 ID / 链接（选填）', ru: 'ID или ссылка на матч (необяз.)', es: 'ID o enlace de partida (opc.)' },
  matchPh: { en: 'e.g. 9091400302', zh: '如 9091400302 或 OpenDota 链接', ru: 'Напр. 9091400302', es: 'Ej. 9091400302' },
  heroLabel: { en: 'Hero (optional)', zh: '相关英雄（选填）', ru: 'Герой (необязательно)', es: 'Héroe (opcional)' },
  heroPh: { en: 'e.g. Beastmaster / 兽王', zh: '例如 兽王 / Juggernaut', ru: 'Напр. Beastmaster', es: 'Ej. Beastmaster' },
  privacyNote: {
    en: 'Anonymous posting · No account or IP stored (rate-limited for anti-spam).',
    zh: '匿名发帖 · 不存账号与 IP（仅做基础频率限流）。',
    ru: 'Анонимная публикация · Аккаунт и IP не сохраняются.',
    es: 'Publicación anónima · Sin cuenta ni registro de IP.',
  },
  publish: { en: 'Publish topic', zh: '发布帖子', ru: 'Опубликовать', es: 'Publicar tema' },
  publishing: { en: 'Publishing…', zh: '发布中…', ru: 'Публикация…', es: 'Publicando…' },
  anonymous: { en: 'Anonymous Player', zh: '匿名玩家', ru: 'Анонимный игрок', es: 'Jugador anónimo' },
  repliesCount: { en: '{n} replies', zh: '{n} 条回复', ru: '{n} отв.', es: '{n} resp.' },
  upvoteAria: { en: 'Upvote topic', zh: '点赞', ru: 'Поддержать тему', es: 'Votar tema' },
  loading: { en: 'Loading discussions…', zh: '正在加载讨论…', ru: 'Загружаем обсуждения…', es: 'Cargando discusiones…' },
  retry: { en: 'Try again', zh: '重试', ru: 'Повторить', es: 'Reintentar' },
  reset: { en: 'Clear filters', zh: '清除筛选', ru: 'Сбросить фильтры', es: 'Borrar filtros' },
  sort: { en: 'Order discussions', zh: '讨论排序', ru: 'Сортировка тем', es: 'Orden de los temas' },
  noResults: { en: 'No matching topics', zh: '没有符合条件的讨论', ru: 'Подходящих тем нет', es: 'No se encontraron temas' },
  moreFailed: { en: 'Could not load more topics.', zh: '下一页加载失败。', ru: 'Не удалось загрузить ещё темы.', es: 'No se pudieron cargar más temas.' },
  loadFailed: { en: 'Could not load discussions right now.', zh: '暂时无法加载讨论，请稍后重试。', ru: 'Не удалось загрузить обсуждения.', es: 'No se pudieron cargar las discusiones.' },
  emptyTitle: { en: 'No discussions here yet.', zh: '这里还没有帖子。', ru: 'Здесь пока нет тем.', es: 'Aún no hay temas aquí.' },
  emptySub: {
    en: 'Start the first thread — paste a match ID to ask for advice, share a hero tip, or suggest a feature.',
    zh: '发第一篇帖子吧：贴一个比赛 ID 请大家看复盘，或者聊聊新版本出装与功能建议。',
    ru: 'Создайте первую тему — вставьте ID матча для совета или поделитесь идеей.',
    es: 'Crea el primer hilo: pega un ID de partida para pedir consejo o comparte una idea.',
  },
  backList: { en: '← All discussions', zh: '← 返回讨论区列表', ru: '← Ко всем темам', es: '← Todas las discusiones' },
  matchBannerLabel: { en: 'Linked match', zh: '关联对局', ru: 'Связанный матч', es: 'Partida vinculada' },
  openReview: { en: 'Open replay review →', zh: '查看对局复盘 →', ru: 'Открыть разбор →', es: 'Abrir análisis →' },
  copyLink: { en: 'Copy link', zh: '复制链接', ru: 'Копировать ссылку', es: 'Copiar enlace' },
  copied: { en: 'Copied', zh: '已复制', ru: 'Скопировано', es: 'Copiado' },
  repliesHeading: { en: 'Replies ({n})', zh: '全部回复（{n}）', ru: 'Ответы ({n})', es: 'Respuestas ({n})' },
  noReplies: { en: 'No replies yet — be the first to chime in.', zh: '还没有回复，来说说你的看法吧。', ru: 'Ответов пока нет — напишите первым.', es: 'Sin respuestas aún — sé el primero en comentar.' },
  replyTitle: { en: 'Add a reply', zh: '发表回复', ru: 'Написать ответ', es: 'Añadir una respuesta' },
  replyPh: { en: 'Share your take, timestamp, or item idea…', zh: '写下你的看法、复盘建议或回复内容…', ru: 'Поделитесь мнением или советом…', es: 'Comparte tu opinión o consejo…' },
  sendReply: { en: 'Post reply', zh: '发送回复', ru: 'Отправить', es: 'Publicar respuesta' },
  sendingReply: { en: 'Sending…', zh: '发送中…', ru: 'Отправка…', es: 'Enviando…' },
  notFound: { en: 'This discussion topic could not be found.', zh: '未找到这篇帖子，可能已不存在。', ru: 'Тема не найдена.', es: 'No se encontró este tema.' },
  memoryNote: {
    en: 'Local in-memory storage active (set AGENT_BUCKET or AGENT_REVIEW_DIR for durable persistence).',
    zh: '当前为本地内存存储模式（配置 AGENT_BUCKET 或 AGENT_REVIEW_DIR 后持久化保存）。',
    ru: 'Активно локальное хранение в памяти.',
    es: 'Almacenamiento local en memoria activo.',
  },
  loadMore: { en: 'Load more topics', zh: '加载更多帖子', ru: 'Показать ещё', es: 'Cargar más temas' },
  loadingMore: { en: 'Loading…', zh: '加载中…', ru: 'Загрузка…', es: 'Cargando…' },
  showingCount: { en: 'Showing {shown} of {total}', zh: '已显示 {shown} / {total} 篇', ru: 'Показано {shown} из {total}', es: 'Mostrando {shown} de {total}' },
  errTitleShort: { en: 'Title must be at least 2 characters.', zh: '标题至少需要 2 个字。', ru: 'Заголовок слишком короткий.', es: 'El título debe tener al menos 2 caracteres.' },
  errBodyShort: { en: 'Please write at least 4 characters.', zh: '正文至少需要 4 个字。', ru: 'Напишите хотя бы 4 символа.', es: 'Escribe al menos 4 caracteres.' },
  errReplyShort: { en: 'Reply must be at least 2 characters.', zh: '回复至少需要 2 个字。', ru: 'Ответ слишком короткий.', es: 'La respuesta es demasiado corta.' },
  errMatchId: { en: 'Invalid match ID or match URL.', zh: '比赛 ID 或链接格式不正确。', ru: 'Неверный ID или ссылка на матч.', es: 'ID o enlace de partida no válido.' },
  errHero: { en: 'Hero name not recognized. Try English or Chinese hero name.', zh: '未识别该英雄名称，请尝试标准中/英文英雄名。', ru: 'Герой не распознан.', es: 'Nombre de héroe no reconocido.' },
  errRateLimited: { en: 'Posting too fast — please wait a few minutes.', zh: '操作太频繁了，请几分钟后再试。', ru: 'Слишком часто — попробуйте через пару минут.', es: 'Demasiados envíos — inténtalo en unos minutos.' },
  errTopicFull: { en: 'This topic has reached the maximum number of replies.', zh: '该帖子已达最大回复数上限。', ru: 'Достигнут лимит ответов в теме.', es: 'Este tema alcanzó el límite de respuestas.' },
  errGeneric: { en: 'Could not submit right now. Please try again shortly.', zh: '暂时提交失败，请稍后重试。', ru: 'Не удалось отправить. Попробуйте позже.', es: 'No se pudo enviar ahora mismo.' },
} as const;

function heroDisplay(key: string | null, lang: Lang): string | null {
  if (!key) return null;
  const h = heroByKey(key);
  if (!h) return key.replace(/_/g, ' ');
  return lang === 'zh' ? h.nameZh : h.nameEn;
}

function HeroTag({ hero, label }: { hero: string | null; label: string }) {
  const icon = heroMiniIconUrl(hero);
  return (
    <span className="cm-hero-chip">
      {icon && <SafeImg src={icon} alt="" />}
      {label}
    </span>
  );
}

function formatTime(iso: string, lang: Lang): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return lang === 'zh' ? '刚刚' : lang === 'ru' ? 'только что' : lang === 'es' ? 'ahora' : 'just now';
  if (diffMin < 60) return lang === 'zh' ? `${diffMin} 分钟前` : lang === 'ru' ? `${diffMin} мин назад` : lang === 'es' ? `hace ${diffMin} min` : `${diffMin}m ago`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return lang === 'zh' ? `${diffH} 小时前` : lang === 'ru' ? `${diffH} ч назад` : lang === 'es' ? `hace ${diffH} h` : `${diffH}h ago`;
  const diffD = Math.floor(diffH / 24);
  if (diffD < 30) return lang === 'zh' ? `${diffD} 天前` : lang === 'ru' ? `${diffD} дн назад` : lang === 'es' ? `hace ${diffD} d` : `${diffD}d ago`;
  return iso.slice(0, 10);
}

function mapError(err: unknown, L: (b: Bi) => string): string {
  if (err instanceof DiscussionApiError) {
    if (err.code === 'title_too_short' || err.code === 'title_too_long') return L(T.errTitleShort);
    if (err.code === 'body_too_short' || err.code === 'body_too_long') return L(T.errBodyShort);
    if (err.code === 'invalid_match_id') return L(T.errMatchId);
    if (err.code === 'invalid_hero') return L(T.errHero);
    if (err.code === 'rate_limited' || err.status === 429) return L(T.errRateLimited);
    if (err.code === 'topic_full') return L(T.errTopicFull);
  }
  return L(T.errGeneric);
}

function useUpvote() {
  const [liked, setLiked] = useState<Set<string>>(() => loadLikedTopicIds());
  const [pending, setPending] = useState(new Set<string>());
  const upvote = async (id: string, onSuccess: (likes: number) => void) => {
    if (liked.has(id) || pending.has(id)) return;
    setPending((prev) => new Set(prev).add(id));
    try {
      const res = await likeDiscussionTopic(id);
      onSuccess(res.likes);
      setLiked(markTopicLiked(id));
    } catch { /* allow retry */ }
    finally {
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };
  return { liked, pending, upvote };
}

const ThreadDetail: React.FC<{ topicId: string }> = ({ topicId }) => {
  const { lang, L } = useLang();
  const [topic, setTopic] = useState<DiscussionTopic | null>(null);
  const [storage, setStorage] = useState<'gcs' | 'file' | 'memory' | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { liked, pending, upvote } = useUpvote();
  const [copied, setCopied] = useState(false);

  const [author, setAuthor] = useState(() => loadSavedAuthor());
  const [replyBody, setReplyBody] = useState('');
  const [website, setWebsite] = useState('');
  const [sending, setSending] = useState(false);
  const [replyErr, setReplyErr] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setNotFound(false);
    setLoadErr(false);
    fetchDiscussionTopic(topicId, ac.signal)
      .then((res) => {
        if (ac.signal.aborted) return;
        setTopic(res.topic);
        setStorage(res.storage);
      })
      .catch((err) => {
        if (ac.signal.aborted) return;
        if (err instanceof DiscussionApiError && err.status === 404) setNotFound(true);
        else setLoadErr(true);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [topicId, attempt]);

  const handleLike = async () => {
    if (topic) await upvote(topic.id, (likes) => {
      setTopic((prev) => prev ? { ...prev, likes } : prev);
    });
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* clipboard unavailable */ }
  };

  const handleReplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topic || sending) return;
    const trimmed = replyBody.trim();
    if (trimmed.length < 2) {
      setReplyErr(L(T.errReplyShort));
      return;
    }
    setSending(true);
    setReplyErr(null);
    try {
      saveAuthor(author);
      const res = await createDiscussionReply(topic.id, {
        body: trimmed,
        ...(author.trim() ? { author: author.trim() } : {}),
        lang,
        ...(website ? { website } : {}),
      });
      setTopic((prev) => (prev ? {
        ...prev,
        updatedAt: res.updatedAt,
        replies: prev.replies.some((r) => r.id === res.reply.id) ? prev.replies : [...prev.replies, res.reply],
      } : prev));
      setReplyBody('');
    } catch (err) {
      setReplyErr(mapError(err, L));
    } finally {
      setSending(false);
    }
  };

  const heroLabel = topic ? heroDisplay(topic.hero, lang) : null;

  return (
    <div className="cm-wrap">
      <Link to={`/community?lang=${lang}`} className="cm-back">{L(T.backList)}</Link>

      {loading && <div className="cm-empty" role="status"><p>{L(T.loading)}</p></div>}
      {!loading && notFound && <div className="cm-empty" role="alert"><p>{L(T.notFound)}</p></div>}
      {!loading && loadErr && (
        <div className="cm-empty" role="alert">
          <p>{L(T.loadFailed)}</p>
          <button type="button" className="cm-new-btn" onClick={() => setAttempt(n => n + 1)}>{L(T.retry)}</button>
        </div>
      )}

      {!loading && topic && (
        <>
          <article className="cm-thread">
            <div className="cm-card-badges">
              <span className={`cm-badge cm-badge--${topic.category}`}>{L(T.cat[topic.category])}</span>
              {heroLabel && <HeroTag hero={topic.hero} label={heroLabel} />}
              <span className="cm-lang-tag">{topic.lang}</span>
            </div>
            <h1 className="cm-thread-title">{topic.title}</h1>
            <div className="cm-card-meta">
              <span className="cm-author">{topic.author || L(T.anonymous)}</span>
              <time dateTime={topic.createdAt}>{formatTime(topic.createdAt, lang)}</time>
            </div>

            {topic.matchId && (
              <div className="cm-match-banner">
                <div className="cm-match-banner-info">
                  <span>{L(T.matchBannerLabel)}:</span>
                  <span className="cm-match-banner-id">#{topic.matchId}</span>
                  {heroLabel && <HeroTag hero={topic.hero} label={heroLabel} />}
                </div>
                <Link
                  to={`/r/${topic.matchId}?lang=${lang}${topic.hero ? `&hero=${encodeURIComponent(topic.hero)}` : ''}`}
                  className="cm-match-banner-cta"
                >
                  {L(T.openReview)}
                </Link>
              </div>
            )}

            <div className="cm-prose">{topic.body}</div>

            <div className="cm-thread-actions">
              <button
                type="button"
                className={`cm-like-btn cm-like-btn--inline${liked.has(topic.id) ? ' is-liked' : ''}`}
                aria-label={L(T.upvoteAria)}
                aria-pressed={liked.has(topic.id)}
                disabled={liked.has(topic.id) || pending.has(topic.id)}
                onClick={handleLike}
              >
                <span aria-hidden="true">▲</span>
                <span>{topic.likes}</span>
              </button>
              <button type="button" className="cm-copy-btn" onClick={handleCopy}>
                {copied ? L(T.copied) : L(T.copyLink)}
              </button>
            </div>
          </article>

          <section className="cm-replies" aria-labelledby="cm-replies-heading">
            <h2 id="cm-replies-heading" className="cm-replies-head">
              {L(T.repliesHeading).replace('{n}', String(topic.replies.length))}
            </h2>

            {topic.replies.length === 0 ? (
              <div className="cm-empty"><p>{L(T.noReplies)}</p></div>
            ) : (
              topic.replies.map((r, idx) => (
                <article key={r.id} className="cm-reply-card">
                  <div className="cm-reply-head">
                    <div>
                      <span className="cm-author">{r.author || L(T.anonymous)}</span>
                      {' · '}
                      <time dateTime={r.createdAt}>{formatTime(r.createdAt, lang)}</time>
                    </div>
                    <span className="cm-reply-floor">#{idx + 1}</span>
                  </div>
                  <p className="cm-reply-body">{r.body}</p>
                </article>
              ))
            )}
          </section>

          <form className="cm-composer" onSubmit={handleReplySubmit}>
            <h3 className="cm-composer-title">{L(T.replyTitle)}</h3>
            <input
              type="text"
              name="website"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              className="cm-hp"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
            />
            <label className="cm-field">
              <span className="cm-field-head">
                <span>{L(T.bodyLabel)}</span>
                <span className="cm-counter">{replyBody.length}/1500</span>
              </span>
              <textarea
                className="cm-textarea"
                rows={3}
                maxLength={1500}
                value={replyBody}
                placeholder={L(T.replyPh)}
                onChange={(e) => { setReplyBody(e.target.value); setReplyErr(null); }}
              />
            </label>
            <div className="cm-composer-foot">
              <input
                type="text"
                className="cm-input"
                style={{ maxWidth: '240px' }}
                maxLength={32}
                value={author}
                placeholder={L(T.authorPh)}
                aria-label={L(T.authorLabel)}
                onChange={(e) => setAuthor(e.target.value)}
              />
              <button type="submit" className="cx-primary" disabled={sending}>
                {sending ? L(T.sendingReply) : L(T.sendReply)}
              </button>
            </div>
            {replyErr && <p className="cx-err" role="alert">{replyErr}</p>}
          </form>

          {storage === 'memory' && <p className="cm-storage-note">{L(T.memoryNote)}</p>}
        </>
      )}
    </div>
  );
};

const TopicListView: React.FC<{
  filters: ListFilters;
  setFilters: React.Dispatch<React.SetStateAction<ListFilters>>;
}> = ({ filters, setFilters }) => {
  const { lang, L } = useLang();
  const navigate = useNavigate();

  const { category, sort, search: searchInput } = filters;
  const [sidebar, setSidebar] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.('(min-width: 900px)');
    if (!media) return;
    const sync = () => setSidebar(media.matches);
    sync();
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, []);
  const [query, setQuery] = useState(() => searchInput.trim());
  const selectCategory = (next: ListFilters['category']) => setFilters(prev => ({ ...prev, category: next }));
  const reset = () => {
    setFilters(DEFAULT_FILTERS);
    setQuery('');
  };
  const hasFilters = Boolean(searchInput || category !== 'all' || sort !== 'latest');
  const [data, setData] = useState<DiscussionListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const { liked, pending, upvote } = useUpvote();
  const listRequest = useRef<AbortController | null>(null);

  // Composer state
  const composerButton = useRef<HTMLButtonElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [newCategory, setNewCategory] = useState<DiscussionCategory>('replay');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [author, setAuthor] = useState(() => loadSavedAuthor());
  const [matchId, setMatchId] = useState('');
  const [hero, setHero] = useState('');
  const [website, setWebsite] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  const toggleComposer = () => {
    if (!composerOpen && !title && !body && category !== 'all') setNewCategory(category);
    if (composerOpen) composerButton.current?.focus();
    setComposerOpen(value => !value);
    setFormErr(null);
  };
  useEffect(() => {
    if (composerOpen) titleInput.current?.focus();
  }, [composerOpen]);

  useEffect(() => {
    const t = setTimeout(() => setQuery(searchInput.trim()), 200);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadList = useCallback((signal?: AbortSignal) => {
    setLoading(true);
    setLoadingMore(false);
    setData(null);
    setLoadErr(false);
    fetchDiscussions({ category, sort, q: query, limit: PAGE_SIZE, offset: 0 }, signal)
      .then((res) => { if (!signal?.aborted) setData(res); })
      .catch(() => {
        if (!signal?.aborted) setLoadErr(true);
      })
      .finally(() => {
        if (!signal?.aborted) setLoading(false);
      });
  }, [category, sort, query]);

  const handleLoadMore = async () => {
    const signal = listRequest.current?.signal;
    if (!signal || signal.aborted || !data || loading || loadingMore || data.items.length >= data.total) return;
    const offset = data.items.length;
    setLoadErr(false);
    setLoadingMore(true);
    try {
      const next = await fetchDiscussions({ category, sort, q: query, limit: PAGE_SIZE, offset }, signal);
      if (signal.aborted) return;
      setData((prev) => {
        if (!prev) return next;
        const seen = new Set(prev.items.map((item) => item.id));
        const merged = [...prev.items, ...next.items.filter((item) => !seen.has(item.id))];
        return { ...next, items: merged };
      });
    } catch {
      if (!signal.aborted) setLoadErr(true);
    } finally {
      if (!signal.aborted) setLoadingMore(false);
    }
  };

  useEffect(() => {
    const ac = new AbortController();
    listRequest.current = ac;
    loadList(ac.signal);
    return () => ac.abort();
  }, [loadList]);

  const heroOptions = useMemo(
    () => ALL_HEROES.map((h) => ({
      key: h.internalSlug,
      label: lang === 'zh' ? `${h.nameZh} (${h.nameEn})` : h.nameEn,
      value: lang === 'zh' ? h.nameZh : h.nameEn,
    })),
    [lang],
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const tTrim = title.trim();
    const bTrim = body.trim();
    if (tTrim.length < 2) { setFormErr(L(T.errTitleShort)); return; }
    if (bTrim.length < 4) { setFormErr(L(T.errBodyShort)); return; }
    setSubmitting(true);
    setFormErr(null);
    try {
      saveAuthor(author);
      const res = await createDiscussionTopic({
        category: newCategory,
        title: tTrim,
        body: bTrim,
        ...(author.trim() ? { author: author.trim() } : {}),
        ...(matchId.trim() ? { matchId: matchId.trim() } : {}),
        ...(hero.trim() ? { hero: hero.trim() } : {}),
        lang,
        ...(website ? { website } : {}),
      });
      setTitle('');
      setBody('');
      setMatchId('');
      setHero('');
      setComposerOpen(false);
      navigate(`/community/${res.topic.id}?lang=${lang}`);
    } catch (err) {
      setFormErr(mapError(err, L));
    } finally {
      setSubmitting(false);
    }
  };

  const handleLike = async (id: string) => {
    await upvote(id, (likes) => {
      setData((prev) => (prev ? {
        ...prev,
        items: prev.items.map((item) => (item.id === id ? { ...item, likes } : item)),
      } : prev));
    });
  };

  return (
    <div className="cm-wrap">
      <header className="cm-head ink-mast">
        <div className="ink-mast-copy">
          <h1>{L(T.title)}</h1>
          <div className="ink-mast-actions">
            <button
              type="button"
              className={`cm-new-btn${composerOpen ? ' is-open' : ''}`}
              aria-expanded={composerOpen}
              ref={composerButton}
              onClick={toggleComposer}
            >
              {composerOpen ? L(T.closeComposer) : `+ ${L(T.newTopic)}`}
            </button>
          </div>
        </div>
        <InkScene subject="tavern" />
      </header>

      {composerOpen && (
        <form className="cm-composer" onSubmit={handleSubmit} onKeyDown={event => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && !submitting) toggleComposer();
        }}>
          <h2 className="cm-composer-title">{L(T.composerTitle)}</h2>
          <input
            type="text"
            name="website"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
            className="cm-hp"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
          />
          <div className="cm-cats" role="radiogroup" aria-label={L(T.composerTitle)}
            onKeyDown={e => moveSelection(e, CATEGORIES, setNewCategory)}>
            {CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={newCategory === c}
                tabIndex={newCategory === c ? 0 : -1}
                className={`cm-cat-pill${newCategory === c ? ' is-on' : ''}`}
                onClick={() => setNewCategory(c)}
              >
                {L(T.cat[c])}
              </button>
            ))}
          </div>

          <label className="cm-field">
            <span className="cm-field-head">
              <span>{L(T.titleLabel)}</span>
              <span className="cm-counter">{title.length}/120</span>
            </span>
            <input
              type="text"
              className="cm-input"
              maxLength={120}
              ref={titleInput}
              value={title}
              placeholder={L(T.titlePh)}
              onChange={(e) => { setTitle(e.target.value); setFormErr(null); }}
            />
          </label>

          <label className="cm-field">
            <span className="cm-field-head">
              <span>{L(T.bodyLabel)}</span>
              <span className="cm-counter">{body.length}/3000</span>
            </span>
            <textarea
              className="cm-textarea"
              rows={4}
              maxLength={3000}
              value={body}
              placeholder={L(T.bodyPh)}
              onChange={(e) => { setBody(e.target.value); setFormErr(null); }}
            />
          </label>

          <div className="cm-grid-3">
            <label className="cm-field">
              <span className="cm-field-head"><span>{L(T.matchLabel)}</span></span>
              <input
                type="text"
                className="cm-input"
                maxLength={120}
                value={matchId}
                placeholder={L(T.matchPh)}
                onChange={(e) => { setMatchId(e.target.value); setFormErr(null); }}
              />
            </label>
            <label className="cm-field">
              <span className="cm-field-head"><span>{L(T.heroLabel)}</span></span>
              <input
                type="text"
                className="cm-input"
                list="cm-hero-list"
                maxLength={48}
                value={hero}
                placeholder={L(T.heroPh)}
                onChange={(e) => { setHero(e.target.value); setFormErr(null); }}
              />
              <datalist id="cm-hero-list">
                {heroOptions.map((h) => (
                  <option key={h.key} value={h.value}>{h.label}</option>
                ))}
              </datalist>
            </label>
            <label className="cm-field">
              <span className="cm-field-head"><span>{L(T.authorLabel)}</span></span>
              <input
                type="text"
                className="cm-input"
                maxLength={32}
                value={author}
                placeholder={L(T.authorPh)}
                onChange={(e) => setAuthor(e.target.value)}
              />
            </label>
          </div>

          <div className="cm-composer-foot">
            <span className="cm-privacy-note">{L(T.privacyNote)}</span>
            <div className="cm-composer-btns">
              <button type="submit" className="cx-primary" disabled={submitting}>
                {submitting ? L(T.publishing) : L(T.publish)}
              </button>
            </div>
          </div>
          {formErr && <p className="cx-err" role="alert">{formErr}</p>}
        </form>
      )}

      <div className="cm-board">
        <div className="cm-cats" role="tablist" aria-label={L(T.title)} aria-orientation={sidebar ? 'vertical' : 'horizontal'}
          onKeyDown={e => moveSelection(e, FILTERS, selectCategory)}>
          {FILTERS.map(c => (
            <button key={c} type="button" role="tab" id={'cm-tab-' + c} aria-controls="cm-results"
              aria-selected={category === c} tabIndex={category === c ? 0 : -1}
              className={`cm-cat-pill${category === c ? ' is-on' : ''}`} onClick={() => selectCategory(c)}>
              <span>{L(c === 'all' ? T.catAll : T.cat[c])}</span>
              {data?.counts?.[c] != null && <span className="cm-cat-count">{data.counts[c]}</span>}
            </button>
          ))}
        </div>

        <div className="cm-toolbar-right">
          <label className="cm-search-wrap">
            <Search size={17} />
            <input
              type="search"
              className="cm-search"
              value={searchInput}
              placeholder={L(T.searchPh)}
              aria-label={L(T.searchPh)}
              onChange={e => setFilters({ ...filters, search: e.target.value })}
            />
          </label>
          <div className="cm-sort" role="group" aria-label={L(T.sort)}>
            {([
              ['latest', T.sortLatest],
              ['newest', T.sortNewest],
              ['popular', T.sortPopular],
            ] as const).map(([key, copy]) => (
              <button
                key={key}
                type="button"
                className={sort === key ? 'is-on' : ''}
                aria-pressed={sort === key}
                onClick={() => setFilters({ ...filters, sort: key })}
              >
                {L(copy)}
              </button>
            ))}
          </div>
          {hasFilters && <button className="cm-reset" type="button" onClick={reset}>{L(T.reset)}</button>}
        </div>

        <div className="cm-results" role="tabpanel" id="cm-results" aria-labelledby={'cm-tab-' + category} aria-busy={loading || loadingMore}>
          {loading && !data && <div className="cm-empty" role="status"><p>{L(T.loading)}</p></div>}
          {loadErr && !data && (
            <div className="cm-empty" role="alert">
              <p>{L(T.loadFailed)}</p>
              <button type="button" className="cm-new-btn" onClick={() => loadList(listRequest.current?.signal)}>{L(T.retry)}</button>
            </div>
          )}

          {!loading && !loadErr && data && data.items.length === 0 && (
            <div className="cm-empty">
              {query || category !== 'all' ? <strong role="status">{L(T.noResults)}</strong> : (
                <>
                  <strong>{L(T.emptyTitle)}</strong>
                  <p>{L(T.emptySub)}</p>
                </>
              )}
            </div>
          )}

          {data && data.items.length > 0 && (
            <section className="cm-list" aria-label={L(T.title)}>
              {data.items.map((item) => {
                const heroLabel = heroDisplay(item.hero, lang);
                const isLiked = liked.has(item.id);
                return (
                  <article key={item.id} className="cm-card">
                    <div className="cm-vote-col">
                      <button
                        type="button"
                        className={`cm-like-btn${isLiked ? ' is-liked' : ''}`}
                        aria-label={L(T.upvoteAria)}
                        aria-pressed={isLiked}
                        disabled={isLiked || pending.has(item.id)}
                        onClick={() => handleLike(item.id)}
                      >
                        <span aria-hidden="true">▲</span>
                        <span>{item.likes}</span>
                      </button>
                    </div>
                    <div className="cm-card-body">
                      <div className="cm-card-badges">
                        <span className={`cm-badge cm-badge--${item.category}`}>{L(T.cat[item.category])}</span>
                        {item.matchId && (
                          <Link
                            to={`/r/${item.matchId}?lang=${lang}${item.hero ? `&hero=${encodeURIComponent(item.hero)}` : ''}`}
                            className="cm-match-chip"
                          >
                            #{item.matchId} ↗
                          </Link>
                        )}
                        {heroLabel && <HeroTag hero={item.hero} label={heroLabel} />}
                        <span className="cm-lang-tag">{item.lang}</span>
                      </div>
                      <h2 className="cm-card-title">
                        <Link to={`/community/${item.id}?lang=${lang}`}>{item.title}</Link>
                      </h2>
                      <p className="cm-card-excerpt">{item.excerpt}</p>
                      <div className="cm-card-meta">
                        <span className="cm-author">{item.author || L(T.anonymous)}</span>
                        <time dateTime={item.updatedAt}>{formatTime(item.updatedAt, lang)}</time>
                        <span>{L(T.repliesCount).replace('{n}', String(item.replyCount))}</span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>
          )}

          {data && data.total > data.items.length && (
            <div className="cm-pager">
              {loadErr && <span role="alert">{L(T.moreFailed)}</span>}
              <span className="cm-pager-meta">
                {L(T.showingCount).replace('{shown}', String(data.items.length)).replace('{total}', String(data.total))}
              </span>
              <button
                type="button"
                className="cm-new-btn"
                disabled={loadingMore}
                onClick={handleLoadMore}
              >
                {L(loadingMore ? T.loadingMore : loadErr ? T.retry : T.loadMore)}
              </button>
            </div>
          )}
        </div>
      </div>

      {data?.storage === 'memory' && <p className="cm-storage-note">{L(T.memoryNote)}</p>}
    </div>
  );
};

export const CommunityPage: React.FC = () => {
  // Keep list filters across thread visits. They expire on leaving this route.
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const { topicId } = useParams<{ topicId?: string }>();
  return (
    <Shell wide>
      {topicId ? <ThreadDetail key={topicId} topicId={topicId} /> : <TopicListView filters={filters} setFilters={setFilters} />}
    </Shell>
  );
};

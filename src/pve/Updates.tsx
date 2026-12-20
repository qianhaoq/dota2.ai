import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLang, type Lang } from '../coach/ui';
import { AgentApiError } from '../agent/api';
import { CHECKED_ON, catalog, labels, references, timeOf } from './guide';
import { getUpdates, type Article, type Hero, type Picks, type Source, type Updates as Feed } from './api';
import { ErrorNotice, Icon, SourceLink, T, words } from './ui';
import { N5Table } from './N5Sample';

const C = {
  sample: words('Community picks', '社区常见选择', 'Выбор игроков', 'Elecciones de la comunidad'),
  n5: words('N5 sample · win rate by opening souvenir', 'N5 样本 · 每件开局纪念品的胜率', 'Выборка N5 · победы по стартовому сувениру', 'Muestra N5 · victorias por recuerdo inicial'),
  clears: words('Recent clears', '近期通关局', 'Недавние победы', 'Victorias recientes'),
  examples: words(
    'Midway Stats lists these as wins. Difficulty is unknown. Open a match to check the result and inspect the build.',
    'Midway Stats 记录为通关，难度未知。点击对局核对结果，查看该英雄的装备和技能。',
    'По данным Midway Stats это победы. Сложность неизвестна. Открой матч для сверки результата и просмотра сборки.',
    'Midway Stats registra estas victorias sin indicar la dificultad. Abre una partida para comprobar el resultado y ver la configuración.'),
  external: words('Search by hero', '按英雄找实战', 'Поиск по герою', 'Buscar por héroe'),
  mixed: words(
    'Mixed difficulties. Each column has its own sample. Popularity does not predict an N5 clear.',
    '混合难度。两栏分开采样，选取次数不能用来推算 N5 通关率。',
    'Все сложности. У каждой колонки своя выборка. Популярность не предсказывает победу на N5.',
    'Dificultades mixtas. Cada columna tiene su muestra. La popularidad no predice una victoria en N5.'),
  opening: words('Starting souvenirs', '开局纪念品', 'Стартовые сувениры', 'Recuerdos iniciales'),
  recent: words('Last checked', '上次检查', 'Проверено', 'Última consulta'),
  stale: words('Older data · check the date', '资料可能已过期，请核对日期', 'Данные могли устареть', 'Los datos podrían estar desactualizados'),
  none: words('No relevant updates found.', '暂无符合条件的新内容。', 'Подходящих публикаций нет.', 'No hay novedades relevantes.'),
  unavailable: words('Live source unavailable', '暂时无法取得动态数据', 'Источник недоступен', 'Fuente no disponible'),
  news: words('Valve announcements', 'Valve 活动公告', 'Новости Valve', 'Anuncios de Valve'),
  newer: words('Valve posted an update after this guide was reviewed. Check the announcement for changes.',
    '攻略核对后，Valve 又发布了活动公告。请先查看最新改动。',
    'После проверки гайда Valve выпустила новость о событии. Посмотри, что изменилось.',
    'Valve publicó una actualización tras la revisión de la guía. Consulta los cambios.'),
  refresh: words('Refresh', '刷新', 'Обновить', 'Actualizar'),
  links: words('N5 guides & references', 'N5 攻略与资料', 'Гайды N5 и справочники', 'Guías N5 y referencias'),
  videos: words('Recent runs · various difficulties', '近期实战 · 难度不一', 'Свежие забеги · разные сложности', 'Partidas recientes · varias dificultades'),
  search: words('Find more guides', '搜全网攻略', 'Найти гайды', 'Buscar más guías'),
  searching: words('Searching…', '正在搜索…', 'Идёт поиск…', 'Buscando…'),
  results: words('Puppet King search results', '木偶王相关搜索结果', 'Результаты по Королю кукол', 'Resultados del Rey Marioneta'),
  puppet: words('Puppet King runs', '木偶王相关实战', 'Король кукол в бою', 'Partidas del Rey Marioneta'),
  basics: words('Event basics · difficulty unspecified', '活动基础玩法 · 难度未核实', 'Основы события · сложность не проверена', 'Bases del evento · dificultad sin verificar'),
  query: words(
    'Searches by hero and N5. Links are from community sites and may cover other difficulties. Rechecks after six hours.',
    '以当前英雄和 N5 为关键词，筛选近期公开攻略。社区投稿可能涉及其他难度，每六小时可重新检索。',
    'Ищем по герою и N5. Публикации игроков могут касаться других сложностей. Новый поиск доступен через шесть часов.',
    'Busca por héroe y N5. Las guías pueden tratar otras dificultades. Se actualizan al volver a buscar tras seis horas.'),
  achievement: words('All-hero achievement', '全英雄成就条件', 'Достижение за всех героев', 'Logro de todos los héroes'),
  pool: words('Shop & souvenir pools', '商店和纪念品池', 'Предметы и сувениры', 'Tienda y recuerdos'),
  hero: words('Hero reference', '英雄图鉴', 'Справочник героя', 'Ficha del héroe'),
  codex: words('Miluan Tujian · Codex & Build Plaza', '迷乱奇境图鉴 · 全量图鉴与构筑广场', 'Miluan Tujian · База и билды', 'Miluan Tujian · Enciclopedia y builds'),
  builds: words('N5 leaderboard', 'N5 通关榜', 'Рейтинг N5', 'Clasificación N5'),
  strategy: words('High difficulty guide', '高难度打法', 'Высокая сложность', 'Dificultad alta'),
  bosses: words('Boss mechanics', '首领机制', 'Боссы', 'Mecánicas de jefes'),
  video: words('Full N5 run', 'N5 完整实战', 'Забег на N5', 'Partida completa en N5'),
  official: words('Unlock announcement', '新难度公告', 'Новые сложности', 'Nuevas dificultades'),
};

function at(raw: string, lang: Lang) {
  return new Date(raw).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
}

function Checked({ source }: { source: Source<unknown> }) {
  const { L, lang } = useLang();
  return <span className={'mw-note' + (source.stale ? ' mw-stale' : '')}>
    {L(source.stale ? C.stale : C.recent)} · <time dateTime={source.checked}>{at(source.checked, lang)}</time>
  </span>;
}

function Counts({ group, opening = false }: { group: Picks; opening?: boolean }) {
  const { lang, L } = useLang();
  const table = opening ? catalog.souvenirs : catalog.items;
  return (
    <section className="mw-picks">
      <h4>{L(opening ? C.opening : labels.inventory)}</h4>
      {group.picks.map(p => {
        const row = table[p.key as keyof typeof table];
        if (!row) return null;
        return <div key={p.key}>
          <span>{L(row)}</span>
          <small>{p.runs.toLocaleString(lang)} / {group.total.toLocaleString(lang)}</small>
          <progress max={group.total} value={p.runs} aria-label={L(row)} />
        </div>;
      })}
    </section>
  );
}

function Articles({ source, title }: { source: Source<Article[]> | null; title: string }) {
  const { L } = useLang();
  return (
    <section className="mw-posts">
      <h3>{title}</h3>
      {source?.data.length ? source.data.map(article => (
        <div className="mw-article" key={article.url}>
          <time dateTime={article.date}>{article.date}</time>
          <SourceLink href={article.url}>{article.title}</SourceLink>
        </div>
      )) : <p className="mw-note">{L(source ? C.none : C.unavailable)}</p>}
      {source && <Checked source={source} />}
    </section>
  );
}

export function Updates({ hero }: { hero: Hero }) {
  const { lang, L } = useLang();
  const sources = references(hero.key, lang);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [working, setWorking] = useState<'read' | 'search' | null>('read');
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const load = useCallback(async (discover = false) => {
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    setError('');
    setWorking(discover ? 'search' : 'read');
    try {
      const data = await getUpdates(hero.key, lang, ac.signal, discover);
      if (!ac.signal.aborted && data.hero === hero.key) {
        setFeed(data);
        if (discover) setSearched(true);
      }
    } catch (error) {
      if (!ac.signal.aborted) setError(error instanceof AgentApiError ? error.code : 'failed');
    } finally {
      if (!ac.signal.aborted) setWorking(null);
    }
  }, [hero.key, lang]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 30 * 60_000);
    return () => { clearInterval(timer); controller.current?.abort(); };
  }, [load]);

  const stats = feed?.stats;
  const announcement = feed?.valve?.data.find(post => post.date > CHECKED_ON);
  const otherVideos = feed?.videos && {
    ...feed.videos, data: feed.videos.data.filter(post => !feed.puppetVideos?.data.some(row => row.url === post.url)),
  };
  return (
    <div className="mw-body mw-updates">
      {announcement && <div className="mw-ref">
        <strong>{L(C.newer)}</strong>
        <p><SourceLink href={announcement.url}>{announcement.date} · {announcement.title}</SourceLink></p>
      </div>}
      {feed?.n5 && <section className="mw-n5-section">
        <h3>{L(C.n5)}</h3>
        <N5Table hero={hero} source={feed.n5} />
      </section>}
      <section>
        <div className="mw-row">
          <h3>{L(C.sample)} · {L(hero)}</h3>
          <button type="button" className="mw-text" disabled={!!working} onClick={() => load()}><Icon name="refresh" size={15} />{L(C.refresh)}</button>
        </div>
        {error && <ErrorNotice code={error} />}
        {working === 'read' && <p role="status" className="mw-note">{L(T.loading)}</p>}
        {stats ? <>
          <p className="mw-note">{L(C.mixed)}</p>
          <div className="mw-columns">
            {stats.data.opening && <Counts group={stats.data.opening} opening />}
            {stats.data.final && <Counts group={stats.data.final} />}
          </div>
          <div className="mw-notes">
            <SourceLink href={sources.stats}>Midway Stats</SourceLink>
            <span>{stats.data.since} – {stats.data.updated.slice(0, 10)} UTC</span>
            <Checked source={stats} />
          </div>
        </> : !working && !error && <p className="mw-note">{L(C.unavailable)} · <SourceLink href={sources.stats}>Midway Stats</SourceLink></p>}
      </section>
      {!!feed?.puppetVideos?.data.length && <Articles title={'DotaCinema · ' + L(C.puppet)} source={feed.puppetVideos} />}
      {!!feed?.clears?.data.length && <section className="mw-clears">
        <h3>{L(C.clears)} · {L(hero)}</h3>
        <p className="mw-note">{L(C.examples)}</p>
        {feed.clears.data.map(row => <Link key={row.id} to={'/pve?' + new URLSearchParams({
          lang, tab: 'review', match: row.id, hero: hero.key, example: hero.key,
        })}>
          <span><b>#{row.id}</b> · {timeOf(row.duration)} · {new Date(row.start * 1000).toLocaleDateString(lang)}</span>
          {row.items && <span>{row.items.map(key => L(catalog.items[key as keyof typeof catalog.items])).join(' · ')}</span>}
          <Icon name="next" size={16} />
        </Link>)}
        <Checked source={feed.clears} />
      </section>}
      <section>
        <div className="mw-row">
          <h3>{L(C.links)}</h3>
          {feed?.canSearch && <button type="button" className="mw-primary" onClick={() => load(true)} disabled={!!working}>
            <Icon name="search" size={16} />{L(working === 'search' ? C.searching : C.search)}
          </button>}
        </div>
        <div className="mw-source-links">
          <SourceLink href={sources.codex}>{L(C.codex)}</SourceLink>
          <SourceLink href={sources.hero}>{L(hero)} · {L(C.hero)}</SourceLink>
          <SourceLink href={sources.builds}>{L(C.builds)}</SourceLink>
          <SourceLink href={sources.wiki}>{L(labels.souvenirs)}</SourceLink>
          <SourceLink href={sources.augments}>{L(words('Augment catalog', '强化图鉴', 'Каталог усилений', 'Catálogo de mejoras'))}</SourceLink>
          <SourceLink href={sources.bestiary}>{L(words('Enemy abilities', '关卡敌人与技能', 'Враги и способности', 'Enemigos y habilidades'))}</SourceLink>
          <SourceLink href={sources.bosses}>{L(C.bosses)}</SourceLink>
          <SourceLink href={sources.strategy}>DotaFlix · {L(C.strategy)}</SourceLink>
          <SourceLink href={sources.video}>DotaCinema · {L(C.video)}</SourceLink>
          {lang === 'zh' && <SourceLink href={sources.china}>抖音 · N5 组队挑战</SourceLink>}
          {lang === 'es' && <SourceLink href={sources.spanish}>YouTube · Guía en español</SourceLink>}
        </div>
        <div className="mw-source-links">
          <span className="mw-note">{L(C.external)} · {L(hero)}</span>
          {lang === 'zh' && <><SourceLink href={sources.bilibili}>哔哩哔哩</SourceLink><SourceLink href={sources.douyin}>抖音</SourceLink></>}
          <SourceLink href={sources.youtube}>YouTube</SourceLink>
          <SourceLink href={sources.reddit}>r/DotA2</SourceLink>
        </div>
        {feed?.canSearch && <p className="mw-note">{L(C.query)}</p>}
        {(feed?.guides || searched) && <Articles title={L(C.results)} source={feed?.guides ?? null} />}
        {!!feed?.basics?.data.length && <Articles title={L(C.basics)} source={feed.basics} />}
      </section>
      {feed && <Articles title={L(C.news)} source={feed.valve} />}
      {feed && (!otherVideos || !!otherVideos.data.length) && <Articles title={'DotaCinema · ' + L(C.videos)} source={otherVideos ?? null} />}
      <section>
        <h3>{L(T.sources)} · {CHECKED_ON}</h3>
        <div className="mw-source-links">
          <SourceLink href={sources.valve}>Valve · {L(C.official)}</SourceLink>
          <SourceLink href={sources.achievement}>{L(C.achievement)}</SourceLink>
          <SourceLink href={sources.rules}>{L(T.version)}</SourceLink>
          <SourceLink href={sources.pool}>{L(C.pool)}</SourceLink>
          <SourceLink href={sources.skills}>{L(labels.skills)}</SourceLink>
        </div>
      </section>
    </div>
  );
}

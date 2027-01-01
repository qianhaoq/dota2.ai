import React, { useRef, useState } from 'react';
import { heroes as roster } from '../../lib/data/reference/data/names.json';
import nicknames from '../../lib/data/midway/roster_meta.json';
import { HERO_INPUT_ALIASES } from '../../packages/review-engine/src/staticHeroes.js';
import { heroRenderPath, heroSlugForAssets } from '../agent/dotaAssets';
import { ArrowUpRight, ChevronLeft, ChevronRight, Search } from '../coach/Icons';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { InkPortrait, type InkGalleryProps } from './InkPortrait';
import './inkGallery.css';

const labels = {
  all: ['All heroes', '全部英雄', 'Все герои', 'Todos los héroes'],
  match: ['This match', '本局英雄', 'В матче', 'En esta partida'],
  search: ['Search by name or alias', '搜英雄名、别称或英文名', 'Имя или прозвище', 'Nombre o apodo'],
  attrs: ['Primary attribute', '主属性', 'Основной атрибут', 'Atributo principal'],
  any: ['Any', '全部属性', 'Любой', 'Todos'],
  str: ['Strength', '力量', 'Сила', 'Fuerza'],
  agi: ['Agility', '敏捷', 'Ловкость', 'Agilidad'],
  int: ['Intelligence', '智力', 'Интеллект', 'Inteligencia'],
  universal: ['Universal', '全才', 'Универсальный', 'Universal'],
  melee: ['Melee', '近战', 'Ближний бой', 'Cuerpo a cuerpo'],
  ranged: ['Ranged', '远程', 'Дальний бой', 'A distancia'],
  empty: ['No heroes found', '未找到英雄', 'Герои не найдены', 'No se encontraron héroes'],
  clear: ['Clear filters', '清空筛选', 'Сбросить фильтры', 'Borrar filtros'],
  ink: ['Ink portrait', '水墨画像', 'Рисунок тушью', 'Retrato en tinta'],
  original: ['Original art', '原立绘', 'Оригинал', 'Arte original'],
  prev: ['Previous hero', '上一位英雄', 'Предыдущий герой', 'Héroe anterior'],
  next: ['Next hero', '下一位英雄', 'Следующий герой', 'Héroe siguiente'],
  review: ['View in match', '查看本局表现', 'Показать в матче', 'Ver en la partida'],
};

const normalize = (s: string) => s.toLowerCase().replace(/[\s.'’_\-·]/g, '');
const aliases = HERO_INPUT_ALIASES as Record<number, string[]>;
const common: Record<string, string> = {
  beastmaster: 'BM', undying: 'UD', sven: 'SV', juggernaut: '奶棒', earthshaker: '牛头神 神牛 ES',
  bane: '睡魔', phantom_lancer: '长矛手', shadow_shaman: '小歪 SS', hoodwink: 'HW',
  pudge: '胖子', ringmaster: '戏法师', bristleback: '钢背', razor: '闪电幽魂', magnataur: '猛马',
  ogre_magi: '蓝胖子 OG', life_stealer: '小食尸鬼', warlock: 'WL', death_prophet: '死先',
};

const library = Object.entries(roster).map(([id, h]) => {
  const extra = nicknames[h.slug as keyof typeof nicknames]?.aliases ?? '';
  const zh = h.zh === '獸' ? '兽' : h.zh;
  const terms = [h.slug, h.en, h.zh, zh, ...extra.split(' '), ...(common[h.slug] ?? '').split(' '),
    ...(aliases[Number(id)] ?? [])].filter(Boolean).map(normalize);
  return { ...h, zh, terms };
});

const attrs = ['any', 'str', 'agi', 'int', 'universal'] as const;
type Attr = (typeof attrs)[number];
const attrOf = (s: string): Attr => s === 'all' ? 'universal' : s as Attr;

export default function InkGalleryBody({ lang, heroes, onHero, title }: InkGalleryProps & { title: string }) {
  const t = (k: keyof typeof labels) => labels[k][{ en: 0, zh: 1, ru: 2, es: 3 }[lang]];
  const name = (h: (typeof library)[number]) => lang === 'zh' ? h.zh : h.en;
  const base = useDota2AiRuntime().surface === 'dsh' ? shareOrigin() : '';
  const [query, setQuery] = useState('');
  const [attr, setAttr] = useState<Attr>('any');
  const [inMatch, setInMatch] = useState(false);
  const [slug, setSlug] = useState('');
  const [original, setOriginal] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  // Match navigation must retain replay keys, even when a different filename is used.
  const seats = new Map<string, string>();
  for (const key of heroes ?? []) {
    const k = heroSlugForAssets(key);
    if (k) seats.set(k, key);
  }
  const q = normalize(query);
  const pool = library.filter(h => (attr === 'any' || attr === attrOf(h.attr)) && (!inMatch || seats.has(h.slug)));
  const exact = q ? pool.filter(h => h.terms.includes(q)) : [];
  const list = exact.length ? exact : pool.filter(h => h.terms.some(s => s.includes(q)));
  const index = list.findIndex(h => h.slug === slug);
  const selected = list[index];
  const seat = seats.get(slug);

  function show(key: string, tile: HTMLButtonElement | null) {
    trigger.current = tile;
    setOriginal(false);
    setSlug(key);
    requestAnimationFrame(() => back.current?.focus({ preventScroll: true }));
  }
  function closePortrait() {
    setSlug('');
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  function turn(offset: number) {
    setSlug(list[(list.length + index + offset) % list.length].slug);
  }

  return <div className="ig-body" onKeyDown={e => {
    if (!selected) return;
    if (e.key === 'Escape') { e.preventDefault(); closePortrait(); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); turn(e.key === 'ArrowLeft' ? -1 : 1);
    }
  }}>
    <section className="ig-index" hidden={!!selected}>
      <div className="ig-title">
        <h2>{title}</h2>
        <img alt="" className="ig-hills" src={base + '/ink/hill.webp'} />
        <label><Search /><input type="search" aria-label={t('search')} placeholder={t('search')}
          autoComplete="off" spellCheck={false} value={query}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && list.length === 1) {
              show(list[0].slug, grid.current?.querySelector('button') ?? null);
            }
          }}
          onChange={e => { setQuery(e.target.value); if (grid.current) grid.current.scrollTop = 0; }} /></label>
      </div>
      <div className="ig-toolbar">
        <div className="ig-scope">
          <button type="button" aria-pressed={!inMatch} onClick={() => setInMatch(false)}>{t('all')} <small>{library.length}</small></button>
          {!!seats.size && <button type="button" aria-pressed={inMatch}
            onClick={() => setInMatch(true)}>{t('match')} <small>{seats.size}</small></button>}
        </div>
        <select aria-label={t('attrs')} value={attr} onChange={e => setAttr(e.target.value as Attr)}>
          {attrs.map(a => <option value={a} key={a}>{t(a)}</option>)}
        </select>
      </div>
      <div ref={grid} className="ig-grid">
        {list.map(h => <button type="button" className="ig-tile" key={h.slug}
          onClick={e => show(h.slug, e.currentTarget)}>
          <InkPortrait hero={h.slug} width={240} height={240} />
          <b>{name(h)}</b>
          {lang === 'zh' && <span>{h.en}</span>}
        </button>)}
        {!list.length && <div className="ig-empty" role="status">
          <p>{t('empty')}</p>
          <button type="button" onClick={() => { setInMatch(false); setAttr('any'); setQuery(''); }}>{t('clear')}</button>
        </div>}
      </div>
    </section>
    {selected && <section className="ig-detail">
      <button ref={back} type="button" className="ig-back" onClick={closePortrait}>
        <ChevronLeft />{title}
      </button>
      <div className="ig-art" key={slug + original}
        onTouchStart={e => {
          const finger = e.touches[0];
          start.current = e.touches.length === 1 ? { x: finger.clientX, y: finger.clientY } : null;
        }}
        onTouchEnd={e => {
          const origin = start.current;
          start.current = null;
          if (!origin || !e.changedTouches.length) return;
          const { clientX, clientY } = e.changedTouches[0];
          const dx = clientX - origin.x;
          if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(clientY - origin.y)) turn(dx < 0 ? 1 : -1);
        }}>
        {original ? <img src={base + heroRenderPath(slug)} alt={name(selected)} />
          : <InkPortrait hero={slug} alt={name(selected)} loading="eager" />}
      </div>
      <div className="ig-description">
        <div aria-live="polite">
          <h2>{name(selected)}</h2>
          <p>{lang === 'zh' && selected.en + '　'}{t(attrOf(selected.attr))} · {t(selected.attack === 'Melee' ? 'melee' : 'ranged')}</p>
        </div>
        <div className="ig-switch">
          <button type="button" aria-pressed={!original} onClick={() => setOriginal(false)}>{t('ink')}</button>
          <button type="button" aria-pressed={original} onClick={() => setOriginal(true)}>{t('original')}</button>
        </div>
        <div className="ig-pager">
          <button type="button" aria-label={t('prev')} onClick={() => turn(-1)} disabled={list.length < 2}><ChevronLeft /></button>
          <span>{index + 1} / {list.length}</span>
          <button type="button" aria-label={t('next')} onClick={() => turn(1)} disabled={list.length < 2}><ChevronRight /></button>
        </div>
        {seat && onHero && <button type="button" className="ig-open" data-local-play="" onClick={() => onHero(seat)}>
          {t('review')} <ArrowUpRight />
        </button>}
      </div>
    </section>}
  </div>;
}

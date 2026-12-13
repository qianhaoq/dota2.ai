import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Shell } from '../coach/Shell';
import { useLang } from '../coach/ui';
import { toggleMidwayClear, useUserState } from '../user/userStore';
import { heroByInput } from '../../packages/review-engine/src/staticHeroes.js';
import { heroFor, heroes, references, roles, rollFor } from './guide';
import { CARNIVAL_ART, MIDWAY } from '../../lib/agent/midway/event.js';
import { Icon, Portrait, SourceLink, T } from './ui';
import type { Hero, View } from './api';
import { HeroGuide } from './HeroGuide';
import { Updates } from './Updates';
import { Conversation } from './Conversation';
import { RunReview } from './RunReview';
import './pve.css';

const views: View[] = ['guide', 'ask', 'review', 'updates'];

function Roster({ hero, completed, onSelect }: {
  hero: Hero; completed: Set<number>; onSelect: (h: Hero) => void;
}) {
  const { L } = useLang();
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [remaining, setRemaining] = useState(false);
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const query = search.toLowerCase().trim();
  const resolved = query && heroByInput(query)?.internalSlug;
  const roster = heroes.filter(h => (!role || h.role === role) && (!remaining || !completed.has(h.id))
    && (resolved === h.key || [h.en, h.zh, h.key, h.aliases].join(' ').toLowerCase().includes(query)));
  const pick = (h: Hero) => {
    onSelect(h);
    setOpen(false);
    if (open) toggle.current?.focus({ preventScroll: true });
  };
  return (
    <aside className="mw-roster" aria-label={L(T.choose)}>
      <button className="mw-choose" aria-expanded={open} aria-controls="mw-roster-list" ref={toggle} onClick={() => setOpen(v => !v)}>
        <Portrait hero={hero} /><strong>{L(hero)}</strong><span>{L(T.choose)}</span><Icon name={open ? 'up' : 'down'} />
      </button>
      <div className={'mw-pick' + (open ? ' is-open' : '')} id="mw-roster-list">
        <div className="mw-row">
          <h2>{L(T.choose)}</h2>
          <label className="mw-check"><input type="checkbox" checked={remaining} onChange={e => setRemaining(e.target.checked)} />{L(T.missing)}</label>
        </div>
        <div className="mw-filters">
          <div className="mw-search">
            <Icon name="search" />
            <input type="search" value={search} aria-label={L(T.search)} placeholder={L(T.search)}
              onChange={e => setSearch(e.target.value)} onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && roster.length === 1) pick(roster[0]);
              }} />
          </div>
          <select value={role} aria-label={L(T.all)} onChange={e => setRole(e.target.value)}>
            <option value="">{L(T.all)}</option>
            {Object.entries(roles).map(([key, label]) => <option key={key} value={key}>{L(label)}</option>)}
          </select>
        </div>
        <div className="mw-grid">
          {roster.map(h => (
            <button key={h.key} type="button" className="mw-tile" aria-pressed={h.key === hero.key}
              title={L(h)} onClick={() => pick(h)}>
              <Portrait hero={h} />
              <span className="mw-tile-name">{L(h)}</span>
              {completed.has(h.id) && <span className="mw-done"><Icon name="check" size={14} /><span className="cx-sr">{L(T.marked)}</span></span>}
            </button>
          ))}
        </div>
        {!roster.length && <div className="mw-empty" role="status">
          {completed.size === heroes.length && remaining ? L(T.completed) : L(T.empty)}
          <button type="button" className="mw-text" onClick={() => { setSearch(''); setRole(''); setRemaining(false); }}>{L(T.reset)}</button>
        </div>}
      </div>
    </aside>
  );
}

export function MidwayPage() {
  const { lang, L } = useLang();
  const [params, setParams] = useSearchParams();
  const raw = params.get('hero');
  const selected = heroFor(raw) ?? heroFor(raw && heroByInput(raw)?.internalSlug);
  const hero = selected ?? heroFor('sniper')!;
  const roll = rollFor(hero.key, params.get('roll')?.split(','));
  const tab = params.get('tab') as View;
  const view: View = views.includes(tab) ? tab : params.has('match') ? 'review' : 'guide';
  const completed = new Set(useUserState().midwayN5?.filter(id => heroes.some(h => h.id === id)));
  const cleared = completed.has(hero.id);
  const total = heroes.length;
  const next = Array.from({ length: total - 1 }, (_, i) => heroes[(heroes.indexOf(hero) + 1 + i) % total])
    .find(h => !completed.has(h.id));
  const change = (patch: Record<string, string | null>) => {
    const nextParams = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value) nextParams.set(key, value);
      else nextParams.delete(key);
    }
    setParams(nextParams, { replace: true });
  };
  const select = (h: Hero) => change({ hero: h.key, ...(h.key !== hero.key ? { roll: null } : {}) });
  const visit = (tab: View) => change({ tab });
  const tabs = useRef<HTMLElement>(null);
  const previous = useRef(view);
  useEffect(() => {
    const nav = tabs.current;
    if (previous.current !== view && nav && nav.getBoundingClientRect().top < 60) {
      nav.scrollIntoView?.({ block: 'start' });
    }
    previous.current = view;
  }, [view]);
  const title = L(MIDWAY.title);
  const difficulty = L(MIDWAY.difficulty);
  useEffect(() => {
    const previous = document.title;
    document.title = title + ' · ' + difficulty + ' N5 · ' + L(hero) + ' | dota2.ai';
    return () => { document.title = previous; };
  }, [title, difficulty, hero, lang]);

  return (
    <Shell wide>
      <div className="mw" lang={lang}>
        <header className="mw-banner">
          <img src={CARNIVAL_ART} alt="" decoding="async" onError={e => { e.currentTarget.hidden = true; }} />
          <div className="mw-banner-copy">
            <div className="mw-kicker"><Icon name="crown" size={19} /> PVE <i /> N5 <i /> {difficulty}</div>
            <h1>{title}</h1>
            <SourceLink href={references(hero.key, lang).achievement}>{L(T.reward)}</SourceLink>
            <div className="mw-progress">
              <span>{completed.size === total ? L(T.completed) : L(T.progress)}</span>
              <strong aria-live="polite">{completed.size}<small> / {total}</small></strong>
              <progress aria-label={L(T.progress)} max={total} value={completed.size} />
              <span className="mw-storage">{L(T.local)}</span>
            </div>
          </div>
        </header>
        <div className="mw-layout">
          <Roster hero={hero} completed={completed} onSelect={select} />
          <section className="mw-content">
            <nav className="mw-tabs" ref={tabs} aria-label={title}>
              {views.map(v => <button key={v} type="button" aria-current={view === v ? 'page' : undefined} onClick={() => visit(v)}>
                <Icon name={v} /><span>{L(T[v])}</span>
              </button>)}
            </nav>
            {view !== 'review' && (
              <div className="mw-hero">
                <Portrait hero={hero} large />
                <div className="mw-hero-body">
                  <div className="mw-hero-title">
                    <h2>{L(hero)}</h2>
                    <span>{L(roles[hero.role as keyof typeof roles])}</span>
                  </div>
                  <div className="mw-actions">
                    <button type="button" className="mw-mark" aria-pressed={cleared}
                      onClick={() => toggleMidwayClear(hero.id)} title={cleared ? L(T.unmark) : L(T.mark)}>
                      <Icon name={cleared ? 'check' : 'crown'} size={16} /> {L(cleared ? T.marked : T.mark)}
                    </button>
                    {cleared && next && <button type="button" className="mw-text" onClick={() => select(next)}>
                      {L(T.next)} <Icon name="next" size={15} />
                    </button>}
                  </div>
                </div>
              </div>
            )}
            {view === 'guide' && <HeroGuide hero={hero} roll={roll} setRoll={keys => change({ roll: keys.join(',') || null })} onView={visit} />}
            <div hidden={view !== 'ask'}><Conversation hero={hero} roll={roll} key={lang + hero.key + ':' + roll.join(',')} /></div>
            <div hidden={view !== 'review'}>
              <RunReview key={[lang, params.get('match'), params.get('example')].join(':')} example={params.get('example')}
                hero={hero} selected={!!selected} active={view === 'review'} matchId={params.get('match')}
                onCompare={keys => change({ tab: 'guide', roll: keys.join(',') })}
                onMatch={id => change({ match: id, tab: 'review', example: null })} onSelect={select} />
            </div>
            {view === 'updates' && <Updates key={hero.key + lang} hero={hero} />}
          </section>
        </div>
      </div>
    </Shell>
  );
}

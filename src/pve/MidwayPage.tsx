import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Shell } from '../coach/Shell';
import { useLang } from '../coach/ui';
import { toggleMidwayClear, useUserState } from '../user/userStore';
import { heroByInput } from '../../packages/review-engine/src/staticHeroes.js';
import { ARCHETYPES, guideFor, heroFor, heroes, isMove, labels, loadoutFor, playbook, playbookData, references, roles, rollFor, tierNames, type Archetype, type Move } from './guide';
import { MIDWAY } from '../../lib/agent/midway/event.js';
import { MidwayArt } from '../coach/MidwayArt';
import { Icon, Portrait, SourceLink, T, Tier, words } from './ui';
import type { Hero, View } from './api';
import { encounters, isBoss, isRoom, type AttackTopic } from './combat';
import { HeroGuide } from './HeroGuide';
import { Updates } from './Updates';
import { Conversation, MY_RUNS_QUESTION } from './Conversation';
import { RunReview } from './RunReview';
import { MyRuns, tallyLabel } from './MyRuns';
import { unbeaten, useMyRuns, useRunsAccount } from './runsStore';
import { Playbook, pointChoice } from './Playbook';
import './pve.css';
import './practice.css';
import './combat.css';

const views: View[] = ['guide', 'points', 'ask', 'review', 'updates'];
const allTiers = words('All', '全部', 'Все', 'Todos');
const archFilterLabel = words('N5 carry archetype', 'N5 通关定位', 'Роль на N5', 'Arquetipo N5');
const askCoachCta = words('Stuck? Ask AI coach', '卡关了？问 AI 教练', 'Застрял? Спроси ИИ-тренера', '¿Atascado? Pregunta a la IA');
const reviewRunCta = words('Review replay', '录像复盘', 'Разбор реплея', 'Analizar replay');
const howToGrade = words(
  'Based on movement, timing and control of extra units. This rating describes the suggested playstyle. Win rates vary by team.',
  '按推荐打法的走位、技能时机和多单位操作分档。表示上手难度，不能用来推算通关率。',
  'Оценка учитывает перемещение, моменты применения умений и контроль юнитов. Шанс победы зависит и от команды.',
  'Valoramos el movimiento, el momento de usar habilidades y el control de unidades. La probabilidad de ganar también depende del equipo.',
);

function Roster({ hero, completed, onSelect }: {
  hero: Hero; completed: Set<number>; onSelect: (h: Hero) => void;
}) {
  const { lang, L } = useLang();
  // Heroes the bound account has tried and not won with yet (#794). No account, or no list: no badge.
  const mine = useMyRuns(useRunsAccount());
  const tried = new Map(mine.status === 'ready' ? unbeaten(mine.data).map(({ key, row }) => [key, row] as const) : []);
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [tier, setTier] = useState(0);
  const [arch, setArch] = useState<Archetype | ''>('');
  const [remaining, setRemaining] = useState(false);
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const query = search.toLowerCase().trim();
  const resolved = query && heroByInput(query)?.internalSlug;
  const candidates = heroes.filter(h => (!role || h.role === role) && (!arch || playbook.archetypeOf(h.key) === arch)
    && (!remaining || !completed.has(h.id))
    && (resolved === h.key || [h.en, h.zh, h.key, h.aliases].join(' ').toLowerCase().includes(query)));
  const roster = candidates.filter(h => !tier || h.tier === tier);
  const pick = (h: Hero) => {
    onSelect(h);
    setOpen(false);
    if (open) toggle.current?.focus({ preventScroll: true });
  };
  return (
    <aside className="mw-roster" aria-label={L(T.choose)}>
      <button className="mw-choose" aria-expanded={open} aria-controls="mw-roster-list" ref={toggle} onClick={() => setOpen(v => !v)}>
        <Icon name="search" /><strong>{L(T.choose)}</strong><span>{L(hero)}</span><Icon name={open ? 'up' : 'down'} />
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
        <div className="mw-tier-pick" role="group" aria-label={L(labels.tier)}>
          {[allTiers, ...tierNames].map((name, i) => (
            <button type="button" key={i} aria-pressed={i === tier} onClick={() => setTier(i)}>
              {i > 0 && <Tier value={i} compact />}
              {L(name)} <small>{i ? candidates.filter(h => h.tier === i).length : candidates.length}</small>
            </button>
          ))}
        </div>
        <details className="mw-tier-help">
          <summary>{L(labels.tier)} <Icon name="down" size={14} /></summary>
          <p className="mw-note">{L(howToGrade)}</p>
        </details>
        <div className="mw-arch-pick" role="group" aria-label={L(archFilterLabel)}>
          <button type="button" aria-pressed={arch === ''} onClick={() => setArch('')}>{L(allTiers)}</button>
          {(ARCHETYPES as Archetype[]).map((key) => (
            <button key={key} type="button" aria-pressed={arch === key} onClick={() => setArch(key)}>
              {L(playbookData.archetypes[key].label)}
            </button>
          ))}
        </div>
        <div className="mw-grid">
          {roster.map(h => (
            <button key={h.key} type="button" className="mw-tile" aria-pressed={h.key === hero.key}
              title={L(h) + ' · ' + L(tierNames[h.tier - 1])} onClick={() => pick(h)}>
              <Portrait hero={h} />
              <Tier value={h.tier} compact />
              <span className="mw-tile-name">{L(h)}</span>
              {completed.has(h.id) && <span className="mw-done"><Icon name="check" size={14} /><span className="cx-sr">{L(T.marked)}</span></span>}
              {tried.has(h.key) && !completed.has(h.id) && <span className="mw-tally" title={tallyLabel(tried.get(h.key)!, lang)}>
                <span aria-hidden="true">{tried.get(h.key)!.wins}/{tried.get(h.key)!.runs}</span><span className="cx-sr">{tallyLabel(tried.get(h.key)!, lang)}</span>
              </span>}
            </button>
          ))}
        </div>
        {!roster.length && <div className="mw-empty" role="status">
          {completed.size === heroes.length && remaining ? L(T.completed) : L(T.empty)}
          <button type="button" className="mw-text" onClick={() => { setSearch(''); setRole(''); setRemaining(false); setTier(0); setArch(''); }}>{L(T.reset)}</button>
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
  const loadout = loadoutFor(hero.key, roll, params.get('build'));
  const requested = params.get('move');
  const move = isMove(requested) ? requested : null;
  const rawBoss = params.get('boss');
  const boss = !move && isBoss(rawBoss) ? rawBoss : null;
  const attack = boss && encounters[boss].attacks.find(a => a.key === params.get('attack'))?.key || null;
  const rawRoom = params.get('room');
  const room = !move && !boss && isRoom(rawRoom) ? rawRoom : null;
  const [topic, setTopic] = useState<Move | 'points' | AttackTopic | null>(null);
  const [asking, setAsking] = useState<{ id: number; hero: string; text: string } | null>(null);
  const askSeq = useRef(0);
  const choice = pointChoice(params);
  const tab = params.get('tab') as View;
  const view: View = views.includes(tab) ? tab : params.has('match') ? 'review' : 'guide';
  const completed = new Set(useUserState().midwayN5?.filter(id => heroes.some(h => h.id === id)));
  const cleared = completed.has(hero.id);
  const total = heroes.length;
  const next = Array.from({ length: total - 1 }, (_, i) => heroes[(heroes.indexOf(hero) + 1 + i) % total])
    .find(h => !completed.has(h.id));
  // The router hands a new address to the page as a transition, so a second change can arrive while this render
  // still holds the old one: pick a goal and type a budget straight after, or tick two drops in a row. Applied to
  // the render's copy, the second would write the first one back. `asked` is the address already asked for, with
  // the addresses on the way to it. A change builds on it until the router has caught up or gone elsewhere, and a
  // value that depends on the address (the other half of a pair, a list) is worked out from it.
  type Patch = Record<string, string | null>;
  const asked = useRef<{ trail: string[]; next: URLSearchParams } | null>(null);
  useEffect(() => {
    if (asked.current?.next.toString() === params.toString()) asked.current = null;
  }, [params]);
  const change = (patch: Patch | ((address: URLSearchParams) => Patch)) => {
    const now = params.toString();
    const pending = asked.current && asked.current.trail.includes(now) && asked.current.next.toString() !== now ? asked.current : null;
    const base = pending ? pending.next : params;
    const nextParams = new URLSearchParams(base);
    for (const [key, value] of Object.entries(typeof patch === 'function' ? patch(base) : patch)) {
      if (value) nextParams.set(key, value);
      else nextParams.delete(key);
    }
    asked.current = { trail: pending ? [...pending.trail, pending.next.toString()] : [now], next: nextParams };
    setParams(nextParams, { replace: true });
  };
  const select = (h: Hero) => {
    if (h.key !== hero.key) setTopic(null);
    change({ hero: h.key, ...(h.key !== hero.key ? { roll: null, move: null, boss: null, attack: null, room: null, build: null, phase: null } : {}) });
  };
  const visit = (tab: View) => change({ tab, ...(tab === 'guide' ? { move: null, boss: null, attack: null, room: null, phase: null } : {}) });
  const tabs = useRef<HTMLElement>(null);
  const previous = useRef({ view, hero });
  useEffect(() => {
    const nav = tabs.current;
    if ((previous.current.view !== view || previous.current.hero !== hero) && nav && nav.getBoundingClientRect().top < 60) {
      nav.scrollIntoView?.({ block: 'start' });
    }
    previous.current = { view, hero };
  }, [view, hero]);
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
          <MidwayArt />
          <div className="mw-banner-copy">
            <div className="mw-title">
              <h1>{title}</h1>
              <div className="mw-kicker"><Icon name="crown" size={18} /> PVE <i /> N5 <i /> {difficulty}</div>
            </div>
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
                    <Tier value={hero.tier} />
                  </div>
                  {view === 'guide' && <p className="mw-opener">{guideFor(hero.key, lang)!.challenge}</p>}
                  <div className="mw-actions">
                    <button type="button" className="mw-mark" aria-pressed={cleared}
                      onClick={() => toggleMidwayClear(hero.id)} title={cleared ? L(T.unmark) : L(T.mark)}>
                      <Icon name={cleared ? 'check' : 'crown'} size={16} /> {L(cleared ? T.marked : T.mark)}
                    </button>
                    {cleared && next && <button type="button" className="mw-text" onClick={() => select(next)}>
                      {L(T.next)} <Icon name="next" size={15} />
                    </button>}
                    {view === 'guide' && <>
                      <button type="button" className="mw-text" onClick={() => visit('ask')}>
                        <Icon name="ask" size={15} /> {L(askCoachCta)}
                      </button>
                      <button type="button" className="mw-text" onClick={() => visit('review')}>
                        <Icon name="review" size={15} /> {L(reviewRunCta)}
                      </button>
                    </>}
                  </div>
                </div>
              </div>
            )}
            {view === 'guide' && <HeroGuide key={hero.key} hero={hero} roll={roll} move={move}
              room={room} setRoom={room => change({ room, boss: null, attack: null, move: null, phase: null })}
              boss={boss} attack={attack} encore={!boss && !room && params.get('phase') === 'encore'} build={loadout.shared}
              setBuild={build => { setTopic(null); change({ build }); }}
              combat={(boss, move, encore, attack) => change({ boss, move, room: null, attack: attack ?? null, phase: encore ? 'encore' : null })}
              askBoss={topic => { setTopic(topic); visit('ask'); }}
              askMove={key => { setTopic(key); visit('ask'); }}
              setRoll={keys => {
                setTopic(null);
                change(address => {
                  const list = typeof keys === 'function' ? keys(rollFor(hero.key, address.get('roll')?.split(','))) : keys;
                  return { roll: list.join(',') || null, build: null };
                });
              }}
              plan={points => { setTopic(null); change({ tab: 'points', points: String(points), goal: 'balanced' }); }}
              onView={tab => { setTopic(null); visit(tab); }} />}
            {view === 'points' && <Playbook hero={{ ...hero, core: loadout.core }} roll={roll} choice={choice}
              update={v => change(address => {
                const now = pointChoice(address);
                return { points: String(v.points ?? now.points), goal: v.goal ?? now.goal };
              })}
              ask={() => { setTopic('points'); visit('ask'); }}
              guide={() => visit('guide')}
              onSelectHero={(h) => { select(h); visit('guide'); }} />}
            <div hidden={view !== 'ask'}><Conversation hero={hero} roll={roll} build={loadout.shared}
              topic={topic === 'points' ? null : topic} choice={topic === 'points' ? choice : undefined}
              defaultPoints={choice.points}
              onSelectPoints={pts => change({ points: String(pts) })}
              externalPrompt={asking} onExternalPromptConsumed={() => setAsking(null)}
              key={[lang, hero.key, roll, loadout.active].join(':')} /></div>
            <div hidden={view !== 'review'}>
              <MyRuns hero={hero} collapsed={!!params.get('match')} onSelect={select}
                onAsk={h => {
                  // To the coach with this hero and the question about the reader's own record. The coach's box is
                  // made anew for another hero; the question waits for it and is asked once.
                  askSeq.current += 1;
                  setAsking({ id: askSeq.current, hero: h.key, text: L(MY_RUNS_QUESTION) });
                  setTopic(null);
                  change({ hero: h.key, tab: 'ask', ...(h.key !== hero.key ? { roll: null, move: null, boss: null, attack: null, room: null, build: null, phase: null } : {}) });
                }}
                onReview={(id, h) => { if (h.key !== hero.key) setTopic(null); change({ hero: h.key, match: id, tab: 'review', example: null }); }} />
              <RunReview key={[lang, params.get('match'), params.get('example')].join(':')} example={params.get('example')}
                hero={hero} selected={!!selected} active={view === 'review'} matchId={params.get('match')}
                onCompare={keys => { setTopic(null); change({ tab: 'guide', move: null, boss: null, attack: null, room: null, phase: null, build: null, roll: keys.join(',') }); }}
                onMatch={id => change({ match: id, tab: 'review', example: null })} onSelect={select} />
            </div>
            {view === 'updates' && <Updates key={hero.key + lang} hero={hero} />}
          </section>
        </div>
      </div>
    </Shell>
  );
}

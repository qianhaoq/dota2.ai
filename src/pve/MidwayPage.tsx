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
import { Conversation, MY_RUNS_QUESTION, type QueueMode, type StuckFocus } from './Conversation';
import { RunReview } from './RunReview';
import { MyRuns, tallyLabel } from './MyRuns';
import { unbeaten, useMyRuns, useRunsAccount } from './runsStore';
import { useN5Heroes } from './n5HeroesStore';
import { Playbook, POINT_PRESETS, pointChoice } from './Playbook';
import './pve.css';
import './practice.css';
import './combat.css';

const views: View[] = ['guide', 'points', 'ask', 'review', 'updates'];
const QUICK_HERO_KEYS = ['legion_commander', 'marci', 'mirana', 'dawnbreaker', 'oracle'] as const;
const DEFAULT_HERO_KEY = 'legion_commander';

const C = {
  allTiers: words('All', '全部', 'Все', 'Todos'),
  archFilter: words('N5 role', 'N5 定位', 'Роль N5', 'Rol N5'),
  switchHero: words('All 31 heroes', '切换英雄 (31)', 'Все 31 героя', 'Los 31 héroes'),
  quickPicks: words('Top N5 picks', 'N5 热门冲关', 'Топ на N5', 'Top N5'),
  runConfig: words('My N5 setup', '我的局前配置', 'Мои настройки N5', 'Mi ajuste N5'),
  points: words('Exchange pts', '局外点数', 'Очки обменника', 'Puntos'),
  ptsInvalid: words('0–146', '填 0–146', '0–146', '0–146'),
  queue: words('Queue', '模式', 'Режим', 'Modo'),
  solo: words('Solo', '单排', 'Соло', 'Solo'),
  party: words('Party', '组排', 'Группа', 'Grupo'),
  stuck: words('Stuck on', '卡点', 'Этап', 'Etapa'),
  finaleEncore: words('Cogliacci & Encore', '木偶王/安可', 'Кольяччи / На бис', 'Cogliacci y Bis'),
  second: words('Act II bosses', '二幕首领', 'Боссы II акта', 'Jefes Acto II'),
  rooms: words('Act I–II rooms', '前两幕清杂', 'Комнаты I–II', 'Salas Actos I–II'),
  loadN5Sort: words('Sort by live N5 win rate', '加载 N5 实时胜率排序', 'Сортировать по N5 %', 'Ordenar por % N5'),
  sortedByN5: words('Sorted by N5 win rate', '已按 N5 胜率排序', 'Сортировка по N5 %', 'Ordenado por % N5'),
  rosterOrder: words('Roster order', '默认顺序', 'Обычный порядок', 'Orden estándar'),
  howToGrade: words(
    'Based on movement, timing and control of extra units. This rating describes the suggested playstyle. Win rates vary by team.',
    '按推荐打法的走位、技能时机和多单位操作分档。表示上手难度，不能用来推算通关率。',
    'Оценка учитывает перемещение, моменты применения умений и контроль юнитов. Шанс победы зависит и от команды.',
    'Valoramos el movimiento, el momento de usar habilidades y el control de unidades. La probabilidad de ganar también depende del equipo.',
  ),
};

function RosterDrawer({ hero, completed, open, onToggle, onSelect }: {
  hero: Hero; completed: Set<number>; open: boolean; onToggle: () => void; onSelect: (h: Hero) => void;
}) {
  const { lang, L } = useLang();
  const mine = useMyRuns(useRunsAccount());
  const tried = new Map(mine.status === 'ready' ? unbeaten(mine.data).map(({ key, row }) => [key, row] as const) : []);
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [tier, setTier] = useState(0);
  const [arch, setArch] = useState<Archetype | ''>('');
  const [remaining, setRemaining] = useState(false);
  const [sortByN5, setSortByN5] = useState(false);
  // Zero network calls on mount: only loads live N5 hero win rates when the player explicitly clicks Sort by N5.
  const n5Table = useN5Heroes(sortByN5);
  const n5Rates = n5Table?.data?.heroes ?? null;
  const query = search.toLowerCase().trim();
  const resolved = query && heroByInput(query)?.internalSlug;
  const candidates = heroes.filter(h => (!role || h.role === role) && (!arch || playbook.archetypeOf(h.key) === arch)
    && (!remaining || !completed.has(h.id))
    && (resolved === h.key || [h.en, h.zh, h.key, h.aliases].join(' ').toLowerCase().includes(query)));
  const filtered = candidates.filter(h => !tier || h.tier === tier);
  const roster = sortByN5 && n5Rates
    ? [...filtered].sort((a, b) => {
        const ra = n5Rates[a.key];
        const rb = n5Rates[b.key];
        const pa = ra && ra.runs >= 30 ? ra.wins / ra.runs : -1;
        const pb = rb && rb.runs >= 30 ? rb.wins / rb.runs : -1;
        return pb - pa;
      })
    : filtered;
  const pick = (h: Hero) => {
    onSelect(h);
    if (open) onToggle();
  };
  return (
    <aside className="mw-roster" aria-label={L(T.choose)}>
      <div className={'mw-pick' + (open ? ' is-open' : '')} id="mw-roster-list">
        <div className="mw-roster-head">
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
          <div className="mw-roster-controls">
            <div className="mw-seg mw-arch-pick" role="group" aria-label={L(C.archFilter)}>
              <button type="button" aria-pressed={arch === ''} onClick={() => setArch('')}>{L(C.allTiers)}</button>
              {(ARCHETYPES as Archetype[]).map((key) => (
                <button key={key} type="button" aria-pressed={arch === key} onClick={() => setArch(key)}>
                  {L(playbookData.archetypes[key].label)}
                </button>
              ))}
            </div>
            <div className="mw-seg mw-tier-pick" role="group" aria-label={L(labels.tier)}>
              {[C.allTiers, ...tierNames].map((name, i) => (
                <button type="button" key={i} aria-pressed={i === tier} onClick={() => setTier(i)}>
                  {i > 0 && <Tier value={i} compact />}
                  {L(name)} <small>{i ? candidates.filter(h => h.tier === i).length : candidates.length}</small>
                </button>
              ))}
            </div>
            <label className="mw-check"><input type="checkbox" checked={remaining} onChange={e => setRemaining(e.target.checked)} />{L(T.missing)}</label>
            <button type="button" className="mw-text mw-sort-n5" aria-pressed={sortByN5} onClick={() => setSortByN5(v => !v)}>
              <Icon name="points" size={14} />{L(sortByN5 ? (n5Rates ? C.sortedByN5 : C.rosterOrder) : C.loadN5Sort)}
            </button>
          </div>
          <details className="mw-tier-help">
            <summary>{L(labels.tier)} <Icon name="down" size={14} /></summary>
            <p className="mw-note">{L(C.howToGrade)}</p>
          </details>
        </div>
        <div className="mw-grid">
          {roster.map(h => {
            const n5Row = n5Rates?.[h.key];
            const n5Pct = n5Row && n5Row.runs >= 30 ? Math.round((n5Row.wins * 100) / n5Row.runs) : null;
            return (
              <button key={h.key} type="button" className="mw-tile" aria-pressed={h.key === hero.key}
                title={L(h) + ' · ' + L(tierNames[h.tier - 1])} onClick={() => pick(h)}>
                <Portrait hero={h} />
                <Tier value={h.tier} compact />
                <span className="mw-tile-name">{L(h)}</span>
                {n5Pct != null && <span className="mw-tile-rate">{n5Pct}%</span>}
                {completed.has(h.id) && <span className="mw-done"><Icon name="check" size={14} /><span className="cx-sr">{L(T.marked)}</span></span>}
                {tried.has(h.key) && !completed.has(h.id) && <span className="mw-tally" title={tallyLabel(tried.get(h.key)!, lang)}>
                  <span aria-hidden="true">{tried.get(h.key)!.wins}/{tried.get(h.key)!.runs}</span><span className="cx-sr">{tallyLabel(tried.get(h.key)!, lang)}</span>
                </span>}
              </button>
            );
          })}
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
  const hero = selected ?? heroFor(DEFAULT_HERO_KEY)!;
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
  const [rosterOpen, setRosterOpen] = useState(false);
  const [runbarOpen, setRunbarOpen] = useState(false);
  const [queueMode, setQueueMode] = useState<QueueMode>('solo');
  const [stuckFocus, setStuckFocus] = useState<StuckFocus>('finale_encore');
  const [setupTouched, setSetupTouched] = useState(false);
  const [ptsDraft, setPtsDraft] = useState<string | null>(null);
  const askSeq = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleBtn = useRef<HTMLButtonElement>(null);
  const copilotRef = useRef<HTMLDivElement>(null);
  const choice = pointChoice(params);
  const tab = params.get('tab') as View;
  const view: View = views.includes(tab) ? tab : params.has('match') ? 'review' : 'guide';
  const completed = new Set(useUserState().midwayN5?.filter(id => heroes.some(h => h.id === id)));
  const cleared = completed.has(hero.id);
  const total = heroes.length;
  const next = Array.from({ length: total - 1 }, (_, i) => heroes[(heroes.indexOf(hero) + 1 + i) % total])
    .find(h => !completed.has(h.id));
  const heroArch = playbook.heroMeta(hero.key, lang)?.archetype_label ?? null;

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
  // When the `.mw` panel container itself is wide (>= 1020px, matching `@container (min-width: 1020px)`
  // in pve.css — never viewport width, so narrow DSH panels inside wide desktop windows stay single-column),
  // keep the guide/exchange/boss view visible and focus the sticky side-by-side Co-Pilot directly.
  const openCoach = () => {
    const panelWidth = rootRef.current?.getBoundingClientRect().width ?? 0;
    const isDockedVisible = panelWidth >= 1020;
    if (isDockedVisible && view !== 'review' && view !== 'ask') {
      requestAnimationFrame(() => {
        const box = copilotRef.current?.querySelector<HTMLTextAreaElement>('textarea');
        box?.focus({ preventScroll: true });
        copilotRef.current?.scrollIntoView?.({ block: 'nearest' });
      });
    } else {
      visit('ask');
    }
  };
  const pickGlobalPoints = (pts: number) => {
    setPtsDraft(null);
    setSetupTouched(true);
    change({ points: String(pts) });
  };
  useEffect(() => { setPtsDraft(null); }, [choice.points]);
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

  const queueLabel = L(queueMode === 'solo' ? C.solo : C.party);
  const stuckLabel = L(stuckFocus === 'finale_encore' ? C.finaleEncore : stuckFocus === 'second' ? C.second : C.rooms);

  return (
    <Shell wide>
      <div className="mw" ref={rootRef} lang={lang}>
        <header className="mw-banner">
          <MidwayArt />
          <div className="mw-banner-copy">
            <div className="mw-title">
              <h1>{title}</h1>
              <span className="mw-subtitle">PVE · N5 · {difficulty}</span>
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

        <section className="mw-cmdbar" aria-label={L(C.runConfig)}>
          <div className="mw-cmd-top">
            <button type="button" className="mw-choose" aria-expanded={rosterOpen} aria-controls="mw-roster-list"
              ref={toggleBtn} onClick={() => setRosterOpen(v => !v)}>
              <Portrait hero={hero} />
              <span className="mw-choose-meta">
                <strong>{L(hero)}</strong>
                <small>{heroArch ? `${heroArch} · ` : ''}{L(C.switchHero)}</small>
              </span>
              <Icon name={rosterOpen ? 'up' : 'down'} size={16} />
            </button>

            <div className="mw-quick-heroes" role="group" aria-label={L(C.quickPicks)}>
              {QUICK_HERO_KEYS.map((hk) => {
                const qh = heroFor(hk)!;
                return (
                  <button key={hk} type="button" aria-pressed={hero.key === hk} onClick={() => select(qh)}>
                    {L(qh)}
                  </button>
                );
              })}
            </div>

            <div className="mw-cmd-actions">
              <button type="button" className="mw-mark" aria-pressed={cleared}
                onClick={() => toggleMidwayClear(hero.id)} title={cleared ? L(T.unmark) : L(T.mark)}>
                <Icon name={cleared ? 'check' : 'crown'} size={15} /> {L(cleared ? T.marked : T.mark)}
              </button>
              {cleared && next && <button type="button" className="mw-text" onClick={() => select(next)}>
                {L(T.next)} <Icon name="next" size={14} />
              </button>}
              <button type="button" className="mw-runbar-toggle" aria-expanded={runbarOpen}
                onClick={() => setRunbarOpen(v => !v)}>
                <span>{choice.points} · {queueLabel} · {stuckLabel}</span>
                <Icon name={runbarOpen ? 'up' : 'down'} size={14} />
              </button>
            </div>
          </div>

          <RosterDrawer hero={hero} completed={completed} open={rosterOpen}
            onToggle={() => { setRosterOpen(v => !v); toggleBtn.current?.focus({ preventScroll: true }); }}
            onSelect={select} />

          <div className={'mw-runbar' + (runbarOpen ? ' is-open' : '')}>
            <div className="mw-runbar-group">
              <span className="mw-runbar-label">{L(C.points)}</span>
              <div className="mw-seg" role="group" aria-label={L(C.points)}>
                {POINT_PRESETS.map((pts) => (
                  <button key={pts} type="button" aria-pressed={ptsDraft === null && choice.points === pts}
                    onClick={() => pickGlobalPoints(pts)}>{pts}</button>
                ))}
              </div>
              <input className="mw-runbar-input" type="number" inputMode="numeric" min={0} max={146} step={1}
                aria-label={L(C.points)} aria-invalid={ptsDraft !== null}
                value={ptsDraft ?? choice.points}
                onChange={(e) => {
                  const s = e.target.value;
                  if (/^\d{1,3}$/.test(s) && Number(s) <= 146) pickGlobalPoints(Number(s));
                  else setPtsDraft(s);
                }} />
              {ptsDraft !== null && <span className="mw-error" role="alert">{L(C.ptsInvalid)}</span>}
            </div>

            <div className="mw-runbar-group">
              <span className="mw-runbar-label">{L(C.queue)}</span>
              <div className="mw-seg" role="group" aria-label={L(C.queue)}>
                {([['solo', C.solo], ['party', C.party]] as const).map(([k, lbl]) => (
                  <button key={k} type="button" aria-pressed={queueMode === k}
                    onClick={() => { setQueueMode(k); setSetupTouched(true); }}>{L(lbl)}</button>
                ))}
              </div>
            </div>

            <div className="mw-runbar-group">
              <span className="mw-runbar-label">{L(C.stuck)}</span>
              <div className="mw-seg" role="group" aria-label={L(C.stuck)}>
                {([['finale_encore', C.finaleEncore], ['second', C.second], ['rooms', C.rooms]] as const).map(([k, lbl]) => (
                  <button key={k} type="button" aria-pressed={stuckFocus === k}
                    onClick={() => { setStuckFocus(k); setSetupTouched(true); }}>{L(lbl)}</button>
                ))}
              </div>
            </div>
          </div>
        </section>

        <div className="mw-shell">
          <nav className="mw-tabs" ref={tabs} aria-label={title}>
            {views.map(v => <button key={v} type="button" aria-current={view === v ? 'page' : undefined} onClick={() => visit(v)}>
              <Icon name={v} size={16} /><span>{L(T[v])}</span>
            </button>)}
          </nav>

          <div className="mw-deck" data-view={view}>
            <section className="mw-content" hidden={view === 'ask' || view === 'review'}>
              <div className="mw-hero">
                <Portrait hero={hero} large />
                <div className="mw-hero-body">
                  <div className="mw-hero-title">
                    <h2>{L(hero)}</h2>
                    <span className="mw-hero-meta">{L(roles[hero.role as keyof typeof roles])}{heroArch ? ` · ${heroArch}` : ''}</span>
                    <Tier value={hero.tier} />
                  </div>
                  {view === 'guide' && <p className="mw-opener">{guideFor(hero.key, lang)!.challenge}</p>}
                </div>
              </div>
              {view === 'guide' && <HeroGuide key={hero.key} hero={hero} roll={roll} move={move}
                points={choice.points}
                room={room} setRoom={room => change({ room, boss: null, attack: null, move: null, phase: null })}
                boss={boss} attack={attack} encore={!boss && !room && params.get('phase') === 'encore'} build={loadout.shared}
                setBuild={build => { setTopic(null); change({ build }); }}
                combat={(boss, move, encore, attack) => change({ boss, move, room: null, attack: attack ?? null, phase: encore ? 'encore' : null })}
                askBoss={topic => { setTopic(topic); openCoach(); }}
                askMove={key => { setTopic(key); openCoach(); }}
                setRoll={keys => {
                  setTopic(null);
                  change(address => {
                    const list = typeof keys === 'function' ? keys(rollFor(hero.key, address.get('roll')?.split(','))) : keys;
                    return { roll: list.join(',') || null, build: null };
                  });
                }}
                plan={points => { setTopic(null); change({ tab: 'points', points: String(points), goal: 'balanced' }); }}
                onView={tab => { setTopic(null); if (tab === 'ask') openCoach(); else visit(tab); }} />}
              {view === 'points' && <Playbook hero={{ ...hero, core: loadout.core }} roll={roll} choice={choice}
                update={v => change(address => {
                  const now = pointChoice(address);
                  return { points: String(v.points ?? now.points), goal: v.goal ?? now.goal };
                })}
                ask={() => { setTopic('points'); openCoach(); }}
                askPrompt={(text) => {
                  askSeq.current += 1;
                  setAsking({ id: askSeq.current, hero: hero.key, text });
                  setTopic(null);
                  openCoach();
                }}
                guide={() => visit('guide')}
                onSelectHero={(h) => { select(h); visit('guide'); }} />}
              {view === 'updates' && <Updates key={hero.key + lang} hero={hero} />}
            </section>

            <aside ref={copilotRef}
              className={'mw-copilot' + (view === 'ask' ? ' is-full' : ' is-docked')}
              hidden={view === 'review'}
              aria-label={L(T.coach)}>
              <Conversation hero={hero} roll={roll} build={loadout.shared}
                docked={view !== 'ask'}
                topic={topic === 'points' ? null : topic}
                choice={topic === 'points' ? choice : undefined}
                defaultPoints={choice.points}
                pointsValid={ptsDraft === null}
                queueMode={queueMode}
                stuckFocus={stuckFocus}
                setupTouched={setupTouched}
                onSetupTouched={() => setSetupTouched(true)}
                onSelectPoints={pickGlobalPoints}
                onSelectQueue={q => { setQueueMode(q); setSetupTouched(true); }}
                onSelectStuck={s => { setStuckFocus(s); setSetupTouched(true); }}
                externalPrompt={asking} onExternalPromptConsumed={() => setAsking(null)}
                key={[lang, hero.key, roll, loadout.active].join(':')} />
            </aside>

            <section className="mw-review-wrap" hidden={view !== 'review'}>
              <MyRuns hero={hero} collapsed={!!params.get('match')} onSelect={select}
                onAsk={h => {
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
            </section>
          </div>
        </div>
      </div>
    </Shell>
  );
}

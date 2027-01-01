import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Shell } from '../coach/Shell';
import { HeroCoachStage } from '../coach/HeroCoachStage';
import { useLang } from '../coach/ui';
import { toggleMidwayClear, useUserState } from '../user/userStore';
import { heroByInput } from '../../packages/review-engine/src/staticHeroes.js';
import { heroFor, heroes, isMove, n5Meta, references, roles, rollFor, type Move } from './guide';
import { MIDWAY } from '../../lib/agent/midway/event.js';
import { MidwayArt } from '../coach/MidwayArt';
import { Icon, Portrait, SourceLink, T, words } from './ui';
import type { Hero, View } from './api';
import { encounters, isBoss, isRoom, type AttackTopic } from './combat';
import { AgentGuideDesk } from './AgentGuideDesk';
import { InRunHub, POINT_PRESETS, pointChoice, type InRunDesk } from './InRunHub';
import { Updates } from './Updates';
import { Conversation, MY_RUNS_QUESTION, type QueueMode, type StuckFocus } from './Conversation';
import { RunReview } from './RunReview';
import { MyRuns, tallyLabel } from './MyRuns';
import { unbeaten, useMyRuns, useRunsAccount } from './runsStore';
import './pve.css';
import './practice.css';
import './combat.css';

const views: View[] = ['guide', 'points', 'ask', 'review', 'updates'];
// Top 5 real N5 win-rate leaders across 25,445+ measured N5 runs (`n5_meta.json`).
const QUICK_HERO_KEYS = ['oracle', 'legion_commander', 'largo', 'mirana', 'marci'] as const;
const DEFAULT_HERO_KEY = 'legion_commander';

const C = {
  switchHero: words('All 31 heroes', '切换英雄 (31)', 'Все 31 героя', 'Los 31 héroes'),
  quickPicks: words('Top N5 win-rate heroes', 'N5 高胜率榜', 'Топ N5 по % побед', 'Top % victoria N5'),
  rewards: words('N5 rewards', '通关奖励', 'Награды N5', 'Premios de N5'),
  mentor: words('Hero coach and voice', '英雄导师与语音', 'Тренер и озвучка', 'Entrenador y voz'),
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
  sortedByN5: words('Sorted by N5 win %', '按 N5 胜率排序', 'По % побед N5', 'Por % N5'),
  rosterOrder: words('Roster order', '默认顺序', 'Обычный порядок', 'Orden estándar'),
  codexLink: words('Miluan Tujian', '迷乱奇境图鉴', 'Miluan Tujian', 'Miluan Tujian'),
  runsWord: words('runs', '局', 'игр', 'part.'),
};

// The DSH panel can be narrow on a wide desktop. Keep the first item choice
// in reach and start voice only while this coaching surface is visible.
function GuideCoach({ hero, active }: { hero: Hero; active: boolean }) {
  const { lang, L } = useLang();
  const panel = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(typeof ResizeObserver !== 'undefined');
  const [expanded, setExpanded] = useState(false);
  React.useLayoutEffect(() => {
    if (!panel.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setNarrow(entry.contentRect.width < 500);
    });
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, []);
  const visible = !narrow || expanded;
  return (
    <div ref={panel} className="mw-mentor">
      {narrow && (
        <button type="button" className="mw-mentor-toggle" aria-expanded={expanded}
          aria-controls="mw-mentor-body" onClick={() => setExpanded(value => !value)}>
          {L(C.mentor)} <Icon name={expanded ? 'up' : 'down'} size={15} />
        </button>
      )}
      <div id="mw-mentor-body" hidden={!visible}>
        {visible && <HeroCoachStage lang={lang} surface="pve"
          matchHeroKey={hero.key} matchHeroName={L(hero)} mood="fired_up"
          compact active={active} className="mw-stage-coach" />}
      </div>
    </div>
  );
}

function RosterDrawer({ hero, completed, open, onToggle, onSelect }: {
  hero: Hero; completed: Set<number>; open: boolean; onToggle: () => void; onSelect: (h: Hero) => void;
}) {
  const { lang, L } = useLang();
  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) {
      searchBox.current?.focus({ preventScroll: true });
      searchBox.current?.select();
    }
  }, [open]);
  const mine = useMyRuns(useRunsAccount());
  const tried = new Map(mine.status === 'ready' ? unbeaten(mine.data).map(({ key, row }) => [key, row] as const) : []);
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [remaining, setRemaining] = useState(false);
  const [sortByN5, setSortByN5] = useState(true);
  const query = search.toLowerCase().trim();
  const resolved = query && heroByInput(query)?.internalSlug;
  const filtered = heroes.filter((h) => (!role || h.role === role)
    && (!remaining || !completed.has(h.id))
    && (resolved === h.key || [h.en, h.zh, h.key, h.aliases].join(' ').toLowerCase().includes(query)));
  const roster = sortByN5
    ? [...filtered].sort((a, b) => ((a.n5Rank ?? 99) - (b.n5Rank ?? 99)) || a.key.localeCompare(b.key))
    : filtered;
  const pick = (h: Hero) => {
    onSelect(h);
    if (open) onToggle();
  };
  return (
    <aside className="mw-roster" aria-label={L(T.choose)} onKeyDown={e => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing && open) {
        e.preventDefault();
        onToggle();
      }
    }}>
      <div className={'mw-pick' + (open ? ' is-open' : '')} id="mw-roster-list">
        <div className="mw-roster-head">
          <div className="mw-filters">
            <div className="mw-search">
              <Icon name="search" />
              <input ref={searchBox} type="search" value={search} aria-label={L(T.search)} placeholder={L(T.search)}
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
            <label className="mw-check"><input type="checkbox" checked={remaining} onChange={e => setRemaining(e.target.checked)} />{L(T.missing)}</label>
            <button type="button" className="mw-text mw-sort-n5" aria-pressed={sortByN5} onClick={() => setSortByN5(v => !v)}>
              <Icon name="points" size={14} />{L(sortByN5 ? C.sortedByN5 : C.rosterOrder)}
            </button>
          </div>
        </div>
        <div className="mw-grid">
          {roster.map(h => (
            <button key={h.key} type="button" className="mw-tile" aria-pressed={h.key === hero.key}
              title={`${L(h)}${h.n5WinPct != null ? ` · N5 #${h.n5Rank} ${h.n5WinPct}%` : ''}`} onClick={() => pick(h)}>
              <Portrait hero={h} />
              <span className="mw-tile-name">{L(h)}</span>
              {h.n5WinPct != null && <span className="mw-tile-rate">#{h.n5Rank} · {h.n5WinPct}%</span>}
              {completed.has(h.id) && <span className="mw-done"><Icon name="check" size={14} /><span className="cx-sr">{L(T.marked)}</span></span>}
              {tried.has(h.key) && !completed.has(h.id) && <span className="mw-tally" title={tallyLabel(tried.get(h.key)!, lang)}>
                <span aria-hidden="true">{tried.get(h.key)!.wins}/{tried.get(h.key)!.runs}</span><span className="cx-sr">{tallyLabel(tried.get(h.key)!, lang)}</span>
              </span>}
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

const DESKS: InRunDesk[] = ['bosses', 'inrun', 'exchange'];

export function MidwayPage() {
  const { lang, L } = useLang();
  const [params, setParams] = useSearchParams();
  const raw = params.get('hero');
  const selected = heroFor(raw) ?? heroFor(raw && heroByInput(raw)?.internalSlug);
  const hero = selected ?? heroFor(DEFAULT_HERO_KEY)!;
  const roll = rollFor(hero.key, params.get('roll')?.split(','));
  const requested = params.get('move');
  const move = isMove(requested) ? requested : null;
  const rawBoss = params.get('boss');
  const boss = !move && isBoss(rawBoss) ? rawBoss : null;
  const attack = boss && encounters[boss].attacks.find(a => a.key === params.get('attack'))?.key || null;
  const rawRoom = params.get('room');
  const room = !move && !boss && isRoom(rawRoom) ? rawRoom : null;
  const encore = !boss && !room && params.get('phase') === 'encore';
  const hasCombatQuery = Boolean(move || boss || room || encore);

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
  const rawTab = params.get('tab') as View;
  const view: View = views.includes(rawTab)
    ? rawTab
    : params.has('match')
      ? 'review'
      : hasCombatQuery
        ? 'points'
        : 'guide';

  const rawDesk = params.get('desk') as InRunDesk;
  const desk: InRunDesk = DESKS.includes(rawDesk)
    ? rawDesk
    : hasCombatQuery
      ? 'bosses'
      : (params.has('points') || params.has('goal'))
        ? 'exchange'
        : 'bosses';

  const completed = new Set(useUserState().midwayN5?.filter(id => heroes.some(h => h.id === id)));
  const cleared = completed.has(hero.id);
  const total = heroes.length;
  const next = Array.from({ length: total - 1 }, (_, i) => heroes[(heroes.indexOf(hero) + 1 + i) % total])
    .find(h => !completed.has(h.id));
  const summary = n5Meta.heroSummary(hero.key, lang);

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
    change({ hero: h.key, ...(h.key !== hero.key ? { roll: null, move: null, boss: null, attack: null, room: null, phase: null } : {}) });
  };
  const visit = (nextTab: View, nextDesk?: InRunDesk) => change({
    tab: nextTab,
    ...(nextDesk ? { desk: nextDesk } : {}),
    ...(nextTab === 'guide' ? { move: null, boss: null, attack: null, room: null, phase: null, desk: null } : {}),
  });

  // Matches `@container (min-width: 1020px)` in pve.css (never viewport width, preserving narrow DSH panels).
  // The `guide` view is an Agent-Core Guide canvas without a docked chat sidebar; `points` & `updates` keep the dock.
  const openCoach = () => {
    const panelWidth = rootRef.current?.getBoundingClientRect().width ?? 0;
    const isDockedVisible = panelWidth >= 1020;
    if (isDockedVisible && view !== 'review' && view !== 'ask' && view !== 'guide') {
      requestAnimationFrame(() => {
        const box = copilotRef.current?.querySelector<HTMLTextAreaElement>('textarea');
        box?.focus({ preventScroll: true });
        copilotRef.current?.scrollIntoView?.({ block: 'nearest' });
      });
    } else {
      visit('ask');
    }
  };
  const dispatchPrompt = (text: string) => {
    askSeq.current += 1;
    setAsking({ id: askSeq.current, hero: hero.key, text });
    setTopic(null);
    openCoach();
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
    const previousTitle = document.title;
    document.title = title + ' · ' + difficulty + ' N5 · ' + L(hero) + ' | dota2.ai';
    return () => { document.title = previousTitle; };
  }, [title, difficulty, hero, lang]);

  const queueLabel = L(queueMode === 'solo' ? C.solo : C.party);
  const stuckLabel = L(stuckFocus === 'finale_encore' ? C.finaleEncore : stuckFocus === 'second' ? C.second : C.rooms);
  const refs = references(hero.key, lang);

  return (
    <Shell wide>
      <div className="mw" ref={rootRef} lang={lang} data-run={view === 'review' && !!params.get('match') ? '' : undefined}>
        <header className={'mw-banner' + (view === 'review' ? ' is-compact' : '')}>
          <MidwayArt />
          <div className="mw-banner-copy">
            <div className="mw-title">
              <h1>{title}</h1>
              <span className="mw-subtitle">PVE · N5 · {difficulty}</span>
              <div className="mw-banner-links">
                <SourceLink href={refs.achievement}><span title={L(T.reward)}>{L(C.rewards)}</span></SourceLink>
                <SourceLink href={refs.codex}>{L(C.codexLink)}</SourceLink>
              </div>
            </div>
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
                <small>{hero.n5WinPct != null ? `N5 #${hero.n5Rank} · ${hero.n5WinPct}% · ` : ''}{L(C.switchHero)}</small>
              </span>
              <Icon name={rosterOpen ? 'up' : 'down'} size={16} />
            </button>

            {view !== 'review' && (
              <div className="mw-quick-heroes" role="group" aria-label={L(C.quickPicks)}>
                {QUICK_HERO_KEYS.map((hk) => {
                  const qh = heroFor(hk)!;
                  return (
                    <button key={hk} type="button" aria-pressed={hero.key === hk} onClick={() => select(qh)}>
                      <span>{L(qh)}</span>
                      {qh.n5WinPct != null && <small>{qh.n5WinPct}%</small>}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="mw-cmd-actions">
              <button type="button" className="mw-mark" aria-pressed={cleared}
                onClick={() => toggleMidwayClear(hero.id)} title={cleared ? L(T.unmark) : L(T.mark)}>
                <Icon name={cleared ? 'check' : 'crown'} size={15} /> {L(cleared ? T.marked : T.mark)}
              </button>
              {cleared && next && <button type="button" className="mw-text" onClick={() => select(next)}>
                {L(T.next)} <Icon name="next" size={14} />
              </button>}
              {view !== 'review' && (
                <button type="button" className="mw-runbar-toggle" aria-expanded={runbarOpen} aria-controls="mw-setup"
                  onClick={() => setRunbarOpen(v => !v)}>
                  <span>{choice.points} · {queueLabel} · {stuckLabel}</span>
                  <Icon name={runbarOpen ? 'up' : 'down'} size={14} />
                </button>
              )}
            </div>
          </div>

          <RosterDrawer hero={hero} completed={completed} open={rosterOpen}
            onToggle={() => { setRosterOpen(v => !v); toggleBtn.current?.focus({ preventScroll: true }); }}
            onSelect={select} />

          <div id="mw-setup" className={'mw-runbar' + (runbarOpen ? ' is-open' : '')} hidden={view === 'review'}>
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
              <div className="mw-intel-stage">
                <div className="mw-hero">
                  <Portrait hero={hero} large />
                  <div className="mw-hero-body">
                    <div className="mw-hero-title">
                      <h2>{L(hero)}</h2>
                      <span className="mw-hero-meta">{L(roles[hero.role as keyof typeof roles])}</span>
                      {summary && (
                        <span className="mw-n5-pill">
                          N5 #{summary.rank} · <b>{summary.win_rate_pct}%</b> · {summary.runs.toLocaleString(lang)} {L(C.runsWord)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <GuideCoach hero={hero} active={view !== 'ask' && view !== 'review'} />
              </div>

              {view === 'guide' && (
                <AgentGuideDesk
                  key={hero.key + ':' + lang}
                  hero={hero}
                  roll={roll}
                  setRoll={(keys) => {
                    setTopic(null);
                    change((address) => {
                      const list = typeof keys === 'function' ? keys(rollFor(hero.key, address.get('roll')?.split(','))) : keys;
                      return { roll: list.join(',') || null };
                    });
                  }}
                  points={choice.points}
                  goal={choice.goal}
                  queueMode={queueMode}
                  stuckFocus={stuckFocus}
                  onResetRunContext={() => {
                    setQueueMode('solo');
                    setStuckFocus('finale_encore');
                    setSetupTouched(false);
                    setPtsDraft(null);
                    change({ points: null, goal: null, roll: null });
                  }}
                  onView={(nextTab, nextDesk) => {
                    setTopic(null);
                    if (nextTab === 'ask') openCoach();
                    else visit(nextTab, nextDesk);
                  }}
                />
              )}

              {view === 'points' && (
                <InRunHub
                  hero={hero}
                  desk={desk}
                  setDesk={(nextDesk) => change({ tab: 'points', desk: nextDesk })}
                  boss={boss}
                  attack={attack}
                  room={room}
                  move={move}
                  encore={encore}
                  choice={choice}
                  onCombat={(nextBoss, nextMove, nextEncore, nextAttack) => change({
                    tab: 'points',
                    desk: 'bosses',
                    boss: nextBoss,
                    move: nextMove,
                    room: null,
                    attack: nextAttack ?? null,
                    phase: nextEncore ? 'encore' : null,
                  })}
                  onRoom={(nextRoom) => change({
                    tab: 'points',
                    desk: 'bosses',
                    room: nextRoom,
                    boss: null,
                    attack: null,
                    move: null,
                    phase: null,
                  })}
                  onUpdatePoints={(v) => change((address) => {
                    const now = pointChoice(address);
                    return { tab: 'points', desk: 'exchange', points: String(v.points ?? now.points), goal: v.goal ?? now.goal };
                  })}
                  onAskBoss={(t) => { setTopic(t); openCoach(); }}
                  onAskMove={(m) => { setTopic(m); openCoach(); }}
                  onAskPoints={() => { setTopic('points'); openCoach(); }}
                  onAskPrompt={dispatchPrompt}
                  onBackToHero={() => visit('guide')}
                />
              )}

              {view === 'updates' && <Updates key={hero.key + lang} hero={hero} />}
            </section>

            <aside ref={copilotRef}
              className={'mw-copilot' + (view === 'ask' ? ' is-full' : ' is-docked')}
              hidden={view === 'review' || view === 'guide'}
              aria-label={L(T.coach)}>
              <Conversation hero={hero} roll={roll}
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
                key={[lang, hero.key, roll.join(',')].join(':')} />
            </aside>

            <section className="mw-review-wrap" hidden={view !== 'review'}>
              <MyRuns hero={hero} collapsed={!!params.get('match')} onSelect={select}
                onAsk={h => {
                  askSeq.current += 1;
                  setAsking({ id: askSeq.current, hero: h.key, text: L(MY_RUNS_QUESTION) });
                  setTopic(null);
                  change({ hero: h.key, tab: 'ask', ...(h.key !== hero.key ? { roll: null, move: null, boss: null, attack: null, room: null, phase: null } : {}) });
                }}
                onReview={(id, h) => { if (h.key !== hero.key) setTopic(null); change({ hero: h.key, match: id, tab: 'review', example: null }); }} />
              <RunReview key={[lang, params.get('match'), params.get('example')].join(':')} example={params.get('example')}
                hero={hero} selected={!!selected} active={view === 'review'} matchId={params.get('match')}
                onCompare={keys => { setTopic(null); change({ tab: 'guide', move: null, boss: null, attack: null, room: null, phase: null, desk: null, roll: keys.join(',') }); }}
                onMatch={id => change({ match: id, tab: 'review', example: null })} onSelect={select} />
            </section>
          </div>
        </div>
      </div>
    </Shell>
  );
}

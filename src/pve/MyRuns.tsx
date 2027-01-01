import React, { useEffect, useId, useState } from 'react';
import { useLang } from '../coach/ui';
import { parseAccountInput } from '../coach/accountInput';
import { bindAccount } from '../user/userStore';
import { heroFor, heroes, labels, timeOf } from './guide';
import type { Hero } from './api';
import { Icon, Portrait, T, words } from './ui';
import { refreshMyRuns, unbeaten, useMyRuns, useRunsAccount, useRunsSupported, type HeroRuns, type MyRun } from './runsStore';
import { useN5Heroes } from './n5HeroesStore';
import './mine.css';

const M = {
  title: words('My runs', '我的对局', 'Мои забеги', 'Mis partidas'),
  lead: words(
    'Enter your Steam friend code or profile link to list every Midway run you have played and see which heroes you have not won with yet. It is kept on this device only.',
    '输入 Steam 好友码或个人资料链接，列出你打过的每一把，看看哪些英雄还没赢过。只保存在这台设备上。',
    'Введи код друга Steam или ссылку на профиль: покажем все твои забеги и героев, которыми ты ещё не побеждал. Хранится только на этом устройстве.',
    'Introduce tu código de amigo de Steam o el enlace a tu perfil para ver todas tus partidas del evento y con qué héroes aún no has ganado. Solo se guarda en este dispositivo.',
  ),
  paste: words('Friend code or profile link', '好友码或个人资料链接', 'Код друга или ссылка на профиль', 'Código de amigo o enlace al perfil'),
  list: words('List my runs', '列出我的对局', 'Показать мои забеги', 'Ver mis partidas'),
  invalid: words('That is not a friend code or a profile link.', '这不是好友码或个人资料链接。', 'Это не код друга и не ссылка на профиль.', 'Eso no es un código de amigo ni un enlace a un perfil.'),
  vanity: words(
    'A custom Steam link cannot be read here. Paste the friend code from your Dota 2 profile.',
    '自定义的 Steam 链接读不出来，请粘贴 Dota 2 个人资料里的好友码。',
    'Свою ссылку Steam здесь прочитать нельзя. Вставь код друга из профиля Dota 2.',
    'Aquí no se puede leer un enlace personalizado de Steam. Pega el código de amigo de tu perfil de Dota 2.',
  ),
  limit: words(
    'Five accounts are already saved on this device. Remove one on the home page first.',
    '这台设备已经保存了 5 个账号，请先到首页删掉一个。',
    'На этом устройстве уже сохранено пять аккаунтов. Сначала удали один на главной странице.',
    'Ya hay cinco cuentas guardadas en este dispositivo. Quita una en la página de inicio.',
  ),
  loading: words('Reading your runs…', '正在读取你的对局…', 'Читаем твои забеги…', 'Leyendo tus partidas…'),
  unavailable: words('Your runs could not be read right now.', '暂时读不到你的对局。', 'Сейчас не удалось прочитать твои забеги.', 'Ahora mismo no se han podido leer tus partidas.'),
  empty: words(
    'No Midway runs were found for this account. If you have played, turn on “Expose Public Match Data” in the Dota 2 settings and try again later.',
    '这个账号下没有读到迷乱奇境的对局。如果打过，请在 Dota 2 设置里打开「公开比赛数据」，过一会儿再试。',
    'Для этого аккаунта забеги не найдены. Если ты играл, включи «Общедоступная история матчей» в настройках Dota 2 и попробуй позже.',
    'No se han encontrado partidas del evento en esta cuenta. Si has jugado, activa «Exponer datos públicos de partidas» en los ajustes de Dota 2 e inténtalo más tarde.',
  ),
  noDifficulty: words(
    'The public record has no difficulty, so a win here may not be N5.',
    '公开记录里没有难度，这里的胜局不一定是 N5。',
    'В открытых данных нет сложности: победа здесь не обязательно на N5.',
    'El registro público no incluye la dificultad: una victoria aquí puede no ser N5.',
  ),
  stuck: words('Played, not won yet', '打过还没赢过', 'Играл, но ещё не побеждал', 'Jugados sin victoria'),
  noneStuck: words('You have won with every hero you have played.', '你打过的英雄都赢过。', 'Ты побеждал каждым героем, которым играл.', 'Has ganado con todos los héroes que has jugado.'),
  reviewLast: words('Review the latest loss', '复盘最近输的一把', 'Разобрать последнее поражение', 'Analizar la última derrota'),
  askCoach: words('Ask the coach why', '问教练为什么', 'Спросить тренера почему', 'Preguntar al entrenador por qué'),
  reviewThis: words('Review', '复盘这把', 'Разобрать', 'Analizar'),
  refresh: words('Refresh', '刷新', 'Обновить', 'Actualizar'),
  change: words('Use another account', '换一个账号', 'Другой аккаунт', 'Usar otra cuenta'),
  cancel: words('Cancel', '取消', 'Отмена', 'Cancelar'),
  left: words('left early', '中途离开', 'вышел раньше', 'salió antes'),
  all: words('Show all', '显示全部', 'Показать все', 'Mostrar todo'),
};
type Lang = keyof typeof M.title;
const F = {
  // Every player's N5 runs with this hero, beside this player's own tally: is the hero hard for everyone?
  n5: {
    en: (pct: number) => `N5 overall ${pct}%`,
    zh: (pct: number) => `N5 整体 ${pct}%`,
    ru: (pct: number) => `N5 в целом ${pct}%`,
    es: (pct: number) => `N5 en general ${pct} %`,
  },
  n5Counts: {
    en: (wins: string, runs: string) => `${wins} won of ${runs} N5 runs with this hero`,
    zh: (wins: string, runs: string) => `这个英雄的 ${runs} 把 N5 里胜 ${wins} 把`,
    ru: (wins: string, runs: string) => `${wins} побед из ${runs} забегов N5 с этим героем`,
    es: (wins: string, runs: string) => `${wins} victorias en ${runs} partidas N5 con este héroe`,
  },
  n5Note: {
    en: (since: string, until: string) => `"N5 overall" is every player's N5 runs with that hero (Midway Stats, ${since} – ${until}): the share won by the teams that had it. It is there for comparison; your own wins above are not N5 unless a replay says so.`,
    zh: (since: string, until: string) => `「N5 整体」是所有玩家用这个英雄打 N5 的对局里，所在队伍赢下的比例（Midway Stats，${since} – ${until}），用来对照；你自己上面的胜局不一定是 N5。`,
    ru: (since: string, until: string) => `«N5 в целом» — доля побед команд с этим героем во всех забегах N5 (Midway Stats, ${since} – ${until}). Это для сравнения; твои победы выше могут быть не на N5.`,
    es: (since: string, until: string) => `«N5 en general» es la proporción de victorias de los equipos con ese héroe en todas las partidas N5 (Midway Stats, ${since} – ${until}). Sirve de comparación; tus victorias de arriba pueden no ser de N5.`,
  },
  summary: {
    en: (n: number, w: number, l: number) => `${n} runs · ${w} won · ${l} lost`,
    zh: (n: number, w: number, l: number) => `共 ${n} 把 · 胜 ${w} · 负 ${l}`,
    ru: (n: number, w: number, l: number) => `Забегов: ${n} · побед: ${w} · поражений: ${l}`,
    es: (n: number, w: number, l: number) => `${n} partidas · ${w} ganadas · ${l} perdidas`,
  },
  tally: {
    en: (w: number, n: number) => `${w} won of ${n}`,
    zh: (w: number, n: number) => `${w} 胜 / ${n} 把`,
    ru: (w: number, n: number) => `побед: ${w} из ${n}`,
    es: (w: number, n: number) => `${w} de ${n} ganadas`,
  },
  heroRuns: {
    en: (name: string, n: number) => `${name}: ${n} runs`,
    zh: (name: string, n: number) => `${name}的 ${n} 把`,
    ru: (name: string, n: number) => `${name}: забегов — ${n}`,
    es: (name: string, n: number) => `${name}: ${n} partidas`,
  },
  notPlayed: {
    en: (n: number) => `${n} heroes not played yet`,
    zh: (n: number) => `还有 ${n} 个英雄没打过`,
    ru: (n: number) => `Ещё не сыграно героев: ${n}`,
    es: (n: number) => `${n} héroes sin jugar`,
  },
  // No hero is "lost, not won yet", but some have runs with no result: a win is not established for those.
  noneStuckUnknown: {
    en: (n: number) => `No hero has a recorded loss without a win. Heroes whose runs have no recorded result: ${n}.`,
    zh: (n: number) => `没有「输过但还没赢过」的英雄。另有 ${n} 个英雄的对局没有胜负记录。`,
    ru: (n: number) => `Нет героев с поражениями без побед. Героев, у чьих забегов нет записанного результата: ${n}.`,
    es: (n: number) => `Ningún héroe tiene derrotas sin victoria. Héroes cuyas partidas no tienen resultado registrado: ${n}.`,
  },
  listed: {
    en: (n: number) => `Showing the latest ${n}.`,
    zh: (n: number) => `只列出最近的 ${n} 把。`,
    ru: (n: number) => `Показаны последние ${n}.`,
    es: (n: number) => `Se muestran las últimas ${n}.`,
  },
  deaths: {
    en: (n: number) => `${n} deaths`,
    zh: (n: number) => `阵亡 ${n}`,
    ru: (n: number) => `смертей: ${n}`,
    es: (n: number) => `${n} muertes`,
  },
};

/** What a roster tile says about a hero the player has tried and not won with yet. */
export function tallyLabel(row: HeroRuns, lang: Lang) {
  return F.tally[lang](row.wins, row.runs);
}

const SHOWN = 6;

function RunRow({ run, hero, onReview }: { run: MyRun; hero: Hero; onReview: (id: string, hero: Hero) => void }) {
  const { lang, L } = useLang();
  const result = run.won == null ? labels.unknown : run.won ? labels.win : labels.loss;
  return (
    <li className="mw-mine-run" data-won={run.won == null ? 'unknown' : String(run.won)}>
      <span className="mw-mine-when">{new Date(run.start * 1000).toLocaleDateString(lang, { month: 'numeric', day: 'numeric' })}</span>
      <strong>{L(result)}</strong>
      <span className="mw-mine-facts">
        {[run.duration != null ? timeOf(run.duration) : null, run.deaths != null ? F.deaths[lang as Lang](run.deaths) : null,
          run.left === true ? L(M.left) : null].filter(Boolean).join(' · ')}
      </span>
      <button type="button" className="mw-text" onClick={() => onReview(run.id, hero)}
        aria-label={L(M.reviewThis) + ' #' + run.id}>{L(M.reviewThis)} <Icon name="next" size={14} /></button>
    </li>
  );
}

/**
 * The bound account's event runs above the review form: which heroes were tried and not won with yet, and one click
 * from a lost run into its review. Shows facts from the public list only: it has no difficulty, so nothing here
 * marks an N5 clear.
 */
export function MyRuns({ hero, collapsed, onReview, onSelect, onAsk }: {
  hero: Hero; collapsed: boolean;
  onReview: (id: string, hero: Hero) => void; onSelect: (hero: Hero) => void;
  /** Take the hero to the coach with the question about the reader's own record. Absent: no such button. */
  onAsk?: (hero: Hero) => void;
}) {
  const { lang, L } = useLang();
  const supported = useRunsSupported();
  const accountId = useRunsAccount();
  const state = useMyRuns(accountId);
  const [input, setInput] = useState('');
  const [problem, setProblem] = useState<keyof typeof M | null>(null);
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(!collapsed);
  const [everyone, setEveryone] = useState(false);
  const [allRuns, setAllRuns] = useState(false);
  const heading = useId();
  useEffect(() => { setOpen(!collapsed); }, [collapsed]);
  useEffect(() => { setAllRuns(false); }, [hero.key]);

  const bind = () => {
    const parsed = parseAccountInput(input);
    if (!parsed.ok) return setProblem(parsed.reason === 'vanity' ? 'vanity' : 'invalid');
    const bound = bindAccount(parsed.accountId, { setPrimary: true });
    if (!bound.ok) return setProblem(bound.reason === 'limit_reached' ? 'limit' : 'invalid');
    setProblem(null);
    setInput('');
    setEditing(false);
  };
  const form = (
    <form className="mw-mine-form" onSubmit={e => { e.preventDefault(); bind(); }}>
      <input type="text" inputMode="url" autoComplete="off" aria-label={L(M.paste)} placeholder={L(M.paste)} value={input} maxLength={200}
        onChange={e => { setInput(e.target.value); setProblem(null); }} />
      <button type="submit" className="mw-primary" disabled={!input.trim()}>{L(M.list)}</button>
      {accountId && <button type="button" className="mw-text" onClick={() => { setEditing(false); setProblem(null); }}>{L(M.cancel)}</button>}
    </form>
  );

  const data = state.status === 'ready' ? state.data : null;
  const stuck = data ? unbeaten(data) : [];
  // A hero whose runs all lack a result has no win on record, and no loss either: it is in neither list.
  const unresolved = data ? Object.values(data.heroes).filter(h => h.wins === 0 && h.losses === 0).length : 0;
  const mine = data ? data.runs.filter(r => r.hero === hero.key) : [];
  // The counts are over every run; the list may hold only the newest of them.
  const mineTotal = data?.heroes[hero.key]?.runs ?? mine.length;
  const untried = data ? heroes.filter(h => !data.heroes[h.key]).length : 0;
  const L2 = lang as Lang;
  // Asked for only when there is a hero to set it against; unread, unreadable or stale, nothing is shown.
  const n5 = useN5Heroes(supported && stuck.length > 0);
  const n5Of = (key: string) => {
    const row = n5?.data.heroes[key];
    return row && row.runs > 0 ? row : null;
  };
  const anyN5 = stuck.some(({ key }) => n5Of(key));
  if (!supported) return null;

  return (
    <div className="mw-mine-wrap"><details className="mw-mine" open={open} onToggle={e => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <h3 id={heading}>{L(M.title)}</h3>
        {data && data.totals.runs > 0 && <span className="mw-mine-sum">{F.summary[L2](data.totals.runs, data.totals.wins, data.totals.losses)}</span>}
        <Icon name="down" size={16} />
      </summary>
      <div className="mw-mine-body" aria-labelledby={heading}>
        {(!accountId || editing) && <>
          <p className="mw-note">{L(M.lead)}</p>
          {form}
          {problem && <p className="mw-error" role="alert">{L(M[problem])}</p>}
        </>}
        {accountId && !editing && <>
          {state.status === 'loading' && <p className="mw-note" role="status">{L(M.loading)}</p>}
          {state.status === 'error' && <p className="mw-error" role="alert">{L(state.code === 'rate_limited' ? T.limited : M.unavailable)}</p>}
          {data && data.totals.runs === 0 && <p className="mw-note" role="status">{L(M.empty)}</p>}
          {data && data.totals.runs > 0 && <>
            <p className="mw-note">{L(M.noDifficulty)}</p>
            <h4>{L(M.stuck)}{stuck.length > 0 && <small> {stuck.length}</small>}</h4>
            {stuck.length === 0 && <p className="mw-note">{unresolved ? F.noneStuckUnknown[L2](unresolved) : L(M.noneStuck)}</p>}
            {stuck.length > 0 && <ul className="mw-mine-stuck">
              {(everyone ? stuck : stuck.slice(0, SHOWN)).map(({ key, row }) => {
                const h = heroFor(key)!;
                return (
                  <li key={key}>
                    <button type="button" className="mw-mine-hero" aria-pressed={key === hero.key} onClick={() => onSelect(h)}>
                      <Portrait hero={h} />
                      <span><strong>{L(h)}</strong><small>{tallyLabel(row, L2)}</small>
                        {n5Of(key) && <small className="mw-mine-n5" title={F.n5Counts[L2](n5Of(key)!.wins.toLocaleString(lang), n5Of(key)!.runs.toLocaleString(lang))}>
                          {F.n5[L2](Math.round((n5Of(key)!.wins / n5Of(key)!.runs) * 100))}
                        </small>}
                      </span>
                    </button>
                    {(row.last_loss || onAsk) && <span className="mw-mine-acts">
                      {row.last_loss && <button type="button" className="mw-secondary" onClick={() => onReview(row.last_loss!, h)}
                        aria-label={L(M.reviewLast) + ' · ' + L(h)}>{L(M.reviewLast)}</button>}
                      {onAsk && <button type="button" className="mw-secondary" onClick={() => onAsk(h)}
                        aria-label={L(M.askCoach) + ' · ' + L(h)}>{L(M.askCoach)}</button>}
                    </span>}
                  </li>
                );
              })}
            </ul>}
            {!everyone && stuck.length > SHOWN && <button type="button" className="mw-text" onClick={() => setEveryone(true)}>
              {L(M.all)} <small>{stuck.length}</small>
            </button>}
            {anyN5 && n5 && <p className="mw-note mw-mine-n5-note">{F.n5Note[L2](n5.data.since, n5.data.updated.slice(0, 10))}</p>}
            {mine.length > 0 && <>
              <h4>{F.heroRuns[L2](L(hero), Math.max(mineTotal, mine.length))}</h4>
              <ul className="mw-mine-runs">
                {(allRuns ? mine : mine.slice(0, SHOWN)).map(run => <RunRow key={run.id} run={run} hero={hero} onReview={onReview} />)}
              </ul>
              {!allRuns && mine.length > SHOWN && <button type="button" className="mw-text" onClick={() => setAllRuns(true)}>
                {L(M.all)} <small>{mine.length}</small>
              </button>}
              {(allRuns || mine.length <= SHOWN) && mine.length < mineTotal && <p className="mw-note">{F.listed[L2](mine.length)}</p>}
            </>}
            {untried > 0 && <p className="mw-note">{F.notPlayed[L2](untried)}</p>}
          </>}
          <div className="mw-row mw-mine-tools">
            <button type="button" className="mw-text" disabled={state.status === 'loading'} onClick={() => refreshMyRuns(accountId)}>
              <Icon name="refresh" size={15} /> {L(M.refresh)}
            </button>
            <button type="button" className="mw-text" onClick={() => setEditing(true)}>{L(M.change)}</button>
          </div>
        </>}
      </div>
    </details></div>
  );
}

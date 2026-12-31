import React, { useEffect, useId, useState } from 'react';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { questionClock } from './questionClock';
import { moveSelection } from './selectionKeys';
import { ArrowRight, CircleHelp, Search, Swords, User, X } from './Icons';
import { Link, useNavigate } from 'react-router-dom';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { parseAccountInput } from './accountInput';
import { useGameLookup, type LookupMode } from './useGameLookup';
import type { Bi } from './types';
import { useLang } from './ui';

const T = {
  placeholder: { en: 'Match ID or OpenDota / Dotabuff / STRATZ link', zh: '比赛 ID，或 OpenDota / Dotabuff / STRATZ 链接', ru: 'ID матча или ссылка OpenDota / Dotabuff / STRATZ', es: 'ID de partida o enlace de OpenDota / Dotabuff / STRATZ' },
  addQuestion: { en: 'Add a question', zh: '带个问题', ru: 'Задать вопрос', es: 'Añadir una pregunta' },
  removeQuestion: { en: 'Remove question', zh: '移除问题', ru: 'Убрать вопрос', es: 'Quitar pregunta' },
  questionHint: { en: 'I played Beastmaster. At 30:32, should I have saved Roar?', zh: '比如，我玩兽王，30:32 那波该留吼吗？', ru: 'Я на Beastmaster. Стоило ли поберечь рёв на 30:32?', es: 'Jugué con Beastmaster. ¿Debí guardar el rugido en 30:32?' },
  ask: { en: 'Ask the coach', zh: '问教练', ru: 'Спросить тренера', es: 'Preguntar al coach' },
  firstQuestion: { en: 'Question first', zh: '先答你的问题', ru: 'Сначала ваш вопрос', es: 'Primero tu pregunta' },
  matchShort: { en: 'Match ID or link', zh: '比赛 ID 或比赛链接', ru: 'ID матча или ссылка', es: 'ID o enlace de partida' },
  accountShort: { en: 'Friend code or profile link', zh: '好友码或个人资料链接', ru: 'Код друга или профиль', es: 'Código de amigo o perfil' },
  full: { en:'Full review', zh:'完整复盘', ru:'Полный разбор', es:'Análisis completo' },
  review: { en: 'Review', zh: '开始复盘', ru: 'Разобрать', es: 'Analizar' },
  clearInput: { en: 'Clear input', zh: '清空输入', ru: 'Очистить поле', es: 'Borrar texto' },
  invalidMatch: { en: 'That does not look like a match ID.', zh: '这看起来不是一个比赛 ID。', ru: 'Это не похоже на ID матча.', es: 'Eso no parece un ID de partida.' },
  tryExample: { en: 'Try an example', zh: '试试示例', ru: 'Попробовать пример', es: 'Prueba un ejemplo' },
  liveSample: { en: 'Sample review', zh: '查看真实复盘样本', ru: 'Пример разбора', es: 'Análisis de ejemplo' },
  detectedMatch: { en: 'Detected match #{id}', zh: '已识别为比赛 #{id}', ru: 'Распознан матч #{id}', es: 'Partida #{id} detectada' },
  detectedAccount: { en: 'Detected Steam account {id} — opens recent games', zh: '已识别为 Steam 账号 {id}，将打开最近比赛', ru: 'Распознан аккаунт Steam {id} — откроются недавние игры', es: 'Cuenta de Steam {id} detectada — abre partidas recientes' },
  accountPlaceholder: { en: 'Friend code, SteamID64 or profile link', zh: '好友码、SteamID64 或个人资料链接', ru: 'Код друга, SteamID64 или ссылка на профиль', es: 'Código de amigo, SteamID64 o enlace de perfil' },
  showRecent: { en: 'Show my games', zh: '列出我的比赛', ru: 'Показать матчи', es: 'Ver mis partidas' },
  invalidAccount: { en: 'That is not a friend code. In Dota 2 or Steam, open your profile: the friend code is the number under your name.', zh: '这不是好友码。在 Dota 2 或 Steam 里打开你的个人资料，名字下面那串数字就是好友码。', ru: 'Это не код друга. Откройте профиль в Dota 2 или Steam — число под ником и есть код друга.', es: 'Eso no es un código de amigo. Abre tu perfil en Dota 2 o Steam: el código de amigo es el número debajo de tu nombre.' },
  vanity: { en: 'We couldn’t find that Steam profile. Paste your friend code or a steamcommunity.com/profiles/… link instead.', zh: '暂时无法解析这条自定义的 Steam 链接。请改贴好友码，或 steamcommunity.com/profiles/… 形式的链接。', ru: 'Не удалось найти этот профиль Steam. Вставьте код друга или ссылку вида steamcommunity.com/profiles/…', es: 'No encontramos ese perfil de Steam. Pega tu código de amigo o un enlace de steamcommunity.com/profiles/…' },
  resolvingVanity: { en: 'Looking up Steam URL…', zh: '正在解析 Steam 自定义链接…', ru: 'Поиск ссылки Steam…', es: 'Buscando enlace de Steam…' },
  modeLabel: { en: 'What are you pasting?', zh: '你要输入什么？', ru: 'Что вы вставляете?', es: '¿Qué vas a pegar?' },
  modeMatch: { en: 'Match', zh: '比赛', ru: 'Матч', es: 'Partida' },
  modeAccount: { en: 'Friend code', zh: '好友码', ru: 'Код друга', es: 'Código de amigo' },
  help: { en: 'Where do I find it?', zh: '在哪里找？', ru: 'Где найти?', es: '¿Dónde lo encuentro?' },
  matchHelp: {
    en: 'Open your Dota 2 profile and pick a recent match. Copy its match ID, or paste a match link from OpenDota, Dotabuff or STRATZ.',
    zh: '在 Dota 2 个人资料里打开一场近期比赛，复制比赛 ID。也可以粘贴 OpenDota、Dotabuff 或 STRATZ 的比赛链接。',
    ru: 'Откройте недавний матч в профиле Dota 2 и скопируйте его ID. Подойдёт и ссылка на матч с OpenDota, Dotabuff или STRATZ.',
    es: 'Abre una partida reciente en tu perfil de Dota 2 y copia su ID. También puedes pegar el enlace de OpenDota, Dotabuff o STRATZ.',
  },
  accountHelp: {
    en: 'Copy the number under your name in your Dota 2 profile. Looking up a player does not link their account.',
    zh: '在 Dota 2 个人资料里复制昵称下方的数字。查询玩家不会绑定账号。',
    ru: 'Скопируйте число под ником в профиле Dota 2. Поиск игрока не привязывает аккаунт.',
    es: 'Copia el número bajo tu nombre en el perfil de Dota 2. Buscar a un jugador no vincula su cuenta.',
  },
  privacy: { en: 'Public match history', zh: '查看公开比赛记录', ru: 'Публичные матчи', es: 'Historial público' },
  useCode: { en: 'Use as a friend code', zh: '用这个好友码查玩家', ru: 'Искать по коду друга', es: 'Usar como código de amigo' },
} satisfies Record<string, Bi>;

export const GameLookup: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { lang, L } = useLang();
  const { mode, setMode, value, setValue, inputRef, account, busy, detected, error, submit,
    detail, setDetail, question, perspective } = useGameLookup();
  const clock = questionClock(question);
  const hero = perspective && heroByKey(perspective);
  const [help, setHelp] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const uid = useId();
  const navigate = useNavigate();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const placeholder = L(mode === 'match' ? T.placeholder : T.accountPlaceholder);

  // Watch the input itself, since the translated submit button and DSH panel
  // each change the space available independently of the window width.
  useEffect(() => {
    if (!inputRef.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < 438);
    });
    observer.observe(inputRef.current);
    return () => observer.disconnect();
  }, [inputRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const el = document.activeElement as HTMLElement | null;
      if (el?.isContentEditable || el?.closest('input, textarea, select, [role="dialog"]')) return;
      e.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.scrollIntoView?.({ block: 'center' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inputRef]);

  const switchMode = (next: LookupMode) => {
    setMode(next);
    setHelp(false);
  };
  const canBeFriendCode = detected.kind === 'match' && parseAccountInput(value).ok;
  return (
    <div className={compact ? 'hm-lookup ck-lookup' : 'hm-lookup'} data-state={detected.kind}>
      <div className="hm-mode" role="radiogroup" aria-label={L(T.modeLabel)} onKeyDown={e => moveSelection(e, ['match', 'account'] as const, switchMode)}>
        {(['match', 'account'] as const).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} tabIndex={mode === m ? 0 : -1}
            data-mode={m} onClick={() => { switchMode(m); inputRef.current?.focus(); }}>
            {m === 'match' ? <Swords size={16} /> : <User size={16} />}
            {L(m === 'match' ? T.modeMatch : T.modeAccount)}
          </button>
        ))}
      </div>
      <form className={compact ? 'cx-search hm-ford ck-search' : 'cx-search hm-ford'} onSubmit={submit}>
        <Search className="hm-ford-icon" size={20} />
        <input ref={inputRef} aria-label={placeholder} value={value} autoComplete="off" maxLength={1000}
          placeholder={narrow ? L(mode === 'match' ? T.matchShort : T.accountShort) : placeholder}
          aria-invalid={!!error} aria-describedby={`${uid}-hint`} autoCapitalize="off" spellCheck={false}
          onChange={(e) => setValue(e.target.value)} />
        {value && (
          <button type="button" className="cx-input-clear" aria-label={L(T.clearInput)}
            onClick={() => { setValue(''); inputRef.current?.focus(); }}>
            <X size={17} />
          </button>
        )}
        {detail != null && <div className="hm-question">
          <textarea autoFocus rows={2} maxLength={500} autoComplete="off" value={detail}
            aria-label={L(T.addQuestion)} placeholder={L(T.questionHint)}
            onChange={e=>setDetail(e.target.value)} onKeyDown={e=>{
              if(e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}/>
          <button type="button" className="hm-help" aria-label={L(T.removeQuestion)}
            onClick={()=>{setDetail(null);inputRef.current?.focus();}}><X size={17}/></button>
        </div>}
        <button type="submit" className="hm-submit" disabled={busy}>
          {busy ? L(T.resolvingVanity) : L(account ? T.showRecent : question ? T.ask : T.review)}
          <ArrowRight size={18} />
        </button>
      </form>
      <div className="hm-status-row">
        <div id={`${uid}-hint`} className="hm-status" aria-live="polite">
          {error ? <p className="cx-err" role="alert">{L(T[error])}</p>
            : detected.kind === 'match' ? (
              <>
                <span>{L(T.detectedMatch).replace('{id}', detected.id)}</span>
                {hero && <strong>{lang==='zh'?hero.nameZh:hero.nameEn}</strong>}
                {!question && <strong className="hm-target">{L(T.full)}</strong>}
                {question && <strong className="hm-target">{L(T.firstQuestion)}{clock && <> · <time>{clock.clock}</time></>}</strong>}
                {detail==null && !question && <button type="button" className="hm-example hm-add"
                  onClick={()=>setDetail('')}>{L(T.addQuestion)}</button>}
                {canBeFriendCode && <button type="button" className="hm-example" onClick={() => {
                  switchMode('account');
                  inputRef.current?.focus();
                }}>{L(T.useCode)}</button>}
              </>
            ) : detected.kind === 'account' ? L(T.detectedAccount).replace('{id}', detected.id)
              : account ? L(T.privacy)
                : <><span>{L(T.tryExample)}</span>
                  <button type="button" className="hm-example" onClick={() => {
                    // A passive link to a known replay never starts a paid review.
                    navigate(`/r/9100904020?hero=beastmaster&lang=${lang}`);
                  }}>9100904020</button></>}
        </div>
        {inDsh || compact ? (
          <Link to={`/r/9100904020?hero=beastmaster&lang=${lang}`} className="hm-sample-link">{L(T.liveSample)}</Link>
        ) : (
          <button type="button" className="hm-help" aria-expanded={help} aria-controls={`${uid}-help`}
            onClick={() => setHelp(!help)}><CircleHelp size={15} />{L(T.help)}</button>
        )}
      </div>
      <p id={`${uid}-help`} className="hm-lookup-help" hidden={!help}>{L(account ? T.accountHelp : T.matchHelp)}</p>
    </div>
  );
};

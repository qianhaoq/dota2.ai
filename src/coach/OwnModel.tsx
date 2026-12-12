import React, { useEffect, useState } from 'react';
import { trackEvent } from '../services/analytics';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { isValidDeepSeekKey, useByokKey } from '../agent/byokStore';
import { DSH_DOWNLOAD_URL, GROK_BOT_URL } from './accessSnippets';
import { useLang } from './ui';
import type { Bi } from './types';

/**
 * The same coach on the reader's own model:
 * 1) Inline Web DeepSeek BYOK (ADR-008): paste your own DeepSeek API key right in the browser
 *    (`sessionStorage` by default, optional `localStorage`), run immediately over SSE with results
 *    saved strictly in browser storage and key never stored on server or exposed to any LLM.
 * 2) DSH desktop app (`@qianhaoq/dsh-dota2ai`) or external agent over MCP/CLI.
 * Inside DSH there is nothing to point at: the reader is there already.
 */
const T = {
  downloadCta: { en: 'Download DeepSeek Harness', zh: '下载 DeepSeek Harness', ru: 'Скачать DeepSeek Harness', es: 'Descargar DeepSeek Harness' },
  grokCta: { en: 'Use Grok Bot', zh: '使用 Grok Bot', ru: 'Открыть Grok Bot', es: 'Usar Grok Bot' },
  agent: { en: 'or use CLI / MCP (Claude Code, Codex…)', zh: '或通过 CLI / MCP 接入（Claude Code、Codex…）', ru: 'или через CLI / MCP (Claude Code, Codex…)', es: 'o usa CLI / MCP (Claude Code, Codex…)' },
  refusedLead: { en: "Don't want to wait?", zh: '不想等？', ru: 'Не хотите ждать?', es: '¿No quieres esperar?' },
  dailyLead: { en: "Today's free reviews on dota2.ai are used up.", zh: '今天 dota2.ai 的免费复盘名额用完了。', ru: 'Бесплатные разборы на dota2.ai на сегодня закончились.', es: 'Se agotaron los análisis gratuitos de hoy en dota2.ai.' },
  callerDailyLead: { en: "You've used today's 2 free reviews.", zh: '你今日的 2 次免费复盘额度已用完。', ru: 'Вы использовали 2 бесплатных разбора на сегодня.', es: 'Ya usaste tus 2 análisis gratuitos de hoy.' },
  refusedBody: {
    en: 'Paste your own DeepSeek API key below or switch to DeepSeek Harness — no queue, no daily limit. You can also access dota2.ai via Grok Bot or CLI / MCP.',
    zh: '在下方填入自己的 DeepSeek API Key 或使用 DeepSeek Harness 即可继续复盘——不排队、不限次。也可以通过 Grok Bot 或 CLI / MCP 使用 dota2.ai。',
    ru: 'Вставьте свой ключ DeepSeek API ниже или перейдите в DeepSeek Harness — без очереди и дневного лимита. Также доступны Grok Bot и CLI / MCP.',
    es: 'Pega tu propia clave de DeepSeek API abajo o pásate a DeepSeek Harness — sin colas ni límite diario. También puedes usar dota2.ai mediante Grok Bot o CLI / MCP.',
  },
  refusedBodyNoByok: {
    en: 'Continue in DeepSeek Harness on your own model — no queue, no daily limit. You can also access dota2.ai via Grok Bot or CLI / MCP.',
    zh: '可下载 DeepSeek Harness 用自己的模型继续复盘——不排队、不限次。也可以通过 Grok Bot 或 CLI / MCP 使用 dota2.ai。',
    ru: 'Продолжите в DeepSeek Harness на своей модели — без очереди и дневного лимита. Также доступны Grok Bot и CLI / MCP.',
    es: 'Continúa en DeepSeek Harness con tu propio modelo — sin colas ni límite diario. También puedes usar dota2.ai mediante Grok Bot o CLI / MCP.',
  },
  refusedCta: { en: 'Set up DSH', zh: '3 步安装 DSH', ru: 'Установить DSH', es: 'Instalar DSH' },
  thenAsk: { en: 'Then ask it:', zh: '装好后问它：', ru: 'Затем спросите:', es: 'Luego pregúntale:' },
  waitingBody: {
    en: 'Next time, skip the wait: run the same review in the DeepSeek Harness desktop app on your own DeepSeek key, with no queue and no daily limit.',
    zh: '下次不想排队？下载 DeepSeek Harness 桌面端，用你自己的 DeepSeek Key 跑同样的复盘，不排队、不限次。',
    ru: 'В следующий раз без ожидания: тот же разбор работает в десктопном DeepSeek Harness на вашем ключе DeepSeek, без очереди и лимита.',
    es: 'La próxima vez, evita la espera: ejecuta el mismo análisis en la app de escritorio DeepSeek Harness con tu propia clave de DeepSeek, sin colas y sin límite diario.',
  },
  byokTitle: { en: 'Use your own DeepSeek API key', zh: '直接使用你自己的 DeepSeek API Key', ru: 'Использовать свой ключ DeepSeek API', es: 'Usa tu propia clave de DeepSeek API' },
  byokPlaceholder: { en: 'sk-...', zh: '输入 sk-...（仅存于本机浏览器）', ru: 'sk-... (хранится только локально)', es: 'sk-... (solo se guarda en tu navegador)' },
  byokRemember: { en: 'Remember in this browser', zh: '记住在本浏览器（否则关闭标签页自动清除）', ru: 'Запомнить в этом браузере', es: 'Recordar en este navegador' },
  byokSaveAndRun: { en: 'Save & run', zh: '保存并继续', ru: 'Сохранить и запустить', es: 'Guardar y ejecutar' },
  byokSave: { en: 'Save key', zh: '保存 Key', ru: 'Сохранить ключ', es: 'Guardar clave' },
  byokClear: { en: 'Clear key', zh: '清除 Key', ru: 'Удалить ключ', es: 'Borrar clave' },
  byokChange: { en: 'Change key', zh: '更换 Key', ru: 'Сменить ключ', es: 'Cambiar clave' },
  byokActive: { en: 'Using your DeepSeek key', zh: '当前使用自有 DeepSeek Key', ru: 'Используется ваш ключ DeepSeek', es: 'Usando tu clave de DeepSeek' },
  byokRetry: { en: 'Retry with your key', zh: '用自有 Key 重试', ru: 'Повторить со своим ключом', es: 'Reintentar con tu clave' },
  byokInvalid: {
    en: 'Enter a valid DeepSeek API key starting with sk-.',
    zh: '请输入以 sk- 开头的有效 DeepSeek API Key。',
    ru: 'Введите корректный ключ DeepSeek API, начинающийся с sk-.',
    es: 'Introduce una clave válida de DeepSeek API que empiece por sk-.',
  },
  byokPrivacy: {
    en: 'Stored only in your browser and forwarded in memory through dota2.ai strictly to authenticate with api.deepseek.com (including optional DeepSeek web search) — never stored on our server, never logged, never passed to the model, and reviews stay strictly in your browser.',
    zh: '仅保存在你的浏览器本地，请求时经 dota2.ai 内存临时转发且仅用于向 api.deepseek.com 鉴权（含可选的 DeepSeek 联网检索）——绝不落盘服务器、绝不写日志、绝不暴露给大模型上下文，复盘结果也仅保存在本机浏览器。',
    ru: 'Хранится только в браузере и передаётся в памяти через dota2.ai строго для авторизации в api.deepseek.com (включая опциональный веб-поиск DeepSeek) — не сохраняется на сервере, не логируется и не передаётся модели; разборы остаются локально.',
    es: 'Se guarda solo en tu navegador y se reenvía en memoria a través de dota2.ai únicamente para autenticarse con api.deepseek.com (incluida la búsqueda web opcional de DeepSeek): nunca se almacena en el servidor, nunca se registra, nunca se envía al modelo y los análisis permanecen solo en tu navegador.',
  },
  byokGetKey: { en: 'Get DeepSeek key', zh: '获取 DeepSeek Key', ru: 'Получить ключ DeepSeek', es: 'Obtener clave de DeepSeek' },
  byokToggle: { en: 'Use my DeepSeek API key', zh: '使用自有 DeepSeek Key', ru: 'Свой ключ DeepSeek API', es: 'Usar mi clave de DeepSeek API' },
};

const ASK: Bi = {
  en: 'Review my Dota 2 match {id}',
  zh: '复盘我的 Dota 2 比赛 {id}',
  ru: 'Разбери мой матч Dota 2 {id}',
  es: 'Analiza mi partida de Dota 2 {id}',
};

export const DSH_ANCHOR = '/developers#ways-dsh';
export const DEEPSEEK_KEYS_URL = 'https://platform.deepseek.com/api_keys';

/**
 * Inline browser-local DeepSeek API key manager.
 * Hidden inside DSH (where DSH's own configured host model is already used).
 */
export const ByokKeyPanel: React.FC<{
  compact?: boolean;
  onSaved?: () => void;
}> = ({ compact = false, onSaved }) => {
  const { L } = useLang();
  const runtime = useDota2AiRuntime();
  const { key, masked, persist, save, clear } = useByokKey();
  const [draft, setDraft] = useState('');
  const [remember, setRemember] = useState(persist);
  const [editing, setEditing] = useState(!key);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEditing(!key);
    setRemember(persist);
  }, [key, persist]);

  if (runtime.surface === 'dsh') return null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!isValidDeepSeekKey(cleaned)) {
      setError(L(T.byokInvalid));
      return;
    }
    save(cleaned, remember);
    setDraft('');
    setError(null);
    setEditing(false);
    trackEvent('byok_key_saved', { persist: remember });
    onSaved?.();
  };

  if (key && !editing) {
    return (
      <div className={`om-byok is-active${compact ? ' is-compact' : ''}`}>
        <div className="om-byok-row">
          <span className="om-byok-status">
            {L(T.byokActive)} <code className="om-byok-mask">{masked}</code>
          </span>
          <div className="om-byok-actions">
            {onSaved && (
              <button type="button" className="om-byok-btn is-primary" onClick={() => onSaved()}>
                {L(T.byokRetry)}
              </button>
            )}
            <button type="button" className="om-byok-btn" onClick={() => setEditing(true)}>
              {L(T.byokChange)}
            </button>
            <button
              type="button"
              className="om-byok-btn is-danger"
              onClick={() => {
                clear();
                setEditing(true);
                trackEvent('byok_key_cleared', {});
              }}
            >
              {L(T.byokClear)}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form className={`om-byok${compact ? ' is-compact' : ''}`} onSubmit={submit}>
      <div className="om-byok-head">
        <strong>{L(T.byokTitle)}</strong>
        <a href={DEEPSEEK_KEYS_URL} target="_blank" rel="noopener noreferrer" className="om-byok-get">
          {L(T.byokGetKey)} ↗
        </a>
      </div>
      <div className="om-byok-input-row">
        <input
          type="password"
          value={draft}
          onChange={(e) => { setDraft(e.target.value); if (error) setError(null); }}
          placeholder={L(T.byokPlaceholder)}
          autoComplete="new-password"
          data-1p-ignore="true"
          data-lpignore="true"
          spellCheck={false}
          aria-label={L(T.byokTitle)}
          className="om-byok-input"
        />
        <button type="submit" className="om-byok-btn is-primary">
          {L(onSaved ? T.byokSaveAndRun : T.byokSave)}
        </button>
        {key && (
          <button type="button" className="om-byok-btn" onClick={() => { setEditing(false); setError(null); setDraft(''); }}>
            ×
          </button>
        )}
      </div>
      <label className="om-byok-remember">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        <span>{L(T.byokRemember)}</span>
      </label>
      {error && <p className="om-byok-err" role="alert">{error}</p>}
      <p className="om-byok-privacy">{L(T.byokPrivacy)}</p>
    </form>
  );
};

/**
 * Compact proactive toggle on the match start screen: lets power users enter/clear their
 * DeepSeek API key at any time without waiting to hit a daily cap.
 */
export const ByokKeyBar: React.FC<{ onSaved?: () => void }> = ({ onSaved }) => {
  const { L } = useLang();
  const runtime = useDota2AiRuntime();
  const { key } = useByokKey();
  const [open, setOpen] = useState(false);

  if (runtime.surface === 'dsh') return null;

  if (!key && !open) {
    return (
      <div className="om-byok-bar">
        <button type="button" className="om-byok-link" onClick={() => setOpen(true)}>
          {L(T.byokToggle)}
        </button>
      </div>
    );
  }
  return (
    <div className="om-byok-bar">
      <ByokKeyPanel compact onSaved={onSaved} />
    </div>
  );
};

/**
 * `where`: 'waiting' — under a review this site is writing; 'refused' — this site's model said no for now
 * (`daily`: because the day's reviews are used up; `callerDaily`: because this browser's free daily quota
 * is used up); 'chat' — a follow-up was refused. `matchId`: the game the reader wanted, said in the prompt
 * to give DSH. `onByokReady`: called right after saving a DeepSeek key so the caller can retry immediately.
 */
export const OwnModelCallout: React.FC<{
  where: 'refused' | 'chat' | 'waiting';
  daily?: boolean;
  callerDaily?: boolean;
  byokSupported?: boolean;
  matchId?: string;
  onByokReady?: () => void;
}> = ({ where, daily = false, callerDaily = false, byokSupported = true, matchId, onByokReady }) => {
  const { L } = useLang();
  const runtime = useDota2AiRuntime();
  if (runtime.surface === 'dsh') return null;
  const click = (to: 'dsh' | 'agent' | 'grok') => trackEvent('own_model_cta', { where, to, ...(daily || callerDaily ? { daily: true } : {}) });
  if (where === 'waiting') {
    return (
      <div className="om-callout is-waiting" role="note">
        <p className="om-body">{L(T.waitingBody)}</p>
        <p className="om-links">
          <a href={DSH_ANCHOR} className="om-cta" onClick={() => click('dsh')}>{L(T.refusedCta)} →</a>
          <a href={GROK_BOT_URL} target="_blank" rel="noopener noreferrer" className="om-dl" onClick={() => click('grok')}>{L(T.grokCta)} ↗</a>
        </p>
      </div>
    );
  }
  const lead = callerDaily ? T.callerDailyLead : daily ? T.dailyLead : T.refusedLead;
  return (
    <div className="om-callout is-refused" role="note">
      <p className="om-lead"><strong>{L(lead)}</strong></p>
      <p className="om-body">{L(byokSupported ? T.refusedBody : T.refusedBodyNoByok)}</p>
      {byokSupported && <ByokKeyPanel compact={where === 'chat'} onSaved={onByokReady} />}
      {matchId && <p className="om-ask"><span>{L(T.thenAsk)}</span> <q>{L(ASK).replace('{id}', matchId)}</q></p>}
      <p className="om-links">
        <a href={DSH_ANCHOR} className="om-cta" onClick={() => click('dsh')}>{L(T.refusedCta)} →</a>
        <a href={DSH_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="om-dl" onClick={() => click('dsh')}>{L(T.downloadCta)} ↗</a>
        <a href={GROK_BOT_URL} target="_blank" rel="noopener noreferrer" className="om-dl" onClick={() => click('grok')}>{L(T.grokCta)} ↗</a>
        <a href="/developers#ways" className="om-alt" onClick={() => click('agent')}>{L(T.agent)}</a>
      </p>
    </div>
  );
};

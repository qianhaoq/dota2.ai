import React, { useEffect, useRef, useState } from 'react';
import { moveSelection } from './selectionKeys';
import { Sliders } from './Icons';
import { createPortal } from 'react-dom';
import { trackEvent } from '../services/analytics';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import {
  BYOK_PROVIDERS,
  type ByokProviderId,
  getByokProvider,
  isValidByokKey,
  isValidByokModel,
  useByokKey,
} from '../agent/byokStore';
import { DSH_DOWNLOAD_URL, dshPackage, GROK_BOT_URL, dshDesktopPrompt } from './accessSnippets';
import { useDshVersion } from './useDshVersion';
import { useTheme } from './themeStore';
import { useLang } from './ui';
import { LimitNotice, modelLimit, type Limit } from './ModelLimit';
import type { Bi } from './types';

/**
 * The same coach on the reader's own model:
 * 1) Recommended: DeepSeek Harness (DSH) desktop app (`@qianhaoq/dsh-dota2ai`) running locally on
 *    whatever host models the user configured in DSH, with local `.dem` parsing and persistent coach memory.
 * 2) Inline Web BYOK (ADR-003 & ADR-008): connect your own key from DeepSeek or an allowlisted
 *    OpenAI-compatible provider (OpenRouter, SiliconFlow, Zhipu GLM, Moonshot Kimi, Alibaba Qwen).
 *    Stored strictly in browser storage, forwarded in memory to hardcoded HTTPS endpoints only.
 * 3) Site default fallback: DeepSeek (`deepseek-flash`), zero setup.
 */
const T = {
  alternatives: { en:'Other ways to continue',zh:'换个模型继续',ru:'Другие способы продолжить',es:'Otras formas de continuar' },
  costs: {en:'Your provider may charge for use.',zh:'使用自己的模型可能产生费用。',ru:'Провайдер может взимать плату за запросы.',es:'Tu proveedor puede cobrar por el uso.'},
  downloadCta: { en: 'Download DeepSeek Harness', zh: '下载 DeepSeek Harness', ru: 'Скачать DeepSeek Harness', es: 'Descargar DeepSeek Harness' },
  grokCta: { en: 'Use Grok Bot', zh: '使用 Grok Bot', ru: 'Открыть Grok Bot', es: 'Usar Grok Bot' },
  agent: { en: 'or use CLI / MCP (Claude Code, Codex…)', zh: '或通过 CLI / MCP 接入（Claude Code、Codex…）', ru: 'или через CLI / MCP (Claude Code, Codex…)', es: 'o usa CLI / MCP (Claude Code, Codex…)' },
  refusedLead: { en: "Don't want to wait?", zh: '不想等？', ru: 'Не хотите ждать?', es: '¿No quieres esperar?' },
  refusedBody: {
    en: 'Switch to DeepSeek Harness (recommended) or connect your own model API key below (DeepSeek, OpenRouter, SiliconFlow, GLM, Kimi, Qwen) — no queue, no daily limit.',
    zh: '推荐切到 DeepSeek Harness 桌面端，或在下方接入你自己的模型 API Key（支持 DeepSeek、OpenRouter、硅基流动、智谱、Kimi、通义千问）——不排队、不限次。',
    ru: 'Перейдите в DeepSeek Harness (рекомендуется) или подключите свой API-ключ ниже (DeepSeek, OpenRouter, SiliconFlow, GLM, Kimi, Qwen) — без очередей и лимитов.',
    es: 'Pásate a DeepSeek Harness (recomendado) o conecta tu propia clave API abajo (DeepSeek, OpenRouter, SiliconFlow, GLM, Kimi, Qwen): sin colas ni límite diario.',
  },
  refusedBodyNoByok: {
    en: 'Continue in DeepSeek Harness on your own model — no queue, no daily limit. You can also access dota2.ai via Grok Bot or CLI / MCP.',
    zh: '推荐下载 DeepSeek Harness 用自己的模型继续复盘——不排队、不限次。也可以通过 Grok Bot 或 CLI / MCP 使用 dota2.ai。',
    ru: 'Продолжите в DeepSeek Harness на своей модели — без очереди и дневного лимита. Также доступны Grok Bot и CLI / MCP.',
    es: 'Continúa en DeepSeek Harness con tu propio modelo — sin colas ni límite diario. También puedes usar dota2.ai mediante Grok Bot o CLI / MCP.',
  },
  refusedCta: { en: 'Set up DSH', zh: '3 步安装 DSH', ru: 'Установить DSH', es: 'Instalar DSH' },
  thenAsk: { en: 'Then ask it:', zh: '装好后问它：', ru: 'Затем спросите:', es: 'Luego pregúntale:' },
  waitingBody: {
    en: 'Next time, skip the wait: run dota2.ai in DeepSeek Harness on your own model — zero queue, no daily limit, and persistent local match memory.',
    zh: '下次不想排队？推荐在 DeepSeek Harness 桌面端使用 dota2.ai——直连你自己的模型、不排队不限次，还支持本地录像与跨场记忆。',
    ru: 'В следующий раз без ожидания: запускайте dota2.ai в DeepSeek Harness на своей модели — без очередей, без лимитов и с локальной памятью матчей.',
    es: 'La próxima vez, evita la espera: ejecuta dota2.ai en DeepSeek Harness con tu propio modelo — sin colas, sin límite diario y con memoria local.',
  },
  byokTitle: { en: 'Connect your own model (BYOK)', zh: '接入你自己的模型（BYOK）', ru: 'Подключить свою модель (BYOK)', es: 'Conecta tu propio modelo (BYOK)' },
  byokDeepSeekAria: { en: 'Use your own DeepSeek API key', zh: '使用自有 DeepSeek API Key', ru: 'Использовать свой ключ DeepSeek API', es: 'Usa tu propia clave de DeepSeek API' },
  byokProviderLabel: { en: 'Provider (allowlisted HTTPS)', zh: '模型服务商（白名单直连）', ru: 'Провайдер (белый список HTTPS)', es: 'Proveedor (lista blanca HTTPS)' },
  byokModelLabel: { en: 'Model ID', zh: '模型名称', ru: 'ID модели', es: 'ID del modelo' },
  byokModelPlaceholder: { en: 'Default or custom model ID', zh: '默认或输入兼容模型 ID', ru: 'По умолчанию или ID модели', es: 'Por defecto o ID de modelo' },
  byokPlaceholder: { en: 'sk-...', zh: '输入 API Key（仅存于本机浏览器）', ru: 'sk-... (хранится только локально)', es: 'sk-... (solo se guarda en tu navegador)' },
  byokRemember: { en: 'Remember in this browser', zh: '记住在本浏览器（否则关闭标签页自动清除）', ru: 'Запомнить в этом браузере', es: 'Recordar en este navegador' },
  byokSaveAndRun: { en: 'Save & run', zh: '保存并继续', ru: 'Сохранить и запустить', es: 'Guardar y ejecutar' },
  byokSave: { en: 'Save model', zh: '保存配置', ru: 'Сохранить', es: 'Guardar' },
  byokClear: { en: 'Clear key', zh: '清除 Key', ru: 'Удалить ключ', es: 'Borrar clave' },
  byokChange: { en: 'Change model', zh: '更换模型', ru: 'Сменить модель', es: 'Cambiar modelo' },
  byokActive: { en: 'Using your own model', zh: '当前使用自有模型', ru: 'Используется ваша модель', es: 'Usando tu propio modelo' },
  byokRetry: { en: 'Retry with your key', zh: '用自有模型重试', ru: 'Повторить со своим ключом', es: 'Reintentar con tu clave' },
  byokInvalidKey: {
    en: 'Enter a valid API key for the selected provider (e.g. sk-...).',
    zh: '请输入当前服务商有效的 API Key（例如 sk-... 或对应令牌格式）。',
    ru: 'Введите корректный ключ API для выбранного провайдера.',
    es: 'Introduce una clave API válida para el proveedor seleccionado.',
  },
  byokInvalidModel: {
    en: 'Model ID contains invalid characters or looks like a secret.',
    zh: '模型 ID 格式无效（不能包含空格、链接或密钥）。',
    ru: 'Некорректный ID модели.',
    es: 'El ID del modelo no es válido.',
  },
  byokPrivacy: {
    en: 'Your key and reviews stay in this browser. For each request, dota2.ai passes the key over HTTPS to your chosen provider without saving or logging it. Your provider may charge for usage.',
    zh: '密钥和复盘结果只保存在这个浏览器里。每次请求时，dota2.ai 通过 HTTPS 把密钥转发给你选的服务商，服务器不保存密钥，也不写入日志。服务商可能按用量收费。',
    ru: 'Ключ и разборы хранятся только в этом браузере. При запросе dota2.ai передаёт ключ выбранному провайдеру по HTTPS, не сохраняя его на сервере или в журналах. Возможна плата по тарифу провайдера.',
    es: 'La clave y los análisis se guardan solo en este navegador. En cada solicitud, dota2.ai envía la clave por HTTPS al proveedor elegido sin guardarla en el servidor ni en los registros. El proveedor puede cobrar por el uso.',
  },
  byokGetKey: { en: 'Get key', zh: '获取 Key', ru: 'Получить ключ', es: 'Obtener clave' },
  byokToggle: { en: 'Use my own model / API key', zh: '接入自有模型 / API Key', ru: 'Своя модель / API-ключ', es: 'Usar mi propio modelo / clave API' },
  pillFree: { en: 'DeepSeek · Free', zh: 'DeepSeek · 免费', ru: 'DeepSeek · Бесплатно', es: 'DeepSeek · Gratis' },
  pillByok: { en: 'Own model', zh: '自有模型', ru: 'Своя модель', es: 'Tu modelo' },
  pillAria: { en: 'Model source and DeepSeek Harness settings', zh: '模型来源与 DeepSeek Harness 设置', ru: 'Выбор модели и DeepSeek Harness', es: 'Fuente del modelo y DeepSeek Harness' },
  modalTitle: { en: 'Choose how your AI coach runs', zh: '选择你的 AI 教练运行方式', ru: 'Как запускать ИИ-тренера', es: 'Elige cómo ejecutar tu entrenador IA' },
  modalClose: { en: 'Close', zh: '关闭', ru: 'Закрыть', es: 'Cerrar' },
  dshRecBadge: { en: 'Recommended · Best Experience', zh: '强烈推荐 · 完整体验', ru: 'Рекомендуем · Полный опыт', es: 'Recomendado · Mejor experiencia' },
  dshRecTitle: { en: 'Run inside DeepSeek Harness (Desktop)', zh: '在 DeepSeek Harness 桌面端使用', ru: 'Запускайте в DeepSeek Harness (Десктоп)', es: 'Úsalo en DeepSeek Harness (Escritorio)' },
  dshRecDesc: {
    en: 'Uses your own DSH host models directly with zero queue, automatic local .dem replay scanning, and persistent cross-match coach memory on your machine.',
    zh: '直接调用你在 DSH 配好的任意模型，不排队、不限次，自动读取本机 Steam 录像，并把跨场复盘记忆永久留在你自己的电脑里。',
    ru: 'Напрямую использует модели вашего DSH без очередей, с локальным разбором .dem и постоянной памятью матчей на вашем ПК.',
    es: 'Usa tus propios modelos en DSH sin colas, con análisis local de .dem y memoria persistente en tu equipo.',
  },
  dshCopyPrompt: { en: 'Copy 1-sentence DSH install prompt', zh: '复制一句话安装指令', ru: 'Скопировать команду установки', es: 'Copiar comando de instalación' },
  dshCopied: { en: 'Copied — paste into DSH chat', zh: '已复制 — 粘贴到 DSH 对话框即可', ru: 'Скопировано — вставьте в чат DSH', es: 'Copiado — pégalo en el chat de DSH' },
  fallbackNote: {
    en: 'Without a key, web requests fall back to dota2.ai’s free DeepSeek (deepseek-flash) quota.',
    zh: '不填 Key 时，网页端默认走 dota2.ai 提供的免费 DeepSeek（deepseek-flash）额度。',
    ru: 'Без ключа веб-версия использует бесплатную квоту DeepSeek (deepseek-flash) от dota2.ai.',
    es: 'Sin clave, la web usa la cuota gratuita de DeepSeek (deepseek-flash) de dota2.ai.',
  },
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
 * Inline browser-local multi-provider BYOK manager (DeepSeek + allowlisted OpenAI-compatible providers).
 * Hidden inside DSH (where DSH's own configured host model is already used).
 */
export const ByokKeyPanel: React.FC<{
  compact?: boolean;
  setupOnly?: boolean;
  onSaved?: () => void;
}> = ({ compact = false, setupOnly = false, onSaved }) => {
  const { L } = useLang();
  const runtime = useDota2AiRuntime();
  const { key, provider: savedProvider, providerSpec, model: savedModel, masked, persist, saveConfig, clear } = useByokKey();
  const [provider, setProvider] = useState<ByokProviderId>(savedProvider);
  const [modelInput, setModelInput] = useState<string>(savedModel);
  const [draft, setDraft] = useState('');
  const [remember, setRemember] = useState(persist);
  const [editing, setEditing] = useState(!key);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEditing(!key);
    setRemember(persist);
    // Settings can also change from another panel or browser tab.
    setDraft('');
    setProvider(savedProvider);
    setModelInput(savedModel);
  }, [key, persist, savedProvider, savedModel]);

  if (runtime.surface === 'dsh') return null;

  const activeSpec = getByokProvider(provider) ?? BYOK_PROVIDERS[0];

  const selectProvider = (nextId: ByokProviderId) => {
    const spec = getByokProvider(nextId) ?? BYOK_PROVIDERS[0];
    // Multiple providers accept the same key format. Never carry a key between them.
    if (spec.id !== provider) setDraft('');
    setProvider(nextId);
    setModelInput(spec.defaultModel);
    setError(null);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedKey = draft.trim();
    const cleanedModel = modelInput.trim();
    if (!isValidByokKey(activeSpec.id, cleanedKey)) {
      setError(L(T.byokInvalidKey));
      return;
    }
    if (cleanedModel && !isValidByokModel(cleanedModel)) {
      setError(L(T.byokInvalidModel));
      return;
    }
    const ok = saveConfig({ provider: activeSpec.id, model: cleanedModel || activeSpec.defaultModel, key: cleanedKey }, remember);
    if (!ok) {
      setError(L(T.byokInvalidKey));
      return;
    }
    setDraft('');
    setError(null);
    setEditing(false);
    trackEvent('byok_key_saved', { persist: remember, provider: activeSpec.id });
    onSaved?.();
  };

  if (key && !editing) {
    return (
      <div className={`om-byok is-active${compact ? ' is-compact' : ''}`}>
        <div className="om-byok-row">
          <span className="om-byok-status">
            {L(T.byokActive)} · <strong>{L(providerSpec.label)}</strong>{' '}
            <code className="om-byok-model-tag">{savedModel}</code>
            <code className="om-byok-mask">{masked}</code>
          </span>
          <div className="om-byok-actions">
            {onSaved && !setupOnly && (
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
        <a href={activeSpec.keyUrl} target="_blank" rel="noopener noreferrer" className="om-byok-get">
          {L(T.byokGetKey)} ({L(activeSpec.label)}) ↗
        </a>
      </div>

      <div className="om-byok-providers" role="radiogroup" aria-label={L(T.byokProviderLabel)}
        onKeyDown={e => moveSelection(e, BYOK_PROVIDERS, p => selectProvider(p.id))}>
        {BYOK_PROVIDERS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={provider === p.id}
            tabIndex={provider === p.id ? 0 : -1}
            className={`om-byok-prov${provider === p.id ? ' is-on' : ''}`}
            onClick={() => selectProvider(p.id)}
          >
            {L(p.label)}
          </button>
        ))}
      </div>

      <div className="om-byok-model-row">
        <div className="om-byok-presets" role="group" aria-label={L(T.byokModelLabel)}>
          {activeSpec.models.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={modelInput === m}
              className={`om-byok-preset${modelInput === m ? ' is-on' : ''}`}
              onClick={() => { setModelInput(m); if (error) setError(null); }}
            >
              {m}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={modelInput}
          onChange={(e) => { setModelInput(e.target.value); if (error) setError(null); }}
          placeholder={L(T.byokModelPlaceholder)}
          spellCheck={false}
          aria-label={L(T.byokModelLabel)}
          className="om-byok-input om-byok-model-input"
        />
      </div>

      <div className="om-byok-input-row">
        <input
          type="password"
          value={draft}
          onChange={(e) => { setDraft(e.target.value); if (error) setError(null); }}
          placeholder={activeSpec.id === 'deepseek' ? L(T.byokPlaceholder) : `${activeSpec.keyPlaceholder} (${L(activeSpec.label)})`}
          autoComplete="new-password"
          data-1p-ignore="true"
          data-lpignore="true"
          spellCheck={false}
          aria-label={activeSpec.id === 'deepseek' ? L(T.byokDeepSeekAria) : L(T.byokTitle)}
          className="om-byok-input"
        />
        <button type="submit" className="om-byok-btn is-primary">
          {L(onSaved && !setupOnly ? T.byokSaveAndRun : T.byokSave)}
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
 * Compact proactive toggle on the match start screen: lets power users configure/clear their
 * own model key at any time without waiting to hit a daily cap.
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
 * Topbar Model & DeepSeek Harness switcher: makes own-model BYOK and the recommended DSH desktop
 * workflow one click away from every page without cluttering the header.
 */
export const ModelRuntimeControl: React.FC = () => {
  const { lang, L } = useLang();
  const theme = useTheme();
  const runtime = useDota2AiRuntime();
  const { key, providerSpec } = useByokKey();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const version = useDshVersion(open);
  if (runtime.surface === 'dsh') return null;

  const promptText = dshDesktopPrompt(lang, version);
  const copyDshPrompt = async () => {
    try {
      await navigator.clipboard.writeText(promptText);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
      trackEvent('own_model_cta', { where: 'topbar_modal', to: 'dsh' });
    } catch { /* ignore clipboard refusal */ }
  };

  const modal = open ? (
    <div className="cx-modal-backdrop om-modal-backdrop" data-theme={theme} role="presentation" onClick={() => setOpen(false)}>
      <div
        className="om-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="om-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="om-modal-head">
          <h2 id="om-modal-title">{L(T.modalTitle)}</h2>
          <button type="button" className="om-modal-close" aria-label={L(T.modalClose)} onClick={() => setOpen(false)}>
            ✕
          </button>
        </div>

        <section className="om-modal-dsh">
          <div className="om-modal-dsh-top">
            <span className="om-modal-badge">{L(T.dshRecBadge)}</span>
            <code>{dshPackage(version)}</code>
          </div>
          <h3>{L(T.dshRecTitle)}</h3>
          <p>{L(T.dshRecDesc)}</p>
          <div className="om-modal-dsh-actions">
            <button type="button" className="om-byok-btn is-primary" onClick={() => void copyDshPrompt()}>
              {L(copied ? T.dshCopied : T.dshCopyPrompt)}
            </button>
            <a
              href={DSH_DOWNLOAD_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="om-byok-btn"
              onClick={() => trackEvent('own_model_cta', { where: 'topbar_modal', to: 'dsh' })}
            >
              {L(T.downloadCta)} ↗
            </a>
            <a href={`${DSH_ANCHOR}`} className="om-alt" onClick={() => setOpen(false)}>
              {L(T.refusedCta)} →
            </a>
          </div>
        </section>

        <div className="om-modal-byok">
          <ByokKeyPanel onSaved={() => setOpen(false)} />
        </div>

        <p className="om-modal-foot">{L(T.fallbackNote)}</p>
      </div>
    </div>
  ) : null;

  return (
    <>
      <button
        type="button"
        className={`cx-model-pill${key ? ' is-byok' : ''}`}
        aria-label={L(T.pillAria)}
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Sliders size={17} />
        <span className="cx-model-dot" aria-hidden="true" />
        <span className="cx-model-label">
          {key ? `${L(T.pillByok)} · ${L(providerSpec.label)}` : L(T.pillFree)}
        </span>
      </button>
      {modal && (typeof document !== 'undefined' ? createPortal(modal, document.body) : modal)}
    </>
  );
};

/**
 * `where`: 'waiting' — under a review this site is writing; 'refused' — this site's model said no for now
 * (`daily`: because the day's reviews are used up; `callerDaily`: because this browser's free daily quota
 * is used up); 'chat' — a follow-up was refused. `matchId`: the game the reader wanted, said in the prompt
 * to give DSH. `onByokReady`: called right after saving a key so the caller can retry immediately.
 */
export const OwnModelCallout: React.FC<{
  where: 'refused' | 'chat' | 'waiting';
  limit?: Limit;
  daily?: boolean;
  callerDaily?: boolean;
  byokSupported?: boolean;
  matchId?: string;
  onByokReady?: () => void;
}> = ({ where, daily = false, callerDaily = false, limit, byokSupported = true, matchId, onByokReady }) => {
  const { lang,L } = useLang();
  const runtime = useDota2AiRuntime();
  const cap = limit ?? modelLimit(callerDaily?'caller_daily_cap':daily?'daily_cap':undefined);
  const why = cap && <LimitNotice limit={cap} scope={where==='chat'?'question':'review'} lang={lang}/>;
  if (runtime.surface === 'dsh') return why ?? null;
  const click = (to: 'dsh' | 'agent' | 'grok') => trackEvent('own_model_cta', { where, to, ...(daily || callerDaily ? { daily: true } : {}) });
  if (where === 'waiting') {
    return (
      <div className="om-callout is-waiting" role="note">
        <p className="om-body">{L(T.waitingBody)}</p>
        <p className="om-links">
          <a href={DSH_ANCHOR} className="om-cta" onClick={() => click('dsh')}>{L(T.refusedCta)} →</a>
          <a href={DSH_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="om-dl" onClick={() => click('dsh')}>{L(T.downloadCta)} ↗</a>
          <a href={GROK_BOT_URL} target="_blank" rel="noopener noreferrer" className="om-alt" onClick={() => click('grok')}>{L(T.grokCta)} ↗</a>
        </p>
      </div>
    );
  }
  const options = <>
      {byokSupported && <ByokKeyPanel compact={where === 'chat'} onSaved={onByokReady} />}
      {matchId && <p className="om-ask"><span>{L(T.thenAsk)}</span> <q>{L(ASK).replace('{id}', matchId)}</q></p>}
      <p className="om-links">
        <a href={DSH_ANCHOR} className="om-cta" onClick={() => click('dsh')}>{L(T.refusedCta)} →</a>
        <a href={DSH_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="om-dl" onClick={() => click('dsh')}>{L(T.downloadCta)} ↗</a>
        <a href={GROK_BOT_URL} target="_blank" rel="noopener noreferrer" className="om-dl" onClick={() => click('grok')}>{L(T.grokCta)} ↗</a>
        <a href="/developers#ways" className="om-alt" onClick={() => click('agent')}>{L(T.agent)}</a>
      </p>
    </>;
  if (cap) return (
    <div className="om-callout is-limit">
      {why}
      <details className="om-switch">
        <summary>{L(T.alternatives)}</summary>
        <p>{L(T.costs)}</p>
        {options}
      </details>
    </div>
  );
  return (
    <div className="om-callout is-refused" role="note">
      <p className="om-lead"><strong>{L(T.refusedLead)}</strong></p>
      <p className="om-body">{L(byokSupported ? T.refusedBody : T.refusedBodyNoByok)}</p>
      {options}
    </div>
  );
};

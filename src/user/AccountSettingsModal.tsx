import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { extractVanityName, parseAccountInput } from '../coach/accountInput';
import { fetchPlayerProfile, resolveVanityAccount } from '../coach/api';
import type { Bi } from '../coach/types';
import { SafeImg, useLang } from '../coach/ui';
import { useTheme } from '../coach/themeStore';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { formatRankTier } from './rankTier';
import { MAX_LINKED_ACCOUNTS, type LinkedAccount } from './types';
import {
  bindAccount,
  clearLocalIdentity,
  exportUserData,
  importUserData,
  removeAccount,
  switchPrimaryAccount,
  updateAccountLabel,
  updateAccountProfile,
  useUserState,
} from './userStore';

const T = {
  title: { en: 'My Dota 2 accounts & data', zh: '我的 Dota 2 账号与数据', ru: 'Мои аккаунты Dota 2 и данные', es: 'Mis cuentas y datos de Dota 2' },
  close: { en: 'Close', zh: '关闭', ru: 'Закрыть', es: 'Cerrar' },
  accountsHead: { en: 'Linked accounts', zh: '已绑定账号', ru: 'Привязанные аккаунты', es: 'Cuentas vinculadas' },
  emptyAccounts: {
    en: 'Bind your Steam friend code to open your personal cockpit on the home page, track multi-game habits, and auto-select your hero on match reviews.',
    zh: '绑定你的 Steam 好友码后，首页将变为个人复盘工作台，自动汇总近期习惯快照，并在打开复盘页时自动定位你的英雄。',
    ru: 'Привяжите код друга Steam, чтобы открыть личный кабинет на главной, отслеживать игровые привычки и автоматически выбирать вашего героя.',
    es: 'Vincula tu código de amigo de Steam para abrir tu panel personal en el inicio, seguir tus hábitos entre partidas y seleccionar automáticamente tu héroe en cada análisis.',
  },
  primaryTag: { en: 'Primary', zh: '主账号', ru: 'Основной', es: 'Principal' },
  altTag: { en: 'Linked', zh: '小号', ru: 'Доп.', es: 'Vinculada' },
  setPrimary: { en: 'Set primary', zh: '设为主号', ru: 'Сделать основным', es: 'Marcar como principal' },
  openGames: { en: 'Games', zh: '看比赛', ru: 'Матчи', es: 'Partidas' },
  editLabel: { en: 'Label', zh: '备注', ru: 'Метка', es: 'Etiqueta' },
  saveLabel: { en: 'Save', zh: '保存', ru: 'Сохранить', es: 'Guardar' },
  cancel: { en: 'Cancel', zh: '取消', ru: 'Отмена', es: 'Cancelar' },
  remove: { en: 'Remove', zh: '移除', ru: 'Удалить', es: 'Quitar' },
  addHead: { en: 'Add a Dota 2 account', zh: '添加 Dota 2 账号', ru: 'Добавить аккаунт Dota 2', es: 'Añadir una cuenta de Dota 2' },
  inputPlaceholder: { en: 'Friend code, SteamID64, or Steam/OpenDota link', zh: '好友码、SteamID64 或 Steam/OpenDota 链接', ru: 'Код друга, SteamID64 или ссылка Steam/OpenDota', es: 'Código de amigo, SteamID64 o enlace de Steam/OpenDota' },
  labelPlaceholder: { en: 'Note (optional, e.g. Main / Party)', zh: '备注（选填，如 大号 / 开黑号）', ru: 'Метка (напр. Основной / Смурф)', es: 'Nota (opcional, p. ej. Principal / Grupo)' },
  addBtn: { en: 'Bind account', zh: '绑定账号', ru: 'Привязать', es: 'Vincular cuenta' },
  resolving: { en: 'Looking up…', zh: '解析中…', ru: 'Поиск…', es: 'Buscando…' },
  limitReached: {
    en: 'You have reached the limit of {max} linked accounts. Remove one to add another.',
    zh: '已达到最多 {max} 个关联账号上限，请先移除一个再添加。',
    ru: 'Достигнут лимит в {max} привязанных аккаунтов. Удалите один, чтобы добавить новый.',
    es: 'Has alcanzado el límite de {max} cuentas vinculadas. Quita una para añadir otra.',
  },
  errInvalid: {
    en: 'Enter a Steam friend code (numbers under your Dota 2 name), SteamID64, or profile URL.',
    zh: '请输入 Steam 好友码（Dota 2 资料名字下方的数字）、SteamID64 或个人资料链接。',
    ru: 'Введите код друга Steam, SteamID64 или ссылку на профиль.',
    es: 'Introduce un código de amigo de Steam (el número debajo de tu nombre en Dota 2), un SteamID64 o el enlace de tu perfil.',
  },
  errVanity: {
    en: 'Could not look up that custom Steam URL right now. Paste your friend code or steamcommunity.com/profiles/… instead.',
    zh: '暂时无法解析该自定义 Steam 链接。请改贴好友码或 steamcommunity.com/profiles/… 链接。',
    ru: 'Не удалось найти эту персональную ссылку Steam. Вставьте код друга или ссылку вида steamcommunity.com/profiles/…',
    es: 'No se pudo buscar ese enlace personalizado de Steam ahora mismo. Pega tu código de amigo o un enlace de steamcommunity.com/profiles/….',
  },
  addedOk: { en: 'Bound account #{id}.', zh: '已绑定账号 #{id}。', ru: 'Аккаунт #{id} привязан.', es: 'Cuenta #{id} vinculada.' },
  dataHead: { en: 'Storage & backup', zh: '数据存储与备份', ru: 'Хранение и резервная копия', es: 'Almacenamiento y copia de seguridad' },
  storageLocal: {
    en: 'Saved locally in this browser. Export a JSON backup anytime to transfer your linked accounts and review history to another device.',
    zh: '当前保存在本机浏览器中。你可以随时导出 JSON 备份，在其他设备导入合并你的绑定账号与复盘记录。',
    ru: 'Данные хранятся локально в этом браузере. Экспортируйте JSON, чтобы перенести привязанные аккаунты и историю на другое устройство.',
    es: 'Guardado localmente en este navegador. Exporta una copia JSON cuando quieras para pasar tus cuentas vinculadas y tu historial de análisis a otro dispositivo.',
  },
  storageDsh: {
    en: 'Synced locally with DeepSeek Harness ($DSH_HOME/dota2ai/profile.json). You can still export or import a JSON snapshot anytime.',
    zh: '已与 DeepSeek Harness 本地目录（$DSH_HOME/dota2ai/profile.json）自动同步，也可随时导出或导入 JSON 快照。',
    ru: 'Автоматически синхронизируется с DeepSeek Harness ($DSH_HOME/dota2ai/profile.json). Также доступен экспорт/импорт JSON.',
    es: 'Sincronizado localmente con DeepSeek Harness ($DSH_HOME/dota2ai/profile.json). También puedes exportar o importar un respaldo JSON cuando quieras.',
  },
  exportBtn: { en: 'Export JSON', zh: '导出数据 (JSON)', ru: 'Экспорт JSON', es: 'Exportar JSON' },
  importBtn: { en: 'Import & merge JSON', zh: '导入并合并 (JSON)', ru: 'Импорт JSON', es: 'Importar y combinar JSON' },
  clearBtn: { en: 'Reset local accounts', zh: '清空本机绑定', ru: 'Сбросить аккаунты', es: 'Restablecer cuentas locales' },
  clearConfirm: { en: 'Confirm reset?', zh: '确认清空？', ru: 'Подтвердить сброс?', es: '¿Confirmar restablecimiento?' },
  exportDone: { en: 'Backup downloaded.', zh: '已下载 JSON 备份文件。', ru: 'Резервная копия сохранена.', es: 'Copia de seguridad descargada.' },
  exportFail: { en: 'Could not download the JSON backup in this browser.', zh: '当前浏览器无法导出 JSON 备份文件。', ru: 'Не удалось сохранить резервную копию JSON в этом браузере.', es: 'No se pudo descargar la copia de seguridad JSON en este navegador.' },
  importDone: { en: 'Data imported and merged.', zh: '数据已导入并合并。', ru: 'Данные импортированы и объединены.', es: 'Datos importados y combinados.' },
  importFail: { en: 'That file is not a valid dota2.ai backup JSON.', zh: '该文件不是有效的 dota2.ai 备份 JSON。', ru: 'Файл не является корректной резервной копией dota2.ai.', es: 'Ese archivo no es una copia de seguridad JSON válida de dota2.ai.' },
  importTooLarge: { en: 'Backup file exceeds the 2 MB limit.', zh: '备份文件超过 2 MB 上限。', ru: 'Файл резервной копии превышает лимит 2 МБ.', es: 'El archivo de copia de seguridad supera el límite de 2 MB.' },
  helpSummary: { en: 'Can’t see your recent games?', zh: '看不到你最近的比赛？两步排查', ru: 'Не видно недавние игры?', es: '¿No ves tus partidas recientes?' },
  helpStep1: {
    en: 'Open Dota 2 → Settings → Social → turn on “Expose Public Match Data”.',
    zh: '打开 Dota 2 客户端 → 设置 → 社交 → 勾选「公开比赛数据」（Expose Public Match Data）。',
    ru: 'Откройте Dota 2 → Настройки → Сообщество → включите «Общедоступная история матчей».',
    es: 'Abre Dota 2 → Ajustes → Social → activa «Exponer datos públicos de partidas» (Expose Public Match Data).',
  },
  helpStep2: {
    en: 'Play one match (or wait a few minutes for OpenDota to index), then come back. Binding an account cannot bypass Dota 2’s private match setting.',
    zh: '打完一局（或等待数分钟待 OpenDota 同步）再回来刷新。绑定好友码或登录 Steam 均无法绕过游戏内的私密设置。',
    ru: 'Сыграйте один матч (или подождите пару минут для индексации OpenDota). Привязка аккаунта не открывает скрытую историю матчей.',
    es: 'Juega una partida (o espera unos minutos a que OpenDota la indexe) y vuelve. Vincular una cuenta no anula la configuración privada de Dota 2.',
  },
} satisfies Record<string, Bi>;

export interface AccountSettingsModalProps {
  open: boolean;
  onClose: () => void;
  portalTarget?: Element | null;
}

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export const AccountSettingsModal: React.FC<AccountSettingsModalProps> = ({ open, onClose, portalTarget }) => {
  const { lang, L } = useLang();
  const theme = useTheme();
  const runtime = useDota2AiRuntime();
  const navigate = useNavigate();
  const user = useUserState();
  const titleId = useId();

  const [input, setInput] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const vanityAcRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) {
      vanityAcRef.current?.abort();
      vanityAcRef.current = null;
      setBusy(false);
      setErr(null);
      setStatusMsg(null);
      setEditingId(null);
      setConfirmClear(false);
      return undefined;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(timer);
      vanityAcRef.current?.abort();
      vanityAcRef.current = null;
    };
  }, [open, onClose]);

  if (!open) return null;

  const canAddMore = user.accounts.length < MAX_LINKED_ACCOUNTS;

  const onModalKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const box = modalRef.current;
    if (!box) return;
    const focusables = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      .filter((el) => el.tabIndex >= 0 && el.getAttribute('aria-hidden') !== 'true');
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey) {
      if (!active || active === first || !box.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !box.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErr(null);
    setStatusMsg(null);
    const parsed = parseAccountInput(input);
    let accountId: string | null = null;
    if (parsed.ok) {
      accountId = parsed.accountId;
    } else if (parsed.reason === 'vanity') {
      const vanity = extractVanityName(input);
      if (!vanity) { setErr(L(T.errVanity)); return; }
      vanityAcRef.current?.abort();
      const ac = new AbortController();
      vanityAcRef.current = ac;
      setBusy(true);
      try {
        accountId = await resolveVanityAccount(vanity, ac.signal);
      } finally {
        if (vanityAcRef.current === ac) vanityAcRef.current = null;
        if (!ac.signal.aborted) setBusy(false);
      }
      if (ac.signal.aborted) return;
      if (!accountId) { setErr(L(T.errVanity)); return; }
    } else {
      setErr(L(T.errInvalid));
      return;
    }

    const res = bindAccount(accountId, {
      setPrimary: user.accounts.length === 0,
      label: label.trim() || null,
    });
    if (!res.ok) {
      setErr(res.reason === 'limit_reached'
        ? L(T.limitReached).replace('{max}', String(MAX_LINKED_ACCOUNTS))
        : L(T.errInvalid));
      return;
    }
    setInput('');
    setLabel('');
    setStatusMsg(L(T.addedOk).replace('{id}', accountId));
    void Promise.resolve(fetchPlayerProfile(accountId)).then((pr) => {
      if (pr) updateAccountProfile(accountId!, pr);
    }).catch(() => {});
  };

  const handleExport = () => {
    setErr(null);
    setStatusMsg(null);
    const data = exportUserData();
    const json = JSON.stringify(data, null, 2);
    const stamp = new Date().toISOString().slice(0, 10);
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dota2ai-profile-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatusMsg(L(T.exportDone));
    } catch {
      setErr(L(T.exportFail));
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr(null);
    setStatusMsg(null);
    if (file.size > MAX_IMPORT_BYTES) {
      setErr(L(T.importTooLarge));
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = importUserData(parsed);
      if (!res.ok) {
        setErr(L(T.importFail));
        return;
      }
      setStatusMsg(L(T.importDone));
    } catch {
      setErr(L(T.importFail));
    }
  };

  const renderRow = (acc: LinkedAccount) => {
    const isPrimary = user.primaryAccountId === acc.accountId;
    const rank = formatRankTier(acc.rankTier, lang);
    const isEditing = editingId === acc.accountId;
    return (
      <li key={acc.accountId} className={`ac-row ${isPrimary ? 'is-primary' : ''}`}>
        <div className="ac-row-main">
          {acc.avatarUrl
            ? <SafeImg src={acc.avatarUrl} alt="" className="ac-row-avatar" />
            : <span className="ac-row-avatar ac-row-avatar--blank" aria-hidden="true">{(acc.personaName ?? '#').slice(0, 1).toUpperCase()}</span>}
          <div className="ac-row-info">
            <div className="ac-row-title">
              <strong>{acc.personaName ?? `#${acc.accountId}`}</strong>
              <span className={`ac-pill ${isPrimary ? 'is-primary' : ''}`}>
                {L(isPrimary ? T.primaryTag : T.altTag)}
              </span>
              {acc.label && <span className="ac-pill is-label">{acc.label}</span>}
              {rank && <span className="ac-pill is-rank">{rank}</span>}
            </div>
            <span className="ac-row-id cx-mono">#{acc.accountId}</span>
            {isEditing && (
              <form
                className="ac-label-form"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  updateAccountLabel(acc.accountId, editingLabel.trim() || null);
                  setEditingId(null);
                }}
              >
                <input
                  value={editingLabel}
                  maxLength={32}
                  placeholder={L(T.labelPlaceholder)}
                  aria-label={L(T.editLabel)}
                  onChange={(ev) => setEditingLabel(ev.target.value)}
                />
                <button type="submit" className="ac-mini-btn is-accent">{L(T.saveLabel)}</button>
                <button type="button" className="ac-mini-btn" onClick={() => setEditingId(null)}>{L(T.cancel)}</button>
              </form>
            )}
          </div>
        </div>
        <div className="ac-row-actions">
          {!isPrimary && (
            <button type="button" className="ac-mini-btn is-accent" onClick={() => switchPrimaryAccount(acc.accountId)}>
              {L(T.setPrimary)}
            </button>
          )}
          <button
            type="button"
            className="ac-mini-btn"
            onClick={() => {
              setEditingId(acc.accountId);
              setEditingLabel(acc.label ?? '');
            }}
          >
            {L(T.editLabel)}
          </button>
          <button
            type="button"
            className="ac-mini-btn"
            onClick={() => {
              onClose();
              navigate(`/p/${acc.accountId}?lang=${lang}`);
            }}
          >
            {L(T.openGames)}
          </button>
          <button type="button" className="ac-mini-btn is-danger" onClick={() => removeAccount(acc.accountId)}>
            {L(T.remove)}
          </button>
        </div>
      </li>
    );
  };

  const target = portalTarget ?? (typeof document !== 'undefined' ? document.querySelector('.cx') ?? document.body : null);
  if (!target) return null;

  return createPortal(
    <div className="cx-modal-backdrop" data-theme={theme} role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={modalRef} className="cx-modal ac-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onModalKeyDown}>
        <div className="cx-modal-head">
          <h2 id={titleId}>{L(T.title)}</h2>
          <div className="cx-modal-head-right">
            <kbd className="cx-kbd" aria-hidden="true">ESC</kbd>
            <button type="button" className="cx-modal-close" onClick={onClose} aria-label={L(T.close)}>✕</button>
          </div>
        </div>

        <section className="ac-sec" aria-label={L(T.accountsHead)}>
          <div className="ac-sec-head">
            <h3 className="cx-eyebrow">{L(T.accountsHead)}</h3>
            <span className="ac-count cx-mono">{user.accounts.length} / {MAX_LINKED_ACCOUNTS}</span>
          </div>
          {user.accounts.length === 0 ? (
            <p className="ac-muted">{L(T.emptyAccounts)}</p>
          ) : (
            <ul className="ac-list">{user.accounts.map(renderRow)}</ul>
          )}

          {canAddMore ? (
            <form className="ac-add-form" onSubmit={(e) => void handleAdd(e)}>
              <p className="ac-add-label">{L(T.addHead)}</p>
              <div className="ac-add-grid">
                <input
                  ref={inputRef}
                  value={input}
                  placeholder={L(T.inputPlaceholder)}
                  aria-label={L(T.inputPlaceholder)}
                  onChange={(e) => { setInput(e.target.value); setErr(null); }}
                />
                <input
                  value={label}
                  maxLength={32}
                  placeholder={L(T.labelPlaceholder)}
                  aria-label={L(T.labelPlaceholder)}
                  onChange={(e) => setLabel(e.target.value)}
                />
                <button type="submit" className="cx-primary ac-add-submit" disabled={busy}>
                  {busy ? L(T.resolving) : L(T.addBtn)}
                </button>
              </div>
            </form>
          ) : (
            <p className="ac-muted">{L(T.limitReached).replace('{max}', String(MAX_LINKED_ACCOUNTS))}</p>
          )}

          {err && <p className="cx-err" role="alert">{err}</p>}
          {statusMsg && <p className="ac-ok" role="status">{statusMsg}</p>}
        </section>

        <section className="ac-sec" aria-label={L(T.dataHead)}>
          <h3 className="cx-eyebrow">{L(T.dataHead)}</h3>
          <p className="ac-muted">{L(runtime.surface === 'dsh' ? T.storageDsh : T.storageLocal)}</p>
          <div className="ac-data-actions">
            <button type="button" className="cx-ghost" onClick={handleExport}>{L(T.exportBtn)}</button>
            <button type="button" className="cx-ghost" onClick={() => fileRef.current?.click()}>{L(T.importBtn)}</button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="ac-file-input"
              aria-label={L(T.importBtn)}
              onChange={(e) => void handleImportFile(e)}
            />
            {user.accounts.length > 0 && (
              confirmClear ? (
                <span className="ac-confirm-group">
                  <button
                    type="button"
                    className="ac-mini-btn is-danger"
                    onClick={() => { clearLocalIdentity(); setConfirmClear(false); }}
                  >
                    {L(T.clearConfirm)}
                  </button>
                  <button type="button" className="ac-mini-btn" onClick={() => setConfirmClear(false)}>
                    {L(T.cancel)}
                  </button>
                </span>
              ) : (
                <button type="button" className="ac-mini-btn is-danger" onClick={() => setConfirmClear(true)}>
                  {L(T.clearBtn)}
                </button>
              )
            )}
          </div>
        </section>

        <details className="ac-help">
          <summary>{L(T.helpSummary)}</summary>
          <ol className="ac-help-steps">
            <li>{L(T.helpStep1)}</li>
            <li>{L(T.helpStep2)}</li>
          </ol>
        </details>
      </div>
    </div>,
    target,
  );
};

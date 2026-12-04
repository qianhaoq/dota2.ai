import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Bi } from '../coach/types';
import { SafeImg, useLang } from '../coach/ui';
import { AccountSettingsModal } from './AccountSettingsModal';
import { formatRankTier } from './rankTier';
import { switchPrimaryAccount, useUserState } from './userStore';

const T = {
  bindAccount: { en: 'Bind account', zh: '绑定账号', ru: 'Привязать аккаунт', es: 'Vincular cuenta' },
  menuLabel: { en: 'My account menu', zh: '我的账号菜单', ru: 'Меню аккаунта', es: 'Menú de mi cuenta' },
  openCockpit: { en: 'My cockpit', zh: '我的工作台', ru: 'Мой кабинет', es: 'Mi panel' },
  allMyGames: { en: 'All my games', zh: '我的全部比赛', ru: 'Все мои матчи', es: 'Todas mis partidas' },
  switchAccount: { en: 'Switch account', zh: '切换账号', ru: 'Сменить аккаунт', es: 'Cambiar cuenta' },
  manageData: { en: 'Accounts & data…', zh: '管理账号与数据…', ru: 'Аккаунты и данные…', es: 'Cuentas y datos…' },
} satisfies Record<string, Bi>;

/**
 * Top-bar identity pill + quick account switcher popover + settings modal trigger.
 * Renders zero `<input>` elements until the settings modal is explicitly opened.
 */
export const AccountMenu: React.FC = () => {
  const { lang, L } = useLang();
  const user = useUserState();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointer = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const primary = user.primaryAccountId
    ? user.accounts.find((a) => a.accountId === user.primaryAccountId) ?? null
    : null;
  const display = primary ? (primary.label || primary.personaName || `#${primary.accountId}`) : null;
  const rank = primary ? formatRankTier(primary.rankTier, lang) : null;

  const handleSwitch = (accountId: string) => {
    switchPrimaryAccount(accountId);
    setMenuOpen(false);
    if (location.pathname.startsWith('/p/')) {
      navigate(`/p/${accountId}?lang=${lang}`);
    }
  };

  return (
    <div ref={wrapRef} className="ac-nav">
      {!primary ? (
        <button
          type="button"
          className="ac-bind-pill"
          aria-label={L(T.bindAccount)}
          title={L(T.bindAccount)}
          onClick={() => setModalOpen(true)}
        >
          <svg className="ac-bind-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="8" r="4" />
            <path d="M5 20a7 7 0 0 1 14 0" />
          </svg>
          <span className="ac-bind-label">{L(T.bindAccount)}</span>
        </button>
      ) : (
        <>
          <button
            type="button"
            className="ac-user-pill"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={L(T.menuLabel)}
            onClick={() => setMenuOpen((v) => !v)}
          >
            {primary.avatarUrl
              ? <SafeImg src={primary.avatarUrl} alt="" className="ac-user-avatar" />
              : <span className="ac-user-dot" aria-hidden="true" />}
            <span className="ac-user-name">{display}</span>
            {user.accounts.length > 1 && <span className="ac-user-cnt">+{user.accounts.length - 1}</span>}
          </button>

          {menuOpen && (
            <div className="cx-popover ac-pop" role="menu" aria-label={L(T.menuLabel)}>
              <div className="ac-pop-head">
                <strong>{primary.personaName ?? `#${primary.accountId}`}</strong>
                <span className="ac-pop-sub cx-mono">
                  #{primary.accountId}{rank ? ` · ${rank}` : ''}
                </span>
              </div>

              <div className="ac-pop-links">
                <Link to={`/?lang=${lang}`} role="menuitem" onClick={() => setMenuOpen(false)}>
                  {L(T.openCockpit)} →
                </Link>
                <Link to={`/p/${primary.accountId}?lang=${lang}`} role="menuitem" onClick={() => setMenuOpen(false)}>
                  {L(T.allMyGames)} →
                </Link>
              </div>

              {user.accounts.length > 1 && (
                <div className="ac-pop-switch">
                  <p className="ac-pop-sub">{L(T.switchAccount)}</p>
                  <div className="ac-pop-switch-list">
                    {user.accounts.map((acc) => {
                      const active = acc.accountId === primary.accountId;
                      return (
                        <button
                          key={acc.accountId}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          className={`ac-pop-acc ${active ? 'is-on' : ''}`}
                          onClick={() => handleSwitch(acc.accountId)}
                        >
                          <span>{acc.label || acc.personaName || `#${acc.accountId}`}</span>
                          <small className="cx-mono">#{acc.accountId}</small>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="ac-pop-foot">
                <button
                  type="button"
                  role="menuitem"
                  className="ac-pop-manage"
                  onClick={() => { setMenuOpen(false); setModalOpen(true); }}
                >
                  {L(T.manageData)}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <AccountSettingsModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        portalTarget={wrapRef.current?.closest('.cx')}
      />
    </div>
  );
};

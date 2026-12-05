import React, { useEffect, useRef, useState } from 'react';
import type { Bi } from './types';
import { useLang } from './ui';
import { internalHeaders } from '../services/analytics';

export const GITHUB_REPO_URL = 'https://github.com/qianhaoq/dota2.ai';
export const GITHUB_ISSUES_URL = 'https://github.com/qianhaoq/dota2.ai/issues';
export const AUTHOR_X_URL = 'https://x.com/kilocean';
export const AUTHOR_EMAIL = 'qianhao1229@gmail.com';

type Category = 'suggestion' | 'bug' | 'other';
const CATEGORIES: readonly Category[] = ['suggestion', 'bug', 'other'];

const T = {
  title: {
    en: 'Open source & feedback',
    zh: '开源与反馈',
    ru: 'Открытый код и обратная связь',
    es: 'Código abierto y comentarios',
  },
  sub: {
    en: 'The replay parser, coach tools, MCP server, and web app are open source. Star the repo, self-host with your own API key, open an issue, or leave a note directly.',
    zh: '录像解析器、教练工具、MCP 服务与网页端全部开源。欢迎 Star、读源码或用自己的 Key 自部署，也可以去 GitHub Issues 提建议或直接留言。',
    ru: 'Парсер реплеев, инструменты тренера, MCP-сервер и веб-приложение открыты. Поставьте звезду, разверните локально со своим ключом, откройте Issue или оставьте заметку.',
    es: 'El analizador de repeticiones, las herramientas del entrenador, el servidor MCP y la app web son de código abierto. Dale estrella al repositorio, despliégalo con tu propia clave API, abre un issue o déjanos una nota aquí.',
  },
  repoCta: {
    en: 'GitHub · qianhaoq/dota2.ai',
    zh: 'GitHub 开源仓库 · qianhaoq/dota2.ai',
    ru: 'GitHub · qianhaoq/dota2.ai',
    es: 'GitHub · qianhaoq/dota2.ai',
  },
  licenseNote: {
    en: 'PolyForm-Noncommercial-1.0.0 — read the source, inspect the prompts, or self-host.',
    zh: 'PolyForm-Noncommercial-1.0.0 协议——可查阅源码、核对提示词或自托管部署。',
    ru: 'PolyForm-Noncommercial-1.0.0 — изучайте код, проверяйте промпты или запускайте у себя.',
    es: 'PolyForm-Noncommercial-1.0.0 — lee el código, revisa los prompts o despliégalo por tu cuenta.',
  },
  github: { en: 'GitHub Issues', zh: 'GitHub Issues', ru: 'GitHub Issues', es: 'GitHub Issues' },
  githubMeta: { en: 'Bug reports & feature ideas', zh: '功能建议与问题反馈', ru: 'Баги и идеи функций', es: 'Reportes de errores e ideas' },
  x: { en: 'X (@kilocean)', zh: 'X (@kilocean)', ru: 'X (@kilocean)', es: 'X (@kilocean)' },
  xMeta: { en: 'Updates & DMs', zh: '更新动态与私信', ru: 'Обновления и сообщения', es: 'Novedades y mensajes directos' },
  email: { en: AUTHOR_EMAIL, zh: AUTHOR_EMAIL, ru: AUTHOR_EMAIL, es: AUTHOR_EMAIL },
  emailMeta: { en: 'Direct email', zh: '直接发邮件', ru: 'Почта напрямую', es: 'Correo directo' },
  openForm: { en: 'Leave a message', zh: '直接留言', ru: 'Оставить сообщение', es: 'Dejar un mensaje' },
  closeForm: { en: 'Hide form', zh: '收起留言框', ru: 'Скрыть форму', es: 'Ocultar formulario' },
  categoryLabel: { en: 'Topic', zh: '类型', ru: 'Тема', es: 'Tema' },
  cat: {
    suggestion: { en: 'Suggestion', zh: '功能建议', ru: 'Предложение', es: 'Sugerencia' },
    bug: { en: 'Bug / wrong read', zh: '问题 / 复盘有误', ru: 'Баг / ошибка', es: 'Error / análisis incorrecto' },
    other: { en: 'Other', zh: '其他', ru: 'Другое', es: 'Otro' },
  } as Record<Category, Bi>,
  messageLabel: { en: 'Your message', zh: '留言内容', ru: 'Ваше сообщение', es: 'Tu mensaje' },
  messagePh: {
    en: 'Share an idea, match ID, or bug you ran into…',
    zh: '写下你的建议、遇到的问题，或想改进的地方…',
    ru: 'Опишите идею, ID матча или проблему…',
    es: 'Comparte una idea, un ID de partida o un error que hayas encontrado…',
  },
  contactLabel: { en: 'Contact (optional)', zh: '联系方式（选填）', ru: 'Контакт (необязательно)', es: 'Contacto (opcional)' },
  contactPh: {
    en: 'Email, X handle, or Discord (optional)',
    zh: '邮箱、X 账号或微信/Discord（选填）',
    ru: 'Email, X или Discord (необязательно)',
    es: 'Correo, usuario de X o Discord (opcional)',
  },
  send: { en: 'Send feedback', zh: '提交留言', ru: 'Отправить', es: 'Enviar comentario' },
  sending: { en: 'Sending…', zh: '提交中…', ru: 'Отправка…', es: 'Enviando…' },
  sent: { en: 'Thanks — your message has been received.', zh: '收到，感谢你的反馈！', ru: 'Спасибо — ваше сообщение получено.', es: 'Gracias — hemos recibido tu mensaje.' },
  sendAnother: { en: 'Send another', zh: '再留一条', ru: 'Написать ещё', es: 'Enviar otro' },
  empty: { en: 'Please write a message first.', zh: '请先输入留言内容。', ru: 'Пожалуйста, введите сообщение.', es: 'Escribe un mensaje primero.' },
  tooLong: { en: 'Please keep your message under 1000 characters.', zh: '留言请控制在 1000 字以内。', ru: 'Сократите сообщение до 1000 символов.', es: 'Mantén tu mensaje por debajo de 1000 caracteres.' },
  rateLimited: { en: 'Too many messages sent — please try again in a few minutes.', zh: '提交太频繁了，请几分钟后再试。', ru: 'Слишком много сообщений — попробуйте через пару минут.', es: 'Demasiados mensajes enviados — inténtalo de nuevo en unos minutos.' },
  failed: { en: 'Could not send right now. You can also reach out via GitHub Issues or email.', zh: '暂时提交失败，也可以直接通过 GitHub Issues 或邮件联系。', ru: 'Не удалось отправить. Вы также можете написать в GitHub Issues или на почту.', es: 'No se pudo enviar ahora mismo. También puedes escribirnos por GitHub Issues o correo.' },
} as const;

export const HomeFeedback: React.FC = () => {
  const { lang, L } = useLang();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<Category>('suggestion');
  const [message, setMessage] = useState('');
  const [contact, setContact] = useState('');
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const msgRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open && status !== 'sent') msgRef.current?.focus();
  }, [open, status]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = message.trim();
    if (!trimmed) { setErrMsg(L(T.empty)); return; }
    if (trimmed.length > 1000) { setErrMsg(L(T.tooLong)); return; }
    setStatus('sending');
    setErrMsg(null);
    try {
      const res = await fetch('/api/site-feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...internalHeaders() },
        body: JSON.stringify({
          category,
          message: trimmed,
          ...(contact.trim() ? { contact: contact.trim() } : {}),
          lang,
        }),
      });
      if (res.ok) {
        setStatus('sent');
        setMessage('');
        setContact('');
        return;
      }
      setStatus('error');
      setErrMsg(res.status === 429 ? L(T.rateLimited) : L(T.failed));
    } catch {
      setStatus('error');
      setErrMsg(L(T.failed));
    }
  };

  return (
    <section className="hm-feedback" aria-labelledby="hm-feedback-title">
      <div className="hm-feedback-grid">
        <div className="hm-feedback-oss">
          <h2 id="hm-feedback-title">{L(T.title)}</h2>
          <p className="hm-feedback-sub">{L(T.sub)}</p>
          <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" className="hm-feedback-repo">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.31.1-2.73 0 0 .84-.28 2.75 1.05A9.36 9.36 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.42.2 2.47.1 2.73.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.26 10.26 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z" />
            </svg>
            <span>{L(T.repoCta)} ↗</span>
          </a>
          <p className="hm-feedback-license">{L(T.licenseNote)}</p>
        </div>
        <div className="hm-feedback-channels">
          <a href={GITHUB_ISSUES_URL} target="_blank" rel="noopener noreferrer" className="hm-feedback-row">
            <span>{L(T.github)} ↗</span>
            <span className="hm-feedback-row-meta">{L(T.githubMeta)}</span>
          </a>
          <a href={AUTHOR_X_URL} target="_blank" rel="noopener noreferrer" className="hm-feedback-row">
            <span>{L(T.x)} ↗</span>
            <span className="hm-feedback-row-meta">{L(T.xMeta)}</span>
          </a>
          <a href={`mailto:${AUTHOR_EMAIL}`} className="hm-feedback-row">
            <span>{L(T.email)}</span>
            <span className="hm-feedback-row-meta">{L(T.emailMeta)}</span>
          </a>
          <div className="hm-feedback-row-action">
            <button
              type="button"
              className={`hm-feedback-toggle ${open ? 'is-on' : ''}`}
              aria-expanded={open}
              onClick={() => { setOpen((v) => !v); setErrMsg(null); }}
            >
              {open ? L(T.closeForm) : L(T.openForm)}
            </button>
          </div>
        </div>
      </div>

      {open && (
        status === 'sent' ? (
          <div className="hm-feedback-done" role="status">
            <p>{L(T.sent)}</p>
            <button type="button" className="cx-linkbtn" onClick={() => setStatus('idle')}>{L(T.sendAnother)}</button>
          </div>
        ) : (
          <form className="hm-feedback-form" onSubmit={submit}>
            <div className="hm-feedback-cats" role="radiogroup" aria-label={L(T.categoryLabel)}>
              {CATEGORIES.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={category === c}
                  className={`cx-filter-pill ${category === c ? 'is-on' : ''}`}
                  onClick={() => setCategory(c)}
                >
                  {L(T.cat[c])}
                </button>
              ))}
            </div>
            <label className="hm-feedback-field">
              <span>{L(T.messageLabel)}</span>
              <textarea
                ref={msgRef}
                value={message}
                rows={3}
                maxLength={1000}
                placeholder={L(T.messagePh)}
                aria-label={L(T.messageLabel)}
                onChange={(e) => { setMessage(e.target.value); setErrMsg(null); }}
              />
            </label>
            <div className="hm-feedback-foot">
              <input
                type="text"
                value={contact}
                maxLength={120}
                placeholder={L(T.contactPh)}
                aria-label={L(T.contactLabel)}
                onChange={(e) => setContact(e.target.value)}
              />
              <button type="submit" className="cx-primary" disabled={status === 'sending'}>
                {status === 'sending' ? L(T.sending) : L(T.send)}
              </button>
            </div>
            {errMsg && <p className="cx-err" role="alert">{errMsg}</p>}
          </form>
        )
      )}
    </section>
  );
};

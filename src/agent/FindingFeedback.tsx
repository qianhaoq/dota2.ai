/**
 * The reader's word on one finding: right, wrong, or not useful — and for the last two, why, from a short list
 * plus an optional short note explaining what was wrong.
 *
 * It is the only way we hear whether a review was right about a game nobody here watched. Nothing identifies the
 * reader: the server keeps the rating, reason, and optional note beside the finding's own title and refs
 * (lib/agent/feedback.js). The browser remembers what was said, so the buttons show it on the next visit and a
 * change of mind replaces the earlier word instead of adding a second one.
 */
import React, { useState } from 'react';
import { sendFindingFeedback, type FindingRating, type FindingReason } from './api';
import { trackEvent } from '../services/analytics';

type Lang = 'en' | 'zh' | 'ru' | 'es';
const MAX_COMMENT = 500;
const T: Record<string, Record<Lang, string>> = {
  ask: { en: 'Was this right?', zh: '这条说得对吗？', ru: 'Это верный вывод?', es: '¿Es correcto este punto?' },
  right: { en: 'Right', zh: '说得对', ru: 'Верно', es: 'Correcto' },
  wrong: { en: 'Wrong', zh: '不对', ru: 'Ошибка', es: 'Incorrecto' },
  useless: { en: 'Not useful', zh: '没用', ru: 'Бесполезно', es: 'Poco útil' },
  whyWrong: { en: 'What is wrong with it?', zh: '哪里不对？', ru: 'Что именно не так?', es: '¿Qué está mal?' },
  whyUseless: { en: 'Why not?', zh: '为什么没用？', ru: 'Почему?', es: '¿Por qué no ayuda?' },
  fact: { en: 'A fact is wrong', zh: '事实不对', ru: 'Факт неверный', es: 'Hay un dato erróneo' },
  judgment: { en: 'Facts right, conclusion wrong', zh: '事实对，结论不对', ru: 'Факты верны, вывод нет', es: 'Datos bien, conclusión mal' },
  not_mine: { en: 'It was not mine to change', zh: '这不是我能改的', ru: 'Это не зависело от меня', es: 'No dependía de mí' },
  knew: { en: 'I knew this already', zh: '我早就知道', ru: 'Я это и так знал', es: 'Ya lo sabía' },
  vague: { en: 'Too vague to act on', zh: '太笼统，不知道怎么做', ru: 'Слишком общо', es: 'Demasiado vago' },
  minor: { en: 'Not what decided the game', zh: '不是这局的关键', ru: 'Не это решило игру', es: 'No decidió la partida' },
  commentLabelWrong: { en: 'Tell us what was wrong (optional)', zh: '补充说明哪里不对（选填）', ru: 'Уточните, что не так (необязательно)', es: 'Cuéntanos qué estuvo mal (opcional)' },
  commentLabelUseless: { en: 'Tell us why it was not useful (optional)', zh: '补充说明哪里没用（选填）', ru: 'Уточните, почему бесполезно (необязательно)', es: 'Cuéntanos por qué no fue útil (opcional)' },
  commentPhWrong: {
    en: 'Optional: what was wrong? e.g. I did press BKB, I was silenced, or the fight went differently…',
    zh: '选填：哪里不对？例如：当时其实按了 BKB、被沉默没按出来，或这波团不是这样…',
    ru: 'Необязательно: что именно не так? Напр.: я нажал BKB, был в безмолвии или драка шла иначе…',
    es: 'Opcional: ¿qué estuvo mal? P. ej.: sí activé BKB, estaba silenciado o la pelea fue distinta…',
  },
  commentPhUseless: {
    en: 'Optional: what would have been more helpful here?',
    zh: '选填：这里更希望看到什么分析？',
    ru: 'Необязательно: что здесь было бы полезнее увидеть?',
    es: 'Opcional: ¿qué habría sido más útil ver aquí?',
  },
  sendNote: { en: 'Send note', zh: '提交说明', ru: 'Отправить', es: 'Enviar nota' },
  updateNote: { en: 'Update note', zh: '更新说明', ru: 'Обновить', es: 'Actualizar nota' },
  sendingNote: { en: 'Saving…', zh: '提交中…', ru: 'Сохранение…', es: 'Guardando…' },
  saved: { en: 'Noted. Thank you.', zh: '记下了，谢谢。', ru: 'Учтено. Спасибо!', es: 'Anotado. ¡Gracias!' },
  noteSaved: { en: 'Note saved. Thank you.', zh: '说明已记下，谢谢！', ru: 'Комментарий сохранён. Спасибо!', es: 'Nota guardada. ¡Gracias!' },
  failed: { en: 'That could not be saved. Try again in a moment.', zh: '没能记下，稍后再试。', ru: 'Не удалось сохранить. Попробуйте чуть позже.', es: 'No se pudo guardar. Inténtalo de nuevo en un momento.' },
};
const RATINGS: FindingRating[] = ['right', 'wrong', 'useless'];
const REASONS: Record<Exclude<FindingRating, 'right'>, FindingReason[]> = { wrong: ['fact', 'judgment', 'not_mine'], useless: ['knew', 'vague', 'minor'] };

interface Said { id: string; title: string; rating: FindingRating; reason: FindingReason | null; comment?: string | null }
const STORE = 'dota2ai.agent.finding-feedback.v1';
/** What this browser remembers saying: the most recent of these many findings. */
const KEEP = 300;
const load = (): Record<string, Said> => { try { const v = JSON.parse(localStorage.getItem(STORE) ?? '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
const save = (slot: string, said: Said) => {
  try {
    const all = load();
    delete all[slot];
    all[slot] = said;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) delete all[k];
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch { /* a private window: the word was still sent */ }
};
/** An id for this reader's word on this finding: random, made here, and used for nothing else. */
const newId = () => {
  const n = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(n); else for (let i = 0; i < n.length; i += 1) n[i] = Math.floor(Math.random() * 256);
  return Array.from(n, (b) => (b % 36).toString(36)).join('');
};

export const FindingFeedback: React.FC<{
  matchId: string; hero: string; lang: Lang;
  /**
   * Which review is on screen: the plan it was asked with, the id of the model that wrote it (the writer's own
   * id, never "the default": which model that is changes), and the prompt version it was written under. Together
   * with the game, hero and language they name the stored review — and this browser's memory of what was said.
   */
  plan?: string | null; model?: string | null; focusFight?: string | null; focusKey?: string | null; version: number;
  /** Which finding, from 0, and its title: the server takes the word only if that finding still stands in that place. */
  index: number; title: string;
}> = ({ matchId, hero, lang, plan = null, model = null, focusFight = null, focusKey = null, version, index, title }) => {
  const t = (k: string) => T[k][lang];
  const slot = `${matchId}.${hero}.${lang}.${plan ?? ''}${focusFight ? `.${focusFight}` : ''}${focusKey ? `.af-${focusKey}` : ''}.${model ?? ''}.p${version}.${index}`;
  const [said, setSaid] = useState<Said | null>(() => { const s = load()[slot]; return s && s.title === title && RATINGS.includes(s.rating) ? s : null; });
  const [commentDraft, setCommentDraft] = useState<string>(() => (said?.comment ?? ''));
  const [note, setNote] = useState<'saved' | 'noteSaved' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);

  const sendUpdate = async (rating: FindingRating, reason: FindingReason | null, comment: string | null, statusOnSave: 'saved' | 'noteSaved' = 'saved') => {
    const cleanComment = rating === 'right' ? null : (comment?.trim().slice(0, MAX_COMMENT) || null);
    if (busy || (said && said.rating === rating && said.reason === reason && (said.comment ?? null) === cleanComment)) return;
    const before = said;
    const next: Said = { id: before?.id ?? newId(), title, rating, reason, ...(cleanComment ? { comment: cleanComment } : {}) };
    setSaid(next); setBusy(true); setNote(null);
    const ok = await sendFindingFeedback(matchId, {
      hero, lang, version, finding: index, title, rating, reason, id: next.id,
      ...(cleanComment ? { comment: cleanComment } : {}),
      ...(plan ? { plan } : {}),
      ...(focusFight ? { focus_fight: focusFight } : {}),
      ...(focusKey ? { focus_key: focusKey } : {}),
      ...(model ? { model } : {}),
    });
    setBusy(false);
    // Not saved: the buttons go back to what the server has, and say so.
    if (!ok) { setSaid(before); setNote('failed'); return; }
    if (rating === 'right' || before?.rating !== rating) setCommentDraft(cleanComment ?? '');
    save(slot, next); setNote(statusOnSave);
    if (before?.rating !== rating) trackEvent('finding_rated', { matchId, lang, hero, rating, first: index === 0 });
  };

  const say = (rating: FindingRating, reason: FindingReason | null) => {
    const keepComment = rating !== 'right' && said?.rating === rating ? (said.comment ?? null) : null;
    return sendUpdate(rating, reason, keepComment, 'saved');
  };

  const submitComment = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!said || said.rating === 'right') return;
    void sendUpdate(said.rating, said.reason, commentDraft, 'noteSaved');
  };

  const why = said && said.rating !== 'right' ? said.rating : null;
  const trimmedDraft = commentDraft.trim();
  const savedComment = said?.comment ?? '';
  const canSubmitNote = Boolean(why) && !busy && trimmedDraft !== savedComment;
  const remaining = MAX_COMMENT - commentDraft.length;

  return (
    <div className="ag-fb is-compact">
      <div className="ag-fb-row" role="group" aria-label={t('ask')}>
        {RATINGS.map((r) => (
          <button key={r} type="button" className={`ag-chip-btn ${said?.rating === r ? 'is-on' : ''}`} aria-pressed={said?.rating === r} disabled={busy} onClick={() => void say(r, null)}>{t(r)}</button>
        ))}
      </div>
      {why && (
        <>
          <div className="ag-fb-row is-why" role="group" aria-label={t(why === 'wrong' ? 'whyWrong' : 'whyUseless')}>
            <span className="ag-fb-ask">{t(why === 'wrong' ? 'whyWrong' : 'whyUseless')}</span>
            {REASONS[why].map((r) => (
              <button key={r} type="button" className={`ag-chip-btn ${said?.reason === r ? 'is-on' : ''}`} aria-pressed={said?.reason === r} disabled={busy} onClick={() => void say(why, r)}>{t(r)}</button>
            ))}
          </div>
          <form className="ag-fb-comment" onSubmit={submitComment}>
            <textarea
              value={commentDraft}
              rows={2}
              maxLength={MAX_COMMENT}
              placeholder={t(why === 'wrong' ? 'commentPhWrong' : 'commentPhUseless')}
              aria-label={t(why === 'wrong' ? 'commentLabelWrong' : 'commentLabelUseless')}
              disabled={busy}
              onChange={(e) => { setCommentDraft(e.target.value); if (note) setNote(null); }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && canSubmitNote) {
                  e.preventDefault();
                  submitComment();
                }
              }}
            />
            <div className="ag-fb-comment-foot">
              <span className={`ag-fb-comment-count${remaining <= 60 ? ' is-low' : ''}`}>
                {commentDraft.length > 0 ? `${commentDraft.length}/${MAX_COMMENT}` : ''}
              </span>
              <button type="submit" className="ag-fb-comment-btn" disabled={!canSubmitNote}>
                {busy ? t('sendingNote') : t(savedComment ? 'updateNote' : 'sendNote')}
              </button>
            </div>
          </form>
        </>
      )}
      <p className={`ag-fb-note ${note === 'failed' ? 'is-failed' : ''}`} role="status">{note ? t(note) : ''}</p>
    </div>
  );
};

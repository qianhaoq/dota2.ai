import React, { useEffect, useRef, useState } from 'react';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { WatchSpectraMatchLink } from '../coach/WatchSpectra';
import { trackEvent } from '../services/analytics';
import type { DeepReview } from './api';
import { formatReviewShareCard } from './reviewShareCard';
import {
  canCopyPosterImage,
  copyPosterPng,
  downloadPosterPng,
  generatePosterPngBlob,
  posterFileName,
} from './posterShareImage';

/**
 * The finished review's ways out: send the game to the team (each teammate picks their own hero, so the
 * link names no one), share this review's link, copy a paste-ready Markdown battle summary card,
 * or export/copy a client-side editorial PNG poster card. `ref` tells the next visit how it arrived.
 *
 * A phone gets the system share sheet for links; elsewhere the link or summary is copied. When the browser
 * refuses the clipboard (WeChat's and other in-app browsers often do), the text is shown selected to copy by
 * hand, and poster image copy degrades cleanly to downloading the PNG: a share never fails silently.
 */

type Lang = 'en' | 'zh' | 'ru' | 'es';
type Target = 'team' | 'self' | 'summary' | 'poster_save' | 'poster_copy';

const T = {
  team: { en: 'Send to my team', zh: '发给队友', ru: 'Отправить команде', es: 'Enviar a mi equipo' },
  teamHint: { en: 'Each teammate picks their own hero and gets their own review.', zh: '每个队友选自己玩的英雄，拿到自己的复盘。', ru: 'Каждый тиммейт выберет своего героя и получит личный разбор.', es: 'Cada compañero elige su propio héroe y recibe su análisis personal.' },
  teamText: { en: 'I had our game #{id} reviewed — pick the hero you played and see what you could change:', zh: '我把咱们这局 #{id} 复盘了，选你玩的英雄，看看你这局能改什么：', ru: 'Я разобрал наш матч #{id} — выбери своего героя и посмотри, что можно улучшить:', es: 'Analicé nuestra partida #{id}: elige el héroe que jugaste y mira qué puedes mejorar:' },
  self: { en: 'Copy my link', zh: '复制我的链接', ru: 'Копировать ссылку', es: 'Copiar mi enlace' },
  selfText: { en: 'My review of game #{id}:', zh: '我这局 #{id} 的复盘：', ru: 'Мой разбор матча #{id}:', es: 'Mi análisis de la partida #{id}:' },
  summary: { en: 'Copy summary', zh: '复制复盘战报', ru: 'Копировать сводку', es: 'Copiar resumen' },
  summaryCopied: { en: 'Summary copied', zh: '战报已复制', ru: 'Сводка скопирована', es: 'Resumen copiado' },
  posterSave: { en: 'Save poster PNG', zh: '保存海报图', ru: 'Сохранить постер PNG', es: 'Guardar póster PNG' },
  posterSaved: { en: 'Poster saved', zh: '海报图已保存', ru: 'Постер сохранён', es: 'Póster guardado' },
  posterCopy: { en: 'Copy poster PNG', zh: '复制海报图', ru: 'Копировать постер', es: 'Copiar póster PNG' },
  posterCopied: { en: 'Poster copied', zh: '海报图已复制', ru: 'Постер скопирован', es: 'Póster copiado' },
  posterBusy: { en: 'Rendering…', zh: '生成海报中…', ru: 'Создаём постер…', es: 'Generando…' },
  posterCopyFallback: {
    en: 'Clipboard image copy was unavailable — saved the PNG file instead.',
    zh: '当前浏览器不支持直接复制图片，已为你保存海报 PNG 文件。',
    ru: 'Копирование картинки в буфер недоступно — постер сохранён файлом PNG.',
    es: 'No se pudo copiar la imagen al portapapeles; se guardó el archivo PNG en su lugar.',
  },
  posterError: {
    en: 'Could not generate the poster image right now. Try copying the text summary instead.',
    zh: '暂时无法生成海报图，可以先复制文字复盘战报。',
    ru: 'Не удалось создать постер. Попробуйте скопировать текстовую сводку.',
    es: 'No se pudo generar la imagen del póster ahora mismo. Prueba a copiar el resumen en texto.',
  },
  teamCopied: { en: 'Link copied — paste it to your team', zh: '链接已复制，发到队伍群里吧', ru: 'Ссылка скопирована — отправьте её команде', es: 'Enlace copiado — compártelo con tu equipo' },
  copied: { en: 'Copied', zh: '已复制', ru: 'Скопировано', es: 'Copiado' },
  manual: { en: 'Copy this link:', zh: '复制这个链接：', ru: 'Скопируйте эту ссылку:', es: 'Copia este enlace:' },
  manualSummary: { en: 'Copy this summary:', zh: '复制这份复盘战报：', ru: 'Скопируйте эту сводку:', es: 'Copia este resumen:' },
  discuss: { en: 'Discuss in DSH chat', zh: '发送到 DSH 会话', ru: 'Обсудить в чате DSH', es: 'Comentar en el chat de DSH' },
  discussPrompt: {
    en: 'Let us discuss my Dota 2 match #{id} ({hero}) review.',
    zh: '围绕我这局 Dota 2 比赛 #{id}（{hero}）的复盘继续聊聊。',
    ru: 'Давай обсудим разбор моего матча Dota 2 #{id} ({hero}).',
    es: 'Hablemos del análisis de mi partida de Dota 2 #{id} ({hero}).',
  },
} as const;

/**
 * Share links. The team link has no hero, plan or seat; the personal one keeps what makes this review this one,
 * its language included: reviews are kept per language, so a link without it opens in the recipient's own
 * language and asks for a review that may not exist. So is the model that wrote it, by its id, wherever the
 * server offers more than it can tell apart without one: the review another model wrote is another review,
 * and which model is the default can change after the link is sent. The team link leaves the language to each teammate,
 * except non-English links (zh, ru, es), which the sender's team chat is in.
 */
export function shareLinks(origin: string, matchId: string, hero: string, lang: Lang, plan: string | null = null, model: string | null = null, focusFight: string | null = null) {
  const team = new URLSearchParams({ ref: 'team' });
  const self = new URLSearchParams({ hero });
  if (plan) self.set('plan', plan);
  if (focusFight) self.set('focus_fight', focusFight);
  // Host-local DSH model ids (`dsh.*`) are not offered on the public website: strip them from external share links.
  if (model && !model.startsWith('dsh.')) self.set('model', model);
  self.set('ref', 'share');
  self.set('lang', lang);
  if (lang === 'zh' || lang === 'ru' || lang === 'es') team.set('lang', lang);
  return { team: `${origin}/r/${matchId}?${team}`, self: `${origin}/r/${matchId}?${self}` };
}

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

const touch = () => typeof navigator.share === 'function' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);

export const ShareBar: React.FC<{
  matchId: string;
  hero: string;
  lang: Lang;
  plan?: string | null;
  focusFight?: string | null;
  model?: string | null;
  review?: DeepReview | null;
  heroName?: string | null;
  won?: boolean | null;
  kda?: readonly [number, number, number] | null;
  durationSec?: number | null;
}> = ({ matchId, hero, lang, plan = null, focusFight = null, model = null, review = null, heroName = null, won = null, kda = null, durationSec = null }) => {
  const runtime = useDota2AiRuntime();
  const [copied, setCopied] = useState<Target | null>(null);
  const [posterBusy, setPosterBusy] = useState<'save' | 'copy' | null>(null);
  const [posterNote, setPosterNote] = useState<{ text: string; tone: 'info' | 'warn' } | null>(null);
  const [manual, setManual] = useState<{ text: string; multiline: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEffect(() => {
    setManual(null);
    setCopied(null);
    setPosterBusy(null);
    setPosterNote(null);
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, [matchId, hero, lang, plan, focusFight, model]);
  // Host-local DSH model ids (`dsh.*`) are not offered on the public website: strip them from external share links.
  const externalModel = model && model.startsWith('dsh.') ? null : model;
  const links = shareLinks(shareOrigin(), matchId, hero, lang, plan, externalModel, focusFight);
  const text = (target: 'team' | 'self') => (target === 'team' ? T.teamText : T.selfText)[lang].replace('{id}', matchId);
  const showCopyPoster = canCopyPosterImage();

  const markDone = (target: Target, analyticsTarget: 'team' | 'self' | 'summary' | 'poster', method: 'copy' | 'download') => {
    setManual(null);
    setCopied(target);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 2000);
    trackEvent('report_shared', { target: analyticsTarget, method, matchId });
  };

  const share = async (target: 'team' | 'self' | 'summary') => {
    setPosterNote(null);
    if (target === 'summary') {
      if (!review) return;
      // Local DSH reviews stay on the user's machine; never attach the public site's review URL as this review.
      const card = formatReviewShareCard(review, {
        matchId,
        lang,
        heroName,
        won,
        kda,
        durationSec,
        url: runtime.surface === 'dsh' ? null : links.self,
      });
      if (await copyText(card)) {
        markDone('summary', 'summary', 'copy');
        return;
      }
      setManual({ text: card, multiline: true });
      return;
    }
    const url = links[target];
    if (touch()) {
      try {
        await navigator.share({ text: text(target), url });
        trackEvent('report_shared', { target, method: 'native', matchId });
        return;
      } catch (e) {
        // The reader closed the sheet: that is their answer, not a failure to fall back from.
        if ((e as Error)?.name === 'AbortError') return;
      }
    }
    const body = target === 'team' ? `${text(target)} ${url}` : url;
    if (await copyText(body)) {
      markDone(target, target, 'copy');
      return;
    }
    setManual({ text: body, multiline: false });
  };

  const sharePoster = async (action: 'save' | 'copy') => {
    if (!review || posterBusy) return;
    setPosterBusy(action);
    setPosterNote(null);
    setManual(null);
    try {
      const blob = await generatePosterPngBlob({
        matchId,
        hero,
        heroName,
        lang,
        review,
        won,
        kda,
        durationSec,
        surface: runtime.surface,
        showUrl: runtime.surface !== 'dsh',
      });
      const filename = posterFileName(matchId, hero);
      if (action === 'copy') {
        const ok = await copyPosterPng(blob);
        if (ok) {
          markDone('poster_copy', 'poster', 'copy');
          return;
        }
        downloadPosterPng(blob, filename);
        markDone('poster_save', 'poster', 'download');
        setPosterNote({ text: T.posterCopyFallback[lang], tone: 'info' });
        return;
      }
      downloadPosterPng(blob, filename);
      markDone('poster_save', 'poster', 'download');
    } catch {
      setPosterNote({ text: T.posterError[lang], tone: 'warn' });
    } finally {
      setPosterBusy(null);
    }
  };

  return (
    <div className="ag-share">
      <div className="ag-share-row">
        <button type="button" className="ag-btn is-primary" onClick={() => { void share('team'); }}>{copied === 'team' ? T.teamCopied[lang] : T.team[lang]}</button>
        <button type="button" className="ag-btn" onClick={() => { void share('self'); }}>{copied === 'self' ? T.copied[lang] : T.self[lang]}</button>
        {review && (
          <>
            <button type="button" className="ag-btn" onClick={() => { void share('summary'); }}>
              {copied === 'summary' ? T.summaryCopied[lang] : T.summary[lang]}
            </button>
            <button type="button" className="ag-btn" disabled={posterBusy !== null} onClick={() => { void sharePoster('save'); }}>
              {posterBusy === 'save' ? T.posterBusy[lang] : copied === 'poster_save' ? T.posterSaved[lang] : T.posterSave[lang]}
            </button>
            {showCopyPoster && (
              <button type="button" className="ag-btn" disabled={posterBusy !== null} onClick={() => { void sharePoster('copy'); }}>
                {posterBusy === 'copy' ? T.posterBusy[lang] : copied === 'poster_copy' ? T.posterCopied[lang] : T.posterCopy[lang]}
              </button>
            )}
          </>
        )}
        {runtime.onDiscussInHost && (
          <button
            type="button"
            className="ag-btn"
            onClick={() => {
              void runtime.onDiscussInHost?.({
                matchId,
                hero,
                lang,
                text: T.discussPrompt[lang].replace('{id}', matchId).replace('{hero}', (heroName ?? '').trim() || hero),
              });
            }}
          >
            {T.discuss[lang]}
          </button>
        )}
      </div>
      <p className="ag-share-hint">{T.teamHint[lang]}</p>
      <WatchSpectraMatchLink matchId={matchId} lang={lang} variant="banner" />
      {posterNote && (
        <p className={posterNote.tone === 'warn' ? 'ag-warn' : 'ag-share-note'} role="status">
          {posterNote.text}
        </p>
      )}
      {manual && (
        <label className="ag-share-manual">
          <span>{manual.multiline ? T.manualSummary[lang] : T.manual[lang]}</span>
          {manual.multiline ? (
            <textarea readOnly rows={6} value={manual.text} onFocus={(e) => e.currentTarget.select()} autoFocus />
          ) : (
            <input readOnly value={manual.text} onFocus={(e) => e.currentTarget.select()} autoFocus />
          )}
        </label>
      )}
    </div>
  );
};

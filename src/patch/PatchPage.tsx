import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchPatchNews } from '../coach/api';
import { CURRENT_PATCH, SHIPPED_NEWS, itemIcon, readPatchNews, type PatchNews as PatchNewsData } from '../coach/patch';
import { Shell } from '../coach/Shell';
import type { Bi } from '../coach/types';
import { SafeImg, useLang } from '../coach/ui';
import { PatchAdvisor } from './PatchAdvisor';

export const PATCH_NEWS_RETRIES = 6;

const UI = {
  patchTitle: { en: 'Patch {v} is live', zh: '{v} 版本已上线', ru: 'Вышел патч {v}', es: 'El parche {v} ya está activo' },
  patchHighlights: { en: 'Highlights', zh: '改动摘要', ru: 'Главное', es: 'Resumen' },
  patchNewItems: { en: 'New items', zh: '新装备', ru: 'Новые предметы', es: 'Nuevos objetos' },
  patchNotes: { en: 'Full patch notes', zh: '完整更新日志', ru: 'Полный патчноут', es: 'Notas completas del parche' },
  patchUpdate: { en: 'Update {v}', zh: '{v} 更新', ru: 'Обновление {v}', es: 'Actualización {v}' },
  patchUpdateChanges: { en: '{h} heroes, {i} items changed', zh: '{h} 位英雄、{i} 件物品调整', ru: 'изменено героев: {h}, предметов: {i}', es: '{h} héroes y {i} objetos modificados' },
  patchForCoach: { en: 'For your review', zh: '对复盘的影响', ru: 'Для ваших разборов', es: 'Para tu análisis' },
  patchCta: { en: 'Review your first {v} game', zh: '复盘你的第一场 {v}', ru: 'Разобрать первый матч в {v}', es: 'Analiza tu primera partida de {v}' },
} satisfies Record<string, Bi>;

function useLivePatchNews(): PatchNewsData {
  const [news, setNews] = useState<PatchNewsData>(SHIPPED_NEWS);
  useEffect(() => {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (attempt: number) => {
      const got = await fetchPatchNews(ctl.signal, attempt > 0);
      const read = got && readPatchNews(got.body);
      if (ctl.signal.aborted) return;
      if (read) setNews(read);
      if (got?.picking && attempt < PATCH_NEWS_RETRIES) timer = setTimeout(() => void load(attempt + 1), 20_000);
    };
    void load(0);
    return () => { ctl.abort(); if (timer) clearTimeout(timer); };
  }, []);
  return news;
}

export const PatchNews: React.FC<{ onCta: () => void }> = ({ onCta }) => {
  const { L } = useLang();
  const p = useLivePatchNews();
  const [expanded, setExpanded] = useState(false);
  const v = (b: Bi) => L(b).replace('{v}', p.version);
  return (
    <section className="cx-patch hm-patchbar" aria-labelledby="cx-patch-title">
      <div className="cx-patch-details">
        <div className="hm-patch-line">
          <time dateTime={p.date}>{p.date}</time>
          <h2 id="cx-patch-title">{v(UI.patchTitle)}</h2>
          <button type="button" className="hm-patch-count" aria-controls="patch-highlights"
            aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
            {L(UI.patchHighlights)}{p.newItems.length > 0 && <span> · {L(UI.patchNewItems)} {p.newItems.length}</span>}
          </button>
        </div>
        <div id="patch-highlights" hidden={!expanded}>
          <div className="cx-patch-items">
            {p.newItems.map((it) => {
              const name = L(it);
              return (
                <span key={it.key} className="cx-patch-item" title={name}>
                  <SafeImg src={itemIcon(it.key)} alt="" className="cx-patch-icon" />
                  <span>{name}</span>
                </span>
              );
            })}
          </div>
          <ul className="cx-patch-list">
            {p.highlights.map((h, i) => <li key={i}>{L(h)}</li>)}
          </ul>
          {p.forCoach && <p className="cx-patch-coach"><strong>{L(UI.patchForCoach)}</strong> {L(p.forCoach)}</p>}
        </div>
      </div>
      <div className="cx-patch-actions">
        <button type="button" className="cx-patch-cta" onClick={onCta}>{v(UI.patchCta)}</button>
        <a href={p.url} target="_blank" rel="noreferrer">{L(UI.patchNotes)} ↗</a>
      </div>
      {p.update && (
        <p className="hm-patch-update">
          <time dateTime={p.update.date}>{p.update.date}</time>
          <a href={p.update.url} target="_blank" rel="noreferrer">{L(UI.patchUpdate).replace('{v}', p.update.version)} ↗</a>
          <span>{L(UI.patchUpdateChanges).replace('{h}', String(p.update.changes.heroes)).replace('{i}', String(p.update.changes.items))}</span>
        </p>
      )}
    </section>
  );
};

export const PatchPage: React.FC = () => {
  const { lang } = useLang();
  const navigate = useNavigate();
  return (
    <Shell wide>
      <div className="hm-patch">
        <PatchNews onCta={() => navigate(`/?lang=${lang}`)} />
        <PatchAdvisor pageHeading lang={lang} version={CURRENT_PATCH.version} notesUrl={CURRENT_PATCH.notesUrl} />
      </div>
    </Shell>
  );
};

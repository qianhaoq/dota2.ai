import React, { useState } from 'react';
import { heroPortraitUrl } from '../agent/dotaAssets';
import { useLang, SafeImg } from '../coach/ui';
import { useTheme } from '../coach/themeStore';
import { useDota2AiRuntime, shareOrigin } from '../runtime/dota2aiRuntime';
import { posterVars } from '../agent/heroHue';
import type { Hero } from './api';
import { labels, tierNames } from './guide';
import sheets from './icons.json';

// Local sheets for the suggested build, extra rolls and observed skills. A
// closed disclosure doesn't fetch its background. Names always stay visible.
const art = new Map(sheets.flatMap(({ file, columns, rows, keys }) => keys.map((key, i) =>
  [key, {
    file,
    backgroundSize: `${columns * 100}% ${rows * 100}%`,
    backgroundPosition: `${(i % columns) * 100 / (columns - 1)}% ${Math.floor(i / columns) * 100 / (rows - 1)}%`,
  }] as const)));

export function GuideIcon({ id }: { id: string }) {
  const dsh = useDota2AiRuntime().surface === 'dsh';
  const tile = art.get(id);
  if (!tile) return null;
  const { file, ...position } = tile;
  return <span className="mw-art" data-icon={id} aria-hidden="true"
    style={{ ...position, backgroundImage: `url("${dsh ? shareOrigin() : ''}${file}")` }} />;
}

/** The same localized text goes to Q&A. Keep each condition with its action. */
export function SkillPlan({ children }: { children: string }) {
  const { lang, L } = useLang();
  const lines = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter(lang, { granularity: 'sentence' }).segment(children), item => item.segment)
    : [children];
  return <ul className="mw-skill-plan" aria-label={L(labels.skillPlan)}>
    {lines.map((line, i) => <li key={i}>{line}</li>)}
  </ul>;
}

export function Tier({ value, compact }: { value: number; compact?: boolean }) {
  const { L } = useLang();
  const bars = <span className="mw-meter" data-tier={value} aria-hidden="true"><i /><i /><i /></span>;
  if (compact) return bars;
  return <span className="mw-tier">{bars}<span className="cx-sr">{L(labels.tier)} </span>{L(tierNames[value - 1])}</span>;
}

export const words = (en: string, zh: string, ru: string, es: string) => ({ en, zh, ru, es });
const paths = {
  points: 'M4 18h3V9H4zM10.5 18h3V5h-3zM17 18h3v-6h-3zM3 21h18',
  crown: 'M3 6l4.5 4L12 4l4.5 6L21 6l-2 11H5L3 6ZM6 20h12',
  guide: 'M12 6C9.4 4 6 4 2 5v14c4-1 7.4-1 10 1 2.6-2 6-2 10-1V5c-4-1-7.4-1-10 1Zm0 0v14',
  ask: 'M6 18H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 4v-4Zm1-9h10M7 13h6',
  review: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m2-3 6 4-6 4Z',
  updates: 'M3 4h14v15a2 2 0 0 0 4 0V8h-4m2 13H5a2 2 0 0 1-2-2V4Zm4 4h6m-6 4h6m-6 4h3',
  check: 'm4 12 5 5L20 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  next: 'M4 12h16m-6-6 6 6-6 6',
  down: 'm5 9 7 7 7-7',
  up: 'm5 15 7-7 7 7',
  link: 'M14 4h6v6M10 14 20 4M9 5H4v15h15v-5',
  close: 'M6 6l12 12M18 6 6 18',
  send: 'M3 4l18 8-18 8 3-8-3-8Zm3 8h15',
  refresh: 'M20 11a8 8 0 1 0-2 7m2-13v6h-6',
  share: 'M9 15l6-6M8 10l-3 3a4.3 4.3 0 0 0 6 6l3-3m-4-8 3-3a4.3 4.3 0 0 1 6 6l-3 3',
  gem: 'm2 9 5-5h10l5 5-10 12L2 9Zm0 0h20M7 4l5 17 5-17',
};
export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"><path d={paths[name]} /></svg>;
}

export function Portrait({ hero, large = false }: { hero: Hero; large?: boolean }) {
  const dsh = useDota2AiRuntime().surface === 'dsh';
  const theme = useTheme();
  const [failed, setFailed] = useState('');
  const src = (dsh ? shareOrigin() : '') + '/renders/' + hero.key + '.webp';
  const headshot = !large && failed !== hero.key && heroPortraitUrl(hero.key);
  return (
    <span className="mw-portrait" style={posterVars(hero.key, theme)}>
      {headshot ? <img src={headshot} className="mw-headshot" alt="" loading="lazy" onError={() => setFailed(hero.key)} />
        : <SafeImg src={src} alt="" />}
    </span>
  );
}

export function SourceLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <a className="mw-external" href={href} rel="noopener noreferrer" target="_blank">{children}<Icon name="link" size={14} /></a>;
}

export const T = {
  reward: words('Clear N5 or higher on every hero for Baby Roshan', '全英雄通关 N5 或更高难度，领混乱寰宇肉山宝宝', 'Пройди N5 или выше каждым героем, чтобы получить Baby Roshan', 'Supera N5 o más con cada héroe para conseguir a Baby Roshan'),
  points: words('In-Run Hub', '局内速查', 'Справочник', 'En partida'),
  guide: words('N5 Hero Data', 'N5 实测攻略', 'Данные N5', 'Datos N5'),
  ask: words('Ask', '问答', 'Вопросы', 'Preguntas'),
  review: words('Run review', '复盘', 'Разбор', 'Análisis'),
  updates: words('Updates', '攻略动态', 'Новости', 'Novedades'),
  choose: words('Choose a hero', '选择英雄', 'Выбери героя', 'Elige un héroe'),
  search: words('Name or nickname', '英雄名或昵称', 'Имя или прозвище', 'Nombre o apodo'),
  missing: words('Uncleared only', '只看未通关', 'Ещё не пройдены', 'Solo pendientes'),
  all: words('All roles', '全部定位', 'Все роли', 'Todos los roles'),
  empty: words('No matching heroes', '没有符合条件的英雄', 'Нет подходящих героев', 'No hay coincidencias'),
  reset: words('Clear filters', '清空筛选', 'Сбросить фильтры', 'Borrar filtros'),
  mark: words('Mark N5 clear', '标记 N5 通关', 'Отметить N5', 'Marcar N5 superado'),
  marked: words('N5 cleared', 'N5 已通关', 'N5 пройден', 'N5 superado'),
  unmark: words('Undo clear', '撤销通关', 'Снять отметку', 'Desmarcar'),
  next: words('Next uncleared hero', '下一位未通关英雄', 'Следующий герой', 'Siguiente pendiente'),
  progress: words('All-hero challenge', '全英雄挑战', 'Испытание всех героев', 'Desafío de todos los héroes'),
  local: words('Manually tracked on this device', '手动标记，仅存本机', 'Отметки на этом устройстве', 'Marcas locales manuales'),
  completed: words('Every hero cleared!', '全英雄通关！', 'Пройдено всеми героями!', '¡Todos los héroes superados!'),
  share: words('Copy guide link', '复制攻略链接', 'Скопировать ссылку', 'Copiar enlace'),
  copied: words('Link copied', '已复制链接', 'Ссылка скопирована', 'Enlace copiado'),
  retry: words('Try again', '重试', 'Повторить', 'Reintentar'),
  loading: words('Loading…', '加载中…', 'Загрузка…', 'Cargando…'),
  stop: words('Stop', '停止', 'Остановить', 'Detener'),
  checked: words('Reviewed', '攻略核对于', 'Проверено', 'Revisado'),
  sources: words('Sources', '资料来源', 'Источники', 'Fuentes'),
  difficulty: words('Difficulty', '难度', 'Сложность', 'Dificultad'),
  stage: words('Stage', '关卡', 'Этап', 'Etapa'),
  submit: words('Send', '发送', 'Отправить', 'Enviar'),
  coach: words('Event coach', '活动教练', 'Тренер события', 'Entrenador'),
  version: words('Event rules', '活动规则', 'Правила', 'Reglas del evento'),
  limited: words('Too many requests. Try again later.', '请求频繁，请稍后重试。', 'Слишком много запросов. Повтори позже.', 'Demasiadas solicitudes. Inténtalo más tarde.'),
  failed: words('Could not load this. Please retry.', '加载失败，请重试。', 'Не удалось загрузить. Повтори попытку.', 'No se pudo cargar. Vuelve a intentarlo.'),
};

export function ErrorNotice({ code }: { code: string }) {
  const { L } = useLang();
  return <p className="mw-error" role="alert">{L(code === 'rate_limited' ? T.limited : T.failed)}</p>;
}

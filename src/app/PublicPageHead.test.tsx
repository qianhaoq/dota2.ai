// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, useNavigate } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { LANG_STORAGE_KEY } from '../v2/i18n/resolveLang';
import { PublicPageHead } from './PublicPageHead';

const originalHead = document.head.innerHTML;
afterEach(() => {
  cleanup();
  document.head.innerHTML = originalHead;
  window.localStorage.clear();
});

function Controls() {
  const navigate = useNavigate();
  return <>
    <Link to="/community?lang=es&ref=share" replace>Español</Link>
    <Link to="/?lang=es">Home</Link>
    <Link to="/community/abcd-01234567?lang=es">Thread</Link>
    <button onClick={() => navigate(-1)}>Back</button>
  </>;
}

function start(path: string) {
  render(<MemoryRouter initialEntries={[path]}>
    <I18nProvider><PublicPageHead /><Controls /></I18nProvider>
  </MemoryRouter>);
}

const canonical = () => document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
const og = () => document.head.querySelector<HTMLMetaElement>('meta[property="og:url"]')?.content;
const click = (label: string) => fireEvent.click(screen.getByText(label));

it.each([
  ['zh', '/community', 'zh-CN', 'zh', '玩家讨论区', '讨论'],
  ['ru', '/community?ref=share', 'ru', 'ru', 'Обсуждения сообщества', 'реплеи'],
  ['es', '/community?lang=invalid', 'es', 'es', 'Foro de la comunidad', 'partidas'],
  ['ru', '/community?lang=zh', 'zh-CN', 'zh', '玩家讨论区', '讨论'],
])('uses the UI language with stored %s and URL %s', (stored, path, docLang, lang, title, description) => {
  window.localStorage.setItem(LANG_STORAGE_KEY, stored);
  document.head.innerHTML = `<title>Community Discussions · dota2.ai</title>
    <link rel="canonical" href="https://dota2.ai/community">
    <meta name="description" content="Discuss Dota 2 replays">
    <meta property="og:url" content="https://dota2.ai/community">`;
  start(path);
  expect(document.documentElement.lang).toBe(docLang);
  expect(document.title).toBe(`${title} · dota2.ai`);
  expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toContain(description);
  expect(canonical()?.href).toBe(`https://dota2.ai/community?lang=${lang}`);
  expect(og()).toBe(canonical()?.href);
  expect(document.head.querySelector(`link[hreflang="${lang}"]`)?.getAttribute('href')).toBe(canonical()?.href);
});

it('keeps the initial server link, then follows language changes, navigation and Back', () => {
  document.head.innerHTML = '<title>玩家讨论区 · dota2.ai</title><link rel="canonical" href="https://dota2.ai/community?lang=zh">';
  const original = canonical();
  start('/community?lang=zh&internal=1');
  expect(canonical()).toBe(original);
  click('Español');
  expect(document.title).toBe('Foro de la comunidad · dota2.ai');
  expect(canonical()?.href).toBe('https://dota2.ai/community?lang=es');
  expect(og()).toBe(canonical()?.href);
  click('Home');
  expect(canonical()?.href).toBe('https://dota2.ai/?lang=es');
  expect(document.head.querySelector('link[hreflang="zh"]')?.getAttribute('href')).toBe('https://dota2.ai/?lang=zh');
  click('Back');
  expect(canonical()?.href).toBe('https://dota2.ai/community?lang=es');
  expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
  expect(document.head.querySelectorAll('link[hreflang]')).toHaveLength(5);
  click('Thread');
  expect(document.head.querySelectorAll('link[rel="canonical"],link[hreflang]')).toHaveLength(0);
  expect(og()).toBeUndefined();
  click('Back');
  expect(og()).toBe('https://dota2.ai/community?lang=es');
});

it('does not overwrite a direct match preview', () => {
  document.head.innerHTML = '<title>Match review</title><meta property="og:url" content="https://dota2.ai/r/9091400302?hero=axe">';
  start('/r/9091400302?hero=axe');
  expect(document.title).toBe('Match review');
  expect(og()).toBe('https://dota2.ai/r/9091400302?hero=axe');
  expect(canonical()).toBeNull();
});

// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ToolCard } from '../../packages/dsh/src/client/ToolCard';
import { en, es, ru, zh } from '../../packages/dsh/src/client/locales';
import { dispatchMechanicsQuery } from '../../lib/data/kb/dispatch.js';

afterEach(() => cleanup());

const dictOf = (lang: 'en' | 'zh' | 'ru' | 'es') => (lang === 'zh' ? zh : lang === 'ru' ? ru : lang === 'es' ? es : en);

describe('DSH ToolCard KB previews, player_coach summary, and safe panel_route (PR-6)', () => {
  it('renders localized Mechanics KB titles, dispatcher-shaped rule previews in requested language, kb_patch badge, and wiki_conflicts_overridden count', () => {
    const expectedTitles: Record<'en' | 'zh' | 'ru' | 'es', string> = {
      en: 'dota2.ai · Mechanics KB',
      zh: 'dota2.ai · 机制知识库',
      ru: 'dota2.ai · База механик',
      es: 'dota2.ai · Base de mecánicas',
    };

    for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
      const dict = dictOf(lang);
      const payload = dispatchMechanicsQuery({ source: 'kb', mode: 'rule', query: 'armor', lang }) as any;
      const firstRule = payload.rules?.[0];
      expect(typeof firstRule?.[lang]).toBe('string');

      const { container, unmount } = render(
        <ToolCard
          toolName="dota2ai_mechanics_lookup"
          block={{
            call: { argsRaw: JSON.stringify({ mode: 'rule', query: 'armor', lang }) },
            content: [{
              type: 'text',
              text: JSON.stringify(payload),
            }],
          }}
          t={(k) => dict[k]}
          openPath={() => {}}
        />,
      );
      const titleEl = container.querySelector('.dota2ai-tool-brand strong');
      const previewEl = container.querySelector('.dota2ai-tool-highlight-top');
      const badgeEl = container.querySelector('.dota2ai-tool-badge.is-cached');
      const pillEl = container.querySelector('.dota2ai-tool-chapter');
      expect(titleEl?.textContent).toBe(expectedTitles[lang]);
      expect(previewEl?.textContent).toBe(firstRule[lang]);
      if (lang !== 'en') {
        expect(previewEl?.textContent).not.toBe(firstRule.en);
      }
      expect(badgeEl?.textContent).toContain(payload.kb_patch);
      expect(pillEl?.textContent).toContain(String(payload.wiki_conflicts_overridden.length));
      unmount();
    }

    // Also verify uiLang fallback when args omit lang (e.g. Russian UI reading a multi-language rule payload).
    const zhMultiLangPayload = dispatchMechanicsQuery({ source: 'kb', mode: 'rule', query: 'armor', lang: 'zh' }) as any;
    const { container: ruContainer, unmount: unmountRu } = render(
      <ToolCard
        toolName="dota2ai_mechanics_lookup"
        block={{
          call: { argsRaw: JSON.stringify({ mode: 'rule', query: 'armor' }) },
          content: [{ type: 'text', text: JSON.stringify(zhMultiLangPayload) }],
        }}
        t={(k) => ru[k]}
        openPath={() => {}}
      />,
    );
    expect(ruContainer.querySelector('.dota2ai-tool-highlight-top')?.textContent).toBe(zhMultiLangPayload.rules[0].ru);
    unmountRu();
  });

  it('renders dota2ai_player_coach verdict, analyzed_games badge, and navigates to panel_route #player-coach', () => {
    const openPath = vi.fn();
    const { container, getByRole } = render(
      <ToolCard
        toolName="dota2ai_player_coach"
        block={{
          call: { argsRaw: JSON.stringify({ account: '86745912', lang: 'zh' }) },
          content: [{
            type: 'text',
            text: JSON.stringify({
              status: 'ready',
              account_id: 86745912,
              lang: 'zh',
              review: { verdict: '近 10 场中期防装节奏偏慢，先补 BKB 再开团。' },
              dossier_meta: { analyzed_games: 10 },
              panel_route: '/p/86745912?lang=zh#player-coach',
            }),
          }],
        }}
        t={(k) => zh[k]}
        openPath={openPath}
      />,
    );

    expect(container.textContent).toContain('dota2.ai · 玩家维度跨场复盘');
    expect(container.textContent).toContain('近 10 场中期防装节奏偏慢');
    expect(container.textContent).toContain('分析 10 场');
    fireEvent.click(getByRole('button'));
    expect(openPath).toHaveBeenCalledWith('/p/86745912?lang=zh#player-coach');
  });

  it('uses safe relative panel_route for patch_advisor (/patch?lang=...) and rejects forged external URLs', () => {
    const openPath = vi.fn();
    const { getByRole, unmount } = render(
      <ToolCard
        toolName="dota2ai_patch_advisor"
        block={{
          call: { argsRaw: JSON.stringify({ question: '7.42 changes', lang: 'en' }) },
          content: [{
            type: 'text',
            text: JSON.stringify({
              status: 'ok',
              lang: 'en',
              answer: 'Patch 7.42a adjusted BKB and several offlaners.',
              panel_route: '/patch?lang=en',
            }),
          }],
        }}
        t={(k) => en[k]}
        openPath={openPath}
      />,
    );

    fireEvent.click(getByRole('button'));
    expect(openPath).toHaveBeenCalledWith('/patch?lang=en');
    unmount();

    for (const malicious of [
      'https://evil.test/phish',
      '//evil.test/phish',
      'javascript:alert(1)',
      '/patch?lang=en\r\nSet-Cookie: evil=1',
    ]) {
      const openBad = vi.fn();
      const view = render(
        <ToolCard
          toolName="dota2ai_patch_advisor"
          block={{
            call: { argsRaw: JSON.stringify({ question: 'test', lang: 'en' }) },
            content: [{
              type: 'text',
              text: JSON.stringify({
                status: 'ok',
                lang: 'en',
                answer: 'Summary',
                panel_route: malicious,
              }),
            }],
          }}
          t={(k) => en[k]}
          openPath={openBad}
        />,
      );
      fireEvent.click(view.getByRole('button'));
      expect(openBad).toHaveBeenCalledWith('/?lang=en');
      view.unmount();
    }
  });
});

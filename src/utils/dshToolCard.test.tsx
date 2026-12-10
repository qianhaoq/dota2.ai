// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ToolCard } from '../../packages/dsh/src/client/ToolCard';
import { en, es, ru, zh } from '../../packages/dsh/src/client/locales';

afterEach(() => cleanup());

const dictOf = (lang: 'en' | 'zh' | 'ru' | 'es') => (lang === 'zh' ? zh : lang === 'ru' ? ru : lang === 'es' ? es : en);

describe('DSH ToolCard KB previews, player_coach summary, and safe panel_route (PR-6)', () => {
  it('renders localized Mechanics KB titles, rule/item previews, kb_patch badge, and wiki_conflicts_overridden count', () => {
    const expectedTitles: Record<'en' | 'zh' | 'ru' | 'es', string> = {
      en: 'dota2.ai · Mechanics KB',
      zh: 'dota2.ai · 机制知识库',
      ru: 'dota2.ai · База механик',
      es: 'dota2.ai · Base de mecánicas',
    };

    for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
      const dict = dictOf(lang);
      const { container, unmount } = render(
        <ToolCard
          toolName="dota2ai_mechanics_lookup"
          block={{
            call: { argsRaw: JSON.stringify({ mode: 'rule', query: 'debuff immunity' }) },
            content: [{
              type: 'text',
              text: JSON.stringify({
                kind: 'kb_rule',
                kb_patch: '7.42a',
                rules: [{ id: 'debuff_immunity_rules', title: 'Debuff Immunity & BKB Piercing' }],
                wiki_conflicts_overridden: [{ id: 'c1' }, { id: 'c2' }],
              }),
            }],
          }}
          t={(k) => dict[k]}
          openPath={() => {}}
        />,
      );
      expect(container.textContent).toContain(expectedTitles[lang]);
      expect(container.textContent).toContain('Debuff Immunity & BKB Piercing');
      expect(container.textContent).toContain('7.42a');
      expect(container.textContent).toContain('2');
      unmount();
    }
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

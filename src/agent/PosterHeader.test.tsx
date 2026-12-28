// @vitest-environment jsdom
/**
 * The poster at the top of a match page (#633, the poster look): what the scoreboard holds and the review's
 * verdict, on the hero's colour. With the look off the page is as it was.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PosterHeader, renderUrl } from './PosterHeader';
import { verdictLines } from './posterText';
import { AgentMatchPage } from './AgentMatchPage';
import { posterVars } from './heroHue';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';

const ui = vi.hoisted(() => ({ lang: 'en' }));
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: ui.lang, setLang: () => {} }) }));

const beast = { hero: 'beastmaster', team: 'dire' as const, hero_id: 38, en: 'Beastmaster', zh: '兽王' };
const axe = { hero: 'axe', team: 'radiant' as const, hero_id: 2, en: 'Axe', zh: '斧王' };
const board: any = {
  match: { id: 9100904020, duration: 2551, radiant_win: true, score: [51, 43], patch: '7.42', game_mode: 22, mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true, turbo: false },
  players: [
    { slot: 0, radiant: true, kda: [4, 12, 14], hero: { id: 2, en: 'Axe', zh: '斧王', slug: 'axe', img: null } },
    { slot: 1, radiant: false, kda: [9, 11, 18], account_id: 77, hero: { id: 38, en: 'Beastmaster', zh: '兽王', slug: 'beastmaster', img: null } },
  ],
};
const verdictZh = '你前 10 分钟死了 4 次，对线就输了。30:26 那波团战是转折点。下一局先出天堂之戟。';

afterEach(() => {
  ui.lang = 'en';
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
  for (const n of Object.keys(posterVars(null))) document.documentElement.style.removeProperty(n);
  configureDota2AiRuntime({ surface: 'web' });
});

describe('a verdict as lines', () => {
  it('one sentence to a line, in Chinese and in English, nothing dropped or reworded', () => {
    expect(verdictLines(verdictZh)).toEqual(['你前 10 分钟死了 4 次，对线就输了。', '30:26 那波团战是转折点。', '下一局先出天堂之戟。']);
    const en = 'You died 4 times before 10:00. The 30:26 fight turned it! Buy Halberd first?';
    expect(verdictLines(en)).toEqual(['You died 4 times before 10:00.', 'The 30:26 fight turned it!', 'Buy Halberd first?']);
    expect(verdictLines(en).join(' ')).toBe(en);
    expect(verdictLines(verdictZh).join('')).toBe(verdictZh);
  });

  it('a number with a point and a clock stay whole, and a closing quote stays with its sentence', () => {
    expect(verdictLines('Net worth fell 2.5k behind by 12:30. Then it was over.')).toEqual(['Net worth fell 2.5k behind by 12:30.', 'Then it was over.']);
    expect(verdictLines('他说“先打肉山。”然后团灭了。')).toEqual(['他说“先打肉山。”', '然后团灭了。']);
    expect(verdictLines('He said "go." Then he left?! Nobody followed.')).toEqual(['He said "go."', 'Then he left?!', 'Nobody followed.']);
    expect(verdictLines('One sentence, no full stop')).toEqual(['One sentence, no full stop']);
  });

  it('more sentences than lines: the rest stays on the last line', () => {
    expect(verdictLines('A. B. C. D. E. F.')).toEqual(['A.', 'B.', 'C.', 'D. E. F.']);
    expect(verdictLines('一。二。三。四。五。')).toEqual(['一。', '二。', '三。', '四。五。']);
    expect(verdictLines('A. B. C.', 2)).toEqual(['A.', 'B. C.']);
  });

  it('no verdict is no line', () => {
    for (const none of [null, undefined, '', '   ']) expect(verdictLines(none as any)).toEqual([]);
  });
});

describe('the poster', () => {
  const mount = (props: Partial<React.ComponentProps<typeof PosterHeader>> = {}) => {
    const onPickHero = vi.fn();
    const view = render(<PosterHeader matchId="9100904020" lang="zh" hero={beast} board={board} verdict={verdictZh} onPickHero={onPickHero} {...props} />);
    return { ...view, onPickHero, poster: view.container.querySelector('.pz-poster') as HTMLElement };
  };

  it('says the result, the score with the reader\'s side first, the hero, and the verdict a sentence to a line', () => {
    const { poster } = mount();
    expect(poster.id).toBe('review-lead');
    expect(poster.querySelector('.pz-result')!.textContent).toBe('败北');
    const score = poster.querySelector('.pz-score')!;
    expect(score.textContent).toBe('43 : 51');
    expect(score.getAttribute('aria-label')).toBe('夜魇 43，天辉 51');
    expect(poster.querySelector('.pz-who')!.textContent).toBe('兽王，夜魇，42:31');
    const h1 = within(poster).getByRole('heading', { level: 1 });
    expect(Array.from(h1.querySelectorAll('span')).map((s) => s.textContent)).toEqual(verdictLines(verdictZh));
    expect(poster.querySelector('.pz-sub')!.textContent).toBe('9 杀11 死18 助攻版本 7.42全英雄选择 天梯比赛 9100904020');
    expect(poster.classList.contains('has-verdict')).toBe(true);
  });

  it('the winner\'s poster says victory, in the reader\'s language', () => {
    const { poster } = mount({ hero: axe, lang: 'en', verdict: 'You won the lanes. Then the game.' });
    expect(poster.querySelector('.pz-result')!.textContent).toBe('Victory');
    expect(poster.querySelector('.pz-score')!.textContent).toBe('51 : 43');
    expect(poster.querySelector('.pz-score')!.getAttribute('aria-label')).toBe('Radiant 51, Dire 43');
    expect(poster.querySelector('.pz-who')!.textContent).toBe('Axe, Radiant, 42:31');
    expect(poster.querySelector('.pz-sub')!.textContent).toBe('4 kills12 deaths14 assistsPatch 7.42All Pick rankedMatch 9100904020');
    expect(poster.getAttribute('data-lang')).toBe('en');
  });

  it('what the scoreboard does not hold is left out, never filled in', () => {
    // No scoreboard at all: no result, no score, no numbers.
    const bare = mount({ board: null });
    expect(bare.poster.querySelector('.pz-result')).toBeNull();
    expect(bare.poster.querySelector('.pz-score')).toBeNull();
    expect(bare.poster.querySelector('.pz-who')!.textContent).toBe('兽王，夜魇');
    expect(bare.poster.querySelector('.pz-sub')!.textContent).toBe('比赛 9100904020');
    expect(bare.poster.textContent).not.toMatch(/胜利|败北|0 : 0|0 杀/);
    cleanup();
    // A scoreboard without a winner, a score, a patch or this seat's numbers.
    const thin = mount({ board: { match: { radiant_win: null, score: null, duration: null, patch: null, mode: null }, players: [{ slot: 1, radiant: false, kda: [9, null, 18], hero: { id: 38, slug: 'beastmaster' } }] } as any });
    expect(thin.poster.querySelector('.pz-result')).toBeNull();
    expect(thin.poster.querySelector('.pz-score')).toBeNull();
    expect(thin.poster.querySelector('.pz-sub')!.textContent).toBe('比赛 9100904020');
    cleanup();
    // A score with a hole in it is no score.
    const holed = mount({ board: { ...board, match: { ...board.match, score: [51, null] } } });
    expect(holed.poster.querySelector('.pz-score')).toBeNull();
    expect(holed.poster.querySelector('.pz-result')!.textContent).toBe('败北');
  });

  it('a turbo game says so and is not called ranked', () => {
    const { poster } = mount({ board: { ...board, match: { ...board.match, turbo: true, game_mode: 23, mode: { en: 'Turbo', zh: '加速模式' } } } });
    expect(poster.querySelector('.pz-sub')!.textContent).toBe('9 杀11 死18 助攻版本 7.42加速模式比赛 9100904020');
  });

  it('before the review is written it names the hero, and offers nothing to copy', () => {
    const { poster } = mount({ verdict: null });
    expect(within(poster).getByRole('heading', { level: 1 }).textContent).toBe('兽王');
    expect(poster.classList.contains('has-verdict')).toBe(false);
    expect(within(poster).queryByRole('button', { name: '复制这句结论' })).toBeNull();
    expect(within(poster).getByRole('button', { name: '换英雄' })).toBeTruthy();
  });

  it('shows the hero\'s render from the site\'s own files, and goes without one that does not load', () => {
    const { poster } = mount();
    const img = poster.querySelector('img.pz-render') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/renders/beastmaster.webp');
    expect(img.getAttribute('alt')).toBe('');
    fireEvent.error(img);
    expect(poster.querySelector('img.pz-render')).toBeNull();
    // The text is all still there.
    expect(within(poster).getByRole('heading', { level: 1 }).textContent).toBe(verdictZh);
  });

  it('hosted elsewhere (DSH) the render comes from the public site', () => {
    expect(renderUrl('beastmaster', 'web')).toBe('/renders/beastmaster.webp');
    expect(renderUrl('vengeful_spirit', 'web')).toBe('/renders/vengefulspirit.webp');
    configureDota2AiRuntime({ surface: 'dsh' });
    expect(renderUrl('anti_mage', 'dsh')).toBe('https://dota2.ai/renders/antimage.webp');
    expect(renderUrl('beastmaster', 'dsh')).toBe('https://dota2.ai/renders/beastmaster.webp');
    const { poster } = mount();
    expect(poster.querySelector('img.pz-render')!.getAttribute('src')).toBe('https://dota2.ai/renders/beastmaster.webp');
  });

  it('copies the verdict as written, changes hero, and carries the page\'s own controls', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { poster, onPickHero } = mount({ extra: <button type="button">team review</button>, autoSelectedMine: true });
    fireEvent.click(within(poster).getByRole('button', { name: '复制这句结论' }));
    await waitFor(() => expect(within(poster).getByRole('button', { name: '已复制' })).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(verdictZh);
    fireEvent.click(within(poster).getByRole('button', { name: '换英雄' }));
    expect(onPickHero).toHaveBeenCalledWith(null);
    expect(within(poster).getByRole('button', { name: 'team review' })).toBeTruthy();
    expect(poster.querySelector('.pz-mine')!.textContent).toBe('你的英雄');
  });

  it('a clock in the verdict shows that moment on the map where the page has one, and is plain text where it has none (Codex on #637)', () => {
    const onJumpTime = vi.fn();
    const withMap = mount({ onJumpTime });
    const h1 = within(withMap.poster).getByRole('heading', { level: 1 });
    // The lines read the same: the clock is a button inside its sentence.
    expect(Array.from(h1.querySelectorAll('span')).map((s) => s.textContent)).toEqual(verdictLines(verdictZh));
    const clock = within(h1).getByRole('button', { name: '在地图上看 30:26' });
    expect(clock.textContent).toBe('30:26');
    fireEvent.click(clock);
    expect(onJumpTime).toHaveBeenCalledWith(30 * 60 + 26);
    // "前 10 分钟" and "4 次" are not clocks.
    expect(within(h1).getAllByRole('button')).toHaveLength(1);
    cleanup();
    const noMap = mount();
    expect(within(noMap.poster).getByRole('heading', { level: 1 }).querySelector('button')).toBeNull();
    expect(within(noMap.poster).getByRole('heading', { level: 1 }).textContent).toBe(verdictZh);
  });

  it('a clipboard that refuses leaves the button as it was', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    const { poster } = mount();
    fireEvent.click(within(poster).getByRole('button', { name: '复制这句结论' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(within(poster).getByRole('button', { name: '复制这句结论' })).toBeTruthy();
  });

  it('renders the Player Battle HUD Strip with telemetry stats and 6 final item icons + spike timings when present, omitting null fields', () => {
    const richBoard: any = {
      ...board,
      players: [
        board.players[0],
        {
          ...board.players[1],
          last_hits: 215,
          denies: 14,
          net_worth: 21450,
          gpm: 505,
          xpm: 620,
          hero_damage: 28400,
          items: [
            { key: 'helm_of_the_overlord', en: 'Helm of the Overlord', zh: '支配头盔', img: null },
            { key: 'ultimate_scepter', en: "Aghanim's Scepter", zh: '阿哈利姆神杖', img: null },
            { key: 'blink', en: 'Blink Dagger', zh: '闪烁匕首', img: null },
          ],
        },
      ],
      spikes: [
        { slot: 1, items: [{ time: 940, item: { key: 'helm_of_the_overlord', en: 'Helm of the Overlord', zh: '支配头盔' } }] },
      ],
    };
    const { poster } = mount({ board: richBoard, lang: 'en', verdict: 'Hold Roar for PA.' });
    const hud = poster.querySelector('.pz-hud') as HTMLElement;
    expect(hud).toBeTruthy();
    expect(hud.textContent).toContain('9 / 11 / 18');
    expect(hud.textContent).toContain('215 / 14');
    expect(hud.textContent).toContain('21.4k');
    expect(hud.textContent).toContain('505 / 620');
    expect(hud.textContent).toContain('28.4k');
    const imgs = hud.querySelectorAll('.pz-hud-item img');
    expect(imgs).toHaveLength(3);
    expect(imgs[0].getAttribute('src')).toContain('/items/helm_of_the_overlord.png');
    expect(hud.querySelector('.pz-hud-item-t')!.textContent).toBe('15:40');
    cleanup();

    // Missing/null stats stay omitted (never fabricated as 0) and card mode omits the HUD strip.
    const partialBoard: any = {
      ...board,
      players: [
        board.players[0],
        {
          ...board.players[1],
          last_hits: null,
          denies: null,
          net_worth: 12000,
          gpm: null,
          xpm: null,
          hero_damage: null,
          items: [],
        },
      ],
    };
    const partial = mount({ board: partialBoard, lang: 'en', verdict: 'Win lanes.' });
    const partialHud = partial.poster.querySelector('.pz-hud') as HTMLElement;
    expect(partialHud).toBeTruthy();
    expect(partialHud.textContent).toContain('12.0k');
    expect(partialHud.textContent).not.toContain('LH/DN');
    expect(partialHud.textContent).not.toContain('GPM');
    expect(partialHud.textContent).not.toContain('Hero DMG');
    expect(partialHud.querySelector('.pz-hud-items')).toBeNull();
    cleanup();

    const cardView = render(
      <PosterHeader
        matchId="9100904020"
        lang="en"
        hero={beast}
        board={richBoard}
        verdict="Hold Roar for PA."
        card={{ heading: 'h3', action: <a href="/r/9100904020?hero=beastmaster">Open</a> }}
      />,
    );
    expect(cardView.container.querySelector('.pz-hud')).toBeNull();
  });
});

describe('the match page', () => {
  const heroes = [axe, beast];
  const review = {
    schema: 'dota2.ai/deep-review@1', match_id: 9100904020, hero: 'beastmaster', lang: 'en',
    verdict: 'The roar was never kept for Phantom Assassin. The 30:26 fight turned it.', mainline: [],
    findings: [{ title: 'Roar on the wrong target', claim: 'Three of ten went to Axe.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: 'Roared into her BKB; stunned 3.4 s.' }], fix: 'Keep it for her.' }],
    highlights: [], chapters: [], blind_spots: ['Vision.'],
    data_patch: { name: '7.42', exact: true },
  };
  const overview = { status: 'ok', ref: 'overview', kind: 'overview', names: {}, record: { duration: { t: 2551 }, fights: [{ ref: 'fight:11', from: 1826, to: 1848, clock: '30:26–30:48', my_team_deaths: 5, enemy_deaths: 3 }], turning_fight: { ref: 'fight:11', clock: '30:26–30:48' } } };
  const routes: Record<string, any> = {
    '/api/agent/9100904020/scoreboard': board,
    'ref=overview': overview,
    '/review?': { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
    '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
  };
  const open = (path: string) => {
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input);
      const key = Object.keys(routes).find((k) => (/^\/api\/agent\/\d+$/.test(k) ? url === k : url.includes(k)));
      return new Response(JSON.stringify(key ? routes[key] : { code: 'not_found' }), { status: key ? 200 : 404, headers: { 'content-type': 'application/json' } });
    }));
    (navigator as any).sendBeacon = () => true;
    return render(
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );
  };

  it('the poster stands at the top of the match page, in the hero\'s colours', async () => {
    open('/r/9100904020?hero=beastmaster&lang=en');
    const h1 = await screen.findByRole('heading', { level: 1 }, { timeout: 8000 });
    const poster = h1.closest('.pz-poster') as HTMLElement;
    expect(poster).toBeTruthy();
    await waitFor(() => expect(Array.from(h1.querySelectorAll('span')).map((s) => s.textContent)).toEqual(['The roar was never kept for Phantom Assassin.', 'The 30:26 fight turned it.']), { timeout: 8000 });
    // One verdict, one landmark for it: not the banner, and not the document's own lead again.
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.querySelectorAll('#review-lead')).toHaveLength(1);
    expect(document.querySelector('.ag-banner')).toBeNull();
    expect(document.querySelector('.ag-lead')).toBeNull();
    expect(poster.querySelector('.pz-result')!.textContent).toBe('Defeat');
    expect(poster.querySelector('.pz-score')!.textContent).toBe('43 : 51');
    // The rest of the review is there, and what its numbers were read from is still said.
    expect(await screen.findByRole('heading', { name: /Roar on the wrong target/ })).toBeTruthy();
    expect(document.querySelector('.ag-doc .ag-patch')).toBeTruthy();
    expect(document.documentElement.style.getPropertyValue('--dota2ai-hero')).toBe(posterVars('beastmaster')['--dota2ai-hero']);
    // The replay is parsed, so its map is on the page: the clock in the verdict leads to it.
    expect(within(h1).getByRole('button', { name: 'Show 30:26 on the map' }).textContent).toBe('30:26');
    // Under the poster, the review as cards; the page's bar names the sections that are there, each a real target.
    expect(document.querySelector('article.pz-doc')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'The 30:26 fight: your team lost 5, theirs lost 3' })).toBeTruthy();
    const links = Array.from(document.querySelectorAll('.ag-subnav-link')) as HTMLAnchorElement[];
    expect(links.map((a) => a.textContent)).toEqual(['Top', 'What to fix', 'Turning point', 'Deep dive']);
    for (const a of links) expect(document.getElementById(a.getAttribute('href')!.slice(1)), a.getAttribute('href')!).toBeTruthy();
    // The page does not vouch for itself: with nothing removed and the replay read, there is no line to add.
    expect(document.querySelector('.ag-checked')).toBeNull();
    expect(document.body.textContent).not.toContain('checked against the replay');
  }, 20000);

  it('lines the check removed are still said, in a sentence of their own', async () => {
    const kept = routes['/review?'];
    routes['/review?'] = { ...kept, verification: { repaired: false, dropped: 2 } };
    try {
      open('/r/9100904020?hero=beastmaster&lang=en');
      await screen.findByRole('heading', { name: /Roar on the wrong target/ }, { timeout: 8000 });
      expect(document.querySelector('.ag-checked')!.textContent).toBe('2 removed for lack of evidence.');
    } finally {
      routes['/review?'] = kept;
    }
  }, 20000);

  it('a review written without the replay has no map, so the clock in its verdict is plain text', async () => {
    const withMap = routes['/review?'];
    routes['/review?'] = { ...withMap, source_mode: 'opendota_parsed_only', review: { ...review, source_mode: 'opendota_parsed_only' } };
    try {
      open('/r/9100904020?hero=beastmaster&lang=en');
      const h1 = await screen.findByRole('heading', { level: 1 }, { timeout: 8000 });
      await waitFor(() => expect(h1.textContent).toBe('The roar was never kept for Phantom Assassin.The 30:26 fight turned it.'), { timeout: 8000 });
      expect(h1.querySelector('button')).toBeNull();
      // What a reader should know stays: this review was written without the replay. No map, so no link to one.
      expect(document.querySelector('.ag-checked')!.textContent!.length).toBeGreaterThan(20);
      expect(Array.from(document.querySelectorAll('.ag-subnav-link')).map((a) => a.textContent)).not.toContain('Map');
      expect(document.getElementById('review-map')).toBeNull();
    } finally {
      routes['/review?'] = withMap;
    }
  }, 20000);

  it('before a hero is chosen there is no poster: the match\'s strip stands, marked as a surface in ink', async () => {
    open('/r/9100904020?lang=en');
    expect(await screen.findByRole('button', { name: /Beastmaster/ }, { timeout: 8000 })).toBeTruthy();
    expect(document.querySelector('.pz-poster')).toBeNull();
    expect(document.querySelector('.ag-banner')!.classList.contains('pz-ink')).toBe(true);
    // The picker's question is the page's one heading.
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.querySelector('.ag-pick h1')).toBeTruthy();
  }, 20000);

  describe('a state of the page under the poster', () => {
    const stored = routes['/review?'];
    afterEach(() => { routes['/review?'] = stored; });
    const cases: Array<[string, any]> = [
      ['ready to start', { status: 'none' }],
      ['the review could not be written', { status: 'failed' }],
    ];

    it.each(cases)('%s: the poster has the page\'s heading, the state is titled one level down', async (_name, answer) => {
      routes['/review?'] = answer;
      open('/r/9100904020?hero=beastmaster&lang=en');
      const h1 = await screen.findByRole('heading', { level: 1 }, { timeout: 8000 });
      expect(h1.closest('.pz-poster')).toBeTruthy();
      await waitFor(() => expect(document.querySelector('.ag-state > h2')).toBeTruthy(), { timeout: 8000 });
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(document.querySelector('.ag-state > h1')).toBeNull();
      expect(document.querySelector('.ag-state > h2')!.textContent!.length).toBeGreaterThan(3);
    }, 20000);

    it('while the coach works the same holds: one heading on the page, the poster\'s', async () => {
      routes['/review?'] = { status: 'running', steps: [] };
      open('/r/9100904020?hero=beastmaster&lang=en');
      await waitFor(() => expect(document.querySelector('.ag-state > h2')).toBeTruthy(), { timeout: 8000 });
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(screen.getByRole('heading', { level: 1 }).closest('.pz-poster')).toBeTruthy();
    }, 20000);

    it('renders only one GoldCurve (never duplicates it between TacticalStage and MatchBoard) when a trace is ready before review', async () => {
      const origAvail = routes['/api/agent/9100904020'];
      routes['/api/agent/9100904020'] = { ...origAvail, radiant_gold_lead: [0, 400, 1200, -600, -1800] };
      routes['/review?'] = { status: 'none' };
      try {
        open('/r/9100904020?hero=beastmaster&lang=zh');
        await waitFor(() => expect(document.querySelector('.st-stage')).toBeTruthy(), { timeout: 8000 });
        expect(document.querySelectorAll('.ag-gold')).toHaveLength(1);
      } finally {
        routes['/api/agent/9100904020'] = origAvail;
      }
    }, 20000);

    it('applies .is-long typographic step-down for long multi-clause verdicts while keeping short verdicts at full poster display size', () => {
      const longZh = '你 16:48 准时做出阿哈利姆神杖带队拿到3565金优势，但随后跳过闪烁匕首和物理防装、又在关键团把全队唯一穿黑皇杖的原始咆哮交给了斧王和残血瘟疫法师，亲手把局势交给了幻影刺客收割。';
      const rLong = render(
        <PosterHeader matchId="9100904020" lang="zh" hero={beast} board={board} verdict={longZh} />,
      );
      expect(rLong.container.querySelector('.pz-poster.has-long-verdict')).toBeTruthy();
      expect(rLong.container.querySelector('.pz-verdict.is-long')).toBeTruthy();
      rLong.unmount();

      const rShort = render(
        <PosterHeader matchId="9100904020" lang="zh" hero={beast} board={board} verdict="这局输在 30:26 团战没有留咆哮给幻影刺客。" />,
      );
      expect(rShort.container.querySelector('.pz-poster.has-long-verdict')).toBeNull();
      expect(rShort.container.querySelector('.pz-verdict.is-long')).toBeNull();
    });
  });
});

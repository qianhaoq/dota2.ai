// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ReviewDoc } from './ReviewDoc';
import { clearAgentCaches, type DeepReview } from './api';

/**
 * The review in the poster look (#633): the same review as a few large cards, in the order a player reads it —
 * what to practise, what went well, where the game turned, what to change, the card to take along, then the
 * whole game. The page's poster carries the verdict, so the document never opens with it.
 *
 * Every number on a card is one the review or the overview record holds: the tests below blank each source and
 * expect the line gone, not a "0" or a guess.
 */

const finding = (n: number, extra: Partial<DeepReview['findings'][number]> = {}) => ({
  title: `Finding ${n}`,
  claim: `Claim ${n}.`,
  fix: `Fix ${n}.`,
  evidence: [{ refs: [`death:axe:${n}`], clock: `${n}0:00`, fact: `Fact ${n}.` }],
  ...extra,
});

const focus = {
  title: 'Keep Primal Roar for Phantom Assassin',
  cue: 'Phantom Assassin shows on the map after 25:00.',
  action: 'Hold the roar until she jumps.',
  why: 'At 30:26 the roar went on Necrophos and she killed four.',
  check_domain: 'post_fight_objectives' as const,
};

const review = (extra: Partial<DeepReview> = {}): DeepReview => ({
  schema: 'dota2.ai/deep-review@1',
  match_id: 7,
  hero: 'axe',
  lang: 'en',
  verdict: 'The roar was never kept for Phantom Assassin. The 30:26 fight turned it.',
  highlights: [
    {
      title: 'A roar through spell immunity at 27:27',
      detail: 'You stopped Phantom Assassin for 3.4 s.',
      evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 stunned PA for 3.4 s.' }],
    },
  ],
  findings: [finding(1), finding(2), finding(3)],
  chapters: [
    {
      topic: 'draft',
      title: 'Your ultimate is the one disable that goes through BKB',
      analysis: 'Against PA and Necrophos, Primal Roar decides the fight.',
      evidence: [{ refs: ['draft:beastmaster'], fact: '10-hero lineup breakdown.' }],
    },
  ],
  blind_spots: ['Creep positions.'],
  game_plan: { main_reason: 'team_play', why: 'Won fights did not become towers.', evidence: [] },
  next_game_focus: focus,
  ...extra,
} as DeepReview);

type Fight = Record<string, unknown>;
const turnFight: Fight = { ref: 'fight:2', from: 1826, to: 1850, clock: '30:26', my_team_deaths: 4, enemy_deaths: 1, my_team_gold_lead_before: 2500, my_team_gold_lead_2min_after: -1800 };
const firstFight: Fight = { ref: 'fight:1', from: 900, to: 925, clock: '15:00', my_team_deaths: 1, enemy_deaths: 3, my_team_gold_lead_before: 1200, my_team_gold_lead_2min_after: 2500 };

/** The overview record as the evidence route answers it; `null` = the route has none. */
function serve(record: Record<string, unknown> | null) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (record && String(url).includes('ref=overview')) {
      return new Response(JSON.stringify({ status: 'ok', ref: 'overview', kind: 'overview', names: {}, record }), { status: 200 });
    }
    return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
  }));
}
const overview = (extra: Record<string, unknown> = {}) => ({ duration: { t: 2400 }, turning_fight: { ref: 'fight:2' }, fights: [firstFight, turnFight], ...extra });

const show = (r: DeepReview, props: Partial<React.ComponentProps<typeof ReviewDoc>> = {}) =>
  render(<ReviewDoc matchId="7" review={r} lang="en" onAsk={() => {}} {...props} />);

beforeEach(() => {
  // A record is kept for the session once read: each test starts with none.
  clearAgentCaches();
  serve(null);
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('ReviewDoc in the poster look: the player-first order & 4-tab workbench', () => {
  it('reads player-first: What to fix FIRST, compact What you did well strip, unified Turning point, 4-tab Deep tactical workbench, share, then consolidated spec footer', async () => {
    serve(overview());
    show(review({
      draft_blueprint: {
        our_strengths: 'Strong pickoff.',
        our_weaknesses: 'Low BKB timing.',
        win_condition: 'Lock PA through BKB.',
        my_team_roles: [{ hero: 'axe', job: 'Frontline blink call.' }],
        enemy_roles: [{ hero: 'phantom_assassin', job: 'BKB dive.' }],
        teamfight_plan: 'Hold disable for PA.',
      },
    }), {
      goldCurve: <div data-testid="gold-curve" />,
      board: <div data-testid="board" />,
      trackMap: <div data-testid="map" />,
      share: <div data-testid="share" />,
    });
    await screen.findByRole('heading', { level: 2, name: 'Where the game turned' });

    const doc = document.querySelector('article.pz-doc')!;
    // No second verdict, no lead: the poster above the document has it.
    expect(doc.querySelector('.ag-lead')).toBeNull();
    expect(doc.textContent).not.toContain('The roar was never kept for Phantom Assassin.');
    expect(doc.querySelector('h1')).toBeNull();

    const headings = Array.from(doc.querySelectorAll(':scope > section > h2')).map((h) => h.textContent);
    expect(headings).toEqual([
      'What to fix',
      'What you did well',
      'Where the game turned',
      'Deep tactical workbench',
    ]);
    // Player-first DOM order: #review-fixes precedes #review-summary, #review-turn, #review-deep.
    const fixesSec = doc.querySelector('#review-fixes')!;
    const summarySec = doc.querySelector('#review-summary')!;
    const turnSec = doc.querySelector('#review-turn')!;
    const deepSec = doc.querySelector('#review-deep')!;
    expect(fixesSec.compareDocumentPosition(summarySec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(summarySec.compareDocumentPosition(turnSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(turnSec.compareDocumentPosition(deepSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // GoldCurve sits inside #review-turn.
    expect(within(turnSec as HTMLElement).getByTestId('gold-curve')).toBeTruthy();

    // Next-Game Focus Card UI is completely removed even when a legacy cached review contains next_game_focus.
    expect(doc.querySelector('.pz-slip')).toBeNull();
    expect(doc.querySelector('#review-focus')).toBeNull();
    expect(doc.querySelector('.pz-ticket')).toBeNull();

    // 4-tab Deep Tactical Workbench with WAI-ARIA tabs + keyboard navigation.
    const tablist = within(deepSec as HTMLElement).getByRole('tablist', { name: 'Deep dive tabs' });
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs.map((tb) => tb.textContent)).toEqual([
      '5v5 Blueprint',
      '10 Players & Benchmarks',
      'Phase Timeline',
      'Tactical Map',
    ]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(doc.querySelector('#review-blueprint')).toBeTruthy();

    // Keyboard ArrowRight switches to 10 Players & Benchmarks -> mounts #review-team with board.
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(within(doc.querySelector('#review-team') as HTMLElement).getByTestId('board')).toBeTruthy();

    // Keyboard End switches directly to Tactical Map -> mounts #review-map with trackMap.
    fireEvent.keyDown(tabs[1], { key: 'End' });
    expect(tabs[3].getAttribute('aria-selected')).toBe('true');
    expect(within(doc.querySelector('#review-map') as HTMLElement).getByTestId('map')).toBeTruthy();

    // Keyboard ArrowLeft switches to Phase Timeline -> mounts #review-chapters.
    fireEvent.keyDown(tabs[3], { key: 'ArrowLeft' });
    expect(tabs[2].getAttribute('aria-selected')).toBe('true');
    expect(doc.querySelector('#review-chapters')).toBeTruthy();

    // Share sits before the consolidated bottom specification footer (.ag-spec-footer containing .ag-blind).
    const specFooter = doc.querySelector('.ag-spec-footer')!;
    expect(specFooter.querySelector('.ag-blind')).toBeTruthy();
    expect(screen.getByTestId('share').compareDocumentPosition(specFooter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a section or workbench tab with nothing to say is not there: zero dead tabs', async () => {
    show(review({ highlights: [], next_game_focus: undefined, game_plan: undefined, blind_spots: [] }), { degraded: true });
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'What to fix' })).toBeTruthy());
    const doc = document.querySelector('article.pz-doc')!;
    expect(Array.from(doc.querySelectorAll(':scope > section > h2')).map((h) => h.textContent)).toEqual(['What to fix', 'Deep tactical workbench']);
    expect(doc.querySelector('.pz-slip')).toBeNull();
    expect(doc.querySelector('#review-focus')).toBeNull();
    expect(doc.querySelector('#review-turn')).toBeNull();
    expect(doc.querySelector('.ag-blind')).toBeNull();
    // Only Phase Timeline tab exists when blueprint, board, checkup (degraded), and map are all absent.
    const tabs = within(doc.querySelector('#review-deep') as HTMLElement).getAllByRole('tab');
    expect(tabs.map((tb) => tb.textContent)).toEqual(['Phase Timeline']);
  });
});

describe('ReviewDoc in the poster look: the cards', () => {
  it('never renders legacy next_game_focus slip, ticket, or pin buttons', () => {
    show(review(), { playerAccountId: '12345' });
    expect(document.querySelector('.pz-slip')).toBeNull();
    expect(document.getElementById('review-focus')).toBeNull();
    expect(document.querySelector('.pz-ticket')).toBeNull();
    expect(screen.queryByRole('button', { name: /Pin as next-game focus|One thing to practise/i })).toBeNull();
  });

  it('a highlight shows its title, detail, and evidence timeline open by default without redundant leading clocks or self-vouching text', () => {
    show(review());
    const card = document.querySelector('#review-summary .pz-card.is-good') as HTMLElement;
    expect(within(card).getByRole('heading', { level: 3 }).textContent).toBe('A roar through spell immunity at 27:27');
    expect(card.textContent).toContain('You stopped Phantom Assassin for 3.4 s.');
    // Details are open directly inside the card (no collapsed <details> wrapper).
    expect(card.querySelector('details.pz-more')).toBeNull();
    const ev = card.querySelector('.pz-card-ev ul.pz-ev-list') as HTMLElement;
    expect(ev).toBeTruthy();
    expect(ev.querySelector('.pz-ev-clock')!.textContent).toBe('27:27');
    expect(ev.querySelector('.pz-ev-fact')!.textContent).toBe('stunned PA for 3.4 s.');
    expect(ev.textContent).toContain('Data');
    // Nothing on the card vouches for itself.
    expect(card.textContent).not.toMatch(/verified|checked against|backed by|Show the record/i);
  });

  it('a finding pairs its takeaway on the left with open evidence details on the right; without a fix there is no fix box, and no "0"', () => {
    show(review({ findings: [finding(1), finding(2, { fix: '' }), finding(3, { fix: undefined as unknown as string })] }));
    const cards = Array.from(document.querySelectorAll('#review-fixes .pz-card.is-fix')) as HTMLElement[];
    expect(cards).toHaveLength(3);
    expect(within(cards[0]).getByRole('heading', { level: 3 }).textContent).toBe('Finding 1');
    expect(cards[0].textContent).toContain('Claim 1.');
    const fix = cards[0].querySelector('.pz-do')!;
    expect(fix.textContent).toBe('How to win itFix 1.');
    for (const card of cards.slice(1)) {
      expect(card.querySelector('.pz-do')).toBeNull();
      expect(card.textContent).not.toContain('How to win it');
      expect(card.textContent).not.toMatch(/\b0\b|undefined|null/);
    }
    expect(cards[0].querySelector('details.pz-more')).toBeNull();
    expect(cards[0].querySelector('.pz-fix-ev ul.pz-ev-list')!.textContent).toContain('Fact 1.');
  });

  it('a card the review gives a figure shows it large over its heading, with what it is; a card without one has no place kept for it', () => {
    show(review({
      highlights: [
        { title: 'A roar through spell immunity', detail: 'You stopped Phantom Assassin.', headline: { value: '3.4 s', label: 'Phantom Assassin held through her BKB' }, evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 stunned PA for 3.4 s.' }] },
        { title: 'Good', detail: 'Went well.' },
      ],
      findings: [finding(1, { headline: { value: '7 / 11', label: 'deaths to Phantom Assassin' } }), finding(2)],
    }));
    const [good, plain] = Array.from(document.querySelectorAll('#review-summary .pz-card.is-good')) as HTMLElement[];
    const fig = good.querySelector('p.pz-fig') as HTMLElement;
    expect(fig.querySelector('b')!.textContent).toBe('3.4 s');
    expect(fig.querySelector('span')!.textContent).toBe('Phantom Assassin held through her BKB');
    // The figure comes first on the card, then the heading and the sentence it belongs to.
    expect(good.firstElementChild).toBe(fig);
    expect(fig.nextElementSibling!.tagName).toBe('H3');
    expect(plain.querySelector('.pz-fig')).toBeNull();
    expect(plain.firstElementChild!.tagName).toBe('H3');
    const [first, second] = Array.from(document.querySelectorAll('#review-fixes .pz-card.is-fix')) as HTMLElement[];
    expect(first.querySelector('.pz-fig b')!.textContent).toBe('7 / 11');
    expect(first.querySelector('.pz-fig span')!.textContent).toBe('deaths to Phantom Assassin');
    expect(second.querySelector('.pz-fig')).toBeNull();
  });

  it('a figure is set as large as its length lets it fit a card: short ones full size, longer ones a step down', () => {
    const sized = (value: string) => {
      cleanup();
      show(review({ findings: [finding(1, { headline: { value, label: 'x' } })] }));
      return document.querySelector('#review-fixes .pz-fig b')!.getAttribute('data-size');
    };
    // A Chinese character takes the room of two digits.
    expect(['7', '16:48', '44%', '7次', '8.1 s', '16 场'].map(sized)).toEqual(['l', 'l', 'l', 'l', 'l', 'l']);
    expect(['7 / 11', '2,915 HP', '12 分钟', '2000 金'].map(sized)).toEqual(['m', 'm', 'm', 'm']);
    expect(['2,000 gold', '2000 金币', '100 seconds'].map(sized)).toEqual(['s', 's', 's']);
  });

  it('half a figure is no figure: a value without its label, or a label without a value, shows nothing — no "0", no empty line', () => {
    type Headline = NonNullable<DeepReview['findings'][number]['headline']>;
    const halves = [{ value: '7', label: '' }, { value: '', label: 'deaths' }, { value: '7' }, { label: 'deaths' }, null] as unknown as Headline[];
    show(review({ findings: halves.slice(0, 3).map((headline, i) => finding(i + 1, { headline })), highlights: halves.slice(3).map((headline) => ({ title: 'Good', detail: 'Went well.', headline })) }));
    expect(document.querySelector('.pz-fig')).toBeNull();
    for (const card of Array.from(document.querySelectorAll('.pz-card.is-good'))) expect(card.firstElementChild!.tagName).toBe('H3');
    for (const lead of Array.from(document.querySelectorAll('.pz-card.is-fix .pz-fix-lead'))) expect(lead.firstElementChild!.tagName).toBe('H3');
  });

  it('a card with no evidence renders no evidence rail', () => {
    show(review({ findings: [finding(1, { evidence: [] })], highlights: [{ title: 'Good', detail: 'Went well.', evidence: undefined as unknown as [] }] }));
    expect(document.querySelector('#review-fixes .pz-fix-ev')).toBeNull();
    expect(document.querySelector('#review-summary .pz-card-ev')).toBeNull();
  });

  it('the Phase Timeline tab renders the walkthrough and chapter details open by default (not folded away)', () => {
    show(review());
    const deep = document.querySelector('#review-deep') as HTMLElement;
    expect(deep).toBeTruthy();
    fireEvent.click(within(deep).getByRole('tab', { name: 'Phase Timeline' }));
    expect(deep.querySelector('details.pz-fold')).toBeNull();
    const chapters = deep.querySelector('#review-chapters') as HTMLElement;
    expect(chapters).toBeTruthy();
    expect(chapters.textContent).toContain('Your ultimate is the one disable that goes through BKB');
    // Chapter evidence is also open directly (no collapsed "Records · N" wrapper).
    expect(chapters.querySelector('details.ag-chapter-records')).toBeNull();
    expect(chapters.querySelector('.pz-chapter-ev ul.pz-ev-list')!.textContent).toContain('10-hero lineup breakdown.');
    // No decorative 01/02 numbering inside poster chapters.
    expect(chapters.querySelector('.ag-chapter-num')).toBeNull();
    expect(chapters.querySelector('.ag-chapter-step')).toBeNull();
  });
});

describe('ReviewDoc in the poster look: where the game turned', () => {
  const turn = () => document.querySelector('#review-turn .pz-turn') as HTMLElement;

  it('says the turning fight in one line, then the gold before it and two minutes after its end (when the record reads it), then the review\'s reason', async () => {
    serve(overview());
    show(review());
    const h3 = await screen.findByRole('heading', { level: 3, name: 'The 30:26 fight: your team lost 4, theirs lost 1' });
    expect(turn().contains(h3)).toBe(true);
    expect(turn().querySelector('.pz-turn-gold')!.textContent).toBe('Going in, your team was 2500 gold ahead. Two minutes after it ended, 1800 gold behind.');
    expect(turn().querySelector('.pz-turn-why')!.textContent).toContain('Won fights did not become towers.');
    // The fights of the game are drawn in the same card.
    expect(turn().querySelectorAll('.ag-strip-fight')).toHaveLength(2);
  });

  it('gold the record does not hold is not said: no "0 gold", no half sentence', async () => {
    for (const hole of [
      { my_team_gold_lead_before: null },
      { my_team_gold_lead_2min_after: null },
      { my_team_gold_lead_before: undefined, my_team_gold_lead_2min_after: undefined },
    ]) {
      clearAgentCaches();
      serve(overview({ fights: [firstFight, { ...turnFight, ...hole }] }));
      show(review());
      await screen.findByRole('heading', { level: 3, name: 'The 30:26 fight: your team lost 4, theirs lost 1' });
      expect(turn().querySelector('.pz-turn-gold')).toBeNull();
      expect(turn().textContent).not.toMatch(/Going in|Two minutes after|\b0 gold|level on gold/);
      cleanup();
    }
  });

  it('gold that was level is said as level, which is not the same as unknown', async () => {
    serve(overview({ fights: [firstFight, { ...turnFight, my_team_gold_lead_before: 0 }] }));
    show(review());
    await screen.findByRole('heading', { level: 3, name: /The 30:26 fight/ });
    expect(turn().querySelector('.pz-turn-gold')!.textContent).toBe('Going in, your team was level on gold. Two minutes after it ended, 1800 gold behind.');
  });

  it('a record that names no turning fight — or one the list of fights does not hold — claims no turn', async () => {
    for (const turning_fight of [{ none: true }, null, undefined, { ref: 'fight:9' }]) {
      clearAgentCaches();
      serve(overview({ turning_fight }));
      show(review());
      await screen.findByRole('heading', { level: 2, name: 'Turning point & fights' });
      expect(screen.queryByRole('heading', { level: 2, name: 'Where the game turned' })).toBeNull();
      expect(turn().querySelector('h3')).toBeNull();
      // (The drawing of the fights has its own caption; the card's own words are in .pz-turn-say.)
      expect(turn().querySelector('.pz-turn-say')!.textContent).not.toMatch(/fight: your team lost|Going in/);
      // The review's own reason is still the review's to give.
      expect(turn().querySelector('.pz-turn-why')!.textContent).toContain('Won fights did not become towers.');
      cleanup();
    }
  });

  it('deaths or a start the record does not hold leave the line out, and the gold with it', async () => {
    for (const hole of [{ my_team_deaths: null }, { enemy_deaths: undefined }, { from: null }]) {
      clearAgentCaches();
      serve(overview({ fights: [firstFight, { ...turnFight, ...hole }] }));
      show(review());
      await waitFor(() => expect(document.querySelectorAll('.ag-strip-fight').length).toBeGreaterThan(0));
      expect(turn().querySelector('h3')).toBeNull();
      expect(turn().querySelector('.pz-turn-gold')).toBeNull();
      expect(turn().querySelector('.pz-turn-say')!.textContent).not.toMatch(/lost null|lost 0|undefined|NaN/);
      cleanup();
    }
  });

  it('names the fight by the second it began when the record\'s clock is a span, and keeps a minus before the horn', async () => {
    serve(overview({ fights: [firstFight, { ...turnFight, clock: '30:26–30:48' }] }));
    show(review());
    expect(await screen.findByRole('heading', { level: 3, name: 'The 30:26 fight: your team lost 4, theirs lost 1' })).toBeTruthy();
    cleanup();
    clearAgentCaches();
    serve(overview({ fights: [{ ...turnFight, from: -30, to: -10, clock: '-0:30' }] }));
    show(review());
    expect(await screen.findByRole('heading', { level: 3, name: 'The -0:30 fight: your team lost 4, theirs lost 1' })).toBeTruthy();
  });

  it('with no overview record the card holds only the review\'s reason; with neither, there is no card', async () => {
    show(review());
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Turning point & fights' })).toBeTruthy());
    expect(turn().querySelector('h3')).toBeNull();
    expect(turn().querySelector('.ag-strip-fight')).toBeNull();
    expect(turn().querySelector('.pz-turn-why')!.textContent).toContain('Won fights did not become towers.');
    cleanup();
    show(review({ game_plan: undefined }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'What to fix' })).toBeTruthy());
    expect(document.querySelector('#review-turn')).toBeNull();
  });
});

describe('ReviewDoc in the poster look: the three languages and the page as it was', () => {
  it('Chinese and Russian have every heading of the look in their own words', async () => {
    serve(overview());
    show(review(), { lang: 'zh', board: <div /> });
    // (Read as text: jsdom has no layout, and the accessible name it computes puts a space between the line's parts.)
    await waitFor(() => expect(document.querySelector('.pz-turn h3')?.textContent).toBe('30:26 这波团战，你们死了 4 个，对面死了 1 个'));
    expect(document.querySelector('.pz-turn-gold')!.textContent).toBe('打之前你们经济领先 2500，打完两分钟后落后 1800。');
    expect(Array.from(document.querySelectorAll('article.pz-doc > section > h2')).map((h) => h.textContent)).toEqual([
      '问题与改法', '这局打得好的', '这局是在哪里翻的', '深度战术工作台',
    ]);
    expect(document.querySelector('.pz-do > span')!.textContent).toBe('怎么改 · 机制与赢法');
    cleanup();
    show(review(), { lang: 'ru' });
    await screen.findByRole('heading', { level: 3, name: 'Драка в 30:26: ваша команда потеряла 4, соперник — 1' });
    expect(document.querySelector('.pz-doc')!.getAttribute('data-lang')).toBe('ru');
  });

  it('opens finding Data in a full-card-width .pz-deck-stage outside .pz-fix-ev and shows zero-click .pz-glance telemetry', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('ref=build%3Aaxe')) {
        return new Response(JSON.stringify({
          status: 'ok',
          ref: 'build:axe',
          kind: 'build',
          names: { ursa: 'Ursa' },
          record: {
            damage_in_my_deaths: {
              share_from_enemy_attacks: 0.68,
              share_from_enemy_abilities_and_items: 0.32,
              by_enemy: [{ enemy: 'ursa', kills_of_me: 8, share_from_their_attacks: 0.65, share_from_their_abilities_and_items: 0.03 }],
            },
            my_big_items_in_order: [{ item: 'blink', name: 'Blink Dagger', first_held: '29:31', cost: 2250, built_for: ['initiation_or_gap_closer'] }],
            gap_closers: { mine: { item: 'blink', name: 'Blink Dagger', first_held: '29:31' }, enemies: [] },
            answers_to_top_killers: [],
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));
    const r = review({
      findings: [finding(1, {
        evidence: [
          { refs: ['build:axe'], fact: 'Blink at 29:31.' },
          { refs: ['death:axe:1'], clock: '10:00', fact: 'Died at 10:00.' },
        ],
      })],
    });
    show(r);
    const card = document.querySelector('#review-fixes .pz-fix-deck') as HTMLElement;
    // Zero-click glance strip loads automatically inside the card before any Data click.
    await waitFor(() => expect(card.querySelector('.pz-glance')).toBeTruthy());
    expect(card.querySelector('.pz-glance')!.textContent).toContain('Attacks 68%');
    expect(card.querySelector('.pz-deck-stage')).toBeNull();

    // Clicking "Data" opens the full-width .pz-deck-stage as a direct child of .pz-fix-deck (NOT inside narrow .pz-fix-ev).
    const dataBtns = within(card).getAllByRole('button', { name: 'Data' });
    fireEvent.click(dataBtns[0]);
    await waitFor(() => expect(card.querySelector('.pz-deck-stage .ag-rec')).toBeTruthy());
    expect(card.querySelector('.pz-fix-ev .pz-ev-records')).toBeNull();
    expect(card.querySelector('.pz-deck-stage')!.parentElement).toBe(card);

    // Clicking Close hides the stage cleanly.
    fireEvent.click(within(card.querySelector('.pz-deck-stage') as HTMLElement).getByRole('button', { name: 'Close' }));
    expect(card.querySelector('.pz-deck-stage')).toBeNull();
  });

  it('opens in-place Map replay when clicking a Fix evidence clock, switches Data <-> Map replay in the unified stage header, and wires Ask coach + Open in full map', async () => {
    const onAsk = vi.fn();
    const onJumpTime = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('/moment?')) {
        return new Response(JSON.stringify({
          status: 'ok',
          t: 600,
          clock: '10:00',
          from: 595,
          to: 605,
          me: 'axe',
          heroes: [{ hero: 'axe', side: 'me' }],
          frames: [{ t: 595, at: [[0, 0, 1]] }, { t: 600, at: [[120, 40, 1]] }, { t: 605, at: [[200, 80, 1]] }],
          deaths: [],
          box: { x: -1000, y: -1000, size: 2000 },
          away: [],
          not_known: [],
          place: 'river_mid',
          place_name: 'river mid',
          names: { axe: 'Axe' },
          icons: { axe: 'axe' },
        }), { status: 200 });
      }
      if (u.includes('ref=death%3Aaxe%3A1')) {
        return new Response(JSON.stringify({
          status: 'ok',
          ref: 'death:axe:1',
          kind: 'death',
          names: { axe: 'Axe', ursa: 'Ursa' },
          record: {
            t: 600,
            clock: '10:00',
            killer: 'ursa',
            place_name: 'river mid',
            attackers: [{ hero: 'ursa', dmg: 1200 }],
            snapshots: [{ dt: -5, me: { hp: 1200, max_hp: 1600 }, enemies: [{ hero: 'ursa', dist: 400 }] }],
            ready_not_cast: [],
            controls_on_me: [],
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    const r = review({
      findings: [finding(1, {
        evidence: [{ refs: ['death:axe:1'], clock: '10:00', fact: 'Died solo in river mid.' }],
      })],
    });
    show(r, { onAsk, onJumpTime });

    const card = document.querySelector('#review-fixes .pz-fix-deck') as HTMLElement;
    const clockBtn = card.querySelector('button.pz-ev-clock') as HTMLButtonElement;
    expect(clockBtn.textContent).toBe('10:00');

    // Clicking the evidence clock opens MomentReplay IN-PLACE inside .pz-deck-stage (without jarring scroll-jump to full map).
    fireEvent.click(clockBtn);
    expect(onJumpTime).not.toHaveBeenCalled();
    const stage = await waitFor(() => {
      const el = card.querySelector('.pz-deck-stage') as HTMLElement | null;
      expect(el).toBeTruthy();
      return el!;
    });
    expect(await within(stage).findByRole('img', { name: 'The map from 9:55 to 10:05' })).toBeTruthy();

    // Stage header shows connected segmented toggle (Data <-> Map replay), Ask coach CTA, Open in full map, and Close.
    const dataTab = within(stage).getByRole('button', { name: 'Data' });
    const replayTab = within(stage).getByRole('button', { name: 'Map replay' });
    expect(replayTab.getAttribute('aria-pressed')).toBe('true');
    expect(dataTab.getAttribute('aria-pressed')).toBe('false');

    // Open in full map triggers onJumpTime(600) cleanly on explicit user intent.
    fireEvent.click(within(stage).getByRole('button', { name: 'Open in full map' }));
    expect(onJumpTime).toHaveBeenCalledWith(600);

    // Ask coach about this moment sends the moment label & refs.
    fireEvent.click(within(stage).getByRole('button', { name: 'Ask coach about this moment' }));
    expect(onAsk).toHaveBeenCalledWith('10:00', ['death:axe:1']);

    // Toggling to Data in the stage header switches cleanly without scrolling up.
    fireEvent.click(dataTab);
    await waitFor(() => expect(stage.querySelector('.ag-rec')).toBeTruthy());
    expect(dataTab.getAttribute('aria-pressed')).toBe('true');
    expect(replayTab.getAttribute('aria-pressed')).toBe('false');
  });
});

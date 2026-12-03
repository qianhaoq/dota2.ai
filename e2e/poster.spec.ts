import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * The poster look (#633), end to end on the fixture server:
 * the same real agent, replay tools and verifier as e2e/agent.spec.ts. Structure, the language,
 * text contrast (axe, WCAG A and AA), and a few pictures of the parts
 * that make the look — the poster, the cards with their figure, the home's first screen.
 *
 * The pictures are taken with the web fonts held back, so they do not depend on a font host answering:
 * the look's own fallback faces are what is drawn.
 */
const MATCH = '9100904020';
const GONE = '8000000001';
const ACCOUNT = '86745912';
const TILE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGN49PQVEDFAKABLSgrFLKOkOQAAAABJRU5ErkJggg==', 'base64');

test.beforeEach(async ({ page }) => {
  await page.route('https://cdn.cloudflare.steamstatic.com/**', (route) => route.fulfill({ contentType: 'image/png', body: TILE }));
  await page.route('https://cdn.steamstatic.com/**', (route) => route.fulfill({ contentType: 'image/png', body: TILE }));
  await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', (route) => route.abort());
});

/** The finished review of the fixture game, started by a click if nobody has yet. */
async function review(page: Page, lang: 'zh' | 'en' = 'zh') {
  await page.goto(`/r/${MATCH}?hero=beastmaster&lang=${lang}`);
  const start = page.getByRole('button', { name: lang === 'zh' ? '开始复盘' : 'Review my game' });
  const doc = page.locator('.pz-doc');
  await expect(start.or(doc).first()).toBeVisible();
  if (await start.isVisible()) await start.click();
  await expect(doc).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
}

async function noSideScroll(page: Page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(sw).toBeLessThanOrEqual(cw);
}

/** No serious or critical finding of axe's WCAG A and AA rules — text contrast among them — inside `scope`. */
async function passesAxe(page: Page, scope = '.cx') {
  const res = await new AxeBuilder({ page }).include(scope).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}

test('the home: one big sentence, one box, real reviews as posters, open ecosystem and open-source channels', async ({ page }) => {
  await page.goto('/?lang=zh');
  await expect(page.locator('h1.hp-big span')).toHaveText(['这局怎么输的？', '一句话告诉你。']);
  await expect(page.locator('h1')).toHaveCount(1);
  // No un-dismissible top banner above navigation, no decorative brand subtitle pill.
  await expect(page.locator('.om-banner')).toHaveCount(0);
  await expect(page.locator('.cx-brand-sub')).toHaveCount(0);
  await expect(page.locator('header a.cx-top-gh')).toHaveAttribute('href', 'https://github.com/qianhaoq/dota2.ai');
  // The old first screen is not under it.
  await expect(page.locator('.hm-first')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '接下来会发生什么' })).toHaveCount(0);

  // The samples are posters of games the site holds, each in its hero's colour, each one a link to its review.
  // (Whether one carries a verdict or its hero's name goes by whether its review has been written yet.)
  const samples = page.locator('.hp-samples');
  await expect(samples.getByRole('heading', { name: '一份复盘长这样' })).toBeVisible();
  const posters = samples.locator('.pz-poster');
  await expect(posters).toHaveCount(2);
  await expect(posters.nth(0).getByRole('link', { name: '打开这份复盘' })).toHaveAttribute('href', `/r/${MATCH}?hero=beastmaster&lang=zh`);
  await expect(posters.nth(1).getByRole('link', { name: '打开这份复盘' })).toHaveAttribute('href', '/r/9091400302?hero=tidehunter&lang=zh');
  await expect(posters.nth(0).getByRole('heading', { level: 3 })).toBeVisible();

  // The ecosystem section (DeepSeek Harness / MCP / CLI / HTTP) is open directly — no hidden fold.
  await expect(page.locator('details.hp-ways')).toHaveCount(0);
  const ways = page.locator('section.hm-ways#ways');
  await expect(ways).toBeVisible();
  await ways.getByRole('tab', { name: 'Agent（MCP）' }).click();
  await expect(ways.getByRole('button', { name: 'Claude Desktop' })).toBeVisible();
  await ways.getByRole('tab', { name: 'DeepSeek Harness（推荐）' }).click();

  // Open-source repo & feedback channels in section + footer.
  const feedback = page.locator('section.hm-feedback');
  await expect(feedback.locator('a.hm-feedback-repo')).toHaveAttribute('href', 'https://github.com/qianhaoq/dota2.ai');
  await expect(page.locator('footer.cx-foot a[href="https://github.com/qianhaoq/dota2.ai"]')).toBeVisible();

  await noSideScroll(page);
  await passesAxe(page);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.hp-top')).toHaveScreenshot('home-top.png');

  // The look stays on for the tab: the match page a pasted id leads to is in it without being asked again.
  await page.getByRole('textbox').first().fill(MATCH);
  await page.getByRole('button', { name: '开始复盘' }).click();
  await expect(page).toHaveURL(new RegExp(`/r/${MATCH}`));
  await expect(page.getByRole('heading', { name: '你玩的是哪个英雄？' })).toBeVisible();
  await noSideScroll(page);
  await passesAxe(page);
});

test('the review as a poster: the verdict, one thing to practise, cards with a big figure, ten tiles, the rest folded', async ({ page }) => {
  await review(page);

  // The poster is the page's heading: the result, the score, the verdict a line to each part.
  const poster = page.locator('.cx-main .pz-poster').first();
  await expect(poster.locator('.pz-result')).toBeVisible();
  await expect(poster.locator('.pz-score')).toBeVisible();
  await expect(poster.getByRole('heading', { level: 1 })).toContainText('你打满了整场团战');
  await expect(page.locator('h1')).toHaveCount(1);
  // The old banner and the old lead (with its line vouching for itself) are not on the page.
  await expect(page.locator('.ag-lead')).toHaveCount(0);
  await expect(page.locator('.ag-lead-verified')).toHaveCount(0);

  // First under it: the one thing to practise, which leads to its card.
  const slip = page.locator('.pz-slip');
  await expect(slip.locator('small')).toHaveText('下一局只练这一件事');
  await expect(slip.locator('strong')).toHaveText('咆哮只留给开了黑皇杖的核心');

  // What went well: a card each, the figure large with what it is under it.
  const good = page.locator('#review-summary');
  await expect(good.getByRole('heading', { level: 2 })).toHaveText('先说做得好的');
  await expect(good.locator('.pz-card')).toHaveCount(2);
  await expect(good.locator('.pz-card').nth(0).locator('.pz-fig b')).toHaveText('3.4 秒');
  await expect(good.locator('.pz-card').nth(0).locator('.pz-fig span')).toHaveText('隔着黑皇杖晕住她');
  await expect(good.locator('.pz-card').nth(1).locator('.pz-fig b')).toHaveText('1849');

  // Where the game turned, on the dark band.
  await expect(page.locator('#review-turn .pz-turn')).toBeVisible();

  // What to change: the figure when the review has one for the card, the card as it is when it has none.
  const fixes = page.locator('#review-fixes');
  await expect(fixes.getByRole('heading', { level: 2 })).toHaveText('要改的地方');
  await expect(fixes.locator('.pz-card')).toHaveCount(2);
  await expect(fixes.locator('.pz-card').nth(0).locator('.pz-fig b')).toHaveText('36:05');
  await expect(fixes.locator('.pz-card').nth(0).locator('.pz-fig span')).toHaveText('咆哮就绪，人却倒了');
  await expect(fixes.locator('.pz-card').nth(1).locator('.pz-fig')).toHaveCount(0);
  await expect(fixes.locator('.pz-card').nth(1).getByRole('heading', { level: 3 })).toHaveText('没有跳刀也没有黑皇杖');
  await expect(fixes.locator('.pz-card').nth(0).locator('.pz-do')).toContainText('下次这样打');
  // The timeline details are open by default beside the takeaway, with redundant leading clocks removed.
  const evRail = fixes.locator('.pz-card').nth(0).locator('.pz-fix-ev ul.pz-ev-list');
  await expect(evRail).toBeVisible();
  await expect(evRail).toContainText('满血 2915 被连控致死');
  await expect(fixes.locator('details.pz-more')).toHaveCount(0);

  // Clicking "数据明细" opens a full-card-width stage below the two-column row with zero overflow and zero collision with the Coach rail.
  const firstFixCard = fixes.locator('.pz-card').nth(0);
  await firstFixCard.getByRole('button', { name: '数据明细' }).first().click();
  const stage = firstFixCard.locator('.pz-deck-stage');
  await expect(stage).toBeVisible();
  await expect(stage.locator('.ag-rec').first()).toBeVisible({ timeout: 10_000 });
  const stageMetrics = await page.evaluate(() => {
    const card = document.querySelector('#review-fixes .pz-card') as HTMLElement | null;
    const st = card?.querySelector('.pz-deck-stage') as HTMLElement | null;
    const drawer = document.querySelector('.ag-chat-drawer') as HTMLElement | null;
    const cardRect = card?.getBoundingClientRect();
    const stRect = st?.getBoundingClientRect();
    const drawerRect = drawer?.getBoundingClientRect();
    return {
      cardOverflow: card ? card.scrollWidth - card.clientWidth : -1,
      stageOverflow: st ? st.scrollWidth - st.clientWidth : -1,
      stageWidthRatio: cardRect && stRect && cardRect.width > 0 ? stRect.width / cardRect.width : 0,
      collidesDrawer: Boolean(stRect && drawerRect && drawerRect.width > 0 && stRect.right > drawerRect.left + 1),
    };
  });
  expect(stageMetrics.cardOverflow).toBeLessThanOrEqual(1);
  expect(stageMetrics.stageOverflow).toBeLessThanOrEqual(1);
  expect(stageMetrics.stageWidthRatio).toBeGreaterThan(0.8);
  expect(stageMetrics.collidesDrawer).toBe(false);
  await noSideScroll(page);
  await stage.getByRole('button', { name: '收起' }).click();
  await expect(stage).toHaveCount(0);

  // The card to take into the next game, and pinning it.
  const ticket = page.locator('#review-focus .pz-ticket');
  await expect(ticket.getByRole('heading', { level: 3 })).toHaveText('咆哮只留给开了黑皇杖的核心');
  await expect(ticket.locator('dt')).toHaveText(['当你看到', '就这样做', '这一局的依据']);
  // A clock in its words is a button to the map (and reads on the hero's colour: the axe pass below).
  await expect(ticket.locator('dd .ag-clock-jump')).toHaveText(['27:27', '27:38']);
  const pin = ticket.getByRole('button', { name: '设为下局目标' });
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await pin.click();
  await expect(ticket.getByRole('button', { name: '已设为下局目标' })).toHaveAttribute('aria-pressed', 'true');
  await slip.locator('.pz-slip-main').click();
  await expect(ticket).toBeInViewport();

  // The ten players: a tile each, the reader's own marked; every number of the old table is one fold away.
  const ten = page.locator('#review-team');
  // One title for the section: the board's own "Scoreboard" is not a second one under it.
  await expect(ten.getByRole('heading', { level: 2 })).toHaveText('这局的十个人');
  await expect(ten.locator('.pz-pl')).toHaveCount(10);
  await expect(ten.locator('.pz-pl.is-me')).toHaveCount(1);
  const full = ten.locator('details.pz-board-full');
  await expect(full).not.toHaveAttribute('open', '');
  await full.locator('summary').click();
  await expect(full.locator('tbody tr, li')).not.toHaveCount(0);

  // The whole game walkthrough is open by default in the poster design language.
  const whole = page.locator('#review-whole');
  await expect(whole.getByRole('heading', { level: 2 })).toHaveText('整局过程');
  await expect(whole.locator('details.pz-fold')).toHaveCount(0);
  await expect(whole.locator('#review-chapters')).toBeVisible();

  await noSideScroll(page);
  await passesAxe(page);
});

test('the pictures of the look: the poster and the cards with their figure', async ({ page }) => {
  await review(page);
  await expect(page.locator('.cx-main .pz-poster').first()).toHaveScreenshot('match-poster.png');
  await expect(page.locator('#review-summary')).toHaveScreenshot('cards-good.png');
  await expect(page.locator('#review-fixes')).toHaveScreenshot('cards-fixes.png');
});

test('English: the same poster in the reader\'s language', async ({ page }) => {
  await review(page, 'en');
  await expect(page.locator('.cx-main .pz-poster').first().getByRole('heading', { level: 1 })).toContainText('You showed up to every fight');
  await expect(page.locator('.pz-slip small')).toHaveText('One thing to practise next game');
  await expect(page.locator('#review-summary').getByRole('heading', { level: 2 })).toHaveText('First, what you did well');
  await expect(page.locator('#review-summary .pz-card').nth(0).locator('.pz-fig b')).toHaveText('3.4 s');
  await expect(page.locator('#review-summary .pz-card').nth(0).locator('.pz-fig span')).toHaveText('stunned through Black King Bar');
  await expect(page.locator('#review-fixes').getByRole('heading', { level: 2 })).toHaveText('What to change');
  await expect(page.locator('#review-fixes .pz-card').nth(0).locator('.pz-fig b')).toHaveText('36:05');
  await expect(page.locator('#review-focus').getByRole('heading', { level: 2 })).toHaveText('The card to take into your next game');
  await expect(page.locator('#review-team').getByRole('heading', { level: 2 })).toHaveText('The ten players');
  await noSideScroll(page);
  await passesAxe(page);
});

test('asking the coach in the look: the lookups, then the answer', async ({ page }) => {
  await review(page);
  const isMobile = test.info().project.name.startsWith('mobile');
  const chat = page.getByRole('complementary', { name: '问教练' });
  if (isMobile) {
    await expect(chat).toBeHidden();
    await page.getByRole('button', { name: '问教练 · 追问本局' }).click();
  }
  await expect(chat).toBeVisible();
  await chat.locator('.ag-suggest button').last().click();
  await expect(chat.locator('.ag-steps li')).toHaveText(['查阵亡前的情况 #9']);
  await expect(chat.locator('.ag-answer')).toContainText('36:05 那次最不应该');
  await expect(chat.locator('.ag-warn')).toHaveCount(0);
  await passesAxe(page, '.ag-chat');
  if (isMobile) {
    await page.keyboard.press('Escape');
    await expect(chat).toBeHidden();
  }
  await noSideScroll(page);
});

test('the states in the look: picking a hero, a replay that is gone, and from no replay to the review', async ({ page, request }) => {
  // Picking a hero: nothing is about one hero yet, so the page's heading is the question.
  await page.goto(`/r/${MATCH}?lang=zh`);
  await expect(page.getByRole('heading', { level: 1, name: '你玩的是哪个英雄？' })).toBeVisible();
  await noSideScroll(page);
  await passesAxe(page);

  // A replay that is gone: said plainly, nothing to start.
  await page.goto(`/r/${GONE}?hero=beastmaster&lang=zh`);
  const startGone = page.getByRole('button', { name: '开始复盘' });
  const goneHeading = page.getByRole('heading', { name: '这局的录像已经没有了' });
  await expect(startGone.or(goneHeading).first()).toBeVisible();
  if (await startGone.isVisible()) await startGone.click();
  await expect(goneHeading).toBeVisible();
  await expect(startGone).toHaveCount(0);
  await expect(page.locator('.pz-doc')).toHaveCount(0);
  await noSideScroll(page);
  await passesAxe(page);

  // An id with no replay that nobody has used: the poster names the hero, then the wait, then the review.
  let id = '';
  for (let i = 0; i < 20 && !id; i += 1) {
    const candidate = String(9100904100 + Math.floor(Math.random() * 900));
    const a = await (await request.get(`/api/agent/${candidate}`)).json();
    if (!a.trace && a.parse.status === 'none') id = candidate;
  }
  expect(id).not.toBe('');
  await page.goto(`/r/${id}?lang=zh`);
  await page.getByRole('button', { name: /兽王/ }).click();
  // About one hero now: the poster carries the page's heading, the state under it is titled one level down.
  const poster = page.locator('.cx-main .pz-poster').first();
  await expect(poster.getByRole('heading', { level: 1 })).toHaveText('兽王');
  await expect(page.getByRole('heading', { level: 2, name: '复盘这一局' })).toBeVisible();
  await passesAxe(page);
  await page.getByRole('button', { name: '开始复盘' }).click();
  await expect(page.locator('.ag-wait')).toBeVisible();
  await passesAxe(page);
  await expect(page.locator('.pz-doc')).toBeVisible({ timeout: 45_000 });
  await expect(poster.getByRole('heading', { level: 1 })).toContainText('你打满了整场团战');
  await noSideScroll(page);
});

test('a player\'s page in the look: three figures, and what each habit number rests on in words', async ({ page }) => {
  await page.route(`**/api/agent/players/${ACCOUNT}/recent*`, (r) => r.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      account_id: Number(ACCOUNT),
      empty_hint: null,
      matches: [
        { match_id: 9101000001, start_time: 1796000000, duration: 2400, hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', icon: null }, slot: 0, radiant: true, won: true, kda: [14, 2, 10], mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true },
        { match_id: 9101000002, start_time: 1795990000, duration: 2100, hero: { id: 38, en: 'Beastmaster', zh: '兽王', icon: null }, slot: 130, radiant: false, won: false, kda: [3, 9, 12], mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true },
      ],
    }),
  }));
  await page.route(`**/api/agent/players/${ACCOUNT}/profile*`, (r) => r.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ account_id: Number(ACCOUNT), name: 'Somnus', avatar: null, rank_tier: 80, source: 'opendota' }),
  }));
  await page.route(`**/api/agent/players/${ACCOUNT}/trends*`, (r) => r.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      schema: 'dota2.ai/player-trends@1', games_parsed: 4, games_considered: 4, enough_sample: true,
      match_ids: [1, 2, 3, 4], heroes_played: [],
      laning: { avg_last_hits_at_10: { value: 62.5, sample_games: 4 }, avg_deaths_before_10: { value: 1.2, sample_games: 4 } },
      farm_tempo: { avg_idle_10_to_20_s: { value: 45, sample_games: 4 }, avg_idle_after_10_s: null, avg_lane_gold_share_after_10: null },
      fights_and_objectives: { fight_participation_rate: { value: 0.72, sample_games: 4, sample_fights: 31 }, post_won_fight_objective_rate: null },
      wards: null, key_items: {},
      buyback_discipline: { late_deaths_without_buyback_per_late_game: null, diebacks_within_60s_total: null },
    }),
  }));
  await page.goto(`/p/${ACCOUNT}?lang=zh`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Somnus');
  // Games, win rate, K / D / A: three figures.
  await expect(page.locator('.pl-stat-v')).toHaveCount(3);
  // The habits: the number, and under it what it rests on, in words — a count the answer does not hold is left out.
  const trends = page.locator('.pl-trends');
  await expect(trends).toBeVisible();
  await expect(trends).toContainText('31 次团战 · 4 场');
  await expect(trends).toContainText('4 场');
  await expect(trends).not.toContainText(/n=\d/);
  await noSideScroll(page);
  await passesAxe(page);
});

test('PR 3 golden loop: 2-column replay stage, unified header toggle, in-place FightStrip, auto-open map, and poster PNG export', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await review(page, 'zh');
  const isMobile = test.info().project.name.startsWith('mobile');

  // Visual declutter invariants: no decorative AI Q&A badge, no pulsing FAB dot, no rounded pill-chip glance cluster.
  await expect(page.locator('.ag-chat-badge')).toHaveCount(0);
  await expect(page.locator('.ag-chat-fab-dot')).toHaveCount(0);
  await expect(page.locator('.pz-glance-chip')).toHaveCount(0);
  await expect(page.locator('#review-fixes .pz-glance .pz-glance-line').first()).toBeVisible({ timeout: 10_000 });

  // Clicking a Fix evidence clock opens MomentReplay IN-PLACE inside full-width .pz-deck-stage.
  const firstFix = page.locator('#review-fixes .pz-card').first();
  const clockBtn = firstFix.locator('button.pz-ev-clock').first();
  await clockBtn.click();
  const stage = firstFix.locator('.pz-deck-stage');
  await expect(stage).toBeVisible();
  const replay = stage.locator('.ag-replay');
  await expect(replay).toBeVisible({ timeout: 10_000 });

  // Verify 2-column side-by-side desktop layout (zero 440px bottleneck) and crisp touch targets (>=36px, >=13px).
  const layoutMetrics = await page.evaluate(() => {
    const st = document.querySelector('#review-fixes .pz-deck-stage') as HTMLElement | null;
    const card = document.querySelector('#review-fixes .pz-card') as HTMLElement | null;
    const canvas = st?.querySelector('.ag-replay-canvas') as HTMLElement | null;
    const side = st?.querySelector('.ag-replay-side') as HTMLElement | null;
    const drawer = document.querySelector('.ag-chat-drawer') as HTMLElement | null;
    const speedBtn = st?.querySelector('.ag-replay-speed-btn') as HTMLElement | null;
    const stRect = st?.getBoundingClientRect();
    const cardRect = card?.getBoundingClientRect();
    const canvasRect = canvas?.getBoundingClientRect();
    const sideRect = side?.getBoundingClientRect();
    const drawerRect = drawer?.getBoundingClientRect();
    const speedRect = speedBtn?.getBoundingClientRect();
    const speedFont = speedBtn ? parseFloat(getComputedStyle(speedBtn).fontSize) : 0;
    return {
      stageOverflow: st ? st.scrollWidth - st.clientWidth : -1,
      stageWidthRatio: cardRect && stRect && cardRect.width > 0 ? stRect.width / cardRect.width : 0,
      collidesDrawer: Boolean(stRect && drawerRect && drawerRect.width > 0 && stRect.right > drawerRect.left + 1),
      sideBySide: Boolean(canvasRect && sideRect && canvasRect.right <= sideRect.left + 2 && Math.abs(canvasRect.top - sideRect.top) < 40),
      speedHeight: speedRect?.height ?? 0,
      speedFont,
    };
  });
  expect(layoutMetrics.stageOverflow).toBeLessThanOrEqual(1);
  expect(layoutMetrics.stageWidthRatio).toBeGreaterThan(0.8);
  expect(layoutMetrics.collidesDrawer).toBe(false);
  expect(layoutMetrics.speedHeight).toBeGreaterThanOrEqual(35);
  expect(layoutMetrics.speedFont).toBeGreaterThanOrEqual(13);
  if (!isMobile) {
    expect(layoutMetrics.sideBySide).toBe(true);
  }
  await noSideScroll(page);
  await passesAxe(page, '#review-fixes .pz-deck-stage');

  // Unified stage header segmented toggle switches seamlessly between Map replay <-> Data.
  await stage.locator('.pz-stage-seg').getByRole('button', { name: '数据明细' }).click();
  await expect(stage.locator('.ag-rec').first()).toBeVisible({ timeout: 10_000 });
  await stage.locator('.pz-stage-seg').getByRole('button', { name: '地图回放' }).click();
  await expect(stage.locator('.ag-replay')).toBeVisible({ timeout: 10_000 });

  // Stage header "就这一刻问教练" attaches moment context and focuses ChatRail.
  await stage.getByRole('button', { name: '就这一刻问教练' }).click();
  const chat = page.getByRole('complementary', { name: '问教练' });
  await expect(chat).toBeVisible();
  await expect(chat.getByRole('textbox')).toBeFocused();
  if (isMobile) {
    await page.keyboard.press('Escape');
    await expect(chat).toBeHidden();
  }

  // FightStrip bar click selects in-place WITHOUT hijacking mobile ChatRail.
  const firstFightBar = page.locator('#review-turn .ag-strip-fight').first();
  await firstFightBar.click();
  await expect(firstFightBar).toHaveClass(/is-selected/);
  if (isMobile) await expect(chat).toBeHidden();
  await page.locator('#review-turn .ag-strip-tray').getByRole('button', { name: '回放这波团' }).click();
  await expect(page.locator('#review-turn .ag-strip-replay .ag-replay')).toBeVisible({ timeout: 10_000 });
  await noSideScroll(page);
  await passesAxe(page, '#review-turn');

  // Clicking "地图" in sticky subnav auto-opens #review-map's track fold with NO duplicate <select>.
  await page.locator('.ag-subnav').getByRole('link', { name: '地图' }).click();
  await expect(page.locator('#review-map details.ag-track-fold')).toHaveAttribute('open', '');
  await expect(page.locator('#review-map .ag-track-avatars .ag-track-av')).toHaveCount(10);
  await expect(page.locator('#review-map select')).toHaveCount(0);

  // Client-side ShareBar "保存海报图" exports a real valid PNG file with zero runtime errors.
  const share = page.locator('.ag-share');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    share.getByRole('button', { name: '保存海报图' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`dota2ai-${MATCH}-beastmaster.png`);
  const dlPath = await download.path();
  expect(dlPath).toBeTruthy();
  const bytes = readFileSync(dlPath!);
  expect(bytes.length).toBeGreaterThan(2000);
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  await expect(share.getByRole('button', { name: '海报图已保存' })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

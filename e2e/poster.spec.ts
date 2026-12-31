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
async function review(page: Page, lang: 'zh' | 'en' | 'es' = 'zh') {
  await page.goto(`/r/${MATCH}?hero=beastmaster&lang=${lang}`);
  const startLabel = lang === 'zh' ? '开始复盘' : lang === 'es' ? 'Analizar mi partida' : 'Review my game';
  const start = page.getByRole('button', { name: startLabel });
  const doc = page.locator('.pz-doc');
  const report = page.locator('.rd-details button').filter({ hasText: /查看整局分析与证据|Match notes and evidence|Análisis y pruebas/ });
  await expect(page.locator('.rd-desk')).toBeVisible();
  await expect(start.or(report).first()).toBeVisible({ timeout: 30_000 });
  if (await start.isVisible()) await start.click();
  await expect(report).toBeVisible({ timeout: 30_000 });
  await report.click();
  await expect(page).toHaveURL(/view=report/);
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

test('the home: one big sentence, one box, 2D tactical demo, real reviews as posters, and focused /developers + /patch routes', async ({ page }) => {
  await page.goto('/?lang=zh');
  await expect(page.locator('h1.hp-big span')).toHaveText(['这盘，', '怎么赢？']);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('h1')).toHaveText('这盘，怎么赢？');
  await expect(page.locator('.hp-sub')).toHaveText('贴比赛号，看赢法、亮点和失误。');
  await expect(page.locator('.hp-top textarea')).toHaveCount(0);
  // No un-dismissible top banner above navigation, no decorative brand subtitle pill.
  await expect(page.locator('.om-banner')).toHaveCount(0);
  await expect(page.locator('.cx-brand-sub')).toHaveCount(0);
  await expect(page.locator('header a.cx-top-gh')).toHaveAttribute('href', 'https://github.com/qianhaoq/dota2.ai');
  // The old first screen is not under it.
  await expect(page.locator('.hm-first')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '接下来会发生什么' })).toHaveCount(0);

  // Interactive 0-network 2D tactical demo and prominent MCP / CLI / DSH quick-connect strip + 3-card showcase sit on /.
  const heroDevBar = page.locator('.st-hero-dev-bar');
  await expect(heroDevBar).toBeVisible();
  await expect(heroDevBar.locator('a[href="/developers?lang=zh#ways-mcp"]')).toBeVisible();
  await expect(heroDevBar.locator('a[href="/developers?lang=zh#ways-cli"]')).toBeVisible();
  const demo = page.locator('.st-demo');
  await expect(demo).toBeVisible();
  await expect(demo.getByRole('tab')).toHaveCount(3);
  const agentAccess = page.locator('section.st-agent-access#agent-access');
  await expect(agentAccess).toBeVisible();
  await expect(agentAccess.locator('.st-agent-card')).toHaveCount(3);

  // The samples are posters of games the site holds, each in its hero's colour, each one a link to its review.
  // (Whether one carries a verdict or its hero's name goes by whether its review has been written yet.)
  const samples = page.locator('.hp-samples');
  await expect(samples.getByRole('heading', { name: '复盘示例' })).toBeVisible();
  const posters = samples.locator('.pz-poster');
  await expect(posters).toHaveCount(2);
  await expect(posters.nth(0).getByRole('link', { name: '打开这份复盘' })).toHaveAttribute('href', `/r/${MATCH}?hero=beastmaster&lang=zh`);
  await expect(posters.nth(1).getByRole('link', { name: '打开这份复盘' })).toHaveAttribute('href', '/r/9091400302?hero=tidehunter&lang=zh');
  await expect(posters.nth(0).getByRole('heading', { level: 3 })).toBeVisible();

  // Homepage stays focused: WatchSpectra outbound card, PatchAdvisor, and CLI/MCP/DSH docs do not clutter /.
  await expect(page.locator('section.hm-spectra')).toHaveCount(0);
  await expect(page.locator('section.hm-ways#ways')).toHaveCount(0);
  await expect(page.locator('.pa')).toHaveCount(0);

  // Open-source repo & feedback channels in section + footer.
  const feedback = page.locator('section.hm-feedback');
  await expect(feedback.locator('a.hm-feedback-repo')).toHaveAttribute('href', 'https://github.com/qianhaoq/dota2.ai');
  await expect(page.locator('footer.cx-foot a[href="https://github.com/qianhaoq/dota2.ai"]')).toBeVisible();

  await noSideScroll(page);
  await passesAxe(page);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.hp-top')).toHaveScreenshot('home-top.png');

  // Interactive 2D tactical demo beat switching works cleanly without network calls.
  await demo.getByRole('tab').nth(1).click();
  await expect(demo.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');

  // Dedicated /developers route holds the open ecosystem tabs (DSH / MCP / CLI / HTTP) and BYOK panel.
  await page.goto('/developers?lang=zh');
  const ways = page.locator('section.hm-ways#ways');
  await expect(ways).toBeVisible();
  await ways.getByRole('tab', { name: 'Agent（MCP）' }).click();
  await expect(ways.getByRole('button', { name: 'Claude Desktop' })).toBeVisible();
  await ways.getByRole('tab', { name: 'DeepSeek Harness（推荐）' }).click();
  await noSideScroll(page);
  await passesAxe(page);

  // An explicit match submission opens a named viewpoint, with every seat
  // switchable. Opening the same URL passively still offers the hero picker.
  await page.goto('/?lang=zh');
  await page.getByRole('textbox').first().fill(MATCH);
  await page.getByRole('button', { name: '开始复盘' }).click();
  await expect(page).toHaveURL(new RegExp(`/r/${MATCH}`));
  await expect(page.locator('.rd-perspective small')).toHaveText('复盘视角');
  await expect(page.locator('.rd-perspective select option')).toHaveCount(10);
  await expect(page.locator('.rd-desk .rd-scene')).toBeVisible();
  await expect(page.locator('.ag-spectra-bar')).toHaveCount(0);
  await noSideScroll(page);
  await passesAxe(page);
  await page.goto(`/r/${MATCH}?lang=zh`);
  await expect(page.getByRole('heading', { name: '你玩的是哪个英雄？' })).toBeVisible();
  await expect(page.locator('.ag-spectra-bar')).toHaveCount(0);
  await noSideScroll(page);
  await passesAxe(page);
});

test('the review as a poster: the verdict, Battle HUD items, cards with a big figure, ten tiles with items, zero focus card', async ({ page }) => {
  await review(page);

  // The poster is the page's heading: the result, the score, the verdict a line to each part, plus Battle HUD Strip.
  const poster = page.locator('.cx-main .pz-poster').first();
  await expect(poster.locator('.pz-result')).toBeVisible();
  await expect(poster.locator('.pz-score')).toBeVisible();
  await expect(poster.getByRole('heading', { level: 1 })).toContainText('你打满了整场团战');
  await expect(poster.locator('.pz-hud')).toBeVisible();
  expect(await poster.locator('.pz-hud-item img').count()).toBeGreaterThan(0);
  await expect(page.locator('h1')).toHaveCount(1);
  // The old banner, the old lead, and the retired Next-Game Focus Card UI are completely absent.
  await expect(page.locator('.ag-lead')).toHaveCount(0);
  await expect(page.locator('.ag-lead-verified')).toHaveCount(0);
  await expect(page.locator('.pz-slip')).toHaveCount(0);
  await expect(page.locator('#review-focus')).toHaveCount(0);
  await expect(page.locator('.pz-ticket')).toHaveCount(0);

  // Player-first order: #review-fixes comes FIRST directly under the verdict, BEFORE #review-summary, #review-turn, and #review-deep!
  const fixes = page.locator('#review-fixes');
  await expect(fixes.getByRole('heading', { level: 2 })).toHaveText('问题与改法');
  await expect(fixes.locator('.pz-card')).toHaveCount(2);
  await expect(fixes.locator('.pz-card').nth(0).locator('.pz-fig b')).toHaveText('36:05');
  await expect(fixes.locator('.pz-card').nth(0).locator('.pz-fig span')).toHaveText('咆哮就绪，人却倒了');
  await expect(fixes.locator('.pz-card').nth(1).locator('.pz-fig')).toHaveCount(0);
  await expect(fixes.locator('.pz-card').nth(1).getByRole('heading', { level: 3 })).toHaveText('没有跳刀也没有黑皇杖');
  await expect(fixes.locator('.pz-card').nth(0).locator('.pz-playbook')).toContainText('实战改法清单');
  await expect(fixes.locator('.pz-card').nth(1).locator('.pz-action-item img')).toHaveCount(2);

  // Compact horizontal strip of what you did well sits right below #review-fixes.
  const good = page.locator('#review-summary');
  await expect(good.getByRole('heading', { level: 2 })).toHaveText('这局打得好的');
  await expect(good.locator('.pz-card')).toHaveCount(2);
  await expect(good.locator('.pz-card').nth(0).locator('.pz-fig b')).toHaveText('3.4 秒');
  await expect(good.locator('.pz-card').nth(0).locator('.pz-fig span')).toHaveText('隔着黑皇杖晕住她');
  await expect(good.locator('.pz-card').nth(1).locator('.pz-fig b')).toHaveText('1849');

  // Unified Turning Point & Fight War-Room with GoldCurve + FightStrip.
  await expect(page.locator('#review-turn .pz-turn')).toBeVisible();
  await expect(page.locator('#review-turn .ag-gold svg')).toBeVisible();

  // Verify exact player-first DOM order: #review-fixes -> #review-summary -> #review-turn -> #review-deep.
  const orderOk = await page.evaluate(() => {
    const f = document.getElementById('review-fixes');
    const s = document.getElementById('review-summary');
    const t = document.getElementById('review-turn');
    const d = document.getElementById('review-deep');
    return Boolean(f && s && t && d
      && (f.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING)
      && (s.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)
      && (t.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING));
  });
  expect(orderOk).toBe(true);

  // Sticky subnav has 4 crisp anchors and scrolling to #review-fixes never clips the card headline under the sticky bar.
  const subnav = page.locator('.ag-subnav');
  await expect(subnav.locator('.ag-subnav-link')).toHaveText(['判词', '问题与改法', '转折点', '深度面板']);
  await subnav.getByRole('link', { name: '问题与改法' }).click();
  await page.waitForTimeout(150);
  const clipCheck = await page.evaluate(() => {
    const nav = document.querySelector('.ag-subnav')?.getBoundingClientRect();
    const h2 = document.querySelector('#review-fixes > h2')?.getBoundingClientRect();
    return { navBottom: nav?.bottom ?? 0, h2Top: h2?.top ?? 0 };
  });
  expect(clipCheck.h2Top).toBeGreaterThanOrEqual(clipCheck.navBottom - 2);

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

  // Deep Tactical Workbench (#review-deep): 3 tabs (5v5 Blueprint, 10 Players & Benchmarks, Tactical Map).
  const deep = page.locator('#review-deep');
  await expect(deep.getByRole('heading', { level: 2 }).first()).toHaveText('深度战术工作台');
  await expect(deep.getByRole('tab')).toHaveText(['5v5 阵容与团战蓝图', '10 人装备与数据', '全局轨迹图']);
  await expect(deep.locator('#review-blueprint .ag-bp-step')).toHaveCount(3);
  await deep.getByRole('tab', { name: '10 人装备与数据' }).click();
  const ten = page.locator('#review-team');
  await expect(ten.locator('.pz-pl')).toHaveCount(10);
  await expect(ten.locator('.pz-pl.is-me')).toHaveCount(1);
  expect(await ten.locator('.pz-pl .pz-pl-items img.pz-pl-item').count()).toBeGreaterThan(0);
  const full = ten.locator('details.pz-board-full');
  await expect(full).not.toHaveAttribute('open', '');
  await full.locator('summary').click();
  await expect(full.locator('tbody tr, li')).not.toHaveCount(0);

  // Switch to Tactical Map tab via keyboard ArrowRight.
  const scoreTab = deep.getByRole('tab', { name: '10 人装备与数据' });
  await scoreTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(deep.getByRole('tab', { name: '全局轨迹图' })).toHaveAttribute('aria-selected', 'true');
  await expect(deep.locator('#review-map')).toBeVisible();

  await noSideScroll(page);
  await passesAxe(page);
});

test('the pictures of the look: the poster and the cards with their figure', async ({ page }) => {
  await review(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator('.cx-main .pz-poster').first()).toHaveScreenshot('match-poster.png');
  await expect(page.locator('#review-summary')).toHaveScreenshot('cards-good.png');
  await expect(page.locator('#review-fixes')).toHaveScreenshot('cards-fixes.png');
});

test('English: the same poster in the reader\'s language', async ({ page }) => {
  await review(page, 'en');
  await expect(page.locator('.cx-main .pz-poster').first().getByRole('heading', { level: 1 })).toContainText('You showed up to every fight');
  await expect(page.locator('.pz-slip')).toHaveCount(0);
  await expect(page.locator('#review-focus')).toHaveCount(0);
  await expect(page.locator('#review-fixes').getByRole('heading', { level: 2 })).toHaveText('What to fix');
  await expect(page.locator('#review-fixes .pz-card').nth(0).locator('.pz-fig b')).toHaveText('36:05');
  await expect(page.locator('#review-summary').getByRole('heading', { level: 2 })).toHaveText('What you did well');
  await expect(page.locator('#review-summary .pz-card').nth(0).locator('.pz-fig b')).toHaveText('3.4 s');
  await expect(page.locator('#review-summary .pz-card').nth(0).locator('.pz-fig span')).toHaveText('stunned through Black King Bar');
  await expect(page.locator('#review-deep').getByRole('heading', { level: 2 }).first()).toHaveText('Deep tactical workbench');
  await noSideScroll(page);
  await passesAxe(page);
});

test('Spanish: the same poster in the reader\'s language', async ({ page }) => {
  await review(page, 'es');
  await expect(page.locator('.cx-main .pz-poster').first().getByRole('heading', { level: 1 })).toContainText('Estuviste en todas las peleas');
  await expect(page.locator('.pz-slip')).toHaveCount(0);
  await expect(page.locator('#review-focus')).toHaveCount(0);
  await expect(page.locator('#review-fixes .pz-card').nth(0).locator('.pz-fig b')).toHaveText('36:05');
  await expect(page.locator('#review-summary .pz-card').nth(0).locator('.pz-fig b')).toHaveText('3.4 s');
  await expect(page.locator('#review-summary .pz-card').nth(0).locator('.pz-fig span')).toHaveText('aturdimiento a través de Black King Bar');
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
  // The expanded report keeps the detailed fetch steps, fights and scoreboard.
  await page.goto(`/r/${id}?lang=zh&view=report`);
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
  await expect(page.locator('.ag-subnav a.ag-subnav-spectra')).toHaveAttribute('href', `https://watchspectra.com/#/match/${MATCH}`);

  // Clicking a Fix evidence clock opens MomentReplay IN-PLACE inside full-width .pz-deck-stage.
  const firstFix = page.locator('#review-fixes .pz-card').first();
  const clockBtn = firstFix.locator('button.pz-ev-clock').first();
  await clockBtn.click();
  const stage = firstFix.locator('.pz-deck-stage');
  await expect(stage).toBeVisible();
  const replay = stage.locator('.ag-replay');
  await expect(replay).toBeVisible({ timeout: 10_000 });
  // Outbound WatchSpectra links consolidated to the single sticky subnav entry.
  await expect(replay.locator('a.ag-replay-spectra')).toHaveCount(0);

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

  // Selecting the "全局轨迹图" tab in #review-deep renders HeroTrackMap automatically open (zero double-click fold, zero duplicate <select>).
  await page.locator('#review-deep').getByRole('tab', { name: '全局轨迹图' }).click();
  await expect(page.locator('#review-map .ag-track')).toBeVisible();
  await expect(page.locator('#review-map details.ag-track-fold')).toHaveCount(0);
  await expect(page.locator('#review-map .ag-track-avatars .ag-track-av')).toHaveCount(10);
  await expect(page.locator('#review-map select')).toHaveCount(0);

  // Client-side ShareBar "保存海报图" exports a real valid PNG file with zero runtime errors (no duplicate WatchSpectra banner).
  const share = page.locator('.ag-share');
  await expect(share.locator('.ag-spectra-bar')).toHaveCount(0);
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

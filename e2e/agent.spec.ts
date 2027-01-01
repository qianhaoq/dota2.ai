import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * The product end to end on the fixture server: the real agent router,
 * service, replay tools and verifier over the trace of match 9100904020,
 * with a scripted model and a fake replay pipeline (scripts/mock-agent.mjs).
 * No outbound requests. Hero art is a flat tile.
 */
const MATCH = '9100904020';
const TILE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGN49PQVEDFAKABLSgrFLKOkOQAAAABJRU5ErkJggg==', 'base64');

test.beforeEach(async ({ page }) => {
  await page.route('https://cdn.cloudflare.steamstatic.com/**', (route) => route.fulfill({ contentType: 'image/png', body: TILE }));
  await page.route('https://cdn.steamstatic.com/**', (route) => route.fulfill({ contentType: 'image/png', body: TILE }));
});

/** The finished review of the fixture game, started by a click if nobody has yet. */
async function review(page: Page, lang: 'zh' | 'en' = 'zh') {
  await page.goto(`/r/${MATCH}?hero=beastmaster&lang=${lang}`);
  const start = page.getByRole('button', { name: lang === 'zh' ? '开始复盘' : 'Review my game' });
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

test('from no replay to a review in one click: fetch, read, the coach, the review', async ({ page, request }) => {
  // An id with no replay that nobody has used: ask the server until one is untouched.
  let id = '';
  for (let i = 0; i < 20 && !id; i += 1) {
    const candidate = String(9100904100 + Math.floor(Math.random() * 900));
    const a = await (await request.get(`/api/agent/${candidate}`)).json();
    if (!a.trace && a.parse.status === 'none') id = candidate;
  }
  expect(id).not.toBe('');
  // The expanded report keeps the detailed fetch steps, fights and scoreboard.
  await page.goto(`/r/${id}?lang=zh&view=report`);
  // The roster comes from the scoreboard: there is no replay yet.
  await page.getByRole('button', { name: /兽王/ }).click();
  await expect(page.getByRole('heading', { name: '复盘这一局' })).toBeVisible();
  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/agent/')) posts.push(new URL(r.url()).pathname); });
  await page.getByRole('button', { name: '开始复盘' }).click();
  await expect(page.getByRole('heading', { name: '正在准备你的复盘' })).toBeVisible();
  const live = page.locator('.ag-journey > li.is-live strong');
  await expect(live).toHaveText('取录像');
  await expect(live).toHaveText('解析录像', { timeout: 10_000 });
  await expect(live).toHaveText('教练看录像', { timeout: 15_000 });
  await expect(page.locator('.ag-journey .ag-steps li').first()).toHaveText('看阵容分路与时长曲线', { timeout: 10_000 });
  // While the review is written: the player's deaths, fights and key items from the parsed replay, to look at meanwhile.
  await expect(page.locator('.ag-wait h2')).toHaveText('教练看录像的这几分钟，先看你的 11 次阵亡');
  await expect(page.locator('.ag-wait-list > li')).toHaveCount(11);
  await expect(page.locator('.ag-wait-facts h2')).toHaveText('团战走势与你的关键成装');
  await expect(page.locator('.ag-wait-facts .ag-strip-fight')).toHaveCount(16);
  await expect(page.locator('.pz-poster h1')).toContainText('你打满了整场团战', { timeout: 30_000 });
  await expect(page.locator('#review-fixes h2')).toHaveText('问题与改法');
  await expect(page.locator('#review-summary h2')).toHaveText('这局打得好的');
  // One click by the reader: one parse, then the review started on its own.
  expect(posts).toEqual([`/api/agent/${id}/prepare`, `/api/agent/${id}/review`]);
  await noSideScroll(page);
});

test('the review: verdict, actionable playbook, compact highlights, war-room tempo check, and 3-tab workbench', async ({ page }) => {
  await review(page);
  // Direct verdict on poster + unified root-cause attribution + tempo_check in #review-turn, zero template fluff.
  await expect(page.locator('.pz-poster h1')).toContainText('你打满了整场团战');
  await expect(page.locator('#review-turn .pz-turn-why')).toContainText('主要在队伍，不在你');
  await expect(page.locator('.ag-opening')).toHaveCount(0);
  await expect(page.locator('.ag-encouragement')).toHaveCount(0);
  await expect(page.locator('.ag-chapter-badge')).toHaveCount(0);
  // Player-first order: Fixes with structured playbook FIRST directly below verdict, then compact highlights, then turning point + tempo check, then 3-tab workbench.
  await expect(page.locator('#review-fixes h2')).toHaveText('问题与改法');
  const lead = page.locator('#review-fixes .pz-card').nth(0);
  await expect(lead.locator('h3')).toHaveText('咆哮给错了人');
  await expect(lead.locator('.pz-playbook')).toBeVisible();
  await expect(lead.locator('.pz-action-do')).toContainText('把原始咆哮严格留给幻影刺客');
  await expect(lead.locator('.pz-ev-clock')).toHaveText(['27:27', '30:34', '36:05', '30:05']);
  const second = page.locator('#review-fixes .pz-card').nth(1);
  await expect(second.locator('h3')).toHaveText('没有跳刀也没有黑皇杖');
  await expect(second.locator('.pz-action-do')).toContainText('优先补闪烁匕首或黑皇杖');
  await expect(second.locator('.pz-action-item img')).toHaveCount(2);
  await expect(page.locator('#review-summary h2')).toHaveText('这局打得好的');
  await expect(page.locator('#review-summary .pz-duo')).toHaveClass(/is-compact/);
  await expect(page.locator('#review-summary .pz-card')).toHaveCount(2);
  await expect(page.locator('#review-summary .pz-card').first()).toContainText('27:27 果断隔着黑皇杖吼住幻影刺客');
  // War-room tempo_check shows Early / Mid / Late cards directly in #review-turn.
  await expect(page.locator('#review-turn .pz-tempo-card')).toHaveCount(3);
  await expect(page.locator('#review-turn .pz-tempo-phase')).toHaveText(['前期 · 0–10m', '中期 · 10–25m', '后期 · 25m+']);
  const orderOk = await page.evaluate(() => {
    const i = document.getElementById('review-fixes');
    const h = document.getElementById('review-summary');
    const t = document.getElementById('review-turn');
    const d = document.getElementById('review-deep');
    return Boolean(i && h && t && d
      && (i.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING)
      && (h.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)
      && (t.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING));
  });
  expect(orderOk).toBe(true);
  // 3-tab Deep Tactical Workbench: 5v5 Blueprint (ordered 01->03 teamfight steps), 10 Players & Benchmarks, Tactical Map (zero chapters tab).
  await expect(page.locator('#review-deep > h2')).toHaveText('深度战术工作台');
  await expect(page.locator('#review-deep').getByRole('tab')).toHaveText(['5v5 阵容与团战蓝图', '10 人装备与数据', '全局轨迹图']);
  await expect(page.locator('#review-blueprint .ag-bp-step')).toHaveCount(3);
  await expect(page.locator('.ag-chapter')).toHaveCount(0);
  // Turning-point fight strip & presence (no duplicated verdict or legacy story/mainline).
  await expect(page.locator('#review-deep .ag-verdict')).toHaveCount(0);
  await expect(page.locator('.ag-mainline')).toHaveCount(0);
  await expect(page.locator('#review-turn .ag-strip-fight')).toHaveCount(16);
  await expect(page.locator('#review-turn .ag-strip-fight.is-turn text')).toHaveText('▲ 30:26 转折');
  await expect(page.locator('#review-turn .ag-presence')).toContainText('在团里');
  await expect(page.locator('#review-turn .ag-presence')).toContainText('100%');
  await expect(page.locator('.ag-checked')).toHaveCount(0);
  await noSideScroll(page);
});

test('the game plan: unified turning-point attribution, tempo records, and a plan of the reader\'s own checked by the coach', async ({ page }) => {
  await review(page);
  const turn = page.locator('#review-turn');
  // Unified attribution lives directly in #review-turn (zero duplicate prose in the secondary disclosure).
  await expect(turn.locator('.pz-turn-why')).toContainText('主要在队伍，不在你');
  await expect(turn.locator('.pz-turn-why')).toContainText('6 波少死人的团只换来 1 次建筑');
  const plan = turn.locator('details.ag-plan');
  await expect(plan.locator('.ag-plan-why')).toHaveCount(0);
  await plan.locator('summary').click();
  // It passed the same check as the findings: all three evidence lines are there, each record with the time it began.
  await expect(plan.locator('.ag-ev')).toHaveCount(3);
  await expect(plan.locator('.pz-ev-clock')).toHaveText(['19:00', '20:00']);
  // The whole game's tempo, recomputed by the server: a row per ten minutes.
  await plan.locator('.ag-ev').nth(0).getByRole('button', { name: '数据明细' }).click();
  const tempo = plan.locator('.ag-ev').nth(0).locator('.ag-rec');
  await expect(tempo.getByRole('row')).toHaveCount(6);
  await expect(tempo.getByRole('row', { name: '10:00–20:00 3 0 7 10' })).toBeVisible();
  await expect(tempo.getByText('16 / 16')).toBeVisible();
  // One stretch: what fell, and where the player was.
  await plan.locator('.ag-ev').nth(2).getByRole('button', { name: '数据明细' }).click();
  const stretch = plan.locator('.ag-ev').nth(2).locator('.ag-rec');
  await expect(stretch.getByText('25:05 · 对方 上路 2 塔')).toBeVisible();
  await expect(stretch.getByText('天辉上路 32%')).toBeVisible();
  await expect(stretch.getByText('在对方半场 34%')).toBeVisible();
  // Who was near is not shown (owner, 2026-11-27).
  await expect(stretch.getByText(/身边.*队友/)).toHaveCount(0);
  // The window: when the team was ahead, what each side took, what the enemy finished just before it ended.
  await plan.locator('.ag-ev').nth(1).getByRole('button', { name: '数据明细' }).click();
  const win = plan.locator('.ag-ev').nth(1).locator('.ag-rec');
  await expect(win.locator('.ag-rec-head')).toHaveText('19:00–29:00 · 我方领先 · 峰值 3565 (25:00)');
  await expect(win.getByText('21:29 · 幻影刺客 黑皇杖')).toBeVisible();
  await expect(win.getByText('26:44 · 幻影刺客 碎颅锤')).toHaveCount(2);
  // v148 removed the post-review "what were you going for" intent quiz from details.ag-plan.
  await expect(plan.locator('.ag-intent')).toHaveCount(0);
  await noSideScroll(page);
  const axe = await new AxeBuilder({ page }).include('.ag-plan').analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});

test('legacy ?plan= and ?focus_fight= query params are silently ignored without 400 or plan quiz', async ({ page }) => {
  await page.goto(`/r/${MATCH}?hero=beastmaster&lang=zh&view=report&plan=push&focus_fight=fight:1`);
  await expect(page.getByRole('radiogroup', { name: '这局你想怎么打？（可选）' })).toHaveCount(0);
  await expect(page.locator('.ag-recall')).toHaveCount(0);
  await expect(page.locator('.ag-intent')).toHaveCount(0);
  const start = page.getByRole('button', { name: '开始复盘' });
  const doc = page.locator('.pz-doc');
  await expect(start.or(doc).first()).toBeVisible();
  if (await start.isVisible()) {
    const posted = page.waitForRequest((r) => r.url().endsWith(`/api/agent/${MATCH}/review`) && r.method() === 'POST');
    await start.click();
    expect((await posted).postDataJSON()).toEqual({ hero: 'beastmaster', lang: 'zh' });
  }
  await expect(doc).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#review-turn .ag-plan-yours')).toHaveCount(0);
  // Chat payloads never include retired plan/focus_fight fields.
  const sent = page.waitForRequest((r) => r.url().endsWith('/chat') && r.method() === 'POST');
  if (test.info().project.name.startsWith('mobile')) {
    await page.locator('.ag-subnav-coach').click();
  }
  const chat = page.getByRole('complementary', { name: '问教练' });
  await expect(chat).toBeVisible();
  await chat.getByRole('textbox').fill('那我该怎么推？');
  await chat.getByRole('textbox').press('Enter');
  const chatPayload = (await sent).postDataJSON();
  expect(chatPayload).toMatchObject({ hero: 'beastmaster', lang: 'zh', question: '那我该怎么推？' });
  expect('plan' in chatPayload).toBe(false);
  expect('focus_fight' in chatPayload).toBe(false);
  if (test.info().project.name.startsWith('mobile')) {
    await page.keyboard.press('Escape');
    await expect(chat).toBeHidden();
  }
  await noSideScroll(page);
});

test('evidence: the replay record behind a sentence, on demand', async ({ page }) => {
  await review(page);
  const card = page.locator('#review-fixes .pz-card').first();
  const first = card.locator('.pz-ev');
  const stage = card.locator('.pz-deck-stage');
  // A cast: the target, that she was spell immune, and that the stun landed anyway.
  await first.nth(0).getByRole('button', { name: '数据明细' }).click();
  const cast = stage.locator('.ag-rec');
  await expect(cast).toContainText('目标 幻影刺客');
  await expect(cast.getByText('技能免疫中')).toBeVisible();
  await expect(cast.getByText('被晕 3.4秒')).toBeVisible();
  // A death: the chain of disables and what was ready and not used.
  await first.nth(2).getByRole('button', { name: '数据明细' }).click();
  const death = stage.locator('.ag-rec');
  await expect(death).toContainText('击杀者 瘟疫法师');
  await expect(death.locator('.ag-chip.is-warn', { hasText: '原始咆哮' })).toBeVisible();
  await expect(death).toContainText('2915/2915');
  // A fight: where everyone stood, and the order of deaths.
  await first.nth(3).getByRole('button', { name: '数据明细' }).click();
  const fight = stage.locator('.ag-rec');
  await expect(fight.locator('.ag-map-dot')).toHaveCount(10);
  await expect(fight.locator('.ag-map-dot.is-me')).toHaveCount(1);
  await expect(fight.locator('.ag-events li.is-death')).toHaveCount(8);
  await expect(fight.locator('.ag-bar-value').first()).toHaveText('8524');
  await stage.getByRole('button', { name: '收起' }).click();
  await expect(stage).toHaveCount(0);
  await noSideScroll(page);
});

test('a moment replayed on the map: the heroes around the cited second, played and scrubbed', async ({ page }) => {
  await review(page);
  // 27:27, the Roar into her Black King Bar (replayable directly from the finding card timeline).
  const card = page.locator('#review-fixes .pz-card').first();
  const first = card.locator('.pz-ev').first();
  await first.getByRole('button', { name: '地图回放' }).click();
  const replay = card.locator('.pz-deck-stage .ag-replay');
  await expect(replay.getByRole('img', { name: '27:15 到 27:33 的站位' })).toBeVisible();
  // Asked for, it plays to its last second on its own.
  const clock = replay.locator('.ag-replay-controls output');
  const speed=replay.getByRole('group',{name:'播放倍速'});
  await expect(speed.getByRole('button',{name:'1×',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(clock).toHaveText('27:16');
  await speed.getByRole('button',{name:'2×',exact:true}).click();
  await expect(speed.getByRole('button',{name:'2×',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(clock).toHaveText('27:33', { timeout: 15_000 });
  await expect(replay.getByRole('button', { name: '播放' })).toBeVisible();
  // Back to the cited second: the player is on the map, marked, among the heroes who were there.
  await replay.getByRole('slider', { name: '比赛时间' }).fill('12');
  await expect(clock).toHaveText('27:27');
  await expect(clock).toHaveClass(/is-moment/);
  await expect(replay.locator('.ag-replay-hero.is-me text')).toHaveText('你');
  expect(await replay.locator('.ag-replay-hero').count()).toBeGreaterThanOrEqual(4);
  // What happened in those seconds stands beside where everyone stood: the Roar of 27:27, named and marked as an ultimate.
  const events = replay.getByRole('list', { name: '这几秒里发生的事' });
  await expect(events.locator('li.is-now.is-ultimate')).toContainText('兽王：原始咆哮 → 幻影刺客');
  await expect(replay.locator('.ag-replay-hero.is-me.is-casting')).toHaveCount(1);
  await expect(replay.locator('figcaption')).toContainText('不代表谁能看到谁');
  await noSideScroll(page);
  const axe = await new AxeBuilder({ page }).include('.ag-replay').analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await first.getByRole('button', { name: '收起回放' }).click();
  await expect(replay).toHaveCount(0);
});

test('each finding is asked about: the word is kept, a reason and optional note follow, and the page remembers it', async ({ page }) => {
  await review(page);
  // Under the first finding inside #review-fixes.
  const lead = page.locator('#review-fixes .pz-card').nth(0).locator('.ag-fb');
  await expect(lead.getByRole('group', { name: '这条说得对吗？' }).getByRole('button')).toHaveText(['说得对', '不对', '没用']);
  // Before choosing Wrong / Not useful, no comment box is rendered.
  await expect(lead.locator('input, textarea')).toHaveCount(0);
  const kept = page.waitForResponse((r) => r.url().includes('/feedback') && r.request().method() === 'POST');
  await lead.getByRole('button', { name: '不对', exact: true }).click();
  expect((await kept).status()).toBe(200);
  await expect(lead.getByRole('status')).toHaveText('记下了，谢谢。');
  await expect(lead.getByRole('button', { name: '不对', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // Why, from three fixed answers plus an optional short note explaining what was wrong.
  const why = lead.getByRole('group', { name: '哪里不对？' });
  await expect(why.getByRole('button')).toHaveText(['事实不对', '事实对，结论不对', '这不是我能改的']);
  const noteBox = lead.getByRole('textbox', { name: '补充说明哪里不对（选填）' });
  await expect(noteBox).toBeVisible();
  const reasonSent = page.waitForResponse((r) => r.url().includes('/feedback') && r.request().method() === 'POST');
  await why.getByRole('button', { name: '事实不对', exact: true }).click();
  expect((await reasonSent).status()).toBe(200);
  await expect(why.getByRole('button', { name: '事实不对', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await noteBox.fill('28 分钟其实已经按了 BKB');
  const noteSent = page.waitForResponse((r) => r.url().includes('/feedback') && r.request().method() === 'POST');
  await lead.getByRole('button', { name: '提交说明', exact: true }).click();
  expect((await noteSent).status()).toBe(200);
  await expect(lead.getByRole('status')).toHaveText('说明已记下，谢谢！');
  await noSideScroll(page);
  const axe = await new AxeBuilder({ page }).include('#review-fixes .pz-card:first-of-type .ag-fb').analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  // The other findings are asked about in their own cards, each independently.
  const second = page.locator('#review-fixes .pz-card').nth(1);
  await expect(second.locator('.ag-fb').getByRole('button', { name: '说得对' })).toHaveAttribute('aria-pressed', 'false');
  // Back another time: what was said (reason + note) is still shown, and nothing is sent on the way in.
  let again = 0;
  page.on('request', (r) => { if (r.url().includes('/feedback')) again += 1; });
  await page.reload();
  await expect(page.locator('.pz-doc')).toBeVisible({ timeout: 30_000 });
  const back = page.locator('#review-fixes .pz-card').nth(0).locator('.ag-fb');
  await expect(back.getByRole('button', { name: '不对', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(back.getByRole('button', { name: '事实不对', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(back.getByRole('textbox', { name: '补充说明哪里不对（选填）' })).toHaveValue('28 分钟其实已经按了 BKB');
  expect(again).toBe(0);
});

test('ask the coach: the lookups show, then the answer; "ask about this" carries the moment', async ({ page }) => {
  await review(page);
  const isMobile = test.info().project.name.startsWith('mobile');
  const chat = page.getByRole('complementary', { name: '问教练' });
  if (isMobile) {
    // Narrow viewports default to closed drawer with a prominent floating Ask Coach button; Esc closes cleanly.
    await expect(page.locator('.ag-layout')).toHaveAttribute('data-chat-open', 'false');
    await expect(chat).toBeHidden();
    const fab = page.getByRole('button', { name: '问教练 · 追问本局' });
    await expect(fab).toBeVisible();
    await fab.click();
    await expect(page.locator('.ag-layout')).toHaveAttribute('data-chat-open', 'true');
    await expect(chat).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.ag-layout')).toHaveAttribute('data-chat-open', 'false');
    await expect(chat).toBeHidden();
    await page.locator('.ag-subnav-coach').click();
    await expect(chat).toBeVisible();
  }
  await chat.locator('.ag-suggest button').last().click();
  await expect(chat.locator('.ag-steps li')).toHaveText(['查阵亡前的情况 #9']);
  await expect(chat.locator('.ag-answer')).toContainText('36:05 那次最不应该');
  await expect(chat.locator('.ag-warn')).toHaveCount(0);
  if (isMobile) {
    // Close the slide-over drawer so we can click an evidence line on the review underneath; clicking re-opens the drawer.
    await chat.getByRole('button', { name: '关闭教练抽屉' }).click();
    await expect(chat).toBeHidden();
  }
  // From an evidence line: the chat shows what the question is about, and sends the record's ref.
  await page.locator('#review-fixes .pz-card').first().locator('.pz-ev').first().getByRole('button', { name: '追问' }).click();
  await expect(chat).toBeVisible();
  await expect(chat.locator('.ag-context')).toContainText('27:27');
  const sent = page.waitForRequest((r) => r.url().endsWith('/chat') && r.method() === 'POST');
  await chat.getByRole('textbox').fill('这一吼对吗？');
  await chat.getByRole('textbox').press('Enter');
  expect((await sent).postDataJSON()).toMatchObject({ hero: 'beastmaster', lang: 'zh', question: '这一吼对吗？\n(about cast:beastmaster:primal_roar:6)', history: [{ q: '我哪一次阵亡最不应该？' }] });
  await expect(chat.locator('.ag-turn')).toHaveCount(2);
});

test('zero mechanical KPIs: no GoalCard, GoalNavBadge, focus card, or legacy goal UI even with stale localStorage', async ({ page }) => {
  await review(page);
  await expect(page.locator('.ag-goal')).toHaveCount(0);
  await expect(page.locator('.ag-rule-check')).toHaveCount(0);
  await expect(page.locator('.pz-slip')).toHaveCount(0);
  await expect(page.locator('#review-focus')).toHaveCount(0);
  await expect(page.locator('.ag-focus-check')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /设为下一局目标|Make this my next-game goal/ })).toHaveCount(0);

  // Home page has zero goal creation buttons and no GoalNavBadge.
  await page.goto('/?lang=zh');
  await expect(page.locator('.cx-goal-nav')).toHaveCount(0);
  await expect(page.locator('.cx-latest-goal-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /设为下[一]?局目标|Make this my next-game goal/ })).toHaveCount(0);

  // Returning browser with a stale legacy goal in localStorage sees zero retired GoalNavBadge UI.
  await page.evaluate(() => {
    window.localStorage.setItem('dota2ai.coach.goal', JSON.stringify({
      id: 'legacy-1',
      goal: { kind: 'deaths_per10_max', max: 2, label: { en: 'At most 2 deaths / 10m', zh: '每 10 分钟死亡不超过 2 次' } },
      action: { en: 'Play safer', zh: '少死' },
      findingId: 'agent:1',
      fromMatch: 9100904020,
      fromStart: 1795344198,
      accountId: null,
      heroId: 38,
      setAt: 1795344199,
    }));
  });
  await page.reload();
  await expect(page.locator('.cx-goal-nav')).toHaveCount(0);
  await expect(page.locator('.cx-goal-pill')).toHaveCount(0);
  await noSideScroll(page);
});

test('a replay that is gone: said plainly, scoreboard only, nothing to start', async ({ page }) => {
  await page.goto('/r/8000000001?hero=beastmaster&lang=zh');
  const start = page.getByRole('button', { name: '开始复盘' });
  const gone = page.getByRole('heading', { name: '这局的录像已经没有了' });
  await expect(start.or(gone).first()).toBeVisible();
  if (await start.isVisible()) await start.click();
  await expect(gone).toBeVisible();
  await expect(page.getByRole('region', { name: '记分板' }).locator('ul.pz-five > li')).toHaveCount(10);
  await expect(page.getByRole('button', { name: '开始复盘' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '再试一次' })).toHaveCount(0);
  await expect(page.locator('.ag-chat')).toHaveCount(0);
});

test('English: the same review in the reader\'s language', async ({ page }) => {
  await review(page, 'en');
  await expect(page.locator('.pz-poster h1')).toContainText('sharpening your Primal Roar target choice');
  await expect(page.locator('#review-fixes h2')).toHaveText('What to fix');
  await expect(page.locator('#review-summary h2')).toHaveText('What you did well');
  await expect(page.locator('#review-turn .pz-tempo-card')).toHaveCount(3);
  await expect(page.locator('#review-deep > h2')).toHaveText('Deep tactical workbench');
  await expect(page.locator('#review-deep').getByRole('tab')).toHaveText(['5v5 Blueprint', '10 Players & Benchmarks', 'Tactical Map']);
  await expect(page.locator('.ag-encouragement')).toHaveCount(0);
  const firstCard = page.locator('#review-fixes .pz-card').first();
  await firstCard.locator('.pz-ev').first().getByRole('button', { name: 'Data' }).click();
  await expect(firstCard.locator('.pz-deck-stage .ag-rec').first()).toContainText('Target Phantom Assassin');
  await expect(page.getByText('spell immune', { exact: true })).toBeVisible();
});

test('no serious accessibility violations: the review with a record open, and the hero pick', async ({ page }) => {
  await review(page);
  const firstCard = page.locator('#review-fixes .pz-card').first();
  await firstCard.locator('.pz-ev').first().getByRole('button', { name: '数据明细' }).click();
  await expect(firstCard.locator('.pz-deck-stage .ag-rec')).toBeVisible();
  const scan = async () => (await new AxeBuilder({ page }).include('.cx').withTags(['wcag2a', 'wcag2aa']).analyze())
    .violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.length}`);
  expect(await scan()).toEqual([]);
  await page.goto(`/r/${MATCH}?lang=zh`);
  await expect(page.getByRole('heading', { name: '你玩的是哪个英雄？' })).toBeVisible();
  expect(await scan()).toEqual([]);
});

test('keyboard: a fight on the strip selects in-place without hijacking chat, and its Ask button focuses the coach', async ({ page }) => {
  await review(page);
  const isMobile = test.info().project.name.startsWith('mobile');
  const chat = page.getByRole('complementary', { name: '问教练' });
  const turn = page.locator('.ag-strip-fight.is-turn');
  await turn.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.ag-strip-tray-meta')).toContainText('30:26');
  if (isMobile) await expect(chat).toBeHidden();
  await page.locator('.ag-strip-tray').getByRole('button', { name: '问教练这波怎么打' }).click();
  await expect(page.locator('.ag-context')).toContainText('30:26');
  await expect(chat.getByRole('textbox')).toBeFocused();
});

test('the waiting screen facts: fight strip and key items fit mobile and desktop with no axe violations', async ({ page }) => {
  await page.route(`**/api/agent/${MATCH}/review*`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'running', steps: [{ tool: 'match_overview', args: {} }] }) }),
  );
  await page.goto(`/r/${MATCH}?hero=beastmaster&lang=zh&view=report`);
  await expect(page.locator('.ag-wait-facts h2')).toHaveText('团战走势与你的关键成装');
  await expect(page.locator('.ag-wait-facts .ag-strip-fight')).toHaveCount(16);
  await expect(page.locator('.ag-wait-items li').first()).toBeVisible();
  expect(await page.locator('.ag-wait-items li').count()).toBeGreaterThan(0);
  await noSideScroll(page);
  const axe = await new AxeBuilder({ page }).include('.ag-wait-facts').analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});

test('the tactical map keeps its hero, heatmap and applied window across report tabs', async ({ page }) => {
  await review(page);
  const tabs = page.locator('#review-deep');
  const map = page.locator('#review-map');
  const show = (name: string) => tabs.getByRole('tab', { name }).click();
  const heat = map.getByRole('group', { name: '斧王 0:00 到 10:00 的活动热区' });
  await show('全局轨迹图');
  await map.getByRole('button', { name: '0–10 分' }).click();
  await map.getByRole('button', { name: '活动热区' }).click();
  await map.getByRole('button', { name: /^斧王 / }).click();
  await expect(heat).toBeVisible();
  const cells = await heat.locator('.ag-track-cell').count();
  expect(cells).toBeGreaterThan(0);
  await show('10 人装备与数据');
  await expect(page.locator('#review-team .pz-pl')).toHaveCount(10);
  await expect(map).toHaveCount(0);
  await show('5v5 阵容与团战蓝图');
  await show('全局轨迹图');
  await expect(heat).toBeVisible();
  await expect(heat.locator('.ag-track-cell')).toHaveCount(cells);
  await expect(map.getByRole('button', { name: '0–10 分' })).toHaveAttribute('aria-pressed', 'true');
  await expect(map.getByRole('button', { name: '活动热区' })).toHaveAttribute('aria-pressed', 'true');
  await expect(map.getByRole('button', { name: /^斧王 / })).toHaveAttribute('aria-pressed', 'true');
});

test('match page layout: hero poster, sticky sub-nav, desktop wide mode, and clock-to-map linkage', async ({ page }) => {
  await review(page);
  const poster = page.locator('.cx-main .pz-poster').first();
  await expect(poster).toBeVisible();
  await expect(poster.locator('.pz-result')).toBeVisible();
  await expect(poster.locator('.pz-score')).toBeVisible();

  const subnav = page.locator('.ag-subnav');
  await expect(subnav).toBeVisible();
  await expect(subnav.locator('.ag-subnav-link')).toHaveCount(4);

  // Clicking an inline clock button in the War Room tempo_check auto-switches #review-deep to Tactical Map tab.
  await page.locator('#review-turn .pz-tempo-card button.ag-clock-jump').first().click();
  await expect(page.locator('#review-deep').getByRole('tab', { name: '全局轨迹图' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#review-map .ag-track')).toBeVisible();
  await expect(page.locator('.ag-track-avatars .ag-track-av')).toHaveCount(10);

  // On desktop, wide-mode toggle collapses and restores the coach panel cleanly.
  if (!test.info().project.name.startsWith('mobile')) {
    const layout = page.locator('.ag-layout');
    await expect(layout).toHaveAttribute('data-chat-open', 'true');
    await subnav.getByRole('button', { name: '收起教练栏' }).click();
    await expect(layout).toHaveAttribute('data-chat-open', 'false');
    await expect(page.getByRole('complementary', { name: '问教练' })).toBeHidden();
    await subnav.getByRole('button', { name: '展开问教练' }).click();
    await expect(layout).toHaveAttribute('data-chat-open', 'true');
    await expect(page.getByRole('complementary', { name: '问教练' })).toBeVisible();
  }

  await noSideScroll(page);
  const axe = await new AxeBuilder({ page }).include('.cx').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});

test('PR-17: hero checkup percentile bars & WaitFacts momentum strip pass mobile 390px and desktop 1280px layout + axe', async ({ page }) => {
  await page.route(`**/api/agent/${MATCH}/evidence*`, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('ref') === 'benchmark:beastmaster') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ref: 'benchmark:beastmaster',
          kind: 'benchmark',
          record: {
            ref: 'benchmark:beastmaster',
            hero: 'beastmaster',
            position: 3,
            role_kind: 'core',
            cohort_found: true,
            compared_metrics: 2,
            benchmark_source: { patch: '7.42', bracket: 'from_60', min_sample: 30, games_scanned: 310, generated: '2026-11-29' },
            metrics: [
              { key: 'lh_10m', value: 52, direction: 'higher', benchmark: { n: 40, p25: 44, p50: 50, p75: 57 }, band: 'p50_to_p75' },
              { key: 'first_big_item_min', value: 16.8, direction: 'lower', benchmark: { n: 38, p25: 14.0, p50: 15.6, p75: 17.5 }, band: 'p50_to_p75' },
              { key: 'post_10m_idle_sec', value: 90, direction: 'lower', benchmark: { n: 12, p25: 40, p50: 60, p75: 90 }, band: 'p50_to_p75' },
            ],
          },
          names: {},
        }),
      });
      return;
    }
    await route.continue();
  });

  await review(page, 'zh');
  await page.locator('#review-deep').getByRole('tab', { name: '10 人装备与数据' }).click();
  const checkup = page.locator('.ag-checkup');
  await expect(checkup).toBeVisible();
  await expect(checkup.locator('h3')).toHaveText('同英雄同位置体检');
  // Strict n>=30 gate: 2 valid metrics shown, 1 below-30 metric hidden
  await expect(checkup.locator('.ag-checkup-row')).toHaveCount(2);
  await expect(checkup).toContainText('样本 40 局');
  await expect(checkup).not.toContainText('10:00 后空转');
  await noSideScroll(page);

  const axe = await new AxeBuilder({ page }).include('.ag-checkup').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);

  // Wait screen zero-LLM losing stretch + fight presence strip on mobile 390px and desktop 1280px
  await page.route(`**/api/agent/${MATCH}/review*`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'running', steps: [{ tool: 'match_overview', args: {} }] }) }),
  );
  await page.route(`**/api/agent/${MATCH}/evidence*`, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('ref') === 'moments:beastmaster') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ref: 'moments:beastmaster',
          kind: 'moments',
          record: {
            ref: 'moments:beastmaster',
            read: true,
            stretch: { from: '24:00', to: '31:00', fights: [] },
            falls_by_my_part: { in_it: 0.7, elsewhere: 0.2, dead: 0.1, not_known: null },
            fights_read: 10,
            fights_not_read: 0,
          },
          names: {},
        }),
      });
      return;
    }
    await route.fallback();
  });
  await page.goto(`/r/${MATCH}?hero=beastmaster&lang=zh&view=report`);
  await expect(page.locator('.ag-wait-stretch')).toContainText('24:00–31:00');
  await expect(page.locator('.ag-wait-presence .ag-presence')).toBeVisible();
  await noSideScroll(page);
  const waitAxe = await new AxeBuilder({ page }).include('.ag-wait-facts').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(waitAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});

test('PR-G: MatchBoard scrub & mobile substats, QuickJump focus trap, and FightStrip dual-action replay pass axe with color-contrast', async ({ page }) => {
  await review(page, 'zh');

  // GoldCurve sits in #review-turn: interactive gold curve scrub + axe with color-contrast.
  const turn = page.locator('#review-turn');
  const goldSvg = turn.locator('.ag-gold svg');
  await expect(goldSvg).toBeVisible();
  await goldSvg.focus();
  await page.keyboard.press('End');
  await expect(turn.locator('.ag-gold-tip')).toBeVisible();

  // Scoreboard sits inside #review-deep Tab "10 人装备与数据" (#review-team): 10 hero tiles + mobile substats inside full-table fold + axe with color-contrast.
  await page.locator('#review-deep').getByRole('tab', { name: '10 人装备与数据' }).click();
  const board = page.locator('#review-team .ag-board');
  await expect(board).toBeVisible();
  if (test.info().project.name.startsWith('mobile')) {
    await board.locator('details.pz-board-full > summary').click();
    await expect(board.locator('details.pz-board-full li.is-me .ag-row-substats')).toBeVisible();
  }
  await noSideScroll(page);
  const boardAxe = await new AxeBuilder({ page }).include('#review-team .ag-board').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(boardAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);

  // FightStrip dual-action tray opens inline replay with map landmarks and clickable event seek.
  const tray = page.locator('.ag-strip-tray');
  await expect(tray).toBeVisible();
  await tray.getByRole('button', { name: '回放这波团' }).click();
  const replay = page.locator('.ag-strip-replay .ag-replay');
  await expect(replay).toBeVisible();
  await expect(replay.locator('.ag-replay-landmarks .ag-replay-pit')).toHaveCount(2);

  // QuickJump modal: dialog a11y, roving tab ArrowRight, Escape restores trigger focus, and axe passes.
  const trigger = page.locator('.cx-qj-trigger');
  await trigger.click();
  const modal = page.locator('.cx-modal');
  await expect(modal).toBeVisible();
  const matchTab = modal.getByRole('tab', { name: '比赛 ID / 链接' });
  const accountTab = modal.getByRole('tab', { name: 'Steam 好友码' });
  await matchTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(accountTab).toHaveAttribute('aria-selected', 'true');
  await expect(accountTab).toBeFocused();
  const modalAxe = await new AxeBuilder({ page }).include('.cx-modal').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(modalAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(trigger).toBeFocused();

  // PR-E (#565) ChatRail mobile drawer: open and verify axe with color-contrast on 390px.
  if (test.info().project.name.startsWith('mobile')) {
    await page.locator('.ag-subnav-coach').click();
    const drawer = page.locator('.ag-chat.is-drawer');
    await expect(page.locator('.ag-chat-backdrop')).toBeVisible();
    await expect(drawer).toBeVisible();
    const drawerAxe = await new AxeBuilder({ page }).include('.ag-chat').withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(drawerAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(page.locator('.ag-chat-backdrop')).toBeHidden();
  }

  // #561 MyCockpit bound-user home: verify layout + axe with color-contrast on desktop & mobile.
  await page.route('**/api/agent/players/86745912/recent*', (r) => r.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      account_id: 86745912,
      empty_hint: null,
      matches: [{
        match_id: 9101000001, start_time: 1796000000, duration: 2400,
        hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', icon: null },
        slot: 0, radiant: true, won: true, kda: [14, 2, 10],
        mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true,
      }],
    }),
  }));
  await page.route('**/api/agent/players/86745912/profile*', (r) => r.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ account_id: 86745912, name: 'Somnus', avatar: null, rank_tier: 80, source: 'opendota' }),
  }));
  await page.route('**/api/agent/players/86745912/trends*', (r) => r.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      schema: 'dota2.ai/player-trends@1', games_parsed: 4, games_considered: 4, enough_sample: true,
      match_ids: [1, 2, 3, 4], heroes_played: [],
      laning: { avg_last_hits_at_10: { value: 62.5, sample_games: 4 }, avg_deaths_before_10: { value: 1.2, sample_games: 4 } },
      farm_tempo: { avg_idle_10_to_20_s: { value: 45, sample_games: 4 }, avg_idle_after_10_s: null, avg_lane_gold_share_after_10: null },
      fights_and_objectives: { fight_participation_rate: { value: 0.72, sample_games: 4 }, post_won_fight_objective_rate: null },
      wards: null, key_items: {},
      buyback_discipline: { late_deaths_without_buyback_per_late_game: null, diebacks_within_60s_total: null },
    }),
  }));
  await page.evaluate(() => { window.localStorage.setItem('dota2ai.coach.account', '86745912'); });
  await page.goto('/?lang=zh');
  await expect(page.locator('.ck')).toBeVisible();
  await expect(page.locator('.ck-title')).toContainText('Somnus');
  await noSideScroll(page);
  const cockpitAxe = await new AxeBuilder({ page }).include('.cx').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(cockpitAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});

test('the evidence clock stays legible during expansion and collapse in both themes', async ({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  for(const theme of ['light','dark']){
    await page.goto('/?internal=1');
    await page.evaluate(mode=>localStorage.setItem('dota2ai.theme',mode),theme);
    await review(page);
    await expect(page.locator('.cx').first()).toHaveAttribute('data-theme',theme);
    const row=page.locator('#review-fixes .pz-card').first().locator('.pz-ev').first();
    const clock=row.locator('button.pz-ev-clock');
    await expect(clock).toBeVisible();
    await expect(row.locator('.pz-ev-act').first()).toHaveAccessibleName('数据明细');
    const readings=await row.evaluate(async root=>{
      const button=root.querySelector<HTMLButtonElement>('.pz-ev-act')!;
      const time=root.querySelector<HTMLElement>('button.pz-ev-clock')!;
      // Resolve both rgb() and color(srgb ...) through the browser.
      const context=document.createElement('canvas').getContext('2d',{willReadFrequently:true})!;
      function luminance(css:string) {
        context.clearRect(0,0,1,1);
        context.fillStyle=css;
        context.fillRect(0,0,1,1);
        const rgba=context.getImageData(0,0,1,1).data;
        if(rgba[3]!==255)throw Error('Clock has a translucent colour '+css);
        const [r,g,b]=Array.from(rgba.slice(0,3),n=>n/255).map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4);
        return 0.2126*r+0.7152*g+0.0722*b;
      }
      const ratios:number[]=[];
      const states=new Set<string>();
      const sample=()=>{
        const css=getComputedStyle(time);
        const fg=luminance(css.color), bg=luminance(css.backgroundColor);
        ratios.push((Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05));
        states.add(button.getAttribute('aria-expanded')!);
      };
      sample();
      for(let turn=0;turn<2;turn++){
        button.click();
        const start=performance.now();
        do {
          await new Promise(resolve=>requestAnimationFrame(resolve));
          sample();
        } while(performance.now()-start<205);
      }
      return {states:[...states],last:button.getAttribute('aria-expanded'),min:Math.min(...ratios)};
    });
    expect(readings.states).toEqual(['false','true']);
    expect(readings.last).toBe('false');
    expect(readings.min,theme).toBeGreaterThanOrEqual(4.5);
  }
});

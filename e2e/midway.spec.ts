import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.beforeEach(async ({ page }) => {
  // Exercise the fallbacks too. The preview server uses a scripted advisor
  // with no optional live sources, including on the updates page.
  await page.route('https://**/*', route => route.abort());
});

async function checkLayout(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const result = await new AxeBuilder({ page }).include('.mw').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(result.violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
}

test('Midway real N5 hero desk, local N5 checklist, source links and evidence-backed Q&A', async ({ page }) => {
  await page.goto('/?internal=1&lang=zh');
  const hub = page.locator('.hp-midway');
  await expect(hub).toBeInViewport({ ratio: 1 });
  await expect(hub.locator('img')).toHaveJSProperty('naturalWidth', 800);
  await expect(hub.locator('img')).toBeVisible();
  await expect(hub).toContainText('迷乱奇境 · 木偶王');
  const codex = page.locator('.hp-midway-codex');
  await expect(codex).toBeVisible();
  await expect(codex.locator('a[href="https://miluantujian.com/#home"]')).toBeVisible();
  expect(await hub.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('.hp-midway-codex')!.getBoundingClientRect().top)).toBe(true);
  expect(await hub.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('.hp-top')!.getBoundingClientRect().top)).toBe(true);
  await hub.click();
  await expect(page.locator('h1')).toHaveText('迷乱奇境');
  await expect(page.locator('.mw-banner img')).toHaveJSProperty('naturalHeight', 450);
  await expect(page.locator('.mw-banner img')).toBeVisible();
  await expect(page.locator('.mw-banner a[href="https://miluantujian.com/#home"]')).toBeVisible();
  await expect(page.locator('.mw-progress progress')).toHaveAttribute('max', '31');
  // Defaults to #2 Legion Commander with Agent-Core Visual 10-Second N5 Battle Sheet as primary stage
  await expect(page.locator('.mw-hero h2')).toHaveText('军团指挥官');
  await expect(page.locator('.mw-ag-card')).toHaveCount(4);
  await expect(page.locator('.mw-open-card .mw-art').first()).toBeVisible();
  await expect(page.locator('.mw-ag-card').nth(0)).toContainText('石堂城护手');
  await expect(page.locator('.mw-slot-card')).toHaveCount(6);
  await expect(page.locator('.mw-slot-card .mw-pips').first()).toBeVisible();
  await expect(page.locator('.mw-ag-card').nth(1)).toContainText('代达罗斯之殇');
  await expect(page.locator('.mw-ag-card').nth(1)).toContainText('强化增幅');
  await expect(page.locator('.mw-lv6-cell')).toHaveCount(6);

  const expand = page.locator('.mw-choose');
  if (await expand.isVisible()) await expand.click();
  const search = page.getByRole('searchbox', { name: '英雄名或昵称' });
  await search.fill('火枪');
  await expect(page.locator('.mw-pick .mw-tile')).toHaveCount(1);
  await search.press('Enter');
  await expect(page).toHaveURL(/hero=sniper/);
  await expect(page.locator('.mw-hero h2')).toHaveText('狙击手');
  await expect(page.locator('.mw-ag-card')).toHaveCount(4);
  // Open raw N5 Telemetry Drawer -> item sockets, 4 item-level augments, antique recipe search
  await page.locator('.mw-data-drawer > summary').click();
  await expect(page.locator('.mw-item-aug-panel')).toBeVisible();
  await expect(page.locator('.mw-item-aug-card')).toHaveCount(4);
  await expect(page.locator('.mw-item-grid')).toContainText('5孔');
  await page.locator('.mw-recipe-finder > summary').click();
  await page.getByRole('searchbox', { name: '输古董名或散件名筛选…' }).fill('魔龙枪');
  await expect(page.locator('.mw-recipe-list')).toContainText('弩炮');
  await expect(page.locator('.mw-recipe-list')).toContainText('魔力箭袋 + 魔龙枪');
  await page.locator('.mw-mark').click();
  await page.reload();
  await expect(page.locator('.mw-mark')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.mw-progress progress')).toHaveAttribute('value', '1');
  await checkLayout(page);

  await page.locator('.mw-tabs').getByText('问答').click();
  await page.locator('.mw-talk:visible textarea').fill('关灯时怎么站？');
  await page.locator('.mw-talk:visible button[type=submit]').click();
  await expect(page.locator('.mw-answer')).toContainText('先跟灯移动');
  await page.locator('.mw-history summary').click();
  await expect(page.locator('.mw-ref')).toContainText('狙击手');
  await checkLayout(page);

  await page.locator('.mw-tabs').getByText('攻略动态').click();
  await expect(page.locator('.mw-updates a[href*="difficulty=5"]')).toBeVisible();
  await expect(page.locator('.mw-updates a[href*="midwaystats.com/hero/sniper"]')).toBeVisible();
  await checkLayout(page);
});

test('a returning player sees the event above the personal cockpit, even during a profile outage', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('dota2ai.coach.account', '86745912'));
  await page.route('**/api/agent/players/**', route => route.fulfill({ status: 502, json: { code: 'unavailable' } }));
  await page.goto('/?internal=1&lang=zh');
  await expect(page.locator('.ck')).toBeVisible();
  const hub = page.locator('.hp-midway');
  await expect(hub).toBeInViewport({ ratio: 1 });
  expect(await hub.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('.ck')!.getBoundingClientRect().top)).toBe(true);
  await hub.click();
  await expect(page.locator('.mw h1')).toHaveText('迷乱奇境');
});

test('a four-player event ID from the regular review route opens a player picker and can be reviewed', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && !req.url().includes('/api/events')) posts.push(new URL(req.url()).pathname);
  });
  await page.goto('/r/9139904700?internal=1&lang=zh');
  await expect(page).toHaveURL(/\/pve\?.*match=9139904700/);
  await expect(page.locator('.mw-team .mw-tile')).toHaveCount(4);
  await expect(page.locator('.mw-review .mw-talk')).toHaveCount(0);
  await page.locator('.mw-team').getByText('狙击手').click();
  await expect(page.locator('.mw-record')).toContainText('35:17');
  const deaths=page.locator('.mw-death-calls');
  await expect(deaths).toContainText('能定位的阵亡 3 / 8');
  await expect(deaths.getByRole('button')).toHaveCount(3);
  await expect(deaths.getByRole('button').first()).toContainText('木偶王');
  await expect(page.locator('.mw-notepad select').first()).toHaveValue('');
  expect(posts).toEqual([]);
  await page.locator('.mw-review .mw-talk button[type=submit]').click();
  await expect(page.locator('.mw-review .mw-answer')).toContainText('震荡手雷');
  await expect(page.locator('.mw-review .mw-talk-head h3')).toHaveCount(1);
  const source=page.locator('.mw-review .mw-ref').first();
  await expect(source).toBeHidden();
  await page.locator('.mw-review .mw-history summary').first().click();
  await expect(source).toBeVisible();
  await expect(source).toContainText('63873');
  await expect(page.locator('.mw-progress progress')).toHaveAttribute('value', '0');
  expect(posts).toEqual(['/api/pve/chat']);
  await checkLayout(page);
});

test('Midway live 3-drop anti-synergy alert, Valve tooltips, and verified N5 clear replay', async ({ page }) => {
  await page.goto('/pve?internal=1&lang=zh&hero=snapfire');
  await expect(page.locator('.mw-ag-card')).toHaveCount(4);
  // Open 3-drop picker, trigger deterministic fatal anti-synergy red alert, and let Agent rewrite guide for run
  await page.locator('.mw-drop-arbiter > summary').click();
  await page.locator('.mw-drop-arbiter').getByRole('button', { name: '蛇发女妖宝石' }).click();
  await page.locator('.mw-drop-arbiter').getByRole('button', { name: '虚无之矛' }).click();
  await expect(page.locator('.mw-anti-alert')).toContainText('蛇发女妖宝石 + 虚无之矛');
  await page.locator('.mw-drop-arbiter').getByRole('button', { name: /按本局条件让 Agent 重写攻略/ }).click();
  await expect(page.locator('.mw-ag-stage')).toContainText('蛇发女妖宝石 + 虚无之矛');
  // Open raw N5 Telemetry Drawer to expand #1 opening souvenir Valve official tooltip
  await page.locator('.mw-data-drawer > summary').click();
  await page.locator('.mw-sv-rank-row .mw-sv-rank-btn').first().click();
  await expect(page.locator('.mw-sv-rank-detail .mw-sv-text')).toBeVisible();
  await checkLayout(page);

  // Sniper verified N5 clear replay inspection inside Raw N5 Telemetry Drawer
  await page.goto('/pve?internal=1&lang=zh&hero=sniper&roll=lightning_hands');
  await expect(page.locator('.mw-ag-card')).toHaveCount(4);
  await page.locator('.mw-data-drawer > summary').click();
  const path = page.locator('.mw-clear-path');
  await expect(path).toContainText('#9142007800');
  await expect(page.locator('.mw-case-route > ol li').first()).toContainText('榴霰弹');
  await path.getByRole('button', { name: '训练瞄准镜' }).click();
  await expect(path).toContainText('#9142103400');
  await expect(page.locator('.mw-unlock')).toContainText('暗杀');
  await expect(path.locator('.mw-first-buys b')).toHaveText(['2:41', '4:47', '7:19']);
  const sample = page.locator('.mw-clear-path .mw-snapshot');
  await expect(sample.locator('.mw-contact time')).toHaveText(['7:47', '21:22', '36:30']);
  await sample.locator('.mw-contact button').nth(1).click();
  await sample.getByRole('button', { name: '易碎的蛋' }).click();
  await expect(sample.locator('.mw-socket-list')).toContainText('镶嵌未记录');
  await checkLayout(page);
});

test('Midway 3-desk In-Run Hub: Bosses/Cogliacci math, 15 NPCs/Socket Tools, and 0-146 Strange Exchange', async ({ page }) => {
  // 1. Bosses & Cogliacci desk via ?boss=sven deep link
  await page.goto('/pve?internal=1&lang=zh&hero=troll_warlord&boss=sven');
  await expect(page.locator('.mw-hub-nav [aria-selected=true]')).toContainText('首领与木偶王安可');
  await page.locator('.mw-hit-check summary').click();
  await page.getByLabel('当前生命').fill('1800');
  await page.getByLabel('面板物理减伤 %').fill('40');
  await expect(page.locator('.mw-hit-check output')).toContainText('剩余生命 162');
  await page.locator('.mw-attack-list').getByText('风暴之拳').click();
  await expect(page).toHaveURL(/attack=hammer/);
  await expect(page.locator('.mw-encounter .mw-escape')).toContainText('BKB');
  await checkLayout(page);

  // Cogliacci Encore drill via ?move=rescue
  await page.goto('/pve?internal=1&lang=zh&hero=sniper&move=rescue');
  const practice = page.locator('.mw-practice');
  await expect(page.locator('.mw-map')).toBeVisible();
  await expect(practice.locator('.mw-film')).toContainText('39:21');
  await checkLayout(page);

  // 2. NPCs & Socket Tools desk
  await page.locator('.mw-hub-nav').getByRole('tab', { name: /局内 NPC 与强化工具/ }).click();
  const card = page.locator('.mw-inrun-card');
  await expect(card).toContainText('1,500g');
  await expect(card).toContainText('3,125g');
  await card.getByRole('button', { name: '15 位局内 NPC' }).click();
  await expect(card).toContainText('破烂王');
  await card.getByRole('button', { name: '致命负协同避坑' }).click();
  await expect(card).toContainText('蛇发女妖宝石 + 虚无之矛');
  await checkLayout(page);

  // 3. Strange Exchange & Shop desk
  await page.locator('.mw-hub-nav').getByRole('tab', { name: /奇异交易所与商店/ }).click();
  await expect(page.locator('.mw-exchange-summary')).toContainText('40 / 40');
  await page.locator('.mw-goal-pick').getByRole('button', { name: '商店缺件' }).click();
  await page.locator('.mw-exchange-controls input').fill('7');
  await expect(page).toHaveURL(/points=7.*goal=shop/);
  await expect(page.locator('.mw-exchange-card')).toContainText('34');
  await page.locator('.mw-track-table > summary').click();
  await expect(page.locator('.mw-track-col')).toHaveCount(8);
  await checkLayout(page);
});

test('Midway links a review stage and a checked answer to the same opening inventory', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/api/pve/')) posts.push(new URL(req.url()).pathname);
  });
  await page.goto('/pve?internal=1&lang=zh&tab=review&hero=sniper&match=9142103400');
  const pad = page.locator('.mw-notepad');
  const timeline = page.locator('.mw-record .mw-run-timeline');
  const active = timeline.locator('.mw-contact [aria-pressed=true]');
  await expect(pad.locator('.mw-verified')).toContainText('N5');
  await expect(timeline.locator('.mw-contact time')).toHaveText(['7:47', '21:22', '36:30']);
  await expect(active).toHaveCount(1);
  await expect(active).toContainText('36:30');
  await expect(timeline.locator('.mw-share-row b')).toHaveText(['23.2%', '83%']);
  await expect(pad).not.toHaveAttribute('open');
  await pad.locator('summary').first().click();
  await pad.locator('select').selectOption('second');
  await expect(active).toContainText('变体精灵');
  await pad.locator('.mw-early-recall').getByText('斯温', { exact: true }).click();
  await expect(pad.getByRole('status')).toContainText('21:22 · 变体精灵');
  await expect(active).toContainText('21:22');
  await pad.locator('.mw-early-recall').getByText('变体精灵', { exact: true }).click();
  await expect(pad.locator('.mw-recalled-boss')).toHaveCount(0);
  await pad.locator('.mw-early-recall').getByText('脚下连续两次落圈').click();
  await timeline.locator('.mw-fight-ledger summary').click();
  await timeline.getByRole('button', { name: '阿哈利姆神杖' }).click();
  const before = await timeline.locator('.mw-socket-list').innerText();
  expect(before).toContain('训练瞄准镜');
  expect(before).toContain('攻速↓');
  expect(posts).toEqual([]);

  const talk = page.locator('.mw-review .mw-talk');
  await talk.locator('textarea').fill('脚下两圈怎么躲？开打时神杖镶了什么？');
  await talk.locator('button[type=submit]').click();
  await expect(talk.locator('.mw-tip-item')).toContainText('空边推');
  await expect(talk.locator('details.mw-tip')).not.toHaveAttribute('open');
  await talk.locator('details.mw-tip summary').click();
  await expect(talk.getByText(/推自己 600/)).toBeVisible();
  const kit = talk.locator('.mw-cited-kit');
  await expect(kit).toBeVisible();
  await expect(kit).toContainText('变体精灵 · 21:22');
  await kit.getByRole('button', { name: '阿哈利姆神杖' }).click();
  expect(await kit.locator('.mw-socket-list').innerText()).toEqual(before);
  await kit.getByRole('button', { name: '易碎的蛋' }).click();
  await expect(kit.locator('.mw-socket-list')).toContainText('镶嵌未记录');
  await kit.getByText('完整装备记录').click();
  await expect(kit.locator('details p')).toContainText('阿哈利姆神杖 — 传说');
  expect(posts).toEqual(['/api/pve/chat']);
  await checkLayout(page);
});

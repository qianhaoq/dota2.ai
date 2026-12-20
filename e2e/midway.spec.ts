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

test('Midway guide, local N5 checklist, source links and evidence-backed Q&A', async ({ page }) => {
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
  await expect(page.locator('.mw-progress progress')).toHaveAttribute('max', '31');
  const expand = page.locator('.mw-choose');
  if (await expand.isVisible()) await expand.click();
  const search = page.getByRole('searchbox', { name: '英雄名或昵称' });
  await search.fill('火枪');
  await expect(page.locator('.mw-pick .mw-tile')).toHaveCount(1);
  await search.press('Enter');
  await expect(page).toHaveURL(/hero=sniper/);
  await expect(page.locator('.mw-hero h2')).toHaveText('狙击手');
  await expect(page.locator('.mw-choices h3')).toHaveCount(2);
  await page.locator('.mw-recipes summary').click();
  await page.getByRole('searchbox', { name: '输入已有配件或古董名' }).fill('魔龙枪');
  await expect(page.locator('.mw-recipes dt')).toHaveText(['弩炮']);
  await expect(page.locator('.mw-recipes dd')).toHaveText(['魔力箭袋 + 魔龙枪']);
  await page.locator('.mw-stages').getByRole('button', { name: '安可' }).click();
  await expect(page.locator('.mw-stages')).toContainText('灯');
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
  await expect(page.locator('.mw-notepad select').first()).toHaveValue('');
  expect(posts).toEqual([]);
  await page.locator('.mw-review .mw-talk button[type=submit]').click();
  await expect(page.locator('.mw-review .mw-answer')).toContainText('独轮车');
  await expect(page.locator('.mw-review .mw-ref').first()).toContainText('63873');
  await expect(page.locator('.mw-progress progress')).toHaveAttribute('value', '0');
  expect(posts).toEqual(['/api/pve/chat']);
  await checkLayout(page);
});

test('Midway puts actionable advice first and reveals whole records without losing either build', async ({ page }) => {
  await page.goto('/pve?internal=1&lang=zh&hero=sniper');
  const guide = page.locator('.mw-guide');
  const opener = page.locator('.mw-opener');
  const choices = guide.locator('.mw-choices');
  const alternate = choices.getByRole('button', { name: /备选.*弹鼓/ });
  await expect(opener).toBeInViewport();
  await expect(alternate).toBeInViewport();
  await expect(page.locator('.mw-content')).not.toContainText('先练');
  await expect(choices.locator('p:visible')).toContainText('队长');
  await expect(guide.locator('.mw-art[data-icon=s-training_scope]')).toHaveCount(3);
  await expect(choices.locator('.mw-art[data-icon=s-training_scope]')).toHaveCSS('background-image', /midway-icons-.*\.webp/);
  await alternate.focus();
  await page.keyboard.press('Space');
  await expect(alternate).toHaveAttribute('aria-pressed', 'true');
  await expect(choices.locator('p:visible')).toHaveCount(1);
  await expect(choices.locator('p:visible')).toContainText('连续普攻叠攻速');
  await expect(guide.locator('.mw-skill-plan li')).toHaveCount(3);
  await expect(guide.locator('.mw-build li strong')).toHaveText(['阿哈利姆神杖', '代达罗斯之殇', '弩炮']);
  await expect(guide.locator('.mw-clear-path')).toBeHidden();
  await expect(guide.locator('.mw-map')).toBeHidden();
  await guide.locator('.mw-examples > summary').click();
  await expect(guide.locator('.mw-clear-path')).toBeVisible();
  await expect(guide.locator('.mw-skill .mw-art')).toHaveCount(6);
  await expect(guide.locator('.mw-first-buys b')).toHaveText(['2:41', '4:47', '7:19']);
  await checkLayout(page);
  await guide.locator('.mw-early-plan').getByRole('button', { name: /26.*商店/ }).click();
  await expect(page.locator('.mw-plan-result')).toContainText('26 / 26');
  await page.getByText('进局后怎么玩', { exact: true }).click();
  await expect(page.locator('.mw-basics details[open] p')).toBeVisible();
  await page.locator('.mw-tabs').getByText('问答').click();
  const ask = page.locator('.mw-talk:visible textarea');
  await expect(ask).toBeInViewport();
  expect(await ask.evaluate(el => el.getBoundingClientRect().top < document.querySelector('.mw-faq')!.getBoundingClientRect().top)).toBe(true);
});

test('Midway links an opening to a winning route, a boss walkthrough and an unsent question', async ({ page }) => {
  await page.goto('/pve?internal=1&lang=zh&hero=sniper&roll=lightning_hands');
  await expect(page.locator('.mw-hero .mw-tier')).toHaveText('上手难度 中等难度');
  await expect(page.locator('.mw-hero')).toContainText('射一枪就点地走一步');
  const expand = page.locator('.mw-choose');
  if (await expand.isVisible()) await expand.click();
  await page.locator('.mw-tier-pick').getByRole('button', { name: /易上手/ }).click();
  await expect(page.locator('.mw-pick .mw-tile')).toHaveCount(7);
  if (await expand.isVisible()) await expand.click();
  const path = page.locator('.mw-clear-path');
  await expect(path).toContainText('#9142007800');
  await expect(page.locator('.mw-case-route > ol li').first()).toContainText('榴霰弹');
  await path.getByRole('button', { name: '训练瞄准镜' }).click();
  await expect(path).toContainText('#9142103400');
  await expect(page.locator('.mw-unlock')).toContainText('暗杀');
  await path.locator('summary').click();
  await expect(path.locator('dl')).toContainText('36:32');
  await page.locator('.mw-learn .mw-row button').click();
  const practice = page.locator('.mw-practice');
  await practice.getByRole('button', { name: '点名救人箱' }).click();
  await expect(page).toHaveURL(/move=rescue/);
  await page.reload();
  await expect(page.locator('.mw-map')).toBeInViewport();
  await expect(practice.locator('.mw-film')).toContainText('39:21');
  const step = practice.locator('.mw-steps button').nth(1);
  await step.click();
  await expect(step).toHaveAttribute('aria-pressed', 'true');
  const mobile = (page.viewportSize()?.width ?? 0) < 600;
  await expect(practice.locator('.mw-step-detail')).toBeVisible({ visible: mobile });
  await expect(practice.locator('.mw-step-copy:visible')).toHaveCount(mobile ? 0 : 3);
  await practice.locator('.mw-film summary').click();
  await expect(practice.locator('.mw-film p')).toBeVisible();
  await checkLayout(page);
  await practice.locator('button.mw-text').click();
  await expect(page.locator('.mw-talk textarea')).toHaveValue(/点名救人箱/);
  await expect(page.locator('.mw-answer')).toHaveCount(0);
});

test('Midway explains pre-run costs, remaining points and in-run shopping', async ({ page }) => {
  await page.goto('/pve?internal=1&lang=zh&hero=sniper&tab=points&points=6&goal=fortune');
  const result = page.locator('.mw-plan-result');
  await expect(result).toContainText('传说强化出现概率翻倍');
  await expect(result).toContainText('6 / 6');
  await result.locator('summary').first().click();
  await expect(result.locator('.mw-nodes li')).toHaveCount(4);
  await page.locator('.mw-goals').getByRole('button', { name: '商店缺件' }).click();
  await page.locator('.mw-plan-budget input').fill('7');
  await expect(page).toHaveURL(/points=7.*goal=shop/);
  await expect(result).toContainText('留点 1');
  await expect(result).toContainText('34 齿轮');
  await page.locator('.mw-encyclopedia summary').click();
  await expect(page.locator('.mw-encyclopedia .mw-nodes li')).toHaveCount(8);
  const shop = page.locator('.mw-shop-budget');
  await shop.locator('summary').click();
  await expect(shop.locator('output')).toContainText('差 125 金');
  await shop.locator('input').first().fill('1925');
  await expect(shop.locator('output')).toContainText('还剩 0 金');
  await checkLayout(page);
  await result.getByRole('button', { name: /提问/ }).click();
  await expect(page.locator('.mw-talk textarea')).toHaveValue(/7 .*商店缺件/);
});

test('Midway compares the published Troll build, socket tiers and a stage-specific item counter', async ({ page }) => {
  await page.goto('/pve?internal=1&lang=zh&hero=troll_warlord');
  const report = page.locator('.mw-axes-example');
  await report.locator('summary').click();
  await expect(report.locator('.mw-report-dist b')).toHaveText(['7', '7', '1']);
  await expect(report.locator('.mw-socket-list')).toContainText('强化增幅 +25%');
  await report.getByRole('button', { name: '阿哈利姆神杖' }).click();
  await expect(report.locator('.mw-socket-list')).toContainText('物品价格↑ +1%');
  await page.locator('.mw-aug-grid').getByText('双形态伤害').click();
  await expect(page.locator('.mw-rank-grid b')).toHaveText(['+100', '+150', '+200', '+250']);
  await checkLayout(page);
  await page.locator('.mw-pair').getByText('狂暴乐队').click();
  await expect(report).toHaveCount(0);
  await expect(page.locator('.mw-build > ol strong')).toHaveText(['雷神之锤', '撒旦之邪力', '骑士剑']);
  await expect(page.locator('.mw-aug-grid')).toContainText('每层攻速');
  const tools = page.locator('.mw-tool-kit button');
  await expect(tools.locator('strong')).toHaveText(['BKB', '吹风', '跳刀', '推推']);
  await tools.last().click();
  await page.locator('.mw-tool-info summary').click();
  await expect(page.locator('.mw-tool-info')).toContainText('特惠升级去向 · 原力鞋');
  await page.locator('.mw-guide-head').getByText('首领克制').click();
  await page.locator('.mw-stage-switch').getByText('第二幕首领').click();
  await page.locator('.mw-boss-list').getByText('斯温').click();
  await page.locator('.mw-hit-check summary').click();
  await page.getByLabel('当前生命').fill('1800');
  await page.getByLabel('面板物理减伤 %').fill('40');
  await expect(page.locator('.mw-hit-check output')).toContainText('剩余生命 162');
  await checkLayout(page);
  await page.locator('.mw-attack-list').getByText('风暴之拳').click();
  await expect(page).toHaveURL(/attack=hammer/);
  await page.reload();
  await expect(page.locator('.mw-encounter .mw-escape')).toContainText('BKB');
  await expect(page.locator('.mw-encounter .mw-escape')).toBeInViewport();
  await page.locator('.mw-encounter .mw-text').click();
  await expect(page.locator('.mw-talk textarea')).toHaveValue(/斯温 · 风暴之拳/);
  await expect(page.locator('.mw-answer')).toHaveCount(0);
});

test('Midway navigates the active room rotation and the three inventories of a verified example', async ({ page }) => {
  await page.goto('/pve?internal=1&lang=zh&hero=sniper&room=combat_11_primal_beast');
  await expect(page.locator('.mw-room-advice')).toContainText('5.5 秒');
  await page.locator('.mw-room-table').getByText('腐烂小丑').click();
  await expect(page.locator('.mw-room-advice')).toContainText('12 下');
  await page.locator('.mw-examples > summary').click();
  const sample = page.locator('.mw-clear-path .mw-snapshot');
  await expect(sample.locator('.mw-contact time')).toHaveText(['7:47', '21:22', '36:30']);
  await expect(sample.locator('.mw-dmg-line').first()).toContainText('暗杀');
  await sample.locator('.mw-contact button').nth(1).click();
  await sample.getByRole('button', { name: '易碎的蛋' }).click();
  await expect(sample.locator('.mw-socket-list')).toContainText('镶嵌未记录');
  await checkLayout(page);
  await sample.locator('.mw-contact button').first().click();
  await sample.getByRole('button', { name: '吸血面具' }).click();
  await expect(sample.locator('.mw-socket-list')).toContainText('暗杀 · 冷却与蓝耗');
  await expect(sample.locator('.mw-dmg-line').first()).toContainText('来源未标明');
});

test('Midway links a review stage and a checked answer to the same opening inventory', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/api/pve/')) posts.push(new URL(req.url()).pathname);
  });
  await page.goto('/pve?internal=1&lang=zh&tab=review&hero=sniper&match=9142103400');
  const pad = page.locator('.mw-notepad');
  const active = pad.locator('.mw-contact [aria-pressed=true]');
  await expect(pad.locator('.mw-verified')).toContainText('N5');
  await expect(pad.locator('.mw-contact time')).toHaveText(['7:47', '21:22', '36:30']);
  await expect(active).toHaveCount(0);
  await pad.locator('select').selectOption('second');
  await expect(active).toContainText('变体精灵');
  await pad.locator('.mw-early-recall').getByText('斯温', { exact: true }).click();
  await expect(pad.getByRole('status')).toContainText('21:22 · 变体精灵');
  await expect(active).toContainText('21:22');
  await pad.locator('.mw-early-recall').getByText('变体精灵', { exact: true }).click();
  await expect(pad.locator('.mw-recalled-boss')).toHaveCount(0);
  await pad.locator('.mw-early-recall').getByText('脚下连续两次落圈').click();
  await pad.getByRole('button', { name: '阿哈利姆神杖' }).click();
  const before = await pad.locator('.mw-socket-list').innerText();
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

test('Midway quotes what each souvenir does and opens its numbers, augments and pools', async ({ page }) => {
  await page.goto('/pve?internal=1&lang=zh&hero=sniper&roll=gatling_core');
  const choices = page.locator('.mw-choices');
  await expect(choices.locator('.mw-sv-text')).toContainText('暗杀可在1级时学习');
  await expect(choices.locator('.mw-sv-facts')).toBeHidden();
  await choices.locator('.mw-sv-more > summary').click();
  await expect(choices.locator('.mw-sv-facts .mw-log-row')).toHaveCount(9);
  await expect(choices.locator('.mw-sv-facts li')).toContainText('稀有 +2 · 传说 +3');
  await expect(choices.locator('.mw-sv-facts a')).toHaveAttribute('href', /GameTracking-Dota2\/blob\/[0-9a-f]{40}\/.*npc_items_relics\.txt$/);
  const roll = page.locator('.mw-roll');
  await expect(roll.locator('.mw-ref')).toHaveCount(1);
  await expect(roll.locator('.mw-ref .mw-sv-text')).toHaveText('每次攻击时获得一层20攻击速度（最高为10层）。移动会移除所有层数。');
  await roll.getByRole('button', { name: /展开这一池 16 件的说明/ }).click();
  await expect(roll.locator('.mw-ref .mw-sv-text')).toHaveCount(16);
  await roll.locator('.mw-ref .mw-sv-more > summary').first().click();
  await expect(roll.locator('.mw-ref .mw-sv-facts').first()).toBeVisible();
  await checkLayout(page);
  await page.goto('/pve?internal=1&lang=ru&hero=axe');
  await expect(page.locator('.mw-choices .mw-sv-text')).toContainText("Berserker's Call");
  await page.locator('.mw-choices .mw-sv-more > summary').click();
  await checkLayout(page);
});

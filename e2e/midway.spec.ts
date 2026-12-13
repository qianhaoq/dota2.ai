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

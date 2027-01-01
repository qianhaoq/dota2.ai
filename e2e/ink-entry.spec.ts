import { expect, test } from '@playwright/test';

test('a visitor can connect a client, open the team examples or configure a key without starting a review', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/api/agent/')) writes.push(new URL(r.url()).pathname);
  });
  await page.goto('/?lang=zh&internal=1');
  const access = page.locator('.hp-connect');
  await access.getByRole('link', {name:/MCP/}).click();
  await expect(page.locator('#ways-tab-mcp')).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await access.getByRole('link', {name:/Business/}).click();
  const business = page.locator('#business');
  await expect(business).toBeFocused();
  await expect(business.locator('.hm-code')).toContainText('9091400302');
  await business.getByRole('button', {name:/战队机器人/}).click();
  await expect(business.locator('.hm-code')).toContainText('scoreboard');
  await page.goBack();
  const key = access.getByRole('button', {name:/API Key/});
  await key.click();
  const panel = page.locator('dialog.hp-key');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', {name:'保存配置'})).toBeVisible();
  await panel.locator('input[type=password]').fill('unsaved-test-draft');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page).not.toHaveURL(/#byok/);
  await page.goto('/?lang=zh&internal=1#byok');
  await expect(panel.locator('input[type=password]')).toHaveValue('');
  await panel.getByRole('button', {name:'关闭'}).click();
  await expect(panel).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('an ink lesson separates the information at a choice from its result and marks only a logged cast', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/ink-replay.html?internal=1');
  await expect(page.locator('.tide button strong')).toHaveText(['+3,565','−1,752','−574','34 : 34']);
  await page.locator('[data-a="pair:1"]').click();
  await page.locator('[data-a="pauseAt:25"]').click();
  await expect(page.locator('.think-facts')).toContainText('2,622');
  await expect(page.locator('.think-answer')).toBeEmpty();
  await page.locator('[data-a="weigh:25:0"]').click();
  await expect(page.locator('.think-answer')).toContainText('998');
  await page.locator('[data-a="resumeAt:25"]').click();
  await expect(page).toHaveURL(/#play\/25\/1513$/);
  await expect(page.locator('#mapPane .roarMark')).toHaveCount(0);
  await page.locator('.jumpTick[data-a="seek:1520"]').click();
  await expect(page.locator('#mapPane .roarMark')).toHaveCount(1);
  await page.locator('[data-a="one:1"]').click();
  await expect(page.locator('#mapPane .roarMark')).toHaveCount(0);
  await expect(page.locator('#measure')).toContainText('78');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the evidence link uses the same ink timeline and opens the requested second in the player', async ({ page }) => {
  const review = { match_id:9100904020, hero:'beastmaster', lang:'zh', verdict:'保住后排。',
    findings:[{title:'保护天怒',claim:'幻刺跳向天怒。',actions:[{when:'幻刺切入',do:'回头接她'}],
      evidence:[{clock:'30:32',refs:['log:cast:1253'],fact:'幻刺跳向天怒。'}]}],
    highlights:[], blind_spots:[] };
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&view=report#review-turn');
  await expect(page.locator('.rd-notebook .pz-render')).toHaveAttribute('src','/ink/beastmaster.webp');
  const graph = page.locator('#review-turn .ink-trends');
  await expect(graph).toBeVisible();
  await graph.locator('select').selectOption({label:'25:00'});
  await graph.locator('.it-period button').click();
  await expect(page).not.toHaveURL(/view=report/);
  await expect(page.locator('.rd-transport input[type=range]')).toHaveValue('1500');
});

import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Read the active merged release version from the committed snapshot (e.g. "7.42a")
// rather than hardcoding a single major patch, since coach-patch-notes.mjs now merges letter updates.
const PATCH_VERSION: string = JSON.parse(
  readFileSync(new URL('../lib/data/reference/data/patch-notes.json', import.meta.url), 'utf8'),
).version;
const ESCAPED_PATCH_VERSION = PATCH_VERSION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

for (const source of ['hero', 'suggestion']) {
  test(`patch quick question from a ${source} sends once without submitting or clearing the draft`, async ({page}) => {
    const sent: string[] = [];
    await page.route('**/api/patch/chat', async (route) => {
      sent.push(route.request().postData()!);
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify({ text: '已核对改动。', unverified: [] })}\n\ndata: ${JSON.stringify({ done: true })}\n\n`,
      });
    });
    await page.goto('/patch?internal=1&lang=zh');
    await page.locator('.pa-own').click();
    const input = page.locator('.pa-form textarea');
    const draft = '  只打辅助，想比较陈和全能骑士。\n两人对线期的改动有什么区别？  ';
    await input.fill(draft);
    const quick = source === 'hero'
      ? page.getByRole('table', {name:'胜率上升'}).getByRole('button').first()
      : page.locator('.pa-suggest button').first();
    const label = await quick.innerText();
    await quick.click();
    await expect(page.locator('.pa-answer')).toBeVisible();
    await expect(page.locator('.pa-turn')).toHaveCount(1);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]).question).toContain(label);
    expect(sent[0]).not.toContain('只打辅助');
    await expect(page.locator('.pa-log')).not.toContainText('只打辅助');
    await expect(input).toHaveValue(draft);
    const leaked = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    expect(leaked).not.toContain('只打辅助');
  });
}

test('patch quick question preserves draft across matching text, Stop, 503 failure and Retry, while manual Stop respects edits', async ({page}) => {
  let mode: 'hang' | 'fail503' | 'ok' = 'ok';
  const sent: string[] = [];
  const releaseHung: Array<() => void> = [];
  await page.route('**/api/patch/chat', async (route) => {
    sent.push(route.request().postData() ?? '');
    if (mode === 'hang') {
      await new Promise<void>((resolve) => { releaseHung.push(resolve); });
      await route.abort().catch(() => {});
      return;
    }
    if (mode === 'fail503') {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'busy' }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ text: '已核对改动。', unverified: [] })}\n\ndata: ${JSON.stringify({ done: true })}\n\n`,
    });
  });

  try {
    await page.goto('/patch?internal=1&lang=zh');
    await page.locator('.pa-own').click();
    const input = page.locator('.pa-form textarea');
    const firstSuggest = page.locator('.pa-suggest button').first();
    const suggestText = await firstSuggest.innerText();

    // 1. Draft equal to preset verbatim: clicking preset sends once and keeps draft intact.
    await input.fill(suggestText);
    await firstSuggest.click();
    await expect(page.locator('.pa-answer')).toBeVisible();
    expect(sent).toHaveLength(1);
    await expect(input).toHaveValue(suggestText);

    // 2. Quick hero request stopped mid-flight does not submit, overwrite, or clear draft.
    const customDraft = '  SYNTH_DRAFT_E2E_8K\n换行保留  ';
    await input.fill(customDraft);
    mode = 'hang';
    await page.getByRole('table', { name: '胜率上升' }).getByRole('button').first().click();
    await page.getByRole('button', { name: '停止' }).click();
    await expect(page.getByRole('button', { name: '停止' })).toHaveCount(0);
    await expect(input).toHaveValue(customDraft);
    expect(sent).toHaveLength(2);
    expect(sent.every((b) => !b.includes('SYNTH_DRAFT_E2E_8K'))).toBe(true);

    // 3. Quick hero 503 + Retry preserves draft and never leaks draft text into requests.
    mode = 'fail503';
    await page.getByRole('table', { name: '胜率上升' }).getByRole('button').first().click();
    await expect(page.locator('.pa-log [role="alert"]')).toBeVisible();
    await expect(input).toHaveValue(customDraft);
    mode = 'ok';
    await page.getByRole('button', { name: '重新提问' }).click();
    await expect(page.locator('.pa-turn')).toHaveCount(2);
    await expect(input).toHaveValue(customDraft);
    expect(sent.every((b) => !b.includes('SYNTH_DRAFT_E2E_8K'))).toBe(true);

    // 4. Manual submit -> Stop with no edits restores exact untrimmed raw draft.
    mode = 'hang';
    await page.getByRole('button', { name: '提问', exact: true }).click();
    await expect(input).toHaveValue('');
    await page.getByRole('button', { name: '停止' }).click();
    await expect(input).toHaveValue(customDraft);

    // 5. Manual submit -> user types then clears to "" -> Stop honors explicit clear.
    await page.getByRole('button', { name: '提问', exact: true }).click();
    await expect(input).toHaveValue('');
    await input.fill('临时草稿');
    await input.fill('');
    await page.getByRole('button', { name: '停止' }).click();
    await expect(page.getByRole('button', { name: '停止' })).toHaveCount(0);
    await expect(input).toHaveValue('');
  } finally {
    while (releaseHung.length) releaseHung.pop()!();
  }
});

/**
 * The patch advisor on the dedicated /patch page, end to end on the fixture
 * server: the real router, tools and verifier over the committed patch
 * snapshots, with a scripted model (scripts/mock-patch.mjs). No outbound requests.
 */
test('patch page: who moved since the patch, and a question answered from the notes and the numbers', async ({ page }) => {
  await page.goto('/patch?lang=zh');
  const pa = page.locator('.pa');
  await expect(pa.getByRole('heading', { name: `${PATCH_VERSION} 版本顾问` })).toBeVisible();
  // Four tables of five heroes each, from the snapshot.
  await expect(pa.getByRole('table')).toHaveCount(4);
  for (const name of ['胜率上升', '胜率下降', '出场率上升', '出场率下降']) await expect(pa.getByRole('table', { name }).locator('tbody tr')).toHaveCount(5);
  await expect(pa.getByText(/补丁前：\d{4}-\d{2}-\d{2} 至 \d{4}-\d{2}-\d{2}（7 天）/)).toBeVisible();
  await expect(pa.getByRole('link', { name: '数据：STRATZ' })).toBeVisible();
  // Ask: the lookups show, then the answer, with nothing marked as unchecked.
  const top = await pa.getByRole('table', { name: '胜率上升' }).locator('tbody tr').first().locator('th').innerText();
  await pa.getByRole('button', { name: '这个版本谁变强了，谁变弱了？' }).click();
  await expect(pa.locator('.pa-steps li')).toHaveCount(2);
  await expect(pa.locator('.pa-steps li').first()).toHaveText('看版本总览');
  // The second lookup is named by the hero's name, not its engine key.
  await expect(pa.locator('.pa-steps li').nth(1)).toHaveText(`查英雄的改动和数据：${top}`);
  await expect(pa.locator('.pa-answer')).toContainText(`补丁后胜率涨得最多的是${top}`);
  await expect(pa.locator('.pa-answer')).toContainText('涨了不等于是这条改动造成的');
  await expect(pa.locator('.pa-warn')).toHaveCount(0);
  // A hero in a table asks about that hero.
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/patch/chat') && r.method() === 'POST');
  await pa.getByRole('table', { name: '出场率上升' }).locator('tbody tr').first().getByRole('button').click();
  expect((await sent).postDataJSON().question).toMatch(new RegExp(`在 ${ESCAPED_PATCH_VERSION} 改了什么？胜率和出场率怎么变了？$`));
  await expect(pa.locator('.pa-turn')).toHaveCount(2);
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(sw).toBeLessThanOrEqual(cw);
  const axe = await new AxeBuilder({ page }).include('.pa').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  if (process.env.SHOT_DIR) { await pa.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOT_DIR}/advisor-${test.info().project.name}.png`, fullPage: false }); }
});

test('patch page in English: the same advisor in the reader\'s language', async ({ page }) => {
  await page.goto('/patch?lang=en');
  const pa = page.locator('.pa');
  await expect(pa.getByRole('heading', { name: `Patch ${PATCH_VERSION} advisor` })).toBeVisible();
  await expect(pa.getByRole('table', { name: 'Win rate up' }).locator('tbody tr')).toHaveCount(5);
  // The advisor's own input opens on request (the match box lives on /).
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await pa.getByRole('button', { name: 'Ask your own question…' }).click();
  await expect(page.getByRole('textbox')).toHaveCount(1);
  await pa.getByRole('textbox', { name: 'Ask the advisor' }).fill('Who rose most?');
  await pa.getByRole('button', { name: 'Ask' }).click();
  await expect(pa.locator('.pa-answer')).toContainText('rose most: its public win rate went from');
  await expect(pa.locator('.pa-warn')).toHaveCount(0);
});

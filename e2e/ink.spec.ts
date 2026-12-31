import { expect, test } from '@playwright/test';

test('the annotated lesson is independent of model availability and keeps a hero on the selected exchange', async ({page})=>{
  const calls: string[]=[];
  await page.goto('/?internal=1&lang=zh');
  await expect(page.locator('.hp-ink a')).toHaveAttribute('href','/ink-replay.html');
  await page.route('**/api/**',route=>{ calls.push(route.request().method()); return route.abort(); });
  await page.locator('.hp-ink a').click();
  await expect(page.locator('.front h1')).toContainText('幻刺五杀前');
  await expect(page.locator('.turn')).toHaveCount(8);
  await expect(page.locator('.pick')).toHaveCount(10);
  await page.locator('[data-a="play:30:1831"]').click();
  await expect(page.locator('#measure')).toContainText('1,400');
  await page.locator('.jumpTick[data-a="seek:1833"]').click();
  await expect(page.locator('#measure')).toContainText('1,073 → 85');
  await expect(page.locator('#callout')).toContainText('26%');
  await page.locator('[data-a="one:1"]').click();
  await expect(page).toHaveURL(/#play\/30\/1834$/);
  await page.reload();
  await expect(page.locator('#now')).toHaveText('30:34');
  await page.locator('.jumpTick[data-a="seek:1850"]').click();
  await expect(page.locator('.five time')).toHaveCount(5);
  await page.locator('nav .atlas-mount button').click();
  await page.locator('.ig-grid .ig-tile').filter({hasText:'幻影刺客'}).click();
  await page.locator('.ig-open').click();
  await expect(page).toHaveURL(/#hero\/phantom_assassin\/30$/);
  await expect(page.locator('.actions')).toContainText('跳到天怒身边');
  await expect(page.locator('.actions')).toContainText('击杀兽王');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(calls).toEqual([]);
});

test('a live review opens only its own citations and keeps clock and selected action together', async ({page})=>{
  const evidence=[{clock:'30:32',refs:['log:cast:1253'],fact:'幻刺跳向天怒。'}];
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'优先保护天怒。',
    findings:[{title:'先保护后排',claim:'天怒被切。',actions:[{when:'幻刺切入',do:'回头接她'}],evidence}],
    highlights:[],blind_spots:[]};
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  await expect(page.locator('.ink-summary h1')).toHaveText(review.verdict);
  await expect(page.locator('.ink-decisions article')).toHaveCount(1);
  await expect(page.locator('.ink-alternative')).toContainText('回头接她');
  await expect(page.locator('.ink-trends')).toBeVisible();
  await page.locator('.ink-chain button').click();
  await expect(page.locator('.rd-transport input[type=range]')).toHaveValue('1832.9');
  await expect(page.locator('.rd-kicker')).toContainText('30:32');
  await expect(page.locator('.ink-summary')).toHaveCount(0);
});

test('a correction citing an earlier success opens its own verified moment without relabelling the success',async({page})=>{
  const example={clock:'27:27',refs:['cast:beastmaster:primal_roar:6'],fact:'隔着黑皇杖控住幻刺。'};
  const mistake={clock:'36:05',refs:['death:beastmaster:9'],fact:'咆哮就绪时阵亡。'};
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'把咆哮留给幻刺。',
    highlights:[{title:'成功留人',detail:example.fact,evidence:[example]}],
    findings:[{title:'没能放出咆哮',claim:mistake.fact,actions:[],headline:{value:'36:05',label:'阵亡'},evidence:[example,mistake]}],
    blind_spots:[]};
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  for(const [index,time] of [[0,'1647.4'],[1,'2165.5']] as const){
    await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
    const links=page.locator('.ink-decisions .ink-byline button');
    await expect(links).toHaveText(['27:27.4','36:05.5']);
    await links.nth(index).click();
    await expect(page.locator('.rd-transport input[type=range]')).toHaveValue(time);
    await expect(page.locator('.ink-summary')).toHaveCount(0);
    if(index===0) await expect(page.locator('.rd-reading')).not.toContainText('没能放出咆哮');
  }
});

test('the last partial minute uses the same time axis, and going back closes the gallery cleanly',async({page})=>{
  await page.goto('/ink-replay.html?internal=1');
  const field=page.locator('#plot input');
  const box=await field.boundingBox();
  await field.click({position:{x:box!.width*2523/2551,y:box!.height/2}});
  await expect(page.locator('#clock')).toHaveText('42:00');
  await field.press('ArrowRight');
  await expect(page.locator('#clock')).toHaveText('42:31');
  await page.locator('.caseGood .tinyPlay').click();
  await page.locator('.atlas-mount button').click();
  await expect(page.locator('.ink-gallery')).toBeVisible();
  await page.goBack();
  await expect(page.locator('.atlas-mount button')).toHaveAttribute('aria-expanded','false');
  await page.locator('.atlas-mount button').click();
  await expect(page.locator('.ink-gallery')).toBeVisible();
});

test('a logged decision starts before the reveal and keeps the exact row on return', async ({page})=>{
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'先保护后排。',
    findings:[{title:'接应天怒',claim:'幻刺切入。',actions:[{when:'幻刺动手前',do:'先靠近天怒',why:'留出反手距离'}],
      evidence:[{clock:'30:32',refs:['log:cast:1253'],fact:'幻刺跳向天怒。'}]}],
    highlights:[],blind_spots:[]};
  const posts:string[]=[];
  page.on('request',r=>{if(r.method()==='POST'&&/\/api\/agent\//.test(r.url()))posts.push(r.url());});
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  const trigger=page.locator('.il-entry');
  await trigger.click();
  const dialog=page.locator('dialog.il-book');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.il-map time')).toHaveText('30:27.0');
  await expect(dialog.locator('.il-coach,.il-list')).toHaveCount(0);
  await expect(dialog.locator('.il-seats button')).toHaveCount(10);
  await dialog.locator('.il-seats [data-team=enemy] button').first().click();
  await expect(dialog.locator('.il-unit')).toContainText('对方');
  await dialog.locator('.il-reveal').click();
  await expect(dialog.locator('.il-option')).toContainText('先靠近天怒');
  await expect(dialog.locator('.il-map time')).toHaveText('30:32.9');
  await expect(dialog.locator('.il-caption')).toContainText('幻影刺客');
  await dialog.locator('.il-stages button').last().click();
  await expect(dialog.locator('.il-map time')).toHaveText('30:48.0');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.locator('.il-reveal').click();
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await dialog.locator('.il-seek button').last().click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.rd-transport input[type=range]')).toHaveValue('1832.9');
  expect(posts).toEqual([]);
});

test('without a written verdict, the walkthrough only names recorded plays',async({page})=>{
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'none'}}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  await expect(page.locator('.il-entry')).toContainText('仅展示录像记录');
  await page.locator('.il-entry').click();
  await page.locator('.il-reveal').click();
  await expect(page.locator('.il-coach')).toContainText('录像记录');
  await expect(page.locator('.il-option')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.il-book')).toHaveCount(0);
});

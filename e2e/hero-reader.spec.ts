import {expect, test, type Page} from '@playwright/test';

test.use({baseURL:'http://127.0.0.1:4182', launchOptions:{args:['--enable-unsafe-swiftshader']}});
const tide='/study?internal=1&lang=zh&hero=tidehunter&match=9184640052';

function inspect(page:Page) {
  const calls:string[]=[],writes:string[]=[],errors:string[]=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',r=>{
    const path=new URL(r.url()).pathname;
    if(!path.startsWith('/api/agent/'))return;
    if(r.method()!=='GET')writes.push(path);
    if(path.includes('/plays/'))calls.push(path);
  });
  return {calls,async done(){
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);
  }};
}

test('open from the report, follow one lane, its three studies, levels and rotation windows',async({page})=>{
  const watch=inspect(page);
  await page.goto('/r/9091400302?internal=1&hero=tidehunter&lang=zh');
  const me=page.locator('.tb-seat[data-me]');
  await me.locator('summary').first().click();
  const link=me.locator('.tb-book');
  await expect(link).toHaveAttribute('href','/study?hero=tidehunter&lang=zh');
  await expect(link).toHaveAttribute('target','_blank');
  await page.goto(tide);
  await expect(page.locator('.hg-deep button')).toHaveCount(3);
  await expect(page.locator('.hg-lineups .hg-face')).toHaveCount(10);
  await expect(page.locator('.hg-title h1')).toHaveText('潮汐猎人');
  await expect(page.locator('.hg-sub').first()).toContainText('207');
  await expect(page.locator('.hg-sub').first()).toContainText('1,148');
  await expect(page.locator('.hg-group').first()).toContainText('48');
  await expect(page.locator('.hg-group').last()).toContainText('71');
  const tab=(s:string)=>page.locator('[data-section='+s+']');
  await tab('mid').click();
  await expect(page.locator('.hg-stages')).toContainText('3,639');
  await tab('order').click();
  await expect(page.locator('.hg-skills [data-ult]')).toHaveCount(3);
  await expect(page.locator('.hg-items [data-item=vladmir]')).toHaveCount(1);
  await tab('example').click();
  await expect(page.locator('.hg-compare select')).not.toHaveValue('9184640052');
  await page.locator('.lc-splits summary').click();
  await page.locator('.lc-minutes button').last().click();
  expect(watch.calls).toHaveLength(0);
  await watch.done();
});

test('an editorial clock pauses before the play, reaches the exact action, then reveals the outcome',async({page})=>{
  const watch=inspect(page);
  await page.goto(tide);
  await page.locator('.hg-link').filter({hasText:'9:25'}).first().click();
  await expect(page.locator('.hg-ask')).toContainText('还有谁能跟');
  await expect(page.locator('.hg-question')).toContainText('毁灭留给谁跟');
  await expect(page.locator('.hg-question')).not.toContainText('满血');
  const clock=page.locator('.hg-scrub time');
  await expect(clock).toHaveText('09:24.6');
  await expect(page.locator('.hg-logged')).not.toContainText('毁灭');
  await expect(page.locator('.hg-answer')).toHaveCount(0);
  await expect(page.locator('.rd-scene[data-mode=depth] canvas')).toBeVisible();
  await expect(page.locator('.hg-roster button')).toHaveCount(10);
  await expect(page.locator('.rd-tags img')).toHaveCount(10);
  await expect.poll(()=>page.locator('.rd-tags img').evaluateAll(imgs=>
    imgs.filter(el=>(el as HTMLImageElement).naturalWidth>0).length)).toBe(10);
  await page.locator('.hg-run').click();
  await expect(clock).toHaveText('09:25.6');
  await expect(page.locator('.hg-logged')).toContainText('毁灭');
  await expect(page.locator('.hg-logged')).not.toContainText('09:25.8');
  await expect(page.locator('.hg-inspect')).toContainText('179 / 1225 HP');
  await expect(page.locator('.hg-inspect [data-item=phase_boots]')).toHaveCount(1);
  await expect(page.locator('.hg-answer')).toHaveCount(0);
  await page.locator('.hg-views button').first().click();
  await expect(page.locator('.rd-scene .rd-map')).toBeVisible();
  await expect(clock).toHaveText('09:25.6');
  await page.locator('.hg-run').click();
  await expect(clock).toHaveText('09:29.0');
  await expect(page.locator('.hg-answer')).toContainText('潮汐也倒了');
  await page.locator('.hg-jump button').nth(1).click();
  await expect(page.locator('.hg-answer')).toHaveCount(0);
  await page.locator('.hg-ribbon select').selectOption('13:57');
  await expect(page.locator('.hg-question,.hg-ask,.hg-answer')).toHaveCount(0);
  await page.locator('.hg-jump button').last().click();
  await expect(page.locator('.hg-logged')).toContainText('祭品');
  expect(watch.calls).toEqual(['/api/agent/study/tidehunter/plays/9184640052']);
  await watch.done();
});

test('switching heroes clears prior play, supports keyboard search and preserves the chosen matchup',async({page})=>{
  const watch=inspect(page);
  await page.goto(tide+'&play=9%3A25');
  await expect(page.locator('.hg-record')).toHaveAttribute('data-clip','9:25');
  await page.locator('.hg-picker').click();
  const field=page.locator('.hg-search input');
  await field.fill('Beast');
  await field.press('Enter');
  await expect(page.locator('.hg-title h1')).toHaveText('兽王');
  await expect(page.locator('.hg-record')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has('play')).toBe(false);
  await page.locator('.hg-picker').click();
  await field.fill('Beast');
  await field.press('Enter');
  await expect(page.locator('.hg-dialog')).not.toBeVisible();
  await page.locator('.hg-pool>summary').click();
  await expect(page.locator('.hg-matches button')).toHaveCount(12);
  await page.locator('.hg-pool select').selectOption({index:1});
  const choice=page.locator('.hg-matches button').first();
  const id=await choice.getAttribute('data-game');
  await choice.click();
  await expect(page.locator('.hg-card')).toHaveAttribute('data-match',id!);
  expect(new URL(page.url()).searchParams.get('match')).toBe(id);
  await page.locator('.hg-picker').click();
  await field.fill('小鱼');
  await field.press('Enter');
  await expect(page.locator('.hg-card')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('hero')).toBe('slark');
  await watch.done();
});

test('unsupported excerpts do not swap in a different game or a live match',async({page})=>{
  const watch=inspect(page);
  await page.route('**/api/agent/study/*/plays/*',route=>route.fulfill({status:404,json:{code:'study_unavailable'}}));
  await page.goto(tide+'&play=9%3A25');
  await expect(page.locator('.hg-card [role=status]')).toContainText('暂时打不开');
  await expect(page.locator('.hg-record')).toHaveCount(0);
  await page.locator('[data-section=lane]').click();
  await expect(page.locator('.hg-group')).toHaveCount(2);
  await page.goto('/study?lang=en&hero=earthshaker&match=9184631752');
  await expect(page.locator('.hg-muted')).toContainText('could not be confirmed');
  await expect(page.locator('.hg-card .hg-original')).toBeVisible();
  await expect(page.locator('.hg-card .hg-copy')).toHaveCount(0);
  await watch.done();
});

test('a read limit on the book or its recording keeps the selected match and time',async({page})=>{
  const watch=inspect(page);
  let book=0,clip=0;
  await page.route('**/api/agent/study/tidehunter?*',route=>++book===1?
    route.fulfill({status:429,headers:{'Retry-After':'1'},body:'Busy'}):route.continue());
  await page.route('**/api/agent/study/tidehunter/plays/*',route=>++clip===1?
    route.fulfill({status:429,json:{retryAfterSec:1}}):route.continue());
  await page.goto(tide+'&play=9%3A25');
  const open=page.locator('.hero-guide > .rd-limited button');
  await expect(open).toBeDisabled();
  await expect(open).toBeEnabled();
  expect([book,clip]).toEqual([1,0]);
  await open.click();
  const retry=page.locator('.hg-card .rd-limited button');
  await expect(retry).toBeDisabled();
  await expect(page.locator('.hg-card')).not.toContainText('暂时打不开');
  await expect(retry).toBeEnabled();
  expect([book,clip]).toEqual([2,1]);
  await retry.click();
  await expect(page.locator('.hg-record')).toHaveAttribute('data-match-id','9184640052');
  await expect(page.locator('.hg-record time[data-at]')).toHaveText('09:24.6');
  expect([book,clip]).toEqual([2,2]);
  await watch.done();
});

test('a counter opens its own edition and clock, never an invented fourth deep review',async({page})=>{
  const watch=inspect(page);
  const calls:string[]=[];
  page.on('request',r=>{
    const u=new URL(r.url());
    if(u.pathname.includes('/counters/'))calls.push(u.searchParams.has('match')?'clip':'list');
  });
  await page.goto('/r/9091400302?internal=1&hero=tidehunter&lang=zh');
  const menu=page.locator('.cc-answers');
  await expect(menu).toContainText('熊战士');
  expect(calls).toEqual([]);
  const link=menu.locator('.cc-example');
  for(const [item,hero,time] of [['ghost','孽主','19:39.1'],['cyclone','杰奇洛','19:09.6'],['heavens_halberd','潮汐猎人','32:11.4']]){
    await menu.locator('[data-defense="'+item+'"]').click();
    await expect(link).toContainText(hero);
    await expect(link).toContainText('其他版本 7.42a');
    await expect(link).toContainText(time);
    await expect(link).toHaveAttribute('target','_blank');
    await expect(menu.locator('.cc-terms')).toContainText('7.41f');
  }
  expect(calls).toEqual(['list']);
  const address='/api/agent/study/tidehunter/counters/ursa';
  const exclude=await page.request.get(address+'?omit=9184713200');
  expect(exclude.status()).toBe(200);
  const {examples}=await exclude.json();
  expect(examples.length).toBeGreaterThan(0);
  expect(examples.every((row:{match:number})=>row.match!==9184713200)).toBe(true);
  for(const bad of [address,address+'?omit=00',address.replace('tidehunter','missing_hero')+'?omit=9091400302',
    address.replace('ursa','tidehunter')+'?omit=9091400302']){
    expect((await page.request.get(bad)).status()).toBe(404);
  }
  const href=await link.getAttribute('href');
  await page.goto(href!+'&internal=1');
  const film=page.locator('.hg-record'),time=film.locator('time[data-at]');
  await expect(film).toHaveAttribute('data-match-id','9184713200');
  await expect(page.locator('.hg-deep button')).toHaveCount(3);
  await expect(film.locator('.rd-depth canvas')).toBeVisible();
  await expect(film.locator('.hg-ribbon select option')).toHaveCount(5);
  await expect(time).toHaveAttribute('data-at','1927.4');
  await expect(film.locator('.hg-answer')).toHaveCount(0);
  await expect(film.locator('.hg-logged')).not.toContainText('32:11.4');
  await film.locator('.hg-jump button').nth(2).click();
  await expect(time).toHaveAttribute('data-at','1931.4');
  await expect(film.locator('.hg-logged')).toContainText('天堂之戟');
  await expect(film.locator('.hg-logged')).toContainText('击杀潮汐猎人');
  await film.locator('.hg-jump button').last().click();
  await expect(film.locator('.hg-answer')).toContainText('同一时刻');
  await film.locator('select').first().selectOption('37:36.0');
  await expect(time).toHaveAttribute('data-at','2252');
  await expect(film.locator('.hg-answer')).toHaveCount(0);
  await film.locator('.hg-jump button').last().click();
  await expect(film.locator('.hg-answer')).toContainText('0.4 秒');
  await expect(film.locator('.hg-logged')).toContainText('37:36.4');
  await film.locator('.hg-logged button').first().click();
  await expect(film.locator('.hg-answer')).toHaveCount(0);
  expect(calls).toEqual(['list','clip']);
  await page.locator('[data-section=lane]').click();
  await expect(film).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has('edition')).toBe(false);
  const stale=new URL(href!,page.url());
  stale.searchParams.set('edition','old');
  await page.goto(stale.href);
  await expect(page.locator('.hg-card [role=status]')).toContainText('这段站位记录暂时打不开');
  await expect(film).toHaveCount(0);
  expect(calls).toEqual(['list','clip']);
  await watch.done();
});

import {test,expect,type Page} from '@playwright/test';

test.use({baseURL:'http://127.0.0.1:4182',launchOptions:{args:['--enable-unsafe-swiftshader']}});

const tide='/r/9091400302?internal=1&hero=tidehunter&lang=zh';
const roar='/r/9184670298?internal=1&hero=beastmaster&lang=zh';
function readOnly(page:Page) {
  const writes:string[]=[],errors:string[]=[];
  page.on('request',r=>{
    if(new URL(r.url()).pathname.startsWith('/api/agent/') && r.method()!=='GET')writes.push(r.method()+' '+r.url());
  });
  page.on('pageerror',e=>errors.push(String(e)));
  return async()=>{
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);
  };
}
const transport=(p:Page)=>p.locator('.rd-transport input[type=range]');

test('ten end builds, independent support purchases and one exact Pudge clip',async({page})=>{
  const check=readOnly(page);
  await page.goto(tide);
  await expect(page.locator('.tb-cue h1')).toHaveCount(1);
  const rows=page.locator('.tb-seat');
  await expect(rows).toHaveCount(10);
  const me=page.locator('.tb-seat[data-me]');
  const pudge=page.locator('.tb-seat[data-hero=pudge]');
  await expect(me).toContainText('67,948');
  await expect(pudge.locator('.tb-six [data-item=bracer]')).toHaveCount(2);
  await expect(page.locator('.tb-seat[data-hero=warlock] .tb-six [data-empty]')).toHaveCount(2);
  await expect(page.locator('.tb-team').first().locator('.tb-seat')).toHaveCount(5);
  const aligned=await rows.locator('summary .tb-six').evaluateAll(sets=>sets.map(set=>{
    const items=[...set.querySelectorAll('.tb-item:not([data-neutral])')];
    return items.length===6 && new Set(items.map(x=>x.getBoundingClientRect().y)).size===1;
  }));
  expect(aligned).toEqual(Array(10).fill(true));
  if(page.viewportSize()!.width>1000)await expect(rows.last().locator('summary')).toBeInViewport({ratio:.97});
  for(const button of await page.locator('.tb-nav .tb-switch button').all()){
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed','true');
    await check();
  }
  await page.locator('.tb-nav .tb-switch button').first().click();
  await me.locator('summary').first().press('Enter');
  await expect(me.locator('.tb-detail .tb-sources')).toContainText('32,183');
  const tabs=me.locator('.tb-detail .tb-switch button');
  await tabs.nth(1).click();
  await expect(me.locator('.tb-detail .tb-progress').first()).toContainText('29:31');
  await tabs.nth(2).click();
  await expect(me.locator('.tb-levels [data-ult]')).toHaveCount(3);
  await tabs.nth(3).click();
  await expect(me.locator('.tb-ledger')).toContainText('30:04.4');
  await expect(me.locator('.tb-ledger')).toContainText('30:04.6');
  await tabs.nth(4).click();
  await expect(me.locator('.tb-locations')).toContainText('30:16');
  await me.locator('summary').first().press('Enter');
  await pudge.locator('summary').first().click();
  await pudge.locator('.tb-moments button').filter({hasText:'22:25.0'}).first().click();
  await expect(transport(page)).toHaveValue('1345');
  await expect(page.locator('.rf-current')).toContainText('帕吉');
  await expect(page.locator('.rf-damage')).toContainText('1,011');
  await expect(page.locator('.rf-damage')).toContainText('1,486');
  await expect(page.locator('.rd-perspective')).toContainText('潮汐猎人');
  const chapter=page.locator('.rd-chapter');
  await expect(chapter.locator('h1')).toHaveText('帕吉击杀森海飞霞');
  const cue='击杀森海飞霞后，帕吉往哪边撤能跟队友会合？';
  await expect(chapter).toContainText(cue);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined}));
  await page.getByRole('button',{name:'复制这一刻的链接'}).first().click();
  const url=new URL(await page.locator('input.rd-share').inputValue());
  expect(Object.fromEntries(url.searchParams)).toMatchObject({hero:'tidehunter',t:'1345',event:'log:death:47',read_as:'pudge'});
  await page.goto(url.pathname+url.search+'&internal=1');
  await expect(chapter).toContainText(cue);
  await expect(page.locator('.rf-current')).toContainText('帕吉');
  await page.locator('.rf-beats button').first().click();
  await expect(chapter).not.toContainText(cue);
  await expect(chapter).not.toContainText('帕吉击杀森海飞霞');
  url.searchParams.set('read_as','ursa');
  await page.goto(url.pathname+url.search+'&internal=1');
  await expect(page.locator('.rf-current')).toHaveAttribute('title','英雄状态 · 潮汐猎人');
  await expect(page.locator('.rf-current')).toHaveText('潮汐22:25.0');
  await expect(transport(page)).toHaveValue('1345');
  await expect(chapter).not.toContainText(cue);
  await check();
});

test('step through the last five seconds from an item, including simultaneous casts and a third attacker', async({page})=>{
  const check=readOnly(page);
  await page.goto(tide);
  const answer=page.locator('.cc-answers:not([data-frame])');
  await answer.locator('[data-defense="heavens_halberd"]').click();
  const order=answer.locator('.cc-order');
  await expect(order.locator('summary')).toHaveText('阵亡前 5 秒');
  await order.locator('summary').click();
  await expect(order.locator('option')).toHaveCount(8);
  await expect(order.locator('select')).toHaveValue('log:death:110');
  const chart=order.locator('.cc-readings');
  await expect(chart.locator('button')).toHaveText(['45:16','45:17','45:18','45:19','45:20']);
  await expect(chart.locator('tr[data-seat="own"] td')).toHaveText(['2911','2949','2921','1325','286']);
  await expect(chart.locator('tr').last().locator('td')).toHaveText(['1063','922','595','219','325']);
  const steps=order.locator('button[data-step]');
  await expect(steps).toHaveCount(9);
  await expect(steps.nth(5)).toHaveAccessibleName('45:19.2 破晓辰星 深渊之刃 → 潮汐猎人');
  await expect(order).not.toContainText('激怒');
  await order.locator('select').selectOption('log:death:96');
  await expect(steps).toHaveCount(8);
  await expect(chart.locator('button').last()).toHaveText('40:06');
  await expect(steps.nth(5)).toHaveAccessibleName('40:05.2 熊战士 深渊之刃 → 潮汐猎人');
  await expect(steps.nth(6)).toHaveAccessibleName('40:05.6 熊战士 激怒');
  await order.locator('select').selectOption('log:death:110');
  await steps.nth(3).click();
  const nav=page.locator('.cc-stepper');
  const prev=nav.getByRole('button',{name:'上个动作'}),next=nav.getByRole('button',{name:'下个动作'});
  const verify=async(t:string,name:string)=>{
    await expect(transport(page)).toHaveValue(t);
    await expect(page.locator('.rd-chapter h1')).toContainText(name);
    await expect(page.locator('.rd-depth canvas')).toBeVisible();
  };
  await verify('2718.5','重如铁锚');
  await expect(nav).toContainText('4/9');
  await next.click();
  await verify('2718.5','震撼大地');
  await next.click();
  await verify('2719.2','深渊之刃');
  await prev.click();
  await verify('2718.5','震撼大地');
  for(let i=0;i<4;i++) await next.click();
  await verify('2720.3','熊战士击杀潮汐猎人');
  await expect(next).toBeDisabled();
  await page.locator('.rd-chapter .rd-back').first().click();
  await expect(page.locator('.tb-cue h1')).toBeVisible();
  await expect(nav).toHaveCount(0);
  await check();
});

test('a health column opens its sampled instant without attributing the change to a nearby cast',async({page})=>{
  const check=readOnly(page);
  await page.goto(tide);
  const answer=page.locator('.cc-answers:not([data-frame])');
  await answer.locator('[data-defense=cyclone]').click();
  const order=answer.locator('.cc-order');
  await order.locator('summary').click();
  await order.locator('.cc-readings').getByRole('button',{name:'45:19'}).click();
  await expect(transport(page)).toHaveValue('2719');
  await expect(page.locator('.rd-depth canvas')).toBeVisible();
  await expect(page.locator('.cc-stepper,.cc-answers')).toHaveCount(0);
  await expect(page.locator('.rd-chapter h1')).not.toContainText('深渊之刃');
  await check();
});

test('Ursa counters link to the nearest Overpower, the last death and the earlier Ghost use',async({page})=>{
  const check=readOnly(page);
  const builds:string[]=[];
  page.on('request',req=>{
    const u=new URL(req.url());
    if(u.pathname.endsWith('/evidence') && u.searchParams.get('ref')==='build:tidehunter' &&
       u.searchParams.get('snapshot')==='live') builds.push(req.method());
  });
  await page.goto(tide);
  const answer=page.getByRole('region',{name:'克制装备 · 熊战士'});
  await expect(answer.locator('.cc-count')).toContainText('绿杖到手前 7 次');
  const option=(k:string)=>answer.locator(`[data-defense="${k}"]`);
  for (const id of ['ghost','cyclone','heavens_halberd']) {
    await expect(option(id).locator('[data-item="'+id+'"]')).toBeVisible();
  }
  await option('cyclone').click();
  await expect(answer).toContainText('超强力量');
  await expect(answer).toContainText('8/8');
  await expect(answer.locator('.cc-pairs .cc-times')).toHaveCount(8);
  await expect(answer.locator('[data-proof="log:cast:1355"]')).toHaveText('32:32.0');
  await option('heavens_halberd').click();
  await expect(answer).toContainText('「激怒」能解缴械');
  await option('ghost').click();
  await expect(answer).toContainText('41:46.8');
  await expect(answer.locator('.cc-cd')).toContainText('阵亡时冷却中 · 2 s');
  await answer.locator('.cc-cd [data-proof="log:death:110"]').click();
  await expect(transport(page)).toHaveValue('2720.3');
  await expect(page.locator('.rd-depth canvas')).toBeVisible();
  await expect(page.locator('.rd-chapter h1')).toContainText('熊战士击杀潮汐猎人');
  await expect(answer.locator('.cc-count')).toHaveCount(0);
  await option('ghost').click();
  await answer.locator('.cc-cd [data-proof="log:item_use:1593"]').click();
  await expect(transport(page)).toHaveValue('2700.1');
  await expect(page.locator('.rd-chapter h1')).toContainText('幽魂权杖');
  await expect(answer).toHaveCount(0);
  expect(builds).toEqual(['GET']);
  await check();
});

test('switching counters keeps one price sheet and one five-second comparison',async({page})=>{
  const check=readOnly(page);
  await page.goto(tide);
  const answer=page.getByRole('region',{name:'克制装备 · 熊战士'});
  const prices=answer.locator('.cc-prices'), sequence=answer.locator('.cc-order');
  const choose=(k:string)=>answer.locator('[data-defense="'+k+'"]').click();
  for (const k of ['cyclone','heavens_halberd','ghost','cyclone','ghost']) {
    await choose(k);
    await expect(prices).toHaveCount(1);
    await expect(sequence).toHaveCount(1);
    await expect(answer.locator('[data-defense][aria-expanded=true]')).toHaveCount(1);
    await expect(prices).toHaveJSProperty('open',false);
    await expect(sequence).toHaveJSProperty('open',false);
    await prices.locator('summary').click();
    await expect(prices.locator('tr[data-peer]')).toHaveCount(k==='cyclone'?1:0);
    await sequence.locator('summary').click();
    await expect(sequence.locator('option')).toHaveCount(8);
    await sequence.locator('select').selectOption('log:death:110');
    await expect(sequence.locator('[data-step="log:death:110"]')).toHaveCount(1);
  }
  await choose('ghost');
  await expect(answer.locator('.cc-detail')).toBeHidden();
  await expect(answer.locator('.cc-detail details')).toHaveCount(0);
  await check();
});

test('compare full prices and replay the chosen delivery at its slot time',async({page})=>{
  const check=readOnly(page);
  await page.goto(tide);
  const answer=page.getByRole('region',{name:'克制装备 · 熊战士'});
  await answer.locator('[data-defense=cyclone]').click();
  const menu=answer.locator('.cc-prices');
  await expect(menu.locator('summary')).toContainText('与圣化护服同价');
  await menu.locator('summary').click();
  await expect(menu.locator('tr[data-peer]')).toHaveCount(1);
  await expect(menu.locator('tr[data-peer] td')).toHaveText(['2600','21:24.9','2']);
  await expect(menu.locator('tbody tr td:last-child')).toHaveText(['2','2','4','5','7']);
  await check();
  await menu.getByRole('button',{name:/圣化护服/}).click();
  await expect(transport(page)).toHaveValue('1284.9');
  await expect(page.locator('.rd-depth canvas')).toBeVisible();
  // This older recording has held intervals, but no slot indices. Preserve that distinction.
  const live=page.locator('.rf-live .tb-live');
  await expect(live.locator('.tb-six')).toHaveCount(0);
  await expect(live.locator('.tb-loose [data-item=consecrated_wraps]')).toBeVisible();
  await expect(live.locator('.tb-loose [data-item=mage_slayer]')).toBeVisible();
  await expect(live.locator('[data-item=blink]')).toHaveCount(0);
  await expect(page.locator('.rf-live .tb-live [data-item=ghost]')).toHaveCount(0);
  await check();
});

test('a death before delivery exposes no future Ghost or whole-game totals',async({page})=>{
  const check=readOnly(page);
  await page.goto(tide+'&t=367.9&event=log%3Adeath%3A9');
  const answer=page.locator('.cc-answers[data-frame]');
  await answer.locator('[data-defense=ghost]').click();
  await expect(answer.locator('.cc-detail')).toContainText('怒意狂击');
  await expect(answer).not.toContainText('41:46');
  await expect(answer).not.toContainText('45:20');
  await expect(answer.locator('.cc-count,.cc-cd')).toHaveCount(0);
  await expect(answer.locator('.cc-prices')).toHaveCount(0);
  await answer.locator('[data-defense=cyclone]').click();
  await expect(answer.locator('.cc-pairs .cc-times')).toHaveCount(1);
  await answer.locator('[data-proof="log:cast:144"]').click();
  await expect(transport(page)).toHaveValue('363.9');
  await expect(page.locator('.rd-chapter h1')).toContainText('超强力量');
  await check();
});

test('a read limit keeps the ten seats and counter choice while waiting for a manual retry',async({page})=>{
  const check=readOnly(page);
  let builds=0,menus=0;
  await page.route('**/api/agent/9091400302/evidence?*',route=>{
    const params=new URL(route.request().url()).searchParams;
    if(params.get('ref')==='build:tidehunter' && params.get('snapshot')==='live' && ++builds===1)
      return route.fulfill({status:429,headers:{'Retry-After':'2'},json:{retryAfterSec:120}});
    return route.continue();
  });
  await page.route('**/api/agent/study/tidehunter/counters/ursa?*',route=>++menus===1?
    route.fulfill({status:429,json:{retryAfterSec:1}}):route.continue());
  await page.goto(tide);
  const button=page.locator('.rd-limited[data-read=counterRead] button');
  await expect(button).toBeDisabled();
  await expect(page.locator('.tb-seat')).toHaveCount(10);
  await expect(button).toBeEnabled();
  expect(builds).toBe(1);
  await button.click();
  const answers=page.locator('.cc-answers');
  await expect(answers.locator('[data-defense]')).toHaveCount(3);
  await answers.locator('[data-defense=ghost]').click();
  const example=answers.locator('.rd-limited button');
  await expect(example).toBeDisabled();
  await answers.locator('[data-defense=cyclone]').click();
  await expect(example).toBeEnabled();
  expect(menus).toBe(1);
  await example.click();
  await expect(answers.locator('.cc-example')).toContainText('杰奇洛');
  await expect(answers.locator('.cc-example')).toContainText('19:09.6');
  expect([builds,menus]).toEqual([2,2]);
  await check();
});

test('a read limit keeps the cited case on the selected Roar and respects closing it',async({page})=>{
  const check=readOnly(page);
  const queries:string[]=[];
  await page.route('**/api/agent/9184670298/cases?*',route=>{
    queries.push(route.request().url());
    return queries.length===1?route.fulfill({status:429,body:'Too many requests'}):route.continue();
  });
  await page.goto(roar);
  await page.locator('.cs-index button').last().click();
  const source=page.locator('.cs-panel[data-cited]');
  await source.locator(':scope>summary').click();
  const button=source.locator('.rd-limited button');
  await expect(button).toBeEnabled();
  await source.locator(':scope>summary').click();
  await expect(button).toHaveCount(0);
  await source.locator(':scope>summary').click();
  await expect(button).toBeEnabled();
  expect(queries).toHaveLength(1);
  await button.click();
  await expect(source.locator('.cs-body')).toBeVisible();
  expect(queries).toEqual([queries[0],queries[0]]);
  await expect(transport(page)).toHaveValue('1360.1');
  await check();
});

test('a read limit on a cooldown log or pinned death never changes the active frame',async({page})=>{
  const done=readOnly(page);
  const audit='audit:tidehunter:kraken_shell';
  const reads:string[]=[];
  await page.route('**/api/agent/9091400302/evidence?*',route=>{
    const ref=new URL(route.request().url()).searchParams.get('ref')??'';
    if(ref===audit||ref.startsWith('death:tidehunter:')){
      reads.push(ref);
      if(reads.indexOf(ref)===reads.length-1)return route.fulfill({status:429,json:{retryAfterSec:1}});
    }
    return route.continue();
  });
  await page.goto(tide);
  const me=page.locator('.tb-seat[data-me]');
  await me.locator(':scope > summary').click();
  await me.locator('.tb-detail .tb-switch button').nth(2).click();
  await me.locator('.tb-spell[data-ability=tidehunter_kraken_shell]').click();
  await me.locator('.tb-audit').click();
  const button=page.locator('.rd-limited[data-read=replayLog] button');
  await expect(button).toBeDisabled();
  await expect(button).toBeEnabled();
  expect(reads).toEqual([audit]);
  await button.click();
  const clocks=page.locator('[data-audit-clocks] button');
  await expect(clocks).toHaveCount(8);
  await clocks.last().click();
  await expect(button).toBeDisabled();
  await expect(transport(page)).toHaveValue('2720.3');
  await expect(button).toBeEnabled();
  expect(reads).toEqual([audit,audit,'death:tidehunter:12']);
  const response=page.waitForResponse(r=>new URL(r.url()).searchParams.get('ref')==='death:tidehunter:12');
  await button.click();
  const loaded=await response;
  expect(loaded.status()).toBe(200);
  const data=await loaded.json();
  expect(data).toMatchObject({kind:'death',ref:'death:tidehunter:12',record:{t:2720.3,ref:'death:tidehunter:12'}});
  // This death has neither a charge cooldown nor a mana shortfall to render.
  expect(data.record.charge_item_cooldowns??null).toBeNull();
  expect(data.record.after_last_cast??null).toBeNull();
  await expect(page.locator('.ag-death-resources')).toHaveCount(0);
  await expect(button).toHaveCount(0);
  const frame=page.locator('.cc-answers[data-frame]');
  await frame.locator('[data-defense=ghost]').click();
  await expect(frame.locator('.cc-cd')).toContainText('45:00.1');
  expect(reads).toEqual([audit,audit,'death:tidehunter:12','death:tidehunter:12']);
  await expect(transport(page)).toHaveValue('2720.3');
  await done();
});

test('the coach index opens the local clock and only loads the cited example on demand',async({page})=>{
  const check=readOnly(page);
  const sources:string[]=[];
  page.on('request',r=>{
    const url=new URL(r.url());
    if(url.pathname.endsWith('/cases') && url.searchParams.has('case_id')) sources.push(url.searchParams.get('at')!);
  });
  await page.goto(tide);
  await expect(page.locator('.tb-seat')).toHaveCount(10);
  await expect(page.locator('.cs-index')).toHaveCount(0);
  await page.goto(roar);
  const links=page.locator('.cs-index button');
  await expect(links).toHaveCount(2);
  await expect(links.locator('time')).toHaveText(['20:15.7','22:40.1']);
  await links.last().click();
  await expect(transport(page)).toHaveValue('1360.1');
  await expect(page.locator('.cs-index')).toHaveCount(0);
  const source=page.locator('.cs-panel[data-cited]');
  await expect(source).toHaveCount(1);
  expect(sources).toEqual([]);
  await source.locator(':scope>summary').click();
  await expect(source.locator('.cs-body')).toBeVisible();
  expect(sources).toEqual(['1360.1']);
  await check();
});

test('pause, compare and switch views at the precise roar without giving away its result',async({page})=>{
  const check=readOnly(page);
  await page.goto(roar);
  await expect(page.locator('.tb-seat[data-me] .tb-six [data-item=boots_of_bearing]')).toHaveCount(1);
  await page.locator('.tb-cue button').click();
  await expect(page.locator('.rd-depth canvas')).toBeVisible();
  await expect(page.locator('.rd-compare-stamp')).toContainText('436');
  await expect(page.locator('.rf-current')).toContainText('兽王');
  const widen=page.locator('.rf-widen');
  await expect(widen).toContainText('7,082');
  await widen.click();
  await expect(widen).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.rd-tags [data-link="measured"]')).toContainText('裂魂人');
  await expect(page.locator('.rf-current')).toContainText('兽王');
  await expect(transport(page)).toHaveValue('1215.7');
  await widen.click();
  await expect(page.locator('.rd-tags [data-link="measured"]')).toHaveCount(0);
  const first=page.locator('.rf-beats button').first();
  await first.click();
  await expect(widen).toHaveCount(0);
  await expect(transport(page)).toHaveValue('1212.7');
  await expect(page.locator('.rf-prior')).toContainText('8,544');
  await expect(page.locator('.rd-chapter')).not.toContainText('醒来');
  await expect(page.locator('.cs-panel')).toHaveCount(0);
  await expect(page.locator('.rf-live .tb-live')).toBeInViewport();
  await first.click();
  await expect(transport(page)).toHaveValue('1215.7');
  await expect(page.locator('.rf-command')).toContainText('原始咆哮');
  await expect(page.locator('.rd-chapter')).toContainText('醒来');
  await expect(page.locator('.rf-roster button')).toHaveCount(10);
  // Replay inventory interval [1213.667,1219). Boots of Bearing enter
  // the active slots at 1604.8, well after this roar.
  const gear=page.locator('.rf-live .tb-live .tb-six .tb-item');
  const worn=()=>gear.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-item')));
  const atRoar=['essence_distiller','magic_wand','consecrated_wraps','headdress','tranquil_boots','ward_dispenser','stonefeather_satchel'];
  expect(await worn()).toEqual(atRoar);
  const inventory=page.locator('button.rf-inventory');
  await inventory.click();
  await expect(page.locator('.rf-loadouts .tb-live')).toHaveCount(10);
  await expect(page.locator('.rf-loadouts [data-current] [data-item=tranquil_boots]')).toHaveCount(1);
  await expect(page.locator('.rf-loadouts time').first()).toHaveText('20:15.7');
  await inventory.click();
  await expect(page.locator('.rf-loadouts')).toHaveCount(0);
  const cited=page.locator('.cs-panel[data-cited]');
  await cited.locator('summary').first().click();
  await expect(cited.locator('.cs-meta')).not.toContainText('9184670298');
  const opening=cited.locator('.cs-earlier');
  await opening.locator(':scope>summary').click();
  const exchange=opening.locator('details.sp-open');
  await expect(exchange.locator('summary')).toContainText('08:21.9');
  await exchange.locator('summary').click();
  await expect(exchange.locator('.sp-skirmish')).toBeVisible();
  await expect(exchange.locator('.sp-skirmish button')).toHaveCount(0);
  await expect(opening).toContainText('小小');
  await expect(opening).toContainText('帕吉');
  await expect(opening).toContainText('1,139');
  await expect(opening).toContainText('10:30');
  await expect(opening).not.toContainText('25:47');
  await expect(transport(page)).toHaveValue('1215.7');
  await opening.locator(':scope>summary').click();
  await cited.locator('.cs-location summary').click();
  const last=cited.locator('nav button').last();
  await last.click();
  await expect(last).toHaveAttribute('aria-pressed','true');
  await expect(transport(page)).toHaveValue('1215.7');
  await cited.locator('summary').first().click();
  await page.locator('button.rd-inset').click();
  await expect(page.locator('.rd-scene')).toHaveAttribute('data-mode','map');
  await expect(page.locator('.rf-command')).toContainText('原始咆哮');
  await page.locator('.rd-perspectives button').filter({hasText:'3D'}).click();
  await expect(page.locator('.rd-depth canvas')).toBeVisible();
  await page.locator('.rd-depth canvas').evaluate(el=>el.dispatchEvent(new Event('webglcontextlost')));
  await expect(page.locator('.rd-scene')).toHaveAttribute('data-mode','map');
  await expect(transport(page)).toHaveValue('1215.7');
  await expect(page.locator('.rf-current')).toContainText('兽王');
  async function jump(value:string) {
    await page.locator('button.rd-clock').click();
    const input=page.locator('.rd-clock-edit input');
    await input.fill(value);
    await input.press('Enter');
  }
  await jump('26:44.8');
  await expect(transport(page)).toHaveValue('1604.8');
  await expect(page.locator('.rf-live .tb-live [data-item=boots_of_bearing]')).toHaveCount(1);
  await jump('20:15.7');
  await expect(transport(page)).toHaveValue('1215.7');
  expect(await worn()).toEqual(atRoar);
  await check();
});

test('compact translated reports stay usable without the scoreboard or external artwork',async({page})=>{
  const check=readOnly(page);
  await page.setViewportSize({width:320,height:690});
  await page.route('https://**/*',route=>route.abort());
  await page.route('**/api/agent/*/scoreboard*',route=>route.fulfill({status:503,json:{status:'unavailable'}}));
  for(const lang of ['en','ru','es','zh']) {
    await page.goto(roar.replace('lang=zh','lang='+lang));
    await expect(page.locator('.tb-seat')).toHaveCount(10);
    await expect(page.locator('.tb')).toHaveAttribute('lang',lang);
    await expect(page.locator('.tb-unconfirmed')).toBeVisible();
    await expect(page.locator('.tb-seat[data-me] .tb-six [data-item=magic_wand]')).toHaveCount(1);
    await check();
  }
});

test('open a different lane example, jump only from the personal exchange back to this game',async({page})=>{
  const check=readOnly(page);
  await page.goto(roar);
  const row=page.locator('.tb-seat[data-hero=beastmaster]');
  await row.locator(':scope>summary').click();
  await row.locator('.lc-trigger').click();
  const slot=row.locator('dialog.lc');
  await expect(slot.locator('.lc-head')).toContainText('9184568767');
  await expect(slot.locator('.lc-head')).toContainText('9184670298');
  await expect(slot.locator('.lc-buttons button')).toHaveCount(3);
  await expect(slot.locator('.lc-sheet')).toContainText('2,078');
  await expect(slot.locator('.lc-unequal')).toBeVisible();
  const minutes=slot.locator('.lc-splits');
  await minutes.locator('summary').click();
  await minutes.locator('[data-minute="6"]').click();
  await expect(minutes.locator('.lc-pair')).toContainText('05:00 – 06:00');
  const local=minutes.locator('.lc-pair>div').first();
  await expect(local).toContainText('+958');
  await expect(local.locator('.lc-loss')).toContainText('05:35.7');
  await expect(local.locator('.lc-loss')).toContainText('155');
  await expect(minutes.locator('.lc-pair>div').last().locator('button')).toHaveCount(0);
  await minutes.locator('[data-minute="7"]').click();
  await expect(local.locator('.lc-loss').first()).toContainText('06:11.2');
  expect(await slot.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(0);
  await slot.locator('.lc-buttons button').nth(1).click();
  await expect(slot.locator('.lc-head')).toContainText('9184594087');
  await slot.locator('.lc-fold>summary').first().click();
  const fight=slot.locator('.lc-fold .sp-skirmish button');
  await expect(fight.first()).toContainText('05:35.7');
  await expect(slot.locator('.lc-fold[open] .lc-pair>div').nth(1).locator('button')).toHaveCount(0);
  expect(await slot.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(0);
  await fight.first().click();
  await expect(slot).toHaveCount(0);
  await expect(transport(page)).toHaveValue('335.7');
  await expect(page.locator('.rf-current')).toContainText('兽王');
  await check();
});

test('compare a rotation, a tower loss and item timings without borrowing the other match clock',async({page})=>{
  const check=readOnly(page);
  await page.goto(roar);
  const row=page.locator('.tb-seat[data-hero=beastmaster]');
  await row.locator(':scope>summary').click();
  await row.locator('.lc-trigger').click();
  const mid=row.locator('dialog.lc .lc-mid');
  await mid.locator('summary').click();
  const first=mid.locator('.lc-pair').first();
  const here=first.locator(':scope>div').first(),other=first.locator(':scope>div').last();
  const tower=here.locator('[data-kind=objective]').first();
  await expect(tower).toContainText('11:00.5');
  await expect(tower).toContainText('对方 中路 一塔 被拆');
  await expect(tower).toContainText('兽王');
  await expect(here.locator('[data-kind=held]').first()).toContainText('11:26.7');
  await expect(here.locator('[data-kind=use]').first()).toContainText('12:18.7');
  await expect(other.locator('[data-kind=use]').first()).toContainText('10:33.8');
  await expect(other.locator('button')).toHaveCount(0);
  expect(await row.locator('dialog.lc').evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(0);
  await tower.locator('button').click();
  await expect(transport(page)).toHaveValue('660.5');
  await expect(page.locator('.rf-current')).toContainText('兽王');
  await check();
});

test('observed waves, two-hero ruler and ward placement share the replay clock',async({page})=>{
  const check=readOnly(page);
  await page.goto(roar);
  await page.locator('.tb-cue button').click();
  await page.locator('.rf-last summary').click();
  await expect(page.locator('.rf-last')).toContainText('19:45.7');
  await page.locator('.rf-last summary').click();
  await page.locator('button.rd-inset').click();
  await expect(page.locator('.rf-wave')).toHaveCount(6);
  await page.locator('.rf-waves').click();
  await expect(page.locator('.rf-wave')).toHaveCount(0);
  await page.locator('.rf-waves').click();
  await expect(page.locator('.rf-wave')).toHaveCount(6);
  const inspect=async()=>{
    const trigger=page.locator('.mi-open');
    if(await trigger.isVisible()&&!await page.locator('.mi-tabs').isVisible())await trigger.click();
  };
  await inspect();
  await expect(page.locator('.mi')).toContainText('20:15.5');
  const nearest=page.locator('.mi .mi-row').first();
  await expect(nearest).toContainText('436');
  await nearest.click();
  await expect(page.locator('.mi-ruler')).toHaveCount(1);
  await expect(transport(page)).toHaveValue('1215.7');
  await inspect();
  await page.locator('.mi-tabs button').last().click();
  await page.locator('.mi-post .mi-row').first().click();
  await expect(page.locator('.mi-highlight')).toHaveCount(1);
  const pin=page.locator('.rf-point[role=button][aria-label*="18:48.7"]');
  await expect(pin).toHaveCount(1);
  await pin.press('Enter');
  await expect(transport(page)).toHaveValue('1128.7');
  await expect(page.locator('.mi-highlight')).toHaveCount(1);
  await check();
});

test('the current lane works without a matching patch and opens the exact action before death',async({page})=>{
  const check=readOnly(page);
  const queries:string[]=[];
  page.on('request',r=>{
    const url=new URL(r.url());
    if(url.pathname.endsWith('/cases'))queries.push(url.searchParams.get('view')??'play');
  });
  await page.goto(tide);
  const me=page.locator('.tb-seat[data-me]');
  await me.locator('summary').first().click();
  await expect(me.locator('.lc-trigger')).toHaveCount(0);
  expect(queries).not.toContain('opening');
  await me.locator('.tb-opening>summary').click();
  const block=me.locator('.hg-local');
  await expect(block.locator('.hg-group')).toHaveCount(2);
  await expect(block).toContainText('熊战士');
  await expect(block.locator('.hg-sub').first()).toContainText('-724');
  await expect(block.locator('.hg-bars button')).toHaveCount(11);
  const reasons=block.locator('.hg-income');
  await expect(reasons).toContainText('兵线+148');
  await expect(reasons).toContainText('击杀助攻-621');
  await block.locator('.hg-bars button').nth(5).click();
  await expect(block.locator('.hg-minute')).toContainText('04:00');
  await expect(reasons).toContainText('04:00 – 05:00');
  await block.locator('.hg-total').click();
  await expect(reasons).toContainText('10:00-724');
  await block.locator('.hg-own>summary').click();
  await expect(block.locator('.hg-money tbody tr').first()).toContainText('兵线6601,0385911,080');
  await expect(block.locator('.hg-money tbody tr').last()).toContainText('阵亡损失-38-1150-362');
  await expect(block.locator('.hg-money tfoot')).toContainText('7541,3321,1672,276');
  const rows=block.locator('.hg-loss');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('47% HP');
  await expect(rows.nth(1)).toContainText('1,328');
  const chain=rows.first().locator('.hg-leadup');
  await chain.locator('summary').click();
  await expect(chain.locator('.hg-pulse button')).toHaveCount(13);
  await expect(chain.locator('.hg-ends')).toContainText('44 HP');
  await expect(chain.locator('.hg-sequence button')).toHaveCount(7);
  await expect(chain.locator('.hg-sequence')).toContainText('野地奇袭');
  await expect(chain.locator('.hg-sequence')).not.toContainText('肉钩');
  await block.locator('.hg-period summary').first().click();
  await expect(block.locator('.lc-route').first()).toBeVisible();
  await check();
  await rows.first().getByRole('button',{name:/04:17.9/}).click();
  await expect(transport(page)).toHaveValue('257.9');
  await expect(page.locator('.rf-current')).toContainText('潮汐');
  await expect(page.locator('.rd-depth canvas')).toBeVisible();
  expect(queries.filter(q=>q==='opening'||q==='lane')).toEqual(['opening']);
  await check();
});

test('a ground targeted cast before the death opens the actual caster, keeping the main review',async({page})=>{
  const check=readOnly(page);
  await page.goto(tide);
  const me=page.locator('.tb-seat[data-me]');
  await me.locator('summary').first().click();
  await me.locator('.tb-opening>summary').click();
  const chain=me.locator('.hg-leadup').first();
  await chain.locator('summary').click();
  await chain.getByRole('button',{name:/04:19.4/}).click();
  await expect(transport(page)).toHaveValue('259.4');
  await expect(page.locator('.rf-current')).toHaveAttribute('title',/森海飞霞$/);
  await expect(page.locator('.rf-current')).toContainText('松鼠');
  await expect(page.locator('.rd-chapter h1')).toContainText('野地奇袭');
  await expect(page.locator('.rd-perspective')).toContainText('潮汐猎人');
  await check();
});

test('a personal BKB clip shares its exact frame with an edited lesson and retains the original full reading', async({page})=>{
  const done=readOnly(page);
  const note={match_id:9100904020,slot:1,hero:'phantom_assassin',
    text:'幻影刺客先开黑皇杖再幻影突袭兽王，这进场顺序值得重看。',
    clips:[{ref:'log:item_use:526',at:1324.7,from:1319.7,to:1329.7}]};
  const evidence=[{clock:'30:32',refs:['log:cast:1253'],fact:'幻影刺客跳向天怒法师。'}];
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',
    verdict:'先看幻影刺客跳向谁，再决定跟斧王还是回头保天怒法师，等她交完黑皇杖，队友就有机会接上控制，才有时间把大家带回河道，下一波再接团。',
    findings:[{title:'回头保天怒法师',claim:'幻影刺客切进后排。',actions:[],evidence}],
    highlights:[],blind_spots:[],players:[note]};
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  await expect(page.locator('.tb-cue h1')).toHaveText(review.findings[0].title);
  await expect(page.locator('.tb-cue button')).toContainText('30:32');
  const details=page.locator('.tb-reading');
  await details.locator(':scope > summary').click();
  await expect(details).toContainText(review.verdict);
  const seat=page.locator('.tb-seat[data-hero=phantom_assassin]');
  await seat.locator(':scope > summary').click();
  await expect(seat.locator('.tb-detail>p')).toHaveText(note.text);
  await seat.locator('.tb-moments button[data-picked]').click();
  const chapter=page.locator('.rd-chapter');
  await expect(transport(page)).toHaveValue('1324.7');
  await expect(chapter.locator('h1')).toContainText('BKB 交完');
  await expect(chapter.locator('.tb-personal')).toContainText(note.text);
  await expect(chapter).toContainText('先报冷却');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined}));
  await page.getByRole('button',{name:'复制这一刻的链接'}).first().click();
  const url=new URL(await page.locator('input.rd-share').inputValue());
  expect(Object.fromEntries(url.searchParams)).toMatchObject({hero:'beastmaster',t:'1324.7',event:note.clips[0].ref,read_as:note.hero});
  await page.goto(url.pathname+url.search+'&internal=1');
  await expect(chapter.locator('.tb-personal')).toContainText(note.text);
  await expect(chapter.locator('h1')).toContainText('BKB 交完');
  await done();
});

test('a cooldown count opens each recorded death, never an unrelated moment in the same chapter', async({page})=>{
  const done=readOnly(page);
  const review={match_id:9091400302,hero:'tidehunter',lang:'zh',
    verdict:'看熊战士贴上来时潮汐还有哪些选择。',
    findings:[{title:'先看海妖外壳',claim:'逐次对照最后一次施放和阵亡。',
      actions:[],evidence:[{clock:'40:06',refs:['death:tidehunter:11'],fact:'潮汐猎人阵亡。'},
        {refs:['audit:tidehunter:kraken_shell'],fact:'海妖外壳记录了五次施放。'}]}],
    highlights:[],blind_spots:[]};
  await page.route('**/api/agent/9091400302/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  const checks=page.locator('.rd-record [data-audit-clocks]');
  const show=async()=>{
    await page.goto(tide);
    await page.locator('.tb-cue button').click();
    await page.locator('.rd-source').click();
    await page.locator('.rd-facts .rd-proof').nth(1).click();
    await expect(checks).toBeVisible();
  };
  await show();
  await expect(checks.locator('button')).toHaveCount(8);
  await expect(checks).toContainText('45:20.3');
  await expect(page.locator('.rd-record')).toContainText('还要看蓝量和控制');
  await checks.locator('button').first().click();
  await expect(transport(page)).toHaveValue('492.8');
  await expect(page.locator('.rd-chapter h1')).toContainText('熊战士击杀潮汐猎人');
  await page.route('**/api/agent/9091400302/evidence?*',async route=>{
    if(new URL(route.request().url()).searchParams.get('ref')!=='audit:tidehunter:kraken_shell')return route.continue();
    const response=await route.fetch(), json=await response.json();
    const deaths=json.record.deaths_with_it_ready_and_not_cast;
    deaths[0].ref=deaths[1].ref;
    deaths[1].row+=1;
    deaths[2].t-=0.1;
    await route.fulfill({response,json});
  });
  await show();
  await expect(checks.locator('button')).toHaveCount(5);
  await expect(checks.locator('.ag-chip').first()).toContainText('8:12');
  await expect(checks.locator('.ag-chip').first().locator('button')).toHaveCount(0);
  await done();
});

test('each ability has its own cast timeline and player, including the opponent and a separate cooldown check',async({page})=>{
  const done=readOnly(page);
  const reads:string[]=[];
  page.on('request',req=>{
    const ref=new URL(req.url()).searchParams.get('ref');
    if(ref?.startsWith('audit:'))reads.push(ref);
  });
  await page.goto(tide);
  const me=page.locator('.tb-seat[data-me]');
  const enemy=page.locator('.tb-seat[data-hero=ursa]');
  const overview=async()=>page.locator('.rd-chapter button.rd-back').last().click();
  const open=async(seat:typeof me)=>{
    await seat.locator(':scope > summary').click();
    await seat.locator('.tb-detail .tb-switch button').nth(2).click();
  };
  await open(me);
  await expect(me.locator('.tb-spell[data-ability=tidehunter_ravage] b')).toHaveText('11');
  const shell=me.locator('.tb-spell[data-ability=tidehunter_kraken_shell]');
  await expect(shell.locator('b')).toHaveText('5');
  await shell.click();
  await expect(me.locator('.tb-instants button')).toHaveCount(5);
  await me.locator('[data-ref="log:cast:926"]').click();
  await expect(transport(page)).toHaveValue('1435.9');
  await expect(page.locator('.rd-chapter h1')).toContainText('海妖外壳');
  await overview();
  expect(reads).toEqual([]);
  await me.locator('.tb-audit').click();
  const group=page.locator('[data-audit-clocks]');
  await expect(group.locator('button')).toHaveCount(8);
  expect(reads).toEqual(['audit:tidehunter:kraken_shell']);
  await group.locator('button').last().click();
  await expect(transport(page)).toHaveValue('2720.3');
  await expect(page.locator('.rd-chapter h1')).toContainText('熊战士击杀潮汐猎人');
  await overview();
  await open(enemy);
  const power=enemy.locator('.tb-spell[data-ability=ursa_overpower]');
  await expect(power.locator('b')).toHaveText('176');
  await power.click();
  await expect(enemy.locator('.tb-instants button')).toHaveCount(176);
  await enemy.locator('.tb-instants button').first().click();
  await expect(page.locator('.rd-chapter h1')).toContainText('超强力量');
  await expect(page.locator('.rf-current')).toHaveAttribute('title','英雄状态 · 熊战士');
  await expect(page.locator('.rf-current')).toHaveText('拍拍采样03:02.0');
  await expect(page.locator('.rf-current .rf-sampled')).toBeVisible();
  await expect(transport(page)).toHaveValue('182.8');
  await expect(transport(page)).toHaveAttribute('aria-valuetext','03:02.8');
  await expect(page.locator('.rd-perspective')).toContainText('潮汐猎人');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBe(0);
  await done();
});

test('back from a sequence restores the exact personal clip even inside its five-second range',async({page})=>{
  const done=readOnly(page);
  await page.goto(tide+'&t=2720.3&event=log%3Adeath%3A110&read_as=tidehunter');
  const frame=page.locator('.cc-answers[data-frame]');
  await frame.locator('[data-defense=ghost]').click();
  await frame.locator('.cc-order summary').click();
  await frame.locator('[data-step="log:cast:2071"]').click();
  await expect(transport(page)).toHaveValue('2718.5');
  await page.locator('.cc-stepper button').last().click();
  await expect(page.locator('.rd-chapter h1')).toContainText('震撼大地');
  await page.locator('.rd-chapter .rd-back').first().click();
  await expect(transport(page)).toHaveValue('2720.3');
  await expect(frame).toBeVisible();
  await expect(page.locator('.cc-stepper')).toHaveCount(0);
  await expect(page.locator('.rd-chapter h1')).toContainText('熊战士击杀潮汐猎人');
  await done();
});

test('the logged Ursa item comparison works without a written review or a model request',async({page})=>{
  const done=readOnly(page);
  await page.route('**/api/agent/9091400302/review?*',route=>route.fulfill({json:{status:'none'}}));
  await page.goto(tide.replace('lang=zh','lang=ru'));
  await expect(page.locator('.tb-seat')).toHaveCount(10);
  const counters=page.locator('.cc-answers');
  await expect(counters.locator('[data-defense]')).toHaveCount(3);
  await expect(page.locator('.tb-cue h1')).toHaveCount(0);
  await counters.locator('[data-defense=ghost]').click();
  await counters.locator('.cc-cd [data-proof="log:death:110"]').click();
  await expect(transport(page)).toHaveValue('2720.3');
  await expect(page.locator('.rd-depth canvas')).toBeVisible();
  await expect(page.locator('.cc-prices')).toHaveCount(0);
  const frame=page.locator('.cc-answers[data-frame]');
  await frame.locator('[data-defense="ghost"]').click();
  await expect(frame.locator('.cc-cd')).toContainText('45:00.1');
  await frame.locator('.cc-order summary').click();
  await expect(frame.locator('.cc-order select')).toHaveCount(0);
  await frame.locator('[data-step="log:item_use:1606"]').click();
  await expect(transport(page)).toHaveValue('2719.2');
  await expect(page.locator('.cc-stepper')).toContainText('6/9');
  await expect(page.locator('.cc-answers')).toHaveCount(0);
  await done();
});

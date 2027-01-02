import {expect,test,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

function posts(page:Page) {
  const writes:string[]=[];
  page.on('request',r=>{
    if (r.method()==='POST' && r.url().includes('/api/agent/')) writes.push(new URL(r.url()).pathname);
  });
  return writes;
}

test('a submitted match number alone prepares a missing replay once, opens the desk and requests one review',async({page,request})=>{
  let id='';
  for(let i=0; i<20 && !id; i++) {
    const candidate=String(9100904100+(test.info().project.name==='mobile-390'?450:0)+Math.floor(Math.random()*450));
    const before=await (await request.get('/api/agent/'+candidate,{headers:{'X-Dota2ai-Internal':'1'}})).json();
    if (!before.trace && before.parse?.status==='none') id=candidate;
  }
  expect(id).toBeTruthy();
  const writes=posts(page);
  await page.goto('/?internal=1&lang=zh');
  const field=page.locator('.hp-top input').first();
  await field.fill(id);
  await field.press('Enter');
  await expect(page.locator('.rd-perspective small')).toHaveText('复盘视角',{timeout:30000});
  await expect.poll(()=>writes,{timeout:15000}).toEqual(['/api/agent/'+id+'/prepare','/api/agent/'+id+'/review']);
  await expect(page.locator('.rd-desk .rd-cameras')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.ag-pick-team')).toHaveCount(2);
  expect(writes).toHaveLength(2);
});

test('submitting a bare ID and playing story[1] keeps a single explanation and the actual video on screen',async({page})=>{
  const writes=posts(page);
  const story=[
    {title:'先抓剧毒',detail:'兽王先手。',clock:'13:22',evidence:[{clock:'13:22',refs:['log:cast:480'],fact:'兽王吼剧毒。'}]},
    {title:'谁能保天怒？',detail:'幻刺跳了天怒。',clock:'30:32',evidence:[{clock:'30:32',refs:['log:cast:1253'],fact:'幻刺跳天怒。'}]},
  ];
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'留人保天怒。',story,
    watch:[{ref:'log:cast:1253',ally:'skywrath_mage',enemy:'phantom_assassin'}],findings:[],highlights:[],blind_spots:[]};
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.goto('/?internal=1&lang=zh');
  const field=page.locator('.hp-top input').first();
  await field.fill('9100904020');
  await field.press('Enter');
  const desk=page.locator('.rd-desk'),movie=desk.locator('.rd-client-clip video');
  await expect(desk.locator('.rd-opening')).toContainText(story[1].title);
  const watch=desk.locator('.rd-reading .rd-primary');
  // A reader can reach the play button at the bottom of the viewport.
  // Centering it automatically can mask a scroll past the video when the report collapses.
  if (test.info().project.name==='desktop-1280') {
    await watch.evaluate(el=>el.scrollIntoView({block:'end',behavior:'instant'}));
  }
  await watch.click();
  await expect.poll(()=>movie.evaluate(v=>{
    const video=v as HTMLVideoElement;
    return video.paused || video.seeking ? 0 : video.currentTime;
  })).toBeGreaterThan(1);
  await expect(desk.locator('.rd-chapter')).toHaveCount(1);
  await expect(desk.locator('.rd-chapter h1')).toHaveText(story[1].title);
  await expect(desk.locator('.rd-reading .ag-chat')).toHaveCount(1);
  await expect(movie).toBeInViewport({ratio:.6});
  expect(writes).toEqual([]);
});

test('an annotated client recording keeps both player cameras on one second without a review request',async({page})=>{
  const writes=posts(page);
  await page.goto('/?lang=zh&internal=1');
  const filmResponse=page.waitForResponse(r=>r.url().includes('/film/') && r.status()===206);
  await page.locator('.hp-study').click();
  const movie=page.locator('.rd-client-clip video');
  const match=await filmResponse;
  expect(match.headers()['content-type']).toContain('video/mp4');
  const position=()=>movie.evaluate(v=>(v as HTMLVideoElement).currentTime);
  await expect(page.locator('.rd-cameras button[aria-pressed=true]')).toHaveText('幻刺');
  await expect.poll(position).toBeCloseTo(13.9,1);
  await expect(page.locator('.rd-chapter')).toContainText('先跳天怒');
  const before=await movie.getAttribute('src');
  await page.locator('.rd-cameras button').first().click();
  await expect(movie).not.toHaveAttribute('src',before!);
  await expect.poll(position).toBeCloseTo(13.9,1);
  await expect(page.locator('.rd-chapter')).toContainText('斯温跟上');
  await expect(page.locator('.rd-transport input[type=range]')).toHaveValue('1832.9');
  await expect(page.locator('.rd-plays button')).toHaveCount(6);
  await expect(page.locator('.rd-plays button[aria-current]')).toContainText('30:32');
  const results=await new AxeBuilder({page}).include('.rd-cameras').include('.rd-programme').withTags(['wcag2a','wcag2aa']).analyze();
  expect(results.violations.map(v=>v.id)).toEqual([]);
  await page.locator('.rd-plays button').last().click();
  await expect(page.locator('.rd-cameras button')).toHaveCount(1);
  await expect(page.locator('.rd-chapter')).toContainText('41:56.3');
  await expect.poll(position).toBeGreaterThan(.1);
  expect(writes).toEqual([]);
});

test('an unrecorded second or unsupported camera stays on the map, and the selected opponent has their own timeline',async({page})=>{
  const writes=posts(page);
  const movies:string[]=[];
  page.on('request',r=>{if (r.url().includes('/film/')) movies.push(r.url());});
  await page.goto('/r/9100904020?internal=1&lang=zh&hero=beastmaster&t=1832.9&film=axe');
  await expect(page.locator('.rd-desk')).toHaveAttribute('data-mode','map');
  await page.locator('.rd-tools button').first().click();
  await page.locator('.rd-lineup').getByRole('button',{name:'幻影刺客',exact:true}).click();
  const seat=page.locator('.rd-unit-view');
  await expect(seat.locator('header b')).toContainText('幻影刺客');
  await seat.locator('.rd-moments [role=group] button').filter({hasText:'击杀'}).click();
  const kill=seat.locator('.rd-moments-list button').filter({hasText:'30:33.7'});
  await expect(kill).toContainText('天怒');
  await kill.click();
  await expect(page.locator('.rd-transport')).toHaveAttribute('data-window','true');
  await page.goto('/r/9100904020?lang=zh&hero=sven&t=3&film=beastmaster');
  await expect(page.locator('.rd-desk')).toHaveAttribute('data-mode','map');
  expect(movies).toEqual([]);
  expect(writes).toEqual([]);
});

test('a failed movie cannot leave a stale frame or an advancing playhead',async({page})=>{
  const writes=posts(page);
  await page.route('**/film/*.mp4',r=>r.fulfill({status:404,body:'missing'}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&t=1832.9&film=phantom_assassin&lang=zh');
  await expect(page.locator('.rd-note')).toContainText('实机片段不可用');
  await expect(page.locator('.rd-desk')).toHaveAttribute('data-mode','map');
  await expect(page.locator('video')).toHaveCount(0);
  await expect(page.locator('.rd-transport input[type=range]')).toHaveValue('1832.9');
  await page.unroute('**/film/*.mp4');
  await page.locator('.rd-plays button').last().click();
  await expect(page.locator('.rd-desk')).toHaveAttribute('data-mode','video');
  await expect(page.locator('.rd-note')).not.toContainText('实机片段不可用');
  expect(writes).toEqual([]);
});

test('pasting a shared recording keeps its camera and never buys a review',async({page})=>{
  const writes=posts(page);
  await page.goto('/?internal=1&lang=zh');
  const entry=page.locator('.hp-top input').first();
  await entry.fill('https://dota2.ai/r/9100904020?hero=beastmaster&t=1832.9&film=phantom_assassin&model=no');
  await entry.press('Enter');
  await expect(page.locator('.rd-cameras [aria-pressed=true]')).toHaveText('幻刺');
  await expect(page.locator('.rd-transport input[type=range]')).toHaveValue('1832.9');
  expect(new URL(page.url()).searchParams.has('model')).toBe(false);
  expect(writes).toEqual([]);
});

test('Sven’s item, sampled silence and ultimate remain distinct on the shared clock',async({page})=>{
  const writes=posts(page);
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&t=1321.1&lang=zh');
  await page.locator('.rd-tools button').first().click();
  await page.locator('.rd-lineup').getByRole('button',{name:'斯温',exact:true}).click();
  const record=page.locator('.rd-unit-view .rd-moments');
  await expect(record.locator('[role=group] button[aria-pressed=true]')).toContainText('这一波');
  await expect(record.locator('.rd-states')).toContainText('沉默 22:00.3–22:06.1');
  await expect(record.locator('.rd-moments-list button').filter({hasText:'22:00.1'})).toContainText('疯狂面具');
  await expect(record.locator('.rd-moments-list button').filter({hasText:'22:06.4'})).toContainText('神之力量');
  expect(writes).toEqual([]);
});

test('the coach can open on a later two-sided decision, with earlier and unrelated notes still readable',async({page})=>{
  const writes=posts(page);
  const story=[
    {title:'天怒能接吗',detail:'先看剧毒的位置。',clock:'13:22',evidence:[{clock:'13:22',refs:['log:cast:480'],fact:'兽王吼剧毒。'}]},
    {title:'幻刺等的是什么？',detail:'吼和锤都已经交了。',clock:'30:32',evidence:[{clock:'30:32',refs:['log:cast:1253'],fact:'幻刺跳天怒。'}]},
  ];
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'控住一个，留人保天怒。',story,
    watch:[{ref:'log:cast:1253',ally:'skywrath_mage',enemy:'phantom_assassin'},{ref:'log:cast:480',ally:'beastmaster',enemy:'venomancer'}],
    findings:[],highlights:[{...story[0],title:'中期配合',detail:'抓到落单的剧毒。'}],blind_spots:[]};
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  await expect(page.locator('.rd-opening')).toContainText('幻刺等的是什么');
  await expect(page.locator('.rd-opening')).not.toContainText('落单的剧毒');
  await expect(page.locator('.rd-desk')).toContainText('落单的剧毒');
  await expect(page.locator('.rd-plays button').first()).toContainText('30:32');
  await expect(page.locator('.rd-transport input[type=range]')).toHaveValue('1832.9');
  await page.locator('.rd-plays button').nth(1).click();
  await expect(page.locator('.rd-desk')).toHaveAttribute('data-mode','map');
  await expect(page.locator('.rd-pair button')).toHaveCount(2);
  await expect(page.locator('.rd-pair')).toContainText('剧毒');
  await page.locator('.rd-pair button').last().click();
  await expect(page.locator('.rd-pair button').last()).toHaveAttribute('aria-pressed','true');
  expect(writes).toEqual([]);
});

test('a known free pause opens the edited lesson without a failed start and respects a shared instant',async({page})=>{
  const writes=posts(page), opted:Array<[string,string|undefined]>=[];
  await page.route('**/api/agent/9100904020/review?*',r=>{
    const header=r.request().headers()['x-dota2ai-free-preview'];
    opted.push([new URL(r.request().url()).searchParams.get('hero')!,header]);
    return r.fulfill({json:header==='1'
      ? {status:'unavailable',reason:'model_out_of_credit',retry_in_sec:200} : {status:'none'}});
  });
  const sample=page.waitForResponse(r=>r.url().includes('/api/agent/9100904020/review?'));
  await page.goto('/?internal=1&lang=zh');
  await sample;
  // Home only reads the showcase quote. The actual desk opts in once for
  // each of the three entries, without turning a pause into a paid retry.
  expect(opted.splice(0)).toEqual([['beastmaster',undefined]]);
  const input=page.locator('.hp-top input').first();
  await input.fill('9100904020');
  await input.press('Enter');
  const desk=page.locator('.rd-desk');
  const slider=desk.getByRole('slider',{name:'比赛时间'});
  await expect(desk.locator('.rd-chapter h1')).toHaveText('幻刺为什么先跳天怒？');
  await expect(desk.getByRole('alert')).toContainText('网站的模型额度暂时不足');
  await expect(slider).toHaveValue('1832.9');
  await expect(desk.locator('.rd-cameras button[aria-pressed=true]')).toContainText('兽王');
  await expect(desk.locator('video')).toHaveJSProperty('paused',true);
  await page.goto('/r/9100904020?internal=1&lang=zh&hero=sven');
  await expect(slider).toHaveValue('1647.4');
  await expect(desk.locator('.rd-cameras button[aria-pressed=true]')).toContainText('斯温');
  await page.goto('/r/9100904020?internal=1&lang=zh&hero=sven&t=1321.1');
  await expect(desk.locator('.rd-moments')).toBeVisible();
  await expect(slider).toHaveValue('1321.1');
  await expect(desk.locator('video')).toHaveCount(0);
  expect(opted).toEqual([['beastmaster','1'],['sven','1'],['sven','1']]);
  expect(writes).toEqual([]);
});

test('the free fight list plays through all original deaths and still allows a single cast',async({page})=>{
  const writes=posts(page);
  await page.route('**/api/agent/9100904020/review?*',r=>
    r.fulfill({json:{status:'unavailable',reason:'model_out_of_credit',retry_in_sec:200}}));
  await page.route('**/api/agent/9100904020/playback?*',async r=>{
    const res=await r.fetch();
    // A parsed match can have no approved films. Keep the original log.
    const {films,...board}=await res.json();
    expect(films.length).toBe(6);
    await r.fulfill({json:board});
  });
  await page.goto('/r/9100904020?internal=1&lang=zh&hero=beastmaster');
  const desk=page.locator('.rd-desk');
  const index=desk.getByRole('region',{name:'录像事件'});
  const slider=desk.getByRole('slider',{name:'比赛时间'});
  await expect(index.getByRole('button',{name:'交战 16',exact:true})).toHaveAttribute('aria-pressed','true');
  const recover=index.locator('.rd-moments-list button').filter({hasText:'30:11'});
  await expect(recover.locator('.rd-victims span')).toHaveText(['死灵法','剧毒','斧王','天怒','斯温','尸王','兽王','小仙女']);
  await recover.click();
  await expect(slider).toHaveAttribute('min','1811');
  await expect(slider).toHaveAttribute('max','1851.2');
  await desk.getByRole('button',{name:'暂停这波'}).click();
  await expect(slider).toHaveAttribute('max','1851.2');
  await index.getByRole('button',{name:'大招 10',exact:true}).click();
  await index.locator('.rd-moments-list button').filter({hasText:'30:25.6'}).click();
  await expect(slider).toHaveAttribute('min','1820.6');
  await expect(slider).toHaveAttribute('max','1830.6');
  expect(writes).toEqual([]);
});

test('role notes keep the chosen camera and reviewed hero until an exact play is selected',async({page})=>{
  const writes=posts(page);
  await page.goto('/r/9100904020?hero=beastmaster&t=1832.9&film=phantom_assassin&lang=zh&internal=1');
  const desk=page.locator('.rd-desk'), roles=desk.locator('.rd-roles'), chapter=desk.locator('.rd-chapter');
  const clock=desk.getByRole('slider',{name:'比赛时间'}), camera=desk.locator('.rd-cameras button[aria-pressed=true]');
  const seat=(name:string)=>roles.getByRole('button',{name:'打法 · '+name,exact:true}).click();
  const play=(when:string)=>roles.locator('article button').filter({hasText:when}).click();
  await expect(roles.locator('.rd-cast button')).toHaveCount(10);
  await seat('斯温');
  await expect(clock).toHaveValue('1832.9');
  await expect(camera).toHaveText('幻刺');
  await expect(roles.locator('article')).toContainText('第一刀');
  await play('22:00.1');
  await expect(clock).toHaveValue('1320.1');
  await expect(desk).toHaveAttribute('data-mode','map');
  await expect(chapter).toContainText('先开疯脸');
  await expect(chapter).toContainText('斯温 · 编辑讲解');
  await expect(chapter.locator('h1')).toHaveText('斯温为什么开不出大？');
  await expect(desk.locator('.rd-perspective')).toContainText('兽王');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined}));
  await desk.getByRole('button',{name:'复制这一刻的链接'}).click();
  const url=new URL(await desk.locator('input.rd-share').inputValue());
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    hero:'beastmaster',t:'1320.1',read_as:'sven',event:'log:item_use:518',
  });
  await page.goto(url.href);
  await expect(chapter.locator('h1')).toHaveText('斯温为什么开不出大？');
  await expect(roles.locator('.rd-cast [aria-pressed=true]')).toHaveText('斯温');
  await play('27:27.4');
  await expect(clock).toHaveValue('1647.4');
  await expect(camera).toHaveText('斯温');
  await expect(desk.locator('video')).toHaveJSProperty('paused',true);
  await expect(chapter).toContainText('我落地还够不着，别等我补伤害');
  await seat('天怒法师');
  await play('30:32.9');
  await expect(clock).toHaveValue('1832.9');
  await expect(desk).toHaveAttribute('data-mode','map');
  await expect(chapter).toContainText('往小仙女靠');
  await seat('幻影刺客');
  await play('30:32.9');
  await expect(clock).toHaveValue('1832.9');
  await expect(camera).toHaveText('幻刺');
  await expect(chapter).toContainText('五杀');
  await expect(chapter).not.toContainText('往小仙女靠');
  await desk.locator('.rd-cameras button').first().click();
  await expect(chapter).toContainText('天怒往我这靠');
  await expect(chapter).not.toContainText('五杀');
  await expect(clock).toHaveValue('1832.9');
  expect(writes).toEqual([]);
});

test('a published reading is read-only on paste and needs a matching seat, second and event',async({page})=>{
  const writes=posts(page);
  const link='https://dota2.ai/r/9100904020?hero=beastmaster&t=1832.9&event=log%3Acast%3A1253&read_as=skywrath_mage';
  await page.goto('/?lang=zh&internal=1');
  const field=page.locator('.hp-top input').first();
  await field.fill(link);
  await field.press('Enter');
  const desk=page.locator('.rd-desk');
  await expect(desk.locator('.rd-chapter')).toContainText('往小仙女靠');
  await expect(desk.locator('.rd-roles article h3')).toHaveText('天怒法师');
  await expect(desk.locator('video')).toHaveCount(0);
  const replay=new URL(page.url());
  replay.searchParams.set('t','1832.2');
  replay.searchParams.set('event','log:cast:1251');
  await page.goto(replay.href);
  await expect(desk.getByRole('slider',{name:'比赛时间'})).toHaveValue('1832.2');
  await expect(desk.locator('.rd-chapter')).not.toContainText('往小仙女靠');
  await expect(desk.locator('.rd-roles article h3')).toHaveText('兽王');
  expect(writes).toEqual([]);
});

test('a review without an edited guide follows the coach’s opponent to the exact verified play',async({page})=>{
  const writes=posts(page);
  await page.route('**/api/agent/9100904020/playback?*',async route=>{
    const live=await (await route.fetch()).json();
    const {editedRoles,films,...plain}=live;
    expect(editedRoles.length).toBe(10);
    expect(films.length).toBe(6);
    await route.fulfill({json:plain});
  });
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'吼了死灵，谁保天怒？',
    story:[{title:'切天怒的时机',detail:'看第一轮控制。',clock:'30:32',evidence:[
      {clock:'30:32',refs:['log:cast:1253'],fact:'幻刺跳天怒。'}]}],
    watch:[{ref:'log:cast:1253',ally:'skywrath_mage',enemy:'phantom_assassin'}],
    draft_blueprint:{my_team_roles:[{hero:'skywrath_mage',job:'留在队友身边。'}],
      enemy_roles:[{hero:'phantom_assassin',job:'等对面交完控制。'}]},
    findings:[],highlights:[],blind_spots:[]};
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  const roles=page.locator('.rd-roles');
  await expect(roles.locator('.rd-cast button')).toHaveCount(2);
  await roles.getByRole('button',{name:'打法 · 幻影刺客'}).click();
  await expect(roles.locator('article p')).toHaveText('等对面交完控制。');
  await expect(roles.locator('article')).toContainText('教练分析');
  await roles.locator('article button').filter({hasText:'切天怒的时机'}).click();
  await expect(page.locator('.rd-transport input[type=range]')).toHaveValue('1832.9');
  await expect(page.locator('.rd-pair button[aria-pressed=true]')).toContainText('幻刺');
  expect(writes).toEqual([]);
});

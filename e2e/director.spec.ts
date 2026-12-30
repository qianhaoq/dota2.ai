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

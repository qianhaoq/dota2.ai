import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.beforeEach(async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
});

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}
async function accessible(page: Page, scope: string) {
  const results = await new AxeBuilder({ page }).include(scope).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations.map(rule => [rule.id, rule.nodes.map(node => node.target)])).toEqual([]);
}

for (const lang of ['en', 'zh', 'ru', 'es']) {
  test(`replay state keeps all four controls separate from level and HP (${lang})`, async ({page}) => {
    // Pin the opening sentence only. The server still reads the ten heroes from the replay.
    const evidence = [{clock:'30:25', refs:['state:beastmaster:1825'], fact:'30:25'}];
    const review = {match_id:9100904020, hero:'beastmaster', lang, verdict:'30:25',
      story:[{title:'30:25', detail:'30:25', evidence}], findings:[], highlights:[], blind_spots:[]};
    await page.route('**/api/agent/9100904020/review?*', route => route.fulfill({json:{status:'ready', review}}));
    await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang='+lang);
    const layouts = test.info().project.name === 'mobile-390'
      ? [[320, 568], [375, 667], [390, 844]] : [[768, 1024], [1280, 800]];
    const open = page.locator('.rd-inline-log');
    for (const theme of ['light', 'dark'] as const) {
      if (theme === 'dark') {
        await page.locator('.cx-theme-btn').click();
        await expect(page.locator('.cx')).toHaveAttribute('data-theme', 'dark');
      }
      await open.click();
      const scroll = page.locator('.rd-record .ag-lane-scroll');
      const row = scroll.getByRole('row').filter({hasText: lang === 'zh' ? '瘟疫法师' : 'Necrophos'});
      const cells = row.getByRole('cell');
      await expect(cells.nth(1)).toHaveText('18');
      await expect(cells.nth(2)).toHaveText('78%');
      await expect(cells.first().locator('.ag-chip')).toHaveCount(4);
      await page.evaluate(() => document.fonts.ready);
      const checkRow = async (edge: 'start' | 'end', width: number) => {
        const bounds = await row.evaluate(tr => {
          const textRect = (el: Element) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getBoundingClientRect();
          };
          const [heroEl, activityEl, levelEl, hpEl, ultimateEl] = Array.from(tr.children);
          const [hero, activity, level, hp, ultimate] = [heroEl, activityEl, levelEl, hpEl, ultimateEl].map(el => el.getBoundingClientRect());
          const chips = Array.from(tr.querySelectorAll('.ag-chip'), el => el.getBoundingClientRect());
          const levelText = textRect(levelEl);
          const hpText = textRect(hpEl);
          const scrollBox = tr.closest('.ag-lane-scroll')!.getBoundingClientRect();
          const heroBg = getComputedStyle(heroEl).backgroundColor;
          return {
            beyond: Math.max(...chips.map(box => box.right)) - Math.min(activity.right, level.left),
            heroOffset: hero.left - scrollBox.left,
            heroBg,
            overlap: Math.max(level.right - hp.left, hp.right - ultimate.left),
            levelClearOfHero: levelText.left - hero.right,
            hpClearOfHero: hpText.left - hero.right,
            hpGapFromLevel: hpText.left - levelText.right,
            levelRightInScroll: scrollBox.right - levelText.right,
            hpRightInScroll: scrollBox.right - hpText.right,
          };
        });
        const ctx = `${lang}/${theme}/${width}px/${edge}`;
        expect(bounds.beyond, `${ctx} chip right beyond activity`).toBeLessThanOrEqual(1);
        expect(Math.abs(bounds.heroOffset), `${ctx} sticky hero offset`).toBeLessThanOrEqual(1);
        expect(bounds.heroBg, `${ctx} sticky hero background opaque`).not.toBe('rgba(0, 0, 0, 0)');
        expect(bounds.overlap, `${ctx} cell overlap`).toBeLessThanOrEqual(1);
        expect(bounds.levelClearOfHero, `${ctx} "18" clipped by sticky hero`).toBeGreaterThanOrEqual(0);
        expect(bounds.hpClearOfHero, `${ctx} "78%" clipped by sticky hero`).toBeGreaterThanOrEqual(0);
        expect(bounds.hpGapFromLevel, `${ctx} gap between "18" and "78%"`).toBeGreaterThanOrEqual(2);
        if (edge === 'end') {
          expect(bounds.levelRightInScroll, `${ctx} "18" right edge in scroll`).toBeGreaterThanOrEqual(-1);
          expect(bounds.hpRightInScroll, `${ctx} "78%" right edge in scroll`).toBeGreaterThanOrEqual(-1);
        }
      };
      for (const [width, height] of layouts) {
        await page.setViewportSize({width, height});
        await scroll.evaluate(el => { el.scrollLeft = 0; });
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        await checkRow('start', width);
        await scroll.focus();
        if (await scroll.evaluate(el => el.scrollWidth > el.clientWidth)) {
          await scroll.press('ArrowRight');
          await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
          await scroll.evaluate(el => { el.scrollLeft = el.scrollWidth; });
          await checkRow('end', width);
          if (process.env.UI_SHOT_DIR && lang === 'ru' && width === 320) {
            await row.scrollIntoViewIfNeeded();
            await page.screenshot({ path: `${process.env.UI_SHOT_DIR}/ui01-ru-320-${theme}-end.png` });
          }
        } else {
          await checkRow('end', width);
        }
        await fits(page);
      }
      await page.keyboard.press('Escape');
      await expect(open).toBeFocused();
    }
  });
}

test('a cited second opens its own map and coaching context, then a pinned cue returns home', async ({ page }) => {
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&view=report');
  const start = page.getByRole('button', { name: '开始复盘' });
  const time = page.getByRole('button', { name: '回看 27:27', exact: true });
  await expect(start.or(time).first()).toBeVisible();
  if (await start.isVisible()) await start.click();
  await expect(time).toBeVisible({ timeout: 30_000 });
  const stage = page.locator('.ri-stage');
  await expect(stage).toBeHidden();
  await time.click();
  await expect(stage.getByRole('img', { name: '27:15 到 27:33 的站位' })).toBeVisible();
  await expect(stage.locator('.ri-notes')).toContainText('黑皇杖');
  await expect(page.locator('.ag-chat-fab')).toBeHidden();
  await fits(page);
  await accessible(page, '.ri-bar');
  await stage.locator('.ri-notes').getByRole('button', { name: '追问', exact: true }).first().click();
  const chat = page.getByRole('complementary', { name: '问教练' });
  await expect(chat).toBeVisible();
  await expect(chat.locator('form')).toContainText('27:27');
  await chat.locator('.ag-chat-collapse').click();
  await stage.getByRole('button', { name: '收起回放' }).press('Escape');
  await expect(time).toBeFocused();
  await expect(stage).toBeHidden();
  await expect(page.getByRole('button', {name:/下局怎么练|锁定下局军令/})).toHaveCount(0);
  await time.click();
  await page.getByRole('button', { name: '收藏 27:27 到首页', exact: true }).click();
  await expect(page.getByRole('button',{name:'取消收藏 27:27'})).toHaveAttribute('aria-pressed','true');
  await page.locator('header .cx-brand').click();
  await expect(page.locator('.hp-history a').first()).toHaveAttribute('href', '/r/9100904020?hero=beastmaster&lang=zh');
  await page.reload();
  const reminder = page.locator('.hp-pins');
  await expect(reminder).toContainText('9100904020');
  await expect(reminder).toContainText('27:27');
  await expect(reminder).toContainText('黑皇杖');
  // At 27:27.0 the last action is PA's dagger. The Roar shares its tenth
  // with Sven's item and a stun, so both the time and event are required.
  await expect(reminder.locator('a')).toHaveAttribute('href',
    '/r/9100904020?hero=beastmaster&lang=zh&t=1647.4&event=log%3Acast%3A1081');
  await reminder.locator('a').click();
  const replay = page.locator('.rd-desk:has(.rd-scene)');
  await expect(replay.getByRole('slider', { name: '比赛时间' })).toHaveValue('1647.4');
  await expect(replay.locator('.rd-events summary')).toContainText('兽王 原始咆哮 → 幻影刺客');
  await page.locator('header .cx-brand').click();
  await reminder.getByRole('button', { name: '移除收藏' }).click();
  await expect(reminder).toHaveCount(0);
  await expect(page.locator('.hp-history a').first()).toBeVisible();
  await fits(page);
});

test('keyboard navigation reaches secondary routes, returns on Escape and skips the menu', async ({ page }, info) => {
  await page.goto('/?internal=1&lang=en');
  const menu = page.getByRole('navigation', { name: 'Primary navigation' });
  const toggle = menu.getByRole('button', { name: info.project.name.startsWith('mobile') ? 'Primary navigation' : 'More' });
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await page.keyboard.press('Tab');
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await toggle.press('Enter');
  await expect(menu.locator('a[href^="/developers"]')).toBeVisible();
  await menu.locator('a[href^="/developers"]').press('Escape');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await menu.locator('a[href^="/developers"]').click();
  await expect(page).toHaveURL(/\/developers\?lang=en/);
  await expect(page.locator('header.ink-mast img')).toHaveJSProperty('complete', true);
  await fits(page);
  await accessible(page, '.cx-main');
});

test('the guide index moves both focus and the section above the fold', async ({ page }) => {
  await page.goto('/pve?internal=1&lang=zh');
  const bar = page.getByRole('navigation', { name: '攻略目录' });
  for (const name of ['首领', '出装', '加点', '开局']) {
    const jump = bar.getByRole('button', { name });
    await jump.click();
    const target = page.locator(`[id="${await jump.getAttribute('aria-controls')}"]`);
    await expect(target).toBeFocused();
    await expect(target.locator('h3').first()).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => {
      const top = (await target.locator('h3').first().boundingBox())!;
      const strip = (await bar.boundingBox())!;
      return top.y >= strip.y + strip.height - 1;
    }).toBe(true);
  }
  await fits(page);
});


test('the local preview scrubs by second and the keyboard moves between actual frames', async ({ page }) => {
  await page.goto('/?internal=1&lang=zh');
  const demo = page.locator('.st-demo');
  const slider = demo.getByRole('slider', { name: '回放时间' });
  const second = demo.getByRole('tab', { name: /27:28/ });
  await expect(slider).toHaveAttribute('aria-valuetext', '27:24');
  await demo.getByRole('tab', { name: /27:24/ }).press('ArrowRight');
  await expect(second).toBeFocused();
  await expect(demo.getByRole('tabpanel')).toContainText('27:27.4');
  await expect(demo.locator('.is-enemy:has(.st-demo-bkb) .st-demo-cc').first()).toBeVisible();
  await second.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', '27:39');
  await expect(demo.locator('.is-dead.is-enemy')).toHaveCount(1);
  await slider.press('ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuetext', '27:38');
  await expect(demo.locator('.is-dead.is-enemy')).toHaveCount(0);
  await demo.getByRole('button', { name: '播放演示' }).click();
  await expect(slider).toHaveAttribute('aria-valuetext', '27:39');
  await expect(demo.getByRole('button', { name: '播放演示' })).toHaveAttribute('aria-pressed', 'false');
  await fits(page);
  await accessible(page, '.st-demo');
});

test('both teams can be chosen without scrolling at the two supported match sizes', async ({ page }) => {
  await page.goto('/r/9100904020?lang=zh&internal=1');
  const teams = page.locator('.ag-pick-team');
  await expect(teams).toHaveCount(2);
  for (const side of await teams.all()) {
    const heroes = side.getByRole('button');
    await expect(heroes).toHaveCount(5);
    await expect(heroes.first()).toBeInViewport({ ratio: 1 });
    await expect(heroes.last()).toBeInViewport({ ratio: 1 });
  }
  await fits(page);
});

test('a shared fractional frame is passive, inspectable in 2D and 3D, and stays put through the report', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/api/agent/')) writes.push(req.url());
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.4');
  const desk = page.locator('.rd-desk');
  const clock = desk.getByRole('slider', { name: '比赛时间' });
  const button = (name: string) => desk.getByRole('button', { name, exact: true });
  await expect(clock).toHaveValue('1647.4');
  await expect(desk.locator('.rd-clock')).toHaveText('27:27.4');
  await button('跳到指定时间 · 27:27.4').click();
  const editor = desk.getByRole('textbox', {name:'跳到指定时间'});
  await editor.fill('27:70');
  await editor.press('Enter');
  await expect(editor).toHaveAttribute('aria-invalid','true');
  await expect(clock).toHaveValue('1647.4');
  await editor.press('Escape');
  await expect(button('跳到指定时间 · 27:27.4')).toBeFocused();
  await desk.locator('.rd-clock').click();
  await editor.fill('3032,9');
  await editor.press('Enter');
  await expect(clock).toHaveValue('1832.9');
  await desk.locator('.rd-clock').click();
  await editor.fill('27:27.4');
  await editor.press('Enter');
  await expect(clock).toHaveValue('1647.4');
  await button('幻影刺客 · 对方').click();
  const unit = desk.locator('.rd-unit-view');
  await expect(unit).toContainText('27:27.4 · 眩晕');
  await expect(unit).toContainText('血量、魔量采样 · 27:27');
  await expect(unit).toContainText('距兽王 812');
  await expect(unit).toContainText('19 级');
  await expect(unit).toContainText('1980 / 1980 HP · 100%');
  const panel=await unit.boundingBox(), map=await desk.locator('.rd-map').boundingBox();
  expect(panel && map && (panel.x+panel.width<=map.x+1 || panel.y+panel.height<=map.y+1)).toBe(true);
  await expect(desk.getByRole('textbox')).toHaveAttribute('placeholder','问幻刺这一波 · 27:27.4');
  await expect(unit).not.toContainText('Lamp Use');
  await clock.press('ArrowLeft');
  await expect(unit).toContainText('27:27.3 · 减益免疫');
  await clock.press('ArrowRight');
  await expect(clock).toHaveValue('1647.4');
  await page.keyboard.press('Escape');
  await expect(unit).toBeHidden();
  await desk.getByRole('combobox', { name: '播放倍速' }).selectOption('0.5');
  await button('3D 重建').click();
  await expect(desk.locator('.rd-space canvas')).toBeVisible();
  await expect(desk.locator('.rd-tags button[aria-pressed=true]')).toContainText('幻影刺客');
  await desk.locator('.rd-space').press('ArrowRight');
  await expect(clock).toHaveValue('1647.4');
  await button('战术地图').click();
  await expect(button('幻影刺客 · 对方')).toHaveAttribute('aria-pressed','true');
  await expect(desk.getByRole('combobox', { name: '播放倍速' })).toHaveValue('0.5');
  await accessible(page, '.rd-desk');
  await fits(page);
  expect(writes).toEqual([]);
  // The fixture cache can be empty when running this test in isolation.
  const start = button('开始复盘');
  const report = button('查看整局分析与证据');
  await expect(start.or(report).first()).toBeVisible();
  if (await start.isVisible()) await start.click();
  await report.click();
  await expect(page).toHaveURL(/view=report/);
  await page.locator('.pz-poster').first().getByRole('button', { name:'战术地图', exact:true }).click();
  await expect(clock).toHaveValue('1647.4');
  await expect(button('播放录像')).toBeVisible();
});

test('a distant cast frames both heroes and a same-second change selects the other pair',async({page})=>{
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=761.4');
  const desk=page.locator('.rd-desk:has(.rd-scene)');
  const depth=desk.getByRole('button',{name:'3D 重建',exact:true});
  await depth.click();
  const from=desk.locator('.rd-tags button:not([hidden])[data-link=from]');
  const to=desk.locator('.rd-tags button:not([hidden])[data-link=to]');
  await expect(from).toHaveAttribute('title','斯温');
  await expect(to).toHaveAttribute('title','斧王');
  await expect(from).toBeInViewport();
  await expect(to).toBeInViewport();
  await desk.locator('.rd-clock').click();
  await desk.locator('.rd-clock-edit input').fill('21:58.7');
  await desk.locator('.rd-clock-edit input').press('Enter');
  await expect(from).toHaveAttribute('title','幻影刺客');
  await expect(to).toHaveAttribute('title','天怒法师');
  await desk.locator('.rd-event-details summary').click();
  await desk.locator('.rd-event-list button').filter({hasText:'21:58.7'}).nth(1).click();
  await expect(from).toHaveAttribute('title','天怒法师');
  await expect(to).toHaveAttribute('title','斧王');
  const a=await from.boundingBox(),b=await to.boundingBox();
  expect(a&&b&&(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y)).toBe(true);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined}));
  await desk.getByRole('button',{name:'复制这一刻的链接'}).click();
  const shared=new URL(await desk.locator('input.rd-share').inputValue());
  expect(shared.searchParams.get('event')).toBe('log:cast:835');
  expect(shared.searchParams.get('t')).toBe('1318.7');
  await page.goto(shared.href);
  await depth.click();
  await expect(from).toHaveAttribute('title','天怒法师');
  await expect(to).toHaveAttribute('title','斧王');
  await to.click();
  const slot=desk.locator('.rd-local');
  await expect(slot).toBeVisible();
  const requests:string[]=[];
  page.on('request',r=>{if (r.url().includes('forbidden.example')||r.postData()?.includes('private-glb'))requests.push(r.url());});
  const mesh=(external:boolean)=>{
    const shape=new Float32Array([0,0,0,1,0,0,.5,1,0]);
    const meta=JSON.stringify({
      asset:{version:'2.0'},scenes:[{nodes:[0]}],nodes:[{mesh:0}],
      meshes:[{primitives:[{attributes:{POSITION:0}}]}],
      buffers:[{byteLength:shape.byteLength}],bufferViews:[{buffer:0,byteLength:shape.byteLength}],
      accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3'}],
      images:external?[{uri:'https://forbidden.example/private-glb.png'}]:[],
    });
    const bytes=Buffer.from(meta.padEnd(Math.ceil(meta.length/4)*4));
    const size=28+bytes.length+shape.byteLength;
    return {name:'private-glb.glb',mimeType:'model/gltf-binary',buffer:Buffer.concat([
      Buffer.from(new Uint32Array([0x46546c67,2,size,bytes.length,0x4e4f534a]).buffer),bytes,
      Buffer.from(new Uint32Array([shape.byteLength,0x004e4942]).buffer),Buffer.from(shape.buffer),
    ])};
  };
  await slot.locator('input').setInputFiles(mesh(false));
  const reset=slot.getByRole('button',{name:'恢复棋子'});
  await expect(reset).toBeVisible();
  await slot.locator('input').setInputFiles(mesh(true));
  await expect(slot.getByRole('status')).toContainText('无法读取');
  await expect(reset).toBeVisible();
  await desk.locator('.rd-perspectives button').first().click();
  await expect(slot).toBeHidden();
  await depth.click();
  await reset.click();
  await expect(reset).toBeHidden();
  await expect(desk.locator('.rd-clock')).toHaveText('21:58.7');
  await expect(desk.locator('.rd-perspective select')).toHaveValue('beastmaster');
  expect(requests).toEqual([]);
  await fits(page);
});

test('a model change during hero selection leaves a draft and waits for an explicit send',async({page})=>{
  const calls:boolean[]=[];
  await page.route('**/api/agent/9100904020/chat',async route=>{
    calls.push(Boolean(route.request().headers()['x-deepseek-api-key']));
    await route.fulfill({status:429,json:{code:'caller_daily_cap'}});
  });
  await page.goto('/?internal=1&lang=zh');
  const field=page.locator('.hm-ford input');
  const q='最后一波需要谁先手？';
  await field.fill('9100904020 '+q);
  await field.press('Enter');
  const hero=page.getByRole('button',{name:/兽王/}).first();
  await expect(hero).toBeVisible();
  await page.evaluate(()=>localStorage.setItem('dota2ai.byok.deepseek.key.v1',['sk','local','0'.repeat(16),'7890'].join('-')));
  await hero.click();
  const desk=page.locator('.rd-desk');
  await expect(desk.getByRole('textbox')).toHaveValue(q);
  expect(calls).toHaveLength(0);
  await desk.getByRole('button',{name:'提问',exact:true}).click();
  await expect(desk.getByRole('alert')).toContainText('免费提问次数已用完');
  expect(calls).toHaveLength(1);
});

test('a question survives picking the hero once; a delayed answer cannot take the camera away', async ({ page }) => {
  const question = '最后一波来得及吼幻刺吗？';
  const calls: {question:string; hero:string; playhead?:{time:number;focus:string}}[] = [];
  let resume!: ()=>void;
  const hold = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/api/agent/9100904020/chat',async route => {
    calls.push(route.request().postDataJSON());
    if (calls.length === 1) await hold;
    await route.continue();
  });
  await page.goto('/?internal=1&lang=zh');
  const field = page.locator('.hm-ford input');
  await field.fill('9100904020 ' + question);
  await field.press('Enter');
  await expect(page.getByRole('button',{name:/兽王/}).first()).toBeVisible();
  expect(calls).toHaveLength(0);
  await page.getByRole('button',{name:/兽王/}).first().click();
  const desk = page.locator('.rd-desk');
  const clock = desk.getByRole('slider');
  try {
    await expect.poll(()=>calls.length).toBe(1);
    expect(calls[0]).toMatchObject({ hero:'beastmaster', question });
    expect(calls[0].playhead).toBeUndefined();
    await clock.press('Home');
    await clock.press('Shift+ArrowRight');
    await expect(clock).toHaveValue('5');
  } finally { resume(); }
  await expect(desk.locator('.ag-answer')).toBeVisible();
  await expect(clock).toHaveValue('5');
  await desk.getByRole('textbox').fill('这里呢？');
  await desk.getByRole('button',{name:'提问',exact:true}).click();
  await expect(desk.locator('.ag-answer')).toHaveCount(2);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({hero:'beastmaster',question:'这里呢？',playhead:{time:5,focus:'beastmaster'}});
  const recorded = await page.evaluate(()=>JSON.stringify([location.href,history.state,localStorage,sessionStorage]));
  expect(decodeURIComponent(recorded)).not.toContain(question);
  await fits(page);
  await page.reload();
  await expect(desk.getByRole('textbox')).toBeVisible();
  await expect(desk.locator('.ag-answer')).toHaveCount(0);
  expect(calls).toHaveLength(2);
});

test('a coach clock points at the cited play even when the same sentence starts with a later fight', async ({page})=>{
  const evidence=[{clock:'25:25',refs:['fights:beastmaster:9','sieges:beastmaster:7','timeline:1495-1555'],
    fact:'25:05 拆掉二塔，25:25 尸王阵亡。'}];
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'塔拆完就撤。',
    game_plan:{why:'25:04 看斯温的位置。25:05 拆完塔，25:25 尸王阵亡。',evidence:[]},
    story:[{clock:'25:05',title:'拿到二塔',detail:evidence[0].fact,evidence}],findings:[],highlights:[],blind_spots:[]};
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  const desk=page.locator('.rd-desk');
  const time=desk.getByRole('slider',{name:'比赛时间'});
  const clock=(at:string)=>desk.locator('.rd-opening .ag-clock-jump').filter({hasText:at});
  const caption=desk.locator('.rd-events summary');
  await clock('25:05').click();
  await expect(time).toHaveValue('1505.9');
  await expect(caption).toContainText('二塔');
  await expect(desk.locator('.rd-chapter h1')).toHaveText('拿到二塔');
  const chapterClock=(at:string)=>desk.locator('.rd-chapter .cp-prose .ag-clock-jump').filter({hasText:at});
  await chapterClock('25:25').click();
  await expect(time).toHaveValue('1525.5');
  await expect(caption).toContainText('尸王');
  await chapterClock('25:05').click();
  await expect(time).toHaveValue('1505.9');
  await desk.getByRole('button',{name:'核对录像'}).click();
  await desk.locator('.rd-facts button').first().click();
  await expect(time).toHaveValue('1525.5');
  await expect(caption).toContainText('尸王');
  await desk.locator('.rd-kicker .rd-back').last().click();
  await clock('25:04').click();
  await expect(time).toHaveValue('1504');
  await expect(caption.locator('time')).toHaveCount(0);
  await fits(page);
});

test('a targeted ultimate in a fight opens on the cast, with the enemy actions and the first death independently reachable',async({page})=>{
  const writes:string[]=[];
  const evidence=[{clock:'25:25',refs:['fights:beastmaster:9','window:beastmaster:2'],fact:'25:19 你对斧王放了大招。'}];
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'25:19 看这次反手。',
    game_plan:{why:'25:00 你们领先，但25:19你在斯温14,151外先手。',evidence:[]},
    draft_blueprint:{win_condition:'斯温不在场时不要接野外团。'},
    story:[{clock:'25:19',title:'斯温还在下路',detail:'斧王跳进来后，你对他交了吼。斯温距14,151。',evidence}],
    findings:[],highlights:[],blind_spots:[]};
  await page.route(/\/api\/agent\/9100904020\/(chat|review)(\?|$)/,route=>{
    if(route.request().method()!=='GET') writes.push(route.request().method());
    return route.fulfill({json:{status:'ready',review}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  const desk=page.locator('.rd-desk:has(.rd-scene)');
  const clock=desk.getByRole('slider',{name:'比赛时间'});
  const seq=desk.locator('.rd-cast-order');
  await expect(desk.locator('.rd-opening')).not.toContainText('14,151');
  await expect(desk.locator('.ink-now')).not.toContainText('14,151');
  await expect(desk.locator('.rd-opening .rd-support')).toContainText('斯温不在场时不要接野外团。');
  await expect(desk.locator('.rd-opening .rd-proof-line')).toContainText('斯温离你 12,484。');
  await expect(clock).toHaveValue('1519.8');
  await desk.locator('.rd-opening .rd-proof-line .ag-clock-jump').filter({hasText:'25:19'}).click();
  await expect(clock).toHaveValue('1519.8');
  await expect(seq.locator('time')).toHaveText(['25:17.5','25:17.9','25:19.8']);
  await expect(desk.locator('.rd-distances')).toContainText('25:19 斯温离你 12,484。14,151 是 25:10 到交战中心的距离。');
  await expect(seq.locator('button')).toContainText(['斧王 闪烁匕首','斧王 狂战士之吼','兽王 原始咆哮 → 斧王']);
  await expect(seq.locator('button').nth(1)).not.toContainText('眩晕');
  await expect(seq.locator('button').last()).toContainText('眩晕');
  await seq.locator('button').nth(1).click();
  await expect(clock).toHaveValue('1517.9');
  await expect(desk.locator('.rd-kicker time')).toHaveText('25:17.9');
  await expect(seq.locator('[aria-pressed=true]')).toContainText('狂战士之吼');
  await seq.locator('button').last().click();
  await expect(clock).toHaveValue('1519.8');
  await accessible(page,'.rd-cast-order');
  await fits(page);
  await desk.getByRole('button',{name:'核对录像'}).click();
  await desk.locator('.rd-facts button').first().click();
  await expect(clock).toHaveValue('1525.5');
  await expect(desk.locator('.rd-kicker time')).toHaveText('25:25.5');
  await expect(desk.locator('.rd-events summary')).toContainText('尸王');
  await expect(seq).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('a targeted ultimate shared without a review keeps the recorded immunity and stun on their own rows',async({page})=>{
  const writes:string[]=[];
  await page.route(/\/api\/agent\/9100904020\/(chat|review)(\?|$)/,route=>{
    if(route.request().method()!=='GET') writes.push(route.request().method());
    return route.fulfill({json:{status:'none'}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.4&event=log%3Acast%3A1081');
  const desk=page.locator('.rd-desk:has(.rd-scene)');
  const seq=desk.locator('.rd-cast-order');
  const clock=desk.getByRole('slider',{name:'比赛时间'});
  await expect(seq.locator('time')).toHaveText(['27:26.8','27:27.3','27:27.4']);
  await expect(seq.locator('button').nth(1).locator('[data-record="log:effect:196"]')).toContainText('减益免疫');
  await expect(seq.locator('button').last().locator('[data-record="log:effect:197"]')).toContainText('眩晕');
  await seq.locator('button').nth(1).click();
  await expect(clock).toHaveValue('1647.3');
  await expect(desk.locator('.rd-chapter h1')).toHaveText('幻影刺客 黑皇杖');
  await seq.locator('button').last().click();
  await expect(clock).toHaveValue('1647.4');
  await expect(desk.locator('.rd-chapter h1')).toHaveText('兽王 原始咆哮 → 幻影刺客');
  await fits(page);
  expect(writes).toEqual([]);
});

test('a verified lead peak opens at the cited minute and its source still opens at the start',async({page})=>{
  const fact='25:00，团队领先 3565，29:00 落后 574。';
  const ref='window:beastmaster:2';
  const evidence=[{clock:'19:00',refs:[ref,'phase:beastmaster:3'],fact}];
  const story=[{clock:'25:00',title:'领先最多的一分钟',detail:fact,evidence}];
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'这波先拆塔。',
    game_plan:{why:fact,evidence},story,findings:[{title:'别急着单走',claim:fact,evidence}],highlights:[],blind_spots:[]};
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.route('**/api/agent/9100904020/playback?*',async route=>{
    const body=await (await route.fetch()).json();
    await route.fulfill({json:{...body,leadPeaks:[{ref,from:1140,t:1500,value:3565,ahead:'my_team'}]}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  const desk=page.locator('.rd-desk:has(.rd-scene)'),clock=desk.getByRole('slider');
  await desk.locator('.rd-notes .rd-return').first().click();
  await expect(clock).toHaveValue('1500');
  await expect(desk.locator('.rd-chapter h1')).toHaveText(story[0].title);
  await desk.getByRole('button',{name:'核对录像'}).click();
  await desk.locator('.rd-facts button').first().click();
  await expect(clock).toHaveValue('1140');
  await fits(page);
});

test('the coach names a tower fall even when the chapter inherits the first hit', async ({page})=>{
  const review={match_id:9100904020,hero:'beastmaster',lang:'zh',verdict:'二塔拆完就撤。',
    game_plan:{why:'25:05 拿塔没走，25:25 尸王阵亡，30:26 又接团。',evidence:[]},
    story:[
      {clock:'10:00',title:'对线结束',detail:'转到中路。',evidence:[{clock:'10:00',refs:['phase:beastmaster:2'],fact:'换线'}]},
      {clock:'25:00',title:'25:05拿下二塔',detail:'25:25 尸王倒了。',evidence:[
        {clock:'25:00',refs:['sieges:beastmaster:7','state:beastmaster:1505'],fact:'25:05 拆塔。'},
        {clock:'25:00',refs:['timeline:1500-1560','fights:beastmaster:9'],fact:'25:25 尸王死亡。'},
      ]},
      {clock:'30:26',title:'后续团战',detail:'继续打。',evidence:[{clock:'30:26',refs:['fights:beastmaster:11'],fact:'接团'}]},
    ],findings:[],highlights:[],blind_spots:[]};
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'ready',review}}));
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
  const desk=page.locator('.rd-desk');
  const time=desk.getByRole('slider',{name:'比赛时间'});
  const caption=desk.locator('.rd-events summary');
  await expect(time).toHaveValue('1505.9');
  await expect(caption).toContainText('二塔');
  await desk.locator('.rd-opening .ag-clock-jump').filter({hasText:'25:05'}).click();
  await expect(desk.locator('.rd-chapter h1')).toHaveText('25:05拿下二塔');
  await desk.locator('.rd-chapter .cp-prose .ag-clock-jump').filter({hasText:'25:25'}).click();
  await expect(time).toHaveValue('1525.5');
  await expect(caption).toContainText('尸王');
  await desk.getByRole('button',{name:'核对录像'}).click();
  await desk.locator('.rd-facts button').first().click();
  await expect(time).toHaveValue('1500');
  await expect(caption.locator('time')).toHaveCount(0);
  await fits(page);
});

test('pasting a declared hero starts a guided replay without a second form', async ({ page }) => {
  await page.goto('/?internal=1&lang=zh');
  const field = page.locator('.hm-ford input');
  await field.fill('9100904020 我玩兽王');
  await field.press('Enter');
  await expect(page).toHaveURL(/hero=beastmaster/);
  const desk = page.locator('.rd-desk');
  // The opening is now about the whole game. Its notes must be readable
  // before the user enters the guided play, with no chapter picker.
  await expect(desk.locator('.rd-opening h1')).toBeVisible();
  await expect(desk.locator('.rd-chapter select')).toHaveCount(0);
  await expect(desk.getByRole('button',{name:'复制复盘链接'})).toBeVisible();
  const notes = desk.locator('.rd-notes');
  await expect(notes.locator('article h3').first()).toBeVisible();
  await fits(page);
  await accessible(page, '.rd-desk');
  await notes.locator('.rd-return').first().click();
  await expect(desk.getByRole('button',{name:'复制这一刻的链接'})).toBeVisible();
  await desk.getByRole('button',{name:'核对录像'}).click();
  const facts = desk.locator('.rd-facts');
  await expect(facts).toBeVisible();
  await facts.getByRole('button').first().click();
  await expect(desk.getByRole('button',{name:'播放录像',exact:true})).toBeVisible();
  const timeline=desk.getByRole('slider',{ name:'比赛时间' });
  const end=await timeline.getAttribute('max');
  const range=async()=>timeline.evaluate(el=>Number(el.getAttribute('max'))-Number(el.getAttribute('min')));
  expect(await range()).toBeGreaterThan(2500);
  await desk.getByRole('button',{name:'看这一波',exact:true}).click();
  await desk.getByRole('button',{name:'暂停录像',exact:true}).click();
  expect(await range()).toBeGreaterThan(0);
  expect(await range()).toBeLessThanOrEqual(53);
  await timeline.press('Home');
  const first=Number(await timeline.inputValue());
  await timeline.press('ArrowRight');
  const chosen=await timeline.inputValue();
  expect(Number(chosen)).toBeCloseTo(first+.1);
  await desk.getByRole('button',{name:'整局',exact:true}).click();
  await expect(timeline).toHaveAttribute('max',end!);
  await expect(timeline).toHaveValue(chosen);
  await fits(page);
  await accessible(page, '.rd-desk');
});

test('the same frame from either side never starts a second review or borrows the original seat',async({page})=>{
  const writes:string[]=[];
  page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/api/agent/'))writes.push(r.url());});
  await page.goto('/?lang=zh&internal=1');
  await page.getByRole('button',{name:'9100904020',exact:true}).click();
  const desk=page.locator('.rd-desk');
  await expect(page).toHaveURL(/hero=beastmaster/);
  await desk.locator('.rd-clock').click();
  const input=desk.getByRole('textbox',{name:'跳到指定时间'});
  await input.fill('3032.9');
  await input.press('Enter');
  const angle=desk.getByRole('combobox',{name:'换英雄复盘'});
  for(const [hero,outcome] of [['phantom_assassin','胜'],['sven','负'],['beastmaster','负']]){
    await angle.selectOption(hero);
    await expect(page).toHaveURL(new RegExp('hero='+hero));
    await expect(page).toHaveURL(/t=1832\.9/);
    await expect(desk.locator('.rd-id')).toContainText(outcome);
    const [number, result] = await desk.locator('.rd-id > span').evaluateAll(nodes =>
      nodes.map(node => Math.round(node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2)));
    expect(Math.abs(number - result)).toBeLessThanOrEqual(1);
    await expect(desk.getByRole('slider')).toHaveValue('1832.9');
    await expect(desk.locator('.ag-answer')).toHaveCount(0);
  }
  expect(writes).toEqual([]);
});

test('a follow-up returns to its original hero as well as its tenth of a second', async({page})=>{
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.4');
  const desk=page.locator('.rd-desk');
  const pa=desk.getByRole('button',{name:'幻影刺客 · 对方',exact:true});
  const me=desk.getByRole('button',{name:'兽王 · 你',exact:true});
  await pa.click();
  await desk.getByRole('textbox').fill('她开大了吗？');
  const request=page.waitForRequest(req=>req.method()==='POST'&&req.url().includes('/chat'));
  await desk.getByRole('button',{name:'提问',exact:true}).click();
  expect((await request).postDataJSON().playhead).toEqual({time:1647.4,focus:'phantom_assassin'});
  await expect(desk.locator('.ag-answer')).toBeVisible();
  const stamp=desk.locator('.rd-stamp');
  await expect(stamp).toHaveText('27:27.4 · 幻刺');
  await desk.getByRole('slider').press('ArrowRight');
  await me.click();
  await expect(me).toHaveAttribute('aria-pressed','true');
  const unit=desk.locator('.rd-unit-view');
  await expect(unit.locator('header b')).toHaveText('兽王');
  await expect(unit.getByRole('button',{name:'大招 10',exact:true})).toBeVisible();
  await unit.getByRole('button',{name:'收起',exact:true}).click();
  await expect(me).toBeFocused();
  await stamp.click();
  await expect(desk.getByRole('slider')).toHaveValue('1647.4');
  await expect(pa).toHaveAttribute('aria-pressed','true');
  await expect(desk.locator('.ag-answer')).toBeVisible();
  await fits(page);
});

// Each new browser has a replay but no written review. Prepare the scripted
// review in this context before observing a separate read-only visit.
async function openStoredGame(page:Page) {
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&view=report');
  const start=page.getByRole('button',{name:'开始复盘'});
  const proof=page.getByRole('button',{name:'回看 27:27',exact:true});
  await expect(start.or(proof).first()).toBeVisible();
  if(await start.isVisible()) await start.click();
  await expect(proof).toBeVisible();
}

test('a stored replay is playable while match details stall, with no model writes or lost playhead',async({page})=>{
  await openStoredGame(page);
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const reads:string[]=[],writes:string[]=[];
  page.on('request',req=>{
    if(!req.url().includes('/api/agent/'))return;
    if(req.method()!=='GET')writes.push(req.url());
    else reads.push(new URL(req.url()).pathname);
  });
  await page.route(/\/api\/agent\/9100904020(?:\/scoreboard)?$/,async route=>{
    await gate;
    await route.continue();
  });
  const desk=page.locator('.rd-desk');
  const clock=desk.getByRole('slider',{name:'比赛时间'});
  try{
    await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=2011&frame=clock');
    await expect(desk.locator('.rd-moments')).toBeVisible();
    await expect(clock).toHaveValue('2011');
    await expect(desk.locator('.rd-events summary')).toHaveText('这一段的事件');
    await expect(desk.locator('.rd-chapter')).toContainText('正在读取战报');
    await expect(desk.locator('.rd-chapter form,.rd-details,.rd-retry')).toHaveCount(0);
    expect(reads.some(path=>path.endsWith('/review'))).toBe(false);
    await desk.getByRole('button',{name:'3D 重建'}).click();
    await expect(desk.locator('.rd-space canvas')).toBeVisible();
    await clock.press('ArrowRight');
    await expect(clock).toHaveValue('2011.1');
    await fits(page);
  } finally {release();}
  await expect(desk.locator('.rd-notes article').first()).toBeVisible();
  await expect(clock).toHaveValue('2011.1');
  await expect(desk.locator('.rd-space canvas')).toBeVisible();
  await expect(desk.locator('.rd-chapter')).not.toContainText('正在读取战报');
  expect(reads.filter(path=>path.endsWith('/playback'))).toHaveLength(1);
  expect(writes).toEqual([]);
});

test('the coach may still open a late review when the viewer left the preview untouched',async({page})=>{
  await openStoredGame(page);
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/agent/9100904020',async route=>{await gate;await route.continue();});
  const desk=page.locator('.rd-desk');
  try{
    await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh');
    await expect(desk.locator('.rd-moments')).toBeVisible();
    await expect(desk.locator('.rd-clock')).toHaveText('00:00.0');
  } finally {release();}
  await expect(desk.locator('.rd-opening')).toBeVisible();
  await expect(desk.locator('.rd-clock')).not.toHaveText('00:00.0');
});

for (const repick of [false,true]) for (const tagged of [true,false]) test(
  'the submitted question and preview keep independent clocks '+(tagged?'with a link':'without a timestamp')+
  (repick?' after changing heroes':''),async({page})=>{
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const question='这波能吼吗？';
  const asks:{question:string;hero:string;playhead?:{time:number;focus:string};resolve_replay_time?:boolean}[]=[];
  await page.route(/\/api\/agent\/9100904020(?:\/scoreboard)?$/,async route=>{await gate;await route.continue();});
  await page.route('**/api/agent/9100904020/chat',async route=>{
    asks.push(route.request().postDataJSON());
    await route.fulfill({contentType:'text/event-stream',body:'data: {"text":"回到兽王开大的时候。"}\n\ndata: {"done":true,"replay_time":1647.4}\n\n'});
  });
  await page.goto('/?internal=1&lang=zh');
  const field=page.locator('.hm-ford input');
  await field.fill('https://dota2.ai/r/9100904020?hero=beastmaster'+(tagged?'&t=2011&frame=clock':'')+' '+question);
  await field.press('Enter');
  const desk=page.locator('.rd-desk'), clock=desk.getByRole('slider',{name:'比赛时间'});
  try {
    await expect(desk.locator('.rd-moments')).toBeVisible();
    await desk.locator('.rd-clock').click();
    await desk.locator('.rd-clock-edit input').fill('07:49.2');
    await desk.locator('.rd-clock-edit input').press('Enter');
    await expect(clock).toHaveValue('469.2');
    if (repick) {
      const angle=desk.getByRole('combobox',{name:'换英雄复盘'});
      for (const hero of ['sven','beastmaster']) {
        await angle.selectOption(hero);
        await expect(angle).toHaveValue(hero);
        await expect(clock).toHaveValue('469.2');
        await expect(page).toHaveURL(/t=469\.2/);
      }
    }
    expect(asks).toHaveLength(0);
  } finally {release();}
  await expect(desk.locator('.ag-answer')).toContainText('回到兽王开大的时候');
  expect(asks).toHaveLength(1);
  expect(asks[0]).toMatchObject({question,hero:'beastmaster'});
  if (tagged) {
    expect(asks[0].playhead).toEqual({time:2011,focus:'beastmaster'});
    await expect(desk.locator('.rd-stamp')).toContainText('33:31');
  } else {
    expect(asks[0].playhead).toBeUndefined();
    expect(asks[0].resolve_replay_time).toBe(true);
  }
  await expect(clock).toHaveValue('469.2');
  await desk.getByRole('textbox').fill('那这里呢？');
  await desk.getByRole('button',{name:'提问',exact:true}).click();
  await expect.poll(()=>asks.length).toBe(2);
  expect(asks[1].playhead).toEqual({time:469.2,focus:'beastmaster'});
});

test('a language change during the film download delivers the submitted question once at its own frame',async({page})=>{
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const asks:unknown[]=[];
  const question='斯温在哪？';
  await page.route('**/api/agent/9100904020/playback?*',async route=>{
    if (new URL(route.request().url()).searchParams.get('lang')==='zh') await gate;
    await route.continue();
  });
  await page.route('**/api/agent/9100904020/review?*',route=>route.fulfill({json:{status:'none'}}));
  await page.route('**/api/agent/9100904020/chat',route=>{
    asks.push(route.request().postDataJSON());
    return route.fulfill({contentType:'text/event-stream',body:'data: {"text":"Свен далеко."}\n\ndata: {"done":true}\n\n'});
  });
  await page.goto('/?internal=1&lang=zh');
  const state=page.waitForResponse(/\/api\/agent\/9100904020\/review\?/);
  const download=page.waitForRequest(/\/api\/agent\/9100904020\/playback\?/);
  const field=page.locator('.hm-ford input');
  await field.fill('https://dota2.ai/r/9100904020?hero=beastmaster&t=2011 '+question);
  await field.press('Enter');
  const desk=page.locator('.rd-desk');
  try {
    await download;
    await (await state).finished();
    await expect(desk).toHaveCount(0);
    await page.locator('.cx-lang select').selectOption('ru');
    await expect(desk.locator('.ag-answer')).toContainText('Свен далеко.');
    expect(asks[0]).toMatchObject({lang:'ru',question,hero:'beastmaster',playhead:{time:2011,focus:'beastmaster'}});
  } finally { release(); }
  await page.locator('.cx-lang select').selectOption('zh');
  await expect(desk).toHaveAttribute('lang','zh');
  await expect(desk.getByRole('slider',{name:'比赛时间'})).toHaveValue('2011');
  expect(asks).toHaveLength(1);
});

test('a capped player can browse recorded actions and retry a question at its original frame',async({page})=>{
  const starts:string[]=[];
  const chats:{question:string;playhead:{time:number;focus:string}}[]=[];
  await page.route(/\/api\/agent\/9100904020\/review(?:\?|$)/,async route=>{
    if(route.request().method()==='GET') return route.fulfill({json:{status:'none'}});
    starts.push(route.request().method());
    await route.fulfill({status:429,json:{code:'caller_daily_cap',retryAfterSec:300}});
  });
  await page.route('**/api/agent/9100904020/chat',async route=>{
    chats.push(route.request().postDataJSON());
    if(chats.length===1) return route.fulfill({status:503,json:{code:'daily_cap',retryAfterSec:180}});
    await route.fulfill({contentType:'text/event-stream',body:'data: {"text":"先看斯温什么时候能跟上。"}\n\ndata: {"done":true}\n\n'});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.4');
  const desk=page.locator('.rd-desk');
  const clock=desk.getByRole('slider',{name:'比赛时间'});
  await desk.getByRole('button',{name:'开始复盘',exact:true}).click();
  await expect(desk.getByRole('alert')).toContainText('今天的免费复盘次数已用完');
  await expect(desk.getByRole('alert').locator('time')).toHaveCount(1);
  await expect(desk.locator('.om-switch')).not.toHaveAttribute('open','');
  await expect(clock).toHaveValue('1647.4');
  const index=desk.getByRole('region',{name:'录像事件'});
  await expect(index.getByRole('button',{name:/大招/})).toHaveAttribute('aria-pressed','true');
  await expect(index.getByRole('button',{name:/27:27\.4/}).locator('[data-record="log:effect:197"]')).toContainText('眩晕');
  await fits(page);
  await accessible(page,'.rd-chapter[data-free]');
  await desk.getByRole('button',{name:'3D 重建',exact:true}).click();
  await expect(desk.locator('.rd-space canvas')).toBeVisible();
  await index.getByRole('button',{name:/建筑/}).click();
  await index.locator('.rd-moments-list button').first().click();
  await expect(desk.locator('.rd-scene')).toHaveAttribute('data-mode','map');
  await desk.getByRole('button',{name:'回到刚才'}).click();
  await expect(desk.locator('.rd-space canvas')).toBeVisible();
  await expect(clock).toHaveValue('1647.4');
  await desk.getByRole('button',{name:'战术地图',exact:true}).click();
  await index.getByRole('button',{name:/阵亡/}).click();
  await index.locator('.rd-moments-list button').first().click();
  await expect(clock).not.toHaveValue('1647.4');
  await expect(clock).toBeInViewport();
  await expect(index.locator('button[aria-current=true]')).toHaveCount(1);
  expect(starts).toEqual(['POST']);
  expect(chats).toHaveLength(0);
  await clock.press('ArrowRight');
  const at=Number(await clock.inputValue());
  await desk.getByRole('textbox').fill('吼早了吗？');
  await desk.getByRole('button',{name:'提问',exact:true}).click();
  await expect(desk.getByRole('alert')).toContainText('全站的免费提问名额已用完');
  await expect(desk.getByRole('alert')).toBeInViewport({ratio:.95});
  await expect(desk.locator('.ag-chat-retry')).toBeInViewport();
  await expect(desk.locator('.rd-stamp')).toBeInViewport();
  expect(chats).toHaveLength(1);
  expect(chats[0].playhead.focus).toBe('beastmaster');
  expect(Math.abs(chats[0].playhead.time-at)).toBeLessThan(.11);
  const excerpt=desk.locator('.rd-excerpt');
  await expect(excerpt).toBeVisible();
  await excerpt.locator('.rd-excerpt-play').click();
  await expect(desk.locator('.rd-transport')).toHaveAttribute('data-window','true');
  await expect(clock).toBeInViewport();
  await desk.getByRole('button',{name:'暂停录像',exact:true}).click();
  expect(chats).toHaveLength(1);
  await desk.locator('.rd-stamp').click();
  await expect(clock).toHaveValue(String(chats[0].playhead.time));
  await clock.press('ArrowRight');
  await desk.locator('.ag-chat-retry').click();
  await expect(desk.locator('.ag-answer')).toContainText('先看斯温什么时候能跟上');
  await expect(excerpt).toHaveCount(0);
  await expect(desk.getByRole('alert')).toHaveCount(0);
  expect(chats).toHaveLength(2);
  expect(chats[1].question).toBe(chats[0].question);
  expect(chats[1].playhead).toEqual(chats[0].playhead);
  expect(starts).toEqual(['POST']);
  await fits(page);
});

// Simulate the browser retargeting a second tap after scrolling. On touch
// devices both clicks can have detail=1 even when they share a location.
async function retargetReplayTap(page: Page, from:string, to:string) {
  const intercepted=await page.locator('.rd-desk:has(.rd-scene)').evaluate((el,{from,to})=>{
    const watch=el.querySelector<HTMLButtonElement>(from)!;
    const rect=watch.getBoundingClientRect();
    const touch=(button:HTMLButtonElement)=>button.dispatchEvent(new MouseEvent('click',{
      bubbles:true,cancelable:true,detail:1,clientX:rect.left+30,clientY:rect.top+14
    }));
    touch(watch);
    return !touch(el.querySelector<HTMLButtonElement>(to)!);
  },{from,to});
  expect(intercepted).toBe(true);
}

test('a question at a chosen action can open its recorded neighbours without calling the model again', async ({page})=>{
  const requests:{question:string;playhead?:{time:number;focus:string}}[]=[];
  await page.route('**/api/agent/9100904020/chat',async route=>{
    requests.push(route.request().postDataJSON());
    await route.fulfill({status:429,json:{code:'caller_daily_cap',retryAfterSec:600}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.4&event=log%3Acast%3A1081');
  const desk=page.locator('.rd-desk:has(.rd-scene)'), excerpt=desk.locator('.rd-excerpt');
  const clock=desk.getByRole('slider',{name:'比赛时间'});
  const question='幻刺开 BKB 时，我吼上了吗？';
  await expect(clock).toHaveValue('1647.4');
  await desk.getByRole('textbox').fill(question);
  await desk.getByRole('button',{name:'提问',exact:true}).click();
  await expect(excerpt).toBeVisible();
  await expect(desk.locator('.rd-stamp')).toBeInViewport({ratio:.95});
  await expect(desk.locator('.ag-q')).toContainText(question);
  await expect(desk.locator('.ag-chat-retry')).toBeInViewport();
  await expect(excerpt.locator('button')).toHaveCount(3);
  await expect(excerpt).toContainText('27:22.4–27:32.4');
  await expect(excerpt).toContainText('幻影刺客 黑皇杖');
  await expect(excerpt).toContainText('兽王 原始咆哮 → 幻影刺客');
  await expect(excerpt.locator('[data-record="log:effect:196"]')).toContainText('减益免疫');
  await expect(excerpt.locator('[data-record="log:effect:197"]')).toContainText('眩晕');
  await expect(excerpt.locator('.rd-log-state')).toHaveText(['同时 减益免疫','同时 眩晕']);
  await accessible(page,'.rd-excerpt');
  await excerpt.getByRole('button',{name:/27:27\.3/}).click();
  await expect(clock).toHaveValue('1647.3');
  await expect(clock).toHaveAttribute('min','1642.4');
  await expect(clock).toHaveAttribute('max','1652.4');
  await desk.locator('.rd-stamp').click();
  await expect(clock).toHaveValue('1647.4');
  await expect(desk.locator('.rd-event-details summary')).toContainText('原始咆哮');
  await excerpt.getByRole('button',{name:/27:27\.4/}).click();
  await expect(clock).toHaveValue('1647.4');
  await retargetReplayTap(page,'.rd-excerpt button:last-child','.ag-chat-retry');
  await expect(clock).toHaveValue('1647.4');
  await fits(page);
  expect(requests).toHaveLength(1);
  expect(requests[0].playhead).toEqual({time:1647.4,focus:'beastmaster'});
});

test('a shared replay action keeps a charged item timer on its own death when capped',async({page})=>{
  const requests:string[]=[], reads:string[]=[];
  await page.route(/\/api\/agent\/9100904020\/(review|chat)(\?|$)/,route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{status:'none'}});
    requests.push(route.request().method());
    return route.fulfill({status:429,json:{code:'caller_daily_cap',retryAfterSec:300}});
  });
  await page.route('**/api/agent/9100904020/evidence?*',async route=>{
    const ref=new URL(route.request().url()).searchParams.get('ref')!;
    reads.push(ref);
    const data=await (await route.fetch()).json();
    const record={...data.record,charge_item_cooldowns:[{item:'magic_wand',charges:5,
      cooldown_from:'8:21',last_use_in_window:'8:21',cooldown_left_at_death:9}]};
    await route.fulfill({json:{...data,record,names:{...data.names,magic_wand:'魔杖'}}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=507.3&event=log%3Adeath%3A22');
  const desk=page.locator('.rd-desk:has(.rd-scene)'), note=desk.locator('.rd-chapter .ag-death-resources');
  await expect(note).toContainText('8:21');
  await expect(note).toContainText('冷却还剩 9 秒');
  expect(requests).toEqual([]);
  await desk.getByRole('button',{name:'开始复盘',exact:true}).click();
  await expect(desk.getByRole('alert')).toContainText('今天的免费复盘次数已用完');
  await expect(note).toContainText('阵亡时有 5 层');
  await fits(page);
  const index=desk.getByRole('region',{name:'录像事件'});
  await index.getByRole('button',{name:/建筑/}).click();
  await index.locator('.rd-moments-list button').first().click();
  await expect(note).toHaveCount(0);
  expect(reads).toEqual(['death:beastmaster:4']);
  expect(requests).toEqual(['POST']);
});

test('a shared replay action keeps visible controls in reach when evidence arrives late',async({page})=>{
  await page.setViewportSize({width:320,height:620});
  const requests:string[]=[];
  await page.route(/\/api\/agent\/9100904020\/(review|chat)(\?|$)/,route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{status:'none'}});
    requests.push(route.request().method());
    return route.fulfill({status:429,json:{code:'caller_daily_cap',retryAfterSec:300}});
  });
  let reveal!:()=>void;
  const delayed=new Promise<void>(done=>{reveal=done;});
  await page.route('**/api/agent/9100904020/evidence?*',async route=>{
    const data=await (await route.fetch()).json();
    await delayed;
    const record={...data.record,charge_item_cooldowns:[{item:'magic_wand',charges:5,
      cooldown_from:'8:21',last_use_in_window:'8:21',cooldown_left_at_death:9}]};
    await route.fulfill({json:{...data,record,names:{...data.names,magic_wand:'Magic Wand'}}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=ru&t=507.3&event=log%3Adeath%3A22');
  const desk=page.locator('.rd-desk:has(.rd-scene)'),bar=desk.locator('.rd-transport');
  await desk.locator('.rd-actions .rd-primary').click();
  await expect(desk.locator('.om-limit')).toBeVisible();
  await desk.getByRole('button',{name:'Смотреть момент',exact:true}).click();
  await expect(bar).toHaveAttribute('data-window','true');
  await expect(bar).toBeInViewport({ratio:1});
  reveal();
  await expect(desk.locator('.rd-chapter .ag-death-resources')).toContainText('8:21');
  await expect(bar).toBeInViewport({ratio:1});
  await fits(page);
  expect(requests).toEqual(['POST']);
});

test('a replay read limit retries only the shared action without starting a review',async({page})=>{
  const writes:string[]=[];
  const reads:string[]=[];
  await page.route(/\/api\/agent\/9100904020(\/|\?|$)/,route=>{
    const req=route.request();
    if (req.method()!=='GET') {
      writes.push(req.method()+' '+new URL(req.url()).pathname);
      return route.fulfill({status:429,json:{code:'caller_daily_cap'}});
    }
    if (req.url().includes('/playback?')) {
      reads.push(req.url());
      if (reads.length===1) return route.fulfill({status:429,headers:{'Retry-After':'2'},json:{code:'rate_limited'}});
    }
    if (req.url().includes('/review?')) return route.fulfill({json:{status:'none'}});
    return route.fallback();
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.3&event=log%3Aeffect%3A196');
  const notice=page.locator('.rd-read-retry');
  const button=notice.getByRole('button');
  await expect(notice.locator('time')).toHaveText('27:27.3');
  await expect(notice).toContainText('不消耗复盘次数');
  await expect(button).toBeDisabled();
  await expect(page.getByRole('button',{name:'开始复盘',exact:true})).toHaveCount(0);
  await fits(page);
  await expect(button).toHaveAccessibleName('重试回放');
  await expect(button).toBeEnabled();
  await accessible(page,'.rd-read-retry');
  expect(reads).toHaveLength(1);
  const tap=button.evaluate(el=>new Promise<{at:number;x:number;y:number}>(resolve=>{
    el.addEventListener('click',event=>{
      const e=event as MouseEvent;
      resolve({at:e.timeStamp,x:e.clientX,y:e.clientY});
    },{once:true});
  }));
  await button.click();
  await expect(page.locator('.rd-chapter h1')).toHaveText('幻影刺客 减益免疫');
  await expect(page.locator('.rd-chapter .rd-kicker time')).toHaveText('27:27.3');
  await expect(page.locator('.rd-scrub input')).toHaveValue('1647.3');
  await expect(notice).toHaveCount(0);
  // A second touch can land on the newly mounted team action on a tablet.
  const blocked=await page.locator('.rd-head .ag-perspective').evaluate((el,where)=>{
    const click=new MouseEvent('click',{bubbles:true,cancelable:true,detail:1,clientX:where.x,clientY:where.y});
    Object.defineProperty(click,'timeStamp',{value:where.at+210});
    return !el.dispatchEvent(click);
  },await tap);
  expect(blocked).toBe(true);
  expect(new URL(page.url()).searchParams.has('mode')).toBe(false);
  expect(reads).toEqual([reads[0],reads[0]]);
  expect(writes).toEqual([]);
});

for (const slow of [false,true]) test('a replay read limit keeps a pasted question editable with '+(slow?'late':'ready')+' match details',async({page})=>{
  const writes:string[]=[];
  let reads=0;
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route(/\/api\/agent\/9100904020(\/|\?|$)/,route=>{
    const req=route.request();
    if (req.method()!=='GET') {
      writes.push(req.method()+' '+new URL(req.url()).pathname);
      return route.fulfill({status:429,json:{code:'caller_daily_cap'}});
    }
    if (req.url().includes('/playback?') && ++reads===1)
      return route.fulfill({status:429,json:{code:'rate_limited'}});
    if (req.url().includes('/review?')) return route.fulfill({json:{status:'none'}});
    return route.fallback();
  });
  if (slow) await page.route(/\/api\/agent\/9100904020(?:\/scoreboard)?$/,async route=>{await gate;await route.continue();});
  await page.goto('/?internal=1&lang=zh');
  const field=page.locator('.hm-ford input');
  const question='幻刺开 BKB 还能吼吗？';
  await field.fill('https://dota2.ai/r/9100904020?hero=beastmaster&t=1647.3&event=log%3Aeffect%3A196 '+question);
  await field.press('Enter');
  const button=page.getByRole('button',{name:'重试回放'});
  await expect(button).toBeVisible();
  await expect(page.locator('.ag-chat-backdrop')).toHaveCount(0);
  await button.click({timeout:5000});
  await expect(page.locator('.rd-scrub input')).toHaveValue('1647.3');
  await expect(page.locator('.rd-chapter h1')).toHaveText('幻影刺客 减益免疫');
  release();
  await expect(page.locator('.rd-desk').getByRole('textbox')).toHaveValue(question);
  await expect(page.locator('.rd-scrub input')).toHaveValue('1647.3');
  await expect(page.locator('.rd-chapter h1')).toHaveText('幻影刺客 减益免疫');
  expect(reads).toBe(2);
  expect(writes).toEqual([]);
});

test('a shared replay action can play its lead-in before spending a review',async({page})=>{
  const writes:string[]=[];
  await page.route(/\/api\/agent\/9100904020\/(review|chat)(\?|$)/,route=>{
    if(route.request().method()!=='GET')writes.push(route.request().method());
    return route.fulfill({json:{status:'none'}});
  });
  const url='/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.3&event=';
  await page.goto(url+'log%3Aeffect%3A196');
  const desk=page.locator('.rd-desk:has(.rd-scene)');
  const chapter=desk.locator('.rd-chapter'),title=chapter.locator('h1');
  const clock=desk.getByRole('slider',{name:'比赛时间'});
  await expect(title).toHaveText('幻影刺客 减益免疫');
  await expect(chapter.locator('.rd-kicker time')).toHaveText('27:27.3');
  await expect(chapter.getByRole('button',{name:'开始复盘',exact:true})).toBeVisible();
  const play=chapter.getByRole('button',{name:'看这一波',exact:true});
  if ((page.viewportSize()?.width ?? 0)>800) {
    await play.dblclick({delay:45});
    await expect(play).toHaveAttribute('aria-pressed','false');
    await expect(clock).toHaveAttribute('min','1642.3');
    await expect(desk.locator('.rd-play')).toHaveAccessibleName('播放录像');
    await expect(chapter.getByRole('button',{name:'开始复盘',exact:true})).toBeVisible();
    expect(writes).toEqual([]);
  }
  await play.click();
  await expect(play).toHaveAttribute('aria-pressed','true');
  await expect(clock).toHaveAttribute('min','1642.3');
  await expect(clock).toHaveAttribute('max','1652.3');
  await desk.getByRole('button',{name:'暂停录像',exact:true}).click();
  await expect(title).toHaveText('幻影刺客 减益免疫');
  await chapter.getByRole('button',{name:'回到刚才'}).click();
  await expect(clock).toHaveValue('1647.3');
  await expect(title).toHaveText('幻影刺客 减益免疫');
  await accessible(page,'.rd-chapter');
  await fits(page);
  await page.goto(url+'log%3Aitem_use%3A712');
  await expect(title).toHaveText('幻影刺客 黑皇杖');
  await play.click();
  await desk.locator('.rd-play').click();
  const paused=await clock.inputValue();
  for(const lang of ['en','zh']){
    await page.locator('.cx-lang select').selectOption(lang);
    await expect(desk).toHaveAttribute('lang',lang);
    await expect(title).toHaveText(lang==='en'?'Phantom Assassin Black King Bar':'幻影刺客 黑皇杖');
    await expect(desk.locator('.rd-scrub input')).toHaveValue(paused);
    await expect(desk.locator('.rd-scrub input')).toHaveAttribute('min','1642.3');
    await expect(desk.locator('.rd-scrub input')).toHaveAttribute('max','1652.3');
    await expect(desk.locator('.rd-play')).toHaveAccessibleName(lang==='en'?'Play replay':'播放录像');
  }
  await page.goto(url+'log%3Aeffect%3A197');
  await expect(title).toHaveText('自由回看');
  await expect(clock).toHaveValue('1647.3');
  await expect(play).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('a shared replay action keeps a second tap from starting a review after a phone scroll',async({page})=>{
  await page.setViewportSize({width:320,height:660});
  const writes:string[]=[];
  await page.route(/\/api\/agent\/9100904020\/(review|chat)(\?|$)/,route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{status:'none'}});
    writes.push(route.request().method());
    return route.fulfill({status:429,json:{code:'caller_daily_cap',retryAfterSec:600}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=ru&t=1647.3&event=log%3Aeffect%3A196');
  const actions=page.locator('.rd-chapter .rd-actions');
  const play=actions.getByRole('button',{name:'Смотреть момент',exact:true});
  const start=actions.locator('button.rd-primary');
  await expect(play).toBeVisible();
  await expect(start).toBeEnabled();
  await retargetReplayTap(page,'.rd-replay-here','.rd-actions button.rd-primary');
  await expect(play).toHaveAttribute('aria-pressed','true');
  expect(writes).toEqual([]);
  await start.press('Enter');
  await expect(page.locator('.rd-chapter .om-limit')).toBeVisible();
  expect(writes).toEqual(['POST']);
});

test('an explicitly shared state in a capped question appears just once', async ({page})=>{
  let requests=0;
  await page.route('**/api/agent/9100904020/chat',async route=>{
    requests++;
    await route.fulfill({status:429,json:{code:'caller_daily_cap',retryAfterSec:600}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.4&event=log%3Aeffect%3A197');
  const desk=page.locator('.rd-desk:has(.rd-scene)'), excerpt=desk.locator('.rd-excerpt');
  await expect(desk.locator('.rd-event-details summary')).toContainText('眩晕');
  await desk.getByRole('textbox').fill('她吃到眩晕了吗？');
  await desk.getByRole('button',{name:'提问',exact:true}).click();
  await expect(excerpt.locator('button')).toHaveCount(3);
  await expect(excerpt).toContainText('原始咆哮');
  await expect(excerpt.getByRole('button',{name:/眩晕/})).toHaveCount(1);
  await expect(excerpt.locator('.rd-log-state')).toHaveCount(0);
  await excerpt.getByRole('button',{name:/眩晕/}).click();
  await expect(desk.locator('.rd-event-details summary')).toContainText('眩晕');
  expect(requests).toBe(1);
  await fits(page);
});

for (const exact of [true,false]) test('pasted question keeps '+(exact?'one of two actions':'only the clock')+' after quota refusal', async ({page})=>{
  const asks:{playhead?:{time:number;focus:string}}[]=[];
  await page.route('**/api/agent/9100904020/chat',async route=>{
    asks.push(route.request().postDataJSON());
    await route.fulfill({status:503,json:{code:'daily_cap',retryAfterSec:600}});
  });
  await page.goto('/?internal=1&lang=zh');
  const field=page.locator('.hm-ford input');
  await field.fill('https://dota2.ai/r/9100904020?hero=beastmaster&t=1318.7&'+
    (exact?'event=log%3Acast%3A835':'frame=clock')+' 这次天怒用了什么？');
  await field.press('Enter');
  const desk=page.locator('.rd-desk'), excerpt=desk.locator('.rd-excerpt');
  const clock=desk.getByRole('slider',{name:'比赛时间'});
  await expect(excerpt).toBeVisible();
  if(exact) {
    await expect(excerpt.locator('button')).toHaveCount(3);
    await expect(excerpt).toContainText('天怒法师 奥法鹰隼');
    await excerpt.locator('button').nth(1).click();
    await expect(desk.locator('.rd-event-details summary')).toContainText('幻影突袭');
  } else {
    await expect(excerpt.locator('button')).toHaveCount(1);
    await clock.press('ArrowLeft');
  }
  await desk.locator('.rd-stamp').click();
  await expect(clock).toHaveValue('1318.7');
  await expect(desk.locator('.rd-event-details summary')).toContainText(exact?'奥法鹰隼':'这一段的事件');
  expect(asks).toHaveLength(1);
  expect(asks[0].playhead).toEqual({time:1318.7,focus:'beastmaster'});
});

test('a typed clock can replay locally without moving the original question or showing unrelated events',async({page})=>{
  const asks:{playhead:{time:number;focus:string};question:string}[]=[];
  await page.route('**/api/agent/9100904020/chat',async route=>{
    asks.push(route.request().postDataJSON());
    await route.fulfill({status:429,json:{code:'caller_daily_cap',retryAfterSec:60}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.4&event=log%3Acast%3A1081');
  const desk=page.locator('.rd-desk:has(.rd-scene)'), excerpt=desk.locator('.rd-excerpt');
  const question='21:58.7 天怒的技能打了谁？';
  await desk.getByRole('textbox').fill(question);
  await desk.getByRole('button',{name:'提问',exact:true}).click();
  await expect(desk.locator('.rd-stamp')).toContainText('提问时的播放位置 27:27.4');
  await expect(excerpt.locator('button')).toHaveCount(1);
  await excerpt.getByRole('button',{name:/21:58\.7/}).click();
  const clock=desk.getByRole('slider',{name:'比赛时间'});
  await expect(clock).toHaveAttribute('min','1313.7');
  await expect(clock).toHaveAttribute('max','1323.7');
  expect(asks).toHaveLength(1);
  await desk.locator('.ag-chat-retry').click();
  await expect.poll(()=>asks.length).toBe(2);
  for(const req of asks) expect(req).toMatchObject({question,playhead:{time:1647.4,focus:'beastmaster'}});
});

test('a capped question without a timestamp never gets a guessed excerpt from the replay clock', async ({page})=>{
  const requests:{playhead?:unknown;resolve_replay_time?:boolean}[]=[];
  await page.route('**/api/agent/9100904020/chat',async route=>{
    requests.push(route.request().postDataJSON());
    await route.fulfill({status:503,json:{code:'daily_cap',retryAfterSec:900}});
  });
  await page.goto('/?internal=1&lang=zh');
  const field=page.locator('.hm-ford input');
  await field.fill('https://dota2.ai/r/9100904020?hero=beastmaster 这局怎么赢？');
  await field.press('Enter');
  const desk=page.locator('.rd-desk');
  await expect(desk.locator('.ag-chat .om-limit')).toBeVisible();
  await expect(desk.locator('.rd-excerpt, .rd-stamp')).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0].resolve_replay_time).toBe(true);
  expect(requests[0].playhead).toBeUndefined();
});

test('a failed status read stays read-only and keeps the chosen frame through coach failures', async ({page})=>{
  const calls:string[]=[];
  await page.addInitScript(()=>{
    sessionStorage.setItem('dota2ai.review-intent.9100904020.beastmaster','1');
  });
  await page.route(/\/api\/agent\/9100904020\/review(?:\?|$)/,async route=>{
    calls.push(route.request().method());
    if (calls.length===1) return route.fulfill({status:502,json:{code:'unavailable'}});
    return route.fulfill({json:{status:'failed',reason:calls.length===2?'error':'internal_error'}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.4');
  const desk=page.locator('.rd-desk');
  const retry=desk.getByRole('button',{name:'再试一次',exact:true});
  await expect(desk.getByText('没能读到复盘，录像可以继续看。')).toBeVisible();
  const clock=desk.getByRole('slider',{name:'比赛时间'});
  await expect(clock).toHaveValue('1647.4');
  await clock.press('ArrowLeft');
  await retry.click();
  await expect(desk.getByText('教练没能完成复盘，录像可以继续看。')).toBeVisible();
  expect(calls).toEqual(['GET','GET']);
  await expect(clock).toHaveValue('1647.3');
  await retry.click();
  await expect(desk.getByText(/程序内部错误导致复盘中断/)).toBeVisible();
  expect(calls).toEqual(['GET','GET','POST']);
  await expect(retry).toHaveCount(0);
  await expect(clock).toHaveValue('1647.3');
  await desk.getByRole('button',{name:'幻影刺客 · 对方',exact:true}).click();
  await expect(desk.locator('.rd-unit-view')).toContainText('27:27.3');
  await fits(page);
});

test('switching language keeps a moved frame, focused opponent, playback speed and 3D only on the current visit',async({page})=>{
  const starts:string[]=[];
  page.on('request',r=>{if(r.method()==='POST' && r.url().includes('/api/agent/'))starts.push(r.url());});
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.4');
  const desk=page.locator('.rd-desk');
  const clock=desk.getByRole('slider');
  await expect(clock).toHaveValue('1647.4');
  await clock.press('ArrowRight');
  await clock.press('ArrowRight');
  const speed=desk.locator('.rd-transport select');
  await speed.selectOption('0.5');
  await desk.getByRole('button',{name:'幻影刺客 · 对方',exact:true}).click();
  await desk.getByRole('button',{name:'3D 重建',exact:true}).click();
  await expect(desk.locator('canvas').first()).toBeVisible();
  for(const lang of ['en','ru','es','zh']){
    await page.locator('.cx-lang select').selectOption(lang);
    await expect(desk).toHaveAttribute('lang',lang);
    await expect(desk).toHaveAttribute('data-mode','depth');
    await expect(desk.locator('.rd-perspective select')).toHaveValue('beastmaster');
    await expect(desk.locator('.rd-unit-view')).toHaveAccessibleName(lang==='zh'?'幻影刺客':'Phantom Assassin');
    await expect(speed).toHaveValue('0.5');
    await expect(clock).toHaveValue('1647.6');
  }
  await page.reload();
  await expect(clock).toHaveValue('1647.4');
  await expect(speed).toHaveValue('1');
  await expect(desk).toHaveAttribute('data-mode','map');
  await expect(desk.locator('.rd-unit-view')).toHaveCount(0);
  expect(starts).toEqual([]);
});
test('a second touch after jumping from the trends cannot start a paid review',async({page})=>{
  await page.setViewportSize({width:320,height:660});
  const writes:string[]=[];
  await page.route(/\/api\/agent\/9100904020\/(review|chat)(\?|$)/,route=>{
    if(route.request().method()==='GET') return route.fulfill({json:{status:'none'}});
    writes.push(route.request().method());
    return route.fulfill({status:429,json:{code:'caller_daily_cap',retryAfterSec:600}});
  });
  await page.goto('/r/9100904020?internal=1&hero=beastmaster&lang=zh&t=1647.3&event=log%3Aeffect%3A196');
  const target='.rd-actions button.rd-primary';
  await expect(page.locator(target)).toBeEnabled();
  await expect(page.locator('.it-period button')).toBeVisible();
  await retargetReplayTap(page,'.it-period button',target);
  expect(writes).toEqual([]);
});

import {test,expect,type Page,type TestInfo} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {linkHeroNames} from '../packages/review-engine/src/trace/index.js';
import {runDeepReview} from '../lib/agent/deepReview.js';
import {runChat} from '../lib/agent/chat.js';
import {studyComplete} from '../scripts/coach-study.mjs';

// Use the two-sided study through the actual toolkit and verifier, even
// when the shared server is running an unrelated completion for other specs.
const game='9100904020';
const session={
  trace:linkHeroNames(JSON.parse(gunzipSync(readFileSync('packages/review-engine/test/fixtures/trace-'+game+'.json.gz')).toString())),
  match:JSON.parse(readFileSync('src/fixtures/agent/match'+game+'.scoreboard.json','utf8')),
  hero:'beastmaster',complete:studyComplete,
};
async function study(page:Page,lang='zh'){
  const start=await runDeepReview({...session,lang});
  if (start.status!=='ok' || !('review' in start)) throw Error('Study did not produce verified notes');
  const messages:{question:string;playhead:{time:number;focus:string}}[]=[];
  const writes:string[]=[];
  page.on('request',r=>{
    if (r.method()==='POST' && r.url().includes('/api/agent/')) writes.push(new URL(r.url()).pathname);
  });
  await page.route('https://**/*',r=>r.abort());
  await page.route('**/api/agent/'+game+'/review?*',r=>r.fulfill({json:{status:'ready',review:start.review}}));
  await page.route('**/api/agent/'+game+'/chat',async r=>{
    const body=r.request().postDataJSON();
    messages.push(body);
    const answer=await runChat({...session,lang,question:body.question,playhead:body.playhead,
      resolveReplayTime:body.resolve_replay_time});
    if(answer.status!=='ok') throw Error('Unverified scripted chat');
    const lines=[{text:answer.text,unverified:answer.unverified},{done:true,replay_time:answer.replay_time}];
    await r.fulfill({contentType:'text/event-stream',body:lines.map(m=>'data: '+JSON.stringify(m)+'\n\n').join('')});
  });
  const url='/r/'+game+'?hero=beastmaster&internal=1&lang='+lang;
  const desk=page.locator('.rd-desk:has(.rd-scene)');
  const clock=desk.locator('.rd-transport input[type=range]');
  const chat=desk.locator('.rd-rail');
  return {desk,clock,chat,url,messages,writes};
}

async function inspectSurface(page:Page,selector:string) {
  const scope=page.locator(selector);
  await expect(scope).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await scope.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  const audit=await new AxeBuilder({page}).include(selector).withTags(['wcag2a','wcag2aa']).analyze();
  expect(audit.violations.map(r=>[r.id,r.nodes.map(n=>[n.target,n.failureSummary])])).toEqual([]);
}

async function capture(page:Page,info:TestInfo,step:string) {
  if (process.env.COACH_SCREENSHOTS!=='1') return;
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:info.outputPath(step+'.png'),animations:'disabled'});
}

test('the player’s question and the coach’s earlier decision can both be revisited without spending a turn',async({page},info)=>{
  const {desk,clock,chat,messages,writes}=await study(page);
  const question='30:32 那波该留吼保天怒吗？';
  await page.goto('/?lang=zh&internal=1');
  const lookup=page.locator('.hp-top');
  await lookup.locator('input').first().fill(game);
  await lookup.getByRole('button',{name:'带个问题'}).click();
  const box=lookup.getByRole('textbox',{name:'带个问题'});
  await box.fill('我玩兽王，'+question);
  await expect(lookup.locator('.hm-target')).toContainText('30:32');
  await inspectSurface(page,'.hm-ford');
  await capture(page,info,'01-question');
  await box.press('Enter');
  await expect(chat.locator('.ag-answer')).toContainText('30:25');
  await expect(clock).toHaveValue('1832');
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({question,hero:'beastmaster',playhead:{time:1832,focus:'beastmaster'}});
  expect(decodeURIComponent(page.url())).not.toContain('留吼');
  expect(await page.evaluate(()=>JSON.stringify([history.state,localStorage,sessionStorage]))).not.toContain('留吼');
  await inspectSurface(page,'.rd-rail');
  await capture(page,info,'02-answer');
  await chat.locator('.rd-answer-jump').click();
  await expect(clock).toHaveValue('1825');
  await chat.locator('.rd-pointers .rd-stamp').click();
  await expect(clock).toHaveValue('1832');
  await chat.locator('.rd-dismiss').click();
  await expect(chat.locator('.rd-resume')).toContainText(question);
  await desk.locator('.rd-tools button').first().click();
  const lineup=desk.locator('.rd-lineup');
  await expect(lineup.getByRole('button',{name:'幻影刺客'})).toContainText('1,171');
  await lineup.getByRole('button',{name:'幻影刺客'}).click();
  await expect(desk.locator('.rd-me')).toContainText('回到兽王');
  await chat.locator('.rd-resume').click();
  await expect(chat.locator('.ag-answer')).toBeVisible();
  await chat.locator('.rd-answer-jump').click();
  await chat.getByRole('button',{name:'我当时想…'}).click();
  await expect(chat.locator('.rd-attachment')).toContainText('30:32');
  await expect(clock).toHaveValue('1825');
  const draft=chat.getByRole('textbox');
  await expect(draft).toHaveValue('');
  await chat.getByRole('button',{name:'先救队友'}).click();
  await expect(draft).toHaveValue(/那波我其实是想先救队友/);
  await expect(draft).not.toBeFocused();
  await inspectSurface(page,'.rd-intents');
  await capture(page,info,'08-intent');
  expect(messages).toHaveLength(1);
  await chat.getByRole('button',{name:'提问',exact:true}).click();
  await expect.poll(()=>messages.length).toBe(2);
  expect(messages[1].question).toContain('那波我其实是想先救队友');
  expect(messages[1].playhead).toEqual(messages[0].playhead);
  await expect(chat.locator('.ag-answer')).toHaveCount(2);
  await expect(chat.locator('.ag-answer').last()).toContainText('回头的方向是对的');
  await expect(clock).toHaveValue('1825');
  expect(writes).toEqual(Array(2).fill('/api/agent/'+game+'/chat'));
});

test('a shared clock and a new moment after closing chat both offer choices without typing',async({page})=>{
  const {desk,clock,chat,url,messages,writes}=await study(page);
  await page.goto(url+'&t=1832');
  await expect(clock).toHaveValue('1832');
  await chat.getByRole('button',{name:'我当时想…'}).click();
  await chat.getByRole('button',{name:'先救队友'}).click();
  await expect(chat.locator('.rd-attachment')).toContainText('30:32');
  expect(writes).toEqual([]);
  await chat.getByRole('button',{name:'提问',exact:true}).click();
  await expect(chat.locator('.ag-answer')).toContainText('回头的方向是对的');
  expect(messages[0].playhead).toMatchObject({time:1832,focus:'beastmaster'});
  await chat.locator('.rd-answer-jump').click();
  await expect(clock).toHaveValue('1825');
  await chat.locator('.rd-dismiss').click();
  await expect(desk.locator('.rd-resume')).toContainText('想先救队友');
  await chat.getByRole('button',{name:'这波能拿什么？'}).click();
  await expect(chat.locator('.rd-attachment')).toContainText('30:25');
  await expect(chat.getByRole('textbox')).toHaveValue(/兵线/);
  expect(messages).toHaveLength(1);
});

test('a match ID alone opens the win plan, a good decision and an alternative in this match',async({page},info)=>{
  const {desk,clock,chat,writes}=await study(page);
  await page.goto('/?lang=zh&internal=1');
  const lookup=page.locator('.hp-top input').first();
  await lookup.fill(game);
  await lookup.press('Enter');
  await expect(desk.locator('.rd-entry')).toContainText('25:06');
  await expect(clock).toHaveValue('1506');
  await expect(chat.getByRole('textbox')).toHaveValue('');
  await expect(desk.locator('.rd-notes .rd-tempo')).toHaveCount(2);
  await expect(desk.locator('.rd-notes')).toContainText('保住斯温守高地');
  await expect(desk.locator('.rd-notes')).toContainText('这次吼斧王值');
  await expect(desk.locator('.rd-notes')).toContainText('这吼要留给幻刺吗');
  await expect(page.locator('body')).not.toContainText(/下局练|下一局|下局只|练什么|军令|做练习/);
  const routes=desk.locator('.rd-routes button');
  await expect(routes).toHaveText(['这局怎么赢','哪里做得好','哪里可以改']);
  await expect(routes.first()).toHaveAttribute('aria-pressed','true');
  await inspectSurface(page,'.rd-opening');
  await capture(page,info,'03-opening');
  await desk.locator('.rd-tools button').first().click();
  const lineup=desk.locator('.rd-lineup');
  await expect(lineup.locator('em')).toHaveText('复盘视角');
  await expect(lineup).toContainText('距兽王');
  await expect(lineup).not.toContainText('距你');
  await capture(page,info,'11-spectator');
  await lineup.locator('header > button').click();
  await routes.nth(1).click();
  await expect(desk.locator('.rd-example')).toContainText('这次吼斧王值。天怒能接大');
  await expect(desk.locator('.rd-compare')).toContainText('39:10');
  await inspectSurface(page,'.rd-example');
  await capture(page,info,'04-good');
  await desk.locator('.rd-compare').click();
  await expect(desk.locator('.rd-chapter')).toContainText('天怒还没活');
  await expect(desk.locator('.rd-contrast')).toContainText('天怒能接大');
  await expect(desk.locator('.rd-contrast time')).toHaveText('33:27');
  await inspectSurface(page,'.rd-contrast');
  await capture(page,info,'09-compare');
  await desk.locator('.rd-contrast button').click();
  await expect(routes.nth(1)).toHaveAttribute('aria-pressed','true');
  await expect(desk.locator('.rd-example')).toContainText('这次吼斧王值。天怒能接大');
  await desk.locator('.rd-compare').click();
  await desk.locator('.rd-kicker .rd-back').last().click();
  await routes.last().click();
  await expect(desk.locator('.rd-example .rd-task')).toContainText('喊“天怒靠我”，自己也往他那边走。');
  await expect(clock).toHaveValue('1825');
  await inspectSurface(page,'.rd-example');
  await capture(page,info,'05-adjust');
  await desk.locator('.rd-alternates button').nth(1).click();
  await expect(desk.locator('.rd-example')).toContainText('35:56');
  await routes.first().click();
  await expect(clock).toHaveValue('1506');
  await chat.getByRole('button',{name:'这波能拿什么？'}).click();
  const draft=chat.getByRole('textbox');
  await expect(draft).toHaveValue(/兵线/);
  await draft.fill('能不能先推中线再走？');
  await expect(chat.locator('.rd-attachment')).toContainText('25:06');
  expect(writes).toEqual([]);
});

for(const lang of ['en','zh','ru','es']) test('compare both lineups and return to a surviving setup · '+lang,async({page},info)=>{
  const {desk,clock,url,writes}=await study(page,lang);
  await page.goto(url);
  await expect(desk.locator('.rd-entry')).toBeVisible();
  await desk.locator('.rd-tools button').first().click();
  const lineup=desk.locator('.rd-lineup');
  await expect(lineup.locator(':scope > div > button')).toHaveCount(10);
  await inspectSurface(page,'.rd-lineup');
  await capture(page,info,'06-lineup-'+lang);
  await lineup.locator('header div button').last().click();
  await expect(lineup.locator('aside')).toHaveCount(1);
  await lineup.locator('summary').click();
  await expect(lineup.locator('li')).toHaveCount(2);
  await inspectSurface(page,'.rd-lineup');
  await capture(page,info,'07-roles-'+lang);
  await lineup.locator('header > button').click();
  // The two coach decisions and their causes remain available without
  // opening the conversation in every language and on a narrow phone.
  if (info.project.name.startsWith('mobile')) await page.setViewportSize({width:320,height:720});
  await page.evaluate(()=>localStorage.setItem('dota2ai.theme','dark'));
  await page.reload();
  const routes=desk.locator('.rd-routes button');
  await expect(page.locator('.cx').first()).toHaveAttribute('data-theme','dark');
  await expect(routes).toHaveCount(3);
  expect(await routes.evaluateAll(all=>new Set(all.map(b=>b.getBoundingClientRect().top)).size)).toBe(1);
  await routes.nth(1).click();
  await expect(desk.locator('.rd-alternates button').first()).toHaveText('33:27');
  await inspectSurface(page,'.rd-opening');
  await routes.last().click();
  await expect(clock).toHaveValue('1825');
  await inspectSurface(page,'.rd-opening');
  await capture(page,info,'10-dark-'+lang);
  await desk.locator('.rd-starters button').last().click();
  const intents=desk.locator('.rd-intents');
  await expect(intents.locator('button[aria-pressed]')).toHaveCount(5);
  await intents.locator('button').nth(1).click();
  await inspectSurface(page,'.rd-intents');
  await intents.locator('button').last().click();
  await expect(desk.locator('.ag-chat-form textarea')).toHaveValue('');
  await routes.first().click();
  await desk.locator('.rd-plays button').nth(2).click();
  await expect(desk.locator('.rd-setup')).toContainText('30:25');
  await desk.locator('.rd-setup').click();
  await expect(clock).toHaveValue('1825');
  await expect(desk.locator('.rd-chapter')).toContainText('30:25');
  expect(writes).toEqual([]);
});

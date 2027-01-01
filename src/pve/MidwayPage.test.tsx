// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { bindAccount, clearLocalIdentity, exportUserData, getUserState, importUserData, toggleMidwayClear } from '../user/userStore';
import { CHECKED_ON, catalog, choicesFor, clearsFor, drillFor, exchange, heroDrillsFor, heroes, labels, n5Meta, souvenirFor, tactics } from './guide';
import { MIDWAY } from '../../lib/agent/midway/event.js';
import { battlesFor, equipmentRecord } from './combat';
import { T } from './ui';
import { resetN5HeroesForTests } from './n5HeroesStore';
import { MidwayPage } from './MidwayPage';
import { setByokKey } from '../agent/byokStore';

const id = '9139904700';
const record = {
  id, win: true, difficulty: null, parsed: true, duration: 2262, canSupplement: true,
  players: ['axe', 'sniper', 'lina', 'mars'].map(hero => ({
    hero, level: 27, deaths: hero === 'sniper' ? 8 : null, spent: null, items: null, skills: null,
    fights: hero === 'sniper' ? [{ boss: '科里奥克奇', dealt: 63873, taken: null, deaths: [2117] }] : null,
    purchases: null, souvenirs: null,
  })),
};
const advice = '天黑先跟灯走。';
const sendFrames = (frames: object[]) => new Response([...frames, { done: true }].map(f => 'data: ' + JSON.stringify(f) + '\n\n').join(''),
  { headers: { 'Content-Type': 'text/event-stream' } });
const reply = () => sendFrames([{ evidence: [{ kind: 'guide', label: '安可', detail: '先找灯。' }] }, { text: advice }]);
const sampleGuideMarkdown = (hero: string, lang: string) => (lang === 'zh'
  ? [
      `## 核心定调与开局决策\n- ${hero} 开局优先实测高胜率纪念品。`,
      `## 终局出装与逐件词条强化思路\n- 代达罗斯之殇（3孔）配装备属性；瑞斯图尔的奉献（6孔）放核心强化配稀有/传说强化增幅。`,
      `## 前期过渡、加点与核心强化抓位\n- 前两幕稳拿核心技能强化。`,
      `## 局外点数与木偶王/安可通关剧本\n- 40 点均衡推进，木偶王按保命装躲关键招。`,
    ].join('\n\n')
  : [
      `## Core Gameplan & Opening Souvenirs\n- ${hero} opening plan.`,
      `## Endgame Build & Per-Item Socket / Augment Plan\n- Daedalus (3 sockets) with Item Stats; 6-socket container with Augment Amplification.`,
      `## Early Buys, Skill Order & Core Augments\n- Standard N5 skill order.`,
      `## Strange Exchange & Cogliacci Finale / Encore Plan\n- 40-point balanced allocation.`,
    ].join('\n\n'));
const cachedGuideResponse = (url: string) => {
  const m = url.match(/^\/api\/pve\/guide\/([a-z_]+)\?lang=([a-z]+)/);
  if (!m) return null;
  const [, hero, lang] = m;
  return Response.json({
    status: 'hit',
    guide: {
      cached: true,
      version: 24,
      hero,
      lang,
      text: sampleGuideMarkdown(hero, lang),
      evidence: [{ kind: 'sample', label: `${hero} · N5`, detail: '25,791 runs' }],
      generated_at: '2026-12-21T10:00:00Z',
      turn_manifest: 'v1.mock.sig',
    },
  });
};
const defaultTransport = async (url: string, _init?: RequestInit) => {
  const cached = cachedGuideResponse(url);
  if (cached) return cached;
  return Response.json({ code: 'failed' }, { status: 502 });
};
const transport = vi.fn(defaultTransport);
let reset: () => void;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  transport.mockImplementation(defaultTransport);
  reset = configureDota2AiRuntime({ apiFetch: transport });
});
afterEach(() => {
  cleanup();
  reset();
  resetN5HeroesForTests();
  transport.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const mount = (query = 'lang=zh') => render(
  <MemoryRouter initialEntries={['/pve?' + query]}><I18nProvider><MidwayPage /></I18nProvider></MemoryRouter>,
);
const element = (s: string) => {
  const node = document.querySelector<HTMLElement>(s);
  if (!node) throw new Error('No element matching ' + s);
  return node;
};
const body = (n: number) => JSON.parse(transport.mock.calls[n][1]!.body as string);
const change = (s: string, value: string) => fireEvent.change(element(s), { target: { value } });
const tab = (name: string) => fireEvent.click(within(element('.mw-tabs')).getByText(name));
const roster = () => Array.from(document.querySelectorAll<HTMLElement>('.mw-pick .mw-tile'));
const team = () => Array.from(document.querySelectorAll<HTMLElement>('.mw-team .mw-tile'));

describe('Midway of Madness · Agent-Core N5 Guide Stage', () => {
  it('a missing public guide cannot silently charge a newly saved key',async()=>{
    let release!:()=>void;
    const pending=new Promise<void>(resolve=>{release=resolve;});
    transport.mockImplementation(async(url:string)=>{
      if(url.startsWith('/api/pve/guide/')){
        await pending;
        return Response.json({status:'miss'});
      }
      return sendFrames([{text:sampleGuideMarkdown('军团指挥官','zh')}]);
    });
    mount('hero=legion_commander&lang=zh');
    await waitFor(()=>expect(transport).toHaveBeenCalled());
    await act(async()=>{
      setByokKey(['sk','local','0'.repeat(16),'7890'].join('-'),true);
      release();
    });
    const btn=await screen.findByRole('button',{name:'生成攻略'});
    const posts=()=>transport.mock.calls.filter(([u,init])=>u==='/api/pve/guide' && init?.method==='POST');
    expect(posts()).toHaveLength(0);
    expect((element('.mw-data-drawer') as HTMLDetailsElement).open).toBe(true);
    fireEvent.click(btn);
    await waitFor(()=>expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));
    expect(posts()).toHaveLength(1);
    expect(new Headers(posts()[0][1]?.headers).has('X-DeepSeek-Api-Key')).toBe(true);
  });
  it('loads the banner and Valve icons from the public site inside a desktop DSH panel', async () => {
    reset = configureDota2AiRuntime({ surface: 'dsh', apiFetch: transport });
    mount();
    await waitFor(() => expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));
    expect(element('.mw-banner img').getAttribute('src')).toBe('https://dota2.ai/midway-22899be7.png');
    expect(element('.mw-banner a[href="https://miluantujian.com/#home"]')).toBeTruthy();
    // Open the raw N5 Telemetry Drawer to inspect Valve icons served from the public site
    fireEvent.click(element('.mw-data-drawer > summary'));
    for (const sel of ['.mw-sv-rank-list', '.mw-item-grid', '.mw-level-bar']) {
      expect(element(sel + ' .mw-art').style.backgroundImage).toContain('https://dota2.ai/midway-icons-');
    }
  });

  it.each(['en', 'zh', 'ru', 'es'] as const)('renders cached 4-section Agent N5 guide as primary stage in %s (no docked chat sidebar) and keeps full raw telemetry in drawer', async (lang) => {
    mount('hero=legion_commander&lang=' + lang);
    const s = n5Meta.heroSummary('legion_commander', lang)!;
    expect(screen.getByRole('heading', { name: MIDWAY.title[lang] })).toBeTruthy();
    expect(element('.mw-banner img').getAttribute('src')).toBe('/midway-22899be7.png');
    expect(element('.mw-hero h2').textContent).toBe(s.hero);
    expect(element('.mw-n5-pill').textContent).toContain(`#${s.rank}`);
    expect(element('.mw-n5-pill').textContent).toContain(`${s.win_rate_pct}%`);
    // Agent-authored 4-section guide loads instantly from cache (Section 2 highlighted for items & sockets)
    await waitFor(() => expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));
    expect(document.querySelectorAll('.mw-ag-card')[1].getAttribute('data-highlight')).toBe('1');
    // Docked Co-Pilot sidebar is hidden on the guide stage (Agent Guide IS the primary stage)
    expect(element('.mw-copilot').hasAttribute('hidden')).toBe(true);
    // Raw N5 Telemetry Drawer houses complete measured data without chat-button spam
    expect(element('.mw-sv-rank-row strong').textContent).toBe(s.opening_souvenirs[0].name);
    expect(element('.mw-item-grid').textContent).toContain(s.final_items[0].name);
    expect(document.querySelectorAll('.mw-socket-pill').length).toBeGreaterThanOrEqual(6);
    expect(document.querySelectorAll('.mw-item-aug-card')).toHaveLength(4);
    expect(document.querySelectorAll('.mw-level-bar li')).toHaveLength(15);
    expect(document.querySelectorAll('.mw-aug-list li')).toHaveLength(8);
    expect(roster()).toHaveLength(heroes.length);
    expect(roster()[0].textContent).toContain('#1');
    expect(roster()[1].textContent).toContain('#2');
    // Only the read-only cache GET ran (zero LLM POST calls)
    expect(transport.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('streams live Agent guide on cache miss, supports inline follow-up carrying turn_manifest, and auto-expands raw drawer when offline', async () => {
    transport.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/pve/guide/legion_commander')) return Response.json({ status: 'miss' });
      if (url === '/api/pve/guide' && init?.method === 'POST') {
        return sendFrames([
          { step: { tool: 'pve_hero_guide', args: { hero: 'legion_commander' }, about: '军团指挥官' } },
          { evidence: [{ kind: 'sample', label: '军团指挥官 · 装备词条强化 (N5)', detail: '强化增幅 42.8%/73.7%' }] },
          { delta: sampleGuideMarkdown('军团指挥官', 'zh') },
          { turn_manifest: 'v1.live.manifest' },
        ]);
      }
      if (url === '/api/pve/chat' && init?.method === 'POST') return reply();
      return Response.json({ code: 'failed' }, { status: 502 });
    });

    mount('hero=legion_commander&lang=zh');
    await waitFor(() => expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));
    expect(element('.mw-ag-evidence').textContent).toContain('1');
    // Inline follow-up sends guide context + turn_manifest to /api/pve/chat
    change('.mw-ag-follow-form input', '二幕斯温怎么保命？');
    fireEvent.submit(element('.mw-ag-follow-form'));
    await waitFor(() => expect(element('.mw-ag-turns').textContent).toContain(advice));
    const chatCall = transport.mock.calls.find(([u, init]) => u === '/api/pve/chat' && init?.method === 'POST')!;
    const chatBody = JSON.parse(chatCall[1]!.body as string);
    expect(chatBody.history[0].turn_manifest).toBe('v1.live.manifest');

    // Offline / unavailable guide auto-expands the raw N5 Data Drawer so full telemetry stays accessible
    cleanup();
    transport.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/pve/guide/')) return Response.json({ status: 'miss' });
      return Response.json({ code: 'unavailable' }, { status: 503 });
    });
    mount('hero=sniper&lang=zh');
    await waitFor(() => expect(element('.mw-ag-error')).toBeTruthy());
    expect((element('.mw-data-drawer') as HTMLDetailsElement).open).toBe(true);
  });

  it('detects fatal anti-synergy live in drop picker and rewrites the entire Agent guide for the customized run', async () => {
    transport.mockImplementation(async (url: string, init?: RequestInit) => {
      const cached = cachedGuideResponse(url);
      if (cached) return cached;
      if (url === '/api/pve/guide' && init?.method === 'POST') {
        return sendFrames([
          { evidence: [{ kind: 'guide', label: '致命负协同', detail: '蛇发女妖宝石 + 虚无之矛' }] },
          { text: '## 核心定调与开局决策\n- 严禁同时拿蛇发女妖宝石与虚无之矛。\n\n## 终局出装与逐件词条强化思路\n- 按本局定制。' },
        ]);
      }
      return Response.json({ code: 'failed' }, { status: 502 });
    });
    mount('lang=zh&hero=snapfire');
    await waitFor(() => expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));

    // Tick Gorgon's Gem + Nothl Spear -> instant deterministic fatal red alert + Rewrite button
    fireEvent.click(element('.mw-drop-arbiter > summary'));
    const drops = within(element('.mw-drop-arbiter'));
    fireEvent.click(drops.getByRole('button', { name: '蛇发女妖宝石' }));
    fireEvent.click(drops.getByRole('button', { name: '虚无之矛' }));
    expect(element('.mw-anti-alert').textContent).toContain('蛇发女妖宝石 + 虚无之矛');

    // Click "按本局条件让 Agent 重写攻略" -> sends POST /api/pve/guide with roll
    fireEvent.click(drops.getByRole('button', { name: /按本局条件让 Agent 重写攻略/ }));
    await waitFor(() => expect(element('.mw-ag-stage').textContent).toContain('严禁同时拿蛇发女妖宝石与虚无之矛'));
    const postCall = transport.mock.calls.find(([u, init]) => u === '/api/pve/guide' && init?.method === 'POST')!;
    expect(JSON.parse(postCall[1]!.body as string).roll).toEqual(['gorgons_gem', 'berserkers_blood']);

    // Expand Valve official SouvenirNote tooltip inside raw data drawer
    fireEvent.click(element('.mw-data-drawer > summary'));
    fireEvent.click(element('.mw-sv-rank-row .mw-sv-rank-btn'));
    const svKey = element('.mw-sv-rank-detail .mw-sv').dataset.souvenir!;
    expect(element('.mw-sv-rank-detail .mw-sv-text').textContent).toBe(souvenirFor(svKey, 'zh')!.text);
  });

  it('shows automatic lifesteal pool alerts for Hoodwink/Muerta and hides them for Techies, plus searches antique recipes & jumps to socket tools', async () => {
    mount('lang=zh&hero=hoodwink');
    await waitFor(() => expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));
    expect(element('.mw-pool-alert').textContent).toContain('没有任何物理或法术吸血装');

    fireEvent.click(roster().find(tile => tile.textContent?.includes('琼英碧灵'))!);
    await waitFor(() => expect(element('.mw-pool-alert').textContent).toContain('没有撒旦之邪力'));
    expect(element('.mw-pool-alert').textContent).toContain('骑士剑');

    fireEvent.click(roster().find(tile => tile.textContent?.includes('工程师'))!);
    expect(document.querySelector('.mw-pool-alert')).toBeNull();

    // Switch to Sniper, open Raw Data Drawer, search antique recipes, and jump to Socket Tools & NPCs
    fireEvent.click(roster().find(tile => tile.textContent?.includes('狙击手'))!);
    fireEvent.click(element('.mw-data-drawer > summary'));
    fireEvent.click(element('.mw-recipe-finder > summary'));
    expect(document.querySelectorAll('.mw-recipe-list li')).toHaveLength(12);
    change('.mw-recipe-body input', '魔龙枪');
    expect(element('.mw-recipe-list').textContent).toContain('弩炮');
    expect(element('.mw-recipe-list').textContent).toContain('魔力箭袋 + 魔龙枪');
    fireEvent.click(within(element('.mw-item-aug-panel')).getByRole('button', { name: /镶嵌工具与 NPC 价目/ }));
    expect(element('.mw-inrun-card')).toBeTruthy();
  });

  it('filters roster by nickname or role, marks a clear locally and moves on to an uncleared hero', async () => {
    mount('hero=axe&lang=zh');
    await waitFor(() => expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));
    change('.mw-roster .mw-search input', '火枪');
    expect(roster()).toHaveLength(1);
    fireEvent.keyDown(element('.mw-roster .mw-search input'), { key: 'Enter' });
    expect(element('.mw-hero h2').textContent).toBe('狙击手');
    fireEvent.click(element('.mw-mark'));
    expect(getUserState().midwayN5).toEqual([35]);
    expect(element('.mw-progress progress').getAttribute('value')).toBe('1');
    fireEvent.click(element('.mw-check input'));
    expect(roster()).toHaveLength(0);
    fireEvent.click(screen.getByText(T.next.zh));
    expect(element('.mw-mark').getAttribute('aria-pressed')).toBe('false');
    change('.mw-roster .mw-search input', '');
    change('.mw-filters select', 'damage');
    expect(roster()).toHaveLength(heroes.filter(h => h.role === 'damage' && h.id !== 35).length);
  });

  it('keeps progress locally for guests and merges it through export without losing other account state', () => {
    toggleMidwayClear(35);
    expect(getUserState().tier).toBe('guest');
    const snapshot = exportUserData();
    expect(snapshot.midwayN5).toEqual([35]);
    toggleMidwayClear(35);
    expect(getUserState().midwayN5).toBeUndefined();
    bindAccount('12345678');
    toggleMidwayClear(2);
    importUserData({ ...snapshot, midwayN5: [35, '35', 9999, -1, 2, 35, null] });
    expect(getUserState()).toMatchObject({ primaryAccountId: '12345678', midwayN5: [2, 35] });
    clearLocalIdentity();
    expect(getUserState().midwayN5).toBeUndefined();
  });

  it('keeps verified N5 clear replays with skills, early buys and boss-contact sockets tied to one run', () => {
    mount('lang=zh&hero=sniper&roll=lightning_hands');
    const run = () => element('.mw-clear-path');
    const skills = () => Array.from(run().querySelectorAll('.mw-case-route > ol li'), n => n.textContent?.slice(1));
    expect(run().textContent).toContain('#9142007800');
    expect(skills()).toEqual(['榴霰弹', '爆头', '榴霰弹', '爆头', '榴霰弹', '暗杀']);
    const icons = () => Array.from(run().querySelectorAll('.mw-skill .mw-art'), n => n.getAttribute('data-icon'));
    expect(icons()).toEqual(['a-5154', 'a-13073', 'a-5154', 'a-13073', 'a-5154', 'a-12020']);
    fireEvent.click(within(element('.mw-case-pick')).getByRole('button', { name: '训练瞄准镜' }));
    expect(skills()).toEqual(['暗杀', '榴霰弹', '榴霰弹', '瞄准', '榴霰弹', '暗杀']);
    expect(element('.mw-unlock').textContent).toContain('暗杀');
    expect(element('.mw-first-buys').textContent).toContain('2:41 攻击之爪 → 4:47 吸血面具 → 7:19 治疗指环');
    // Inspect sockets across boss contacts
    expect(element('.mw-clear-path .mw-contact [aria-pressed=true]').textContent).toContain('36:30');
    expect(element('.mw-clear-path .mw-dmg-line').textContent).toMatch(/暗杀47,?864/);
    fireEvent.click(element('.mw-clear-path .mw-contact button:first-child'));
    expect(element('.mw-clear-path .mw-dmg-line').textContent).toContain('来源未标明');
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('Midway Clean 3-Desk In-Run Hub (Bosses, NPCs/Tools, Exchange)', () => {
  const click = (s: string) => fireEvent.click(element(s));
  const press = (s: string, text: string) => fireEvent.click(within(element(s)).getByText(text));
  const input = () => (element('.mw-talk textarea') as HTMLTextAreaElement).value;

  it('auto-routes ?boss=sven to Bosses desk, calculates exact N5 survival math and withholds unpriced cleave wave', () => {
    mount('lang=zh&hero=sniper&boss=sven&attack=constructor');
    expect(element('.mw-stage-bar [aria-pressed=true]').textContent).toBe('第二幕首领');
    expect(element('.mw-escape').textContent).toContain('跳刀');
    click('.mw-hit-check summary');
    change('.mw-hit-check input', '1800');
    change('.mw-hit-check label:last-child input', '40');
    expect(element('.mw-hit-check output').textContent).toContain('预计掉血 1638 · 剩余生命 162');
    change('.mw-hit-check input', '1638');
    expect(element('.mw-hit-check output').getAttribute('data-lethal')).toBe('true');
    press('.mw-attack-list', '风暴之拳');
    expect(element('.mw-escape').textContent).toContain('BKB');
    expect(element('.mw-hit-check summary').textContent).toContain('1090');
    press('.mw-attack-list', '直线剑气');
    expect(element('.mw-attack-panel').textContent).toContain('44 次');
    expect(document.querySelector('.mw-hit-check')).toBeNull();
    click('.mw-encounter .mw-text');
    expect(input()).toContain('斯温 · 直线剑气');
    expect(transport).not.toHaveBeenCalled();
  });

  it('routes ?move=wheels&phase=encore and ?room=combat_11_primal_beast directly into Bosses desk', () => {
    mount('lang=zh&hero=sniper&move=wheels&phase=encore');
    expect(element('.mw-stage-bar [aria-pressed=true]').textContent).toBe('安可');
    expect(element('.mw-hit-check summary').textContent).toContain('纯粹 · 单次基础伤害 2000');
    expect(document.querySelectorAll('.mw-hit-check input')).toHaveLength(1);
    expect(element('.mw-escape').textContent).toContain('吹风');
    press('.mw-stage-bar', '小怪关');
    press('.mw-rooms', '第三幕');
    press('.mw-room-table', '原始兽');
    expect(element('.mw-room-advice').textContent).toContain('冲锋有两段');
    expect(transport).not.toHaveBeenCalled();
  });

  it('renders InRunAgentCard on the NPCs/Tools desk and dispatches 1-click AI Co-Pilot prompt', async () => {
    transport.mockResolvedValueOnce(reply());
    mount('lang=zh&hero=legion_commander&tab=points&desk=inrun');
    const card = element('.mw-inrun-card');
    expect(transport).not.toHaveBeenCalled();
    expect(card.textContent).toContain('1,500g');
    expect(card.textContent).toContain('3,125g');
    expect(card.textContent).toContain('0%');
    expect(card.querySelector('a[href="https://miluantujian.com/#home"]')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: '15 位局内 NPC' }));
    expect(card.textContent).toContain('破烂王');
    expect(card.textContent).toContain('复印哥');
    fireEvent.click(within(card).getByRole('button', { name: /7 位任务 NPC/ }));
    expect(card.textContent).toContain('波戈');

    fireEvent.click(within(card).getByRole('button', { name: '致命负协同避坑' }));
    expect(card.textContent).toContain('蛇发女妖宝石 + 虚无之矛');
    fireEvent.click(card.querySelector('.mw-inrun-ask')!);
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
    expect(body(0).question).toContain('蛇发女妖宝石');
  });

  it('plans 0-146 Strange Exchange points on Exchange desk, handles rapid state changes and calculates shop reroll budget', async () => {
    transport.mockResolvedValueOnce(reply());
    mount('lang=zh&hero=sniper&tab=points&points=6&goal=fortune');
    expect(element('.mw-exchange-summary').textContent).toContain('6 / 6');
    expect(element('.mw-allocation').textContent).toContain('传说');
    act(() => {
      fireEvent.click(within(element('.mw-goal-pick')).getByRole('button', { name: exchange.goals.shop.zh }));
      change('.mw-exchange-controls input', '7');
    });
    expect(element('.mw-goal-pick button[aria-pressed=true]').textContent).toBe(exchange.goals.shop.zh);
    expect(element('.mw-exchange-summary').textContent).toContain('6 / 7');
    expect(element('.mw-exchange-card').textContent).toContain('34');
    // Shop reroll budget calculator
    change('.mw-calc-grid label:nth-child(1) input', '2000');
    change('.mw-calc-grid label:nth-child(2) input', '2200');
    expect(element('.mw-calc-out').textContent).toContain('300');
    change('.mw-calc-grid label:nth-child(1) input', '2500');
    expect(element('.mw-calc-out').textContent).toContain('200');
    // Ask AI about point plan
    fireEvent.click(element('.mw-exchange-card .mw-text'));
    expect(input()).toContain(exchange.goals.shop.zh);
    fireEvent.submit(element('.mw-talk form'));
    await screen.findByText(advice);
    expect(body(0)).toMatchObject({ mode: 'ask', hero: 'sniper', choice: { points: 7, goal: 'shop' } });
  });

  it('uses .mw panel width (not viewport) in openCoach so narrow DSH panels switch to Ask tab while wide panels stay docked', () => {
    mount('lang=zh&hero=sniper&tab=points&points=40');
    const mwNarrow = element('.mw');
    vi.spyOn(mwNarrow, 'getBoundingClientRect').mockReturnValue({
      width: 440, height: 800, top: 0, left: 0, right: 440, bottom: 800, x: 0, y: 0, toJSON: () => ({}),
    });
    fireEvent.click(element('.mw-exchange-card .mw-text'));
    expect(element('.mw-deck').getAttribute('data-view')).toBe('ask');
    expect(element('.mw-copilot').classList.contains('is-full')).toBe(true);

    cleanup();
    mount('lang=zh&hero=sniper&tab=points&points=40');
    const mwWide = element('.mw');
    vi.spyOn(mwWide, 'getBoundingClientRect').mockReturnValue({
      width: 1200, height: 800, top: 0, left: 0, right: 1200, bottom: 800, x: 0, y: 0, toJSON: () => ({}),
    });
    fireEvent.click(element('.mw-exchange-card .mw-text'));
    expect(element('.mw-deck').getAttribute('data-view')).toBe('points');
    expect(element('.mw-copilot').classList.contains('is-docked')).toBe(true);
    expect((element('.mw-talk textarea') as HTMLTextAreaElement).value).toContain('40');
  });
});

describe('Midway AI Co-Pilot, Run Review & Live .dem Audit', () => {
  it('keeps a refused run question editable and clears the limit only on an explicit resend',async()=>{
    transport.mockResolvedValueOnce(Response.json({code:'caller_daily_cap',retryAfterSec:130},{status:429}));
    mount('lang=zh&tab=ask&hero=sniper');
    const q='二幕怎么站位？';
    change('.mw-talk textarea',q);
    fireEvent.submit(element('.mw-talk form'));
    const warning=await screen.findByRole('alert');
    expect(warning.textContent).toContain('免费提问次数已用完');
    expect(warning.querySelector('time')).toBeTruthy();
    expect((element('.mw-talk textarea') as HTMLTextAreaElement).value).toBe(q);
    expect(transport).toHaveBeenCalledTimes(1);
    transport.mockResolvedValueOnce(reply());
    fireEvent.submit(element('.mw-talk form'));
    await screen.findByText(advice);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('keeps a cached PvE guide visible after a balance refusal on its follow-up',async()=>{
    transport.mockImplementation(async(url:string)=>cachedGuideResponse(url) ?? sendFrames([{error:'byok_insufficient_balance',retry_in_sec:123}]));
    mount('hero=legion_commander&lang=zh');
    await waitFor(()=>expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));
    change('.mw-ag-follow-form input','先点什么？');
    fireEvent.submit(element('.mw-ag-follow-form'));
    const alert=await screen.findByRole('alert');
    expect(alert.textContent).toContain('你的模型账户余额不足');
    expect(alert.querySelector('time')).toBeNull();
    expect((element('.mw-ag-follow-form input') as HTMLInputElement).value).toBe('先点什么？');
    expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4);
  });
  it('defaults to Legion Commander (#2 67%), syncs 40/80 runbar with Agent guide rewrite & docked Co-Pilot on In-Run Hub, and renders quick N5 FAQ offline', async () => {
    transport.mockImplementation(async (url: string, init?: RequestInit) => {
      const cached = cachedGuideResponse(url);
      if (cached) return cached;
      if (url === '/api/pve/guide' && init?.method === 'POST') return sendFrames([{ text: sampleGuideMarkdown('神谕者', 'zh') }]);
      if (url === '/api/pve/chat' && init?.method === 'POST') return reply();
      return Response.json({ code: 'failed' }, { status: 502 });
    });
    mount('lang=zh');
    await waitFor(() => expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));
    expect(element('.mw-hero h2').textContent).toBe('军团指挥官');
    expect(transport.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    // Quick-switch to #1 Oracle via Top-5 N5 quick picks
    fireEvent.click(within(element('.mw-quick-heroes')).getByRole('button', { name: /神谕者/ }));
    expect(element('.mw-hero h2').textContent).toBe('神谕者');
    await waitFor(() => expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));

    // Switching global runbar to 80 points triggers dirty-context rewrite bar on guide tab
    fireEvent.click(within(element('.mw-runbar')).getByRole('button', { name: '80' }));
    expect(element('.mw-ag-dirty-bar')).toBeTruthy();
    fireEvent.click(within(element('.mw-ag-dirty-bar')).getByRole('button', { name: /按本局条件让 Agent 重写攻略/ }));
    await waitFor(() => expect(transport.mock.calls.some(([u, init]) => u === '/api/pve/guide' && init?.method === 'POST')).toBe(true));
    const guidePost = transport.mock.calls.find(([u, init]) => u === '/api/pve/guide' && init?.method === 'POST')!;
    expect(JSON.parse(guidePost[1]!.body as string)).toMatchObject({
      hero: 'oracle',
      points: 80,
      goal: 'balanced',
      queue: 'solo',
      stuck: 'finale_encore',
    });

    // On In-Run Hub (points tab), docked Co-Pilot stays synced to 80pt + solo + finale_encore
    tab(T.points.zh);
    expect(element('.mw-dock-brief').textContent).toContain('80');
    fireEvent.click(element('.mw-dock-cta'));
    await waitFor(() => expect(transport.mock.calls.some(([u, init]) => u === '/api/pve/chat' && init?.method === 'POST')).toBe(true));
    const chatPost = transport.mock.calls.find(([u, init]) => u === '/api/pve/chat' && init?.method === 'POST')!;
    expect(JSON.parse(chatPost[1]!.body as string)).toMatchObject({
      mode: 'ask',
      hero: 'oracle',
      choice: { points: 80, goal: 'balanced' },
      profile: { queue: 'solo', stuck: 'finale_encore' },
    });

    // Offline QuickAnswers on Ask tab (after clearing conversation) reads real N5 telemetry
    tab(T.ask.zh);
    fireEvent.click(within(element('.mw-talk')).getByRole('button', { name: '清空对话' }));
    fireEvent.click(element('.mw-faq summary'));
    expect(element('.mw-faq details[open] p').textContent).toContain(n5Meta.heroSummary('oracle', 'zh')!.opening_souvenirs[0].name);
  });

  it('aborts an inflight question on hero switch and renders Markdown pipe tables safely', async () => {
    transport.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    mount('lang=zh&tab=ask');
    change('.mw-talk textarea', '怎么打？');
    fireEvent.submit(element('.mw-talk form'));
    await waitFor(() => expect(transport).toHaveBeenCalledOnce());
    fireEvent.click(roster()[0]);
    expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();

    cleanup();
    const mdTable = [
      '### 推荐四人阵容',
      '| 英雄 | 定位 | 核心装 |',
      '| --- | --- | --- |',
      '| **军团指挥官** | 前排 | `代达罗斯之殇` |',
      '| **神谕者** | 支援 | 玲珑心 |',
    ].join('\n');
    transport.mockResolvedValueOnce(sendFrames([
      { evidence: [{ kind: 'sample', label: 'N5 实测', detail: '神谕者 70%' }] },
      { text: mdTable },
    ]));
    mount('lang=zh&tab=ask&hero=sniper');
    change('.mw-talk textarea', '给我一套阵容表');
    fireEvent.submit(element('.mw-talk form'));
    await waitFor(() => expect(document.querySelector('.mw-md-table')).toBeTruthy());
    expect(Array.from(document.querySelectorAll('.mw-md-table thead th'), th => th.textContent)).toEqual(['英雄', '定位', '核心装']);
    expect(document.querySelectorAll('.mw-md-table tbody tr')).toHaveLength(2);
  });

  it('does not infer a player or mark N5 from a win, connects attributed souvenirs to drop picker, and runs notes-only review', async () => {
    transport.mockResolvedValueOnce(Response.json(record)).mockResolvedValueOnce(Response.json({
      ...record, players: record.players.map(p => p.hero === 'sniper'
        ? { ...p, souvenirs: [{ key: 'drum_magazine', name: '弹鼓', time: 19 }] } : p),
    }));
    mount('lang=zh&hero=sniper&match=' + id);
    await waitFor(() => expect(team()).toHaveLength(4));
    change('.mw-notepad textarea', '灯圈太快');
    change('.mw-notepad label:nth-child(2) select', 'encore');
    expect(element('.mw-stage-advice').textContent).toContain(tactics.encore.zh);
    expect(element('.mw-stage-advice').textContent).toContain(heroDrillsFor('sniper', 'zh')!.escape);
    fireEvent.click(element('.mw-supplement button'));
    await screen.findByText('带入攻略对比');
    fireEvent.click(element('.mw-loadout button'));
    expect(within(element('.mw-drop-arbiter')).getByRole('button', { pressed: true, name: '弹鼓' })).toBeTruthy();
    tab(T.review.zh);
    expect((element('.mw-notepad textarea') as HTMLTextAreaElement).value).toBe('灯圈太快');
    expect(getUserState().midwayN5).toBeUndefined();

    cleanup();
    transport.mockResolvedValueOnce(reply());
    mount('lang=zh&tab=review&hero=axe');
    expect(document.querySelector('.mw-review .mw-talk')).toBeNull();
    change('.mw-notepad textarea', '我在安可时被撞');
    change('.mw-notepad select', 'N5');
    fireEvent.submit(element('.mw-review .mw-talk form'));
    await screen.findByText(advice);
    expect(body(2)).toMatchObject({
      hero: 'axe', lang: 'zh', mode: 'review', run: { id: null, notes: '我在安可时被撞', difficulty: 'N5' },
    });
    expect(JSON.stringify(localStorage)).not.toContain('我在安可时被撞');
  });

  it('displays live .dem replay verified difficulty, team audit, humanized deaths and 1-click AI deep review', async () => {
    const mdReply = () => sendFrames([
      { evidence: [{ kind: 'match', label: '狙击手 · .dem', detail: 'N5' }] },
      { text: '### 复盘结论\n\n- 24:50 未按 `黑皇杖`' },
    ]);
    const liveTraceData = {
      schema: 'dota2.ai/midway-trace@1',
      difficulty: 5,
      difficulty_label: 'N5',
      win: false,
      duration_sec: 1510,
      affix_manager_seen: true,
      warnings: [],
      hero: 'sniper',
      relics: [{ key: 'training_scope', name: '训练瞄准镜', time: 18 }],
      unattributable_relics_count: 0,
      battles: [{
        boss: 'sven', boss_name: '斯温', time: 1290, contact_t: 1290, end_t: 1410, death_t: null,
        killed: false, duration_sec: 120, hp_at_contact: 2400, max_hp_at_contact: 2400,
        items: [{ key: 'black_king_bar', sockets: [{ id: 12718, rank: null, penalty: 999999 }] }],
        damage: [{ source: 'a-12020', label: '暗杀', amount: 12000 }],
        damage_dealt_total: 12000, damage_taken_total: 2500, used: null, deaths_in_fight: 0,
      }],
      deaths: {
        total_deaths: 1,
        deaths_with_pre_death_state: 1,
        deaths_with_ready_unused_save: 1,
        items: [{
          t: 1490, clock: '24:50', boss: null, boss_name: null,
          killer: 'npc_dota_cosmic_roshan', killer_label: '寰宇肉山',
          fatal_ability: 'dark_carnival_roshan_grab_and_throw', fatal_ability_label: '肉山抓投',
          lethal_damage: 1850, damage_type: 'physical',
          pre_death_hp: 1600, pre_death_max_hp: 2400,
          ready_defensive_items: [{ key: 'black_king_bar', name: '黑皇杖' }],
          state_sample_gap_sec: 0.4,
        }],
      },
      team_audit: {
        team_boss_damage_dealt: 40000,
        boss_progression: [{ boss: 'sven', boss_name: '斯温', contact_clock: '21:22', killed: true, duration_sec: 95, team_deaths: 1 }],
        heroes: [{
          slot: 0, hero: 'sniper', hero_name: '狙击手', role: '打首领',
          total_boss_damage_dealt: 24000, boss_damage_share_pct: 60, total_boss_damage_taken: 2000,
          total_deaths: 1, deaths_with_ready_unused_save: 1, defensive_activations: 2,
          box_damage: null, clown_damage: null, has_defensive_save_at_latest_boss: true,
          held_defensive_saves: ['黑皇杖'],
          latest_boss_sockets: { boss: 'sven', boss_name: '斯温', total_items: 4, total_sockets: 6, empty_sockets: 1, penalty_count: 2, penalties: ['攻速↓'], items_missing_sockets: 0 },
        }],
        gaps: [],
      },
      gaps: [],
    };
    transport.mockResolvedValueOnce(Response.json({
      id: '9149999031', win: false, duration: 1510, parsed: true, difficulty: 'N5', canSupplement: false,
      players: [
        { hero: 'sniper', level: 22, deaths: 1, spent: 21000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'gyrocopter', level: 22, deaths: 0, spent: 21000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'snapfire', level: 22, deaths: 0, spent: 21000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'legion_commander', level: 22, deaths: 0, spent: 21000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
      ],
      replay_trace: {
        id: '9149999031', status: 'ready', stage: null, reason: null, retry_in_sec: null,
        can_parse: true, can_upload_dem: true, trace: liveTraceData, by_hero: { sniper: liveTraceData },
      },
    })).mockResolvedValueOnce(mdReply());

    mount('lang=zh&tab=review&hero=sniper&match=9149999031');
    await screen.findByText(/已完成本场 \.dem 录像解析/);
    expect(element('.mw-verified').textContent).toContain('N5');
    expect(element('.mw-dem-audit').textContent).toContain('寰宇肉山');
    expect(element('.mw-dem-audit').textContent).toContain('肉山抓投');
    expect(element('.mw-dem-audit').textContent).not.toContain('npc_dota_cosmic_roshan');
    expect(element('.mw-team-audit').textContent).toContain('60%');
    // Rankless live sockets degrade safely to unknown rarity
    fireEvent.click(screen.getByRole('button', { name: /斯温/ }));
    expect(element('.mw-socket-list').textContent).toContain('未知');
    expect(element('.mw-socket-list').textContent).toContain('#999999');

    fireEvent.click(screen.getByRole('button', { name: /AI 深度复盘本场录像/ }));
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    expect(String(transport.mock.calls[1][0])).toBe('/api/pve/chat');
    await waitFor(() => expect(element('.mw-review .mw-answer').textContent).toContain('黑皇杖'));
  });

  it('renders interactive verified equipment citations only on exact match/hero/label/detail agreement and flags newer Valve notices', async () => {
    const verifiedId = '9142103400';
    const ref = equipmentRecord({ id: verifiedId, name: '训练瞄准镜' }, '狙击手', '变体精灵', battlesFor(verifiedId, 'sniper')![1], 'zh');
    const exact = { kind: 'match', label: ref.label, detail: ref.detail };
    const frames = () => sendFrames([{ evidence: [
      exact, { ...exact, kind: 'reported' }, { ...exact, label: ref.label.replace('21:22', '21:23') },
      { ...exact, detail: ref.detail.replace('镶嵌未记录', '空孔') },
    ] }, { text: advice }]);
    transport.mockResolvedValueOnce(Response.json({ ...record, id: verifiedId, difficulty: 'N5' }))
      .mockResolvedValueOnce(frames());
    mount('lang=zh&hero=sniper&match=' + verifiedId);
    await waitFor(() => expect(team()).toHaveLength(4));
    fireEvent.submit(element('.mw-review .mw-talk form'));
    await screen.findByText(advice);
    expect(document.querySelectorAll('.mw-cited-kit')).toHaveLength(1);
    expect(element('.mw-cited-kit').closest('details')).toBeNull();
    expect(element('.mw-talk .mw-citations').hasAttribute('open')).toBe(false);
    expect(element('.mw-talk .mw-citations > summary').textContent).toContain('3');
    expect(element('.mw-cited-kit .mw-socket-list').textContent).toContain('阿哈利姆神杖');

    cleanup();
    const dayAfter = new Date(Date.parse(CHECKED_ON) + 86_400_000).toISOString().slice(0, 10);
    transport.mockResolvedValueOnce(Response.json({
      hero: 'legion_commander', canSearch: false,
      valve: { stale: false, checked: dayAfter + 'T14:00:00Z', data: [
        { title: '迷乱奇境更新', date: dayAfter, url: 'https://store.steampowered.com/news/app/570/view/689775938650508005' },
      ] },
    }));
    mount('lang=zh&tab=updates');
    await screen.findByText(/攻略核对后/);
    expect(element('.mw-updates .mw-ref a').textContent).toContain(dayAfter);
  });

  it('preserves review recall reset on stage change and never infers an attack from damage', async () => {
    transport.mockResolvedValueOnce(Response.json({
      ...record, difficulty: 'N5',
      players: record.players.map(p => p.hero === 'sniper' ? { ...p, boxDamage: 1054, clownDamage: null } : p),
    })).mockResolvedValueOnce(reply());
    mount('lang=zh&hero=sniper&match=' + id);
    await waitFor(() => expect(team()).toHaveLength(4));
    expect(element('.mw-verified').textContent).toContain('N5');
    expect(element('.mw-targets').textContent).toMatch(/1,?054/);
    expect(element('.mw-targets').textContent).toContain(labels.unknown.zh);
    change('.mw-notepad select', 'encore');
    fireEvent.click(element('.mw-recall .mw-moves button:nth-child(3)'));
    expect(element('.mw-recall .mw-ref').textContent).toContain(drillFor('rescue', 'sniper', 'zh')!.check);
    change('.mw-notepad select', 'shop');
    expect(document.querySelector('.mw-recall')).toBeNull();
    change('.mw-notepad select', 'finale');
    fireEvent.click(element('.mw-recall .mw-moves button:nth-child(3)'));
    fireEvent.submit(element('.mw-review .mw-talk form'));
    await screen.findByText(advice);
    expect(body(1).run).toMatchObject({ difficulty: null, move: 'rescue', stage: 'finale' });
  });

  it('aborts an in-flight guide follow-up when rewriting the guide so stale answers never attach to the replacement guide', async () => {
    let followSignal: AbortSignal | undefined;
    let resolveFollow!: (r: Response) => void;
    transport.mockImplementation((url: string, init?: RequestInit) => {
      const cached = cachedGuideResponse(url);
      if (cached) return Promise.resolve(cached);
      if (url === '/api/pve/chat' && init?.method === 'POST') {
        followSignal = init.signal ?? undefined;
        return new Promise<Response>((resolve) => { resolveFollow = resolve; });
      }
      if (url === '/api/pve/guide' && init?.method === 'POST') {
        return Promise.resolve(sendFrames([{ text: sampleGuideMarkdown('军团指挥官 · 80点定制', 'zh') }]));
      }
      return Promise.resolve(Response.json({ code: 'failed' }, { status: 502 }));
    });
    mount('lang=zh&hero=legion_commander');
    await waitFor(() => expect(document.querySelectorAll('.mw-ag-card')).toHaveLength(4));

    // Submit a follow-up that remains in flight
    const followInput = element('.mw-ag-follow-form input') as HTMLInputElement;
    fireEvent.change(followInput, { target: { value: '旧条件追问：斯温怎么打？' } });
    fireEvent.submit(element('.mw-ag-follow-form'));
    await waitFor(() => expect(followSignal).toBeDefined());
    expect(followSignal!.aborted).toBe(false);

    // Change run setup to 80 points and click Rewrite while follow-up is still pending
    fireEvent.click(within(element('.mw-runbar')).getByRole('button', { name: '80' }));
    fireEvent.click(within(element('.mw-ag-dirty-bar')).getByRole('button', { name: /按本局条件让 Agent 重写攻略/ }));
    expect(followSignal!.aborted).toBe(true);
    await waitFor(() => expect(element('.mw-ag-stage').textContent).toContain('军团指挥官 · 80点定制'));

    // Even if the stale follow-up promise resolves afterward, its text must never appear under the new guide
    resolveFollow(sendFrames([{ text: '不应出现的旧上下文回答' }]));
    await new Promise((r) => setTimeout(r, 20));
    expect(element('.mw-ag-stage').textContent).not.toContain('不应出现的旧上下文回答');
    expect(document.querySelectorAll('.mw-ag-turn')).toHaveLength(0);
  });

  it('preserves partial-coverage + and fight ratio markers on the Boss DMG KPI when total boss damage is null', async () => {
    const partialTrace = {
      id: '9149999044', status: 'ready', stage: null, reason: null, retry_in_sec: null,
      can_parse: false, can_upload_dem: false,
      trace: {
        schema: 'dota2.ai/midway-trace@1', difficulty: 5, difficulty_label: 'N5', win: false, duration_sec: 1400,
        affix_manager_seen: true, warnings: [], hero: 'sniper', relics: [], unattributable_relics_count: 0,
        battles: [],
        deaths: { total_deaths: 2, deaths_with_pre_death_state: 2, deaths_with_ready_unused_save: 1, items: [] },
        team_audit: {
          team_boss_damage_dealt: null,
          observed_team_boss_damage_dealt: 30000,
          boss_progression: [],
          heroes: [{
            slot: 0, hero: 'sniper', hero_name: '狙击手', role: 'DPS',
            total_boss_damage_dealt: null,
            observed_boss_damage_dealt: 18500,
            boss_damage_fights_observed: 1,
            boss_fights_total: 2,
            boss_damage_share_pct: null,
            total_boss_damage_taken: null,
            total_deaths: 2,
            deaths_with_ready_unused_save: 1,
            defensive_activations: 1,
            box_damage: null, clown_damage: null,
            has_defensive_save_at_latest_boss: true,
            held_defensive_saves: ['黑皇杖'],
            latest_boss_sockets: null,
          }],
          gaps: ['incomplete_boss_damage'],
        },
        gaps: [],
      },
    };
    transport.mockResolvedValueOnce(Response.json({
      id: '9149999044', win: false, duration: 1400, parsed: true, difficulty: 'N5', canSupplement: false,
      players: [
        { hero: 'sniper', level: 18, deaths: 2, spent: 21000, items: ['代达罗斯之殇'], itemKeys: ['greater_crit'], skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'axe', level: 18, deaths: 1, spent: 19000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'oracle', level: 17, deaths: 0, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'marci', level: 18, deaths: 1, spent: 20000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
      ],
      replay_trace: partialTrace,
    }));
    mount('lang=zh&tab=review&hero=sniper&match=9149999044');
    await screen.findByText(/已完成本场 \.dem 录像解析/);
    const kpiText = element('.mw-rev-kpis').textContent ?? '';
    expect(kpiText).toMatch(/18,?500\+/);
    expect(kpiText).toContain('1/2');
  });

  it('preserves missing boss damage in the OpenDota KPI fallback without summing null fights as zero', async () => {
    transport.mockResolvedValueOnce(Response.json({
      id: '9149999055', win: false, duration: 1500, parsed: true, difficulty: null, canSupplement: false,
      players: [
        {
          hero: 'sniper', level: 18, deaths: 2, spent: 21000, items: ['代达罗斯之殇'], itemKeys: ['greater_crit'],
          skills: null, purchases: null, souvenirs: null,
          fights: [
            { boss: '潮汐猎人', dealt: 14200, taken: 1800, deaths: null },
            { boss: '斯温', dealt: null, taken: 3200, deaths: [1100] },
          ],
        },
        {
          hero: 'axe', level: 18, deaths: 1, spent: 19000, items: null,
          skills: null, purchases: null, souvenirs: null,
          fights: [
            { boss: '潮汐猎人', dealt: null, taken: 4200, deaths: null },
          ],
        },
        { hero: 'oracle', level: 17, deaths: 0, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'marci', level: 18, deaths: 1, spent: 20000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
      ],
    }));
    mount('lang=zh&tab=review&hero=sniper&match=9149999055');
    await waitFor(() => expect(team()).toHaveLength(4));
    const sniperKpi = element('.mw-rev-kpis').textContent ?? '';
    expect(sniperKpi).toMatch(/14,?200\+/);
    expect(sniperKpi).toContain('1/2');

    // Switching to a teammate whose recorded boss fight has only dealt: null shows unknown, never 0
    fireEvent.click(within(element('.mw-team-picker')).getByRole('button', { name: /斧王/ }));
    const axeKpi = element('.mw-rev-kpis').textContent ?? '';
    expect(axeKpi).toContain(labels.unknown.zh);
    expect(axeKpi).not.toContain('0+');
  });

  it('surfaces reason-specific .dem parse failure messages (backoff countdown, expired) and building stage in LiveReplayBar', async () => {
    const baseRun = {
      id: '9163599161', win: false, duration: 469, parsed: false, difficulty: null, canSupplement: false,
      players: [
        { hero: 'sniper', level: 8, deaths: 1, spent: 4000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'gyrocopter', level: 8, deaths: 1, spent: 4000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'shredder', level: 8, deaths: 1, spent: 4000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'windrunner', level: 8, deaths: 1, spent: 4000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
      ],
    };
    transport.mockResolvedValueOnce(Response.json({
      ...baseRun,
      replay_trace: {
        id: '9163599161', status: 'failed', stage: null, reason: 'no_replay_url', retry_in_sec: 45,
        can_parse: true, can_upload_dem: true, trace: null,
      },
    }));
    mount('lang=zh&tab=review&hero=windrunner&match=9163599161');
    await screen.findByText(/约 45 秒后重试/);

    cleanup();
    transport.mockResolvedValueOnce(Response.json({
      ...baseRun,
      replay_trace: {
        id: '9163599161', status: 'failed', stage: null, reason: 'replay_gone', retry_in_sec: null,
        can_parse: true, can_upload_dem: true, trace: null,
      },
    }));
    mount('lang=zh&tab=review&hero=windrunner&match=9163599161');
    await screen.findByText(/超过 14 天过期/);

    cleanup();
    transport.mockResolvedValueOnce(Response.json({
      ...baseRun,
      replay_trace: {
        id: '9163599161', status: 'running', stage: 'building', reason: null, retry_in_sec: null,
        can_parse: true, can_upload_dem: true, trace: null,
      },
    }));
    mount('lang=zh&tab=review&hero=windrunner&match=9163599161');
    await waitFor(() => expect(element('.mw-parse-stepper li[data-state="active"]').textContent).toBe('构建审计'));
    // Review Intelligence Studio: living Digital-Human Coach reacts to parsing state, hides unrelated Top-5 hero bar, and supports Enter-to-send
    expect(element('.mw-review-stage').getAttribute('data-mood')).toBe('investigating');
    expect(element('.mw-review-stage .hc-scene-badge').textContent).toBe('构建审计');
    expect(document.querySelector('.mw-quick-heroes')).toBeNull();
    expect(document.querySelector('.mw-runbar-toggle')).toBeNull();

    transport.mockResolvedValueOnce(reply());
    // BYOK editor stays outside the conversation <form> (no nested forms)
    expect(element('.mw-composer-box').querySelector('.om-byok-bar')).toBeNull();
    expect(element('.mw-composer-foot .om-byok-bar')).toBeTruthy();

    change('.mw-composer-box textarea', '我前两波为什么会死？');
    fireEvent.keyDown(element('.mw-composer-box textarea'), { key: 'Enter' });
    await screen.findByText(advice);

    // Switching back to Guide with Voice enabled lets only the active Guide stage speak (never the hidden Review stage)
    const speak = vi.fn();
    const cancel = vi.fn();
    class FakeUtterance {
      text: string; lang = ''; pitch = 1; rate = 1;
      constructor(t: string) { this.text = t; }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    tab(T.guide.zh);
    await waitFor(() => expect(element('.mw-content').hasAttribute('hidden')).toBe(false));
    fireEvent.click(within(element('.mw-stage-coach')).getByRole('button', { name: /语音播报/ }));
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0][0].text).not.toContain('正在从 Valve .dem 录像提取');
  });
});

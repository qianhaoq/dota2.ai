// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AGENT_CLIENTS, CURSOR_INSTALL, DSH_DOWNLOAD_URL, DSH_HOST_VERSION, DSH_INSTALL, DSH_PACKAGE_NAME, DSH_PLUGIN_VERSION, DSH_RELEASE_URL, DSH_SETUP, DSH_TGZ_URL, MCP_TOOLS, MCP_URL, dshDesktopPrompt } from './accessSnippets';
import dshPackage from '../../packages/dsh/package.json';
import { checkHostCompatibility } from '../../packages/dsh/scripts/hostCompatibility.mjs';
import { DSH_PLUGIN_VERSION as publishedVersion } from '../../lib/dshRelease.js';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', setLang: () => {} }) }));
const scoreboard = vi.fn();
const recent = vi.fn(async (_id: string) => ({ account_id: 0, empty_hint: null, matches: [] as unknown[] }));
vi.mock('./api', async (orig) => ({ ...(await orig<typeof import('./api')>()), fetchScoreboard: (...a: unknown[]) => scoreboard(...a), fetchRecentMatches: (id: string) => recent(id) }));
const { CoachHome, DevelopersPage } = await import('./CoachApp');

afterEach(() => { cleanup(); scoreboard.mockReset(); recent.mockClear(); window.localStorage.clear(); });
const home = (path = '/') => render(<MemoryRouter initialEntries={[path]}><CoachHome /></MemoryRouter>);
const devs = (path = '/developers') => render(<MemoryRouter initialEntries={[path]}><DevelopersPage /></MemoryRouter>);

describe('home: coming back after the next game', () => {
  const legacyGoal = (accountId: number | null) => ({
    id: 'g1', goal: { kind: 'deaths_per10_max', max: 2, label: { en: 'At most 2 deaths per 10 minutes', zh: 'x' } },
    action: { en: 'a', zh: 'a' }, findingId: 'agent:1', fromMatch: 9091400302, fromStart: 1, accountId, heroId: 29, setAt: 1,
  });

  it('a saved friend code fetches that player\'s latest game, while stale legacy goal storage is ignored', async () => {
    window.localStorage.setItem('dota2ai.coach.goal', JSON.stringify(legacyGoal(86745912)));
    home();
    await new Promise((r) => setTimeout(r, 20));
    expect(recent).not.toHaveBeenCalled();
    cleanup(); recent.mockClear();

    window.localStorage.setItem('dota2ai.coach.account', '12345678');
    home();
    await waitFor(() => expect(recent).toHaveBeenCalledWith('12345678'));
  });

  it('zero mechanical KPIs on home: no LatestGoal prompt, creation UI, or GoalNavBadge even with stale goal storage', async () => {
    const noGoal = home();
    expect(noGoal.container.querySelector('.cx-goal-nav')).toBeNull();
    expect(screen.queryByRole('button', { name: /Make this my next-game goal|设为下局目标/ })).toBeNull();
    noGoal.unmount();
    scoreboard.mockClear();

    window.localStorage.setItem('dota2ai.coach.account', '86745912');
    window.localStorage.setItem('dota2ai.coach.goal', JSON.stringify(legacyGoal(86745912)));
    recent.mockResolvedValueOnce({
      account_id: 86745912,
      empty_hint: null,
      matches: [{
        match_id: 9099999999,
        start_time: 1795000000,
        duration: 2400,
        hero: { id: 38, en: 'Beastmaster', zh: '兽王', icon: null },
        slot: 1,
        radiant: true,
        won: true,
        kda: [8, 3, 14],
        mode: { en: 'All Pick', zh: '全英雄选择' },
        ranked: true,
      }],
    });
    const { container } = home();
    await waitFor(() => expect(screen.getByText('Beastmaster')).toBeTruthy());
    // Home latest-game card no longer renders a mechanical goal check card, fetches scoreboard, or shows GoalNavBadge.
    expect(container.querySelector('.cx-latest-goal-card')).toBeNull();
    expect(container.querySelector('.cx-goal-nav')).toBeNull();
    expect(container.querySelector('.cx-goal-pill')).toBeNull();
    expect(scoreboard).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Make this my next-game goal|设为下局目标/ })).toBeNull();
  });
});

describe('developers (/developers): where to use it', () => {
  it('DeepSeek Harness / Web / Agent (MCP) / CLI / HTTP, with idiot-proof 3-step desktop guide and working commands', async () => {
    const { container } = devs();
    const ways = container.querySelector('.hm-ways') as HTMLElement;
    expect(within(ways).getAllByRole('tab').map((t) => t.textContent)).toEqual(['DeepSeek Harness', 'Web', 'Agent (MCP)', 'CLI', 'HTTP']);
    // DeepSeek Harness is the default tab: 3-step desktop app guide first, CLI setup tucked in a collapsible block.
    expect(within(ways).getByRole('tab', { name: 'DeepSeek Harness' }).getAttribute('aria-selected')).toBe('true');
    expect(DSH_DOWNLOAD_URL).toBe('https://www.deepseek.com/harness/');
    expect(within(ways).getByRole('link', { name: /Download DeepSeek Harness/ }).getAttribute('href')).toBe(DSH_DOWNLOAD_URL);
    expect(ways.querySelector('.hm-dsh-steps pre')?.textContent).toBe(dshDesktopPrompt('en'));
    for (const lang of ['en', 'zh', 'ru', 'es'] as const) expect(dshDesktopPrompt(lang)).toContain(`${DSH_PACKAGE_NAME}@${publishedVersion}`);
    expect(ways.querySelector('.hm-dsh-cli pre')?.textContent).toBe(DSH_SETUP.join('\n'));
    // Publish uses pack --version. The source manifest is only the floor. The DSH host is pinned separately.
    const releaseWorkflow = readFileSync(path.join(process.cwd(), '.github/workflows/dsh-release.yml'), 'utf8');
    expect(DSH_PACKAGE_NAME).toBe(dshPackage.name);
    expect(DSH_PLUGIN_VERSION).toBe(publishedVersion);
    expect(DSH_PLUGIN_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(DSH_HOST_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    expect(releaseWorkflow).toContain(`DSH_VERSION: ${DSH_HOST_VERSION}`);
    const support = checkHostCompatibility({
      engines: dshPackage.engines, peerDependencies: dshPackage['dota2ai:release'].peerDependencies,
    });
    expect(support.accepted.has(DSH_HOST_VERSION)).toBe(true);
    expect(releaseWorkflow).toContain('for version in 0.2.2-rc.5 0.3.0-rc.1 "$DSH_VERSION"');
    for (const readme of ['README.md', 'README.zh-CN.md', 'README.ru.md', 'README.es.md', 'packages/dsh/README.md']) {
      const instructions = readFileSync(path.join(process.cwd(), readme), 'utf8');
      expect(instructions).toContain(DSH_SETUP[0]);
      const commands = instructions.split('\n').filter(line => line.startsWith('dsh plugin '));
      // The plugin guide has separate English and Chinese install + update blocks.
      expect(commands, readme).toEqual(Array(readme.startsWith('packages/') ? 4 : 2).fill(DSH_INSTALL));
      const prompts = [...instructions.matchAll(/```text\n([^\n]*@qianhaoq\/dsh-dota2ai[^\n]*)\n/g)];
      expect(prompts, readme).toHaveLength(readme.startsWith('packages/') ? 5 : 1);
      for (const [, prompt] of prompts) expect(prompt).toContain(`${DSH_PACKAGE_NAME}@${publishedVersion}`);
      expect(instructions).toContain('0.3.0-rc.1');
    }
    expect(DSH_SETUP).toEqual([
      `npm install -g pnpm @deepseek-ai/dsh@${DSH_HOST_VERSION}`,
      `dsh plugin --profile web add ${DSH_PACKAGE_NAME}@${publishedVersion}`,
      'dsh web',
    ]);
    expect(DSH_INSTALL).toBe(`dsh plugin --profile web add ${DSH_PACKAGE_NAME}@${publishedVersion}`);
    expect(DSH_TGZ_URL).toContain(`qianhaoq-dsh-dota2ai-${DSH_PLUGIN_VERSION}.tgz`);
    expect(DSH_RELEASE_URL).toBe('https://github.com/qianhaoq/dota2.ai/releases');
    expect(within(ways).getByRole('link', { name: /GitHub Releases/ }).getAttribute('href')).toBe('https://github.com/qianhaoq/dota2.ai/releases');
    expect(ways.textContent).toContain('DeepSeek Harness');
    expect(ways.textContent).toContain('your own DeepSeek key');
    // MCP: the hosted endpoint, which tool is the full review, and that it is written within this site's daily limit.
    fireEvent.click(within(ways).getByRole('tab', { name: 'Agent (MCP)' }));
    expect(ways.querySelector('pre')?.textContent).toBe(`claude mcp add --transport http dota2ai ${MCP_URL}`);
    expect(ways.textContent).toContain('replay_review and replay_ask');
    expect(ways.textContent).toContain('wiki_lookup');
    expect(ways.textContent).toContain('mechanics_lookup');
    expect(ways.textContent).toContain('daily limit');
    expect(MCP_TOOLS).toHaveLength(7);
    expect(ways.id).toBe('ways');
    expect(ways.querySelector('#ways-dsh')).not.toBeNull();
    fireEvent.click(within(ways).getByRole('tab', { name: 'CLI' }));
    const cliCode = ways.querySelector('pre')?.textContent ?? '';
    expect(cliCode).toContain('git clone https://github.com/qianhaoq/dota2.ai.git');
    expect(cliCode).toContain('node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter');
    expect(cliCode).toContain('node packages/cli/bin/dota2ai.js ask 9091400302 --hero tidehunter');
    expect(cliCode).toContain('node packages/cli/bin/dota2ai.js wiki interact');
    expect(cliCode).toContain('node packages/cli/bin/dota2ai.js trace');
    expect(ways.textContent).toContain('--lang en|zh|ru|es');
    expect(ways.textContent).toContain('Not published on npm yet');
    fireEvent.click(within(ways).getByRole('tab', { name: 'HTTP' }));
    expect(ways.querySelector('pre')?.textContent).toContain('curl https://dota2.ai/api/agent/9091400302/scoreboard');
    expect(ways.querySelector('pre')?.textContent).toContain('/api/agent/wiki');
    expect(within(ways).getByRole('link', { name: 'llms.txt' }).getAttribute('href')).toBe('/llms.txt');
  });

  it('one line per agent tool (including Claude Desktop): picking one swaps the line, and Copy takes the line shown', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { container } = devs();
    const ways = container.querySelector('.hm-ways') as HTMLElement;
    fireEvent.click(within(ways).getByRole('tab', { name: 'Agent (MCP)' }));
    const picker = within(ways).getByRole('group', { name: 'Your agent' });
    expect(within(picker).getAllByRole('button').map((b) => b.textContent)).toEqual(['Claude Code', 'Claude Desktop', 'Codex', 'Gemini CLI', 'VS Code', 'Cursor', 'Any other']);
    expect(within(picker).getByRole('button', { name: 'Claude Code' }).getAttribute('aria-pressed')).toBe('true');
    // Every line names the hosted endpoint, and is one line.
    for (const c of AGENT_CLIENTS) { expect(c.line).toContain(MCP_URL); expect(c.line).not.toContain('\n'); }
    const lines: Record<string, string> = {
      'Claude Desktop': MCP_URL,
      Codex: `codex mcp add dota2ai --url ${MCP_URL}`,
      'Gemini CLI': `gemini mcp add --transport http dota2ai ${MCP_URL}`,
      'VS Code': `code --add-mcp '{"name":"dota2ai","type":"http","url":"${MCP_URL}"}'`,
      Cursor: `{ "mcpServers": { "dota2ai": { "url": "${MCP_URL}" } } }`,
      'Any other': MCP_URL,
    };
    for (const [name, line] of Object.entries(lines)) {
      fireEvent.click(within(picker).getByRole('button', { name }));
      expect(ways.querySelector('pre')?.textContent).toBe(line);
      // A JSON line that is shown must parse.
      if (line.startsWith('{')) expect(JSON.parse(line).mcpServers.dota2ai.url).toBe(MCP_URL);
    }
    // Claude Desktop also surfaces a parseable local stdio JSON snippet with its own Copy button.
    fireEvent.click(within(picker).getByRole('button', { name: 'Claude Desktop' }));
    const altCode = ways.querySelector('.hm-code-alt pre')?.textContent ?? '';
    expect(JSON.parse(altCode)).toEqual({
      mcpServers: {
        dota2ai: {
          command: 'node',
          args: ['/abs/path/to/dota2.ai/packages/mcp/bin/dota2ai-mcp.js'],
        },
      },
    });
    fireEvent.click(within(picker).getByRole('button', { name: 'Codex' }));
    fireEvent.click(within(ways).getAllByRole('button', { name: /^Copy/ })[0]);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(lines.Codex));
    // What to say once it is connected, and Cursor's one-click link carrying the same address.
    expect(ways.textContent).toContain('Review my Dota 2 match 9100904020 — I played Beastmaster.');
    fireEvent.click(within(picker).getByRole('button', { name: 'Cursor' }));
    const link = within(ways).getByRole('link', { name: 'Or add it to Cursor in one click' });
    expect(link.getAttribute('href')).toBe(CURSOR_INSTALL);
    expect(JSON.parse(atob(new URL(CURSOR_INSTALL).searchParams.get('config')!))).toEqual({ url: MCP_URL });
    // The picker belongs to the agent tab only.
    fireEvent.click(within(ways).getByRole('tab', { name: 'CLI' }));
    expect(within(ways).queryByRole('group', { name: 'Your agent' })).toBeNull();
    expect(ways.textContent).not.toContain('Then just say');
  });

  it('updates the visible instructions and clipboard together when the site build predates npm', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const latest = '100.2.4';
    const apiFetch = vi.fn(async () => Response.json({ version: latest }));
    const restore = configureDota2AiRuntime({ surface: 'web', apiFetch });
    try {
      const { container } = devs();
      const ways = container.querySelector('.hm-ways') as HTMLElement;
      const command = `dsh plugin --profile web add ${DSH_PACKAGE_NAME}@${latest}`;
      await waitFor(() => expect(ways.querySelector('.hm-dsh-steps pre')?.textContent).toBe(dshDesktopPrompt('en', latest)));
      expect(apiFetch).toHaveBeenCalledWith('/api/dsh/version', expect.anything());
      const cli = Array.from(ways.querySelectorAll('.hm-dsh-cli pre'), el => el.textContent);
      expect(cli).toEqual([[DSH_SETUP[0], command, 'dsh web'].join('\n'), command]);
      fireEvent.click(within(ways).getByRole('button', { name: 'Copy plugin update command' }));
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(command));
      fireEvent.click(within(ways).getByRole('button', { name: 'Copy install message' }));
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(dshDesktopPrompt('en', latest)));
    } finally {
      cleanup();
      restore();
    }
  });

  it('Copy puts the desktop install message, CLI commands, and generic agent prompt on the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { container } = devs();
    const ways = container.querySelector('.hm-ways') as HTMLElement;
    const [copyDesktop, copyCli, copyUpdate, copyPrompt] = within(ways).getAllByRole('button', { name: /^Copy/ });
    fireEvent.click(copyDesktop);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(dshDesktopPrompt('en')));
    expect(await within(ways).findByText('Copied')).toBeTruthy();
    fireEvent.click(copyCli);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(DSH_SETUP.join('\n')));
    // Copied as shell lines: real line breaks, no literal backslash-n.
    const copiedCli = writeText.mock.calls[1][0] as string;
    expect(copiedCli.split('\n')).toEqual(DSH_SETUP);
    expect(copiedCli).not.toContain('\\n');
    fireEvent.click(copyUpdate);
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(DSH_INSTALL));
    fireEvent.click(copyPrompt);
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('https://dota2.ai/llms.txt')));
  });
});

describe('home: focused entry, search focus shortcut & /developers route', () => {
  it('opens directly onto the sticky navigation, focuses / without WatchSpectra or inline #ways, and links to /patch & /developers', () => {
    const { container } = home();
    expect(container.querySelector('.om-banner')).toBeNull();
    expect(container.querySelector('.cx-brand-sub')).toBeNull();
    expect(container.querySelector('.cx')?.firstElementChild?.tagName).toBe('HEADER');
    const ghHeader = container.querySelector('header a.cx-top-gh') as HTMLAnchorElement;
    expect(ghHeader.getAttribute('href')).toBe('https://github.com/qianhaoq/dota2.ai');
    // P2-A Decision 4: WatchSpectra home card & heavy developer docs are moved off `/`.
    expect(container.querySelector('.hm-spectra')).toBeNull();
    expect(container.querySelector('section.hm-ways#ways')).toBeNull();
    expect(container.querySelector('.st-demo')).toBeTruthy();
    expect(container.querySelector('a[href="/patch?lang=en"]')).toBeTruthy();
    expect(container.querySelector('a[href="/developers?lang=en"]')).toBeTruthy();
    // Prominent topbar & hero MCP/CLI/DSH quick-connect entry + 3-card quick-start showcase.
    expect(container.querySelector('header a.cx-top-nav-link.is-dev')).toBeTruthy();
    const heroBar = container.querySelector('.st-hero-dev-bar') as HTMLElement;
    expect(heroBar).toBeTruthy();
    expect(heroBar.querySelector('a[href="/developers?lang=en#ways-mcp"]')).toBeTruthy();
    expect(heroBar.querySelector('a[href="/developers?lang=en#ways-cli"]')).toBeTruthy();
    expect(heroBar.querySelector('a[href="/developers?lang=en#ways-dsh"]')).toBeTruthy();
    const access = container.querySelector('section.st-agent-access#agent-access') as HTMLElement;
    expect(access).toBeTruthy();
    expect(access.querySelectorAll('.st-agent-card')).toHaveLength(3);
    expect(access.textContent).toContain(`MCP · ${MCP_TOOLS.length} tools`);
    expect(access.querySelector(`a[href="${CURSOR_INSTALL}"]`)).toBeTruthy();
  });

  it('home 3-card MCP / CLI / DSH showcase copies exact setup commands in one click', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { container } = home();
    const access = container.querySelector('section.st-agent-access#agent-access') as HTMLElement;
    fireEvent.click(within(access).getByRole('button', { name: 'Copy MCP' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(AGENT_CLIENTS[0].line));
    fireEvent.click(within(access).getByRole('button', { name: 'Copy CLI' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter'));
    fireEvent.click(within(access).getByRole('button', { name: 'Copy DSH' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(DSH_INSTALL));
  });

  it('does not autoFocus the search box on load, and focuses it when pressing /', () => {
    const { container } = home();
    const input = container.querySelector('form.cx-search.hm-ford input') as HTMLInputElement;
    expect(document.activeElement).not.toBe(input);
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(input);
  });

  it('#ways-dsh, #ways-mcp, and #ways-cli select the matching tab on /developers via hash navigation and hashchange', async () => {
    const rMcp = devs('/developers?lang=en#ways-mcp');
    const waysMcp = rMcp.container.querySelector('.hm-ways') as HTMLElement;
    await waitFor(() => expect(within(waysMcp).getByRole('tab', { name: 'Agent (MCP)' }).getAttribute('aria-selected')).toBe('true'));
    rMcp.unmount();

    const rCli = devs('/developers?lang=en#ways-cli');
    const waysCli = rCli.container.querySelector('.hm-ways') as HTMLElement;
    await waitFor(() => expect(within(waysCli).getByRole('tab', { name: 'CLI' }).getAttribute('aria-selected')).toBe('true'));
    rCli.unmount();

    const { container } = devs();
    const ways = container.querySelector('.hm-ways') as HTMLElement;
    fireEvent.click(within(ways).getByRole('tab', { name: 'CLI' }));
    window.location.hash = '#ways-dsh';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(within(ways).getByRole('tab', { name: 'DeepSeek Harness' }).getAttribute('aria-selected')).toBe('true'));
    window.location.hash = '';
  });

  it('inside DSH there is nothing to point at', () => {
    const restore = configureDota2AiRuntime({ surface: 'dsh' });
    try {
      const { container } = home();
      expect(container.querySelector('.om-callout')).toBeNull();
      expect(container.querySelector('.om-banner')).toBeNull();
      expect(container.querySelector('.cx-top-gh')).toBeNull();
      expect(container.querySelector('.hm-spectra')).toBeNull();
      expect(container.querySelector('.st-hero-dev-bar')).toBeNull();
      expect(container.querySelector('.st-agent-access')).toBeNull();
    } finally { restore(); }
  });
});

describe('home: open-source repo, feedback, GitHub Issues, X, email & message box', () => {
  it('links to GitHub repo (header, feedback, footer), GitHub Issues, X (@kilocean), and author email; opens feedback box on click without adding initial textboxes', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/site-feedback')) {
        return new Response(JSON.stringify({ status: 'ok', id: 'fb1' }), { status: 201, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { container } = home();
      // Initial render keeps a single textbox (the hero match/friend-code input).
      expect(screen.getAllByRole('textbox')).toHaveLength(1);
      const fb = container.querySelector('.hm-feedback') as HTMLElement;
      expect(within(fb).getByRole('link', { name: /qianhaoq\/dota2\.ai/ }).getAttribute('href')).toBe('https://github.com/qianhaoq/dota2.ai');
      expect(within(fb).getByRole('link', { name: /GitHub Issues/ }).getAttribute('href')).toBe('https://github.com/qianhaoq/dota2.ai/issues');
      expect(within(fb).getByRole('link', { name: /@kilocean/ }).getAttribute('href')).toBe('https://x.com/kilocean');
      expect(within(fb).getByRole('link', { name: /qianhao1229@gmail\.com/ }).getAttribute('href')).toBe('mailto:qianhao1229@gmail.com');
      // P2-A Decision 4: WatchSpectra outbound promo card is removed from the homepage.
      expect(container.querySelector('.hm-spectra')).toBeNull();
      // Companion PvE encyclopedia recommendation strip for miluantujian.com sits cleanly below .hp-midway.
      const codex = container.querySelector('.hp-midway-codex') as HTMLElement;
      expect(codex).toBeTruthy();
      expect(codex.querySelector('a[href="https://miluantujian.com/en/"]')).toBeTruthy();
      const foot = container.querySelector('footer.cx-foot') as HTMLElement;
      expect(within(foot).getByRole('link', { name: /GitHub repository/ }).getAttribute('href')).toBe('https://github.com/qianhaoq/dota2.ai');

      fireEvent.click(within(fb).getByRole('button', { name: 'Leave a message' }));
      fireEvent.change(within(fb).getByLabelText('Your message'), { target: { value: 'Great Russian translation!' } });
      fireEvent.change(within(fb).getByLabelText('Contact (optional)'), { target: { value: '@tester' } });
      fireEvent.click(within(fb).getByRole('button', { name: 'Send feedback' }));

      await waitFor(() => expect(within(fb).getByText('Thanks — your message has been received.')).toBeTruthy());
      expect(fetchMock).toHaveBeenCalledWith('/api/site-feedback', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ category: 'suggestion', message: 'Great Russian translation!', contact: '@tester', lang: 'en' }),
      }));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

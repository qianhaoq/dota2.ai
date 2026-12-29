// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MatchBoard, MatchGoldCurve } from './MatchBoard';
import type { CoachReport } from '../coach/types';

const item = (key: string, en: string, zh: string) => ({ key, en, zh, cost: 0, img: `https://cdn.example/${key}.png` });
const hero = (id: number, slug: string, en: string, zh: string) => ({ id, slug, en, zh, img: null, icon: null, roles: [] });
const player = (slot: number, radiant: boolean, h: ReturnType<typeof hero>, nw: number, items: ReturnType<typeof item>[] = []) => ({
  slot, radiant, hero: h, rank_tier: null, kda: [slot, 10 - slot, 5] as [number, number, number], last_hits: 100 + slot, denies: slot,
  gpm: 400 + slot, xpm: 500 + slot, net_worth: nw, hero_damage: 20000 + slot, tower_damage: 0, level: 20 + slot, items, benchmarks: null,
});

const report = {
  schema: 'x', engine: 'x',
  match: { id: 9091400302, duration: 2722, radiant_win: false, score: [34, 75], patch: '7.41', mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true, start_time: null, parsed: true, replay_available: true, turbo: false },
  players: [
    player(0, true, hero(29, 'tidehunter', 'Tidehunter', '潮汐猎人'), 18681, [item('blink', 'Blink Dagger', '闪烁匕首'), item('mage_slayer', 'Mage Slayer', '法师克星')]),
    player(1, true, hero(27, 'shadow_shaman', 'Shadow Shaman', '暗影萨满'), 10138),
    player(5, false, hero(70, 'ursa', 'Ursa', '熊战士'), 33918, [item('bfury', 'Battle Fury', '狂战斧')]),
    player(6, false, hero(101, 'skywrath_mage', 'Skywrath Mage', '天怒法师'), 24286),
  ],
  reviews: [], data_gaps: [],
  timeline: { radiant_gold_adv: [0, -148, 165, -360, -2000, -43787] },
  spikes: [{ slot: 0, items: [{ time: 966, item: item('mage_slayer', 'Mage Slayer', '法师克星') }, { time: 1771, item: item('blink', 'Blink Dagger', '闪烁匕首') }], aegis: [] }, null],
} as unknown as CoachReport;

afterEach(cleanup);

it('keeps minute indices intact across incomplete match and replay curves', () => {
  const incomplete = { ...report, timeline: { radiant_gold_adv: [0, null, 12, 20] } } as unknown as CoachReport;
  const { container } = render(<MatchGoldCurve report={incomplete} lang="en" replayLead={[0, 8, NaN, 15]} />);
  expect(container.children).toHaveLength(0);
  render(<MatchBoard report={incomplete} hero="ursa" lang="en" replayLead={[0, -100, -2000, -4000]} />);
  expect(screen.getByRole('img', { name: /4,000/ })).toBeTruthy();
});

describe('MatchBoard', () => {
  it('both line-ups with level, K/D/A, last hits, net worth, GPM, damage and items; your side first and your row marked', () => {
    render(<MatchBoard report={report} hero="ursa" lang="en" />);
    const board = screen.getByRole('region', { name: 'Scoreboard' });
    expect(within(board).getByText('Dire victory')).toBeTruthy();
    expect(board.textContent).toContain('45:22');
    // The reader played Ursa: Dire comes first.
    const sides = [...board.querySelectorAll('.ag-side h3')].map((h) => h.textContent);
    expect(sides).toEqual(['Dire · your sidenet worth 58,204', 'Radiantnet worth 28,819']);
    const fold = board.querySelector('details.pz-board-full') as HTMLElement;
    const rows = fold.querySelectorAll('.ag-side > ul > li');
    expect(rows).toHaveLength(4);
    const ursa = rows[0] as HTMLElement;
    expect(ursa.classList.contains('is-me')).toBe(true);
    expect(ursa.textContent).toContain('Ursa');
    expect(ursa.textContent).toContain('you');
    expect(ursa.textContent).toContain('5 / 5 / 5');
    expect(ursa.textContent).toContain('105 / 5');
    expect(ursa.textContent).toContain('33.9k');
    expect(ursa.textContent).toContain('405');
    expect(within(ursa).getByRole('img', { name: 'Battle Fury', hidden: true })).toBeTruthy();
    expect(fold.querySelectorAll('li.is-me')).toHaveLength(1);
  });

  it('an item the replay saw finished carries its time; the gold lead says who led at the end', () => {
    render(<MatchBoard report={report} hero="tidehunter" lang="zh" />);
    const board = screen.getByRole('region', { name: '记分板' });
    const tide = board.querySelector('details.pz-board-full li.is-me') as HTMLElement;
    expect(tide.textContent).toContain('潮汐猎人');
    expect(within(tide).getByRole('img', { name: '闪烁匕首 · 成型 29:31', hidden: true })).toBeTruthy();
    expect(within(tide).getByRole('img', { name: '法师克星 · 成型 16:06', hidden: true })).toBeTruthy();
    // Told from the reader's side (Tidehunter was Radiant): the other side led at the end.
    expect(within(board).getByRole('img', { name: '每分钟经济差: 结束时 对方（夜魇） +43,787' })).toBeTruthy();
    // Radiant (the reader's side) first.
    expect(board.querySelector('.ag-side')!.classList.contains('is-radiant')).toBe(true);
  });

  it('without OpenDota\'s gold record the board says so instead of drawing nothing', () => {
    render(<MatchBoard report={{ ...report, timeline: null } as CoachReport} hero="ursa" lang="en" />);
    const board = screen.getByRole('region', { name: 'Scoreboard' });
    expect(board.querySelector('.ag-gold')).toBeNull();
    expect(board.textContent).toContain('No minute-by-minute gold for this game');
    // The rest is there: final net worth, items.
    expect(board.textContent).toContain('33.9k');
  });

  it('without OpenDota\'s curve the replay\'s own net worth lead is drawn, and says where it is from', () => {
    render(<MatchBoard report={{ ...report, timeline: null } as CoachReport} hero="ursa" lang="zh" replayLead={[-8, 47, 464, 993, 35038]} />);
    const board = screen.getByRole('region', { name: '记分板' });
    expect(within(board).getByRole('img', { name: '每分钟净值差（来自录像）: 结束时 对方（天辉） +35,038' })).toBeTruthy();
    // The same place, with gold earned summed from the replay's combat log: named for what it is.
    cleanup();
    render(<MatchBoard report={{ ...report, timeline: null } as CoachReport} hero="ursa" lang="zh" replayLead={[-8, 47, 464, 993, 35038]} replayLeadIs="gold" />);
    expect(screen.getByRole('img', { name: '每分钟经济差（来自录像）: 结束时 对方（天辉） +35,038' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: /净值差/ })).toBeNull();
    expect(board.querySelector('.ag-gold-none')).toBeNull();
    cleanup();
    // 46 minutes: ticks at 10, 20, 30, 40. The 40:00 label would sit under "Dire ahead": its line is drawn, its label is not.
    const long = Array.from({ length: 46 }, (_, m) => m * 100);
    const { container } = render(<MatchBoard report={{ ...report, timeline: null } as CoachReport} lang="en" replayLead={long} />);
    expect([...container.querySelectorAll('.ag-gold-axis i')].map((e) => e.textContent)).toEqual(['10:00', '20:00', '30:00']);
    expect(container.querySelectorAll('.ag-gold-tick')).toHaveLength(4);
    cleanup();
    // OpenDota's curve, when the record has it, is the one drawn.
    render(<MatchBoard report={report} hero="ursa" lang="en" replayLead={[1, 2, 3, 4]} />);
    expect(screen.getByRole('img', { name: 'Gold lead by minute: at the end your side (Dire) +43,787' })).toBeTruthy();
  });

  it('the gold lead is told from the reader\'s side: theirs above the line, whichever team; team colours stay; no reader, Radiant above', () => {
    // Radiant behind all game: -100, -2000, -4000.
    const lead = [0, -100, -2000, -4000];
    const look = () => {
      const fig = document.querySelector('.ag-gold') as HTMLElement;
      const ys = fig.querySelector('.ag-gold-line')!.getAttribute('points')!.split(' ').map((p) => Number(p.split(',')[1]));
      const clipIds = new Set(Array.from(fig.querySelectorAll('clipPath')).map((c) => c.getAttribute('id')));
      return {
        axis: Array.from(fig.querySelectorAll('.ag-gold-axis > span')).filter((_, i) => i !== 1).map((e) => [e.textContent, e.className]),
        areas: Array.from(fig.querySelectorAll('.ag-gold-area')).map((e) => {
          const cp = e.getAttribute('clip-path') ?? '';
          const m = /^url\(#(.+)\)$/.exec(cp);
          const id = m?.[1] ?? '';
          expect(clipIds.has(id)).toBe(true);
          return [e.getAttribute('class'), id.endsWith('-ag-gold-up') ? 'up' : id.endsWith('-ag-gold-down') ? 'down' : id];
        }),
        end: [fig.querySelector('.ag-gold-end b')!.textContent, fig.querySelector('.ag-gold-end b')!.className],
        // 66 is the zero line of the 132-high drawing: smaller is above it.
        lastIsAbove: ys.at(-1)! < 66,
      };
    };
    const bare = { ...report, timeline: null } as CoachReport;
    // A Dire reader (Ursa): Dire's lead is drawn upward, in Dire's colour, and called theirs.
    render(<MatchBoard report={bare} hero="ursa" lang="en" replayLead={lead} />);
    expect(look()).toEqual({
      axis: [['▲ Your side ahead', 'is-dire'], ['▼ Their side ahead', 'is-radiant']],
      areas: [['ag-gold-area is-dire', 'up'], ['ag-gold-area is-radiant', 'down']],
      end: ['your side (Dire) +4,000', 'is-dire'], lastIsAbove: true,
    });
    cleanup();
    // A Radiant reader (Tidehunter), the same game: the same curve the other way up.
    render(<MatchBoard report={bare} hero="tidehunter" lang="zh" replayLead={lead} />);
    expect(look()).toEqual({
      axis: [['▲ 你方领先', 'is-radiant'], ['▼ 对方领先', 'is-dire']],
      areas: [['ag-gold-area is-radiant', 'up'], ['ag-gold-area is-dire', 'down']],
      end: ['对方（夜魇） +4,000', 'is-dire'], lastIsAbove: false,
    });
    cleanup();
    // No reader, or a hero that is not in this game: nobody's side to tell it from.
    for (const hero of [undefined, 'pudge']) {
      render(<MatchBoard report={bare} hero={hero} lang="en" replayLead={lead} />);
      expect([hero, look()]).toEqual([hero, {
        axis: [['▲ Radiant ahead', 'is-radiant'], ['▼ Dire ahead', 'is-dire']],
        areas: [['ag-gold-area is-radiant', 'up'], ['ag-gold-area is-dire', 'down']],
        end: ['Dire +4,000', 'is-dire'], lastIsAbove: false,
      }]);
      cleanup();
    }
  });

  it('does not show partial team totals or give missing scores to the other team',()=>{
    const partial=structuredClone(report);
    partial.match.score=[0,null];
    const side=partial.players[0].radiant;
    partial.players[0].net_worth=null;
    render(<MatchBoard report={partial} lang="en"/>);
    expect(document.querySelector('.ag-board-score')).toBeNull();
    const sides=[...document.querySelectorAll('.ag-side')].filter(el=>el.querySelector('h3'));
    expect(document.querySelectorAll('.pz-board-full .ag-side')).toHaveLength(2);
    expect(sides).toHaveLength(2);
    for (const team of sides) {
      const total=team.querySelector('.ag-side-worth');
      if (team.classList.contains('is-radiant')===side) expect(total).toBeNull();
      else expect(total).toBeTruthy();
    }
  });

  it('a scoreboard with little in it still shows who played, and no made-up numbers', () => {
    const bare = { match: { patch: '7.42' }, players: [{ slot: 0, radiant: true, kda: [4, 12, 14], hero: { id: 2, en: 'Axe', zh: '斧王', slug: 'axe', img: null } }] } as unknown as CoachReport;
    render(<MatchBoard report={bare} lang="en" />);
    const board = screen.getByRole('region', { name: 'Scoreboard' });
    expect(board.querySelectorAll('ul.pz-five > li')).toHaveLength(1);
    expect(board.querySelectorAll('details.pz-board-full li')).toHaveLength(1);
    expect(board.textContent).toContain('Axe');
    expect(board.textContent).toContain('4 / 12 / 14');
    expect(board.querySelector('.ag-gold')).toBeNull();
    expect(board.querySelector('.ag-board-head')).toBeNull();
    expect(board.querySelector('.ag-row-substats')).toBeNull();
    expect(board.textContent).not.toContain('NaN');
    expect(board.textContent).not.toContain('undefined');
  });

  it('scrubbing the gold curve with pointer or keyboard shows minute & exact lead, and mobile substats carry LH/DN, GPM/XPM and DMG', () => {
    render(<MatchBoard report={report} hero="ursa" lang="en" />);
    const board = screen.getByRole('region', { name: 'Scoreboard' });

    // Compact mobile stat strip is present with labelled LH/DN, GPM/XPM, DMG inside the full-table fold.
    const substats = board.querySelector('details.pz-board-full li.is-me .ag-row-substats')!;
    expect(substats.textContent).toContain('LH/DN 105/5');
    expect(substats.textContent).toContain('GPM/XPM 405/505');
    expect(substats.textContent).toContain('DMG 20.0k');

    // Interactive gold curve scrub via keyboard & pointer.
    const svg = board.querySelector('.ag-gold svg') as SVGSVGElement;
    expect(board.querySelector('.ag-gold-tip')).toBeNull();
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    expect(board.querySelector('.ag-gold-cursor')).toBeTruthy();
    expect(board.querySelector('.ag-gold-dot')).toBeTruthy();
    expect(board.querySelector('.ag-gold-tip')!.textContent).toContain('0:00');
    expect(board.querySelector('.ag-gold-tip')!.textContent).toContain('Even');

    fireEvent.keyDown(svg, { key: 'End' });
    expect(board.querySelector('.ag-gold-tip')!.textContent).toContain('5:00');
    expect(board.querySelector('.ag-gold-tip')!.textContent).toContain('your side (Dire) +43,787');

    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    expect(board.querySelector('.ag-gold-tip')!.textContent).toContain('4:00');
    expect(board.querySelector('.ag-gold-tip')!.textContent).toContain('+2,000');

    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(board.querySelector('.ag-gold-tip')).toBeNull();

    // Pointer/mouse hover maps clientX onto the curve minute.
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 136, right: 500, bottom: 136, x: 0, y: 0, toJSON: () => {} });
    fireEvent.mouseMove(svg, { clientX: 200 });
    expect(board.querySelector('.ag-gold-tip')!.textContent).toContain('2:00');
    expect(board.querySelector('.ag-gold-tip')!.textContent).toContain('their side (Radiant) +165');
    fireEvent.mouseLeave(svg);
    expect(board.querySelector('.ag-gold-tip')).toBeNull();
  });
});

/**
 * The poster look's ten players (#633): each side as tiles — the hero's picture over the name, K / D / A and net
 * worth — and the table the tiles stand for, with nothing taken out of it, one fold under them.
 */
describe('MatchBoard tiles and full-table fold', () => {
  const tilesOf = (board: HTMLElement) => [...board.querySelectorAll('ul.pz-five')].map((ul) => [...ul.querySelectorAll('li.pz-pl')] as HTMLElement[]);
  const withPlayer = (change: Record<string, unknown>) => ({ ...report, players: [{ ...(report.players[2] as any), ...change }] }) as unknown as CoachReport;

  it('a tile a player: the hero, K / D / A and net worth; your side first, your own tile marked', () => {
    render(<MatchBoard report={report} hero="ursa" lang="en" />);
    const board = screen.getByRole('region', { name: 'Scoreboard' });
    const [mine, theirs] = tilesOf(board);
    expect(mine.map((t) => t.querySelector('b')!.textContent)).toEqual(['Ursa', 'Skywrath Mage']);
    expect(theirs.map((t) => t.querySelector('b')!.textContent)).toEqual(['Tidehunter', 'Shadow Shaman']);
    const ursa = mine[0];
    expect(ursa.classList.contains('is-me')).toBe(true);
    expect(ursa.classList.contains('is-dire')).toBe(true);
    expect(ursa.querySelector('em')!.textContent).toBe('you');
    expect(ursa.querySelector('.pz-pl-kda')!.textContent).toBe('5 / 5 / 5');
    expect(ursa.querySelector('.pz-pl-nw')!.textContent).toBe('Net worth 33.9k');
    expect(board.querySelectorAll('.pz-pl.is-me')).toHaveLength(1);
    expect(board.querySelectorAll('.pz-pl em')).toHaveLength(1);
    // The sides' headings are the board's own, as with the table.
    expect([...board.querySelectorAll('.ag-side h3')].map((h) => h.textContent)).toEqual(['Dire · your sidenet worth 58,204', 'Radiantnet worth 28,819']);
  });

  it('the table is all there, one fold under the tiles: every row, the items and their times', () => {
    render(<MatchBoard report={report} hero="tidehunter" lang="zh" />);
    const board = screen.getByRole('region', { name: '记分板' });
    const fold = board.querySelector('details.pz-board-full') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')!.textContent).toBe('出装和详细数据');
    // Both sides, the reader's first, each under its name.
    expect([...fold.querySelectorAll('.ag-side h4')].map((h) => h.textContent)).toEqual(['天辉', '夜魇']);
    const rows = [...fold.querySelectorAll('.ag-side > ul > li')] as HTMLElement[];
    expect(rows).toHaveLength(4);
    const tide = rows[0];
    expect(tide.classList.contains('is-me')).toBe(true);
    expect(tide.textContent).toContain('100 / 0');
    expect(tide.textContent).toContain('400');
    expect(within(tide).getByRole('img', { name: '闪烁匕首 · 成型 29:31', hidden: true })).toBeTruthy();
    expect(within(tide).getByRole('img', { name: '法师克星 · 成型 16:06', hidden: true })).toBeTruthy();
    // The table stands once, in the fold; outside it are the tiles.
    expect(board.querySelectorAll('.ag-cols')).toHaveLength(2);
    expect(fold.querySelectorAll('.ag-cols')).toHaveLength(2);
    expect(fold.querySelector('.pz-pl')).toBeNull();
    // The match's own line and the gold lead stay above the tiles.
    expect(within(board).getByRole('img', { name: '每分钟经济差: 结束时 对方（夜魇） +43,787' })).toBeTruthy();
    expect(board.querySelector('.ag-board-head')!.textContent).toContain('夜魇 胜利');
  });

  it('unknown is not a zero: no K / D / A is dashes, no net worth is no line at all', () => {
    for (const kda of [null, undefined]) {
      cleanup();
      render(<MatchBoard report={withPlayer({ kda, net_worth: null })} hero="ursa" lang="en" />);
      const tile = document.querySelector('li.pz-pl') as HTMLElement;
      expect(tile.querySelector('.pz-pl-kda')!.textContent).toBe('– / – / –');
      expect(tile.querySelector('.pz-pl-nw')).toBeNull();
      expect(tile.textContent).not.toMatch(/\d/);
    }
    // One of the three missing: that one is a dash, the others stand.
    cleanup();
    render(<MatchBoard report={withPlayer({ kda: [3, null, 2], net_worth: undefined })} hero="ursa" lang="en" />);
    const tile = document.querySelector('li.pz-pl') as HTMLElement;
    expect(tile.querySelector('.pz-pl-kda')!.textContent).toBe('3 / – / 2');
    expect(tile.querySelector('.pz-pl-nw')).toBeNull();
    // A real zero is a zero.
    cleanup();
    render(<MatchBoard report={withPlayer({ kda: [0, 0, 0], net_worth: 0 })} hero="ursa" lang="en" />);
    const zero = document.querySelector('li.pz-pl') as HTMLElement;
    expect(zero.querySelector('.pz-pl-kda')!.textContent).toBe('0 / 0 / 0');
    expect(zero.querySelector('.pz-pl-nw')!.textContent).toBe('Net worth 0');
  });

  it('the picture is the hero\'s when the record has one, and says nothing twice; without one the tile keeps its shape', () => {
    render(<MatchBoard report={withPlayer({ hero: { ...(report.players[2] as any).hero, img: 'https://cdn.example/ursa.png' } })} hero="ursa" lang="en" />);
    const img = document.querySelector('li.pz-pl img.pz-pl-img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('https://cdn.example/ursa.png');
    expect(img.getAttribute('alt')).toBe('');
    cleanup();
    render(<MatchBoard report={report} hero="ursa" lang="en" />);
    expect(document.querySelectorAll('li.pz-pl img.pz-pl-img')).toHaveLength(0);
    expect(document.querySelectorAll('li.pz-pl .pz-pl-img.is-blank')).toHaveLength(4);
  });

  it('shows compact final item icons directly on player tiles with spike timings, omitting the row when items are empty', () => {
    render(<MatchBoard report={report} hero="tidehunter" lang="zh" />);
    const tiles = [...document.querySelectorAll('ul.pz-five li.pz-pl')] as HTMLElement[];
    const tide = tiles.find((t) => t.classList.contains('is-me'))!;
    const tideIcons = [...tide.querySelectorAll('.pz-pl-items img.pz-pl-item')] as HTMLImageElement[];
    expect(tideIcons).toHaveLength(2);
    expect(tideIcons[0].getAttribute('title')).toBe('闪烁匕首 · 成型 29:31');
    expect(tideIcons[1].getAttribute('title')).toBe('法师克星 · 成型 16:06');
    // Shadow Shaman has no items -> no empty .pz-pl-items row fabricated.
    const shaman = tiles.find((t) => t.textContent?.includes('暗影萨满'))!;
    expect(shaman.querySelector('.pz-pl-items')).toBeNull();
  });

  it('no player is the reader\'s (a team\'s page): Radiant first, no tile marked', () => {
    render(<MatchBoard report={report} lang="ru" />);
    const board = screen.getByRole('region', { name: 'Таблица матча' });
    expect(tilesOf(board).map((side) => side.length)).toEqual([2, 2]);
    expect(board.querySelector('.ag-side')!.classList.contains('is-radiant')).toBe(true);
    expect(board.querySelector('.pz-pl.is-me')).toBeNull();
    expect(board.querySelector('.pz-pl em')).toBeNull();
    expect(board.querySelector('.pz-pl-nw')!.textContent).toBe('Нетворс 18.7k');
    expect(board.querySelector('details.pz-board-full summary')!.textContent).toBe('Предметы и все цифры');
  });

  it('no players in the record: no tiles and no fold to open on nothing', () => {
    render(<MatchBoard report={{ ...report, players: [] } as unknown as CoachReport} lang="en" />);
    const board = screen.getByRole('region', { name: 'Scoreboard' });
    expect(board.querySelector('.pz-five')).toBeNull();
    expect(board.querySelector('details.pz-board-full')).toBeNull();
  });
});

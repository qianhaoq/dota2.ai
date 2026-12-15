import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGS } from '../../lib/aiLanguage.js';
import { goals, paths, planUpgrades, price } from '../../lib/agent/midway/exchange.js';
import { projectMatch } from '../../lib/agent/midway/match.js';
import { book, clears } from '../../lib/agent/midway/data.js';
import augments from '../../lib/data/midway/augments.json';
import { battlesFor, combat, toolKeys } from '../pve/combat';
import sheets from '../pve/icons.json';
import {
  catalog, choicesFor, clearsFor, drillFor, drills, exchange, guideFor, heroes, labels, moveKeys, plans,
} from '../pve/guide';

const tree = catalog.exchange;
const heroKey = (k: string) => k as keyof typeof catalog.roster;
const pathKey = (k: string) => k as keyof typeof tree.paths;

describe('Midway upgrade paths', () => {
  it('distinguishes cumulative cost, node number, luck and legendary chance', () => {
    expect(paths).toHaveLength(8);
    expect(Object.keys(tree.paths).sort()).toEqual([...paths].sort());
    expect([0, 1, 2, 6, 12, 18, 40, 146].map(n => price(tree, n))).toEqual([0, 20, 42, 150, 372, 666, 2360, 24090]);
    for (const [key, nodes] of Object.entries(tree.paths)) {
      expect(nodes).toHaveLength(8);
      expect(nodes.map(n => n.cost)).toEqual([1, 1, 1, 3, 2, key === 'spells' ? 4 : 2, 2, 6]);
      for (const n of nodes) expect(exchange.nodes[n.type as keyof typeof exchange.nodes]).toBeDefined();
    }
    const luck = planUpgrades(tree, 'attack', 5, 'fortune')!;
    expect(luck.counts.fortune).toBe(3);
    expect(luck.next).toMatchObject({ index: 4, node: { type: 'legendary_augment_chance', cost: 3 }, target: 6, cogs: 30 });
    expect(tree.paths.fortune.filter(n => n.type === 'luck_increase').map(n => n.value)).toEqual([4, 4, 4, 8, 8, 8]);
    expect(planUpgrades(tree, 'spells', 6, 'shop')!.next).toMatchObject({ index: 5, node: { type: 'shop_free_reroll' }, target: 8, cogs: 66 });
    expect(planUpgrades(tree, 'attack', 18)!.groups).toEqual([
      { path: 'resources', first: 1, last: 4, spent: 6 },
      { path: 'power', first: 1, last: 4, spent: 12 },
      { path: 'attack', first: 1, last: 4, spent: 18 },
    ]);
    expect(planUpgrades(tree, 'spells', 18)!.counts.spells).toBe(4);
    expect(tree.paths.attack[3]).toEqual({ type: 'bonus_attack_range', cost: 3, value: 80 });
    expect(tree.paths.spells[3]).toEqual({ type: 'cooldown_reduction', cost: 3, value: 5 });
  });

  it('spends only complete connected nodes for every goal, hero path and integral budget', () => {
    expect(Object.keys(exchange.goals)).toEqual(goals);
    expect(Object.keys(exchange.reasons)).toEqual(goals);
    for (const goal of goals) {
      for (const core of ['attack', 'spells']) {
        let total = 0;
        const steps = planUpgrades(tree, core, 146, goal)!.groups.flatMap(group =>
          tree.paths[pathKey(group.path)].slice(group.first - 1, group.last)
            .map((node, i) => ({ path: group.path, index: group.first + i, node, target: total += node.cost })));
        expect(steps).toHaveLength(64);
        for (const path of paths) {
          expect(steps.filter(s => s.path === path).map(s => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        }
        for (let budget = 0; budget <= 146; budget++) {
          const result = planUpgrades(tree, core, budget, goal)!;
          const taken = steps.filter(x => x.target <= budget);
          const next = steps[taken.length];
          expect(result.spent).toBe(taken.at(-1)?.target ?? 0);
          expect(Object.values(result.counts).reduce((a, b) => a + b, 0)).toBe(taken.length);
          const additional = next && Array.from({ length: next.target - budget }, (_, i) => 20 + 2 * (budget + i));
          expect(result.next).toEqual(next ? { ...next, cogs: additional.reduce((a, b) => a + b, 0) } : null);
        }
      }
    }
    for (const n of [1.5, NaN, -1, 147, Infinity]) expect(planUpgrades(tree, 'attack', n)).toBeNull();
    expect(planUpgrades(tree, 'attack', 6, '__proto__')).toBeNull();
    expect(planUpgrades(tree, 'constructor', 6)).toBeNull();
  });
});

describe('Midway verified examples and practice material', () => {
  it('indexes every souvenir, build, socket target, encounter icon and first-six ability exactly once in a local game icon sheet', () => {
    const needed = new Set(Object.keys(catalog.souvenirs).map(key => 's-' + key));
    for (const key of [...toolKeys, ...combat.trollExample.items]) needed.add('i-' + key);
    for (const { targets } of Object.values(augments.options)) for (const id of targets) needed.add(id);
    for (const hero of heroes) {
      const g = guideFor(hero.key, 'zh')!;
      expect(g.challenge).not.toMatch(/先练|只练|练习/);
      const plan = plans[heroKey(hero.key)];
      for (const key of [...plan.items, ...plan.alternative]) needed.add('i-' + key);
      for (const run of clearsFor(hero.key, 'zh')) {
        for (const id of run.skillIds) needed.add('a-' + id);
        for (const fight of battlesFor(run.id, hero.key)!) {
          for (const { key } of fight.items) needed.add('i-' + key);
          for (const { item } of fight.used ?? []) needed.add('i-' + item);
          for (const { source } of fight.damage ?? []) if (source) needed.add(source);
        }
      }
    }
    const actual = sheets.flatMap(sheet => sheet.keys);
    expect(actual.sort()).toEqual([...needed].sort());
    for (const { file, keys, columns, rows } of sheets) {
      const bytes = readFileSync('public' + file);
      expect(bytes.toString('ascii', 8, 12)).toBe('WEBP');
      expect(file).toBe('/midway-icons-' + createHash('sha256').update(bytes).digest('hex').slice(0, 8) + '.webp');
      expect(columns).toBeGreaterThan(1);
      expect(rows).toBeGreaterThan(1);
      expect(Math.ceil(keys.length / columns)).toBe(rows);
    }
  });

  it('keeps the sample to the 13 reviewed runs and drops uncertain opening choices', () => {
    expect(Object.keys(clears)).toHaveLength(13);
    let eligible = 0;
    for (const [id, row] of Object.entries(clears)) {
      expect(id).toMatch(/^\d{10}$/);
      expect(row.difficulty).toBe(5);
      expect(row.contact).toBeLessThan(row.duration);
      expect(Object.values(row.players).map((r: any) => r.slot).sort()).toEqual([0, 1, 2, 3]);
      for (const [key, data] of Object.entries(row.players) as [string, any][]) {
        const pool = catalog.roster[heroKey(key)];
        const found = clearsFor(key, 'en').find(r => r.id === id);
        if (data.souvenir === null) {
          expect(found).toBeUndefined();
          continue;
        }
        eligible++;
        expect([...pool.opening, ...pool.flex]).toContain(data.souvenir);
        expect(found!.skills.length).toBeGreaterThanOrEqual(6);
        expect(found!.skillIds).toEqual(data.skills.slice(0, 6));
        expect(found!.skills.every(Boolean)).toBe(true);
        expect(found!.inventory).toHaveLength(6);
        expect(found!.inventory.some(Boolean)).toBe(true);
        expect(found!.opening).toHaveLength(3);
        expect(found!.purchases.length).toBeGreaterThan(0);
        for (const list of [found!.opening, found!.purchases, found!.casts, found!.later]) {
          if (!list) continue;
          expect(list.length).toBeGreaterThan(0);
          expect(list.every(i => i.name && i.time > 0 && i.time <= row.duration)).toBe(true);
          expect(list.map(i => i.time)).toEqual(list.map(i => i.time).sort((a, b) => a - b));
        }
        if (found!.casts) expect(found!.casts.every(c => c.time >= row.contact)).toBe(true);
      }
    }
    expect(eligible).toBe(49);
    expect(clearsFor('invoker', 'en').find(r => r.id === '9142082100')!.casts).toBeNull();
    expect(clearsFor('constructor', 'zh')).toEqual([]);
    expect(JSON.stringify(clears)).not.toMatch(/steam|account|profile|persona|replay_salt|https:/i);
  });

  it('binds the level-one exception to the souvenir and preserves distinct builds and purchases', () => {
    expect(Object.keys(catalog.early)).toHaveLength(35);
    const sniper = clearsFor('sniper', 'zh');
    expect(sniper).toHaveLength(3);
    expect(sniper[0]).toMatchObject({ id: '9142103400', name: '训练瞄准镜', early: '暗杀' });
    expect(sniper[0].skills.slice(0, 6)).toEqual(['暗杀', '榴霰弹', '榴霰弹', '瞄准', '榴霰弹', '暗杀']);
    expect(sniper[0].opening).toEqual([{ time: 161, name: '攻击之爪' }, { time: 287, name: '吸血面具' }, { time: 439, name: '治疗指环' }]);
    expect(sniper[0].casts?.map(c => c.time)).toEqual([2192, 2194, 2198, 2201]);
    const lightning = sniper.find(r => r.id === '9142007800')!;
    expect(lightning.early).toBeNull();
    expect(lightning.skills.slice(0, 6)).toEqual(['榴霰弹', '爆头', '榴霰弹', '爆头', '榴霰弹', '暗杀']);
    expect(lightning.purchases).toContainEqual({ time: 1014, name: '金箍棒' });
    expect(choicesFor('mirana', 'zh').find(r => r.key === 'sunburst_quiver')!.early).toBe('太阳金辉');
  });

  it.each(SUPPORTED_LANGS as (keyof typeof labels.tier)[])('covers every hero, stage and escape with localized instructions in %s', lang => {
    expect([1, 2, 3].map(t => heroes.filter(h => h.tier === t).length)).toEqual([7, 18, 6]);
    const guides = heroes.map(h => guideFor(h.key, lang)!);
    const localized = lang === 'zh' ? /\p{Script=Han}/u : lang === 'ru' ? /\p{Script=Cyrillic}/u : /[a-z]/i;
    for (const text of [exchange.nodes, exchange.tracks, exchange.reasons, exchange.goals, labels]) {
      for (const item of Object.values(text)) expect(item[lang]).toBeTruthy();
    }
    for (const l of Object.values(exchange.lessons)) {
      expect(l.title[lang]).toMatch(localized);
      expect(l.body[lang]).toMatch(localized);
    }
    for (const key of ['challenge', 'escape', 'aid', 'skillPlan', 'thief'] as const) {
      expect(new Set(guides.map(g => g[key])).size).toBe(31);
      expect(guides.every(g => localized.test(g[key]))).toBe(true);
    }
    for (const hero of heroes) {
      expect(['attack', 'spells']).toContain(hero.core);
      const runs = clearsFor(hero.key, lang);
      expect(runs.length).toBeGreaterThan(0);
      expect(runs).toEqual(book.clearsFor(hero.key, lang));
      expect(JSON.stringify(runs)).not.toContain('undefined');
      expect(runs.every(r => r.name && r.use && r.team.length === 4 && r.skills.every(Boolean))).toBe(true);
      const g = guideFor(hero.key, lang)!;
      expect(drillFor('rescue', hero.key, lang)!.skill).toBe(g.aid);
      expect(drillFor('thief', hero.key, lang)!.skill).toBe(g.thief);
      expect(drillFor('spotlight', hero.key, lang)!.skill).toBe(g.escape);
    }
    expect(moveKeys).toHaveLength(8);
    for (const key of moveKeys) {
      const d = drillFor(key, 'sniper', lang)!;
      expect(clears[d.match].duration).toBeGreaterThan(d.time);
      expect(d.source).toContain(catalog.revision);
      expect(d.source).toMatch(/_boss\.txt#L\d+-L\d+$/);
      expect(d.steps).toHaveLength(3);
      for (const str of [d.title, d.signal, ...d.steps, d.fallback, d.check, d.example]) expect(str).toMatch(localized);
      expect(d).toMatchObject(drills[key][lang]);
    }
    for (const invalid of [['thief'], '__proto__', 'constructor', 'unknown']) {
      expect(drillFor(invalid, 'axe', lang)).toBeNull();
    }
    expect(drillFor('rescue', 'lion', lang)).toBeNull();
  });
});

describe('Midway replay cross-check', () => {
  const id = '9142007800';
  const damage = { npc_dota_cogliacci_summon_box: 0, npc_dota_cogliacci_box_clown: 31902 };
  const match = {
    match_id: Number(id), start_time: 1797200965, duration: 2491, lobby_type: 12, game_mode: 19,
    radiant_win: true, od_data: { has_parsed: true },
    players: [72, 35, 128, 98].map((hero_id, player_slot) => ({ hero_id, player_slot, item_neutral: 12422, damage })),
  };
  it('requires matching ID, win, time, roster and all four slot assignments to show N5', () => {
    expect(projectMatch(match, id, 'zh')?.difficulty).toEqual('N5');
    expect(projectMatch({ ...match, players: [...match.players].reverse() }, id, 'zh')?.difficulty).toEqual('N5');
    for (const patch of [{ radiant_win: false }, { start_time: match.start_time + 1 }, { duration: undefined },
      { duration: match.duration - 1 }, { radiant_win: undefined }, { players: match.players.map(p => ({ ...p, player_slot: undefined })) },
      { players: match.players.map(p => ({ ...p, player_slot: (p.player_slot + 1) % 4 })) },
      { players: match.players.map(p => ({ ...p, hero_id: p.hero_id === 35 ? 2 : p.hero_id })) },
    ]) expect(projectMatch({ ...match, ...patch }, id, 'zh')?.difficulty).toBeNull();
    expect(projectMatch({ ...match, match_id: 9142007801 }, '9142007801', 'en')?.difficulty).toBeNull();
  });
  it('preserves actual zeroes but never infers damage from missing fields or a missing parse', () => {
    const stats = projectMatch(match, id, 'en')!.players[1];
    expect(stats).toMatchObject({ boxDamage: 0, clownDamage: 31902 });
    for (const blank of [
      { od_data: undefined }, { od_data: { has_parsed: false } },
      { players: match.players.map(p => ({ ...p, damage: undefined })) },
      { players: match.players.map(p => ({ ...p, damage: { npc_dota_cogliacci_box_clown: -1 } })) },
    ]) expect(projectMatch({ ...match, ...blank }, id, 'en')!.players[1]).toMatchObject({ boxDamage: null, clownDamage: null });
  });
});

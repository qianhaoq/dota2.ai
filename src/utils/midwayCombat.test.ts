import { describe, expect, it } from 'vitest';
import { createCombat } from '../../lib/agent/midway/combat.js';
import { book, clears, kit } from '../../lib/agent/midway/data.js';
import augments from '../../lib/data/midway/augments.json';
import battles from '../../lib/data/midway/battles.json';
import { catalog, heroes, loadoutFor, moveKeys, plans } from '../pve/guide';
import {
  availability, offerUpgrade, battlesFor, bossKeys, combat, counters, defense, encounters, equipmentRecord, gem, isBoss, isRoom,
  isTool, roomKeys, rooms, saves, target, toolKeys,
} from '../pve/combat';
import { hitEstimate } from '../pve/Encounters';

const langs = ['en', 'zh', 'ru', 'es'] as const;
const option = (n: number) => augments.options[String(n) as keyof typeof augments.options];
const keys = Object.keys(plans) as (keyof typeof plans)[];

describe('Midway combat routes', () => {
  it('keeps both builds in the selected hero’s pool, including every shared and souvenir augment', () => {
    expect(keys.sort()).toEqual(heroes.map(h => h.key).sort());
    expect(Object.keys(defense).sort()).toEqual(keys);
    const recommendations = new Set<number>();
    for (const key of keys) {
      const p = plans[key];
      const pool = catalog.roster[key];
      const [main, alt] = p.souvenirs;
      expect(p.augments).toHaveLength(2);
      expect(p.specials).toHaveLength(2);
      expect(pool.opening).toEqual(expect.arrayContaining([main, alt]));
      for (const [i, items] of [p.items, p.alternative].entries()) {
        expect(new Set(items).size).toBe(3);
        expect(pool.store).toEqual(expect.arrayContaining(items.slice(0, 2)));
        expect(pool.antiques).toContain(items[2]);
        expect(new Set(p.augments[i]).size).toBe(3);
        for (const id of p.augments[i]) {
          expect(option(id).key.startsWith(key + '_')).toBe(true);
          expect(option(id).targets[0]).toMatch(/^a-\d+$/);
          recommendations.add(id);
        }
        const id = p.specials[i];
        expect(option(id).targets).toEqual(['s-' + p.souvenirs[i]]);
        recommendations.add(id);
      }
      expect(loadoutFor(key, [alt], null)).toMatchObject({ active: 1, shared: null });
      expect(loadoutFor(key, [alt, main], alt)).toMatchObject({ active: 1, shared: alt });
      expect(loadoutFor(key, [alt, main], 'forged')).toMatchObject({ active: 0, shared: null });
      expect(loadoutFor(key, [alt], main)).toEqual(book.loadoutFor(key, [alt], main));
      expect(isTool(defense[key].tool)).toBe(true);
    }
    expect(recommendations.size).toBe(245);
    // Two attack-interval augments are told in words. Any other recommended augment without numbers is one the game
    // restructured that nobody has read yet (scripts/midway-update.mjs marks it): it has to say so in every language.
    const wordless = [...recommendations].filter(id => !gem(id, 'en').values).sort();
    const unread = wordless.filter(id => (option(id) as { unread?: boolean }).unread);
    expect(wordless.filter(id => !unread.includes(id))).toEqual([13053, 13065]);
    for (const id of unread) for (const lang of langs) expect(gem(id, lang).perk.endsWith('(' + combat.unread[lang] + ')'), id + ' ' + lang).toBe(true);
    expect(loadoutFor('troll_warlord', [], null).core).toBe('spells');
    expect(loadoutFor('troll_warlord', [], 'rage_band').core).toBe('attack');
    expect(gem(12718, 'zh')).toMatchObject({
      targets: ['a-5509', 'a-5510'], perk: '冷却与蓝耗', values: ['−8% / −4%', '−12% / −6%', '−16% / −8%', '−20% / −10%'],
    });
    expect(gem(12715, 'zh').values[2]).toBe('+200');
    expect(availability('sniper', 'force_staff', 'zh')).toContain('飓风长戟');
    expect(availability('troll_warlord', 'force_staff', 'zh')).toBe('限时特惠 · 原力法杖');
    expect(offerUpgrade('troll_warlord', 'force_staff', 'zh')).toBe('特惠升级去向 · 原力鞋');
    expect(offerUpgrade('sniper', 'force_staff', 'zh')).toBe('');
    expect(offerUpgrade('snapfire', 'blink', 'zh')).toContain('秘奥闪光');
  });

  it('covers the live waves and bonus rounds, six bosses and both final health bars', () => {
    expect(roomKeys.filter(k => k.startsWith('combat_'))).toHaveLength(26);
    expect(roomKeys.filter(k => k.startsWith('bonus_'))).toHaveLength(6);
    expect([...new Set(roomKeys.map(k => rooms[k].number))]).toEqual([1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 13]);
    for (const stage of ['first', 'second']) expect(bossKeys.filter(k => encounters[k].stage === stage)).toHaveLength(3);
    expect(Object.keys(saves).sort()).toEqual([...moveKeys].sort());
    expect(toolKeys).toEqual(['black_king_bar', 'cyclone', 'blink', 'force_staff']);
    for (const key of bossKeys) {
      const { attacks, line } = encounters[key];
      expect(line).toBeGreaterThan(0);
      expect(new Set(attacks.map(a => a.key)).size).toBe(3);
      for (const a of attacks) {
        expect(isTool(a.tool)).toBe(true);
        if (a.hit !== null) expect(['magic', 'physical']).toContain(a.type);
      }
    }
    expect(encounters.sven.attacks.find(a => a.key === 'wave')).toMatchObject({ type: 'observed', hit: null });
    expect(encounters.sven.attacks.find(a => a.key === 'cleave')).toMatchObject({ type: 'physical', hit: 2730, tool: 'blink' });
    expect(saves.wheels).toMatchObject({ type: 'pure', tool: 'cyclone', hit: [1900, 2000] });
    for (const key of moveKeys) {
      const row = saves[key];
      expect(isTool(row.tool)).toBe(true);
      if (row.hit) expect(row.hit[1]).toBeGreaterThan(row.hit[0]);
    }
    for (const key of ['__proto__', 'constructor', 'toString', '', null]) {
      expect(isBoss(key) || isRoom(key) || isTool(key)).toBe(false);
      expect(battlesFor('9142103400', key ?? '')).toBeUndefined();
    }
  });

  it.each(langs)('localizes every tactic and resolves the same item and ability labels in %s', lang => {
    const localized = lang === 'zh' ? /\p{Script=Han}/u : lang === 'ru' ? /\p{Script=Cyrillic}/u : /[a-z]/i;
    const check = (str: string) => expect(str).toMatch(localized);
    for (const row of Object.values(defense)) check(row.tip[lang]);
    for (const row of Object.values(rooms)) check(row.play[lang]);
    for (const row of Object.values(encounters)) {
      check(row.lead[lang]);
      for (const a of row.attacks) {
        check(a.play[lang]);
        check(a.save[lang]);
      }
    }
    for (const row of Object.values(saves)) check(row.save[lang]);
    for (const row of Object.values(counters)) {
      check(row.press[lang]);
      check(row.risk[lang]);
    }
    for (const id of Object.keys(augments.options)) {
      const entry = gem(Number(id), lang);
      expect(entry).toEqual(kit.gem(Number(id), lang));
      expect(entry.perk).toBeTruthy();
      for (const key of entry.targets) expect(target(key, lang)).toBeTruthy();
    }
    for (const key of combat.trollExample.items) expect(target('i-' + key, lang)).toBeTruthy();
  });

  it('accepts explicit resistance and vulnerability, ignoring both for pure hits', () => {
    expect(hitEstimate(2730, '1800', '40', 'physical')).toEqual({ damage: 1638, left: 162 });
    expect(hitEstimate(1090, '818', '25', 'magic')).toEqual({ damage: 818, left: 0 });
    expect(hitEstimate(1000, '1000', '-12,5', 'magic')).toEqual({ damage: 1125, left: -125 });
    expect(hitEstimate(1900, '2000', '80', 'pure')).toEqual({ damage: 1900, left: 100 });
    expect(hitEstimate(2000, '2000', '', 'pure')).toEqual({ damage: 2000, left: 0 });
    for (const hp of ['', '0', 'x', '10.9', '-50', 'Infinity']) expect(hitEstimate(2000, hp, '', 'pure')).toBeNull();
    for (const value of ['', ' ', '-101', '101', 'Infinity', 'abc']) expect(hitEstimate(2730, '1800', value, 'physical')).toBeNull();
  });
});

describe('Midway verified boss inventories', () => {
  it('retains all three fights of each eligible replay slot without promoting missing observations to negatives', () => {
    const totals = { heroes: 0, fights: 0, items: 0, sockets: 0, penalties: 0, missing: 0, uses: 0 };
    const missingDamage: string[] = [];
    const uncovered = new Set<string>(keys);
    expect(Object.keys(battles)).toEqual(Object.keys(clears));
    for (const [id, match] of Object.entries(battles)) {
      const replay = clears[id];
      expect(Object.keys(match).sort()).toEqual(Object.keys(replay.players).filter(h => replay.players[h].souvenir).sort());
      for (const hero of Object.keys(match)) {
        uncovered.delete(hero);
        totals.heroes++;
        const list = battlesFor(id, hero)!;
        expect(list).toHaveLength(3);
        expect(list[2]).toMatchObject({ boss: 'cogliacci', time: replay.contact });
        for (const [i, fight] of list.entries()) {
          totals.fights++;
          const until = list[i + 1]?.time ?? replay.duration;
          expect(fight.time > 0 && fight.time < until).toBe(true);
          if (i < 2) expect(isBoss(fight.boss) && encounters[fight.boss].stage).toBe(i ? 'second' : 'first');
          expect(fight.items.length).toBeGreaterThan(0);
          expect(fight.items.length).toBeLessThanOrEqual(6);
          const targets: string[] = [];
          for (const { key, sockets } of fight.items) {
            totals.items++;
            targets.push('i-' + key);
            if (sockets === null) totals.missing++;
            for (const socket of sockets ?? []) {
              if (socket === null) continue;
              totals.sockets++;
              expect(option(socket.id)).toBeDefined();
              expect(combat.rarity[socket.rank - 1]).toBeDefined();
              if (socket.penalty) {
                totals.penalties++;
                expect(option(socket.penalty)).toBeDefined();
              }
            }
          }
          if (fight.damage === null) missingDamage.push([id, hero, fight.boss].join('/'));
          else {
            expect(fight.damage.length).toBeGreaterThan(0);
            for (const { source, amount } of fight.damage) {
              expect(amount).toBeGreaterThan(0);
              if (source !== null) targets.push(source);
            }
          }
          if (fight.used !== null) {
            expect(fight.used.length).toBeGreaterThan(0);
            for (const { time, item } of fight.used) {
              totals.uses++;
              expect(time >= fight.time && time <= until).toBe(true);
              targets.push('i-' + item);
            }
          }
          const broken = targets.filter(k => langs.some(lang => !target(k, lang)));
          expect(broken).toEqual([]);
        }
      }
    }
    expect(uncovered.size).toBe(0);
    expect(totals).toEqual({ heroes: 49, fights: 147, items: 689, sockets: 1446, penalties: 348, missing: 13, uses: 198 });
    expect(missingDamage).toEqual(['9142035000/axe/tidehunter']);
    expect(JSON.stringify(battles)).not.toMatch(/steam|account|profile|persona|replay_salt|https:/i);
  });

  it('still names an augment the game has removed where a run recorded it, and recommends it nowhere', () => {
    const retired = Object.entries(augments.options as Record<string, { retired?: boolean }>)
      .filter(([, entry]) => entry.retired).map(([id]) => Number(id));
    // Ursa's stack-duration augment was folded into the stack-limit one on 2026-12-17. The daily update retires an
    // augment by itself when it leaves the game files, so the list can grow: each one is named, marked and numberless.
    expect(retired).toContain(13200);
    for (const id of retired) {
      for (const lang of langs) expect(gem(id, lang).perk.endsWith('(' + combat.retired[lang] + ')'), id + ' ' + lang).toBe(true);
      expect(gem(id, 'en').values, String(id)).toBeUndefined();
    }
    for (const lang of langs) expect(gem(13199, lang).perk).not.toContain(combat.retired[lang]);
    expect(gem(13200, 'zh').label).toBe('怒意狂击 · 叠层保留时间 (现已从游戏中移除)');
    // The one it was folded into names both things now. Its rank numbers are the game files' (midway-combat.mjs holds
    // them to the pinned revision), not a day's numbers repeated here.
    expect(gem(13199, 'en').perk).toContain('Stack limit & stack duration');
    const recorded = Object.entries(battles as Record<string, Record<string, Array<{ boss: string; items: Array<{ sockets: Array<{ id: number } | null> | null }> }>>>)
      .flatMap(([id, run]) => Object.entries(run).flatMap(([hero, fights]) => fights
        .filter(fight => fight.items.some(item => item.sockets?.some(socket => socket?.id === 13200)))
        .map(fight => [id, hero, fight.boss])));
    expect(recorded.length).toBeGreaterThan(0);
    expect(new Set(recorded.map(([, hero]) => hero))).toEqual(new Set(['ursa']));
    const [id, hero, boss] = recorded[0];
    const fight = battlesFor(id, hero as never)!.find(f => f.boss === boss)!;
    expect(equipmentRecord({ id, name: '' }, 'Ursa', boss, fight, 'en').detail).toContain('Fury Swipes · Stack duration (since removed from the game)');
    for (const key of keys) for (const n of [...plans[key].augments.flat(), ...plans[key].specials]) expect(retired).not.toContain(n);
  });

  it('shows an augment the game restructured without its old numbers, and says they are being rechecked', () => {
    // What scripts/midway-update.mjs writes when an augment's values change in more than magnitude.
    const id = '12561', { values, ...entry } = augments.options[id];
    expect(values).toHaveLength(4);
    const marked = createCombat(catalog, { ...augments, options: { ...augments.options, [id]: { ...entry, unread: true } } }, combat);
    for (const lang of langs) {
      const shown = marked.gem(id, lang);
      expect(shown.values).toBeUndefined();
      expect(shown.perk).toBe(gem(Number(id), lang).perk + ' (' + combat.unread[lang] + ')');
      expect(shown.skill).toBe(gem(Number(id), lang).skill);
      expect(combat.unread[lang]).toBeTruthy();
    }
    expect(marked.gem(id, 'zh').perk).toBe('施法与拉回距离 (数值待核对)');
    // Nothing on main is left in that state without the list in the update's pull request and its issue.
    expect(new Set(langs.map(lang => combat.unread[lang])).size).toBe(4);
  });

  it('distinguishes first contact, final inventory, unspecified damage and missing sockets', () => {
    const run = battlesFor('9142103400', 'sniper')!;
    expect(run.map(f => [f.time, f.boss])).toEqual([[467, 'tidehunter'], [1282, 'morphling'], [2190, 'cogliacci']]);
    expect(run[0].damage![0]).toEqual({ source: null, amount: 3918 });
    expect(run[1].items[5]).toEqual({ key: 'dark_carnival_fragile_egg', sockets: null });
    expect(run[2].items[5].sockets!.at(-1)).toBeNull();
    expect(run[2].damage![0]).toEqual({ source: 'a-12020', amount: 47864 });
    expect(run[2].used).toBeNull();
    expect(battlesFor('9141974100', 'troll_warlord')![0].items.map(x => x.key)).toEqual(['phase_boots', 'boots_of_elves', 'lifesteal']);
    expect(battlesFor('9142103400', 'troll_warlord')).toBeUndefined();
    expect(battlesFor('unknown', 'sniper')).toBeUndefined();
  });
});

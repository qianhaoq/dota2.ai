import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gone, ranksOf, shownIn, table } from '../../scripts/midway-combat.mjs';
import { newest } from '../../scripts/midway-drift.mjs';
import { midwayPin } from '../../scripts/midway-pin.mjs';
import {
  coveredDay, needsBody, needsFrom, numberMap, relabelAugments, relabelRanks, retip, souvenirChanges, updateBody, writeAugments, writeTips,
} from '../../scripts/midway-update.mjs';

const read = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

/** An affix table as the game files write one: each augment's value groups, four ranks a field. */
const affixes = (rows: Record<string, Record<string, Record<string, string>> | null>, extra = '') => table('"DOTAAbilities"\n{\n'
  + Object.entries(rows).filter(([, groups]) => groups).map(([name, groups]) => '"item_dark_carnival_affix_' + name + '" { ' + extra + ' "AbilityValues" { '
    + Object.entries(groups!).map(([group, fields]) => '"' + group + '" { ' + Object.entries(fields).map(([k, v]) => '"' + k + '" "' + v + '"').join(' ') + ' }').join(' ')
    + ' } }').join('\n') + '\n}');

describe('the rank labels of an augment when the game moves its numbers', () => {
  it('reads an affix record the way the combat check does', () => {
    const row = affixes({ lick: { largo_catchy_lick: { pull: '100 150 200 250', cast_range: '50 75 100 125' } } }).get('item_dark_carnival_affix_lick');
    const { fields, order } = ranksOf(1, row);
    expect(fields).toEqual([[100, 150, 200, 250], [50, 75, 100, 125]]);
    expect(order).toEqual([0, 1]);
    // 12620 prints its second field first.
    expect(ranksOf(12620, row).order).toEqual([1, 0]);
    expect(shownIn('+125 / +65')).toEqual([125, 65]);
    expect(shownIn('−8% / −4%')).toEqual([8, 4]);
    expect(shownIn('+1.5s')).toEqual([1.5]);
    expect(shownIn(null)).toBeNull();
  });

  it('puts the new numbers where the old ones stand, with the same signs and units', () => {
    expect(relabelRanks(['+100 / +50', '+150 / +75', '+200 / +100', '+250 / +125'],
      [[100, 50], [150, 75], [200, 100], [250, 125]], [[125, 65], [190, 100], [255, 135], [320, 170]]))
      .toEqual({ labels: ['+125 / +65', '+190 / +100', '+255 / +135', '+320 / +170'] });
    // A reduction is written with a minus whatever sign the file's field has; seconds and percent keep their unit.
    expect(relabelRanks(['−8% / −4%', '−12% / −6%', '−16% / −8%', '−20% / −10%'],
      [[8, 4], [12, 6], [16, 8], [20, 10]], [[10, 7], [15, 10], [20, 13], [25, 16]]))
      .toEqual({ labels: ['−10% / −7%', '−15% / −10%', '−20% / −13%', '−25% / −16%'] });
    expect(relabelRanks(['+50 / +0.5s', '+75 / +0.75s', '+100 / +1s', '+125 / +1.25s'],
      [[50, 0.5], [75, 0.75], [100, 1], [125, 1.25]], [[65, 0.7], [100, 1], [135, 1.3], [170, 1.6]]))
      .toEqual({ labels: ['+65 / +0.7s', '+100 / +1s', '+135 / +1.3s', '+170 / +1.6s'] });
  });

  it('keeps a rank without effect empty, and writes one that gains an effect the way its neighbours are written', () => {
    expect(relabelRanks([null, null, '+75', '+100'], [[0], [0], [75], [100]], [[0], [0], [95], [125]])).toEqual({ labels: [null, null, '+95', '+125'] });
    expect(relabelRanks([null, null, '+1 / +6%', '+2 / +12%'], [[0, 0], [0, 0], [1, 6], [2, 12]], [[0, 0], [1, 10], [1, 20], [2, 30]]))
      .toEqual({ labels: [null, '+1 / +10%', '+1 / +20%', '+2 / +30%'] });
    expect(relabelRanks(['+5', '+6', '+7', '+8'], [[5], [6], [7], [8]], [[0], [0], [7], [9]])).toEqual({ labels: [null, null, '+7', '+9'] });
  });

  it('gives up, with the reason, on anything more than a change of size', () => {
    const labels = ['+1', '+2', '+3', '+4'], was = [[1], [2], [3], [4]];
    expect(relabelRanks(labels, was, [[1, 1], [2, 1.5], [3, 2], [4, 2.5]])).toEqual({ why: '数值的个数变了' });
    expect(relabelRanks(labels, was, [[-1], [-2], [-3], [-4]])).toEqual({ why: '有数值变了正负号' });
    // The label was already not the old files' numbers: there is nothing to say the new ones would be read right.
    expect(relabelRanks(['+1', '+2', '+3', '+5'], was, [[2], [3], [4], [5]])).toEqual({ why: '第 4 档原来写的就不是旧文件里的数' });
    expect(relabelRanks([null, null, null, null], [[0], [0], [0], [0]], [[0], [0], [0], [3]])).toEqual({ why: '没有可以沿用符号和单位的旧写法' });
  });

  const options = {
    1: { key: 'lick', targets: ['a-1'], effect: '1', values: ['+100 / +50', '+150 / +75', '+200 / +100', '+250 / +125'] },
    2: { key: 'scope', targets: ['s-scope'], effect: '2', values: [null, null, '+0.5% / +1%', '+1% / +2%'] },
    3: { key: 'reset', targets: ['a-3'], effect: '3' },
    4: { key: 'same', targets: ['a-4'], effect: '4', values: ['+1', '+2', '+3', '+4'] },
    5: { key: 'gone_but_wanted', targets: ['a-5'], effect: '5', values: ['+1', '+2', '+3', '+4'] },
    6: { key: 'old_retired', targets: ['a-6'], effect: '6', retired: true },
    7: { key: 'no_target', targets: [], effect: '7' },
    8: { key: 'switched_off', targets: ['a-8'], effect: '8', values: ['+1', '+2', '+3', '+4'] },
  };
  const before = affixes({
    lick: { skill: { pull: '100 150 200 250', cast_range: '50 75 100 125' } },
    scope: { item_dark_carnival_relic_scope: { hero: '0 0 0.5 1', captain: '0 0 1 2' } },
    reset: { skill: { reset: '1 2 3 4' } },
    same: { skill: { x: '1 2 3 4' } },
    gone_but_wanted: { skill: { x: '1 2 3 4' } },
    switched_off: { skill: { x: '1 2 3 4' } },
  });
  const disabled = affixes({ switched_off: { skill: { x: '1 2 3 4' } } }, '"AffixDropDisabled" "1"');
  const after = new Map([...affixes({
    lick: { skill: { pull: '125 190 255 320', cast_range: '65 100 135 170' } },
    // One field where there were two: what the label names has changed, not just its size.
    scope: { item_dark_carnival_relic_scope: { captain: '0 0 1 2' } },
    same: { skill: { x: '1 2 3 4' } },
  }), ...disabled]);

  it('sorts the augment table into what follows the numbers, what goes unread, what is retired and what stops the update', () => {
    const result = relabelAugments(options, before, after, new Set([1, 2, 5]));
    expect(result.moved).toEqual([{ id: '1', augment: 'lick', from: options[1].values, to: ['+125 / +65', '+190 / +100', '+255 / +135', '+320 / +170'] }]);
    expect(result.unread).toEqual([{ id: '2', augment: 'scope', why: '字段变了' }]);
    // Gone from the files, or switched off in them, and recommended nowhere: kept for the runs that socketed one.
    expect(result.retired.map(r => r.augment)).toEqual(['reset', 'switched_off']);
    // Gone while a plan recommends it: the plan has to change first, and that takes a person.
    expect(result.blocked).toEqual([{ id: '5', augment: 'gone_but_wanted', why: '游戏文件里已经没有它' }]);
    // Nothing moved: nothing to do, whatever the label says.
    expect(relabelAugments(options, before, before, new Set([1]))).toEqual({ moved: [], unread: [], retired: [], blocked: [] });
  });

  it('does not take the same four numbers under another field, or another skill, for the same effect', () => {
    const one = { 4: options[4] };
    const renamed = affixes({ same: { skill: { damage: '1 2 3 4' } } });
    expect(relabelAugments(one, before, renamed).unread).toEqual([{ id: '4', augment: 'same', why: '字段变了' }]);
    const moved = affixes({ same: { other_skill: { x: '1 2 3 4' } } });
    expect(relabelAugments(one, before, moved).unread).toEqual([{ id: '4', augment: 'same', why: '字段变了' }]);
    expect(relabelAugments(one, before, affixes({ same: { skill: { x: '1 2 3 4' } } }))).toEqual({ moved: [], unread: [], retired: [], blocked: [] });
  });

  it('calls an augment gone the way the catalog’s own check does: no definition, or one that is switched off', () => {
    // The update retires what `gone` says is gone, and midway-combat.mjs then holds a retired entry to the same test:
    // were they two rules, an augment switched off upstream would be retired here and refused there, every day.
    expect(gone(undefined)).toBe(true);
    expect(gone(disabled.get('item_dark_carnival_affix_switched_off'))).toBe(true);
    expect(gone(before.get('item_dark_carnival_affix_switched_off'))).toBe(false);
    const check = read('scripts/midway-combat.mjs');
    expect(check).toContain("assert(gone(row) && !entry.values, 'Review retired ' + name);");
    expect(check).toContain('assert(!gone(row), name);');
    expect(read('scripts/midway-update.mjs')).toContain('if (gone(now)) {');
  });

  it('rewrites only those entries, each on its own line, and refuses a line that is not what it read', () => {
    const text = '{\n  "options": {\n' + Object.entries(options).map(([id, entry]) => '    "' + id + '": ' + JSON.stringify(entry)).join(',\n') + '\n  }\n}\n';
    const result = relabelAugments(options, before, after, new Set([1, 2]));
    const out = writeAugments(text, { ...result, retired: result.retired.filter(r => r.augment === 'reset') });
    const written = JSON.parse(out).options;
    expect(written[1].values).toEqual(['+125 / +65', '+190 / +100', '+255 / +135', '+320 / +170']);
    // Unknown, not the old numbers: the values go, the mark says why there are none.
    expect(written[2]).toEqual({ key: 'scope', targets: ['s-scope'], effect: '2', unread: true });
    expect(written[3]).toEqual({ key: 'reset', targets: ['a-3'], effect: '3', retired: true });
    for (const id of [4, 5, 6, 7, 8]) expect(written[id]).toEqual(options[id as keyof typeof options]);
    expect(out.split('\n')).toHaveLength(text.split('\n').length);
    expect(writeAugments(text, { moved: [], unread: [], retired: [] })).toBe(text);
    expect(() => writeAugments(text, { moved: [{ id: '1', from: ['+1', '+2', '+3', '+4'], to: ['+2', '+3', '+4', '+5'] }] })).toThrow(/no longer has the labels/);
    expect(() => writeAugments(text, { unread: [{ id: '99' }] })).toThrow(/no line of its own for 99/);
  });

  it('can rewrite the augment table and the tips as the repository lays them out', () => {
    const augments = read('lib/data/midway/augments.json');
    const options = JSON.parse(augments).options as Record<string, { values?: unknown[] }>;
    const all = Object.keys(options).filter(id => options[id].values).map(id => ({ id, from: options[id].values, to: options[id].values }));
    expect(all.length).toBeGreaterThan(200);
    expect(writeAugments(augments, { moved: all })).toBe(augments);
    const plays = read('lib/data/midway/plays.json');
    expect(writeTips(plays, {})).toBe(plays);
    expect(() => writeTips('{"a":{"en":"x"}}', {})).toThrow(/not laid out/);
    expect(() => writeTips(plays, { no_such_souvenir: { en: 'x' } })).toThrow(/no tip for no_such_souvenir/);
  });
});

describe('a play tip when its souvenir’s tooltip moves', () => {
  const before = 'Headshot fires at every enemy in a 600 range cone. Each enemy takes a Headshot with 2x damage and 50% knockback.\n\nCooldown: 8s.';
  const after = 'Headshot fires at every enemy in a 750 range cone. Each enemy takes a Headshot with 2.5x damage and 65% knockback.\n\nCooldown: 6s.';
  const tip = {
    en: 'Turn toward a pack within 600 and cast Headshot into the cone.',
    zh: '怪群逼近 600 内先转脸，主动开爆头扫扇形。',
    ru: 'Повернись к группе в пределах 600 и дай Headshot по конусу.',
    es: 'Gira hacia el grupo a menos de 600 y lanza Disparo a la Cabeza en cono.',
  };

  it('maps each old number to the one new number it became, and to nothing when the wording moved', () => {
    expect([...numberMap(before, after)!]).toEqual([['600', '750'], ['2', '2.5'], ['50', '65'], ['8', '6']]);
    expect(numberMap(before, before)!.size).toBe(0);
    expect(numberMap(before, after.replace('fires', 'shoots'))).toBeNull();
    // "3" once became 4 and once stayed 3: which one a tip means cannot be told.
    expect(numberMap('3 targets for 3s', '4 targets for 3s')).toBeNull();
  });

  it('gets the new number in every language, and reports which it quoted', () => {
    expect(retip(tip, before, after)).toEqual({
      tip: {
        en: 'Turn toward a pack within 750 and cast Headshot into the cone.',
        zh: '怪群逼近 750 内先转脸，主动开爆头扫扇形。',
        ru: 'Повернись к группе в пределах 750 и дай Headshot по конусу.',
        es: 'Gira hacia el grupo a menos de 750 y lanza Disparo a la Cabeza en cono.',
      },
      quoted: ['600'],
    });
    // Russian and Spanish write decimals with a comma, and keep it.
    const spin = { en: 'Lasts 3s.', zh: '持续 3 秒。', ru: 'Длится 3 сек.', es: 'Dura 3 s.' };
    expect(retip(spin, 'Spins for 3s.', 'Spins for 2.25s.')).toMatchObject({ quoted: ['3'], tip: { en: 'Lasts 2.25s.', zh: '持续 2.25 秒。' } });
    const comma = { en: 'Lasts 2.5s.', zh: '持续 2.5 秒。', ru: 'Длится 2,5 сек.', es: 'Dura 2,5 s.' };
    expect(retip(comma, 'Spins for 2.5s.', 'Spins for 3.5s.')).toMatchObject({ tip: { ru: 'Длится 3,5 сек.', es: 'Dura 3,5 s.', en: 'Lasts 3.5s.' } });
  });

  it('leaves a tip alone when it quotes none of the numbers that moved', () => {
    const plain = { en: 'Cast it into a pack.', zh: '往怪堆里放。', ru: 'Бей в гущу.', es: 'Lánzalo al grupo.' };
    expect(retip(plain, before, after)).toEqual({ tip: plain, quoted: [] });
    expect(retip(tip, before, before)).toEqual({ tip, quoted: [] });
  });

  it('hands the tip to a person when the change cannot be followed by number alone', () => {
    expect(retip(tip, before, after.replace('fires', 'shoots'))).toEqual({ why: '说明改写了' });
    expect(retip(tip, '3 targets for 3s', '4 targets for 3s')).toEqual({ why: '同一个旧数字对应两个新数字' });
    // One language says the number, another spells it out or left it out.
    expect(retip({ ...tip, ru: 'Повернись к группе и дай Headshot по конусу.' }, before, after)).toEqual({ why: '几种语言引用 600 的次数不一样' });
    // 750 is already in the tip as something else: after the change the two could not be told apart.
    const both = Object.fromEntries(Object.entries(tip).map(([lang, text]) => [lang, text + ' 750']));
    expect(retip(both, before, after)).toEqual({ why: '提示里本来就有 750，而 600 要改成它' });
  });
});

describe('what the update reports', () => {
  it('says which day the new pin covers in full', () => {
    expect(coveredDay('2026-12-18T02:40:05Z')).toBe('2026-12-17');
    expect(coveredDay('2026-12-18T23:59:59Z')).toBe('2026-12-17');
    expect(coveredDay('2027-01-01T00:00:00Z')).toBe('2026-12-31');
  });

  it('goes to the newest commit among the files that moved', () => {
    expect(newest([])).toBeNull();
    expect(newest([{ path: 'gone.txt', sha: null, date: null }])).toBeNull();
    // changedPaths lists newest first, a path that is gone before all.
    expect(newest([{ path: 'gone.txt', sha: null, date: null }, { path: 'a', sha: 'c', date: '2026-12-18T02:40:05Z' }, { path: 'b', sha: 'b', date: '2026-12-16T01:00:00Z' }]))
      .toEqual({ path: 'a', sha: 'c', date: '2026-12-18T02:40:05Z' });
  });

  const text = (en: string, rest: Record<string, string> = { zh: 'zh', ru: 'ru', es: 'es' }) => ({ text: { en, ...rest } });
  it('tells a change of numbers from a reworded tooltip, and names the languages left with the English text', () => {
    const changes = souvenirChanges({
      same: text('Deals 5 damage.'),
      bigger: text('Deals 5 damage.'),
      reworded: text('Deals 5 damage.'),
      rows: { ...text('Deals damage.'), rows: [{ key: 'x', value: '1' }] },
      left: text('Gone.'),
    }, {
      same: text('Deals 5 damage.'),
      bigger: text('Deals 7 damage.'),
      // The published Russian text is not at the new wording yet, and nobody has written one.
      reworded: text('Deals 5 damage twice.', { zh: 'zh', es: 'es' }),
      rows: { ...text('Deals damage.'), rows: [{ key: 'x', value: '2' }] },
      came: text('New.'),
    });
    expect(changes).toEqual([
      { key: 'bigger', kind: 'numbers', numbers: ['5 → 7'], english: [] },
      { key: 'reworded', kind: 'reworded', english: ['ru'] },
      { key: 'rows', kind: 'rows', english: [] },
      { key: 'left', kind: 'removed' },
      { key: 'came', kind: 'added' },
    ]);
  });

  const from = '515b8c96e5fa643afa442ce969f49e7e892f7a8e', to = '6b7e8b19cf7bc6bec917a9c9b6a3adef253d7edc';
  it('writes the pull request from what it did, and the reason when it stopped', () => {
    expect(updateBody({ current: true, from })).toContain('已是上游最新');
    const stopped = updateBody({ from, to, date: '2026-12-18T02:40:05Z', stopped: { step: 'scripts/midway-data.mjs', error: [
      'node:internal/modules/run_main:111', '    triggerUncaughtException(', '    ^', '',
      'AssertionError [ERR_ASSERTION]: Review Cogliacci whip.whip_interval', '', "'0.4' !== '0.5'", '',
      '    at file:///home/runner/work/x/scripts/midway-data.mjs:53:12', '  generatedMessage: false,', 'Node.js v20.20.2',
    ].join('\n') } });
    expect(stopped).toContain('停在 `scripts/midway-data.mjs`，数据原样未动');
    expect(stopped).toContain('AssertionError [ERR_ASSERTION]: Review Cogliacci whip.whip_interval');
    expect(stopped).toContain("'0.4' !== '0.5'");
    expect(stopped).not.toMatch(/triggerUncaughtException|Node\.js v|\s+at file:/);

    const report = {
      from, to, date: '2026-12-18T02:40:05Z', checkedOn: { from: '2026-12-14', to: '2026-12-17' }, version: { from: 7, to: 8 },
      souvenirs: [{ key: 'heavy_dice', kind: 'numbers', numbers: ['50 → 65'], english: [] }, { key: 'sugarsnaps', kind: 'reworded', english: ['ru', 'es'] }],
      augments: [{ id: '1', augment: 'lick', from: ['+100', '+150', '+200', '+250'], to: ['+125', '+190', '+255', '+320'] }],
      tips: [{ key: 'heavy_dice', numbers: ['50 → 65'] }],
      needs: [{ souvenir: 'sugarsnaps', why: '说明改写了，ru/es 还没有新措辞的译文，暂时显示英文原文' }, { augment: 'scope', why: '数值的结构变了' }],
    };
    const body = updateBody(report);
    expect(body).toContain('https://github.com/SteamTracking/GameTracking-Dota2/compare/' + from + '...' + to);
    expect(body).toContain('`CHECKED_ON` 2026-12-14 → 2026-12-17；专区问答版本 7 → 8');
    expect(body).toContain('- `heavy_dice`：数值变了（50 → 65）');
    expect(body).toContain('- `sugarsnaps`：说明改写了；ru/es 暂时显示英文原文');
    expect(body).toContain('- `lick`：+100｜+150｜+200｜+250 → +125｜+190｜+255｜+320');
    expect(body).toContain('### 需要人读的（2 项）');
    expect(updateBody({ ...report, needs: [] })).toContain('没有需要人读的项');

    const needs = needsBody(report, '812');
    expect(needs).toContain('#812');
    expect(needs).toContain('- [ ] **`sugarsnaps`**：说明改写了');
    expect(needs).toContain('- [ ] **`scope`**：数值的结构变了');
  });

  it('lists what is left for a person from each step’s findings, and from the generator’s own lists', () => {
    const needs = needsFrom({
      labels: { moved: [], unread: [{ id: '2', augment: 'scope', why: '字段变了' }], retired: [{ id: '3', augment: 'reset', why: '游戏文件里已经没有它' }], blocked: [] },
      souvenirs: [{ key: 'came', kind: 'added' }, { key: 'left', kind: 'removed' }, { key: 'bigger', kind: 'numbers', english: [] }],
      reread: [{ key: 'sugarsnaps', why: '说明改写了' }],
      // The generator's lists as it wrote them: a text that has been in English since an earlier run is still listed,
      // and a hand translation the game reworded past is named by souvenir and language, not by a line of its source.
      generator: { english: ['sugarsnaps ru', 'old_one es'], stale: ['sugarsnaps ru', 'squirrel_scope.max_captains_per_round'], rejected: [], renumbered: [] },
    });
    expect(needs.map(n => n.augment ?? n.souvenir ?? n.what)).toEqual(['scope', 'reset', 'came', 'left', 'sugarsnaps ru', 'old_one es', 'sugarsnaps ru', 'squirrel_scope.max_captains_per_round', 'sugarsnaps']);
    expect(needs[4].why).toContain('显示英文原文');
    expect(needs[6].why).toContain('按新的英文重写');
    expect(needsFrom({ labels: { moved: [], unread: [], retired: [], blocked: [] }, souvenirs: [], reread: [], generator: { english: [], stale: [] } })).toEqual([]);
    // The update reads those lists from a file the generator writes, never from the text of a failed run.
    const script = read('scripts/midway-update.mjs');
    expect(script).toContain("run('scripts/midway-souvenirs.mjs', '--report', listed)");
    expect(script).not.toMatch(/tooltips\.out\.match/);
    expect(read('scripts/midway-souvenirs.mjs')).toMatch(/if \(listed\) await writeFile\(listed, JSON\.stringify\(report\) \+ '\\n'\);\n\s+if \(report\.stale\.length\) throw/);
  });

  it('says in each README what the page shows while a value waits to be read', () => {
    const combat = JSON.parse(read('lib/data/midway/combat.json'));
    for (const [file, lang] of [['README.md', 'en'], ['README.zh-CN.md', 'zh'], ['README.ru.md', 'ru'], ['README.es.md', 'es']]) {
      expect(read(file), file).toContain(combat.unread[lang]);
    }
  });

  it('hashes what the event coach reads to one pin, the one the pin test holds', () => {
    expect(midwayPin()).toMatch(/^[0-9a-f]{64}$/);
    expect(read('src/utils/agentPromptPin.test.ts')).toContain("midway: '" + midwayPin() + "',");
  });
});

describe('the daily Midway update job', () => {
  const workflow = read('.github/workflows/midway-update.yml');
  const script = read('scripts/midway-update.mjs');

  it('runs after the drift check, once a day, and by hand', () => {
    const at = (file: string) => read(file).match(/- cron: '(\d+) (\d+) \* \* \*'/)!.slice(1).map(Number);
    const [driftMinute, driftHour] = at('.github/workflows/midway-drift.yml'), [minute, hour] = at('.github/workflows/midway-update.yml');
    expect(hour * 60 + minute).toBeGreaterThan(driftHour * 60 + driftMinute);
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toMatch(/concurrency:\n  group: midway-update\n  cancel-in-progress: false/);
  });

  it('may read the repository and write issues with its own token; only the pull request uses the owner’s', () => {
    expect(workflow).toMatch(/permissions:\n  contents: read\n  issues: write\n\n/);
    const steps = workflow.split(/\n      - /).slice(1);
    const withSecret = steps.filter(step => step.includes('secrets.')).map(step => step.split('\n')[0]);
    expect(withSecret).toEqual(['uses: actions/checkout@v4', 'name: Open or update the pull request']);
    expect(workflow.match(/secrets\.\w+/g)!.every(name => name === 'secrets.PIPELINE_TOKEN')).toBe(true);
    // The upstream read and both issue steps run on the run's own token.
    for (const name of ['Move the data to upstream', 'Say where it stopped, on the drift issue', 'Keep what a person has to read as an issue']) {
      const step = steps.find(s => s.startsWith('name: ' + name))!;
      expect(step, name).toContain('${{ github.token }}');
    }
  });

  it('opens a pull request only for a finished update, as a draft when the tests fail here', () => {
    expect(workflow).toContain('node scripts/midway-update.mjs --report "$RUNNER_TEMP/report.json" > "$RUNNER_TEMP/body.md"');
    // 0 and 2 are the script's two answers; anything else fails the run.
    expect(workflow).toContain('if [ "$code" != "0" ] && [ "$code" != "2" ]; then exit "$code"; fi');
    expect(script).toContain('process.exitCode = code;');
    expect(script).toMatch(/const stop = async \(step, error\) => \{\n\s+await restore\(\);/);
    expect(workflow).toContain('run: npx tsc --noEmit && node --check server.js && npm run build && npm test');
    expect(workflow).toMatch(/if \[ "\$TESTS" != "ok" \]; then\n\s+gh pr edit "\$pr" --add-label no-auto-merge\n\s+gh pr ready "\$pr" --undo \|\| true/);
    for (const name of ['Typecheck, build and test', 'Open or update the pull request']) {
      expect(workflow).toMatch(new RegExp('- name: ' + name + '\\n(?:        id: \\w+\\n)?        if: steps\\.move\\.outputs\\.changed == \'true\''));
    }
  });

  it('writes to the issue the drift check keeps, and files what is left for a person once per update', () => {
    const drift = read('scripts/midway-drift.mjs');
    const title = drift.match(/export const ISSUE_TITLE = '([^']+)'/)![1], marker = drift.match(/export const MARKER = '([^']+)'/)![1];
    expect(workflow).toContain('in:title "' + title + '"');
    expect(workflow).toContain('contains("' + marker + '")');
    expect(workflow).toContain('marker="<!-- midway-update:stopped:$TO -->"');
    expect(workflow).toContain('node scripts/midway-update.mjs --needs "$RUNNER_TEMP/report.json" "$PR"');
    expect(workflow).toMatch(/gh issue list --state all --search "in:title \\"\$title\\""/);
  });

  it('moves every place that states the pin, the day or the version, and nothing it cannot find exactly once', () => {
    for (const file of ['scripts/midway-data.mjs', 'lib/agent/midway/guide.js', 'lib/agent/midway/advisorCore.js', 'src/utils/agentPromptPin.test.ts', 'docs/MIDWAY.md', 'docs/MIDWAY_RUNS.md']) {
      expect(script, file).toContain("'" + file + "'");
    }
    const pin = JSON.parse(read('lib/data/midway/catalog.json')).revision;
    expect(read('scripts/midway-data.mjs').split("const revision = '" + pin + "';")).toHaveLength(2);
    expect(read('lib/agent/midway/guide.js').match(/export const CHECKED_ON = '(\d{4}-\d\d-\d\d)';/g)).toHaveLength(1);
    const version = read('lib/agent/midway/advisorCore.js').match(/export const MIDWAY_ADVISOR_VERSION = (\d+);/)![1];
    expect(read('src/utils/agentPromptPin.test.ts').match(/midwayVersion: \d+,\n(\s*)midway: '[0-9a-f]{64}',/g)).toHaveLength(1);
    expect(read('docs/MIDWAY.md')).toContain('The separate event advisor is at version ' + version + '.');
    // No link in the docs is left at another revision of the game files.
    for (const doc of ['docs/MIDWAY.md', 'docs/MIDWAY_RUNS.md']) {
      const linked = [...read(doc).matchAll(/GameTracking-Dota2\/blob\/([0-9a-f]{40})\//g)].map(m => m[1]);
      expect(linked.length, doc).toBeGreaterThan(0);
      expect(new Set(linked), doc).toEqual(new Set([pin]));
    }
  });
});
